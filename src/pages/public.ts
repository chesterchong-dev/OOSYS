// Pages for signing in, making an account, and the link that the tenant gets.
import { config, noRealMoney } from '../config.ts';
import { checkPassword, forgot, hashPassword, linkUser, setPassword, startSession } from '../auth.ts';
import { dueAtStart, caseNo, checkPayout } from '../billing.ts';
import { caseFor, finishCard, startCard, startPayout, terms } from '../cases.ts';
import { all, one, pool, type Row } from '../db.ts';
import { gateway } from '../gateway/index.ts';
import { choosePretendCard, PRETEND_CARDS, setPretendAccount, type PretendCard } from '../gateway/pretend.ts';
import { html } from '../html.ts';
import { cookie, Form, Problem, route, signOut, type Ctx } from '../http.ts';
import { money, now, PERIODS, showDay, type Period } from '../time.ts';
import { field, formError, page } from './layout.ts';

const start = (u: Row) => u.is_staff ? '/staff' : '/home';
const safeNext = (v: string) => /^\/(?![/\\])[\w\-/.]*$/.test(v) ? v : '';
async function enter(c: Ctx, user: Row, next = '') {
  const s = await startSession(user.id);
  c.setCookie.push(cookie(s.token, s.maxAge));
  return { to: safeNext(next) || start(user) };
}

route('GET', '/', 'anyone', async (c) => c.user ? { to: start(c.user) } : page({
  title: 'Rent that pays itself', user: null, body: html`<section class="hero"><div><h1>Rent that collects itself.</h1>
<p class="lead">Set the amount and the day once. Your tenant adds a card, and every payment after that is charged, recorded and receipted for both of you.</p>
<p class="row"><a class="button" href="/signup">I own a property</a><a class="button quiet" href="/login">Sign in</a></p>
<p class="soft">Renting? Open the link that your owner sent you.</p></div>
<div class="card sample" aria-hidden="true"><div class="line"><span>1 Mar 2027</span><b>RM 1,800.00</b><span class="badge good">Paid</span></div><div class="line"><span>1 Apr 2027</span><b>RM 1,800.00</b><span class="badge good">Paid</span></div><div class="line"><span>1 May 2027</span><b>RM 1,800.00</b><span class="badge plain">Planned</span></div></div></section>`,
}));

const login = (c: Ctx, form?: Form) => page({
  title: 'Sign in', user: null, narrow: true, query: c.query, body: html`<form class="card" method="post" action="/login"><h1>Sign in</h1>${formError(form)}
<input type="hidden" name="next" value="${form?.raw('next') ?? c.query.get('next')}">${field('Email', 'email', { type: 'email', auto: 'username', form })}${field('Password', 'password', { type: 'password', auto: 'current-password', form })}
<button class="button wide">Sign in</button><p class="links"><a href="/forgot">Forgot your password?</a><a href="/signup">Make an owner account</a></p></form>`,
});
route('GET', '/login', 'anyone', async (c) => c.user ? { to: start(c.user) } : login(c));
async function signIn(form: Form) {
  const user = await checkPassword(form.email('email'), form.raw('password'));
  if (user === 'wait') form.fail('form', 'Too many tries. Please wait 15 minutes, or choose a new password.');
  else if (user === 'suspended') form.fail('form', 'This account was stopped. Please contact us.');
  else if (!user) form.fail('form', 'The email or password is not right.');
  return form.ok ? user as Row : null;
}
route('POST', '/login', 'anyone', async (c) => {
  const user = await signIn(c.form);
  return user ? enter(c, user, c.form.raw('next')) : login(c, c.form);
});
route('POST', '/logout', 'member', async (c) => { await signOut(c); return { to: '/login' }; });

