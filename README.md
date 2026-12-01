# Messenger Pro

Production internet-only communication platform with phone + @username + salted scrypt password registration, `pending_verification` TOTP/trusted-device activation, privacy-hashed contact discovery, real-time messaging, voice/video calling signaling, communities, status stories, social feed, productivity tools, server-side Gemini AI assistance, and a live 1,000-feature verification registry (`MP-0001`–`MP-1000`).

## Architecture
- **Full-Stack Web Platform**: React 19 + Tailwind CSS v4 + Express + WebSocket (`ws` on `/ws`) + SQLite WAL (`better-sqlite3`) + `@google/genai`.
- **Supabase Infrastructure Package**: `supabase/migrations/202611290001_initial_schema.sql`, `supabase/policies/rls_policies.sql`, `supabase/functions/otp-dispatch/index.ts`.
- **Android Native Source**: `android/` (Jetpack Compose, `minSdk = 26` for Android 8.0+, `abiFilters("armeabi-v7a", "arm64-v8a")` ABI splits) + `.github/workflows/android-release.yml`.

## Local Setup & Scripts
```bash
npm install
npm test        # Runs unit tests including auth, password strength, contact hashing, and 1,000-feature registry verification
npm run lint    # TypeScript check
npm run dev     # Starts Express + WebSocket + Vite server on port 3000
npm run build   # Builds production frontend bundle
```

## Environment Variables (`.env.example`)
- `GEMINI_API_KEY`: Enables server-side AI Assistant, smart replies, summarization, translation, and task extraction.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: Optional Supabase cloud deployment targets.
- `SESSION_SECRET`: Server-side HMAC token signing secret.

## Honest Implementation & Verification Disclosure
- **Verified in runtime**: Strict internet-only registration (`pending_verification` -> TOTP / Trusted Device activation), salted scrypt password hashing, brute-force lockout, internet-only password recovery, privacy-preserving SHA-256 contact matching with discoverability privacy toggles, session & refresh token rotation, two-account real-time WebSocket messaging, read/delivered receipts, reactions/editing/deletion, file upload with signed download URLs, groups & communities, status & social feed, tasks/notes/events, PIN App Lock, TOTP 2FA, backups, diagnostics, and 1,000-feature registry tracking.
- **Limitation & external dependencies**: Zero paid SMS/verification gateways are required (`ESMS_API_KEY`, Twilio, MTN, and Eswatini Mobile SMS dependencies removed). Note that no zero-cost internet-only method without a paid telecom/WhatsApp/Telegram bridge can cryptographically prove SIM carrier ownership for a brand-new device; TOTP + recovery codes + trusted device approval provide strong internet-only binding instead. Android APK compilation/signing requires Android SDK/Gradle locally or via `.github/workflows/android-release.yml`.
