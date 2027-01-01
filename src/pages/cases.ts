// The home screen of owners and tenants, and the case itself (for owner, tenant and staff).
import { config } from '../config.ts';
import { cancelPayment, caseNo, payNow, resolveCheck } from '../billing.ts';
import { addFile, caseFor, changeCase, createCase, endCase, inviteUrl, removeCard, resendLink, startCard, terms, type CaseInput } from '../cases.ts';
import { all, one, pool, type Row } from '../db.ts';
import { gateway } from '../gateway/index.ts';
import { history } from '../notify.ts';
import { html } from '../html.ts';
import { FILE_TYPES, Problem, route, type Ctx, type Form } from '../http.ts';
import { addDays, dayOf, money, PERIODS, showDay, showTime, today, type Period } from '../time.ts';
import { caseBadge, field, formError, page, payBadge, select } from './layout.ts';

export const listSql = `SELECT c.*, o.name AS owner_name, n.due_on AS next_on, coalesce(b.n, 0) AS bad, b.total AS bad_total FROM cases c JOIN users o ON o.id = c.owner_id
  LEFT JOIN LATERAL (SELECT min(due_on) AS due_on FROM payments WHERE case_id = c.id AND status = 'scheduled') n ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n, sum(amount)::bigint AS total FROM payments WHERE case_id = c.id AND status IN ('failed', 'check')) b ON true`;
export const caseRow = (c: Row, who: string) => html`<a class="card caserow" href="/cases/${c.id}"><span class="grow"><b>${c.property}</b><span class="soft">${who} · ${caseNo(c.number)}</span></span>
<span class="right"><b>${money(c.amount)}</b><span class="soft">${c.status === 'active' && c.next_on ? `Next: ${showDay(c.next_on)}` : PERIODS[c.period as Period].text}</span></span>
${c.bad > 0 ? html`<span class="badge bad">${money(c.bad_total)} not paid</span>` : caseBadge(c.status)}</a>`;
export const tile = (label: string, value: string | number, kind = '') => html`<div class="card tile ${kind}"><span>${label}</span><b>${value}</b></div>`;
export const monthStart = () => `${today().slice(0, 7)}-01`;

route('GET', '/home', 'member', async (c) => {
  const u = c.user!;
  if (u.is_staff) return { to: '/staff' };
  const order = `ORDER BY (coalesce(b.n, 0) > 0) DESC, array_position(ARRAY['active', 'waiting', 'completed', 'ended'], c.status), n.due_on NULLS LAST, c.number DESC`;
  const mine = await all(`${listSql} WHERE c.owner_id = $1 ${order}`, [u.id]), rent = await all(`${listSql} WHERE c.tenant_id = $1 ${order}`, [u.id]);
  const sums = (await one(`SELECT coalesce(sum(p.amount) FILTER (WHERE p.status = 'paid' AND (p.paid_at AT TIME ZONE $4)::date >= $2::date), 0)::bigint AS got,
    coalesce(sum(p.amount) FILTER (WHERE p.status = 'scheduled' AND p.due_on <= $3::date), 0)::bigint AS soon, coalesce(sum(p.amount) FILTER (WHERE p.status IN ('failed', 'check')), 0)::bigint AS bad
    FROM payments p JOIN cases c ON c.id = p.case_id WHERE c.owner_id = $1`, [u.id, monthStart(), addDays(today(), 30), config.timezone]))!;
  return page({
    title: 'Home', user: u, here: '/home', query: c.query, body: html`
${rent.length > 0 && html`<section><h1>${mine.length || u.is_owner ? 'What I rent' : `Hello ${u.name}`}</h1>${rent.map((x) => caseRow(x, `Owner: ${x.owner_name}`))}</section>`}
${u.is_owner && html`<section><div class="head"><h1>My properties</h1>${mine.length > 0 && html`<a class="button" href="/cases/new">New case</a>`}</div>
${mine.length === 0 ? html`<div class="card empty">${canReceive(c) ? html`<h2>Set up your first payment</h2><p>Fill in the tenant, the amount and the day. You get a link to send to your tenant.</p><p><a class="button" href="/cases/new">New case</a></p>` : html`<h2>First, choose where your rent goes</h2><p>Your tenants pay straight to you. Set up your account once, then make your first case.</p><p><a class="button" href="/payout">Receive money</a></p>`}</div>`
    : html`<div class="tiles">${tile('Paid this month', money(sums.got))}${tile('Due in the next 30 days', money(sums.soon))}${tile('Failed', money(sums.bad), sums.bad > 0 ? 'bad' : '')}</div>${mine.map((x) => caseRow(x, x.tenant_name))}`}</section>`}
${!u.is_owner && rent.length === 0 && html`<p class="card">There is nothing here yet. Open the link that your owner sent you.</p>`}`,
  });
});

