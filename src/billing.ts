// Due payments, charging, trying again, receipts and reminders.
//
// The rule that protects tenants from paying twice: an attempt is saved first, and only then is the payment company
// asked, with the id of the attempt as the key. If the answer is lost, the same attempt is asked again with the same key.
// A new attempt is impossible (also in the database) while one is open or after one was paid.
import { config } from './config.ts';
import { all, one, pool, transaction, type Db, type Row } from './db.ts';
import { gateway } from './gateway/index.ts';
import type { Answer } from './gateway/types.ts';
import { history, notify, notifyStaff } from './notify.ts';
import { receiptPdf } from './receipt.ts';
import { addDays, dayOf, dueDay, hourNow, money, now, showDay, today } from './time.ts';

export const caseNo = (n: number) => `C-${String(n).padStart(4, '0')}`;
const NO_CARD = 'There are no payment details for this case.';

/** Makes all payments that are due by now, and the next one after that. */
export async function planPayments(db: Db, caseId: string) {
  const c = await one("SELECT * FROM cases WHERE id = $1 AND status = 'active' FOR UPDATE", [caseId], db);
  if (!c) return;
  const last = await one('SELECT seq, due_on FROM payments WHERE case_id = $1 ORDER BY seq DESC LIMIT 1', [caseId], db);
  let seq = last ? last.seq + 1 : 0, before = last?.due_on as string | undefined;
  const t = today();
  while (!before || before <= t) {
    const due = dueDay(c.first_on, c.period, seq);
    if (c.last_on && due > c.last_on) break;
    await db.query('INSERT INTO payments (case_id, seq, due_on, amount, try_on) VALUES ($1, $2, $3, $4, $3)', [caseId, seq, due, c.amount]);
    before = due; seq++;
  }
  const open = await one("SELECT 1 FROM payments WHERE case_id = $1 AND status NOT IN ('paid', 'cancelled')", [caseId], db);
  const more = !c.last_on || dueDay(c.first_on, c.period, seq) <= c.last_on;
  if (!open && !more) {
    await db.query("UPDATE cases SET status = 'completed' WHERE id = $1", [caseId]);
    await history(db, caseId, 'System', 'All payments are done. The case is completed.');
    for (const u of [c.owner_id, c.tenant_id]) await notify(db, u, caseId, 'good', `All payments for ${c.property} are done`, `Case ${caseNo(c.number)} is completed. The card will not be charged again.`);
  }
}

/** Days and amounts that are already due when the tenant accepts. Shown before they agree. */
export function dueAtStart(c: Row): string[] {
  const days: string[] = [];
  for (let seq = 0; seq < 1000; seq++) {
    const due = dueDay(c.first_on, c.period, seq);
    if (due > today() || (c.last_on && due > c.last_on)) break;
    days.push(due);
  }
  return days;
}

const info = `SELECT p.*, c.number, c.property, c.pay_for, c.owner_id, c.tenant_id, c.tenant_name, c.card_id, c.status AS case_status, o.name AS owner_name, o.payout_account
  FROM payments p JOIN cases c ON c.id = p.case_id JOIN users o ON o.id = c.owner_id`;

async function failed(db: Db, p: Row, reason: string, manual: boolean) {
  const tries = p.tries + (manual ? 0 : 1), t = today();
  const live = (await one('SELECT status FROM cases WHERE id = $1', [p.case_id], db))!.status === 'active';
  // A try by hand does not use up an automatic one.
  const tryOn: string | null = !live ? null : manual ? (p.try_on && p.try_on <= t ? addDays(t, 1) : p.try_on) : tries <= config.maxRetries ? addDays(t, 1) : null;
  await db.query("UPDATE payments SET status = 'failed', tries = $2, try_on = $3, reason = $4 WHERE id = $1", [p.id, tries, tryOn, reason]);
  const next = tryOn ? `We will try again on ${showDay(tryOn)}.` : 'We will not try again automatically.';
  const what = `${money(p.amount)} for ${p.property} (${p.pay_for}, due ${showDay(p.due_on)})`;
  await history(db, p.case_id, 'System', `Payment of ${money(p.amount)} due ${showDay(p.due_on)} failed. ${reason} ${next}`);
  await notify(db, p.tenant_id, p.case_id, 'bad', `Payment failed: ${money(p.amount)}`, `${what} could not be paid. ${reason}\n${next} You can also pay now or change your card.`);
  await notify(db, p.owner_id, p.case_id, 'bad', `Payment failed: ${money(p.amount)}`, `${what} from ${p.tenant_name} could not be paid. ${reason}\n${next} The tenant has been told.`);
  await notifyStaff(db, p.case_id, 'bad', `Payment failed: ${money(p.amount)}`, `${what} from ${p.tenant_name}. ${reason} ${next}`);
}

