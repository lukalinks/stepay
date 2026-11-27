-- Additive: stock trades and USDY savings swaps. Does not alter existing tables.

CREATE TABLE IF NOT EXISTS stock_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product TEXT NOT NULL,
  side TEXT NOT NULL,
  symbol TEXT NOT NULL,
  token_address TEXT NOT NULL DEFAULT '',
  token_decimals SMALLINT NOT NULL DEFAULT 7,
  input_symbol TEXT NOT NULL,
  output_symbol TEXT NOT NULL,
  amount_input TEXT NOT NULL,
  amount_currency TEXT NOT NULL,
  input_smallest TEXT NOT NULL DEFAULT '0',
  quoted_output_smallest TEXT,
  min_output_smallest TEXT,
  output_human TEXT,
  price_usd TEXT,
  slippage_bps INTEGER NOT NULL DEFAULT 100,
  partner_fee_bps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  mode TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT 'mock',
  quote_json JSONB,
  intent_json JSONB,
  unsigned_xdr TEXT,
  tx_hash TEXT,
  error_message TEXT,
  confirm_code_hash TEXT,
  confirm_attempts SMALLINT NOT NULL DEFAULT 0,
  confirm_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_orders_user_created ON stock_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_orders_user_status ON stock_orders(user_id, status);

CREATE TABLE IF NOT EXISTS product_eligibility (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product TEXT NOT NULL,
  country_code TEXT,
  not_us_person BOOLEAN NOT NULL DEFAULT FALSE,
  accepted_notice BOOLEAN NOT NULL DEFAULT FALSE,
  blocked BOOLEAN NOT NULL DEFAULT FALSE,
  block_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, product)
);
