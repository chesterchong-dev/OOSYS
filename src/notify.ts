// Messages inside the system and by email. They are saved together with the change they tell about.
import nodemailer from 'nodemailer';
import { config } from './config.ts';
import { all, one, pool, type Db } from './db.ts';
import { now } from './time.ts';

export type Kind = 'good' | 'bad' | 'info';
export async function email(db: Db, to: string, subject: string, body: string, button: string, path: string) {
  await db.query('INSERT INTO emails (to_email, subject, body, button, url) VALUES ($1, $2, $3, $4, $5)', [to, subject, body, button, config.publicUrl + path]);
}
export async function notify(db: Db, userId: string | null, caseId: string, kind: Kind, title: string, body: string, withEmail = true) {
  if (!userId) return;
  await db.query('INSERT INTO notices (user_id, case_id, kind, title, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [userId, caseId, kind, title, body, now()]);
  if (!withEmail) return;
  const user = await one('SELECT email FROM users WHERE id = $1', [userId], db);
  await email(db, user!.email, title, body, 'Open the case', `/cases/${caseId}`);
}
export async function notifyStaff(db: Db, caseId: string, kind: Kind, title: string, body: string, withEmail = false) {
  for (const s of await all('SELECT id FROM users WHERE is_staff AND suspended_at IS NULL', [], db)) await notify(db, s.id, caseId, kind, title, body, withEmail);
}
export const history = (db: Db, caseId: string | null, who: string, what: string) =>
  db.query('INSERT INTO history (case_id, who, what, created_at) VALUES ($1, $2, $3, $4)', [caseId, who, what, now()]);

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mailer = config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : null;
export async function sendEmails() {
  if (!mailer) return;
  for (let i = 0; i < 50; i++) {
    const m = await one(`UPDATE emails SET tries = tries + 1, next_at = now() + interval '10 minutes' * (tries + 1)
      WHERE id = (SELECT id FROM emails WHERE status = 'waiting' AND next_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
    if (!m) return;
    try {
      await mailer.sendMail({
        from: config.mailFrom, to: m.to_email, subject: m.subject, text: `${m.body}\n\n${m.button}: ${m.url}\n\n${config.appName}`,
        html: `<div style="font:16px/1.5 Arial,sans-serif;color:#17181c;max-width:520px;margin:auto;padding:24px"><p style="white-space:pre-line">${esc(m.body)}</p>
<p><a href="${esc(m.url)}" style="display:inline-block;background:#17181c;color:#fff;padding:12px 22px;border-radius:99px;text-decoration:none">${esc(m.button)}</a></p><p style="color:#6b6f78;font-size:13px">${esc(config.appName)}</p></div>`,
      });
      await pool.query("UPDATE emails SET status = 'sent', error = NULL WHERE id = $1", [m.id]);
    } catch (e) {
      await pool.query("UPDATE emails SET error = $2, status = CASE WHEN tries >= 6 THEN 'failed' ELSE 'waiting' END WHERE id = $1", [m.id, (e as Error).message]);
    }
  }
}