const signup = (form?: Form) => page({
  title: 'Make an owner account', user: null, narrow: true, body: html`<form class="card" method="post"><h1>Make an owner account</h1><p class="soft">For people who own a property. Tenants use the link from their owner.</p>${formError(form)}
${field('Your name', 'name', { auto: 'name', form, hint: 'Your tenant and the receipts show this name.' })}${field('Email', 'email', { type: 'email', auto: 'username', form })}${field('Phone', 'phone', { type: 'tel', auto: 'tel', form, optional: true })}
${field('Password', 'password', { type: 'password', auto: 'new-password', form, hint: 'At least 10 characters.' })}<button class="button wide">Make my account</button><p class="links"><a href="/login">I already have an account</a></p></form>`,
});
route('GET', '/signup', 'anyone', async (c) => c.user ? { to: start(c.user) } : signup());
async function register(form: Form, email: string, role: 'is_owner' | 'is_tenant') {
  const name = form.line('name', 'your name', 120), phone = form.phone('phone'), password = form.password('password');
  if (!form.ok) return null;
  const user = await one(`INSERT INTO users (email, name, phone, password_hash, ${role}) VALUES ($1, $2, $3, $4, true) ON CONFLICT (email) DO NOTHING RETURNING *`, [email, name, phone, await hashPassword(password)]);
  if (!user) form.fail('form', 'There is already an account with this email. Please sign in.');
  return user ?? null;
}
route('POST', '/signup', 'anyone', async (c) => {
  const user = await register(c.form, c.form.email('email'), 'is_owner');
  return user ? enter(c, user) : signup(c.form);
});

route('GET', '/forgot', 'anyone', async () => page({
  title: 'New password', user: null, narrow: true, body: html`<form class="card" method="post"><h1>Choose a new password</h1><p>We send you a link by email.</p>${field('Email', 'email', { type: 'email', auto: 'username' })}<button class="button wide">Send the link</button></form>`,
}));
route('POST', '/forgot', 'anyone', async (c) => {
  await forgot(c.form.email('email'));
  return page({ title: 'Look in your email', user: null, narrow: true, body: html`<section class="card"><h1>Look in your email</h1><p>If there is an account with this email, a link is on its way. It works for 1 hour.</p></section>` });
});
const choose = (user: Row, form?: Form) => page({
  title: 'Choose a password', user: null, narrow: true, body: html`<form class="card" method="post"><h1>Choose a password</h1><p class="soft">For ${user.email}</p>${field('New password', 'password', { type: 'password', auto: 'new-password', form, hint: 'At least 10 characters.' })}<button class="button wide">Save</button></form>`,
});
const byLink = async (token: string) => { const u = await linkUser(token); if (!u) throw new Problem(404, 'This link was already used or is too old. Please ask for a new one.'); return u; };
route('GET', '/password/:token', 'anyone', async (c) => choose(await byLink(c.params[0])));
route('POST', '/password/:token', 'anyone', async (c) => {
  const user = await byLink(c.params[0]), password = c.form.password('password');
  if (!c.form.ok) return choose(user, c.form);
  await setPassword(user.id, password);
  return { to: '/login?ok=password' };
});

