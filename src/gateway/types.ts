// What the system needs from a payment company. To add another one, write a file like stripe.ts.
export interface SavedCard { customer: string; method: string; label: string }
export type Answer =
  | { result: 'paid'; ref: string }
  | { result: 'failed'; reason: string; ref?: string }
  /** The account of the owner can not take payments now. Nothing was charged, and it is not the fault of the tenant. */
  | { result: 'held'; ref?: string }
  /** No clear answer yet. The same attempt is asked again later with the same key, so nothing is charged twice. */
  | { result: 'unknown'; reason: string; ref?: string };

export interface Gateway {
  name: string;
  /** Makes an account for an owner. The money of the tenants goes straight there. */
  openAccount(owner: { id: string; email: string }): Promise<string>;
  /** The page where the owner fills in their own and bank details. */
  accountPage(account: string, returnUrl: string): Promise<string>;
  /** Can this account take payments now? */
  accountReady(account: string): Promise<boolean>;
  /** Opens a page where the tenant enters the card. `ref` is used later to fetch the saved card. */
  startCard(input: { account: string; visit: string; user: { id: string; email: string; name: string }; customer: string | null; backUrl: string; cancelUrl: string }):
    Promise<{ url: string; ref: string; customer?: string }>;
  /** The saved card, or null if the tenant has not finished. */
  finishCard(ref: string, account: string): Promise<SavedCard | null>;
  charge(input: { account: string; key: string; ref: string | null; amount: number; customer: string; method: string; text: string; paymentId: string; tries: number }): Promise<Answer>;
}