// ---------------- new case ----------------
function readCase(f: Form, owner: Row): CaseInput {
  const input = {
    property: f.line('property', 'the property', 200), tenant_name: f.line('tenant_name', 'the name of the tenant', 120), tenant_email: f.email('tenant_email'), tenant_phone: f.phone('tenant_phone'),
    pay_for: f.line('pay_for', 'what the payment is for', 100), note: f.text('note', 'note', 1000, false), amount: f.money('amount', 'the amount'),
    period: f.choice('period', Object.keys(PERIODS) as Period[], 'how often'), first_on: f.day('first_on', 'the first payment day') ?? '', last_on: f.day('last_on', 'the last day', false),
    remind_days: Number(f.choice('remind_days', ['0', '1', '3', '5', '7'], 'when to remind')),
  };
  if (input.first_on && input.first_on < today()) f.fail('first_on', 'Choose today or a later day.');
  if (input.last_on && input.first_on && input.last_on < input.first_on) f.fail('last_on', 'The last day must be after the first payment.');
  if (input.tenant_email === owner.email) f.fail('tenant_email', 'This is your own email. Fill in the email of the tenant.');
  return input;
}
const caseForm = (c: Ctx, k?: Row, form?: Form) => {
  const v = (name: string, other = '') => String(k?.[name] ?? other);
  return page({
    title: k ? 'Change the case' : 'New case', user: c.user, query: c.query, here: k ? '' : '/cases/new', body: html`<form method="post" enctype="multipart/form-data" class="form" data-case><h1>${k ? 'Change the case' : 'New case'}</h1>
${form && !form.ok && html`<p class="note bad" role="alert">Please look at the fields in red.</p>`}${formError(form)}
<section class="card"><h2>Property and tenant</h2>${field('Property', 'property', { value: v('property'), form, placeholder: 'A-12-3, Residensi Mawar, Kuala Lumpur' })}
<div class="pair">${field('Name of the tenant', 'tenant_name', { value: v('tenant_name'), form })}${field('Phone of the tenant', 'tenant_phone', { type: 'tel', value: v('tenant_phone'), form, optional: true, placeholder: '012-345 6789', hint: 'For sending the link by WhatsApp.' })}</div>
${field('Email of the tenant', 'tenant_email', { type: 'email', value: v('tenant_email'), form, hint: 'The tenant signs in with this email.' })}</section>
<section class="card"><h2>Payment</h2><div class="pair">${field('Amount (RM)', 'amount', { value: k ? (k.amount / 100).toFixed(2) : '', form, mode: 'decimal', placeholder: '1500.00' })}${field('What is it for?', 'pay_for', { value: v('pay_for', 'Monthly rent'), form })}</div>
<div class="pair">${select('How often', 'period', Object.entries(PERIODS).map(([key, p]) => [key, p.text[0].toUpperCase() + p.text.slice(1)]), v('period', 'month'), form)}${select('Remind the tenant', 'remind_days', [['0', 'No reminder'], ['1', '1 day before'], ['3', '3 days before'], ['5', '5 days before'], ['7', '7 days before']], v('remind_days', '3'), form)}</div>
<div class="pair">${field('First payment', 'first_on', { type: 'date', value: v('first_on'), form, min: today() })}${field('Last day of the agreement', 'last_on', { type: 'date', value: v('last_on'), form, optional: true, hint: 'Empty: it runs until you end it.' })}</div>
<p class="note plain" data-summary hidden></p></section>
<section class="card"><h2>More</h2>${!k && field('Tenant agreement', 'file', { type: 'file', form, optional: true, accept: FILE_TYPES, hint: 'PDF, photo or Word, up to 10 MB. You can add more later.' })}${field('Note for the tenant', 'note', { value: v('note'), form, optional: true, long: true })}</section>
<p class="row"><button class="button">${k ? 'Save and make a new link' : 'Create the case and the link'}</button><a class="button quiet" href="${k ? `/cases/${k.id}` : '/home'}">Back</a></p></form>`,
  });
};
const canReceive = (c: Ctx) => c.user!.payout_ready && c.user!.payout_gateway === gateway.name;
const owners = (c: Ctx) => { if (!c.user!.is_owner) throw new Problem(404, 'This page does not exist.'); };
route('GET', '/cases/new', 'member', async (c) => { owners(c); return canReceive(c) ? caseForm(c) : { to: '/payout' }; });
route('POST', '/cases/new', 'member', async (c) => {
  owners(c);
  if (!canReceive(c)) return { to: '/payout' };
  const input = readCase(c.form, c.user!), file = await c.form.file('file');
  if (!c.form.ok) {
    if (file) c.form.fail('file', 'Please choose the file again.');
    return caseForm(c, undefined, c.form);
  }
  return { to: `/cases/${(await createCase(c.user!, input, file)).id}?ok=created` };
});

