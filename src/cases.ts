// Cases: what the owner sets up, the link for the tenant, and the saved card.
import { config } from './config.ts';
import { newToken } from './auth.ts';
import { all, one, pool, transaction, type Db, type Row } from './db.ts';
import { caseNo, chargeDue, planPayments } from './billing.ts';
import { gateway } from './gateway/index.ts';
import { email, history, notify } from './notify.ts';
import { money, now, PERIODS, showDay, type Period } from './time.ts';

export interface CaseInput {
  property: string; tenant_name: string; tenant_email: string; tenant_phone: string; pay_for: string; note: string;
  amount: number; period: Period; first_on: string; last_on: string | null; remind_days: number;
}
const COLUMNS = ['property', 'tenant_name', 'tenant_email', 'tenant_phone', 'pay_for', 'note', 'amount', 'period', 'first_on', 'last_on', 'remind_days'] as const;

export const terms = (c: Row | CaseInput) => `${money(c.amount)} ${PERIODS[c.period as Period].text}, starting ${showDay(c.first_on)}${c.last_on ? ` until ${showDay(c.last_on)}` : ''}`;
export const inviteUrl = (c: Row) => `${config.publicUrl}/invite/${c.link_token}`;

const sendLink = (db: Db, c: Row, owner: Row) =>
  email(db, c.tenant_email, `${owner.name} asks you to set up your payment for ${c.property}`,
    `Hello ${c.tenant_name},\n\n${owner.name} has set up the payment for ${c.property}:\n${c.pay_for}: ${terms(c)}.\n\nOpen the link to check it, make your account and add your payment details.`, 'Set up my payment', `/invite/${c.link_token}`);

