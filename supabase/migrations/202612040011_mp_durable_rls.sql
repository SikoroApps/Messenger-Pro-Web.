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

BEGIN;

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
