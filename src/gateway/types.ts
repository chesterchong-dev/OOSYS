// What the system needs from a payment company. To add another one, write a file like stripe.ts.
export interface SavedCard { customer: string; method: string; label: string }
export type Answer =
  | { result: 'paid'; ref: string }
  | { result: 'failed'; reason: string; ref?: string }
  /** No clear answer yet. The same attempt is asked again later with the same key, so nothing is charged twice. */
  | { result: 'unknown'; reason: string; ref?: string };

export interface Gateway {
  name: string;
  /** Opens a page where the tenant enters the card. `ref` is used later to fetch the saved card. */
  startCard(input: { visit: string; user: { id: string; email: string; name: string; stripe_customer: string | null }; backUrl: string; cancelUrl: string }):
    Promise<{ url: string; ref: string; customer?: string }>;
  /** The saved card, or null if the tenant has not finished. */
  finishCard(ref: string): Promise<SavedCard | null>;
  charge(input: { key: string; ref: string | null; amount: number; customer: string; method: string; text: string; paymentId: string; tries: number }): Promise<Answer>;
}
