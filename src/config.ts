const env = process.env;
const key = env.STRIPE_SECRET_KEY?.trim() ?? '';
if (key && !/^(sk|rk)_(test|live)_/.test(key)) throw new Error('STRIPE_SECRET_KEY does not look like a Stripe secret key.');

export const config = {
  appName: env.APP_NAME || 'RentLink',
  /** Printed on receipts as the company that runs the service. The money goes to the owner. */
  companyName: env.COMPANY_NAME || env.APP_NAME || 'RentLink',
  port: Number(env.PORT || 4200),
  publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 4200}`).replace(/\/+$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://app:app@localhost:5432/rent',
  timezone: 'Asia/Kuala_Lumpur',
  /** Automatic payments and reminders start at this hour. */
  startHour: Number(env.START_HOUR || 9),
  /** After a failed payment: one more try each day, this many times. */
  maxRetries: Number(env.MAX_RETRIES || 3),
  stripeKey: key,
  stripeUrl: env.STRIPE_API_URL || 'https://api.stripe.com',
  smtpUrl: env.SMTP_URL?.trim() ?? '',
  mailFrom: env.MAIL_FROM || 'RentLink <no-reply@localhost>',
};
/** No payment company at all: cards and payments are pretended. */
export const pretend = !key;
/** No real money moves, either pretended or with a Stripe test key. */
export const noRealMoney = pretend || key.includes('_test_');
