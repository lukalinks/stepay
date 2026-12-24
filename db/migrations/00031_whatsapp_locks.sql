-- Per-phone processing lock so concurrent WhatsApp messages cannot race a PIN confirm.

CREATE TABLE IF NOT EXISTS whatsapp_bot_locks (
  phone TEXT PRIMARY KEY,
  lock_token TEXT NOT NULL,
  locked_until TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_bot_locks_until
  ON whatsapp_bot_locks (locked_until);

CREATE INDEX IF NOT EXISTS idx_whatsapp_bot_sessions_updated
  ON whatsapp_bot_sessions (updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_whatsapp_pin_locked
  ON users (whatsapp_pin_locked_until)
  WHERE whatsapp_pin_locked_until IS NOT NULL;
