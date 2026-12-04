# Messenger Pro

Production internet-only communication platform with SMS-verified phone registration, WebAuthn passkey enrollment/sign-in, single-use trusted-device approval for existing accounts, privacy-hashed contact discovery, real-time messaging, voice/video calling signaling, communities, status stories, social feed, productivity tools, server-side Gemini AI assistance, and a live 1,000-feature verification registry (`MP-0001`–`MP-1000`). New accounts confirm a real six-digit SMS code through a server-only provider; sign-in still requires a passkey or trusted device. No password, fake code, SIM, or telecom lookup is used.

## Architecture
- **Full-Stack Web Platform**: React 19 + Tailwind CSS v4 + Express + WebSocket (`ws` on `/ws`) + `@google/genai`.
- **Durable persistence**: Supabase PostgreSQL is the system of record. SQLite (`better-sqlite3`) remains an in-process cache so the existing synchronous data-access and authentication code keeps working; on boot it is restored from Supabase, and mutating requests are acknowledged only after their changed rows are flushed. Attachment bytes use a private Supabase Storage bucket.
- **Supabase Infrastructure Package**: `supabase/apply-mp-schema.sql` (single ordered, idempotent apply script for the existing project), `supabase/migrations/202612040010_mp_durable_persistence.sql` (namespaced `mp_*` tables), `supabase/migrations/202612040011_mp_durable_rls.sql` (RLS lockdown), `supabase/migrations/202612040012_mp_sms_otp_registration.sql` (additive OTP fields), `supabase/functions/otp-dispatch/index.ts` (legacy bridge retired, always 410).
- **Android Native Source**: `android/` (Jetpack Compose, `minSdk = 26` for Android 8.0+, `abiFilters("armeabi-v7a", "arm64-v8a")` ABI splits) + `.github/workflows/android-release.yml`.

## Local Setup & Scripts
```bash
npm install
npm test        # Runs unit tests including passkey/device auth rules, App Lock PIN/pattern, contact hashing, and 1,000-feature registry verification
npm run lint    # TypeScript check
npm run dev     # Starts Express + WebSocket + Vite server on port 3000
npm run build   # Builds production frontend bundle
```

## Environment Variables (`.env.example`)
- `GEMINI_API_KEY`: Enables server-side AI Assistant, smart replies, summarization, translation, and task extraction.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: The existing Supabase project. `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` make PostgreSQL the durable store; the service-role key must remain server-only.
- `SESSION_SECRET`: Server-side HMAC token signing secret. Also used for OTP hashes unless `OTP_HASH_SECRET` is set.
- `SMS_PROVIDER`, `SMS_PROVIDER_URL`, `SMS_PROVIDER_API_KEY`, `SMS_PROVIDER_SENDER`, `OTP_HASH_SECRET`: Server-only real SMS registration provider. Set `SMS_PROVIDER=generic` and point `SMS_PROVIDER_URL` at an HTTPS JSON endpoint that accepts `{ to, message, sender, purpose }` with a bearer/API-key header. The code is generated and HMAC-hashed on the server and is never returned by the API. Until configured, `/api/auth/otp/request` returns JSON 503 and no code is generated.
- `APP_URL`: Exact public HTTPS origin (for example `https://messenger-pro.onrender.com`). Required in production for passkey RP ID / origin validation unless the platform provides `RENDER_EXTERNAL_URL` (Render does).
- `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS`: Optional explicit WebAuthn relying-party ID and comma-separated extra origins. Wildcards are rejected.
- `DATA_DIR`: Ephemeral local SQLite cache directory. Defaults to `./data`. On Render Free it is rebuilt from Supabase on every boot; it is **not** durable storage.
- `SEED_DEMO_DATA`: Set to `true` only for local/demo environments. Production with Supabase persistence starts without seeded accounts.

## Render Free + Supabase Persistence
Render Free does not provide a persistent disk. This repository therefore does **not** require one:

- `render.yaml` uses `plan: free`, has no `disk:` block, and no `DATA_DIR=/var/data`.
- Supabase PostgreSQL is the durable copy of accounts, sessions, WebAuthn credentials, device approvals, messages, contacts, settings, and every other application table.
- Attachment bytes are stored in the private `mp-attachments` Supabase Storage bucket.
- SQLite under `DATA_DIR` is only an ephemeral cache. It is hydrated from Supabase before the server starts accepting requests, and each mutating request is acknowledged only after its changed rows are flushed.

### One-time Supabase setup (required)
**Recommended:** open the existing Supabase project's SQL editor and run the single generated script `supabase/apply-mp-schema.sql` once. It is one transaction, ordered as schema → OTP columns → RLS lockdown, additive/repeatable, and never drops or deletes application data. Generate/check it locally with `npm run build:supabase-sql` / `npm run check:supabase-sql`.

The script is generated from the three canonical migrations, which can also be applied in this order if preferred:
1. `supabase/migrations/202612040010_mp_durable_persistence.sql` creates every `public.mp_*` table, index, and the private `mp-attachments` bucket guard.
2. `supabase/migrations/202612040012_mp_sms_otp_registration.sql` adds the OTP columns/index; it is idempotent even though 0010 already includes them.
3. `supabase/migrations/202612040011_mp_durable_rls.sql` enables RLS on every `mp_*` table, revokes `anon`/`authenticated`, and grants only `service_role`. No permissive policies are created, so direct browser access is denied.
   Do not run the older `202611290001_initial_schema.sql` against the existing project: it targets a different, legacy schema that no longer matches the live database. The three `mp_*` migrations above are additive and safe to re-run.