// ---------------- the link for the tenant ----------------
async function invited(token: string) {
  const c = await one(`SELECT c.*, o.name AS owner_name, o.payout_account, (o.payout_ready AND o.payout_gateway = '${gateway.name}') AS owner_ready FROM cases c JOIN users o ON o.id = c.owner_id WHERE c.link_token = $1 AND o.suspended_at IS NULL`, [token]);
  if (!c || ['ended', 'completed'].includes(c.status)) throw new Problem(404, 'This link no longer works. Please ask the owner for a new one.');
  return c;
}
async function invite(c: Ctx, k: Row, form?: Form, mode?: 'signin') {
  const due = dueAtStart(k), path = `/invite/${k.link_token}`, known = !!await one('SELECT 1 FROM users WHERE email = $1', [k.tenant_email]);
  const summary = html`<section class="card"><p class="soft">${k.owner_name} asks you to set up your payment</p><h1>${k.property}</h1>
<p class="amount">${money(k.amount)} <span>${PERIODS[k.period as Period].text}</span></p>
<dl><dt>For</dt><dd>${k.pay_for}</dd><dt>First payment</dt><dd>${showDay(k.first_on)}</dd><dt>Last payment</dt><dd>${k.last_on ? `On or before ${showDay(k.last_on)}` : 'No end date. It runs until the case is ended.'}</dd>${k.note && html`<dt>Note</dt><dd class="lines">${k.note}</dd>`}</dl></section>`;
  const steps = (n: number) => html`<p class="steps">Step ${n} of 2</p>`;
  let next;
  if (!c.user) {
    next = known || mode === 'signin'
      ? html`<form class="card" method="post" action="${path}/signin">${steps(1)}<h2>Sign in</h2><p class="soft">You already have an account.</p>${formError(form)}${field('Email', 'email', { type: 'email', value: k.tenant_email, fixed: true, auto: 'username' })}${field('Password', 'password', { type: 'password', auto: 'current-password' })}<button class="button wide">Continue</button><p class="links"><a href="/forgot">Forgot your password?</a></p></form>`
      : html`<form class="card" method="post" action="${path}/signup">${steps(1)}<h2>Make your account</h2><p class="soft">You will see all payments and receipts there.</p>${formError(form)}${field('Email', 'email', { type: 'email', value: k.tenant_email, fixed: true, auto: 'username', hint: 'Not your email? Ask the owner to correct it.' })}${field('Your name', 'name', { value: k.tenant_name, auto: 'name', form })}${field('Phone', 'phone', { type: 'tel', value: k.tenant_phone, auto: 'tel', form, optional: true })}${field('Password', 'password', { type: 'password', auto: 'new-password', form, hint: 'At least 10 characters.' })}<button class="button wide">Continue</button></form>`;
  } else if (c.user.email !== k.tenant_email) {
    next = html`<section class="card"><h2>This link is for someone else</h2><p>It was made for ${k.tenant_email}, but you are signed in as ${c.user.email}.</p><form method="post" action="${path}/signout"><button class="button">Sign out and continue</button></form></section>`;
  } else {
    next = html`<form class="card" method="post" action="${path}/agree">${steps(2)}<h2>Add your payment details</h2>${formError(form)}
${due.length > 0 && html`<p class="note wait"><b>${money(k.amount * due.length)} will be charged today.</b> ${due.length === 1 ? `This is the payment of ${showDay(due[0])}.` : `These are the ${due.length} payments from ${showDay(due[0])} to ${showDay(due.at(-1)!)}.`}</p>`}
<label class="check"><input type="checkbox" name="agree" value="yes" required><span>${consentText(k)}</span></label>
<button class="button wide">Continue to the card page</button><p class="hint">${gateway.name === 'stripe' ? 'You enter your card on the secure page of Stripe. We and the owner never see the card number.' : 'Practice mode: you choose a practice card on the next page. Do not enter a real card.'}</p></form>`;
  }
  return page({ title: 'Set up your payment', user: c.user, query: c.query, body: html`<div class="two even">${summary}${next}</div>` });
}
const consentText = (k: Row) => `I allow ${k.owner_name} to charge my card automatically through ${config.companyName}: ${terms(k)}. The money goes straight to ${k.owner_name}. If a payment fails, it is tried again the next day, up to ${config.maxRetries} times. I can remove my card at any time.`;

const join = (k: Row, user: Row) => pool.query(`WITH t AS (UPDATE cases SET tenant_id = $2 WHERE id = $1 AND tenant_id IS NULL AND owner_id <> $2 AND tenant_email = $3 RETURNING 1)
  UPDATE users SET is_tenant = true WHERE id = $2 AND EXISTS (SELECT 1 FROM t)`, [k.id, user.id, user.email]);
route('GET', '/invite/:token', 'anyone', async (c) => {
  const k = await invited(c.params[0]);
  if (c.user && c.user.email === k.tenant_email) {
    await join(k, c.user);
    if (k.status !== 'waiting') return { to: `/cases/${k.id}` };
  } else if (k.status !== 'waiting') return { to: `/login?next=/cases/${k.id}` };
  return invite(c, k);
});
route('POST', '/invite/:token/signup', 'anyone', async (c) => {
  const k = await invited(c.params[0]), user = await register(c.form, k.tenant_email, 'is_tenant');
  return user ? enter(c, user, `/invite/${k.link_token}`) : invite(c, k, c.form);
});
route('POST', '/invite/:token/signin', 'anyone', async (c) => {
  const k = await invited(c.params[0]), user = await signIn(c.form);
  return user ? enter(c, user, `/invite/${k.link_token}`) : invite(c, k, c.form, 'signin');
});
route('POST', '/invite/:token/signout', 'anyone', async (c) => { await signOut(c); return { to: `/invite/${encodeURIComponent(c.params[0])}` }; });
route('POST', '/invite/:token/agree', 'member', async (c) => {
  const k = await invited(c.params[0]);
  if (k.status !== 'waiting' || c.user!.email !== k.tenant_email) return { to: `/invite/${k.link_token}` };
  if (c.form.raw('agree') !== 'yes') { c.form.fail('form', 'Please tick the box to agree.'); return invite(c, k, c.form); }
  await join(k, c.user!);
  if (!k.owner_ready) { c.form.fail('form', 'The owner can not receive payments at the moment. Please try again later, or contact the owner.'); return invite(c, k, c.form); }
  const saved = await one("UPDATE cases SET consent = $3, consent_at = $4 WHERE id = $1 AND tenant_id = $2 AND status = 'waiting' AND link_token = $5 RETURNING id", [k.id, c.user!.id, consentText(k), now(), k.link_token]);
  if (!saved) throw new Problem(409, 'The owner has just changed this case. Please ask for the new link.');
  return { to: await startCard(k, c.user!) };
});

