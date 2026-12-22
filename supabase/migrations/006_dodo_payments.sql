-- One row per Dodo Payments payment. Makes /api/dodo-webhook idempotent (a
-- repeated delivery never grants twice) and maps a refund back to the account
-- and plan it paid for. Run this BEFORE enabling the Dodo webhook.

CREATE TABLE IF NOT EXISTS public.dodo_payments (
  payment_id      text        PRIMARY KEY,
  subscription_id text,
  user_id         uuid,
  email           text        NOT NULL,
  plan            text        NOT NULL CHECK (plan IN ('credits', 'annual', 'lifetime')),
  status          text        NOT NULL DEFAULT 'processing'
                              CHECK (status IN ('processing', 'processed', 'refunded')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- No policies: only the service role (which bypasses RLS) may touch this table.
ALTER TABLE public.dodo_payments ENABLE ROW LEVEL SECURITY;
