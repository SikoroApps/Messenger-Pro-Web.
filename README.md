# Messenger Pro

Production internet-only communication platform with phone-number identity, WebAuthn passkey registration/sign-in, single-use trusted-device approval for existing accounts, privacy-hashed contact discovery, real-time messaging, voice/video calling signaling, communities, status stories, social feed, productivity tools, server-side Gemini AI assistance, and a live 1,000-feature verification registry (`MP-0001`–`MP-1000`). Phone numbers are account identifiers and remain **unverified** unless a real carrier integration is added; no SMS, password, SIM, or telecom check is used.

## Architecture
- **Full-Stack Web Platform**: React 19 + Tailwind CSS v4 + Express + WebSocket (`ws` on `/ws`) + SQLite WAL (`better-sqlite3`) + `@google/genai`.
- **Supabase Infrastructure Package**: `supabase/migrations/202611290001_initial_schema.sql`, `supabase/policies/rls_policies.sql`, `supabase/functions/otp-dispatch/index.ts`.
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
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: Optional Supabase cloud deployment targets.
- `SESSION_SECRET`: Server-side HMAC token signing secret.
- `APP_URL`: Exact public HTTPS origin (for example `https://messenger-pro.onrender.com`). Required in production for passkey RP ID / origin validation unless the platform provides `RENDER_EXTERNAL_URL` (Render does).
- `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS`: Optional explicit WebAuthn relying-party ID and comma-separated extra origins. Wildcards are rejected.
- `DATA_DIR`: Directory for `messenger.db`, its WAL files, and `uploads/`. Defaults to `./data`.

## Render Deployment & Persistent SQLite
Render's default container filesystem is **ephemeral**: a deploy or restart wipes it. To keep accounts, sessions, and uploads, attach a persistent disk and point `DATA_DIR` at it. This repository includes a `render.yaml` blueprint with the following, but the service is **not claimed to be deployed** until a deployment is actually observed:

- Disk: name `messenger-data`, mount path `/var/data`, size 1 GB.
- Environment: `DATA_DIR=/var/data`, `NODE_ENV=production`, generated `SESSION_SECRET`, and `APP_URL` set to the exact public HTTPS URL.
- Health check path: `/api/diagnostics/health`.

Manual Render setup if not using the blueprint:
1. Create a Web Service from this repo (Node runtime, build `npm ci && npm run build`, start `npm start`).
2. Add a persistent disk mounted at `/var/data`.
3. Set `DATA_DIR=/var/data`, `APP_URL=https://<service>.onrender.com`, and `SESSION_SECRET=<long-random-value>`.
4. Deploy, then confirm `GET /api/diagnostics/health` reports `storage.dataDirConfigured: true`, the expected `storage.dataDir`, `storage.writable: true`, the expected `commit`, and `webauthn.rpId` matching the public host.
5. Restart the service and confirm the same `userCount` and a still-valid session, proving the database survived.

If the disk or `DATA_DIR` is missing, the app still runs but SQLite persistence is explicitly **not** durable across deploys.

## Honest Implementation & Verification Disclosure
- **Verified in runtime**: Phone + passkey registration, phone lookup plus passkey sign-in, single-use trusted-device approval (5-minute expiry, authenticated approver bound to the account), session & refresh token rotation, privacy-preserving SHA-256 contact matching with discoverability privacy toggles, two-account real-time WebSocket messaging, read/delivered receipts, reactions/editing/deletion, file upload with signed download URLs, groups & communities, status & social feed, tasks/notes/events, optional App Lock (PIN or 3x3 pattern, off by default), backups, diagnostics, and 1,000-feature registry tracking.
- **Recovery limitation**: Recovery is limited to a passkey already registered to the account or approval from an already signed-in trusted device. There is no SMS/OTP/password/carrier fallback, so support cannot prove ownership of an unverified phone number. Existing accounts should enroll a passkey from Settings → Security while they still have an active trusted session.
- **Limitation & external dependencies**: Zero paid SMS/verification gateways are required. Phone numbers are stored as unverified identifiers and cannot be treated as proven SIM ownership without an explicit telecom integration. Android APK compilation/signing requires Android SDK/Gradle locally or via `.github/workflows/android-release.yml`.
