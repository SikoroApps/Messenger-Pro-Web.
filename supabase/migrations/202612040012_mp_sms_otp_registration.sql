-- Additive OTP registration fields for deployments that already applied
-- 202612040010_mp_durable_persistence.sql. Safe to re-run; no data is removed
-- and no existing challenge code hash is rewritten.
--
-- Codes are stored only as keyed HMAC hashes. RLS remains enabled and browser
-- roles have no access to this table (see 202612040011_mp_durable_rls.sql).

ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS gateway_message_id TEXT;
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'registration';
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS resend_available_at TEXT;
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS consumed_at TEXT;
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS request_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS mp_idx_otp_phone_purpose_status
  ON public.mp_otp_challenges(phone_e164, purpose, status, created_at);