// ---------------- the case ----------------
type Case = NonNullable<Awaited<ReturnType<typeof caseFor>>>;
async function open(c: Ctx, ...roles: Case['role'][]): Promise<Case> {
  const k = await caseFor(c.user!, c.params[0]);
  if (!k || (roles.length && !roles.includes(k.role))) throw new Problem(404, 'This case does not exist, or you may not see it.');
  return k;
}
const changeable = (k: Case) => { if (k.status !== 'waiting') throw new Problem(409, 'The tenant has already agreed, so the case can not be changed. End it and make a new one.'); };
route('GET', '/cases/:id/edit', 'member', async (c) => { const k = await open(c, 'owner'); changeable(k); return caseForm(c, k); });
route('POST', '/cases/:id/edit', 'member', async (c) => {
  const k = await open(c, 'owner'), input = readCase(c.form, c.user!);
  if (!c.form.ok) return caseForm(c, k, c.form);
  if (!await changeCase(c.user!, k.id, input)) changeable({ ...k, status: 'active' });
  return { to: `/cases/${k.id}?ok=changed` };
});

const waNumber = (v: string) => { const d = v.replace(/\D/g, ''); return d.startsWith('0') ? `6${d}` : d; };
function payLine(p: Row) {
  switch (p.status) {
    case 'paid': return `Paid on ${showTime(p.paid_at)}`;
    case 'scheduled': return 'Will be charged automatically';
    case 'failed': return `${p.reason} ${p.try_on ? `Next try: ${showDay(p.try_on)}.` : 'No more automatic tries.'}`;
    case 'charging': return 'The bank is working on it.';
    default: return p.reason;
  }
}
const ask = (button: string, question: string, action: string, yes: string, extra: unknown = '') =>
  html`<details class="ask"><summary class="button quiet small">${button}</summary><form class="sheet" method="post" action="${action}"><p>${question}</p>${extra}<button class="button danger">${yes}</button></form></details>`;

