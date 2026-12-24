-- WhatsApp bot: inbound dedupe + short-lived conversation state

CREATE TABLE IF NOT EXISTS whatsapp_inbound_messages (
  message_id TEXT PRIMARY KEY,
  from_phone TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_inbound_created
  ON whatsapp_inbound_messages (created_at DESC);

CREATE TABLE IF NOT EXISTS whatsapp_bot_sessions (
  phone TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'idle',
  payload_json TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
