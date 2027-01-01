// For the staff of the company: everything of everybody.
import { config, pretend } from '../config.ts';
import { inviteStaff } from '../auth.ts';
import { caseNo, work } from '../billing.ts';
import { all, one, pool, transaction, type Row } from '../db.ts';
import { gateway } from '../gateway/index.ts';
import { history } from '../notify.ts';
import { html } from '../html.ts';
import { Problem, route, type Ctx, type Form } from '../http.ts';
import { addDays, money, moveClock, showDay, showTime, today } from '../time.ts';
import { field, formError, page, payBadge, select } from './layout.ts';
import { caseRow, listSql, monthStart, tile } from './cases.ts';

const SIZE = 50;
const pageNo = (c: Ctx) => Math.min(100_000, Math.max(1, Math.floor(Number(c.query.get('page')) || 1)));
function pages(c: Ctx, n: number, more: boolean) {
  const link = (p: number) => { const q = new URLSearchParams(c.query); q.set('page', String(p)); return `?${q}`; };
  return (n > 1 || more) && html`<p class="row">${n > 1 && html`<a class="button quiet small" href="${link(n - 1)}">Newer</a>`}${more && html`<a class="button quiet small" href="${link(n + 1)}">Older</a>`}</p>`;
}
const like = (v: string) => `%${v.replace(/[\\%_]/g, '\\$&')}%`;
const payRow = (p: Row) => html`<a class="card caserow" href="/cases/${p.case_id}"><span class="grow"><b>${p.property}</b><span class="soft">${p.tenant_name} to ${p.owner_name} · ${caseNo(p.number)} · due ${showDay(p.due_on)}</span>${['failed', 'check', 'cancelled'].includes(p.status) && html`<span class="soft">${p.reason} ${p.status === 'failed' && (p.try_on ? `Next try: ${showDay(p.try_on)}.` : 'No more automatic tries.')}</span>`}</span><span class="right"><b>${money(p.amount)}</b>${p.paid_at && html`<span class="soft">${showTime(p.paid_at)}</span>`}</span>${payBadge(p.status)}</a>`;
const paySql = 'SELECT p.*, c.property, c.tenant_name, c.number, o.name AS owner_name FROM payments p JOIN cases c ON c.id = p.case_id JOIN users o ON o.id = c.owner_id';

route('GET', '/staff', 'staff', async (c) => {
  const s = (await one(`SELECT (SELECT count(*) FROM cases WHERE status = 'active') AS active, (SELECT count(*) FROM cases WHERE status = 'waiting') AS waiting,
    (SELECT coalesce(sum(amount), 0)::bigint FROM payments WHERE status = 'paid' AND (paid_at AT TIME ZONE $2)::date >= $1::date) AS got, (SELECT coalesce(sum(amount), 0)::bigint FROM payments WHERE status IN ('failed', 'check')) AS bad`, [monthStart(), config.timezone]))!;
  const bad = await all(`${paySql} WHERE p.status IN ('check', 'failed') ORDER BY (p.status = 'check') DESC, (p.try_on IS NULL) DESC, p.due_on LIMIT 50`);
  const soon = await all(`${paySql} WHERE p.status = 'scheduled' AND p.due_on <= $1 AND c.status = 'active' ORDER BY p.due_on LIMIT 20`, [addDays(today(), 7)]);
  return page({
    title: 'Overview', user: c.user, here: '/staff', query: c.query, body: html`<h1>Overview</h1><div class="tiles">${tile('Paid this month', money(s.got))}${tile('Failed', money(s.bad), s.bad > 0 ? 'bad' : '')}${tile('Active cases', s.active)}${tile('Waiting for tenant', s.waiting)}</div>
<section><h2>Needs attention</h2>${bad.length ? bad.map(payRow) : html`<p class="card soft">No failed payments.</p>`}</section><section><h2>Next 7 days</h2>${soon.length ? soon.map(payRow) : html`<p class="card soft">No payments in the next 7 days.</p>`}</section>`,
  });
});
const search = (c: Ctx, label: string, options: [string, string][]) => html`<form class="search" method="get"><input type="search" name="q" value="${c.query.get('q')}" placeholder="${label}" aria-label="${label}">${select('Status', 'status', options, c.query.get('status') ?? '')}<button class="button quiet">Search</button></form>`;
const where = 'AND ($1 = \'\' OR c.property ILIKE $2 OR c.tenant_name ILIKE $2 OR c.tenant_email ILIKE $2 OR o.name ILIKE $2 OR o.email ILIKE $2 OR \'C-\' || lpad(c.number::text, 4, \'0\') ILIKE $2)';

