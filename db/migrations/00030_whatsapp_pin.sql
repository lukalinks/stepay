-- WhatsApp PIN + lockout for in-chat signing (upgrade path if 00029 already applied)

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS whatsapp_pin_hash TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_pin_failed INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS whatsapp_pin_locked_until TIMESTAMPTZ;

ALTER TABLE whatsapp_bot_sessions
  ADD COLUMN IF NOT EXISTS payload_json TEXT;

CREATE INDEX IF NOT EXISTS idx_whatsapp_bot_sessions_updated
  ON whatsapp_bot_sessions (updated_at DESC);
