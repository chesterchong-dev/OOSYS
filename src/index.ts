import { server } from './app.ts';
import { checkPayouts, work } from './billing.ts';
import { finishOpenVisits } from './cases.ts';
import { config, noRealMoney } from './config.ts';
import { migrate, pool } from './db.ts';
import { gateway } from './gateway/index.ts';
import { sendEmails } from './notify.ts';
import { loadClock } from './time.ts';

await migrate();
await loadClock();
const web = server().listen(config.port, () => console.log(`${config.appName}: ${config.publicUrl} (${gateway.name}, ${noRealMoney ? 'practice, no real money' : 'REAL MONEY'})`));

let busy: Promise<void> | null = null, stopping = false;
async function round() {
  for (const job of [checkPayouts, finishOpenVisits, work, sendEmails] as (() => Promise<void>)[]) {
    if (stopping) return;
    await job().catch((e: Error) => console.error(`${job.name}:`, e));
  }
}
const tick = () => { busy ??= round().finally(() => { busy = null; }); };
const timer = setInterval(tick, 60_000);
tick();
const mail = setInterval(() => { if (!stopping) sendEmails().catch((e: Error) => console.error('email:', e.message)); }, 10_000);

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, async () => {
  stopping = true;
  clearInterval(timer); clearInterval(mail);
  web.close();
  await busy;
  await pool.end();
  process.exit(0);
});
