// The clock of the business, calendar days and payment dates.
import { config, pretend } from './config.ts';
import { one, pool } from './db.ts';

/** Days that staff moved the clock forward, to try things out. Only when payments are pretended. */
let shift = 0;
export async function loadClock() {
  if (pretend) shift = Number((await one("SELECT value FROM settings WHERE key = 'clock'"))?.value ?? 0);
}
export async function moveClock(days: number) {
  if (!pretend) throw new Error('The clock can only be moved in practice mode.');
  await pool.query(`INSERT INTO settings VALUES ('clock', $1) ON CONFLICT (key) DO UPDATE SET value = (settings.value::int + $1::int)::text`, [days]);
  await loadClock();
}
export const clockShift = () => shift;
export const now = () => new Date(Date.now() + shift * 86_400_000);

const parts = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (d: Date) => parts.format(d);
export const today = () => dayOf(now());
export const hourNow = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, hour: '2-digit', hourCycle: 'h23' }).format(now()));

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
export const isDay = (v: string) => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(utc(v).getTime()) && utc(v).toISOString().startsWith(v);
export const addDays = (day: string, n: number) => new Date(utc(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** Same day of the month; 31 January plus one month is the last day of February. */
export function addMonths(day: string, n: number) {
  const d = utc(day), want = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(want, last));
  return d.toISOString().slice(0, 10);
}

export const PERIODS = {
  week: { months: 0, text: 'every week' },
  month: { months: 1, text: 'every month' },
  quarter: { months: 3, text: 'every 3 months' },
  half: { months: 6, text: 'every 6 months' },
  year: { months: 12, text: 'every year' },
} as const;
export type Period = keyof typeof PERIODS;
/** The due day of payment number `seq` (the first is 0). Always counted from the first day, so the 31st comes back. */
export const dueDay = (first: string, period: Period, seq: number) =>
  period === 'week' ? addDays(first, 7 * seq) : addMonths(first, PERIODS[period].months * seq);

export const showDay = (day: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(utc(day));
export const showTime = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
export const money = (sen: number) => `RM ${(sen / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