// The payment company sends the tenant back here.
route('GET', '/card-done/:visit', 'member', async (c) => {
  const v = /^[0-9a-f-]{36}$/.test(c.params[0]) && await one('SELECT v.*, c.status, c.link_token FROM card_visits v JOIN cases c ON c.id = v.case_id WHERE v.id = $1 AND v.user_id = $2', [c.params[0], c.user!.id]);
  if (!v) throw new Problem(404, 'This page does not exist.');
  const saved = await finishCard(v.id);
  if (!saved && v.status === 'waiting') return { to: `/invite/${v.link_token}` };
  const bad = await one("SELECT 1 FROM payments WHERE case_id = $1 AND status = 'failed'", [v.case_id]);
  return { to: `/cases/${v.case_id}${saved ? `?ok=${v.status === 'waiting' && !bad ? 'setup' : 'card'}` : ''}` };
});

// ---------------- practice mode ----------------
if (gateway.name === 'pretend') {
  const visit = async (c: Ctx) => {
    const v = /^[0-9a-f-]{36}$/.test(c.params[0]) && await one('SELECT * FROM card_visits WHERE id = $1 AND user_id = $2 AND NOT done', [c.params[0], c.user!.id]);
    const k = v && await caseFor(c.user!, v.case_id);
    if (!v || !k) throw new Problem(404, 'This card page was already used.');
    return { v, k };
  };
  route('GET', '/practice-card/:visit', 'member', async (c) => {
    const { k } = await visit(c);
    return page({
      title: 'Choose a practice card', user: c.user, narrow: true, body: html`<form class="card" method="post"><h1>Choose a practice card</h1><p class="soft">${caseNo(k.number)}, ${k.property}. With real payments, your tenant enters the card on the secure page of the payment company here.</p>
${Object.entries(PRETEND_CARDS).map(([key, x], i) => html`<label class="check option"><input type="radio" name="card" value="${key}" ${i === 0 ? html`checked` : ''}><span><b>${x.name}</b><br>${x.text}<br><span class="soft">${x.label}</span></span></label>`)}<button class="button wide">Save this card</button></form>`,
    });
  });
  route('POST', '/practice-card/:visit', 'member', async (c) => {
    const { v } = await visit(c);
    const card = c.form.choice('card', Object.keys(PRETEND_CARDS) as PretendCard[], 'a card');
    if (!c.form.ok) return { to: `/practice-card/${v.id}` };
    await choosePretendCard(v.id, card);
    return { to: `/card-done/${v.id}` };
  });
}