route('GET', '/staff/cases', 'staff', async (c) => {
  const q = (c.query.get('q') ?? '').trim().slice(0, 100), n = pageNo(c);
  const list = await all(`${listSql} WHERE ($3 = '' OR c.status = $3) ${where} ORDER BY c.number DESC LIMIT ${SIZE + 1} OFFSET $4`, [q, like(q), c.query.get('status') ?? '', (n - 1) * SIZE]);
  return page({
    title: 'Cases', user: c.user, here: '/staff/cases', body: html`<h1>Cases</h1>${search(c, 'Property, person, email or case number', [['', 'All'], ['waiting', 'Waiting for tenant'], ['active', 'Active'], ['completed', 'Completed'], ['ended', 'Ended']])}
${list.length ? list.slice(0, SIZE).map((x) => caseRow(x, `${x.tenant_name} to ${x.owner_name}`)) : html`<p class="card soft">No cases found.</p>`}${pages(c, n, list.length > SIZE)}`,
  });
});
route('GET', '/staff/payments', 'staff', async (c) => {
  const q = (c.query.get('q') ?? '').trim().slice(0, 100), n = pageNo(c);
  const list = await all(`${paySql} WHERE ($3 = '' OR p.status = $3) ${where} ORDER BY coalesce(p.paid_at, p.due_on) DESC, p.id LIMIT ${SIZE + 1} OFFSET $4`, [q, like(q), c.query.get('status') ?? '', (n - 1) * SIZE]);
  return page({
    title: 'Payments', user: c.user, here: '/staff/payments', body: html`<h1>Payments</h1>${search(c, 'Property, person, email or case number', [['', 'All'], ['paid', 'Paid'], ['failed', 'Failed'], ['scheduled', 'Planned'], ['check', 'Being checked'], ['cancelled', 'Cancelled']])}
${list.length ? list.slice(0, SIZE).map(payRow) : html`<p class="card soft">No payments found.</p>`}${pages(c, n, list.length > SIZE)}`,
  });
});

