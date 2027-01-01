-- Rent goes straight to the account of the owner at the payment company.
ALTER TABLE users ADD payout_gateway text, ADD payout_account text, ADD payout_ready boolean NOT NULL DEFAULT false,
  ADD payout_checked_at timestamptz, DROP stripe_customer;
-- A tenant is a separate customer in the account of each owner, and a card can only be used in that account.
CREATE TABLE customers (
  user_id uuid NOT NULL REFERENCES users,
  account text NOT NULL,
  ref text NOT NULL,
  PRIMARY KEY (user_id, account)
);
ALTER TABLE cards ADD account text;
ALTER TABLE card_visits ADD account text;