// ---------------- the account of the owner ----------------
route('GET', '/payout', 'member', async (c) => {
  const u = c.user!;
  if (!u.is_owner) throw new Problem(404, 'This page does not exist.');
  const ready = u.payout_ready && u.payout_gateway === gateway.name, begun = u.payout_account && u.payout_gateway === gateway.name;
  const real = gateway.name === 'stripe';
  return page({
    title: 'Receive money', user: u, here: '/payout', query: c.query, narrow: true, body: html`<section class="card"><div class="head"><h1>Receive money</h1><span class="badge ${ready ? 'good' : 'wait'}">${ready ? 'Ready' : begun ? 'Not complete' : 'Not set up'}</span></div>
${ready ? html`<p>Your tenants pay straight into your own ${real ? 'Stripe' : 'practice'} account.</p>${real && html`<p>Stripe sends the money to your bank and takes its fee from you. To change your bank, sign in at Stripe.</p><p><a class="button" href="https://dashboard.stripe.com/" target="_blank" rel="noopener">Open Stripe</a></p>`}`
    : html`<p>The rent goes straight to you, not through ${config.companyName}. ${real ? 'For that you need your own Stripe account. Stripe asks who you are and which bank account to use. We never see your bank details.' : 'In practice mode this takes one click.'}</p>${begun && html`<p class="note wait">${real ? 'Stripe still needs something, or is still checking your details. If you have finished, look again a little later.' : 'The practice account is not open yet.'}</p>`}
<form method="post"><button class="button wide">${begun ? 'Continue' : 'Set up my account'}</button></form>${begun && html`<p class="links"><a href="/payout/done">Look again</a></p>`}`}</section>`,
  });
});
route('POST', '/payout', 'member', async (c) => {
  if (!c.user!.is_owner) throw new Problem(404, 'This page does not exist.');
  return { to: await startPayout(c.user!) };
});
// The payment company sends the owner back here, finished or not.
route('GET', '/payout/done', 'member', async (c) => {
  if (!await checkPayout(c.user!)) return { to: '/payout' };
  const any = await one('SELECT 1 FROM cases WHERE owner_id = $1', [c.user!.id]);
  return { to: any ? '/payout?ok=payout' : '/cases/new?ok=payout' };
});
if (gateway.name === 'pretend') {
  const mine = (c: Ctx) => { if (!c.user!.is_owner || !c.user!.payout_account) throw new Problem(404, 'This page does not exist.'); return c.user!.payout_account as string; };
  route('GET', '/practice-account', 'member', async (c) => {
    mine(c);
    return page({ title: 'Practice account', user: c.user, narrow: true, body: html`<form class="card" method="post"><h1>Open a practice account</h1><p>With real payments, the owner fills in their own and bank details on the secure page of Stripe here. Do not enter real bank details in practice mode.</p><button class="button wide">Open my practice account</button></form>` });
  });
  route('POST', '/practice-account', 'member', async (c) => { await setPretendAccount(mine(c), true); return { to: '/payout/done' }; });
}

// ---------------- account and messages ----------------
const account = (c: Ctx, form?: Form) => page({
  title: 'Account', user: c.user, here: '/account', query: c.query, narrow: true, body: html`<form class="card" method="post" action="/account"><h1>Account</h1><p class="soft">${c.user!.email}</p>${field('Name', 'name', { value: c.user!.name, auto: 'name', form })}${field('Phone', 'phone', { type: 'tel', value: c.user!.phone, auto: 'tel', form, optional: true })}<button class="button">Save</button></form>
<section class="card"><h2>Password</h2><p>We send you a link to choose a new one. You are then signed out everywhere.</p><form method="post" action="/forgot"><input type="hidden" name="email" value="${c.user!.email}"><button class="button quiet">Send me the link</button></form></section>
${!c.user!.is_staff && !c.user!.is_owner && html`<section class="card"><h2>Do you also own a property?</h2><p>You can collect rent with the same account.</p><form method="post" action="/account/owner"><button class="button quiet">Yes, I am an owner too</button></form></section>`}
<form method="post" action="/logout"><button class="button quiet wide">Sign out</button></form>`,
});
route('GET', '/account', 'member', (c) => account(c));
route('POST', '/account', 'member', async (c) => {
  const name = c.form.line('name', 'your name', 120), phone = c.form.phone('phone');
  if (!c.form.ok) return account(c, c.form);
  await pool.query('UPDATE users SET name = $2, phone = $3 WHERE id = $1', [c.user!.id, name, phone]);
  return { to: '/account?ok=account' };
});
route('POST', '/account/owner', 'member', async (c) => {
  await pool.query('UPDATE users SET is_owner = true WHERE id = $1 AND NOT is_staff', [c.user!.id]);
  return { to: '/home?ok=owner' };
});
route('GET', '/notices', 'member', async (c) => {
  const list = await all('SELECT * FROM notices WHERE user_id = $1 ORDER BY id DESC LIMIT 100', [c.user!.id]);
  const result = await page({
    title: 'Messages', user: c.user, here: '/notices', narrow: true, body: html`<h1>Messages</h1>${list.length === 0 && html`<p class="card soft">Nothing yet. Reminders and the results of payments appear here.</p>`}
${list.map((n) => html`<a class="card notice ${n.kind} ${n.read_at ? '' : 'new'}" href="/cases/${n.case_id}"><b>${n.title}</b><span class="lines">${n.body}</span><small>${showDay(new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(n.created_at))}</small></a>`)}`,
  });
  if (list.length) await pool.query('UPDATE notices SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND id <= $2', [c.user!.id, list[0].id]);
  return result;
});
route('GET', '/health', 'anyone', async () => { await pool.query('SELECT 1'); return { json: { ok: true, practice: noRealMoney } }; });