route('GET', '/cases/:id', 'member', async (c) => {
  const k = await open(c), at = `/cases/${k.id}`, runs = k.status === 'waiting' || k.status === 'active';
  const [payments, files, log] = await Promise.all([
    all('SELECT p.*, f.id AS receipt, f.name AS receipt_name FROM payments p LEFT JOIN files f ON f.payment_id = p.id WHERE p.case_id = $1 ORDER BY p.seq DESC', [k.id]),
    all('SELECT f.id, f.name, f.size, f.created_at, f.uploaded_by, u.name AS by_name FROM files f LEFT JOIN users u ON u.id = f.uploaded_by WHERE f.case_id = $1 AND f.payment_id IS NULL ORDER BY f.created_at DESC', [k.id]),
    all('SELECT * FROM history WHERE case_id = $1 ORDER BY id DESC LIMIT 200', [k.id]),
  ]);
  const bad = payments.filter((p) => p.status === 'failed'), url = inviteUrl(k);
  const message = `Hello ${k.tenant_name}, please set up your payment for ${k.property} (${terms(k)}) here: ${url}`;
  const top = k.status === 'waiting' && k.role !== 'tenant' ? html`<section class="card strong"><h2>${k.role === 'owner' ? 'Send this link to your tenant' : 'The link for the tenant'}</h2>
<p>${config.smtpUrl ? `We also sent it by email to ${k.tenant_email}.` : 'Email is not connected yet, so please send it yourself.'} It only works for ${k.tenant_email}.</p>
<div class="copy"><input id="link" readonly value="${url}" aria-label="Link for the tenant"><button class="button" type="button" data-copy="link">Copy</button></div>
<div class="row"><a class="button quiet" target="_blank" rel="noopener" href="https://wa.me/${waNumber(k.tenant_phone)}?text=${encodeURIComponent(message)}">Send by WhatsApp</a>
${config.smtpUrl && html`<form method="post" action="${at}/send"><button class="button quiet">Send the email again</button></form>`}${k.role === 'owner' && html`<a class="button quiet" href="${at}/edit">Change the case</a>`}</div></section>`
    : k.status === 'waiting' ? html`<section class="card strong"><h2>Your payment is not set up yet</h2><p>Add your payment details to finish.</p><a class="button" href="/invite/${k.link_token}">Continue</a></section>`
      : k.role === 'tenant' && bad.length > 0 && k.owner_ready ? html`<section class="card alert"><h2>${money(bad.reduce((n, p) => n + p.amount, 0))} is not paid</h2><p>${bad[0].reason} ${k.card ? 'Pay now with the same card, or change the card first.' : 'Add a card, then pay.'}</p>
<div class="row">${k.card && bad.slice().reverse().slice(0, 1).map((p) => html`<form method="post" action="${at}/payments/${p.id}/pay"><button class="button">Pay ${money(p.amount)} now</button></form>`)}<form method="post" action="${at}/card"><button class="button quiet">${k.card ? 'Change card' : 'Add a card'}</button></form></div></section>` : '';

  const rows = payments.map((p) => html`<li><div class="grow"><b>${showDay(p.due_on)}</b><span class="soft">${payLine(p)}</span></div><b>${money(p.amount)}</b>${payBadge(p.status)}
<div class="acts">${p.receipt && html`<a class="button quiet small" href="/files/${p.receipt}">Receipt ${p.receipt_name.slice(0, -4)}</a>`}
${k.role !== 'tenant' && ['scheduled', 'failed'].includes(p.status) && ask('Cancel payment', 'This payment will not be charged. The tenant gets a message with your reason.', `${at}/payments/${p.id}/cancel`, 'Cancel this payment', field('Reason', 'reason', { placeholder: 'Paid in cash' }))}
${k.role === 'staff' && p.status === 'check' && html`<form method="post" action="${at}/payments/${p.id}/check"><p>Look for this payment at the payment company. Was the money received?</p><p class="row"><button class="button small" name="received" value="yes">Yes, received</button><button class="button quiet small" name="received" value="no">No, not received</button></p></form>`}</div></li>`);

  return page({
    title: k.property, user: c.user, query: c.query, body: html`<div class="head"><div><p class="soft">${caseNo(k.number)}</p><h1>${k.property}</h1><p>${terms(k)}</p></div>${caseBadge(k.status)}</div>
${!k.owner_ready && runs && html`<section class="card alert"><h2>${k.role === 'owner' ? 'You can not receive payments at the moment' : 'The owner can not receive payments at the moment'}</h2><p>${k.role === 'owner' ? 'All payments wait until you complete your details.' : k.role === 'tenant' ? 'Nothing is charged until this is solved. You do not need to do anything.' : 'All payments of this owner wait. The owner must complete their details.'}</p>${k.role === 'owner' && html`<p><a class="button" href="/payout">Complete my details</a></p>`}</section>`}
<div class="two"><div>${top}
<section class="card"><h2>Payments</h2>${payments.length ? html`<ul class="list">${rows}</ul>` : html`<p class="soft">The payments appear here when the tenant has added a card.</p>`}</section>
<section class="card"><h2>Files</h2>${files.length ? html`<ul class="list">${files.map((f) => html`<li><div class="grow"><a href="/files/${f.id}"><b>${f.name}</b></a><span class="soft">${f.by_name}, ${showDay(dayOf(f.created_at))}, ${f.size < 1e6 ? `${Math.ceil(f.size / 1000)} KB` : `${(f.size / 1e6).toFixed(1)} MB`}</span></div>${f.uploaded_by === c.user!.id && ask('Remove', 'The file is deleted for everybody.', `/files/${f.id}/remove`, 'Remove this file')}</li>`)}</ul>` : html`<p class="soft">No files yet. Add the tenant agreement or other papers. The owner, the tenant and our staff can see them.</p>`}
<form class="upload" method="post" action="${at}/files" enctype="multipart/form-data">${field('Add a file', 'file', { type: 'file', accept: FILE_TYPES, hint: 'PDF, photo or Word, up to 10 MB.' })}<button class="button quiet">Upload</button></form></section></div>
<div><section class="card"><h2>Details</h2><dl><dt>Payment for</dt><dd>${k.pay_for}</dd><dt>Tenant</dt><dd>${k.tenant_name}<br><span class="soft">${k.tenant_email}${k.tenant_phone && html`<br>${k.tenant_phone}`}</span></dd><dt>Owner</dt><dd>${k.owner_name}<br><span class="soft">${k.owner_email}${k.owner_phone && html`<br>${k.owner_phone}`}</span></dd>
<dt>Reminder</dt><dd>${k.remind_days ? `${k.remind_days} day${k.remind_days > 1 ? 's' : ''} before` : 'None'}</dd><dt>Card</dt><dd>${k.card ?? 'Not added yet'}</dd>${k.note && html`<dt>Note</dt><dd class="lines">${k.note}</dd>`}${k.consent && html`<dt>Agreed on ${showDay(dayOf(k.consent_at))}</dt><dd class="soft">${k.consent}</dd>`}</dl>
${k.status === 'active' && k.role === 'tenant' && html`<div class="row"><form method="post" action="${at}/card"><button class="button quiet small">${k.card ? 'Change card' : 'Add a card'}</button></form>${k.card && ask('Remove card', 'Your payments can then not be charged, but you still owe them. The owner gets a message.', `${at}/card/remove`, 'Remove my card')}</div>`}
${runs && k.role !== 'tenant' && ask('End this case', 'Nothing will be charged any more, also not what is still unpaid. This can not be undone.', `${at}/end`, 'End the case')}</section>
<section class="card"><h2>History</h2><ol class="log">${log.map((h) => html`<li><span>${h.what}</span><small>${h.who}, ${showTime(h.created_at)}</small></li>`)}</ol></section></div></div>`,
  });
});

