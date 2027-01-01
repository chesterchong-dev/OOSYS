// A small web server: addresses, forms, sessions and safety headers.
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { config } from './config.ts';
import { endSession, sessionUser } from './auth.ts';
import type { Row } from './db.ts';
import type { Html } from './html.ts';
import { isDay } from './time.ts';
import type { Upload } from './cases.ts';

export const MAX_FILE = 10 * 1024 * 1024;
const TYPES: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const FILE_TYPES = Object.keys(TYPES).map((t) => `.${t}`).join(',');

export class Problem extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

/** Reads a form and collects what is wrong, in plain words. */
export class Form {
  readonly errors: Record<string, string> = {};
  readonly #data: FormData;
  constructor(data: FormData) { this.#data = data; }
  get ok() { return Object.keys(this.errors).length === 0; }
  raw(name: string) { const v = this.#data.get(name); return typeof v === 'string' ? v : ''; }
  fail(name: string, message: string) { this.errors[name] ??= message; }
  text(name: string, label: string, max = 200, needed = true) {
    // eslint-disable-next-line no-control-regex
    const v = this.raw(name).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    if (!v && needed) this.fail(name, `Fill in: ${label}.`);
    if (v.length > max) this.fail(name, `Too long. Use at most ${max} characters.`);
    return v;
  }
  line(name: string, label: string, max = 200, needed = true) { return this.text(name, label, max, needed).replace(/\s+/g, ' '); }
  email(name: string) {
    const v = this.line(name, 'email', 200).toLowerCase();
    if (v && !/^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/.test(v)) this.fail(name, 'This email does not look right.');
    return v;
  }
  password(name: string) {
    const v = this.raw(name);
    if (v.length < 10) this.fail(name, 'Use at least 10 characters.');
    if (v.length > 200) this.fail(name, 'Use at most 200 characters.');
    return v;
  }
  phone(name: string) {
    const v = this.line(name, 'phone', 30, false);
    if (v && !/^\+?[\d\s()-]{7,}$/.test(v)) this.fail(name, 'This phone number does not look right.');
    return v;
  }
  money(name: string, label: string) {
    const v = this.raw(name).trim().replace(/^rm\s*/i, '').replace(/,(?=\d{3}(\D|$))/g, '');
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(v)) { this.fail(name, `Fill in ${label} as a number, for example 1500.00.`); return 0; }
    const [rm, sen = ''] = v.split('.');
    const total = Number(rm) * 100 + Number(sen.padEnd(2, '0'));
    if (total < 200) this.fail(name, 'The smallest amount is RM 2.00.');
    if (total > 10_000_000) this.fail(name, 'The largest amount is RM 100,000.00.');
    return total;
  }
  day(name: string, label: string, needed = true) {
    const v = this.raw(name).trim();
    if (!v && !needed) return null;
    if (!isDay(v) || v > '2100-01-01') { this.fail(name, `Choose ${label}.`); return null; }
    return v;
  }
  choice<T extends string>(name: string, options: readonly T[], label: string): T {
    const v = this.raw(name) as T;
    if (!options.includes(v)) this.fail(name, `Choose ${label}.`);
    return v;
  }
  async file(name: string): Promise<Upload | null> {
    const f = this.#data.get(name);
    if (!f || typeof f === 'string' || (!f.size && !f.name)) return null;
    const clean = f.name.replace(/[\x00-\x1f\x7f/\\"<>|:*?]/g, '_').trim().slice(-120) || 'file';
    const mime = TYPES[clean.split('.').pop()!.toLowerCase()];
    if (!mime) this.fail(name, 'Use a PDF, photo or Word file.');
    else if (!f.size) this.fail(name, 'This file is empty.');
    else if (f.size > MAX_FILE) this.fail(name, 'The file is larger than 10 MB.');
    return mime ? { name: clean, mime, data: Buffer.from(await f.arrayBuffer()) } : null;
  }
}

export interface Ctx { user: Row | null; params: string[]; query: URLSearchParams; form: Form; token: string; setCookie: string[] }
export type Result = { page: Html; status?: number } | { to: string } | { file: { name: string; mime: string; data: Buffer } } | { json: unknown };
type Handler = (c: Ctx) => Promise<Result>;
type Access = 'anyone' | 'member' | 'staff';
const routes: { method: string; pattern: RegExp; access: Access; handler: Handler }[] = [];
/** ":x" in the path is one value. `access` says who may use it. */
export function route(method: 'GET' | 'POST', path: string, access: Access, handler: Handler) {
  routes.push({ method, access, handler, pattern: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`) });
}

const secure = config.publicUrl.startsWith('https://');
const COOKIE = secure ? '__Host-session' : 'rent_session';
export const cookie = (value: string, maxAge: number) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
export async function signOut(c: Ctx) { await endSession(c.token); c.setCookie.push(cookie('', 0)); }

const HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self' https://checkout.stripe.com https://connect.stripe.com; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};
const STATIC: Record<string, string> = {
  '/app.css': 'text/css; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8', '/icon.svg': 'image/svg+xml', '/fonts/instrument-sans-latin-wght-normal.woff2': 'font/woff2',
};

async function body(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_FILE + 200_000) throw new Problem(413, 'The file is larger than 10 MB.');
    parts.push(part as Buffer);
  }
  const type = req.headers['content-type'] ?? '';
  if (!size) return new FormData();
  try { return await new Response(Buffer.concat(parts), { headers: { 'Content-Type': type } }).formData(); } catch { throw new Problem(400, 'The form could not be read.'); }
}

export function createServer(problemPage: (status: number, message: string, user: Row | null) => Html) {
  async function answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x'), method = req.method === 'HEAD' ? 'GET' : req.method ?? 'GET';
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    if (method === 'GET' && STATIC[url.pathname]) {
      res.writeHead(200, { 'Content-Type': STATIC[url.pathname], 'Cache-Control': url.pathname.startsWith('/fonts') ? 'public, max-age=31536000' : 'no-cache' });
      return res.end(await readFile(new URL(`../public${url.pathname}`, import.meta.url)));
    }
    res.setHeader('Cache-Control', 'no-store');
    let user: Row | null = null;
    const show = (status: number, message: string) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(String(problemPage(status, message, user)));
    try {
      const token = (req.headers.cookie ?? '').split(/;\s*/).find((v) => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
      if (token) user = await sessionUser(token) ?? null;
      const here = routes.filter((r) => r.method === method).map((r) => ({ r, m: r.pattern.exec(url.pathname) })).find((x) => x.m);
      if (!here) throw new Problem(404, 'This page does not exist.');
      // Only our own pages may send forms.
      if (method === 'POST' && req.headers.origin !== new URL(config.publicUrl).origin) throw new Problem(403, `Open the system at ${config.publicUrl} and try again.`);
      if (here.r.access !== 'anyone' && !user) { if (method !== 'GET') req.resume(); return res.writeHead(303, { Location: `/login${method === 'GET' ? `?next=${encodeURIComponent(url.pathname)}` : ''}` }).end(); }
      if (here.r.access === 'staff' && !user!.is_staff) throw new Problem(404, 'This page does not exist.');
      let params: string[];
      try { params = here.m!.slice(1).map(decodeURIComponent); } catch { throw new Problem(404, 'This page does not exist.'); }
      const ctx: Ctx = { user, token, params, query: url.searchParams, form: new Form(method === 'POST' ? await body(req) : new FormData()), setCookie: [] };
      const r = await here.r.handler(ctx);
      if (ctx.setCookie.length) res.setHeader('Set-Cookie', ctx.setCookie);
      if ('to' in r) return res.writeHead(303, { Location: r.to }).end();
      if ('json' in r) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.json));
      if ('file' in r) {
        return res.writeHead(200, {
          'Content-Type': r.file.mime, 'Content-Length': r.file.data.length,
          'Content-Disposition': `attachment; filename="${r.file.name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(r.file.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`,
        }).end(r.file.data);
      }
      res.writeHead(r.status ?? 200, { 'Content-Type': 'text/html; charset=utf-8' }).end(String(r.page));
    } catch (e) {
      if (!req.complete) { res.setHeader('Connection', 'close'); req.resume(); }
      if (e instanceof Problem) return show(e.status, e.message);
      console.error(method, url.pathname.replace(/^\/(invite|password)\/.*/, '/$1/…'), e);
      show(500, 'Something went wrong on our side. Nothing was lost. Please try again.');
    }
  }
  return http.createServer((req, res) => { answer(req, res).catch((e) => { console.error(e); res.destroy(); }); });
}