async function people(c: Ctx, form?: Form) {
  const q = (c.query.get('q') ?? '').trim().slice(0, 100), n = pageNo(c);
  const list = await all(`SELECT u.*, (SELECT count(*) FROM cases WHERE owner_id = u.id) AS owns, (SELECT count(*) FROM cases WHERE tenant_id = u.id) AS rents FROM users u
    WHERE $1 = '' OR u.name ILIKE $2 OR u.email ILIKE $2 ORDER BY u.created_at DESC, u.id LIMIT ${SIZE + 1} OFFSET $3`, [q, like(q), (n - 1) * SIZE]);
  const parts = (u: Row) => [u.is_staff && 'Staff', u.is_owner && `Owner (${u.owns})`, u.is_tenant && `Tenant (${u.rents})`].filter(Boolean).join(', ');
  return page({
    title: 'People', user: c.user, here: '/staff/people', query: c.query, body: html`<h1>People</h1><div class="two"><div><form class="search" method="get"><input type="search" name="q" value="${q}" placeholder="Name or email" aria-label="Name or email"><button class="button quiet">Search</button></form>
<section class="card"><ul class="list">${list.slice(0, SIZE).map((u) => html`<li><div class="grow"><b>${u.name}</b><span class="soft">${u.email}${u.phone && ` · ${u.phone}`}</span></div><span class="soft">${parts(u)}</span>${u.is_owner && !(u.payout_ready && u.payout_gateway === gateway.name) && html`<span class="badge wait">Can not receive money</span>`}${u.suspended_at && html`<span class="badge bad">Stopped</span>`}
<div class="acts">${u.id !== c.user!.id && (u.suspended_at ? html`<form method="post" action="/staff/people/${u.id}/restore"><button class="button quiet small">Allow again</button></form>`
    : html`<details class="ask"><summary class="button quiet small">Stop account</summary><form class="sheet" method="post" action="/staff/people/${u.id}/suspend"><p>${u.name} can no longer sign in, and no card is charged in their cases until you allow it again.</p><button class="button danger">Stop this account</button></form></details>`)}</div></li>`)}</ul></section>${pages(c, n, list.length > SIZE)}</div>
<div><form class="card" method="post" action="/staff/people"><h2>Add a colleague</h2><p class="soft">Staff see all cases, payments and files.</p>${formError(form)}${field('Name', 'name', { form })}${field('Email', 'email', { type: 'email', form })}<button class="button">Add and send the link</button></form></div></div>`,
  });
}
route('GET', '/staff/people', 'staff', (c) => people(c));
route('POST', '/staff/people', 'staff', async (c) => {
  const name = c.form.line('name', 'the name', 120), mail = c.form.email('email');
  if (c.form.ok && !await inviteStaff(name, mail)) c.form.fail('form', 'This person already has an owner or tenant account. Use another email for the staff account.');
  if (!c.form.ok) return people(c, c.form);
  await history(pool, null, c.user!.name, `Added the staff account ${mail}.`);
  return { to: '/staff/people?ok=staff' };
});
for (const [action, value, ok, word] of [['suspend', 'now()', 'suspended', 'Stopped'], ['restore', 'NULL', 'restored', 'Allowed again']]) {
  route('POST', `/staff/people/:id/${action}`, 'staff', async (c) => {
    const id = c.params[0];
    if (!/^[0-9a-f-]{36}$/.test(id) || id === c.user!.id) throw new Problem(400, 'You can not stop your own account.');
    await transaction(async (db) => {
      const u = await one(`UPDATE users SET suspended_at = ${value} WHERE id = $1 RETURNING email`, [id], db);
      if (!u) throw new Problem(404, 'This person does not exist.');
      if (action === 'suspend') { await db.query('DELETE FROM sessions WHERE user_id = $1', [id]); await db.query('DELETE FROM password_links WHERE user_id = $1', [id]); }
      await history(db, null, c.user!.name, `${word}: the account ${u.email}.`);
    });
    return { to: `/staff/people?ok=${ok}` };
  });
}

route('GET', '/staff/emails', 'staff', async (c) => {
  const list = await all('SELECT * FROM emails ORDER BY id DESC LIMIT 100');
  const label = { waiting: ['wait', config.smtpUrl ? 'Waiting' : 'Not sent'], sent: ['good', 'Sent'], failed: ['bad', 'Failed'] } as Record<string, string[]>;
  // The links in emails open accounts, so they are only shown here while nothing is real.
  const open = pretend && !config.smtpUrl;
  return page({
    title: 'Emails', user: c.user, here: '/staff/emails', narrow: true, body: html`<h1>Emails</h1>${!config.smtpUrl && html`<p class="note wait">Email is not connected yet, so nothing is sent. ${open && 'You can read the emails and open their links here.'}</p>`}
${list.map((m) => html`<section class="card"><div class="head"><div><b>${m.subject}</b><p class="soft">${m.to_email}, ${showTime(m.created_at)}</p></div><span class="badge ${label[m.status][0]}">${label[m.status][1]}</span></div>${m.error && html`<p class="error">${m.error}</p>`}${open && html`<details><summary>Read</summary><p class="lines">${m.body}</p><p><a href="${m.url}">${m.button}</a></p></details>`}</section>`)}`,
  });
});

if (gateway.name === 'pretend') {
  route('GET', '/staff/practice', 'staff', async (c) => page({
    title: 'Practice', user: c.user, here: '/staff/practice', query: c.query, narrow: true, body: html`<section class="card"><h1>Practice</h1><p>Move the clock forward to see reminders, automatic payments and new tries without waiting. This page disappears when real payments are connected.</p><p class="amount">${showDay(today())}</p>
<form method="post" class="row"><button class="button" name="days" value="1">Go to the next day</button><button class="button quiet" name="days" value="7">7 days forward</button><button class="button quiet" name="days" value="31">31 days forward</button></form><p class="hint">The clock can only go forward.</p></section>`,
  }));
  route('POST', '/staff/practice', 'staff', async (c) => {
    // Day by day, so that every reminder and new try happens on its own day.
    for (let n = Number(c.form.choice('days', ['1', '7', '31'], 'the days')); n > 0; n--) { await moveClock(1); await work(true); }
    return { to: '/staff/practice?ok=clock' };
  });
}
