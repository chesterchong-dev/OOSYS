// Practice mode: no payment company, no real cards, no money.
import type { Gateway } from './types.ts';
import { one, pool } from '../db.ts';

export const PRETEND_CARDS = {
  ok: { label: 'Practice card •••• 4242', name: 'A card that works', text: 'Every payment succeeds.' },
  second: { label: 'Practice card •••• 0341', name: 'A card that works on the second try', text: 'Each payment fails first, and succeeds one day later.' },
  poor: { label: 'Practice card •••• 9995', name: 'A card without enough money', text: 'Every payment fails.' },
} as const;
export type PretendCard = keyof typeof PRETEND_CARDS;

export const choosePretendCard = (visit: string, card: PretendCard) =>
  pool.query(`UPDATE card_visits SET ref = $2 WHERE id = $1 AND NOT done`, [visit, `chosen:${card}:${visit}`]);

export const setPretendAccount = (account: string, ready: boolean) =>
  pool.query('INSERT INTO settings VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [account, ready ? 'ready' : 'stopped']);

export const pretendGateway: Gateway = {
  name: 'pretend',
  async openAccount({ id }) { return `practice_${id}`; },
  async accountPage() { return '/practice-account'; },
  async accountReady(account) { return !!await one("SELECT 1 FROM settings WHERE key = $1 AND value = 'ready'", [account]); },
  async startCard({ visit }) { return { url: `/practice-card/${visit}`, ref: `open:${visit}` }; },
  async finishCard(ref) {
    const [state, card] = ref.split(':');
    if (state !== 'chosen') return null;
    return { customer: 'practice', method: card, label: PRETEND_CARDS[card as PretendCard].label };
  },
  async charge({ account, key, method, paymentId }) {
    if (!await pretendGateway.accountReady(account)) return { result: 'held' };
    const ref = `practice_${key.slice(0, 8)}`;
    const failed = { result: 'failed', ref, reason: 'There is not enough money on the card.' } as const;
    if (method === 'poor') return failed;
    if (method === 'second') {
      const before = await one("SELECT 1 FROM attempts WHERE payment_id = $1 AND status = 'failed'", [paymentId]);
      if (!before) return failed;
    }
    return { result: 'paid', ref };
  },
};