route('POST', '/cases/:id/send', 'member', async (c) => {
  const k = await open(c, 'owner', 'staff'); changeable(k);
  const last = await one("SELECT 1 FROM emails WHERE to_email = $1 AND created_at > now() - interval '2 minutes'", [k.tenant_email]);
  if (!last) await resendLink(k, c.user!);
  return { to: `/cases/${k.id}?ok=sent` };
});
route('POST', '/cases/:id/end', 'member', async (c) => { const k = await open(c, 'owner', 'staff'); return { to: `/cases/${k.id}${await endCase(k.id, c.user!) ? '?ok=ended' : ''}` }; });
route('POST', '/cases/:id/card', 'member', async (c) => {
  const k = await open(c, 'tenant');
  return { to: k.status === 'active' && k.owner_ready ? await startCard(k, c.user!) : `/cases/${k.id}` };
});
route('POST', '/cases/:id/card/remove', 'member', async (c) => { const k = await open(c, 'tenant'); await removeCard(k, c.user!); return { to: `/cases/${k.id}?ok=nocard` }; });
const uuid = (v: string) => { if (!/^[0-9a-f-]{36}$/.test(v)) throw new Problem(404, 'This does not exist.'); return v; };
route('POST', '/cases/:id/payments/:payment/pay', 'member', async (c) => {
  const k = await open(c, 'tenant'), id = uuid(c.params[1]);
  await payNow(id, c.user!.id);
  return { to: `/cases/${k.id}${(await one('SELECT status FROM payments WHERE id = $1 AND case_id = $2', [id, k.id]))?.status === 'paid' ? '?ok=paid' : ''}` };
});
route('POST', '/cases/:id/payments/:payment/cancel', 'member', async (c) => {
  const k = await open(c, 'owner', 'staff'), reason = c.form.line('reason', 'the reason', 200);
  if (!c.form.ok) throw new Problem(400, 'Please write a reason of at most 200 characters.');
  if (!await cancelPayment(uuid(c.params[1]), k.id, reason, c.user!.name)) throw new Problem(409, 'This payment was already charged or cancelled.');
  return { to: `/cases/${k.id}?ok=cancelled` };
});
route('POST', '/cases/:id/payments/:payment/check', 'staff', async (c) => {
  const k = await open(c, 'staff'), answer = c.form.choice('received', ['yes', 'no'], 'yes or no'), id = uuid(c.params[1]);
  if (!c.form.ok || !await one('SELECT 1 FROM payments WHERE id = $1 AND case_id = $2', [id, k.id])) throw new Problem(400, 'Choose yes or no.');
  await resolveCheck(id, answer === 'yes', c.user!.name);
  return { to: `/cases/${k.id}?ok=checked` };
});
route('POST', '/cases/:id/files', 'member', async (c) => {
  const k = await open(c), file = await c.form.file('file');
  if (!file || !c.form.ok) throw new Problem(400, c.form.errors.file ?? 'Choose a file first.');
  if ((await one('SELECT count(*) AS n FROM files WHERE case_id = $1 AND payment_id IS NULL', [k.id]))!.n >= 50) throw new Problem(400, 'A case can have at most 50 files.');
  await addFile(pool, k.id, c.user!, file);
  return { to: `/cases/${k.id}?ok=uploaded` };
});
route('GET', '/files/:id', 'member', async (c) => {
  const f = await one('SELECT * FROM files WHERE id = $1', [uuid(c.params[0])]);
  if (!f || !await caseFor(c.user!, f.case_id)) throw new Problem(404, 'This file does not exist, or you may not see it.');
  return { file: { name: f.name, mime: f.mime, data: f.data } };
});
route('POST', '/files/:id/remove', 'member', async (c) => {
  const f = await one('DELETE FROM files WHERE id = $1 AND uploaded_by = $2 AND payment_id IS NULL RETURNING case_id, name', [uuid(c.params[0]), c.user!.id]);
  if (!f) throw new Problem(404, 'Only the person who added the file can remove it.');
  await history(pool, f.case_id, c.user!.name, `Removed the file ${f.name}.`);
  return { to: `/cases/${f.case_id}?ok=removed` };
});
