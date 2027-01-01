import { config, noRealMoney, pretend } from '../config.ts';
import { one, type Row } from '../db.ts';
import { Html, html } from '../html.ts';
import { clockShift, showDay, today } from '../time.ts';
import type { Form } from '../http.ts';

export interface Page { title: string; user: Row | null; here?: string; body: unknown; narrow?: boolean; notices?: number; ok?: string | null }
export const shell = (p: Page): Html => html`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title} · ${config.appName}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body>${noRealMoney && html`<p class="practice">Practice mode: no real money moves.${pretend && clockShift() > 0 && html` The system believes today is ${showDay(today())}.`}</p>`}
<header class="top"><a class="brand" href="/"><img src="/icon.svg" alt="" width="28" height="28">${config.appName}</a>
${p.user && html`<nav aria-label="Main">${menu(p.user).map(([path, name]) => html`<a href="${path}" ${new Attr(p.here === path && 'aria-current="page"')}>${name}</a>`)}
<a href="/notices" ${new Attr(p.here === '/notices' && 'aria-current="page"')}>Messages${p.notices ? html` <b class="count">${p.notices}</b>` : ''}</a>
<a href="/account" ${new Attr(p.here === '/account' && 'aria-current="page"')}>Account</a></nav>`}</header>
<main class="${p.narrow ? 'narrow' : ''}">${p.ok && html`<p class="note good" role="status">${p.ok}</p>`}${p.body}</main></body></html>`;

/** Fixed attributes only, never text from people. */
class Attr extends Html { constructor(v: string | false) { super(v || ''); } }
const menu = (u: Row): [string, string][] => u.is_staff
  ? [['/staff', 'Overview'], ['/staff/cases', 'Cases'], ['/staff/payments', 'Payments'], ['/staff/people', 'People'], ['/staff/emails', 'Emails'], ...(pretend ? [['/staff/practice', 'Practice'] as [string, string]] : [])]
  : [['/home', 'Home'], ...(u.is_owner ? [['/cases/new', 'New case'], ['/payout', 'Receive money']] as [string, string][] : [])];

/** Short messages after something was done: /cases/1?ok=saved */
const DONE: Record<string, string> = {
  created: 'The case is ready. The link was made for your tenant.', changed: 'Saved. The old link no longer works. Use the new one.', sent: 'The link was sent by email again.',
  uploaded: 'The file was added.', removed: 'The file was removed.', cancelled: 'The payment was cancelled.', ended: 'The case was ended. Nothing will be charged any more.',
  card: 'Your card was saved.', nocard: 'The card was removed.', setup: 'All done. Your automatic payment is set up.', paid: 'The payment was successful. Your receipt is below.',
  account: 'Saved.', password: 'Your new password works now. Please sign in.', staff: 'The staff account was made, and the link was sent by email.', suspended: 'The account was stopped. This person can not sign in, and their payments are on hold.',
  payout: 'You can now receive money. Your tenants pay straight to you.', restored: 'The account works again.', checked: 'The result was saved.', clock: 'Done. The payments and reminders of that day were handled.', owner: 'You can now make cases for your own properties.',
};
export async function page(p: Omit<Page, 'notices' | 'ok'> & { query?: URLSearchParams }) {
  const notices = p.user ? (await one('SELECT count(*) AS n FROM notices WHERE user_id = $1 AND read_at IS NULL', [p.user.id]))!.n : 0;
  return { page: shell({ ...p, notices, ok: DONE[p.query?.get('ok') ?? ''] }) };
}

interface FieldOptions { type?: string; value?: string; hint?: string; form?: Form; auto?: string; mode?: string; placeholder?: string; optional?: boolean; fixed?: boolean; long?: boolean; accept?: string; min?: string }
export function field(label: string, name: string, o: FieldOptions = {}) {
  const error = o.form?.errors[name], value = o.type === 'password' || o.type === 'file' ? '' : o.form?.raw(name) || (o.value ?? '');
  const attrs = html`id="f-${name}" name="${name}" ${new Attr(o.optional ? false : 'required')} ${new Attr(!!o.fixed && 'readonly')} autocomplete="${o.auto ?? 'off'}" placeholder="${o.placeholder ?? ''}" ${new Attr(!!error && `aria-invalid="true" aria-describedby="e-${name}"`)}`;
  return html`<div class="field"><label for="f-${name}">${label}${o.optional && html` <span class="soft">(optional)</span>`}</label>
${o.long ? html`<textarea ${attrs} rows="3">${value}</textarea>` : html`<input ${attrs} type="${o.type ?? 'text'}" value="${value}" ${new Attr(!!o.mode && `inputmode="${o.mode}"`)} ${new Attr(!!o.accept && `accept="${o.accept}"`)} ${new Attr(!!o.min && `min="${o.min}"`)}>`}
${error ? html`<p class="error" id="e-${name}">${error}</p>` : o.hint && html`<p class="hint">${o.hint}</p>`}</div>`;
}
export function select(label: string, name: string, options: [string, string][], value: string, form?: Form) {
  const now = form?.raw(name) || value;
  return html`<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options.map(([v, text]) => html`<option value="${v}" ${new Attr(v === now && 'selected')}>${text}</option>`)}</select>${form?.errors[name] && html`<p class="error">${form.errors[name]}</p>`}</div>`;
}
export const formError = (form?: Form) => form?.errors.form ? html`<p class="note bad" role="alert">${form.errors.form}</p>` : '';
export const problem = (status: number, message: string, user: Row | null) => shell({
  title: 'Sorry', user, narrow: true, body: html`<section class="card"><h1>${status === 404 ? 'Not found' : 'That did not work'}</h1><p>${message}</p><p><a class="button" href="/">Go to the start</a></p></section>`,
});

const CASE = { waiting: ['wait', 'Waiting for tenant'], active: ['good', 'Active'], completed: ['plain', 'Completed'], ended: ['plain', 'Ended'] } as const;
export const caseBadge = (status: keyof typeof CASE) => html`<span class="badge ${CASE[status][0]}">${CASE[status][1]}</span>`;
const PAY = { scheduled: ['plain', 'Planned'], charging: ['wait', 'Being charged'], failed: ['bad', 'Failed'], check: ['wait', 'Being checked'], paid: ['good', 'Paid'], cancelled: ['plain', 'Cancelled'] } as const;
export const payBadge = (status: keyof typeof PAY) => html`<span class="badge ${PAY[status][0]}">${PAY[status][1]}</span>`;