async function paid(db: Db, p: Row, method: string, ref: string) {
  const at = now();
  await db.query("UPDATE payments SET status = 'paid', try_on = NULL, reason = NULL, paid_at = $2 WHERE id = $1", [p.id, at]);
  const no = (await one("SELECT nextval('receipt_numbers') AS n", [], db))!.n as number, name = `RCP-${String(no).padStart(6, '0')}`;
  const pdf = await receiptPdf({
    no: name, paidOn: showDay(dayOf(at)), tenant: p.tenant_name, owner: p.owner_name, property: p.property, payFor: p.pay_for,
    due: showDay(p.due_on), caseNo: caseNo(p.number), amount: money(p.amount), method, ref,
  });
  await db.query(`INSERT INTO files (case_id, payment_id, receipt_no, name, mime, size, data, created_at) VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, $7)`,
    [p.case_id, p.id, no, `${name}.pdf`, pdf.length, pdf, at]);
  await history(db, p.case_id, 'System', `Payment of ${money(p.amount)} due ${showDay(p.due_on)} was paid. Receipt ${name} was made.`);
  const what = `${money(p.amount)} for ${p.property} (${p.pay_for}, due ${showDay(p.due_on)})`;
  await notify(db, p.tenant_id, p.case_id, 'good', `Payment successful: ${money(p.amount)}`, `You paid ${what}. Receipt ${name} is in the case.`);
  await notify(db, p.owner_id, p.case_id, 'good', `Payment received: ${money(p.amount)}`, `${p.tenant_name} paid ${what}. Receipt ${name} is in the case.`);
  await planPayments(db, p.case_id);
}

/** Saves if the owner can take payments. All charges wait while they can not. */
export async function payoutChanged(db: Db, ownerId: string, ready: boolean) {
  const before = (await one('SELECT payout_ready FROM users WHERE id = $1 FOR UPDATE', [ownerId], db))!;
  await db.query('UPDATE users SET payout_ready = $2, payout_checked_at = now() WHERE id = $1', [ownerId, ready]);
  if (before.payout_ready === ready) return;
  for (const c of await all("SELECT id, number, property FROM cases WHERE owner_id = $1 AND status = 'active'", [ownerId], db)) {
    await history(db, c.id, 'System', ready ? 'The owner can take payments again.' : 'The account of the owner can not take payments. All payments wait.');
    if (ready) continue;
    await notify(db, ownerId, c.id, 'bad', 'Your account can not take payments', `The payments for ${c.property} wait until you complete your details under "Receive money".`);
    await notifyStaff(db, c.id, 'bad', 'An owner can not take payments', `The payments of ${caseNo(c.number)}, ${c.property}, wait until the owner completes their details.`);
  }
}
export async function checkPayout(owner: Row) {
  if (!owner.payout_account || owner.payout_gateway !== gateway.name) return false;
  const ready = await gateway.accountReady(owner.payout_account);
  await transaction((db) => payoutChanged(db, owner.id, ready));
  return ready;
}
/** Owners with running cases, each hour: the payment company may have stopped or opened an account. */
export async function checkPayouts() {
  for (const o of await all(`SELECT * FROM users u WHERE payout_account IS NOT NULL AND payout_gateway = $1 AND payout_checked_at < now() - interval '1 hour'
    AND EXISTS (SELECT 1 FROM cases WHERE owner_id = u.id AND status = 'active') ORDER BY payout_checked_at LIMIT 50`, [gateway.name])) {
    await checkPayout(o).catch((e: Error) => console.error('owner account:', e.message));
  }
}

