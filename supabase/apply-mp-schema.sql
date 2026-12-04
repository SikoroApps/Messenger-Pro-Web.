-- Messenger Pro Web - complete Supabase schema for the existing project
--
-- GENERATED FILE - do not edit by hand.
-- Regenerate with: node scripts/build-supabase-bundle.mjs
--
-- This is the single ordered script to paste into the existing Supabase
-- project's SQL editor. It is the same DDL as:
--   supabase/migrations/202612040010_mp_durable_persistence.sql
--   supabase/migrations/202612040012_mp_sms_otp_registration.sql
--   supabase/migrations/202612040011_mp_durable_rls.sql
--
-- Properties:
--   * One transaction: any failure rolls the whole run back.
--   * Additive and repeatable: IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
--   * No DROP, TRUNCATE, or DELETE of application data.
--   * Does not touch the existing public tables (profiles, messages, ...).
--   * Namespaced tables only: public.mp_*.
--   * RLS is applied last; anon/authenticated are revoked and only service_role
--     is granted access. No permissive policy is created.
--
-- Do NOT run supabase/migrations/202611290001_initial_schema.sql against this
-- project. That legacy migration targets a different schema.

BEGIN;

-- =========================================================================
-- PHASE 1/3 - tables, indexes, and private attachment bucket
-- Source: supabase/migrations/202612040010_mp_durable_persistence.sql
-- =========================================================================

-- Messenger Pro Web - durable application persistence for Supabase PostgreSQL
--
-- Why the "mp_" prefix?
--   The live Supabase project already contains unrelated/public tables
--   (profiles, messages, contacts, calls, ...). The application has always kept
--   its own SQLite schema, so this migration creates a namespaced copy of the
--   exact application schema instead of mutating tables that may belong to
--   another integration. This is additive and non-destructive.
--
-- Type policy:
--   The Node server was written against SQLite. To avoid a risky type rewrite,
--   this schema intentionally keeps TEXT ISO-8601 timestamps, TEXT JSON,
--   TEXT identifiers, and INTEGER 0/1 booleans. PostgreSQL accepts all of these
--   and the server can copy rows without conversion.
--
-- Repeatability:
--   Every statement is IF NOT EXISTS / ADD COLUMN IF NOT EXISTS. The migration
--   never drops, truncates, or deletes data. Applying it more than once is safe.
--
-- Application:
--   Run this file in the Supabase SQL editor (or `supabase db push`) BEFORE
--   enabling durable persistence. Until it is applied the server reports
--   persistence.durable = false in /api/diagnostics/health and keeps running on
--   the ephemeral cache.



CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------------------------------------------------------------------------
-- Identity, authentication, security and sessions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mp_users (
  id TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL UNIQUE,
  country_code TEXT NOT NULL DEFAULT '+1',
  username TEXT UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  status_text TEXT NOT NULL DEFAULT 'Available',
  presence_status TEXT NOT NULL DEFAULT 'available',
  role TEXT NOT NULL DEFAULT 'user',
  account_status TEXT NOT NULL DEFAULT 'active',
  password_hash TEXT,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  recovery_codes_hash_json TEXT NOT NULL DEFAULT '[]',
  verified INTEGER NOT NULL DEFAULT 0,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  phone_verification_status TEXT NOT NULL DEFAULT 'unverified',
  phone_verification_method TEXT NOT NULL DEFAULT 'none',
  suspended INTEGER NOT NULL DEFAULT 0,
  deletion_requested_at TEXT,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  pin_hash TEXT,
  app_lock_enabled INTEGER NOT NULL DEFAULT 0,
  app_lock_mode TEXT,
  public_key TEXT NOT NULL,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  supabase_user_id TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS supabase_user_id TEXT;
ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS phone_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS phone_verification_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS phone_verification_method TEXT NOT NULL DEFAULT 'none';
ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS app_lock_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.mp_users ADD COLUMN IF NOT EXISTS app_lock_mode TEXT;

CREATE INDEX IF NOT EXISTS mp_users_username_lower_idx ON public.mp_users (lower(username));
CREATE INDEX IF NOT EXISTS mp_users_supabase_user_id_idx ON public.mp_users (supabase_user_id);

CREATE TABLE IF NOT EXISTS public.mp_device_approvals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  purpose TEXT NOT NULL,
  approval_code_hash TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_os TEXT NOT NULL,
  ip_addr TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
ALTER TABLE public.mp_device_approvals ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.mp_auth_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  challenge TEXT NOT NULL,
  user_id TEXT REFERENCES public.mp_users(id) ON DELETE CASCADE,
  phone_e164 TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_otp_challenges (
  id TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  delivered_via TEXT NOT NULL DEFAULT 'local_preview',
  status TEXT NOT NULL DEFAULT 'pending',
  gateway_message_id TEXT,
  purpose TEXT NOT NULL DEFAULT 'registration',
  resend_available_at TEXT,
  consumed_at TEXT,
  request_ip TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
ALTER TABLE public.mp_otp_challenges ADD COLUMN IF NOT EXISTS gateway_message_id TEXT;

CREATE TABLE IF NOT EXISTS public.mp_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  device_os TEXT NOT NULL,
  ip_addr TEXT NOT NULL,
  trusted INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_auth_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  phone_e164 TEXT NOT NULL,
  event_type TEXT NOT NULL,
  ip_addr TEXT NOT NULL,
  risk_score INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_webauthn_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_spki TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  device_label TEXT NOT NULL DEFAULT 'Platform Authenticator',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS public.mp_push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL DEFAULT '',
  auth TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_quarantined_hashes (
  sha256 TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  added_by TEXT,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Contacts, communities and conversations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mp_contacts (
  owner_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  contact_user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  local_alias TEXT,
  notes TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'General',
  is_favorite INTEGER NOT NULL DEFAULT 0,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, contact_user_id)
);

CREATE TABLE IF NOT EXISTS public.mp_communities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  banner_url TEXT,
  is_public INTEGER NOT NULL DEFAULT 1,
  rules TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_community_members (
  community_id TEXT NOT NULL REFERENCES public.mp_communities(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'approved',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (community_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.mp_conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct', 'group', 'channel')),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  community_id TEXT REFERENCES public.mp_communities(id) ON DELETE CASCADE,
  disappearing_ttl INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES public.mp_users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_conversation_members (
  conversation_id TEXT NOT NULL REFERENCES public.mp_conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  muted INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'All',
  last_read_at TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.mp_attachments (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  view_once INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  scan_status TEXT NOT NULL DEFAULT 'clean',
  scan_engine TEXT NOT NULL DEFAULT 'builtin_magic_xss_sha256',
  created_at TEXT NOT NULL
);
ALTER TABLE public.mp_attachments ADD COLUMN IF NOT EXISTS scan_status TEXT NOT NULL DEFAULT 'clean';
ALTER TABLE public.mp_attachments ADD COLUMN IF NOT EXISTS scan_engine TEXT NOT NULL DEFAULT 'builtin_magic_xss_sha256';

CREATE TABLE IF NOT EXISTS public.mp_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES public.mp_conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  msg_type TEXT NOT NULL DEFAULT 'text',
  reply_to_id TEXT,
  forwarded_from_id TEXT,
  attachment_id TEXT REFERENCES public.mp_attachments(id) ON DELETE SET NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  edited_at TEXT,
  edit_history_json TEXT NOT NULL DEFAULT '[]',
  deleted_for_everyone INTEGER NOT NULL DEFAULT 0,
  scheduled_for TEXT,
  expires_at TEXT,
  view_once INTEGER NOT NULL DEFAULT 0,
  view_once_opened_at TEXT,
  created_at TEXT NOT NULL
);
ALTER TABLE public.mp_messages ADD COLUMN IF NOT EXISTS view_once_opened_at TEXT;

CREATE TABLE IF NOT EXISTS public.mp_message_reactions (
  message_id TEXT NOT NULL REFERENCES public.mp_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS public.mp_message_receipts (
  message_id TEXT NOT NULL REFERENCES public.mp_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.mp_message_stars (
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES public.mp_messages(id) ON DELETE CASCADE,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'Saved',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS public.mp_calls (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES public.mp_conversations(id) ON DELETE SET NULL,
  caller_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  call_type TEXT NOT NULL CHECK (call_type IN ('voice', 'video')),
  status TEXT NOT NULL CHECK (status IN ('ringing', 'connected', 'ended', 'missed', 'rejected')),
  duration_sec INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS public.mp_call_links (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Instant Call Room',
  call_type TEXT NOT NULL CHECK (call_type IN ('voice', 'video')) DEFAULT 'video',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Status, social and productivity data
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mp_statuses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  bg_color TEXT NOT NULL DEFAULT '#1e293b',
  font_style TEXT NOT NULL DEFAULT 'sans',
  location_tag TEXT,
  audience TEXT NOT NULL DEFAULT 'contacts',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_status_views (
  status_id TEXT NOT NULL REFERENCES public.mp_statuses(id) ON DELETE CASCADE,
  viewer_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  reaction TEXT,
  viewed_at TEXT NOT NULL,
  PRIMARY KEY (status_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS public.mp_social_posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  media_url TEXT,
  privacy TEXT NOT NULL DEFAULT 'public',
  hashtags_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_post_reactions (
  post_id TEXT NOT NULL REFERENCES public.mp_social_posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL DEFAULT 'like',
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.mp_post_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES public.mp_social_posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_user_follows (
  follower_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'approved',
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);

CREATE TABLE IF NOT EXISTS public.mp_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source_message_id TEXT,
  due_at TEXT,
  completed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_calendar_events (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES public.mp_conversations(id) ON DELETE SET NULL,
  creator_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  meeting_link TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_target TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_user_settings (
  user_id TEXT PRIMARY KEY REFERENCES public.mp_users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'light',
  accent_color TEXT NOT NULL DEFAULT '#2563eb',
  font_size TEXT NOT NULL DEFAULT 'md',
  density TEXT NOT NULL DEFAULT 'comfortable',
  language TEXT NOT NULL DEFAULT 'en',
  rtl_enabled INTEGER NOT NULL DEFAULT 0,
  high_contrast INTEGER NOT NULL DEFAULT 0,
  reduced_motion INTEGER NOT NULL DEFAULT 0,
  low_data_mode INTEGER NOT NULL DEFAULT 0,
  auto_download TEXT NOT NULL DEFAULT 'wifi',
  chat_wallpaper TEXT NOT NULL DEFAULT 'default',
  contacts_permission_granted INTEGER NOT NULL DEFAULT 0,
  privacy_json TEXT NOT NULL,
  notifications_json TEXT NOT NULL
);
ALTER TABLE public.mp_user_settings ADD COLUMN IF NOT EXISTS chat_wallpaper TEXT NOT NULL DEFAULT 'default';
ALTER TABLE public.mp_user_settings ADD COLUMN IF NOT EXISTS contacts_permission_granted INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.mp_backups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  encrypted_hash TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_abuse_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.mp_platform_announcements (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES public.mp_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Indexes mirroring the SQLite indexes
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS mp_idx_messages_conv_created ON public.mp_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_otp_phone ON public.mp_otp_challenges(phone_e164, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_otp_phone_purpose_status ON public.mp_otp_challenges(phone_e164, purpose, status, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_auth_challenges_expiry ON public.mp_auth_challenges(purpose, expires_at);
CREATE INDEX IF NOT EXISTS mp_idx_notif_user ON public.mp_notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_device_approvals_user ON public.mp_device_approvals(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_webauthn_user ON public.mp_webauthn_credentials(user_id, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_push_user ON public.mp_push_subscriptions(user_id, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_sessions_user_active ON public.mp_sessions(user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS mp_idx_contacts_owner ON public.mp_contacts(owner_id);
CREATE INDEX IF NOT EXISTS mp_idx_conversation_members_user ON public.mp_conversation_members(user_id);
CREATE INDEX IF NOT EXISTS mp_idx_community_members_user ON public.mp_community_members(user_id);
CREATE INDEX IF NOT EXISTS mp_idx_tasks_user ON public.mp_tasks(user_id, created_at);
CREATE INDEX IF NOT EXISTS mp_idx_notes_user ON public.mp_notes(user_id, updated_at);

-- Attachment bytes live in a private Supabase Storage bucket so they survive
-- Render Free restarts. Only the server-side service role can access it; no
-- anon/authenticated storage policies are created. The guard keeps this
-- migration usable on a plain PostgreSQL instance that has no Storage schema.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'storage') THEN
    BEGIN
      INSERT INTO storage.buckets (id, name, public, file_size_limit)
      VALUES ('mp-attachments', 'mp-attachments', FALSE, 15728640)
      ON CONFLICT (id) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Could not create the mp-attachments storage bucket automatically: %. Create it manually as a private bucket.', SQLERRM;
    END;
  END IF;
END
$$;

-- =========================================================================
-- PHASE 2/3 - additive SMS OTP columns and index
-- Source: supabase/migrations/202612040012_mp_sms_otp_registration.sql
-- =========================================================================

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

-- =========================================================================
-- PHASE 3/3 - enable RLS and grant only service_role
-- Source: supabase/migrations/202612040011_mp_durable_rls.sql
-- =========================================================================

-- Messenger Pro Web - RLS lockdown for durable persistence tables
--
-- The Node server connects with the Supabase service-role key and therefore
-- bypasses RLS on the server side. Browser/anon clients must never read these
-- tables directly. This migration:
--   1. enables row level security on every mp_* table,
--   2. revokes all privileges from the anon/authenticated PostgREST roles,
--   3. grants CRUD only to service_role,
--   4. intentionally defines no permissive policies for anon/authenticated.
--
-- "No policy" under RLS means deny. This is stricter (and safer) than trying to
-- map the application's custom HMAC sessions onto Supabase auth.uid(), because
-- the application's user ids are opaque text ids (usr_*), not Supabase UUIDs.
--
-- Repeatable: safe to run multiple times.



DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'mp_users',
    'mp_device_approvals',
    'mp_auth_challenges',
    'mp_otp_challenges',
    'mp_sessions',
    'mp_auth_audit_logs',
    'mp_webauthn_credentials',
    'mp_push_subscriptions',
    'mp_quarantined_hashes',
    'mp_contacts',
    'mp_communities',
    'mp_community_members',
    'mp_conversations',
    'mp_conversation_members',
    'mp_attachments',
    'mp_messages',
    'mp_message_reactions',
    'mp_message_receipts',
    'mp_message_stars',
    'mp_calls',
    'mp_call_links',
    'mp_statuses',
    'mp_status_views',
    'mp_social_posts',
    'mp_post_reactions',
    'mp_post_comments',
    'mp_user_follows',
    'mp_tasks',
    'mp_notes',
    'mp_calendar_events',
    'mp_notifications',
    'mp_user_settings',
    'mp_backups',
    'mp_abuse_reports',
    'mp_platform_announcements'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$$;

COMMIT;