**Why health says a table is missing:** the server probes every `mp_*` table in parallel and reports whichever probe rejects first. The name changes between retries (observed `mp_users`, `mp_sessions`, `mp_otp_challenges`, `mp_device_approvals`, `mp_push_subscriptions`). That means the whole `mp_*` namespace is absent, not that one specific table is broken. Migration 0010 is a single transaction, so a successful apply creates all tables and a failed apply rolls all of them back.

4. Keep the existing `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` values configured on Render (server-side environment only).
5. Configure the server-only SMS variables listed above, then deploy/restart. Confirm `GET /api/diagnostics/health` reports `persistence.schemaReady: true`, `persistence.hydrated: true`, `persistence.durable: true`, `integrations.smsRegistrationConfigured: true`, and `integrations.supabaseDurableStorage: true`.
6. Register with a real phone number (including `+268`), restart the service (or trigger a redeploy), and confirm the account and session still exist. This is the only proof of durable production persistence.

Until those migrations are applied, the server stays available on the ephemeral cache but health reports `status: "degraded"` and `persistence.durable: false`; it does not claim the data is safe. Existing production data can be copied with the additive, dry-run-first migration script:

```bash
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  node scripts/migrate-sqlite-to-supabase.mjs --db /path/to/messenger.db
# review the count/hash report, then:
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  node scripts/migrate-sqlite-to-supabase.mjs --db /path/to/messenger.db --apply --report migration-report.json
```

The script only inserts missing rows by default, never deletes, and refuses to overwrite existing users unless `--update-existing` is passed explicitly. It migrates database rows only; existing local attachment files are not uploaded to Supabase Storage. New uploads go directly to the private bucket, so copy any pre-existing production attachment files into that bucket manually before decommissioning the old disk.

The currently deployed Render service reports three accounts (Elena Vance, Marcus Chen, Priya Patel) which are the repository's seeded demo accounts; there is no passkey or real-user evidence for them. `SEED_DEMO_DATA` is therefore not enabled in production, and a fresh Supabase-backed deployment starts without those demo rows.

### Real SMS registration contract
- `POST /api/auth/otp/request` validates E.164 numbers (including `+268` / Eswatini), rejects existing accounts, generates a cryptographically random six-digit code, and sends it through the configured provider. It returns only an `otpId`, masked phone, expiry, resend time, and provider name. It never returns the code or a hash.
- `POST /api/auth/otp/verify` verifies the keyed HMAC hash with a constant-time comparison, enforces a five-minute expiry, five attempts, and single use, then creates an active account with `phone_verified = true`, `phone_verification_status = 'verified'`, and `phone_verification_method = 'sms'`. A signed-in session is issued; passkey enrollment follows from Settings → Security.
- Provider outages, missing configuration, invalid phones/codes, resend cooldowns, and rate limits all return JSON with explicit status codes. There is no preview code, hardcoded OTP, or HTML fallback for `/api/*`. Unknown API paths return JSON 404.
- The provider adapter reports acceptance by the gateway, not a final carrier delivery receipt. Confirm real `+268` delivery with the provider before claiming it works in a given country.

## Honest Implementation & Verification Disclosure
- **Verified in runtime**: Phone + passkey registration and passkey sign-in, single-use trusted-device approval (5-minute expiry, authenticated approver bound to the account), session & refresh token rotation, privacy-preserving SHA-256 contact matching with discoverability privacy toggles, two-account real-time WebSocket messaging, read/delivered receipts, reactions/editing/deletion, file upload with signed download URLs, groups & communities, status & social feed, tasks/notes/events, optional App Lock (PIN or 3x3 pattern, off by default), backups, diagnostics, and 1,000-feature registry tracking. The SMS registration path (provider acceptance, cooldown, attempt limits, replay rejection, provider outage) is exercised end-to-end with a local fake gateway in `scripts/persistence-smoke.mjs`; real carrier delivery to `+268` requires configured provider credentials and is not claimed here.
- **Durable persistence verification status**: the persistence adapter is covered by a Linux CI smoke test (`scripts/persistence-smoke.mjs`) that performs a real passkey registration plus a real SMS-code registration against a local fake gateway, then restarts the app with a brand-new empty `DATA_DIR` and proves both accounts, the passkey and the sessions are restored from the durable store. The real production Render service is **not** claimed to be durable until its health endpoint reports `persistence.durable: true` against the real Supabase project and a live restart preserves the account.
- **Deployment status**: the three `mp_*` migrations and the SMS provider variables must be applied/configured in the existing Supabase/Render projects before the live service can use them. No live migration or provider credential was available while making these changes, so production remains fail-closed/local-only until that setup is completed.
- **Recovery limitation**: SMS is used only for new-account registration. Recovery remains limited to a passkey already registered to the account or approval from an already signed-in trusted device; there is no password/carrier fallback. Existing accounts should enroll a passkey from Settings → Security while they still have an active trusted session.
- **Limitation & external dependencies**: Real SMS delivery depends on the configured provider and its Eswatini/`+268` support. Without configured credentials the registration endpoints fail closed; no code is invented. Android APK compilation/signing requires Android SDK/Gradle locally or via `.github/workflows/android-release.yml`.
