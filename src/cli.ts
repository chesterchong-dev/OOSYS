// Makes the first staff account:  npm run staff -- "Your Name" you@company.com
import { inviteStaff } from './auth.ts';
import { config } from './config.ts';
import { migrate, pool } from './db.ts';
const [name, mail] = process.argv.slice(2);
if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail ?? '')) { console.error('Use: npm run staff -- "Your Name" you@company.com'); process.exit(1); }
await migrate();
const link = await inviteStaff(name, mail.toLowerCase());
console.log(link ? `\nOpen this link to choose your password (it works for 3 days):\n${config.publicUrl}${link}\n` : 'This email already belongs to an owner or tenant. Use another email for staff.');
await pool.end();