/** Saves the result of an attempt. Harmless if it was already saved. */
async function settle(attemptId: string, answer: Answer) {
  await transaction(async (db) => {
    const a = await one('SELECT a.*, k.label FROM attempts a JOIN cards k ON k.id = a.card_id WHERE a.id = $1 FOR UPDATE OF a', [attemptId], db);
    if (!a || !['started', 'check'].includes(a.status)) return;
    const p = (await one(`${info} WHERE p.id = $1 FOR UPDATE OF p`, [a.payment_id], db))!;
    if (answer.result === 'held') {
      await db.query("UPDATE attempts SET status = 'failed', error = 'The account of the owner can not take payments.', finished_at = now() WHERE id = $1", [a.id]);
      await db.query("UPDATE payments SET status = CASE WHEN tries = 0 THEN 'scheduled' ELSE 'failed' END WHERE id = $1", [p.id]);
      await payoutChanged(db, p.owner_id, false);
      return;
    }
    if (answer.result === 'unknown') {
      // The key is remembered for 24 hours by the payment company. After that, asking again could charge twice.
      const old = !answer.ref && Date.now() - a.started_at.getTime() > 23 * 3_600_000;
      await db.query('UPDATE attempts SET ref = coalesce($2, ref), error = $3, asked_at = now(), status = $4 WHERE id = $1', [a.id, answer.ref, answer.reason, old ? 'check' : 'started']);
      if (!old) return;
      await db.query("UPDATE payments SET status = 'check', reason = $2 WHERE id = $1", [p.id, 'The payment company gave no clear answer.']);
      await history(db, p.case_id, 'System', `No clear answer about the payment due ${showDay(p.due_on)}. Staff must check it.`);
      await notifyStaff(db, p.case_id, 'bad', `Check a payment: ${money(p.amount)}`, `The payment company gave no clear answer about ${caseNo(p.number)}. Look in its dashboard, then record the result in the case.`, true);
      return;
    }
    await db.query('UPDATE attempts SET status = $2, ref = coalesce($3, ref), error = $4, finished_at = now() WHERE id = $1',
      [a.id, answer.result, answer.ref, answer.result === 'failed' ? answer.reason : null]);
    if (answer.result === 'paid') await paid(db, p, a.label, answer.ref || a.ref || '-');
    else await failed(db, p, answer.reason, a.manual);
  });
}

async function ask(attemptId: string) {
  const a = (await one(`SELECT a.id, a.ref, a.status, a.started_at, k.account, k.customer_ref, k.method_ref, p.id AS payment_id, p.amount, p.tries, p.due_on, c.number, c.pay_for, c.property
    FROM attempts a JOIN cards k ON k.id = a.card_id JOIN payments p ON p.id = a.payment_id JOIN cases c ON c.id = p.case_id WHERE a.id = $1`, [attemptId]))!;
  if (a.status !== 'started') return;
  // After a long stop of the system the key may be forgotten: do not ask, let a person look.
  if (!a.ref && Date.now() - a.started_at.getTime() > 23 * 3_600_000) return settle(a.id, { result: 'unknown', reason: 'The system was stopped while it waited for an answer.' });
  const answer: Answer = await gateway.charge({
    account: a.account, key: a.id, ref: a.ref, amount: a.amount, customer: a.customer_ref, method: a.method_ref, paymentId: a.payment_id, tries: a.tries,
    text: `${caseNo(a.number)} ${a.pay_for}, ${a.property}, due ${a.due_on}`.slice(0, 500),
  }).catch((e: Error) => ({ result: 'unknown', reason: e.message, ref: a.ref ?? undefined }));
  await settle(a.id, answer);
}

/** Starts one charge. `where` chooses the payment. Returns its id, or null if there is nothing to do. */
async function start(where: string, values: unknown[], manual: boolean) {
  const todo = await transaction(async (db) => {
    const p = await one(`${info} JOIN users t ON t.id = c.tenant_id WHERE p.status IN ('scheduled', 'failed') AND c.status = 'active'
      AND o.suspended_at IS NULL AND t.suspended_at IS NULL AND o.payout_ready AND o.payout_gateway = '${gateway.name}' AND ${where} ORDER BY p.due_on, p.id LIMIT 1 FOR UPDATE OF p, c SKIP LOCKED`, values, db);
    if (!p) return null;
    const card = p.card_id && await one('SELECT id FROM cards WHERE id = $1 AND gateway = $2 AND account = $3', [p.card_id, gateway.name, p.payout_account], db);
    if (!card) { await failed(db, p, NO_CARD, manual); return { payment: p.id as string, attempt: null }; }
    await db.query("UPDATE payments SET status = 'charging' WHERE id = $1", [p.id]);
    const a = await one('INSERT INTO attempts (payment_id, card_id, manual) VALUES ($1, $2, $3) RETURNING id', [p.id, card.id, manual], db);
    return { payment: p.id as string, attempt: a!.id as string };
  });
  if (todo?.attempt) await ask(todo.attempt);
  return todo?.payment ?? null;
}

/** All payments of today (or of one case, right after the tenant agreed). */
export async function chargeDue(caseId?: string) {
  const seen = new Set<string>();
  for (let n = 0; n < 5000; n++) {
    const id = await start('p.try_on <= $1 AND ($2::uuid IS NULL OR c.id = $2)', [today(), caseId ?? null], false);
    if (!id || seen.has(id)) return;
    seen.add(id);
  }
}
/** The tenant presses "Pay now" for a payment that is due or has failed. */
export const payNow = (paymentId: string, tenantId: string) =>
  start("p.id = $1 AND c.tenant_id = $2 AND (p.status = 'failed' OR p.due_on <= $3)", [paymentId, tenantId, today()], true);

