// Stripe is played by a small server here, so that every bad moment can be made on purpose.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { boot } from './helpers.ts';

type Mode = 'ok' | 'declined' | 'lost' | 'down' | 'processing' | 'gone' | 'stopped';
let mode: Mode = 'ok', charged = 0;
const seen = new Map<string, { status: number; json: object }>(), asked: { path: string; key: string; account: string; body: URLSearchParams }[] = [];
const fake = http.createServer(async (req, res) => {
  let text = '';
  for await (const d of req) text += d;
  const path = req.url!, key = String(req.headers['idempotency-key'] ?? ''), send = (status: number, json: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
  asked.push({ path, key, account: String(req.headers['stripe-account'] ?? ''), body: new URLSearchParams(text) });
  if (path === '/v1/accounts') return send(200, { id: 'acct_1' });
  if (path === '/v1/account_links') return send(200, { url: 'https://connect.stripe.com/setup/x' });
  if (path === '/v1/accounts/acct_1') return send(200, { charges_enabled: mode !== 'stopped' });
  // Everything about the tenant must happen inside the account of the owner.
  if (req.headers['stripe-account'] !== 'acct_1') return send(400, { error: { message: 'wrong account' } });
  if (mode === 'stopped' && path === '/v1/payment_intents') return send(400, { error: { type: 'invalid_request_error', message: 'Your account cannot currently make live charges.' } });
  if (path === '/v1/customers') return send(200, { id: 'cus_1' });
  if (path === '/v1/checkout/sessions') return send(200, { id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' });
  if (path.startsWith('/v1/checkout/sessions/cs_1')) return send(200, { status: 'complete', customer: 'cus_1', setup_intent: { status: 'succeeded', payment_method: { id: 'pm_1', card: { brand: 'visa', last4: '4242' } } } });
  if (path.startsWith('/v1/payment_intents/')) { if (mode === 'ok') charged++; return send(200, { id: 'pi_slow', status: mode === 'ok' ? 'succeeded' : 'processing' }); }
  if (mode === 'down') return send(503, { error: { message: 'down' } });
  // Like the real one: the same key gives the same answer, and money moves once.
  let answer = seen.get(key);
  if (!answer) {
    if (mode === 'ok' || mode === 'lost') charged++;
    answer = mode === 'declined' ? { status: 402, json: { error: { code: 'card_declined', decline_code: 'insufficient_funds', payment_intent: { id: 'pi_no' } } } }
      : mode === 'processing' ? { status: 200, json: { id: 'pi_slow', status: 'processing' } }
        : mode === 'gone' ? { status: 400, json: { error: { type: 'invalid_request_error', message: 'No such payment method' } } } : { status: 200, json: { id: 'pi_yes', status: 'succeeded' } };
    if (mode !== 'processing') seen.set(key, answer);
  }
  if (mode === 'lost') return res.destroy();
  send(answer.status, answer.json);
});

let t: Awaited<ReturnType<typeof boot>>, billing: typeof import('../src/billing.ts'), n = 0;
before(async () => {
  await new Promise<void>((done) => { fake.listen(0, '127.0.0.1', done); });
  process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  process.env.STRIPE_API_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  t = await boot();
  billing = await import('../src/billing.ts');
});
after(async () => { fake.closeAllConnections(); fake.close(); await t.stop(); });
async function setup(m: Mode) {
  mode = m; charged = 0; n++;
  const owner = await t.owner(`o${n}@example.com`), k = await t.newCase(owner, { tenant_email: `t${n}@example.com` }), tenant = await t.join(k.link);
  assert.equal((await tenant.go(`${k.link}/agree`, { agree: 'yes' })).to, 'https://checkout.stripe.com/c/cs_1');
  const visit = (await t.one('SELECT id FROM card_visits WHERE case_id = $1', [k.id]))!.id;
  assert.match((await tenant.go(`/card-done/${visit}`)).to, m === 'declined' || m === 'gone' ? /ok=card/ : /ok=setup/);
  const pay = async () => (await t.payments(k.id))[0];
  const later = (time: string) => t.pool.query(`UPDATE attempts SET asked_at = now() - interval '10 minutes', started_at = started_at - interval '${time}' WHERE payment_id = (SELECT id FROM payments WHERE case_id = $1 AND seq = 0)`, [k.id]);
  return { k, tenant, pay, later };
}

test('a payment is charged in sen, off session, with the attempt as key', async () => {
  const { pay } = await setup('ok'), p = await pay(), a = (await t.one('SELECT * FROM attempts WHERE payment_id = $1', [p.id]))!, r = asked.findLast((x) => x.path === '/v1/payment_intents')!;
  assert.equal(p.status, 'paid');
  assert.deepEqual([r.key, r.body.get('amount'), r.body.get('currency'), r.body.get('off_session'), r.body.get('confirm'), r.body.get('payment_method')], [a.id, '150000', 'myr', 'true', 'true', 'pm_1']);
  assert.equal((await t.one('SELECT label FROM cards WHERE id = $1', [a.card_id]))!.label, 'Visa •••• 4242');
});
test('the money is charged in the account of the owner, and the platform takes nothing', async () => {
  const r = asked.findLast((x) => x.path === '/v1/payment_intents')!, a = asked.find((x) => x.path === '/v1/accounts')!;
  assert.equal(r.account, 'acct_1');
  assert.ok(![...r.body.keys()].some((x) => /transfer|fee|on_behalf/.test(x)));
  assert.deepEqual([a.body.get('country'), a.body.get('controller[fees][payer]'), a.body.get('controller[losses][payments]'), a.account], ['MY', 'account', 'stripe', '']);
});
test('the account of the owner is stopped: the payment waits, and is charged once it works again', async () => {
  const { k, pay } = await setup('ok'), owner = k.c.owner_id;
  await t.pool.query("UPDATE payments SET try_on = '2020-01-01' WHERE case_id = $1 AND seq = 1", [k.id]);
  mode = 'stopped'; charged = 0;
  await billing.work(true);
  const second = async () => (await t.payments(k.id))[1];
  assert.deepEqual([(await pay()).status, (await second()).status, (await second()).tries, charged], ['paid', 'scheduled', 0, 0]);
  assert.equal((await t.one('SELECT payout_ready FROM users WHERE id = $1', [owner]))!.payout_ready, false);
  mode = 'ok';
  await t.pool.query("UPDATE users SET payout_checked_at = now() - interval '2 hours' WHERE id = $1", [owner]);
  await billing.checkPayouts(); await billing.work(true);
  assert.deepEqual([(await second()).status, charged], ['paid', 1]);
});
test('the bank says no: failed in plain words', async () => {
  const p = await (await setup('declined')).pay();
  assert.deepEqual([p.status, p.reason], ['failed', 'There is not enough money on the card.']);
});
test('a card that no longer exists: failed, not asked for ever', async () => assert.equal((await (await setup('gone')).pay()).status, 'failed'));

test('the answer is lost after the money moved: nobody can start a second charge, and it ends as paid once', async () => {
  const { pay, later, tenant, k } = await setup('lost');
  let p = await pay();
  assert.equal(p.status, 'charging');
  await tenant.go(`/cases/${k.id}/payments/${p.id}/pay`, {});
  await billing.work(true);
  mode = 'ok';
  await later('10 minutes');
  await billing.work(true);
  p = await pay();
  assert.deepEqual([p.status, charged], ['paid', 1]);
  assert.equal((await t.all('SELECT 1 FROM attempts WHERE payment_id = $1', [p.id])).length, 1);
});
test('Stripe is down: nothing is called failed, and it is asked again', async () => {
  const { pay, later } = await setup('down');
  assert.equal((await pay()).status, 'charging');
  mode = 'ok';
  await later('10 minutes'); await billing.work(true);
  assert.deepEqual([(await pay()).status, charged], ['paid', 1]);
});
test('the bank needs time: the same payment is looked up, not made again', async () => {
  const { pay, later } = await setup('processing');
  assert.equal((await pay()).status, 'charging');
  await later('30 hours'); await billing.work(true);
  assert.equal((await pay()).status, 'charging');
  mode = 'ok';
  await later('1 hour'); await billing.work(true);
  assert.deepEqual([(await pay()).status, charged], ['paid', 1]);
});
test('no answer for a day: it is not charged again by itself, staff decide', async () => {
  const { pay, later, k } = await setup('down'), staff = await t.staff();
  mode = 'ok'; await later('25 hours'); await billing.work(true); await billing.work(true);
  let p = await pay();
  assert.deepEqual([p.status, charged], ['check', 0]);
  assert.match((await staff.go(`/cases/${k.id}`)).text, /Was the money received/);
  await staff.go(`/cases/${k.id}/payments/${p.id}/check`, { received: 'yes' });
  p = await pay();
  assert.equal(p.status, 'paid');
});
test('practice screens do not exist with a real payment company', async () => {
  const b = new t.Browser();
  await b.go('/login', { email: 'staff@example.com', password: t.PASSWORD });
  for (const path of ['/staff/practice', '/practice-card/x']) assert.equal((await b.go(path)).status, 404);
  assert.ok(!(await b.go('/staff/emails')).text.includes('/invite/'));
});
