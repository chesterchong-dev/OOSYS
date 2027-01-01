// Clicks through the whole system in a real browser, on a computer and on a phone, and saves pictures in screens/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium } = createRequire(import.meta.url)('playwright') as any;
const PORT = 4299, BASE = `http://localhost:${PORT}`, mails: string[] = [];
mkdirSync('screens', { recursive: true });

// A tiny mail server that accepts everything.
const smtp = net.createServer((s) => {
  let data = false, text = '';
  s.write('220 test\r\n');
  s.on('data', (d) => {
    for (const line of d.toString().split('\r\n')) {
      if (data) { if (line === '.') { data = false; mails.push(text); text = ''; s.write('250 ok\r\n'); } else text += `${line}\n`; continue; }
      if (/^DATA/i.test(line)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n'); else if (line) s.write('250 ok\r\n');
    }
  });
  s.on('error', () => {});
}).listen(4298);

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://app:app@localhost:5432/rent_test';
assert.match(new URL(process.env.DATABASE_URL).pathname, /_test$/);
process.env.PUBLIC_URL = BASE;
const { migrate, pool } = await import('../src/db.ts');
await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
await migrate();
const { inviteStaff } = await import('../src/auth.ts');
const staffLink = await inviteStaff('Siti Aminah', 'siti@example.com');
const app = spawn('node', ['src/index.ts'], { env: { ...process.env, PORT: String(PORT), SMTP_URL: 'smtp://localhost:4298' }, stdio: 'inherit' });
await new Promise((r) => { setTimeout(r, 2000); });
const browser = await chromium.launch();
const problems: string[] = [];
async function person(phone = false) {
  const context = await browser.newContext({ viewport: phone ? { width: 375, height: 760 } : { width: 1280, height: 860 }, acceptDownloads: true });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on('console', (m: { type(): string; text(): string }) => { if (m.type() === 'error') problems.push(m.text()); });
  p.on('pageerror', (e: Error) => problems.push(e.message));
  return p;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function shot(p: any, name: string) {
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} is wider than the screen`);
  await p.screenshot({ path: `screens/${name}.png`, fullPage: true });
}
const day = (n: number) => new Date(Date.now() + 8 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
try {
  const owner = await person(), tenant = await person(true), staff = await person();
  await owner.goto(BASE); await shot(owner, '01-start');
  await owner.click('text=I own a property');
  await owner.fill('[name=name]', 'Olivia Lim'); await owner.fill('[name=email]', 'olivia@example.com'); await owner.fill('[name=password]', 'a long password');
  await owner.click('text=Make my account'); await shot(owner, '02-owner-empty');
  await owner.click('main >> text=Receive money'); await shot(owner, '02b-receive-money'); await owner.click('text=Set up my account'); await owner.click('text=Open my practice account'); await owner.waitForSelector('text=You can now receive money');
  const makeCase = async (property: string, tenantName: string, mail: string, amount: string) => {
    await owner.goto(`${BASE}/cases/new`);
    await owner.fill('[name=property]', property); await owner.fill('[name=tenant_name]', tenantName); await owner.fill('[name=tenant_email]', mail); await owner.fill('[name=tenant_phone]', '012-345 6789');
    await owner.fill('[name=amount]', amount); await owner.fill('[name=first_on]', day(0)); await owner.fill('[name=last_on]', day(364));
    await owner.setInputFiles('[name=file]', { name: 'Tenancy agreement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    assert.match(await owner.textContent('[data-summary]'), new RegExp(`${tenantName} pays RM `));
  };
  await makeCase('A-12-3, Residensi Mawar, Kuala Lumpur', 'Tan Wei Ming 陈伟明', 'weiming@example.com', '1800');
  await shot(owner, '03-new-case');
  await owner.click('text=Create the case and the link'); await shot(owner, '04-link');
  const link = await owner.inputValue('#link'), caseUrl = owner.url().split('?')[0];

  await tenant.goto(link); await shot(tenant, '05-tenant-link');
  await tenant.fill('[name=password]', 'a long password'); await tenant.click('button:text("Continue")');
  await tenant.check('[name=agree]'); await shot(tenant, '06-tenant-agree');
  await tenant.click('text=Continue to the card page'); await tenant.check('[value=second]'); await shot(tenant, '07-practice-card');
  await tenant.click('text=Save this card'); await shot(tenant, '08-tenant-failed');
  await owner.goto(caseUrl); await shot(owner, '09-owner-failed');

  await makeCase('Lot 8, Jalan Ampang', 'Nurul Huda', 'nurul@example.com', '2450.50'); await owner.click('text=Create the case and the link');
  await staff.goto(BASE + staffLink); await staff.fill('[name=password]', 'a long password'); await staff.click('button:text("Save")');
  await staff.fill('[name=email]', 'siti@example.com'); await staff.fill('[name=password]', 'a long password'); await staff.click('button:text("Sign in")');
  await shot(staff, '10-staff');
  await staff.goto(`${BASE}/staff/practice`); await staff.click('text=Go to the next day'); await shot(staff, '11-practice');
  await tenant.goto(caseUrl); await shot(tenant, '12-tenant-paid');
  const [download] = await Promise.all([tenant.waitForEvent('download'), tenant.click('text=Receipt RCP-')]);
  await download.saveAs('screens/receipt.pdf');
  await tenant.goto(`${BASE}/notices`); await shot(tenant, '13-messages');
  await owner.goto(`${BASE}/home`); await shot(owner, '14-owner-home'); await owner.goto(caseUrl); await owner.click('summary:text("Cancel")'); await shot(owner, '15-owner-case');
  for (const [path, name] of [['cases', '16-staff-cases'], ['payments', '17-staff-payments'], ['people', '18-staff-people'], ['emails', '19-staff-emails']]) { await staff.goto(`${BASE}/staff/${path}`); await shot(staff, name); }
  for (const p of [owner, staff]) { await p.setViewportSize({ width: 375, height: 760 }); await p.goto(caseUrl); await shot(p, p === owner ? '20-owner-phone' : '21-staff-phone'); }
  await staff.goto(`${BASE}/staff`); await shot(staff, '22-staff-phone');
  await new Promise((r) => { setTimeout(r, 11_000); });
  assert.ok(mails.some((m) => /To: weiming@example.com/.test(m) && m.includes('/invite/')), 'the tenant got the link by email');
  assert.ok(mails.some((m) => /To: olivia@example.com/.test(m) && /Subject: Payment received/.test(m)), 'the owner got an email about the payment');
  assert.deepEqual(problems, []);
  console.log(`All screens work. ${mails.length} emails arrived.`);
} finally { await browser.close(); app.kill(); smtp.close(); await pool.end(); }
