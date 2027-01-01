import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
// Set before the system is loaded. Only a database whose name ends in _test is ever emptied.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://app:app@localhost:5432/rent_test';
process.env.PUBLIC_URL = 'http://rent.test';
process.env.SMTP_URL = '';
assert.match(new URL(process.env.DATABASE_URL).pathname, /_test$/);

export async function boot() {
  const db = await import('../src/db.ts');
  await db.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await db.migrate();
  const { server } = await import('../src/app.ts');
  const web = server();
  await new Promise<void>((done) => { web.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  const stop = async () => { web.closeAllConnections(); web.close(); await db.pool.end(); };

  class Browser {
    cookie = '';
    async go(path: string, form?: Record<string, string | File>, origin = 'http://rent.test') {
      let body: FormData | URLSearchParams | undefined;
      if (form) {
        const files = Object.values(form).some((v) => typeof v !== 'string');
        body = files ? new FormData() : new URLSearchParams();
        for (const [k, v] of Object.entries(form)) (body as FormData).append(k, v);
      }
      const r = await fetch(base + path.replace('http://rent.test', ''), { method: form ? 'POST' : 'GET', body, redirect: 'manual', headers: { Cookie: this.cookie, ...(form ? { Origin: origin } : {}) } });
      for (const c of r.headers.getSetCookie()) this.cookie = c.split(';')[0];
      const data = Buffer.from(await r.arrayBuffer());
      return { status: r.status, to: r.headers.get('location') ?? '', text: data.toString('utf8'), data, headers: r.headers };
    }
  }
  const PASSWORD = 'a long password';
  const newOwner = async (email: string, name = 'Olivia Owner') => {
    const b = new Browser();
    assert.equal((await b.go('/signup', { name, email, phone: '', password: PASSWORD })).to, '/home');
    return b;
  };
  /** An owner who can receive money. */
  const owner = async (email: string, name?: string) => {
    const b = await newOwner(email, name), { to } = await b.go('/payout', {});
    if (to === '/practice-account') await b.go(to, {});
    assert.equal((await b.go('/payout/done')).to, '/cases/new?ok=payout');
    return b;
  };
  const staff = async () => {
    const { inviteStaff } = await import('../src/auth.ts');
    const link = await inviteStaff('Siti Staff', 'staff@example.com'), b = new Browser();
    await b.go(link!, { password: PASSWORD });
    assert.equal((await b.go('/login', { email: 'staff@example.com', password: PASSWORD })).to, '/staff');
    return b;
  };
  const newCase = async (b: Browser, more: Record<string, string | File> = {}) => {
    const { today } = await import('../src/time.ts');
    const r = await b.go('/cases/new', {
      property: 'A-12-3, Residensi Mawar', tenant_name: 'Tan Wei Ming 陈伟明', tenant_email: 'tenant@example.com', tenant_phone: '012-345 6789', pay_for: 'Monthly rent', note: '',
      amount: '1,500.00', period: 'month', first_on: today(), last_on: '', remind_days: '3', ...more,
    });
    assert.equal(r.status, 303, r.text.match(/class="error"[^>]*>([^<]*)/)?.[1]);
    const id = r.to.match(/cases\/([0-9a-f-]+)/)![1], c = (await db.one('SELECT * FROM cases WHERE id = $1', [id]))!;
    return { id, link: `/invite/${c.link_token}`, c };
  };
  const join = async (link: string, name = 'Tan Wei Ming') => {
    const b = new Browser();
    assert.equal((await b.go(`${link}/signup`, { name, phone: '', password: PASSWORD })).to, link);
    return b;
  };
  const addCard = async (b: Browser, link: string, card: string) => {
    const r = await b.go(`${link}/agree`, { agree: 'yes' });
    assert.match(r.to, /^\/practice-card\//);
    return b.go((await b.go(r.to, { card })).to);
  };
  const payments = (id: string) => db.all('SELECT * FROM payments WHERE case_id = $1 ORDER BY seq', [id]);
  return { ...db, Browser, PASSWORD, newOwner, owner, staff, newCase, join, addCard, payments, stop };
}
