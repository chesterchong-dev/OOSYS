import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { boot } from './helpers.ts';

let t: Awaited<ReturnType<typeof boot>>;
let time: typeof import('../src/time.ts'), billing: typeof import('../src/billing.ts');
before(async () => { t = await boot(); time = await import('../src/time.ts'); billing = await import('../src/billing.ts'); });
after(() => t.stop());
const nextDay = async (n = 1) => { for (; n > 0; n--) { await time.moveClock(1); await billing.work(true); } };
const notices = (email: string, title: string) => t.all('SELECT n.* FROM notices n JOIN users u ON u.id = n.user_id WHERE u.email = $1 AND n.title LIKE $2', [email, `${title}%`]);

test('due days: the 31st comes back after a short month, also in a leap year', () => {
  assert.deepEqual([0, 1, 2, 3].map((n) => time.dueDay('2027-01-31', 'month', n)), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(time.dueDay('2028-01-31', 'month', 1), '2028-02-29');
  assert.equal(time.dueDay('2027-11-30', 'quarter', 1), '2028-02-29');
  assert.equal(time.dueDay('2027-12-29', 'week', 1), '2028-01-05');
  assert.equal(time.dueDay('2028-02-29', 'year', 1), '2029-02-28');
  assert.equal(time.isDay('2027-02-30'), false);
});

test('the whole way: case, link, tenant, card, first payment, receipt for both, next month by itself', async () => {
  const owner = await t.owner('o1@example.com'), file = new File(['%PDF-1.4 agreement'], 'agreement 合同.pdf');
  const k = await t.newCase(owner, { tenant_email: 't1@example.com', file });
  assert.match((await owner.go(`/cases/${k.id}`)).text, /Send this link to your tenant/);
  assert.equal((await t.one("SELECT url FROM emails WHERE to_email = 't1@example.com'"))!.url, `http://rent.test${k.link}`);

  const tenant = await t.join(k.link);
  const agree = (await tenant.go(k.link)).text;
  assert.match(agree, /RM 1,500\.00 will be charged today/);
  assert.match((await t.addCard(tenant, k.link, 'ok')).to, /ok=setup/);

  let p = await t.payments(k.id);
  assert.deepEqual(p.map((x) => x.status), ['paid', 'scheduled']);
  assert.equal(p[0].amount, 150000);
  for (const b of [owner, tenant]) {
    const page = (await b.go(`/cases/${k.id}`)).text, receipt = page.match(/\/files\/[0-9a-f-]+(?=">Receipt)/)![0];
    const r = await b.go(receipt);
    assert.equal(r.data.subarray(0, 5).toString(), '%PDF-');
    assert.match(r.headers.get('content-disposition')!, /^attachment; filename="RCP-\d{6}\.pdf"/);
    const agreement = await t.one('SELECT id FROM files WHERE case_id = $1 AND payment_id IS NULL', [k.id]);
    assert.equal((await b.go(`/files/${agreement!.id}`)).text, '%PDF-1.4 agreement');
  }
  assert.equal((await notices('o1@example.com', 'Payment received')).length, 1);
  assert.equal((await notices('t1@example.com', 'Payment successful')).length, 1);

  // Reminder 3 days before, once; then the charge on the day itself.
  while (time.addDays(time.today(), 4) < p[1].due_on) await nextDay();
  assert.equal((await notices('t1@example.com', 'Reminder')).length, 0);
  await nextDay(2);
  assert.equal((await notices('t1@example.com', 'Reminder')).length, 1);
  await nextDay();
  assert.equal((await t.payments(k.id))[1].status, 'scheduled');
  await nextDay();
  p = await t.payments(k.id);
  assert.deepEqual(p.map((x) => x.status), ['paid', 'paid', 'scheduled']);
  await billing.work(true); await billing.work(true);
  assert.equal((await t.one("SELECT count(*) AS n FROM attempts a JOIN payments p ON p.id = a.payment_id WHERE p.case_id = $1", [k.id]))!.n, 2);
});

test('failed payment: both are told, it is tried again one day later, and then it is paid', async () => {
  const owner = await t.owner('o2@example.com'), k = await t.newCase(owner, { tenant_email: 't2@example.com' });
  await t.addCard(await t.join(k.link), k.link, 'second');
  let [p] = await t.payments(k.id);
  assert.equal(p.status, 'failed');
  assert.equal(p.try_on, time.addDays(time.today(), 1));
  for (const who of ['o2@example.com', 't2@example.com']) {
    assert.match((await notices(who, 'Payment failed'))[0].body, /not enough money[\s\S]*We will try again on/);
    assert.equal((await t.all("SELECT 1 FROM emails WHERE to_email = $1 AND subject LIKE 'Payment failed%'", [who])).length, 1);
  }
  await billing.work(true);
  assert.equal((await t.payments(k.id))[0].status, 'failed', 'not again on the same day');
  await nextDay();
  [p] = await t.payments(k.id);
  assert.equal(p.status, 'paid');
});

test('after the last try nothing is charged by itself; the tenant changes the card and pays', async () => {
  const owner = await t.owner('o3@example.com'), k = await t.newCase(owner, { tenant_email: 't3@example.com' }), tenant = await t.join(k.link);
  await t.addCard(tenant, k.link, 'poor');
  await nextDay(6);
  let [p] = await t.payments(k.id);
  assert.deepEqual([p.status, p.tries, p.try_on], ['failed', 4, null]);
  const pay = `/cases/${k.id}/payments/${p.id}/pay`;
  await tenant.go(pay, {});
  [p] = await t.payments(k.id);
  assert.deepEqual([p.status, p.tries, p.try_on], ['failed', 4, null]);
  const r = await tenant.go(`/cases/${k.id}/card`, {});
  assert.match((await tenant.go((await tenant.go(r.to, { card: 'ok' })).to)).to, /ok=card/);
  assert.match((await tenant.go(pay, {})).to, /ok=paid/);
  await tenant.go(pay, {});
  assert.equal((await t.all("SELECT 1 FROM attempts WHERE payment_id = $1 AND status = 'paid'", [p.id])).length, 1);
});

test('many at the same moment: one payment is charged once', async () => {
  const owner = await t.owner('o4@example.com'), k = await t.newCase(owner, { tenant_email: 't4@example.com' }), tenant = await t.join(k.link);
  await t.addCard(tenant, k.link, 'poor');
  await t.pool.query("UPDATE cards SET method_ref = 'ok' WHERE id = (SELECT card_id FROM cases WHERE id = $1)", [k.id]);
  await time.moveClock(1);
  const [p] = await t.payments(k.id);
  await Promise.all([billing.work(true), billing.work(true), billing.chargeDue(), ...[1, 2, 3].map(() => tenant.go(`/cases/${k.id}/payments/${p.id}/pay`, {}))]);
  assert.equal((await t.all("SELECT 1 FROM attempts WHERE payment_id = $1 AND status = 'paid'", [p.id])).length, 1);
  assert.equal((await t.all('SELECT 1 FROM files WHERE payment_id = $1', [p.id])).length, 1);
});

test('late tenant: every missed payment is shown before agreeing, then charged', async () => {
  const owner = await t.owner('o5@example.com'), first = time.today(), k = await t.newCase(owner, { tenant_email: 't5@example.com', period: 'week', last_on: time.addDays(first, 21) });
  await time.moveClock(15);
  const tenant = await t.join(k.link);
  assert.match((await tenant.go(k.link)).text, /RM 4,500\.00 will be charged today[\s\S]*3 payments/);
  await t.addCard(tenant, k.link, 'ok');
  assert.deepEqual((await t.payments(k.id)).map((p) => p.status), ['paid', 'paid', 'paid', 'scheduled']);
  await nextDay(6);
  assert.equal((await t.one('SELECT status FROM cases WHERE id = $1', [k.id]))!.status, 'completed');
  await nextDay(20);
  assert.equal((await t.payments(k.id)).length, 4);
});

test('cancel one payment, remove the card, end the case', async () => {
  const owner = await t.owner('o6@example.com'), k = await t.newCase(owner, { tenant_email: 't6@example.com', period: 'week' }), tenant = await t.join(k.link);
  await t.addCard(tenant, k.link, 'ok');
  const p = (await t.payments(k.id))[1];
  assert.equal((await owner.go(`/cases/${k.id}/payments/${p.id}/cancel`, { reason: '' })).status, 400);
  await owner.go(`/cases/${k.id}/payments/${p.id}/cancel`, { reason: 'Paid in cash' });
  await nextDay(7);
  assert.deepEqual((await t.payments(k.id)).map((x) => x.status), ['paid', 'cancelled', 'scheduled']);
  await tenant.go(`/cases/${k.id}/card/remove`, {});
  assert.equal((await notices('o6@example.com', 'Tan Wei Ming 陈伟明 removed')).length, 1);
  await nextDay(7);
  const third = (await t.payments(k.id))[2];
  assert.equal(third.status, 'failed');
  assert.match(third.reason, /no payment details/);
  await owner.go(`/cases/${k.id}/end`, {});
  await nextDay(8);
  assert.deepEqual((await t.payments(k.id)).map((x) => x.status), ['paid', 'cancelled', 'cancelled', 'cancelled']);
  assert.equal((await tenant.go(k.link)).status, 404);
});

test('nobody sees or changes what is not theirs', async () => {
  const owner = await t.owner('o7@example.com'), other = await t.owner('o8@example.com'), k = await t.newCase(owner, { tenant_email: 't7@example.com', file: new File(['x'], 'a.pdf') });
  const wrong = await t.newCase(other, { tenant_email: 't8@example.com' }), stranger = await t.join(wrong.link), tenant = await t.join(k.link), staff = await t.staff(), nobody = new t.Browser();
  await t.addCard(tenant, k.link, 'ok');
  const [p0, p1] = await t.payments(k.id), file = (await t.one('SELECT id FROM files WHERE case_id = $1 AND payment_id IS NULL', [k.id]))!.id, receipt = (await t.one('SELECT id FROM files WHERE payment_id = $1', [p0.id]))!.id;
  for (const b of [other, stranger]) {
    for (const path of [`/cases/${k.id}`, `/files/${file}`, `/files/${receipt}`, '/staff', '/staff/cases', '/staff/people', '/staff/emails', '/staff/practice']) assert.equal((await b.go(path)).status, 404, path);
    for (const path of ['edit', 'end', 'send', 'card', 'card/remove', 'files', `payments/${p1.id}/cancel`, `payments/${p1.id}/pay`]) assert.equal((await b.go(`/cases/${k.id}/${path}`, { reason: 'x' })).status, 404, path);
    assert.equal((await b.go(`/files/${file}/remove`, {})).status, 404);
  }
  // A payment of another case cannot be reached through the own case.
  assert.equal((await other.go(`/cases/${wrong.id}/payments/${p1.id}/cancel`, { reason: 'x' })).status, 409);
  for (const path of [`/cases/${k.id}`, `/files/${file}`, '/home', '/staff']) assert.match((await nobody.go(path)).to, /^\/login/);
  // The tenant cannot do what belongs to the owner, and the other way round.
  for (const path of ['end', `payments/${p1.id}/cancel`, 'edit']) assert.equal((await tenant.go(`/cases/${k.id}/${path}`, { reason: 'x' })).status, 404);
  for (const path of ['card', 'card/remove', `payments/${p1.id}/pay`]) assert.equal((await owner.go(`/cases/${k.id}/${path}`, {})).status, 404);
  assert.equal((await tenant.go(`/files/${file}/remove`, {})).status, 404);
  assert.equal((await owner.go(`/files/${receipt}/remove`, {})).status, 404);
  // A payment that is not due yet cannot be charged early.
  await tenant.go(`/cases/${k.id}/payments/${p1.id}/pay`, {});
  assert.equal((await t.payments(k.id))[1].status, 'scheduled');
  // Staff see everything.
  for (const path of [`/cases/${k.id}`, `/files/${file}`, `/files/${receipt}`, '/staff', '/staff/cases?q=mawar', '/staff/payments?status=paid', '/staff/people?q=o7', '/staff/emails']) assert.equal((await staff.go(path)).status, 200, path);

  // The link of one tenant is useless for another account.
  const fresh = await t.newCase(owner, { tenant_email: 't9@example.com' });
  assert.match((await stranger.go(fresh.link)).text, /This link is for someone else/);
  await stranger.go(`${fresh.link}/agree`, { agree: 'yes' });
  assert.equal((await t.one('SELECT tenant_id FROM cases WHERE id = $1', [fresh.id]))!.tenant_id, null);
  // Changing the case kills the old link.
  const c = fresh.c;
  assert.match((await owner.go(`/cases/${fresh.id}/edit`, { property: c.property, tenant_name: 'New', tenant_email: 't10@example.com', tenant_phone: '', pay_for: 'Rent', amount: '20', period: 'month', first_on: time.today(), last_on: '', remind_days: '0', note: '' })).to, /ok=changed/);
  assert.equal((await new t.Browser().go(fresh.link)).status, 404);
  assert.equal((await owner.go(`/cases/${k.id}/edit`)).status, 409, 'agreed terms can not be changed');

  // Stopping an owner signs them out and holds all charges of their cases.
  const id = (await t.one("SELECT id FROM users WHERE email = 'o7@example.com'"))!.id;
  await staff.go(`/staff/people/${id}/suspend`, {});
  assert.match((await owner.go('/home')).to, /^\/login/);
  await nextDay(32);
  assert.equal((await t.payments(k.id))[1].status, 'scheduled');
  await staff.go(`/staff/people/${id}/restore`, {});
  await billing.work(true);
  assert.equal((await t.payments(k.id))[1].status, 'paid');
});

test('safety of forms, sign in and text from people', async () => {
  const b = await t.owner('o11@example.com', '<b>Eve</b>');
  const k = await t.newCase(b, { tenant_email: 't11@example.com', property: '<script>alert(1)</script>"x' });
  const page = (await b.go(`/cases/${k.id}`)).text;
  assert.ok(!page.includes('<script>alert') && !page.includes('<b>Eve'));
  for (const origin of ['https://evil.example', '']) assert.equal((await b.go(`/cases/${k.id}/end`, {}, origin)).status, 403);
  const bad = async (more: Record<string, string>) => (await b.go('/cases/new', { property: 'x', tenant_name: 'x', tenant_email: 'x@example.com', tenant_phone: '', pay_for: 'x', note: '', amount: '100', period: 'month', first_on: time.today(), last_on: '', remind_days: '3', ...more })).status;
  for (const more of [{ amount: '-5' }, { amount: '1.999' }, { amount: '1' }, { amount: '1e5' }, { amount: '999999' }, { first_on: '2020-01-01' }, { first_on: '2027-02-31' }, { last_on: '2026-01-01' }, { period: 'day' }, { tenant_email: 'o11@example.com' }, { tenant_email: 'no' }, { property: '' }]) assert.equal(await bad(more as never), 200, JSON.stringify(more));
  assert.equal((await b.go(`/cases/${k.id}/files`, { file: new File(['x'], 'virus.html') })).status, 400);
  assert.equal((await b.go(`/cases/${k.id}/files`, { file: new File([new Uint8Array(11e6)], 'big.pdf') }).catch(() => ({ status: 413 }))).status, 413);
  const x = new t.Browser();
  for (let i = 0; i < 10; i++) assert.match((await x.go('/login', { email: 'o11@example.com', password: 'wrong' })).text, /not right/);
  assert.match((await x.go('/login', { email: 'o11@example.com', password: t.PASSWORD })).text, /Too many tries/);
  assert.equal((await b.go('/login', { email: 'o8@example.com', password: t.PASSWORD, next: '//evil.example' })).to, '/home');
  // A password link works once and signs out everywhere.
  await x.go('/forgot', { email: 'o6@example.com' });
  const link = (await t.one("SELECT url FROM emails WHERE to_email = 'o6@example.com' AND subject = 'Choose a new password'"))!.url;
  assert.equal((await x.go(link, { password: 'another password' })).to, '/login?ok=password');
  assert.equal((await x.go(link)).status, 404);
  assert.equal((await x.go('/login', { email: 'o6@example.com', password: 'another password' })).to, '/home');
});

test('the rent goes to the owner: no case without an account, and charges wait while it is stopped', async () => {
  const { setPretendAccount } = await import('../src/gateway/pretend.ts');
  const fresh = await t.newOwner('o20@example.com');
  assert.match((await fresh.go('/home')).text, /choose where your rent goes/);
  assert.equal((await fresh.go('/cases/new')).to, '/payout');
  assert.equal((await fresh.go('/cases/new', { property: 'x' })).to, '/payout');
  await fresh.go('/payout', {});
  assert.equal((await fresh.go('/payout/done')).to, '/payout', 'not finished');

  const owner = await t.owner('o21@example.com'), k = await t.newCase(owner, { tenant_email: 't21@example.com', period: 'week' }), tenant = await t.join(k.link);
  const me = async () => (await t.one("SELECT * FROM users WHERE email = 'o21@example.com'"))!;
  await t.addCard(tenant, k.link, 'ok');
  assert.equal((await t.one('SELECT account FROM cards c JOIN cases k ON k.card_id = c.id WHERE k.id = $1', [k.id]))!.account, (await me()).payout_account);
  await setPretendAccount((await me()).payout_account, false);
  await nextDay(8);
  const p = (await t.payments(k.id))[1];
  assert.deepEqual([p.status, p.tries], ['scheduled', 0], 'the tenant is not blamed');
  assert.equal((await me()).payout_ready, false);
  assert.equal((await notices('o21@example.com', 'Your account can not take payments')).length, 1);
  assert.equal((await notices('t21@example.com', 'Payment failed')).length, 0);
  assert.match((await tenant.go(`/cases/${k.id}`)).text, /You do not need to do anything/);
  await setPretendAccount((await me()).payout_account, true);
  await t.pool.query("UPDATE users SET payout_checked_at = now() - interval '2 hours'");
  await billing.checkPayouts(); await billing.work(true);
  assert.equal((await t.payments(k.id))[1].status, 'paid');
});