export type Upload = { name: string; mime: string; data: Buffer };
export async function addFile(db: Db, caseId: string, user: Row, f: Upload) {
  await db.query('INSERT INTO files (case_id, name, mime, size, data, uploaded_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [caseId, f.name, f.mime, f.data.length, f.data, user.id, now()]);
  await history(db, caseId, user.name, `Uploaded the file ${f.name}.`);
}

export async function createCase(owner: Row, input: CaseInput, file: Upload | null) {
  return transaction(async (db) => {
    const c = (await one(`INSERT INTO cases (owner_id, link_token, created_at, ${COLUMNS.join(', ')}) VALUES ($1, $2, $3, ${COLUMNS.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING *`,
      [owner.id, newToken(), now(), ...COLUMNS.map((k) => input[k])], db))!;
    await history(db, c.id, owner.name, `Created the case: ${terms(c)}. The link was made for ${c.tenant_email}.`);
    if (file) await addFile(db, c.id, owner, file);
    await sendLink(db, c, owner);
    return c;
  });
}
/** Only before the tenant agreed. The old link stops working, because it may have gone to a wrong person. */
export async function changeCase(owner: Row, id: string, input: CaseInput) {
  return transaction(async (db) => {
    const c = await one(`UPDATE cases SET link_token = $3, tenant_id = NULL, consent = NULL, consent_at = NULL, ${COLUMNS.map((k, i) => `${k} = $${i + 4}`).join(', ')} WHERE id = $1 AND owner_id = $2 AND status = 'waiting' RETURNING *`,
      [id, owner.id, newToken(), ...COLUMNS.map((k) => input[k])], db);
    if (!c) return false;
    await db.query('UPDATE card_visits SET done = true WHERE case_id = $1', [id]);
    await history(db, id, owner.name, `Changed the case: ${terms(c)}. A new link was made for ${c.tenant_email}.`);
    await sendLink(db, c, owner);
    return true;
  });
}
export async function resendLink(c: Row, who: Row) {
  const owner = (await one('SELECT * FROM users WHERE id = $1', [c.owner_id]))!;
  await sendLink(pool, c, owner);
  await history(pool, c.id, who.name, 'Sent the link to the tenant again.');
}

export async function endCase(id: string, who: Row) {
  return transaction(async (db) => {
    const c = await one("UPDATE cases SET status = 'ended' WHERE id = $1 AND status IN ('waiting', 'active') RETURNING *", [id], db);
    if (!c) return false;
    await db.query("UPDATE payments SET status = 'cancelled', try_on = NULL, reason = 'The case was ended.' WHERE case_id = $1 AND status IN ('scheduled', 'failed')", [id]);
    await history(db, id, who.name, 'Ended the case. Nothing will be charged any more.');
    for (const u of [c.owner_id, c.tenant_id]) if (u !== who.id) await notify(db, u, id, 'info', `Case ended: ${c.property}`, `${caseNo(c.number)} was ended by ${who.name}. Nothing will be charged any more.`);
    return true;
  });
}

/** Opens the page of the payment company where the owner fills in their own and bank details. */
export async function startPayout(owner: Row) {
  let account = owner.payout_gateway === gateway.name ? owner.payout_account as string | null : null;
  if (!account) {
    account = await gateway.openAccount(owner as never);
    await pool.query('UPDATE users SET payout_gateway = $2, payout_account = $3, payout_ready = false, payout_checked_at = now() WHERE id = $1', [owner.id, gateway.name, account]);
  }
  return gateway.accountPage(account, `${config.publicUrl}/payout/done`);
}

/** Opens the card page of the payment company. */
export async function startCard(c: Row, tenant: Row) {
  const visit = (await one("INSERT INTO card_visits (case_id, user_id, ref) VALUES ($1, $2, 'new') RETURNING id", [c.id, tenant.id]))!.id as string;
  const back = c.status === 'waiting' ? inviteUrl(c) : `${config.publicUrl}/cases/${c.id}`;
  const account = c.payout_account as string;
  const known = await one('SELECT ref FROM customers WHERE user_id = $1 AND account = $2', [tenant.id, account]);
  const s = await gateway.startCard({ account, visit, user: tenant as never, customer: known?.ref ?? null, backUrl: `${config.publicUrl}/card-done/${visit}`, cancelUrl: back });
  await pool.query('UPDATE card_visits SET ref = $2, account = $3 WHERE id = $1', [visit, s.ref, account]);
  if (s.customer) await pool.query('INSERT INTO customers VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [tenant.id, account, s.customer]);
  return s.url;
}

/** Saves the card when the tenant has finished. The first card starts the case, and payments that are already due are charged. */
export async function finishCard(visitId: string) {
  const v = await one('SELECT * FROM card_visits WHERE id = $1 AND NOT done', [visitId]);
  const card = v && await gateway.finishCard(v.ref, v.account);
  if (!v || !card) return false;
  const started = await transaction(async (db) => {
    if (!await one('UPDATE card_visits SET done = true WHERE id = $1 AND NOT done RETURNING id', [v.id], db)) return null;
    const c = await one("SELECT * FROM cases WHERE id = $1 AND tenant_id = $2 AND status IN ('waiting', 'active') AND consent IS NOT NULL FOR UPDATE", [v.case_id, v.user_id], db);
    if (!c) return null;
    await db.query('UPDATE card_visits SET done = true WHERE case_id = $1', [c.id]);   // an older open window must not replace this card
    const tenant = (await one('SELECT * FROM users WHERE id = $1', [v.user_id], db))!;
    const k = await one('INSERT INTO cards (user_id, gateway, customer_ref, method_ref, label, account) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [v.user_id, gateway.name, card.customer, card.method, card.label, v.account], db);
    await db.query("UPDATE cases SET card_id = $2, status = 'active' WHERE id = $1", [c.id, k!.id]);
    if (c.status === 'active') { await history(db, c.id, tenant.name, `Changed the card to ${card.label}.`); return false; }
    await history(db, c.id, tenant.name, `Agreed to the automatic payment and added ${card.label}.`);
    await notify(db, c.owner_id, c.id, 'good', `${c.tenant_name} has set up the payment`, `${caseNo(c.number)}, ${c.property}: ${terms(c)}. It is charged automatically from now on.`);
    await planPayments(db, c.id);
    return true;
  });
  if (started) await chargeDue(v.case_id);
  return started !== null;
}
/** Cards of tenants who closed the window before they came back. */
export async function finishOpenVisits() {
  for (const v of await all("SELECT id FROM card_visits WHERE NOT done AND ref <> 'new' AND created_at BETWEEN now() - interval '24 hours' AND now() - interval '5 minutes' ORDER BY created_at LIMIT 50")) {
    await finishCard(v.id).catch((e: Error) => console.error('card page:', e.message));
  }
}

export async function removeCard(c: Row, tenant: Row) {
  await transaction(async (db) => {
    if (!(await db.query("UPDATE cases SET card_id = NULL WHERE id = $1 AND status = 'active' AND card_id IS NOT NULL", [c.id])).rowCount) return;
    await history(db, c.id, tenant.name, 'Removed the card. Payments can not be charged until a card is added.');
    await notify(db, c.owner_id, c.id, 'bad', `${c.tenant_name} removed the card`, `${caseNo(c.number)}, ${c.property}: payments can not be charged until the tenant adds a card again.`);
  });
}

/** The case, if this person may see it, with their part in it. */
export async function caseFor(user: Row, id: string): Promise<(Row & { role: 'owner' | 'tenant' | 'staff' }) | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const c = await one(`SELECT c.*, o.name AS owner_name, o.email AS owner_email, o.phone AS owner_phone, o.payout_account, (o.payout_ready AND o.payout_gateway = '${gateway.name}') AS owner_ready, k.label AS card FROM cases c JOIN users o ON o.id = c.owner_id
    LEFT JOIN cards k ON k.id = c.card_id WHERE c.id = $1`, [id]);
  const role = !c ? null : c.owner_id === user.id ? 'owner' : c.tenant_id === user.id ? 'tenant' : user.is_staff ? 'staff' : null;
  return role ? { ...c!, role } : null;
}