/** Staff looked at the payment company and say what really happened. */
export async function resolveCheck(paymentId: string, received: boolean, who: string) {
  const a = await one("SELECT a.id, p.case_id FROM attempts a JOIN payments p ON p.id = a.payment_id WHERE p.id = $1 AND a.status = 'check'", [paymentId]);
  if (!a) return false;
  await history(pool, a.case_id, who, `Checked the payment with the payment company: the money was ${received ? '' : 'not '}received.`);
  await settle(a.id, received ? { result: 'paid', ref: 'Checked by staff' } : { result: 'failed', reason: 'The payment company did not receive the money.' });
  return true;
}

/** The payment will not be charged, for example because it was paid in cash. */
export async function cancelPayment(paymentId: string, caseId: string, reason: string, who: string) {
  return transaction(async (db) => {
    const p = await one(`UPDATE payments SET status = 'cancelled', try_on = NULL, reason = $3 WHERE id = $1 AND case_id = $2 AND status IN ('scheduled', 'failed') RETURNING *`, [paymentId, caseId, reason], db);
    if (!p) return false;
    const c = (await one('SELECT * FROM cases WHERE id = $1', [caseId], db))!;
    await history(db, caseId, who, `Cancelled the payment of ${money(p.amount)} due ${showDay(p.due_on)}: ${reason}`);
    await notify(db, c.tenant_id, caseId, 'info', `Payment cancelled: ${money(p.amount)}`, `The payment for ${c.property} due ${showDay(p.due_on)} will not be charged. Reason: ${reason}`);
    await planNext(db, caseId, p);
    return true;
  });
}
// A cancelled payment may have been the only one waiting, so the one after it must exist.
async function planNext(db: Db, caseId: string, p: Row) {
  const c = await one("SELECT * FROM cases WHERE id = $1 AND status = 'active'", [caseId], db);
  if (!c) return;
  const due = dueDay(c.first_on, c.period, p.seq + 1);
  if (!c.last_on || due <= c.last_on) {
    await db.query('INSERT INTO payments (case_id, seq, due_on, amount, try_on) VALUES ($1, $2, $3, $4, $3) ON CONFLICT (case_id, seq) DO NOTHING', [caseId, p.seq + 1, due, c.amount]);
  }
  await planPayments(db, caseId);
}

async function remind() {
  const t = today();
  for (let n = 0; n < 5000; n++) {
    const found = await transaction(async (db) => {
      const p = await one(`${info} WHERE p.status = 'scheduled' AND NOT p.reminded AND c.status = 'active' AND c.remind_days > 0
        AND o.suspended_at IS NULL AND p.due_on > $1::date AND p.due_on <= $1::date + c.remind_days ORDER BY p.due_on LIMIT 1 FOR UPDATE OF p SKIP LOCKED`, [t], db);
      if (!p) return false;
      await db.query('UPDATE payments SET reminded = true WHERE id = $1', [p.id]);
      const card = p.card_id && await one('SELECT label FROM cards WHERE id = $1', [p.card_id], db);
      await notify(db, p.tenant_id, p.case_id, 'info', `Reminder: ${money(p.amount)} on ${showDay(p.due_on)}`,
        `${money(p.amount)} for ${p.property} (${p.pay_for}) is due on ${showDay(p.due_on)}. ` + (card ? `It will be charged automatically to ${card.label}. Please make sure there is enough money.` : 'There is no card in this case. Please add one.'));
      await history(db, p.case_id, 'System', `Reminded the tenant of the payment due ${showDay(p.due_on)}.`);
      return true;
    });
    if (!found) return;
  }
}

/** The regular work, every minute. `anyHour` is for the practice clock. */
export async function work(anyHour = false) {
  // First finish what was left open, for example after the system was stopped in the middle of a payment.
  for (const a of await all("SELECT id FROM attempts WHERE status = 'started' AND asked_at < now() - interval '5 minutes' ORDER BY started_at LIMIT 200")) await ask(a.id);
  for (const c of await all("SELECT id FROM cases c WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM payments WHERE case_id = c.id AND due_on > $1)", [today()])) await transaction((db) => planPayments(db, c.id));
  if (!anyHour && hourNow() < config.startHour) return;
  await remind();
  await chargeDue();
}
