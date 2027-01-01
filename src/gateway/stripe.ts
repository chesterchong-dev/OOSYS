// Stripe. The tenant enters the card on Stripe's own page, so card numbers never reach this system.
import { config } from '../config.ts';
import type { Answer, Gateway } from './types.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
class NoAnswer extends Error {}

async function call(method: 'GET' | 'POST', path: string, body?: Record<string, string>, key?: string): Promise<{ status: number; json: Json }> {
  let response: Response;
  try {
    response = await fetch(config.stripeUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${config.stripeKey}`, 'Stripe-Version': '2026-12-16.endive',
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body ? new URLSearchParams(body).toString() : undefined,
      signal: AbortSignal.timeout(40_000),
    });
    return { status: response.status, json: await response.json() as Json };
  } catch (e) { throw new NoAnswer(`Stripe did not answer: ${(e as Error).message}`); }
}
async function need(...args: Parameters<typeof call>) {
  const { status, json } = await call(...args);
  if (status >= 300) throw new Error(`Stripe ${args[1]}: ${status} ${json.error?.message ?? ''}`);
  return json;
}

const REASONS: Record<string, string> = {
  insufficient_funds: 'There is not enough money on the card.',
  expired_card: 'The card has expired.',
  authentication_required: 'The bank wants the tenant to approve this payment. Please enter the card again.',
  lost_card: 'The bank does not accept this card.', stolen_card: 'The bank does not accept this card.',
  card_velocity_exceeded: 'The card has reached its limit.',
};
const reason = (error: Json | null | undefined) =>
  REASONS[error?.decline_code] ?? REASONS[error?.code] ?? 'The bank declined the payment.';

function read(intent: Json): Answer {
  const ref = intent.id as string;
  if (intent.status === 'succeeded') return { result: 'paid', ref };
  if (intent.status === 'processing') return { result: 'unknown', ref, reason: 'The bank is still working on it.' };
  return { result: 'failed', ref, reason: intent.status === 'requires_action' ? REASONS.authentication_required : reason(intent.last_payment_error) };
}

export const stripeGateway: Gateway = {
  name: 'stripe',
  async startCard({ visit, user, backUrl, cancelUrl }) {
    const customer = user.stripe_customer
      ?? (await need('POST', '/v1/customers', { email: user.email, name: user.name, 'metadata[user_id]': user.id }, `customer-${user.id}`)).id as string;
    const session = await need('POST', '/v1/checkout/sessions', {
      mode: 'setup', currency: 'myr', 'allowed_payment_method_types[0]': 'card', customer, client_reference_id: visit,
      success_url: backUrl, cancel_url: cancelUrl,
    }, `visit-${visit}`);
    return { url: session.url, ref: session.id, customer };
  },
  async finishCard(ref) {
    const s = await need('GET', `/v1/checkout/sessions/${encodeURIComponent(ref)}?expand[]=setup_intent.payment_method`);
    const method = s.setup_intent?.payment_method;
    if (s.status !== 'complete' || s.setup_intent?.status !== 'succeeded' || !method?.id) return null;
    const brand = String(method.card?.brand ?? 'card');
    return { customer: s.customer, method: method.id, label: `${brand[0].toUpperCase()}${brand.slice(1)} •••• ${method.card?.last4 ?? '????'}` };
  },
  async charge({ key, ref, amount, customer, method, text, paymentId }) {
    try {
      const { status, json } = ref
        ? await call('GET', `/v1/payment_intents/${encodeURIComponent(ref)}`)
        : await call('POST', '/v1/payment_intents', {
          amount: String(amount), currency: 'myr', customer, payment_method: method, 'allowed_payment_method_types[0]': 'card',
          off_session: 'true', confirm: 'true', description: text, 'metadata[payment_id]': paymentId, 'metadata[attempt_id]': key,
        }, key);
      if (status < 300) return read(json);
      // 402 = the bank said no. 400 and 404 = this card can no longer be used. Nothing was charged in any of them.
      if (status === 402) return { result: 'failed', reason: reason(json.error), ref: json.error?.payment_intent?.id };
      if (!ref && (status === 400 || status === 404) && json.error?.type === 'invalid_request_error') {
        console.error('Stripe refused the request:', json.error.message);
        return { result: 'failed', reason: 'The saved card can no longer be used. Please enter it again.' };
      }
      return { result: 'unknown', reason: `Stripe answered ${status}: ${json.error?.message ?? ''}`, ref: ref ?? undefined };
    } catch (e) {
      if (e instanceof NoAnswer) return { result: 'unknown', reason: e.message, ref: ref ?? undefined };
      throw e;
    }
  },
};
