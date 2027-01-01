import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { all, one, pool, type Db, type Row } from './db.ts';
import { email } from './notify.ts';

const derive = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const hash = (v: string) => createHash('sha256').update(v).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password.normalize('NFKC'), salt, 32, COST)).toString('hex')}`;
}
const nobody = hashPassword(newToken());
async function matches(password: string, stored: string | null | undefined) {
  const [salt, key] = (stored || await nobody).split(':');   // same work for an unknown email
  return timingSafeEqual(await derive(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, COST), Buffer.from(key, 'hex')) && !!stored;
}

// Too many wrong passwords for one email: wait 15 minutes. Kept in memory, which is enough for one server.
const tries = new Map<string, number[]>();
export function tooMany(key: string, max: number, minutes = 15) {
  const since = Date.now() - minutes * 60_000, list = (tries.get(key) ?? []).filter((t) => t > since);
  if (tries.size > 20_000) tries.clear();
  tries.set(key, list);
  if (list.length >= max) return true;
  list.push(Date.now());
  return false;
}

export async function checkPassword(mail: string, password: string): Promise<Row | 'wait' | 'suspended' | null> {
  if (tooMany(`login:${mail}`, 10)) return 'wait';
  const user = await one('SELECT * FROM users WHERE email = $1', [mail]);
  if (!await matches(password, user?.password_hash)) return null;
  tries.delete(`login:${mail}`);
  return user!.suspended_at ? 'suspended' : user!;
}

const DAYS = 14;
export async function startSession(userId: string) {
  const token = newToken();
  await pool.query('DELETE FROM sessions WHERE expires_at < now()');
  await pool.query(`INSERT INTO sessions VALUES ($1, $2, now() + interval '${DAYS} days')`, [hash(token), userId]);
  return { token, maxAge: DAYS * 86_400 };
}
export const sessionUser = (token: string) =>
  one('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND u.suspended_at IS NULL', [hash(token)]);
export const endSession = (token: string) => pool.query('DELETE FROM sessions WHERE token_hash = $1', [hash(token)]);

export async function passwordLink(db: Db, userId: string, hours: number) {
  const token = newToken();
  await db.query(`INSERT INTO password_links VALUES ($1, $2, now() + interval '1 hour' * $3)`, [hash(token), userId, hours]);
  return `/password/${token}`;
}
export async function forgot(mail: string) {
  if (tooMany(`forgot:${mail}`, 3, 60)) return;
  const user = await one('SELECT * FROM users WHERE email = $1 AND suspended_at IS NULL', [mail]);
  if (user) await email(pool, mail, 'Choose a new password', `Hello ${user.name},\n\nsomeone asked for a new password for this account. If it was not you, ignore this email. The link works for 1 hour.`, 'Choose a new password', await passwordLink(pool, user.id, 1));
}
export const linkUser = (token: string) =>
  one('SELECT u.* FROM password_links l JOIN users u ON u.id = l.user_id WHERE l.token_hash = $1 AND l.expires_at > now() AND u.suspended_at IS NULL', [hash(token)]);
export async function setPassword(userId: string, password: string) {
  await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, await hashPassword(password)]);
  await all('DELETE FROM sessions WHERE user_id = $1', [userId]);
  await all('DELETE FROM password_links WHERE user_id = $1', [userId]);
}
export async function inviteStaff(name: string, mail: string) {
  const user = (await one(`INSERT INTO users (name, email, is_staff) VALUES ($1, $2, true)
    ON CONFLICT (email) DO UPDATE SET is_staff = true WHERE users.is_staff RETURNING id`, [name, mail]));
  if (!user) return null;
  const link = await passwordLink(pool, user.id, 72);
  await email(pool, mail, 'Your staff account', `Hello ${name},\n\na staff account was made for you. Choose your password to start. The link works for 3 days.`, 'Choose a password', link);
  return link;
}
