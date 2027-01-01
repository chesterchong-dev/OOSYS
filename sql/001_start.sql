-- All money is in sen (RM 1.00 = 100). Days are calendar days in the time zone of the system.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  password_hash text,
  is_staff boolean NOT NULL DEFAULT false,
  is_owner boolean NOT NULL DEFAULT false,
  is_tenant boolean NOT NULL DEFAULT false,
  stripe_customer text,
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- Links to choose a password. They work once. Only the hash is stored.
CREATE TABLE password_links (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- Saved payment details. The card number itself is never here: only the payment company has it.
CREATE TABLE cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users,
  gateway text NOT NULL,
  customer_ref text NOT NULL,
  method_ref text NOT NULL,
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number int GENERATED ALWAYS AS IDENTITY UNIQUE,
  owner_id uuid NOT NULL REFERENCES users,
  tenant_id uuid REFERENCES users,
  property text NOT NULL,
  tenant_name text NOT NULL,
  tenant_email text NOT NULL CHECK (tenant_email = lower(tenant_email)),
  tenant_phone text NOT NULL DEFAULT '',
  pay_for text NOT NULL,
  note text NOT NULL DEFAULT '',
  amount bigint NOT NULL CHECK (amount >= 200),
  period text NOT NULL CHECK (period IN ('week', 'month', 'quarter', 'half', 'year')),
  first_on date NOT NULL,
  last_on date CHECK (last_on >= first_on),
  remind_days int NOT NULL DEFAULT 3 CHECK (remind_days BETWEEN 0 AND 14),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'completed', 'ended')),
  link_token text NOT NULL UNIQUE,
  card_id uuid REFERENCES cards,
  consent text,
  consent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (tenant_id IS DISTINCT FROM owner_id)
);
CREATE INDEX cases_owner ON cases (owner_id);
CREATE INDEX cases_tenant ON cases (tenant_id);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases,
  seq int NOT NULL,
  due_on date NOT NULL,
  amount bigint NOT NULL,
  -- check = the payment company gave no clear answer, so staff must look before anything is charged again
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'charging', 'failed', 'check', 'paid', 'cancelled')),
  tries int NOT NULL DEFAULT 0,
  try_on date,           -- next automatic try; empty = no more automatic tries
  reason text,           -- why it failed or was cancelled
  reminded boolean NOT NULL DEFAULT false,
  paid_at timestamptz,
  UNIQUE (case_id, seq)
);
CREATE INDEX payments_work ON payments (try_on) WHERE status IN ('scheduled', 'failed');

-- Every try to charge a card. It is saved BEFORE the payment company is asked, and its id is the key that makes
-- asking twice harmless.
CREATE TABLE attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments,
  card_id uuid NOT NULL REFERENCES cards,
  manual boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'check', 'paid', 'failed')),
  ref text,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  asked_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX attempts_payment ON attempts (payment_id);
CREATE UNIQUE INDEX attempts_one_open ON attempts (payment_id) WHERE status IN ('started', 'check');
CREATE UNIQUE INDEX attempts_one_paid ON attempts (payment_id) WHERE status = 'paid';

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases,
  payment_id uuid UNIQUE REFERENCES payments,   -- filled for receipts
  receipt_no int UNIQUE,
  name text NOT NULL,
  mime text NOT NULL,
  size int NOT NULL,
  data bytea NOT NULL,
  uploaded_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((payment_id IS NULL) = (receipt_no IS NULL))
);
CREATE INDEX files_case ON files (case_id);
CREATE SEQUENCE receipt_numbers;

-- A visit to the page of the payment company where the tenant enters the card.
CREATE TABLE card_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES cases,
  user_id uuid NOT NULL REFERENCES users,
  ref text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  case_id uuid REFERENCES cases,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notices_user ON notices (user_id, id DESC);

CREATE TABLE emails (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  button text NOT NULL,
  url text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'failed')),
  tries int NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX emails_waiting ON emails (next_at) WHERE status = 'waiting';

CREATE TABLE history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid REFERENCES cases,
  who text NOT NULL,
  what text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX history_case ON history (case_id, id DESC);

CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL);
