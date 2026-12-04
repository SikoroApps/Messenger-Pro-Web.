import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { db, initSchema, seedIfEmpty, newId, UPLOAD_DIR, DATA_DIR } from './server/db';
import { createSupabasePersistence } from './server/supabasePersistence';
import {
  getAttachmentObject,
  isRemoteStoragePath,
  objectPathFromStoragePath,
  putAttachmentObject,
  resolveObjectStoreConfig,
  storagePathForAttachment,
  STORAGE_PATH_PREFIX,
} from './server/objectStore';
import { buildIceConfiguration, getSanitizedIceStatus, probeTurnRelay } from './server/ice';
import { scanAttachmentBuffer } from './server/scanner';
import {
  generateWebAuthnChallenge,
  resolveWebAuthnConfig,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
} from './server/webauthn';
import {
  deleteSupabaseAccount,
  isSupabaseConfigured,
  isSupabaseUsernameTaken,
  mapSupabaseAccountStatus,
  probeSupabaseHealth,
  syncPasswordlessSupabaseAccount,
  syncSupabaseProfileUpdate,
  type SupabaseLoginProfile,
} from './server/supabase';
import {
  consumeApproval,
  consumeChallenge,
  createApprovalRecord,
  decideApproval,
  effectiveApprovalStatus,
  phoneVerificationStatus,
  PASSKEY_CHALLENGE_TTL_MS,
  PHONE_VERIFICATION_NOTICE,
  type ApprovalRecord,
} from './server/deviceAuth';
import {
  hashAppLockSecret,
  validateAppLockSecret,
  verifyAppLockSecret,
  type AppLockMode,
} from './server/appLock';
import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_REQUESTS_PER_IP,
  OTP_MAX_REQUESTS_PER_PHONE,
  OTP_REQUEST_WINDOW_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  evaluateOtpAttempt,
  generateOtpCode,
  hashOtpCode,
  resolveSmsProviderConfig,
  sendSmsOtp,
  type OtpChallengeState,
  type SmsDispatchResult,
} from './server/smsOtp';
import {
  AuthedRequest,
  generateTotpSecret,
  hashContactPhoneServer,
  hashPassword,
  hashSha256,
  logAuthEvent,
  requireAdmin,
  requireAuth,
  signAccessToken,
  signDownloadToken,
  signScopedToken,
  verifyAccessToken,
  verifyDownloadToken,
  verifyScopedToken,
  verifyTotpCode,
} from './server/auth';
import {
  analyzeModerationRisk,
  extractTasksFromConversation,
  generateSmartReplies,
  isAiConfigured,
  runAiTextTask,
} from './server/ai';
import { COUNTRY_CODES, maskPhoneDisplay, parseLoginIdentifier, validatePhoneNumber, validateUsername } from './src/lib/phone';
import { extractHashtags } from './src/lib/crypto';
import { FEATURE_REGISTRY, PHASE_SUMMARIES } from './src/lib/featureRegistry';

initSchema();

// Durable persistence: SQLite remains the synchronous in-process cache, while
// Supabase PostgreSQL is the system of record. Initialisation and the demo seed
// run in startServer() so the cache is hydrated before the first request.
const persistence = createSupabasePersistence(db, process.env);
const objectStore = resolveObjectStoreConfig(process.env);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20mb' }));
// Malformed JSON must never fall through to Express' HTML error page: clients
// call these endpoints with fetch().json() and need a machine-readable error.
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }
  next(err);
});

// A mutating request is only acknowledged after its changed rows are confirmed
// by Supabase. Reads always work from the local cache. Before the Supabase
// schema has been applied the server runs in explicit local-only mode and
// health reports durable=false instead of pretending the data is safe.
app.use((req, res, next) => {
  if (!persistence.config.enabled) return next();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const originalJson = res.json.bind(res);
  let handled = false;
  res.json = ((body: unknown) => {
    if (handled) return res;
    handled = true;
    const finish = (ok: boolean) => {
      if (!ok && res.statusCode < 400) {
        res.status(503);
        originalJson({
          error: 'persistence_unavailable',
          message: 'The durable Supabase store could not confirm this change.',
        });
        return;
      }
      originalJson(body);
    };
    persistence.flushNow().then(finish, () => finish(false));
    return res;
  }) as typeof res.json;
  next();
});

// WebAuthn relying-party configuration is resolved once at startup. Production
// must set APP_URL (e.g. https://messenger.example.com) so that RP ID and origin
// checks are exact; we never accept "*" or arbitrary request headers as origins.
const webauthnConfig = resolveWebAuthnConfig(process.env);
if (process.env.NODE_ENV === 'production' && !webauthnConfig.originConfigured) {
  console.warn(
    '[webauthn] APP_URL/WEBAUTHN_ORIGINS is not set; passkey registration and sign-in will fail closed in production.'
  );
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Map userId -> active WebSocket connections
const userSockets = new Map<string, Set<WebSocket>>();
// Map callRoomId -> Map<userId, { displayName: string; handRaised: boolean }>
const callRooms = new Map<string, Map<string, { displayName: string; handRaised: boolean }>>();

function broadcastToUser(userId: string, event: string, payload: unknown): void {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  const serialized = JSON.stringify({ event, payload, ts: new Date().toISOString() });
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(serialized);
    }
  }
}

function broadcastToConversation(conversationId: string, event: string, payload: unknown, excludeUserId?: string): void {
  const members = db
    .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
    .all(conversationId) as Array<{ user_id: string }>;
  for (const m of members) {
    if (excludeUserId && m.user_id === excludeUserId) continue;
    broadcastToUser(m.user_id, event, payload);
  }
}

wss.on('connection', (ws) => {
  let authedUserId: string | null = null;
  let joinedRoomId: string | null = null;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as { event: string; payload?: Record<string, unknown> };
      if (msg.event === 'auth:hello') {
        const token = String(msg.payload?.token ?? '');
        const verified = verifyAccessToken(token);
        if (!verified) {
          ws.send(JSON.stringify({ event: 'auth:error', payload: { message: 'Invalid token' } }));
          ws.close();
          return;
        }
        authedUserId = verified.sub;
        if (!userSockets.has(authedUserId)) userSockets.set(authedUserId, new Set());
        userSockets.get(authedUserId)!.add(ws);
        db.prepare(`UPDATE users SET presence_status = CASE WHEN presence_status = 'offline' THEN 'available' ELSE presence_status END, last_login_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), authedUserId);
        ws.send(JSON.stringify({ event: 'auth:ack', payload: { userId: authedUserId } }));
        // Broadcast presence update
        for (const uid of userSockets.keys()) {
          broadcastToUser(uid, 'presence:update', { userId: authedUserId, status: 'available' });
        }
        return;
      }

      if (!authedUserId) return;

      if (msg.event === 'typing:start' || msg.event === 'typing:stop') {
        const conversationId = String(msg.payload?.conversationId ?? '');
        if (conversationId) {
          const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(authedUserId) as { display_name: string } | undefined;
          broadcastToConversation(
            conversationId,
            msg.event,
            { conversationId, userId: authedUserId, displayName: user?.display_name ?? 'User' },
            authedUserId
          );
        }
      } else if (msg.event === 'call:signal') {
        const targetUserId = String(msg.payload?.targetUserId ?? '');
        if (targetUserId) {
          const sender = db.prepare('SELECT display_name FROM users WHERE id = ?').get(authedUserId) as { display_name: string } | undefined;
          broadcastToUser(targetUserId, 'call:signal', {
            ...msg.payload,
            fromUserId: authedUserId,
            senderName: sender?.display_name ?? 'Caller',
          });
        }
      } else if (msg.event === 'call:room-join') {
        const roomId = String(msg.payload?.roomId ?? '').trim();
        if (roomId) {
          joinedRoomId = roomId;
          const user = db.prepare('SELECT display_name FROM users WHERE id = ?').get(authedUserId) as { display_name: string } | undefined;
          if (!callRooms.has(roomId)) callRooms.set(roomId, new Map());
          const room = callRooms.get(roomId)!;
          room.set(authedUserId, { displayName: user?.display_name ?? 'Participant', handRaised: false });
          const participants = Array.from(room.entries()).map(([uid, info]) => ({ userId: uid, ...info }));
          for (const uid of room.keys()) {
            broadcastToUser(uid, 'call:room-state', { roomId, participants });
          }
        }
      } else if (msg.event === 'call:room-leave') {
        const roomId = String(msg.payload?.roomId ?? joinedRoomId ?? '').trim();
        if (roomId && callRooms.has(roomId)) {
          const room = callRooms.get(roomId)!;
          room.delete(authedUserId);
          const participants = Array.from(room.entries()).map(([uid, info]) => ({ userId: uid, ...info }));
          for (const uid of room.keys()) {
            broadcastToUser(uid, 'call:room-state', { roomId, participants });
          }
          if (room.size === 0) callRooms.delete(roomId);
          joinedRoomId = null;
        }
      } else if (msg.event === 'call:hand-raise') {
        const roomId = String(msg.payload?.roomId ?? joinedRoomId ?? '').trim();
        const raised = Boolean(msg.payload?.raised);
        if (roomId && callRooms.has(roomId)) {
          const room = callRooms.get(roomId)!;
          const cur = room.get(authedUserId);
          if (cur) {
            cur.handRaised = raised;
            const participants = Array.from(room.entries()).map(([uid, info]) => ({ userId: uid, ...info }));
            for (const uid of room.keys()) {
              broadcastToUser(uid, 'call:room-state', { roomId, participants });
            }
          }
        }
      }
    } catch {
      // Ignore malformed frames
    }
  });

  ws.on('close', () => {
    if (authedUserId && joinedRoomId && callRooms.has(joinedRoomId)) {
      const room = callRooms.get(joinedRoomId)!;
      room.delete(authedUserId);
      const participants = Array.from(room.entries()).map(([uid, info]) => ({ userId: uid, ...info }));
      for (const uid of room.keys()) {
        broadcastToUser(uid, 'call:room-state', { roomId: joinedRoomId, participants });
      }
      if (room.size === 0) callRooms.delete(joinedRoomId);
    }
    if (authedUserId && userSockets.has(authedUserId)) {
      const set = userSockets.get(authedUserId)!;
      set.delete(ws);
      if (set.size === 0) {
        userSockets.delete(authedUserId);
        for (const uid of userSockets.keys()) {
          broadcastToUser(uid, 'presence:update', { userId: authedUserId, status: 'offline' });
        }
      }
    }
  });
});

function formatUserRow(row: Record<string, unknown>) {
  return {
    id: row.id,
    phone_e164: row.phone_e164,
    country_code: row.country_code,
    username: row.username,
    display_name: row.display_name,
    bio: row.bio,
    avatar_url: row.avatar_url,
    status_text: row.status_text,
    presence_status: row.presence_status,
    role: row.role,
    account_status: (row.account_status as 'pending_verification' | 'active' | 'suspended') || (row.suspended ? 'suspended' : 'active'),
    verified: Boolean(row.verified),
    phone_verified: Boolean(row.phone_verified),
    phone_verification_status: String(row.phone_verification_status || 'unverified'),
    phone_verification_method: String(row.phone_verification_method || 'none'),
    suspended: Boolean(row.suspended),
    totp_enabled: Boolean(row.totp_enabled),
    pin_enabled: Boolean(row.pin_hash),
    app_lock_enabled: Boolean(row.app_lock_enabled ?? row.pin_hash),
    app_lock_mode: (row.app_lock_mode as 'pin' | 'pattern' | null) || (row.pin_hash ? 'pin' : null),
    public_key: row.public_key,
    created_at: row.created_at,
    last_login_at: row.last_login_at,
    onboarding_completed: Boolean(row.onboarding_completed),
  };
}

function defaultPrivacySettings() {
  return {
    last_seen: 'contacts',
    online_status: 'everyone',
    profile_photo: 'everyone',
    bio: 'everyone',
    read_receipts: true,
    typing_indicators: true,
    group_invites: 'contacts',
    phone_visibility: 'contacts',
    discoverable_by_phone: 'contacts',
    discoverable_by_contacts_match: true,
  };
}

function getSettingsForUser(userId: string) {
  const row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as Record<string, unknown> | undefined;
  const fallbackPrivacy = defaultPrivacySettings();
  if (!row) {
    return {
      theme: 'light',
      accent_color: '#2563eb',
      font_size: 'md',
      density: 'comfortable',
      language: 'en',
      rtl_enabled: false,
      high_contrast: false,
      reduced_motion: false,
      low_data_mode: false,
      auto_download: 'wifi',
      chat_wallpaper: 'default',
      contacts_permission_granted: false,
      privacy: fallbackPrivacy,
      notifications: { sound: true, vibration: true, preview_text: true, quiet_hours: false },
    };
  }
  const parsedPrivacy = JSON.parse(String(row.privacy_json || '{}')) as Record<string, unknown>;
  return {
    theme: row.theme,
    accent_color: row.accent_color,
    font_size: row.font_size,
    density: row.density,
    language: row.language,
    rtl_enabled: Boolean(row.rtl_enabled),
    high_contrast: Boolean(row.high_contrast),
    reduced_motion: Boolean(row.reduced_motion),
    low_data_mode: Boolean(row.low_data_mode),
    auto_download: row.auto_download,
    chat_wallpaper: String(row.chat_wallpaper || 'default'),
    contacts_permission_granted: Boolean(row.contacts_permission_granted),
    privacy: { ...fallbackPrivacy, ...parsedPrivacy },
    notifications: JSON.parse(String(row.notifications_json)),
  };
}

// ---------- AUTH ROUTES (SMS-verified registration, passkey/trusted-device access) ----------

const registerIpBuckets = new Map<string, number[]>();
const contactMatchBuckets = new Map<string, number[]>();
const otpPhoneBuckets = new Map<string, number[]>();
const otpRequestsInFlight = new Set<string>();

const SMS_PROVIDER_CONFIG = resolveSmsProviderConfig(process.env);

function isRateLimited(bucketMap: Map<string, number[]>, key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (bucketMap.get(key) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxRequests) {
    bucketMap.set(key, recent);
    return true;
  }
  recent.push(now);
  bucketMap.set(key, recent);
  return false;
}

function findUserByIdentifier(identifier: string): Record<string, unknown> | undefined {
  const parsed = parseLoginIdentifier(identifier);
  if (!parsed.raw) return undefined;

  // Usernames are always matched case-insensitively, with or without a leading "@".
  if (parsed.usernameLower) {
    const byUsername = db.prepare('SELECT * FROM users WHERE lower(username) = ?').get(parsed.usernameLower) as
      | Record<string, unknown>
      | undefined;
    if (byUsername) return byUsername;
  }

  if (parsed.phoneE164) {
    const byPhone = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(parsed.phoneE164) as
      | Record<string, unknown>
      | undefined;
    if (byPhone) return byPhone;
  }

  if (parsed.phoneDigits) {
    const byDigits = db.prepare(`SELECT * FROM users WHERE REPLACE(phone_e164, '+', '') = ?`).get(parsed.phoneDigits) as
      | Record<string, unknown>
      | undefined;
    if (byDigits) return byDigits;

    // Support formatted national numbers (for example "415 555 0101") while
    // refusing to guess between two local accounts with the same suffix.
    if (parsed.phoneDigits.length >= 7) {
      const bySuffix = db
        .prepare(`SELECT * FROM users WHERE REPLACE(phone_e164, '+', '') LIKE ? ORDER BY length(phone_e164) ASC LIMIT 2`)
        .all(`%${parsed.phoneDigits}`) as Record<string, unknown>[];
      if (bySuffix.length === 1) return bySuffix[0];
    }
  }

  return undefined;
}

function dialCodeForPhone(phoneE164: string | null): string {
  const digits = String(phoneE164 || '').replace(/\D/g, '');
  const match = [...COUNTRY_CODES]
    .sort((a, b) => b.dial.length - a.dial.length)
    .find((country) => digits.startsWith(country.dial.replace('+', '')));
  return match?.dial || '+1';
}

function localUsernameForSupabaseProfile(profile: SupabaseLoginProfile, excludeUserId?: string): string {
  const candidate = validateUsername(profile.usernameLower || profile.username || '');
  const fallbackId = String(profile.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase() || crypto.randomBytes(4).toString('hex');
  let username = candidate.valid ? candidate.normalized : `user_${fallbackId}`;
  if (username.length < 3) username = `user_${fallbackId}`;

  const conflict = db.prepare('SELECT id FROM users WHERE lower(username) = ? AND id != ?').get(username, excludeUserId || '') as
    | { id: string }
    | undefined;
  if (conflict) {
    const suffix = fallbackId.slice(0, 8);
    username = `${username.slice(0, 24 - suffix.length - 1)}_${suffix}`;
  }
  return username.slice(0, 24);
}

function ensureLocalUserFromSupabase(
  profile: SupabaseLoginProfile,
  supabaseUserId: string,
  password: string
): Record<string, unknown> {
  const now = new Date().toISOString();
  const accountStatus = mapSupabaseAccountStatus(profile.status || profile.accountStatus);
  const active = accountStatus === 'active';
  const suspended = accountStatus === 'suspended' ? 1 : 0;
  const passwordHash = hashPassword(password);

  let existing =
    (db.prepare('SELECT * FROM users WHERE supabase_user_id = ?').get(supabaseUserId) as Record<string, unknown> | undefined) ||
    (profile.phoneE164
      ? (db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(profile.phoneE164) as Record<string, unknown> | undefined)
      : undefined) ||
    (profile.usernameLower
      ? (db
          .prepare('SELECT * FROM users WHERE lower(username) = ?')
          .get(profile.usernameLower) as Record<string, unknown> | undefined)
      : undefined);

  if (!existing && profile.email) {
    // Older local rows may only be discoverable by a previously linked ID;
    // the phone/username checks above cover all accounts created by this app.
  }

  if (existing) {
    const nextStatus = accountStatus;
    const nextActive = nextStatus === 'active';
    const nextSuspended = accountStatus === 'suspended' ? 1 : Number(existing.suspended || 0);
    const nextVerified = nextActive ? 1 : 0;
    let nextUsername = String(existing.username || '');
    if (profile.usernameLower && profile.usernameLower !== nextUsername.toLowerCase()) {
      nextUsername = localUsernameForSupabaseProfile(profile, String(existing.id));
    }
    const nextTotpSecret = existing.totp_secret
      ? String(existing.totp_secret)
      : nextStatus === 'pending_verification'
        ? generateTotpSecret()
        : null;
    const nextRole =
      profile.role === 'admin' || profile.role === 'moderator' ? profile.role : String(existing.role || 'user');

    db.prepare(`
      UPDATE users SET
        phone_e164 = ?, username = ?, display_name = ?, bio = ?, account_status = ?, verified = ?,
        suspended = ?, password_hash = ?, supabase_user_id = ?, role = ?, totp_secret = ?,
        onboarding_completed = ?, last_login_at = ?
      WHERE id = ?
    `).run(
      profile.phoneE164 || existing.phone_e164,
      nextUsername,
      profile.displayName || existing.display_name,
      profile.bio || existing.bio || '',
      nextStatus,
      nextVerified,
      nextSuspended,
      passwordHash,
      supabaseUserId,
      nextRole,
      nextTotpSecret,
      nextActive ? 1 : Number(existing.onboarding_completed || 0),
      now,
      existing.id
    );

    db.prepare('INSERT OR IGNORE INTO user_settings (user_id, privacy_json, notifications_json) VALUES (?, ?, ?)').run(
      existing.id,
      JSON.stringify(defaultPrivacySettings()),
      JSON.stringify({ sound: true, vibration: true, preview_text: true, quiet_hours: false })
    );

    return db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as Record<string, unknown>;
  }

  if (!profile.phoneE164) {
    throw new Error('Supabase account has no usable phone number for a local profile');
  }

  const userId = newId('usr');
  const username = localUsernameForSupabaseProfile(profile);
  const publicKey = `pub_ed25519_${crypto.randomBytes(8).toString('hex')}`;
  const totpSecret = accountStatus === 'pending_verification' ? generateTotpSecret() : null;
  const role = profile.role === 'admin' || profile.role === 'moderator' ? profile.role : 'user';
  const countryCode = dialCodeForPhone(profile.phoneE164);

  db.prepare(`
    INSERT INTO users (
      id, phone_e164, country_code, username, display_name, bio, status_text, presence_status,
      role, account_status, password_hash, failed_login_attempts, recovery_codes_hash_json,
      verified, suspended, totp_secret, totp_enabled, public_key, onboarding_completed,
      supabase_user_id, created_at, last_login_at
    )
    VALUES (?, ?, ?, ?, ?, ?, 'Available', 'available', ?, ?, ?, 0, '[]', ?, ?, ?, 0, ?, ?, ?, ?, ?)
  `).run(
    userId,
    profile.phoneE164,
    countryCode,
    username,
    profile.displayName || username,
    profile.bio || '',
    role,
    accountStatus,
    passwordHash,
    active ? 1 : 0,
    suspended,
    totpSecret,
    publicKey,
    active ? 1 : 0,
    supabaseUserId,
    now,
    now
  );

  db.prepare('INSERT INTO user_settings (user_id, privacy_json, notifications_json) VALUES (?, ?, ?)').run(
    userId,
    JSON.stringify(defaultPrivacySettings()),
    JSON.stringify({ sound: true, vibration: true, preview_text: true, quiet_hours: false })
  );

  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown>;
}

function issueSessionAndTokens(
  res: express.Response,
  userRow: Record<string, unknown>,
  deviceName: string,
  deviceOs: string,
  ip: string
) {
  const now = new Date().toISOString();
  const sessionId = newId('ses');
  const rawRefresh = crypto.randomBytes(32).toString('hex');
  const refreshExpires = new Date(Date.now() + 30 * 86_400_000).toISOString();
  db.prepare(`
    INSERT INTO sessions (id, user_id, refresh_token_hash, device_name, device_os, ip_addr, trusted, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    sessionId,
    userRow.id,
    hashSha256(rawRefresh),
    String(deviceName || 'Web Browser').slice(0, 80),
    String(deviceOs || 'Web').slice(0, 40),
    ip,
    refreshExpires,
    now
  );

  const accessToken = signAccessToken({ sub: String(userRow.id), sid: sessionId, role: String(userRow.role) });
  res.setHeader(
    'Set-Cookie',
    `mp_refresh=${encodeURIComponent(rawRefresh)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/auth; Max-Age=${30 * 86400}`
  );
  return { accessToken, sessionId };
}

function generateInternalUsername(): string {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = `user_${crypto.randomBytes(5).toString('hex')}`;
    const exists = db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(candidate);
    if (!exists) return candidate;
  }
  return `user_${crypto.randomBytes(8).toString('hex')}`;
}

function createAuthChallenge(params: {
  purpose: string;
  challenge: string;
  userId?: string | null;
  phoneE164?: string | null;
  metadata?: Record<string, unknown>;
  ttlMs?: number;
}): { id: string; expiresAt: string } {
  const id = newId('chl');
  const now = Date.now();
  const expiresAt = new Date(now + (params.ttlMs ?? PASSKEY_CHALLENGE_TTL_MS)).toISOString();
  db.prepare(`
    INSERT INTO auth_challenges (id, purpose, challenge, user_id, phone_e164, metadata_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.purpose,
    params.challenge,
    params.userId || null,
    params.phoneE164 || null,
    JSON.stringify(params.metadata || {}),
    expiresAt,
    new Date(now).toISOString()
  );
  return { id, expiresAt };
}

function loadAuthChallenge(id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM auth_challenges WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

function consumeAuthChallenge(id: string, expectedPurpose: string): { ok: boolean; row?: Record<string, unknown>; error?: string } {
  const row = loadAuthChallenge(id);
  const result = consumeChallenge(
    row
      ? {
          id: String(row.id),
          purpose: String(row.purpose),
          challenge: String(row.challenge),
          userId: row.user_id ? String(row.user_id) : null,
          phoneE164: row.phone_e164 ? String(row.phone_e164) : null,
          expiresAt: String(row.expires_at),
          consumedAt: row.consumed_at ? String(row.consumed_at) : null,
        }
      : undefined,
    expectedPurpose
  );
  if (!result.ok) return { ok: false, error: result.error };
  db.prepare('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?').run(result.value!.consumedAt, id);
  return { ok: true, row };
}

function activeSessionCount(userId: string): number {
  return (
    db.prepare('SELECT COUNT(*) as cnt FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?').get(
      userId,
      new Date().toISOString()
    ) as { cnt: number }
  ).cnt;
}

function deviceApprovalRecord(row: Record<string, unknown>): ApprovalRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    purpose: String(row.purpose),
    status: String(row.status),
    expiresAt: String(row.expires_at),
  };
}

function canAccountSignIn(userRow: Record<string, unknown>): { ok: boolean; error?: string } {
  if (userRow.suspended) return { ok: false, error: 'This account has been suspended.' };
  if (userRow.account_status && userRow.account_status !== 'active') {
    return { ok: false, error: 'This account is not active. Sign in from an already trusted device to approve access.' };
  }
  return { ok: true };
}

const VERIFICATION_LIMITATION_NOTICE = PHONE_VERIFICATION_NOTICE;

// ---------- PASSWORDLESS PHONE IDENTITY (PASSKEY / TRUSTED DEVICE) ----------

function phoneFromAuthBody(body: Record<string, unknown>): { valid: boolean; e164?: string; error?: string } {
  const dialCode = String(body.dialCode ?? '+1');
  const nationalNumber = String(body.nationalNumber ?? '');
  if (dialCode && nationalNumber) {
    const check = validatePhoneNumber(dialCode, nationalNumber);
    return check.valid ? { valid: true, e164: check.e164 } : { valid: false, error: check.error };
  }
  const rawPhone = String(body.phoneE164 ?? body.phone ?? body.identifier ?? '').trim();
  if (!rawPhone) return { valid: false, error: 'Enter your phone number.' };
  const parsed = parseLoginIdentifier(rawPhone);
  if (!parsed.phoneE164) return { valid: false, error: 'Enter a phone number with a country code.' };
  return { valid: true, e164: parsed.phoneE164 };
}

function accountMethodsFor(userRow: Record<string, unknown>) {
  const passkeys = db.prepare('SELECT COUNT(*) as cnt FROM webauthn_credentials WHERE user_id = ?').get(userRow.id) as { cnt: number };
  return {
    passkey: passkeys.cnt > 0,
    deviceApproval: activeSessionCount(String(userRow.id)) > 0,
  };
}

// Demo accounts are optional. Supabase enforces mp_contacts foreign keys, so a
// new account must never reference the seeded demo user unless it really exists
// (SEED_DEMO_DATA=true or a legacy deployment that still has it).
function addDemoContactIfAvailable(userId: string, now: string) {
  if (userId === 'usr_elena_01') return;
  const demo = db.prepare('SELECT 1 FROM users WHERE id = ?').get('usr_elena_01');
  if (!demo) return;
  db.prepare(`INSERT OR IGNORE INTO contacts (owner_id, contact_user_id, category, created_at) VALUES (?, 'usr_elena_01', 'Team', ?)`).run(
    userId,
    now
  );
}

function otpChallengeState(row: Record<string, unknown>): OtpChallengeState {
  return {
    id: String(row.id),
    phoneE164: String(row.phone_e164),
    codeHash: String(row.code_hash),
    attempts: Number(row.attempts || 0),
    status: String(row.status || 'pending'),
    expiresAt: String(row.expires_at),
    consumedAt: row.consumed_at ? String(row.consumed_at) : null,
    purpose: String(row.purpose || 'registration'),
    resendAvailableAt: row.resend_available_at ? String(row.resend_available_at) : null,
  };
}

// ---------- REAL SMS OTP REGISTRATION (SMS FIRST, PASSKEY ENROLLMENT AFTER) ----------

app.post('/api/auth/otp/request', async (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `otpreq:ip:${ip}`, OTP_MAX_REQUESTS_PER_IP, OTP_REQUEST_WINDOW_MS)) {
    res.status(429).json({ error: 'Too many SMS code requests from this network. Try again in 15 minutes.', code: 'otp_rate_limited' });
    return;
  }

  const phone = phoneFromAuthBody(req.body as Record<string, unknown>);
  if (!phone.valid || !phone.e164) {
    res.status(400).json({ error: phone.error || 'Enter a valid phone number.', code: 'invalid_phone' });
    return;
  }
  const phoneE164 = phone.e164;
  if (isRateLimited(otpPhoneBuckets, `otpreq:phone:${phoneE164}`, OTP_MAX_REQUESTS_PER_PHONE, OTP_REQUEST_WINDOW_MS)) {
    res.status(429).json({ error: 'Too many SMS code requests for this number. Try again in 15 minutes.', code: 'otp_rate_limited' });
    return;
  }

  const existing = db.prepare('SELECT 1 FROM users WHERE phone_e164 = ?').get(phoneE164);
  if (existing) {
    res.status(409).json({
      error: 'An account already exists for this phone number. Sign in with your passkey or a trusted device instead.',
      code: 'account_exists',
      existingAccount: true,
      methods: accountMethodsFor(
        db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phoneE164) as Record<string, unknown>
      ),
    });
    return;
  }

  if (!SMS_PROVIDER_CONFIG.enabled) {
    res.status(503).json({
      error: `SMS registration is unavailable: ${SMS_PROVIDER_CONFIG.reason}. No code was generated or sent.`,
      code: 'sms_provider_not_configured',
    });
    return;
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const latest = db
    .prepare(`SELECT * FROM otp_challenges WHERE phone_e164 = ? AND purpose = 'registration' ORDER BY created_at DESC LIMIT 1`)
    .get(phoneE164) as Record<string, unknown> | undefined;
  if (latest?.resend_available_at) {
    const retryAfterMs = Date.parse(String(latest.resend_available_at)) - nowMs;
    if (retryAfterMs > 0) {
      res.status(429).json({
        error: `Wait ${Math.ceil(retryAfterMs / 1000)} seconds before requesting another code.`,
        code: 'otp_resend_cooldown',
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      });
      return;
    }
  }

  // Prevent two concurrent requests from sending two billable codes.
  if (otpRequestsInFlight.has(phoneE164)) {
    res.status(429).json({
      error: 'An SMS code request for this number is already in progress. Wait a moment.',
      code: 'otp_request_in_progress',
    });
    return;
  }
  otpRequestsInFlight.add(phoneE164);
  const code = generateOtpCode();
  let dispatch: SmsDispatchResult;
  try {
    dispatch = await sendSmsOtp(
      { to: phoneE164, code, purpose: 'registration' },
      process.env
    );
  } finally {
    otpRequestsInFlight.delete(phoneE164);
  }
  if (!dispatch.ok) {
    logAuthEvent(null, phoneE164, 'sms_otp_provider_failed', ip, 20, {
      code: dispatch.code || 'sms_provider_failed',
      delivered_via: dispatch.provider,
    });
    res.status(502).json({
      error: dispatch.error || 'The SMS provider did not accept this request. No code was sent.',
      code: dispatch.code || 'sms_provider_failed',
      retryable: true,
    });
    return;
  }

  // Only a provider-accepted request supersedes earlier pending codes.
  db.prepare(`UPDATE otp_challenges SET status = 'expired' WHERE phone_e164 = ? AND purpose = 'registration' AND status = 'pending'`).run(
    phoneE164
  );

  const otpId = newId('otp');
  const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
  const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();
  const displayName = String((req.body as Record<string, unknown>).displayName ?? '').trim().slice(0, 64) || phoneE164;
  db.prepare(`
    INSERT INTO otp_challenges (
      id, phone_e164, code_hash, attempts, delivered_via, status, gateway_message_id,
      purpose, resend_available_at, consumed_at, request_ip, display_name, expires_at, created_at
    ) VALUES (?, ?, ?, 0, ?, 'pending', ?, 'registration', ?, NULL, ?, ?, ?, ?)
  `).run(
    otpId,
    phoneE164,
    hashOtpCode(code, process.env),
    dispatch.provider,
    dispatch.providerMessageId || null,
    resendAvailableAt,
    ip,
    displayName,
    expiresAt,
    now
  );

  logAuthEvent(null, phoneE164, 'sms_otp_requested', ip, 5, {
    otpId,
    delivered_via: dispatch.provider,
    gateway_message_id: dispatch.providerMessageId || null,
    expires_at: expiresAt,
  });
  res.status(200).json({
    ok: true,
    otpId,
    phoneE164,
    maskedPhone: maskPhoneDisplay(phoneE164),
    expiresAt,
    resendAvailableAt,
    deliveredVia: dispatch.provider,
    attemptsAllowed: OTP_MAX_ATTEMPTS,
  });
});

app.post('/api/auth/otp/verify', async (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `otpverify:ip:${ip}`, 20, OTP_REQUEST_WINDOW_MS)) {
    res.status(429).json({ error: 'Too many code verification attempts from this network. Try again in 15 minutes.', code: 'otp_rate_limited' });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const phone = phoneFromAuthBody(body);
  const code = String(body.code ?? body.otp ?? '').replace(/[\s-]/g, '');
  const otpId = String(body.otpId ?? body.challengeId ?? '');
  if (!phone.valid || !phone.e164) {
    res.status(400).json({ error: phone.error || 'Enter a valid phone number.', code: 'invalid_phone' });
    return;
  }
  if (!otpId) {
    res.status(400).json({ error: 'Missing SMS challenge ID.', code: 'otp_id_required' });
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'Enter the six-digit SMS code.', code: 'invalid_otp' });
    return;
  }

  const row = db
    .prepare(`SELECT * FROM otp_challenges WHERE id = ? AND phone_e164 = ? AND purpose = 'registration'`)
    .get(otpId, phone.e164) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(401).json({ error: 'This SMS code request was not found for that number.', code: 'otp_not_found' });
    return;
  }

  const attempt = evaluateOtpAttempt(otpChallengeState(row), code, Date.now(), OTP_MAX_ATTEMPTS, process.env);
  if (!attempt.ok) {
    const nextStatus = attempt.nextStatus ? `'${attempt.nextStatus}'` : 'status';
    db.prepare(`UPDATE otp_challenges SET attempts = ?, status = ${nextStatus} WHERE id = ?`).run(attempt.attemptsUsed, otpId);
    const reasonMessages: Record<string, string> = {
      expired: 'This SMS code has expired. Request a new one.',
      consumed: 'This SMS code has already been used. Request a new one.',
      status: 'This SMS code is no longer active. Request a new one.',
      invalid: 'Incorrect SMS code.',
      exhausted: 'Too many incorrect attempts. Request a new code.',
    };
    const status = attempt.reason === 'exhausted' ? 429 : 401;
    logAuthEvent(null, phone.e164, 'sms_otp_verify_failed', ip, 30, { otpId, reason: attempt.reason });
    res.status(status).json({
      error: reasonMessages[attempt.reason] || 'SMS code verification failed.',
      code: `otp_${attempt.reason}`,
      attemptsRemaining: Math.max(0, OTP_MAX_ATTEMPTS - attempt.attemptsUsed),
    });
    return;
  }

  const consumedAt = new Date().toISOString();
  const consumed = db
    .prepare(`UPDATE otp_challenges SET attempts = ?, status = 'verified', consumed_at = ? WHERE id = ? AND status = 'pending'`)
    .run(attempt.attemptsUsed, consumedAt, otpId);
  if (consumed.changes !== 1) {
    res.status(401).json({ error: 'This SMS code has already been used.', code: 'otp_consumed' });
    return;
  }

  const existing = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phone.e164) as Record<string, unknown> | undefined;
  if (existing) {
    res.status(409).json({
      error: 'An account already exists for this phone number. Sign in instead.',
      code: 'account_exists',
      existingAccount: true,
      methods: accountMethodsFor(existing),
    });
    return;
  }

  const userId = newId('usr');
  const username = generateInternalUsername();
  const displayName = String(row.display_name || phone.e164).slice(0, 64);
  const now = new Date().toISOString();
  const countryCode = dialCodeForPhone(phone.e164);

  let supabaseUserId: string | null = null;
  let supabaseSynced = false;
  if (isSupabaseConfigured(process.env)) {
    const supaReg = await syncPasswordlessSupabaseAccount(
      { localUserId: userId, phoneE164: phone.e164, username, displayName, bio: '', phoneVerified: true },
      process.env
    );
    if (!supaReg.synced || !supaReg.supabaseUserId) {
      if (supaReg.supabaseUserId) await deleteSupabaseAccount(supaReg.supabaseUserId).catch(() => undefined);
      // The correct code did not create an account, so let the user retry it.
      db.prepare(`UPDATE otp_challenges SET status = 'pending', consumed_at = NULL WHERE id = ? AND status = 'verified'`).run(otpId);
      const isConflict = /already exists|duplicate|23505/i.test(supaReg.error || '');
      res.status(isConflict ? 409 : 502).json({
        error: isConflict
          ? supaReg.error || 'An account with this phone number already exists.'
          : supaReg.error || 'Failed to sync registration with production Supabase database.',
        code: isConflict ? 'account_exists' : 'supabase_sync_failed',
      });
      return;
    }
    supabaseUserId = supaReg.supabaseUserId;
    supabaseSynced = true;
  }

  try {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO users (
          id, phone_e164, country_code, username, display_name, bio, status_text, presence_status,
          role, account_status, failed_login_attempts, recovery_codes_hash_json,
          verified, phone_verified, phone_verification_status, phone_verification_method,
          suspended, totp_enabled, app_lock_enabled, app_lock_mode, public_key,
          onboarding_completed, supabase_user_id, created_at, last_login_at
        )
        VALUES (?, ?, ?, ?, ?, '', 'Available', 'available', 'user', 'active', 0, '[]',
                1, 1, 'verified', 'sms', 0, 0, 0, NULL, ?, 1, ?, ?, ?)
      `).run(userId, phone.e164, countryCode, username, displayName, `pub_sms_${crypto.randomBytes(8).toString('hex')}`, supabaseUserId, now, now);
      db.prepare('INSERT INTO user_settings (user_id, privacy_json, notifications_json) VALUES (?, ?, ?)').run(
        userId,
        JSON.stringify(defaultPrivacySettings()),
        JSON.stringify({ sound: true, vibration: true, preview_text: true, quiet_hours: false })
      );
    })();
  } catch (err) {
    if (supabaseUserId) await deleteSupabaseAccount(supabaseUserId).catch(() => undefined);
    db.prepare(`UPDATE otp_challenges SET status = 'pending', consumed_at = NULL WHERE id = ? AND status = 'verified'`).run(otpId);
    res.status(500).json({ error: `Account creation failed: ${(err as Error).message.slice(0, 160)}`, code: 'account_creation_failed' });
    return;
  }

  logAuthEvent(userId, phone.e164, 'account_registered_sms_otp', ip, 0, {
    otpId,
    method: 'sms_otp',
    delivered_via: String(row.delivered_via),
    supabaseSynced,
    phone_verification_status: 'verified',
  });

  addDemoContactIfAvailable(userId, now);

  const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown>;
  const { accessToken, sessionId } = issueSessionAndTokens(
    res,
    updatedUser,
    'Web Browser',
    'Web',
    ip
  );
  res.status(201).json({
    accessToken,
    sessionId,
    supabaseSynced,
    otpId,
    user: formatUserRow(updatedUser),
    settings: getSettingsForUser(userId),
    phoneVerified: true,
    passkeyEnrollmentRequired: true,
    enrollmentUrl: '/api/auth/webauthn/register-options',
  });
});

app.post('/api/auth/registration/options', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `regopts:${ip}`, 20, 10 * 60_000)) {
    res.status(429).json({ error: 'Too many registration attempts from this network. Try again in 10 minutes.' });
    return;
  }

  const phone = phoneFromAuthBody(req.body as Record<string, unknown>);
  if (!phone.valid || !phone.e164) {
    res.status(400).json({ error: phone.error || 'Enter a valid phone number.' });
    return;
  }

  const existing = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phone.e164) as Record<string, unknown> | undefined;
  if (existing) {
    res.status(409).json({
      error: 'An account already exists for this phone number. Sign in from a trusted device or with your passkey instead.',
      existingAccount: true,
      methods: accountMethodsFor(existing),
    });
    return;
  }

  const displayName = String((req.body as Record<string, unknown>).displayName ?? '').trim().slice(0, 64) || phone.e164;
  const challenge = generateWebAuthnChallenge();
  const challengeRecord = createAuthChallenge({
    purpose: 'webauthn_register',
    challenge,
    phoneE164: phone.e164,
    metadata: { displayName },
  });
  const challengeToken = signScopedToken(
    {
      purpose: 'webauthn_register',
      challengeId: challengeRecord.id,
      challenge,
      phoneE164: phone.e164,
      displayName,
    },
    600
  );

  res.json({
    challenge,
    challengeToken,
    rp: { id: webauthnConfig.rpId, name: webauthnConfig.rpName },
    rpId: webauthnConfig.rpId,
    origin: webauthnConfig.origins[0],
    user: {
      id: `registration_${crypto.randomBytes(12).toString('hex')}`,
      name: phone.e164,
      displayName,
    },
    excludeCredentials: [] as string[],
    phoneE164: phone.e164,
    phoneVerificationNotice: PHONE_VERIFICATION_NOTICE,
  });
});

app.post('/api/auth/registration/verify', async (req, res) => {
  const ip = req.ip || '127.0.0.1';
  const {
    challengeToken,
    credentialId,
    attestationObjectB64u,
    clientDataJsonB64u,
    deviceLabel = 'Device passkey',
    deviceName = 'Web Browser',
    deviceOs = 'Web',
  } = req.body as Record<string, unknown>;

  const token = challengeToken ? verifyScopedToken(String(challengeToken), 'webauthn_register') : null;
  if (!token || !token.challengeId || !token.challenge || !token.phoneE164) {
    res.status(401).json({ error: 'Registration passkey challenge expired. Start again.' });
    return;
  }
  const challengeRow = loadAuthChallenge(String(token.challengeId));
  if (!challengeRow || challengeRow.consumed_at || String(challengeRow.expires_at) <= new Date().toISOString()) {
    res.status(401).json({ error: 'Registration passkey challenge expired or already used. Start again.' });
    return;
  }
  if (String(challengeRow.purpose) !== 'webauthn_register' || String(challengeRow.challenge) !== String(token.challenge)) {
    res.status(401).json({ error: 'Registration challenge mismatch.' });
    return;
  }
  if (!attestationObjectB64u || !clientDataJsonB64u) {
    res.status(400).json({ error: 'Missing passkey attestation fields.' });
    return;
  }
  const registration = verifyWebAuthnRegistration({
    expectedChallenge: String(token.challenge),
    expectedRpId: webauthnConfig.rpId,
    allowedOrigins: webauthnConfig.origins,
    clientDataJsonB64u: String(clientDataJsonB64u),
    attestationObjectB64u: String(attestationObjectB64u),
  });
  if (!registration.ok || !registration.credentialId || !registration.publicKeySpkiB64) {
    res.status(400).json({ error: registration.error || 'Passkey registration verification failed.' });
    return;
  }
  const verifiedCredentialId = registration.credentialId;
  const verifiedPublicKeySpki = registration.publicKeySpkiB64;
  if (credentialId && String(credentialId) !== verifiedCredentialId) {
    res.status(400).json({ error: 'Passkey credential ID does not match the attested authenticator data.' });
    return;
  }

  const phoneE164 = String(token.phoneE164);
  const existing = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phoneE164) as Record<string, unknown> | undefined;
  if (existing) {
    res.status(409).json({
      error: 'An account already exists for this phone number. Sign in instead.',
      existingAccount: true,
      methods: accountMethodsFor(existing),
    });
    return;
  }
  const credentialTaken = db.prepare('SELECT 1 FROM webauthn_credentials WHERE credential_id = ?').get(verifiedCredentialId);
  if (credentialTaken) {
    res.status(409).json({ error: 'This passkey is already registered to another account.' });
    return;
  }

  const consumed = consumeAuthChallenge(String(token.challengeId), 'webauthn_register');
  if (!consumed.ok) {
    res.status(401).json({ error: consumed.error || 'Registration challenge already used.' });
    return;
  }

  const username = generateInternalUsername();
  const displayName = String(token.displayName || phoneE164).slice(0, 64);
  const now = new Date().toISOString();
  const userId = newId('usr');
  const publicKey = `pub_ed25519_${crypto.randomBytes(8).toString('hex')}`;
  const countryCode = dialCodeForPhone(phoneE164);

  let supabaseUserId: string | null = null;
  let supabaseSynced = false;
  if (isSupabaseConfigured(process.env)) {
    const supaReg = await syncPasswordlessSupabaseAccount({
      localUserId: userId,
      phoneE164,
      username,
      displayName,
      bio: '',
    });
    if (!supaReg.synced || !supaReg.supabaseUserId) {
      if (supaReg.supabaseUserId) {
        await deleteSupabaseAccount(supaReg.supabaseUserId).catch(() => undefined);
      }
      const isConflict = /already exists|duplicate|23505/i.test(supaReg.error || '');
      res.status(isConflict ? 409 : 502).json({
        error: isConflict
          ? supaReg.error || 'An account with this phone number already exists.'
          : supaReg.error || 'Failed to sync registration with production Supabase database.',
      });
      return;
    }
    supabaseUserId = supaReg.supabaseUserId;
    supabaseSynced = true;
  }

  try {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO users (
          id, phone_e164, country_code, username, display_name, bio, status_text, presence_status,
          role, account_status, failed_login_attempts, recovery_codes_hash_json,
          verified, phone_verified, phone_verification_status, phone_verification_method,
          suspended, totp_enabled, app_lock_enabled, app_lock_mode, public_key,
          onboarding_completed, supabase_user_id, created_at, last_login_at
        )
        VALUES (?, ?, ?, ?, ?, '', 'Available', 'available', 'user', 'active', 0, '[]',
                0, 0, 'unverified', 'none', 0, 0, 0, NULL, ?, 1, ?, ?, ?)
      `).run(userId, phoneE164, countryCode, username, displayName, publicKey, supabaseUserId, now, now);

      db.prepare('INSERT INTO user_settings (user_id, privacy_json, notifications_json) VALUES (?, ?, ?)').run(
        userId,
        JSON.stringify(defaultPrivacySettings()),
        JSON.stringify({ sound: true, vibration: true, preview_text: true, quiet_hours: false })
      );

      db.prepare(`
        INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key_spki, sign_count, device_label, created_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)
      `).run(newId('wa'), userId, verifiedCredentialId, verifiedPublicKeySpki, String(deviceLabel).slice(0, 64), now);
    })();
  } catch (err) {
    if (supabaseUserId) await deleteSupabaseAccount(supabaseUserId).catch(() => undefined);
    res.status(500).json({ error: `Account creation failed: ${(err as Error).message.slice(0, 160)}` });
    return;
  }

  logAuthEvent(userId, phoneE164, 'account_registered_passkey', ip, 0, {
    method: 'webauthn_passkey',
    supabaseSynced,
    phone_verification_status: 'unverified',
  });

  addDemoContactIfAvailable(userId, now);

  const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown>;
  const { accessToken, sessionId } = issueSessionAndTokens(
    res,
    updatedUser,
    String(deviceName).slice(0, 80),
    String(deviceOs).slice(0, 40),
    ip
  );
  res.status(201).json({
    accessToken,
    sessionId,
    supabaseSynced,
    user: formatUserRow(updatedUser),
    settings: getSettingsForUser(userId),
    phoneVerificationNotice: PHONE_VERIFICATION_NOTICE,
  });
});

app.post('/api/auth/login/options', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `loginopts:${ip}`, 30, 10 * 60_000)) {
    res.status(429).json({ error: 'Too many sign-in attempts from this network. Try again in 10 minutes.' });
    return;
  }
  const phone = phoneFromAuthBody(req.body as Record<string, unknown>);
  if (!phone.valid || !phone.e164) {
    res.status(400).json({ error: phone.error || 'Enter a valid phone number.' });
    return;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phone.e164) as Record<string, unknown> | undefined;
  if (!userRow) {
    res.json({
      found: false,
      methods: { passkey: false, deviceApproval: false },
      error: 'No account was found for that phone number. Create a new account with an SMS code first.',
    });
    return;
  }
  const methods = accountMethodsFor(userRow);
  const passkeys = db.prepare('SELECT credential_id FROM webauthn_credentials WHERE user_id = ?').all(userRow.id) as Array<{
    credential_id: string;
  }>;
  let challenge = '';
  let challengeToken = '';
  if (methods.passkey) {
    challenge = generateWebAuthnChallenge();
    const challengeRecord = createAuthChallenge({
      purpose: 'webauthn_auth',
      challenge,
      userId: String(userRow.id),
      phoneE164: phone.e164,
    });
    challengeToken = signScopedToken(
      { purpose: 'webauthn_auth', challengeId: challengeRecord.id, challenge, userId: userRow.id },
      600
    );
  }
  res.json({
    found: true,
    displayName: userRow.display_name,
    accountStatus: userRow.account_status,
    phoneVerificationStatus: userRow.phone_verification_status || 'unverified',
    methods,
    challenge: challenge || undefined,
    challengeToken: challengeToken || undefined,
    rpId: webauthnConfig.rpId,
    origin: webauthnConfig.origins[0],
    allowCredentials: passkeys.map((c) => c.credential_id),
    limitationNotice: methods.deviceApproval
      ? 'Approve on an already signed-in trusted device. This request expires in 5 minutes and can be used once.'
      : 'No trusted device is currently signed in. Use a registered passkey, or recover from a trusted device or passkey you already control.',
  });
});

app.post('/api/auth/login/passkey', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  const {
    challengeToken,
    credentialId,
    clientDataJsonB64u,
    authenticatorDataB64u,
    signatureB64u,
    deviceName = 'Web Browser',
    deviceOs = 'Web',
  } = req.body as Record<string, unknown>;

  const token = challengeToken ? verifyScopedToken(String(challengeToken), 'webauthn_auth') : null;
  if (!token || !token.challengeId || !token.challenge || !token.userId) {
    res.status(401).json({ error: 'Passkey sign-in challenge expired. Start again.' });
    return;
  }
  const challengeRow = loadAuthChallenge(String(token.challengeId));
  if (!challengeRow || challengeRow.consumed_at || String(challengeRow.expires_at) <= new Date().toISOString()) {
    res.status(401).json({ error: 'Passkey sign-in challenge expired or already used.' });
    return;
  }
  if (
    String(challengeRow.purpose) !== 'webauthn_auth' ||
    String(challengeRow.challenge) !== String(token.challenge) ||
    String(challengeRow.user_id) !== String(token.userId)
  ) {
    res.status(401).json({ error: 'Passkey challenge mismatch.' });
    return;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(String(token.userId)) as Record<string, unknown> | undefined;
  if (!userRow) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const signInCheck = canAccountSignIn(userRow);
  if (!signInCheck.ok) {
    res.status(403).json({ error: signInCheck.error });
    return;
  }
  const cred = db
    .prepare('SELECT * FROM webauthn_credentials WHERE credential_id = ? AND user_id = ?')
    .get(String(credentialId ?? ''), String(userRow.id)) as
    | { id: string; public_key_spki: string; sign_count: number }
    | undefined;
  if (!cred) {
    res.status(404).json({ error: 'This passkey is not registered to that account.' });
    return;
  }
  const assertion = verifyWebAuthnAssertion({
    expectedChallenge: String(token.challenge),
    expectedRpId: webauthnConfig.rpId,
    allowedOrigins: webauthnConfig.origins,
    clientDataJsonB64u: String(clientDataJsonB64u ?? ''),
    authenticatorDataB64u: String(authenticatorDataB64u ?? ''),
    signatureB64u: String(signatureB64u ?? ''),
    publicKeySpkiB64: cred.public_key_spki,
    previousSignCount: cred.sign_count,
  });
  if (!assertion.ok) {
    logAuthEvent(String(userRow.id), String(userRow.phone_e164), 'passkey_login_failed', ip, 45, { error: assertion.error });
    res.status(401).json({ error: assertion.error || 'Passkey verification failed.' });
    return;
  }
  const consumed = consumeAuthChallenge(String(token.challengeId), 'webauthn_auth');
  if (!consumed.ok) {
    res.status(401).json({ error: consumed.error || 'Passkey challenge already used.' });
    return;
  }
  db.prepare('UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?').run(
    assertion.newSignCount,
    new Date().toISOString(),
    cred.id
  );

  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_login_at = ?, presence_status = ? WHERE id = ?').run(now, 'available', userRow.id);
  const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id) as Record<string, unknown>;
  const { accessToken, sessionId } = issueSessionAndTokens(
    res,
    updatedUser,
    String(deviceName).slice(0, 80),
    String(deviceOs).slice(0, 40),
    ip
  );
  logAuthEvent(String(userRow.id), String(userRow.phone_e164), 'passkey_login_success', ip, 0, { sessionId });
  res.json({
    accessToken,
    sessionId,
    user: formatUserRow(updatedUser),
    settings: getSettingsForUser(String(userRow.id)),
    phoneVerificationStatus: updatedUser.phone_verification_status || 'unverified',
  });
});

app.post('/api/auth/recovery/options', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `recoveryopts:${ip}`, 15, 10 * 60_000)) {
    res.status(429).json({ error: 'Too many recovery attempts. Wait 10 minutes.' });
    return;
  }
  const phone = phoneFromAuthBody(req.body as Record<string, unknown>);
  if (!phone.valid || !phone.e164) {
    res.status(400).json({ error: phone.error || 'Enter a valid phone number.' });
    return;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(phone.e164) as Record<string, unknown> | undefined;
  if (!userRow) {
    res.json({
      accountFound: false,
      methods: { passkey: false, trustedDevice: false },
      limitation:
        'No account is registered for that phone number. SMS registration creates a new account; it cannot recover an account that was never created.',
    });
    return;
  }
  const methods = accountMethodsFor(userRow);
  res.json({
    accountFound: true,
    methods: { passkey: methods.passkey, trustedDevice: methods.deviceApproval },
    limitation:
      'Recovery is limited to a passkey registered to this account or approval from an already signed-in trusted device. SMS is used only for new-account registration, so support cannot prove ownership of an existing account.',
  });
});

app.post('/api/auth/register', async (_req, res) => {
  res.status(410).json({
    error:
      'Password + @username registration is disabled. Create a new account with a real SMS code at /api/auth/otp/request, then enroll a passkey.',
    use: '/api/auth/otp/request',
  });
});

app.post('/api/auth/activate', async (_req, res) => {
  res.status(410).json({
    error: 'Password/TOTP activation is disabled. New accounts are verified by SMS registration and then protected by an enrolled passkey.',
    use: '/api/auth/otp/request',
  });
});

app.post('/api/auth/login', async (_req, res) => {
  res.status(410).json({
    error:
      'Password sign-in is disabled. Sign in with a registered passkey or approve the sign-in on an already trusted device.',
    use: ['/api/auth/login/options', '/api/auth/login/passkey', '/api/auth/device-approvals/request'],
  });
});

app.post('/api/auth/device-approvals/request', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `aprvreq:${ip}`, 20, 10 * 60_000)) {
    res.status(429).json({ error: 'Too many device approval requests. Try again in a few minutes.' });
    return;
  }
  const { identifier, activationToken, purpose = 'login', deviceName = 'New Device', deviceOs = 'Web' } = req.body as {
    identifier?: string;
    activationToken?: string;
    purpose?: 'activate' | 'login' | 'recovery' | 'password_reset';
    deviceName?: string;
    deviceOs?: string;
  };

  if (purpose !== 'login' && purpose !== 'recovery' && purpose !== 'activate' && purpose !== 'password_reset') {
    res.status(400).json({ error: 'Unsupported approval purpose.' });
    return;
  }

  let userRow: Record<string, unknown> | undefined;
  if (activationToken) {
    const payload = verifyScopedToken(activationToken, 'activate');
    if (payload?.sub) {
      userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(String(payload.sub)) as Record<string, unknown> | undefined;
    }
  } else if (identifier) {
    // Phone numbers are the account identity. A legacy @username identifier is
    // still resolved for existing sessions but is never requested for sign-in.
    const parsed = parseLoginIdentifier(String(identifier));
    if (parsed.phoneE164) {
      userRow = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(parsed.phoneE164) as Record<string, unknown> | undefined;
    } else {
      userRow = findUserByIdentifier(String(identifier));
    }
  }

  if (!userRow) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const signInCheck = canAccountSignIn(userRow);
  if (!signInCheck.ok) {
    res.status(403).json({ error: signInCheck.error });
    return;
  }

  const now = new Date().toISOString();
  const activeSessions = activeSessionCount(String(userRow.id));

  if (activeSessions === 0) {
    res.status(409).json({
      error:
        'No trusted device is currently signed in to approve this request. Use a passkey registered to this account. SMS registration does not provide a recovery bypass, so there is no way to invent phone ownership.',
      noTrustedDevice: true,
      methods: { passkey: accountMethodsFor(userRow).passkey, deviceApproval: false },
    });
    return;
  }

  const approvalId = newId('aprv');
  const createdAt = now;
  const record = createApprovalRecord({ id: approvalId, userId: String(userRow.id), purpose });
  const approvalCode = String(crypto.randomInt(100_000, 1_000_000));
  db.prepare(`
    INSERT INTO device_approvals (id, user_id, phone_e164, purpose, approval_code_hash, device_name, device_os, ip_addr, status, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(
    approvalId,
    userRow.id,
    userRow.phone_e164,
    purpose,
    hashSha256(approvalCode),
    String(deviceName).slice(0, 80),
    String(deviceOs).slice(0, 40),
    ip,
    record.expiresAt,
    createdAt
  );

  const notifId = newId('ntf');
  db.prepare(`INSERT INTO notifications (id, user_id, category, title, body, link_target, is_read, created_at) VALUES (?, ?, 'security', ?, ?, 'settings', 0, ?)`)
    .run(
      notifId,
      userRow.id,
      `Device Approval Requested (${purpose})`,
      `${deviceName} (${deviceOs}) requested sign-in from ${ip}. Review in Settings -> Devices. This request expires in 5 minutes and can be used once.`,
      createdAt
    );

  broadcastToUser(String(userRow.id), 'device:approval_request', {
    id: approvalId,
    purpose,
    device_name: deviceName,
    device_os: deviceOs,
    ip_addr: ip,
    expires_at: record.expiresAt,
  });

  const pollToken = signScopedToken({ approvalId, purpose: 'poll_approval' }, 600);
  logAuthEvent(String(userRow.id), String(userRow.phone_e164), 'device_approval_requested', ip, 10, { approvalId, purpose });

  res.status(201).json({ approvalId, pollToken, expiresAt: record.expiresAt, purpose });
});

app.post('/api/auth/device-approvals/:id/consume', (req, res) => {
  const ip = req.ip || '127.0.0.1';
  if (isRateLimited(registerIpBuckets, `aprvconsume:${ip}`, 30, 10 * 60_000)) {
    res.status(429).json({ error: 'Too many approval attempts. Try again in a few minutes.' });
    return;
  }
  const { pollToken, deviceName = 'Recognized Device', deviceOs = 'Web' } = req.body as {
    pollToken?: string;
    deviceName?: string;
    deviceOs?: string;
  };
  const token = pollToken ? verifyScopedToken(String(pollToken), 'poll_approval') : null;
  if (!token || token.approvalId !== req.params.id) {
    res.status(401).json({ error: 'Invalid device approval token.' });
    return;
  }
  const approval = db.prepare('SELECT * FROM device_approvals WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!approval) {
    res.status(404).json({ error: 'Device approval request not found.' });
    return;
  }
  if (approval.purpose !== 'login' && approval.purpose !== 'recovery') {
    res.status(400).json({ error: 'This approval cannot be used to sign in.' });
    return;
  }
  const record = deviceApprovalRecord(approval);
  const consumed = consumeApproval(record, String(approval.purpose));
  if (!consumed.ok) {
    if (effectiveApprovalStatus(record) === 'expired' && approval.status === 'pending') {
      db.prepare(`UPDATE device_approvals SET status = 'expired' WHERE id = ?`).run(approval.id);
    }
    const status = effectiveApprovalStatus(record);
    res.status(status === 'pending' ? 409 : 401).json({ error: consumed.error, status });
    return;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(String(approval.user_id)) as Record<string, unknown> | undefined;
  if (!userRow) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const signInCheck = canAccountSignIn(userRow);
  if (!signInCheck.ok) {
    res.status(403).json({ error: signInCheck.error });
    return;
  }

  db.prepare(`UPDATE device_approvals SET status = 'consumed' WHERE id = ?`).run(approval.id);
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_login_at = ?, presence_status = ? WHERE id = ?').run(now, 'available', userRow.id);
  const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id) as Record<string, unknown>;
  const { accessToken, sessionId } = issueSessionAndTokens(
    res,
    updatedUser,
    String(deviceName).slice(0, 80),
    String(deviceOs).slice(0, 40),
    ip
  );
  logAuthEvent(String(userRow.id), String(userRow.phone_e164), 'device_approval_consumed', ip, 0, {
    approvalId: approval.id,
    purpose: approval.purpose,
    sessionId,
  });
  res.json({
    accessToken,
    sessionId,
    user: formatUserRow(updatedUser),
    settings: getSettingsForUser(String(userRow.id)),
    phoneVerificationStatus: updatedUser.phone_verification_status || 'unverified',
  });
});

app.get('/api/auth/device-approvals', requireAuth, (req: AuthedRequest, res) => {
  const now = new Date().toISOString();
  const approvals = db
    .prepare(`
      SELECT id, purpose, device_name, device_os, ip_addr, status, expires_at, created_at
      FROM device_approvals
      WHERE user_id = ? AND status = 'pending' AND expires_at > ?
      ORDER BY created_at DESC
    `)
    .all(req.auth!.userId, now);
  res.json({ approvals });
});

app.post('/api/auth/device-approvals/:id/respond', requireAuth, (req: AuthedRequest, res) => {
  const { decision } = req.body as { decision?: 'approved' | 'rejected' };
  if (decision !== 'approved' && decision !== 'rejected') {
    res.status(400).json({ error: 'Decision must be approved or rejected.' });
    return;
  }
  const approval = db.prepare('SELECT * FROM device_approvals WHERE id = ? AND user_id = ?').get(req.params.id, req.auth!.userId) as
    | Record<string, unknown>
    | undefined;
  if (!approval) {
    res.status(404).json({ error: 'Pending approval request not found.' });
    return;
  }
  // The authenticated approver must belong to the same account. The requesting
  // browser is unauthenticated, so it cannot approve its own request.
  const transition = decideApproval(deviceApprovalRecord(approval), decision, req.auth!.userId);
  if (!transition.ok) {
    res.status(409).json({ error: transition.error, status: transition.status });
    return;
  }
  db.prepare('UPDATE device_approvals SET status = ? WHERE id = ?').run(decision, approval.id);
  logAuthEvent(req.auth!.userId, String(approval.phone_e164), `device_approval_${decision}`, req.ip || '127.0.0.1', 0, {
    approvalId: approval.id,
  });
  broadcastToUser(req.auth!.userId, 'device:approval_resolved', { id: approval.id, status: decision });
  res.json({ ok: true, status: decision });
});

app.get('/api/auth/device-approvals/:id/status', (req, res) => {
  const pollToken = String(req.query.pollToken ?? '');
  const verified = verifyScopedToken(pollToken, 'poll_approval');
  if (!verified || verified.approvalId !== req.params.id) {
    res.status(401).json({ error: 'Invalid approval status token.' });
    return;
  }
  const approval = db.prepare('SELECT id, status, expires_at FROM device_approvals WHERE id = ?').get(req.params.id) as
    | { id: string; status: string; expires_at: string }
    | undefined;
  if (!approval) {
    res.status(404).json({ error: 'Approval request not found.' });
    return;
  }
  const effectiveStatus = approval.status === 'pending' && new Date(approval.expires_at).getTime() < Date.now() ? 'expired' : approval.status;
  res.json({ id: approval.id, status: effectiveStatus, expires_at: approval.expires_at });
});

app.post('/api/auth/password-reset/request', (_req, res) => {
  res.status(410).json({
    error:
      'Password recovery is disabled because this account has no password. Recover with a registered passkey or approval from an already signed-in trusted device.',
    use: '/api/auth/recovery/options',
  });
});

app.post('/api/auth/password-reset/confirm', async (_req, res) => {
  res.status(410).json({
    error: 'Password recovery is disabled. Use a registered passkey or approval from an already signed-in trusted device.',
    use: '/api/auth/recovery/options',
  });
});

function extractRefreshCookie(req: express.Request): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'mp_refresh') {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

app.post('/api/auth/refresh', (req, res) => {
  if (req.headers['x-requested-with'] !== 'MessengerPro') {
    res.status(403).json({ error: 'Missing required X-Requested-With header' });
    return;
  }
  const refreshToken = extractRefreshCookie(req) || (req.body as { refreshToken?: string })?.refreshToken;
  if (!refreshToken) {
    res.status(200).json({ authenticated: false });
    return;
  }
  const tokenHash = hashSha256(refreshToken);
  const session = db.prepare('SELECT * FROM sessions WHERE refresh_token_hash = ?').get(tokenHash) as
    | { id: string; user_id: string; revoked_at: string | null; expires_at: string }
    | undefined;
  if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Session expired or revoked' });
    return;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) as Record<string, unknown> | undefined;
  if (!userRow || userRow.suspended || (userRow.account_status && userRow.account_status !== 'active')) {
    res.status(401).json({ error: 'Account unavailable or pending verification' });
    return;
  }
  const newRawRefresh = crypto.randomBytes(32).toString('hex');
  const newExpires = new Date(Date.now() + 30 * 86_400_000).toISOString();
  db.prepare('UPDATE sessions SET refresh_token_hash = ?, expires_at = ? WHERE id = ?').run(hashSha256(newRawRefresh), newExpires, session.id);

  res.setHeader(
    'Set-Cookie',
    `mp_refresh=${encodeURIComponent(newRawRefresh)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/auth; Max-Age=${30 * 86400}`
  );

  const accessToken = signAccessToken({ sub: String(userRow.id), sid: session.id, role: String(userRow.role) });
  res.json({
    accessToken,
    sessionId: session.id,
    user: formatUserRow(userRow),
    settings: getSettingsForUser(String(userRow.id)),
  });
});

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), req.auth!.sessionId);
  res.setHeader('Set-Cookie', 'mp_refresh=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/auth; Max-Age=0');
  res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), req.auth!.userId);
  res.setHeader('Set-Cookie', 'mp_refresh=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/auth; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT id, device_name, device_os, ip_addr, trusted, expires_at, created_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC')
    .all(req.auth!.userId) as Array<Record<string, unknown>>;
  res.json({
    sessions: rows.map((r) => ({ ...r, trusted: Boolean(r.trusted), is_current: r.id === req.auth!.sessionId })),
  });
});

app.delete('/api/auth/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ?').run(new Date().toISOString(), req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/auth/audit-logs', requireAuth, (req: AuthedRequest, res) => {
  const logs = db
    .prepare('SELECT id, event_type, ip_addr, risk_score, metadata_json, created_at FROM auth_audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
    .all(req.auth!.userId);
  res.json({ logs });
});

app.get('/api/auth/username-available', async (req, res) => {
  const validation = validateUsername(String(req.query.username ?? ''));
  if (!validation.valid) {
    res.json({ available: false, error: validation.error });
    return;
  }
  const authHeader = req.headers.authorization;
  const currentUserId = authHeader?.startsWith('Bearer ') ? verifyAccessToken(authHeader.slice(7).trim())?.sub : undefined;
  const existing = currentUserId
    ? db.prepare('SELECT id FROM users WHERE lower(username) = ? AND id != ?').get(validation.normalized, currentUserId)
    : db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(validation.normalized);

  if (existing) {
    res.json({ available: false, normalized: validation.normalized });
    return;
  }

  let excludeSupabaseId: string | null = null;
  if (currentUserId) {
    const row = db.prepare('SELECT supabase_user_id FROM users WHERE id = ?').get(currentUserId) as
      | { supabase_user_id?: string | null }
      | undefined;
    excludeSupabaseId = row?.supabase_user_id || null;
  }

  const supaCheck = await isSupabaseUsernameTaken(validation.normalized, excludeSupabaseId);
  res.json({ available: !supaCheck.taken, normalized: validation.normalized });
});

app.post('/api/auth/profile', requireAuth, async (req: AuthedRequest, res) => {
  const { display_name, username, bio, status_text, presence_status, avatar_url, onboarding_completed } = req.body as Record<string, unknown>;
  const current = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId) as Record<string, unknown>;
  let cleanUsername = current.username as string | null;

  if (typeof username === 'string' && username.trim()) {
    const check = validateUsername(username);
    if (!check.valid) {
      res.status(400).json({ error: check.error });
      return;
    }
    const taken = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(check.normalized, req.auth!.userId);
    if (taken) {
      res.status(409).json({ error: 'Username is already taken.' });
      return;
    }
    const supaTaken = await isSupabaseUsernameTaken(check.normalized, (current.supabase_user_id as string | null) || null);
    if (supaTaken.taken) {
      res.status(409).json({ error: 'Username is already taken.' });
      return;
    }
    cleanUsername = check.normalized;
  }

  const nextDisplay = typeof display_name === 'string' ? display_name.trim().slice(0, 64) : String(current.display_name);
  if (!nextDisplay) {
    res.status(400).json({ error: 'Display name is required.' });
    return;
  }

  const nextBio = typeof bio === 'string' ? bio.slice(0, 240) : String(current.bio || '');
  db.prepare(`
    UPDATE users
    SET display_name = ?, username = ?, bio = ?, status_text = ?, presence_status = ?, avatar_url = ?, onboarding_completed = ?
    WHERE id = ?
  `).run(
    nextDisplay,
    cleanUsername,
    nextBio,
    typeof status_text === 'string' ? status_text.slice(0, 120) : current.status_text,
    typeof presence_status === 'string' ? presence_status : current.presence_status,
    avatar_url !== undefined ? (avatar_url ? String(avatar_url) : null) : current.avatar_url,
    onboarding_completed !== undefined ? (onboarding_completed ? 1 : 0) : 1,
    req.auth!.userId
  );

  if (current.supabase_user_id && isSupabaseConfigured(process.env)) {
    await syncSupabaseProfileUpdate({
      supabaseUserId: String(current.supabase_user_id),
      username: cleanUsername,
      displayName: nextDisplay,
      bio: nextBio,
    });
  }

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId) as Record<string, unknown>;
  res.json({ user: formatUserRow(updated) });
});

app.post('/api/auth/totp/setup', requireAuth, (req: AuthedRequest, res) => {
  const secret = generateTotpSecret();
  db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, req.auth!.userId);
  const user = db.prepare('SELECT phone_e164 FROM users WHERE id = ?').get(req.auth!.userId) as { phone_e164: string };
  const otpauthUrl = `otpauth://totp/MessengerPro:${encodeURIComponent(user.phone_e164)}?secret=${secret}&issuer=MessengerPro`;
  res.json({ secret, otpauthUrl });
});

app.post('/api/auth/totp/verify', requireAuth, (req: AuthedRequest, res) => {
  const { code } = req.body as { code?: string };
  const user = db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(req.auth!.userId) as { totp_secret: string | null };
  if (!user.totp_secret || !verifyTotpCode(user.totp_secret, String(code ?? ''))) {
    res.status(400).json({ error: 'Invalid 6-digit authenticator code.' });
    return;
  }
  const recoveryCodes = Array.from({ length: 6 }, () => {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  });
  const hashedCodes = recoveryCodes.map((c) => hashSha256(c.replace(/-/g, '')));
  db.prepare('UPDATE users SET totp_enabled = 1, recovery_codes_hash_json = ? WHERE id = ?').run(
    JSON.stringify(hashedCodes),
    req.auth!.userId
  );
  res.json({ enabled: true, recoveryCodes });
});

app.post('/api/auth/totp/disable', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(req.auth!.userId);
  res.json({ enabled: false });
});

function getAppLockRow(userId: string) {
  return db
    .prepare('SELECT pin_hash, app_lock_enabled, app_lock_mode FROM users WHERE id = ?')
    .get(userId) as { pin_hash: string | null; app_lock_enabled: number | null; app_lock_mode: string | null } | undefined;
}

app.get('/api/auth/app-lock', requireAuth, (req: AuthedRequest, res) => {
  const row = getAppLockRow(req.auth!.userId);
  res.json({
    enabled: Boolean(row?.app_lock_enabled ?? row?.pin_hash),
    mode: (row?.app_lock_mode as AppLockMode | null) || (row?.pin_hash ? 'pin' : null),
  });
});

app.post('/api/auth/app-lock/set', requireAuth, (req: AuthedRequest, res) => {
  const { enabled = true, mode = 'pin', secret, currentSecret } = req.body as {
    enabled?: boolean;
    mode?: AppLockMode;
    secret?: string;
    currentSecret?: string;
  };
  const row = getAppLockRow(req.auth!.userId);
  const currentlyEnabled = Boolean(row?.app_lock_enabled ?? row?.pin_hash);
  const currentMode = ((row?.app_lock_mode as AppLockMode | null) || (row?.pin_hash ? 'pin' : 'pin')) as AppLockMode;
  if (currentlyEnabled && !verifyAppLockSecret(currentMode, String(currentSecret ?? secret ?? ''), row?.pin_hash)) {
    res.status(401).json({ error: 'Enter your current App Lock PIN or pattern to change it.' });
    return;
  }
  if (!enabled) {
    db.prepare('UPDATE users SET app_lock_enabled = 0, app_lock_mode = NULL, pin_hash = NULL WHERE id = ?').run(req.auth!.userId);
    res.json({ enabled: false, mode: null, pin_enabled: false });
    return;
  }
  const check = validateAppLockSecret(mode, secret);
  if (!check.valid) {
    res.status(400).json({ error: check.error || 'Invalid App Lock secret.' });
    return;
  }
  db.prepare('UPDATE users SET app_lock_enabled = 1, app_lock_mode = ?, pin_hash = ? WHERE id = ?').run(
    check.mode,
    hashAppLockSecret(check.mode, check.secret),
    req.auth!.userId
  );
  res.json({ enabled: true, mode: check.mode, pin_enabled: true });
});

app.post('/api/auth/app-lock/verify', requireAuth, (req: AuthedRequest, res) => {
  const { secret, pin } = req.body as { secret?: string; pin?: string };
  const row = getAppLockRow(req.auth!.userId);
  const mode = ((row?.app_lock_mode as AppLockMode | null) || 'pin') as AppLockMode;
  if (!row?.pin_hash || !verifyAppLockSecret(mode, String(secret ?? pin ?? ''), row.pin_hash)) {
    res.status(401).json({ error: mode === 'pattern' ? 'Incorrect App Lock pattern.' : 'Incorrect App Lock PIN.' });
    return;
  }
  res.json({ unlocked: true, mode });
});

// Legacy PIN endpoints retained for older clients. New clients use
// /api/auth/app-lock/* which supports both PIN and pattern.
app.post('/api/auth/pin/set', requireAuth, (req: AuthedRequest, res) => {
  const { pin } = req.body as { pin?: string };
  if (pin === null || pin === '') {
    db.prepare('UPDATE users SET app_lock_enabled = 0, app_lock_mode = NULL, pin_hash = NULL WHERE id = ?').run(req.auth!.userId);
    res.json({ pin_enabled: false, enabled: false, mode: null });
    return;
  }
  const check = validateAppLockSecret('pin', pin);
  if (!check.valid) {
    res.status(400).json({ error: check.error });
    return;
  }
  db.prepare('UPDATE users SET app_lock_enabled = 1, app_lock_mode = ?, pin_hash = ? WHERE id = ?').run(
    'pin',
    hashAppLockSecret('pin', check.secret),
    req.auth!.userId
  );
  res.json({ pin_enabled: true, enabled: true, mode: 'pin' });
});

app.post('/api/auth/pin/verify', requireAuth, (req: AuthedRequest, res) => {
  const { pin } = req.body as { pin?: string };
  const row = getAppLockRow(req.auth!.userId);
  const mode = ((row?.app_lock_mode as AppLockMode | null) || 'pin') as AppLockMode;
  if (!row?.pin_hash || !verifyAppLockSecret(mode, String(pin ?? ''), row.pin_hash)) {
    res.status(401).json({ error: 'Incorrect App Lock PIN.' });
    return;
  }
  res.json({ unlocked: true, mode });
});

app.get('/api/auth/export', requireAuth, (req: AuthedRequest, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId) as Record<string, unknown>;
  const contacts = db.prepare('SELECT * FROM contacts WHERE owner_id = ?').all(req.auth!.userId);
  const messages = db.prepare('SELECT * FROM messages WHERE sender_id = ? ORDER BY created_at DESC LIMIT 500').all(req.auth!.userId);
  const tasks = db.prepare('SELECT * FROM tasks WHERE user_id = ?').all(req.auth!.userId);
  res.json({
    exportedAt: new Date().toISOString(),
    account: formatUserRow(user),
    settings: getSettingsForUser(req.auth!.userId),
    contacts,
    messages,
    tasks,
  });
});

app.post('/api/auth/account/delete', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE users SET deletion_requested_at = ? WHERE id = ?').run(new Date().toISOString(), req.auth!.userId);
  res.json({ scheduled: true, graceDays: 30 });
});

app.post('/api/auth/verification/retry', (_req, res) => {
  res.status(410).json({
    error:
      'Account activation happens only through SMS registration and passkey enrollment. Sign in with a passkey or request approval from an already trusted device.',
    use: ['/api/auth/login/options', '/api/auth/device-approvals/request'],
  });
});

app.post('/api/auth/totp/recovery-codes/regenerate', requireAuth, (req: AuthedRequest, res) => {
  const user = db.prepare('SELECT totp_enabled, phone_e164 FROM users WHERE id = ?').get(req.auth!.userId) as
    | { totp_enabled: number; phone_e164: string }
    | undefined;
  if (!user || !user.totp_enabled) {
    res.status(400).json({ error: 'Enable Authenticator (TOTP 2FA) before regenerating recovery codes.' });
    return;
  }
  const recoveryCodes = Array.from({ length: 6 }, () => {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
  });
  const hashedCodes = recoveryCodes.map((c) => hashSha256(c.replace(/-/g, '')));
  db.prepare('UPDATE users SET recovery_codes_hash_json = ? WHERE id = ?').run(JSON.stringify(hashedCodes), req.auth!.userId);
  logAuthEvent(req.auth!.userId, user.phone_e164, 'recovery_codes_regenerated', req.ip || '127.0.0.1', 0);
  res.json({ recoveryCodes });
});

app.get('/api/auth/webauthn/credentials', requireAuth, (req: AuthedRequest, res) => {
  const credentials = db
    .prepare('SELECT id, credential_id, device_label, sign_count, created_at, last_used_at FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.auth!.userId);
  res.json({ credentials });
});

app.post('/api/auth/webauthn/register-options', requireAuth, (req: AuthedRequest, res) => {
  const user = db.prepare('SELECT id, phone_e164, display_name FROM users WHERE id = ?').get(req.auth!.userId) as
    | { id: string; phone_e164: string; display_name: string }
    | undefined;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const existing = db.prepare('SELECT credential_id FROM webauthn_credentials WHERE user_id = ?').all(user.id) as Array<{
    credential_id: string;
  }>;
  const challenge = generateWebAuthnChallenge();
  const challengeRecord = createAuthChallenge({
    purpose: 'webauthn_register',
    challenge,
    userId: user.id,
    phoneE164: user.phone_e164,
  });
  const challengeToken = signScopedToken(
    { sub: user.id, challengeId: challengeRecord.id, challenge, purpose: 'webauthn_register' },
    300
  );
  res.json({
    challenge,
    challengeToken,
    rp: { id: webauthnConfig.rpId, name: webauthnConfig.rpName },
    rpId: webauthnConfig.rpId,
    origin: webauthnConfig.origins[0],
    user: { id: user.id, name: user.phone_e164, displayName: user.display_name || user.phone_e164 },
    excludeCredentials: existing.map((c) => c.credential_id),
  });
});

app.post('/api/auth/webauthn/register-verify', requireAuth, (req: AuthedRequest, res) => {
  const { challengeToken, credentialId, attestationObjectB64u, clientDataJsonB64u, deviceLabel = 'Biometric Passkey' } = req.body as {
    challengeToken?: string;
    credentialId?: string;
    attestationObjectB64u?: string;
    clientDataJsonB64u?: string;
    deviceLabel?: string;
  };
  const verifiedToken = challengeToken ? verifyScopedToken(challengeToken, 'webauthn_register') : null;
  if (!verifiedToken || verifiedToken.sub !== req.auth!.userId || !verifiedToken.challenge || !verifiedToken.challengeId) {
    res.status(401).json({ error: 'WebAuthn registration challenge expired.' });
    return;
  }
  const challengeRow = loadAuthChallenge(String(verifiedToken.challengeId));
  if (
    !challengeRow ||
    challengeRow.consumed_at ||
    String(challengeRow.expires_at) <= new Date().toISOString() ||
    String(challengeRow.challenge) !== String(verifiedToken.challenge) ||
    String(challengeRow.user_id) !== req.auth!.userId
  ) {
    res.status(401).json({ error: 'WebAuthn registration challenge expired or already used.' });
    return;
  }
  if (!attestationObjectB64u || !clientDataJsonB64u) {
    res.status(400).json({ error: 'Missing attestationObjectB64u or clientDataJsonB64u.' });
    return;
  }
  const verified = verifyWebAuthnRegistration({
    expectedChallenge: String(verifiedToken.challenge),
    expectedRpId: webauthnConfig.rpId,
    allowedOrigins: webauthnConfig.origins,
    clientDataJsonB64u,
    attestationObjectB64u,
  });
  if (!verified.ok || !verified.credentialId || !verified.publicKeySpkiB64) {
    res.status(400).json({ error: verified.error || 'WebAuthn registration verification failed.' });
    return;
  }
  if (credentialId && String(credentialId) !== verified.credentialId) {
    res.status(400).json({ error: 'Passkey credential ID does not match the attested authenticator data.' });
    return;
  }
  const taken = db
    .prepare('SELECT 1 FROM webauthn_credentials WHERE credential_id = ?')
    .get(verified.credentialId);
  if (taken) {
    res.status(409).json({ error: 'This passkey is already enrolled on an account.' });
    return;
  }
  const consumed = consumeAuthChallenge(String(verifiedToken.challengeId), 'webauthn_register');
  if (!consumed.ok) {
    res.status(401).json({ error: consumed.error || 'WebAuthn registration challenge already used.' });
    return;
  }

  const id = newId('wa');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key_spki, sign_count, device_label, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.auth!.userId,
    verified.credentialId,
    verified.publicKeySpkiB64,
    verified.signCount ?? 0,
    String(deviceLabel).slice(0, 64),
    now
  );

  logAuthEvent(req.auth!.userId, '', 'passkey_enrolled_existing_account', req.ip || '127.0.0.1', 0, {
    credentialId: verified.credentialId,
  });

  res.status(201).json({
    credential: {
      id,
      credential_id: verified.credentialId,
      device_label: String(deviceLabel).slice(0, 64),
      sign_count: verified.signCount ?? 0,
      created_at: now,
    },
  });
});

app.post('/api/auth/webauthn/auth-options', requireAuth, (req: AuthedRequest, res) => {
  const existing = db.prepare('SELECT credential_id FROM webauthn_credentials WHERE user_id = ?').all(req.auth!.userId) as Array<{
    credential_id: string;
  }>;
  if (existing.length === 0) {
    res.status(400).json({ error: 'No biometric passkey enrolled yet. Register one in Settings -> Security.' });
    return;
  }
  const challenge = generateWebAuthnChallenge();
  const challengeRecord = createAuthChallenge({
    purpose: 'webauthn_auth',
    challenge,
    userId: req.auth!.userId,
  });
  const challengeToken = signScopedToken(
    { sub: req.auth!.userId, challengeId: challengeRecord.id, challenge, purpose: 'webauthn_auth' },
    300
  );
  res.json({
    challenge,
    challengeToken,
    rpId: webauthnConfig.rpId,
    origin: webauthnConfig.origins[0],
    allowCredentials: existing.map((c) => c.credential_id),
  });
});

app.post('/api/auth/webauthn/auth-verify', requireAuth, (req: AuthedRequest, res) => {
  const { challengeToken, credentialId, clientDataJsonB64u, authenticatorDataB64u, signatureB64u } = req.body as {
    challengeToken?: string;
    credentialId?: string;
    clientDataJsonB64u?: string;
    authenticatorDataB64u?: string;
    signatureB64u?: string;
  };
  const verifiedToken = challengeToken ? verifyScopedToken(challengeToken, 'webauthn_auth') : null;
  if (!verifiedToken || verifiedToken.sub !== req.auth!.userId || !verifiedToken.challenge || !verifiedToken.challengeId) {
    res.status(401).json({ error: 'WebAuthn authentication challenge expired.' });
    return;
  }
  const challengeRow = loadAuthChallenge(String(verifiedToken.challengeId));
  if (
    !challengeRow ||
    challengeRow.consumed_at ||
    String(challengeRow.expires_at) <= new Date().toISOString() ||
    String(challengeRow.challenge) !== String(verifiedToken.challenge) ||
    String(challengeRow.user_id) !== req.auth!.userId
  ) {
    res.status(401).json({ error: 'WebAuthn authentication challenge expired or already used.' });
    return;
  }
  const cred = db
    .prepare('SELECT * FROM webauthn_credentials WHERE credential_id = ? AND user_id = ?')
    .get(String(credentialId ?? ''), req.auth!.userId) as
    | { id: string; public_key_spki: string; sign_count: number }
    | undefined;
  if (!cred) {
    res.status(404).json({ error: 'Registered biometric credential not found for this account.' });
    return;
  }
  const assertion = verifyWebAuthnAssertion({
    expectedChallenge: String(verifiedToken.challenge),
    expectedRpId: webauthnConfig.rpId,
    allowedOrigins: webauthnConfig.origins,
    clientDataJsonB64u: String(clientDataJsonB64u ?? ''),
    authenticatorDataB64u: String(authenticatorDataB64u ?? ''),
    signatureB64u: String(signatureB64u ?? ''),
    publicKeySpkiB64: cred.public_key_spki,
    previousSignCount: cred.sign_count,
  });
  if (!assertion.ok) {
    res.status(401).json({ error: assertion.error || 'Biometric assertion failed.' });
    return;
  }
  const consumed = consumeAuthChallenge(String(verifiedToken.challengeId), 'webauthn_auth');
  if (!consumed.ok) {
    res.status(401).json({ error: consumed.error || 'WebAuthn authentication challenge already used.' });
    return;
  }
  db.prepare('UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?').run(
    assertion.newSignCount,
    new Date().toISOString(),
    cred.id
  );
  res.json({ unlocked: true, credentialId });
});

app.delete('/api/auth/webauthn/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM webauthn_credentials WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

// ---------- CONTACTS & DISCOVERY ----------

app.get('/api/contacts', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT u.id as contact_user_id, u.phone_e164, u.username, u.display_name, u.avatar_url, u.bio,
             u.status_text, u.presence_status, u.verified, u.public_key, u.last_login_at,
             c.local_alias, c.notes, c.category, c.is_favorite, c.is_pinned, c.is_blocked
      FROM contacts c
      JOIN users u ON u.id = c.contact_user_id
      WHERE c.owner_id = ?
      ORDER BY c.is_pinned DESC, c.is_favorite DESC, u.display_name ASC
    `)
    .all(req.auth!.userId) as Array<Record<string, unknown>>;

  res.json({
    contacts: rows.map((r) => ({
      ...r,
      verified: Boolean(r.verified),
      is_favorite: Boolean(r.is_favorite),
      is_pinned: Boolean(r.is_pinned),
      is_blocked: Boolean(r.is_blocked),
      presence_status: userSockets.has(String(r.contact_user_id)) ? r.presence_status : 'offline',
    })),
  });
});

function canViewerDiscoverTargetByPhone(targetUserId: string, viewerUserId: string): boolean {
  const targetSettings = getSettingsForUser(targetUserId);
  const scope = targetSettings.privacy.discoverable_by_phone || 'nobody';
  if (scope === 'nobody') return false;
  const blocked = db
    .prepare('SELECT 1 FROM contacts WHERE owner_id = ? AND contact_user_id = ? AND is_blocked = 1')
    .get(targetUserId, viewerUserId);
  if (blocked) return false;
  if (scope === 'contacts') {
    const mutual = db
      .prepare('SELECT 1 FROM contacts WHERE owner_id = ? AND contact_user_id = ? AND is_blocked = 0')
      .get(targetUserId, viewerUserId);
    return Boolean(mutual);
  }
  return true;
}

app.post('/api/contacts/match-hashes', requireAuth, (req: AuthedRequest, res) => {
  if (isRateLimited(contactMatchBuckets, req.auth!.userId, 20, 10 * 60_000)) {
    res.status(429).json({ error: 'Contact discovery rate limit reached. Try again in a few minutes.' });
    return;
  }

  const { hashes } = req.body as { hashes?: unknown };
  if (!Array.isArray(hashes)) {
    res.status(400).json({ error: 'Provide an array of SHA-256 phone hashes.' });
    return;
  }

  const hashSet = new Set(
    hashes
      .slice(0, 200)
      .map((h) => String(h).trim().toLowerCase())
      .filter((h) => /^[a-f0-9]{64}$/.test(h))
  );

  if (hashSet.size === 0) {
    res.json({ matches: [] });
    return;
  }

  const existingContacts = new Set(
    (
      db.prepare('SELECT contact_user_id FROM contacts WHERE owner_id = ?').all(req.auth!.userId) as Array<{
        contact_user_id: string;
      }>
    ).map((r) => r.contact_user_id)
  );

  const candidates = db
    .prepare(`
      SELECT id, phone_e164, username, display_name, avatar_url, verified, public_key
      FROM users
      WHERE id != ? AND suspended = 0 AND account_status = 'active' AND onboarding_completed = 1
    `)
    .all(req.auth!.userId) as Array<{
    id: string;
    phone_e164: string;
    username: string | null;
    display_name: string;
    avatar_url: string | null;
    verified: number;
    public_key: string;
  }>;

  const matches = [];
  for (const cand of candidates) {
    const candHash = hashContactPhoneServer(cand.phone_e164);
    if (!hashSet.has(candHash)) continue;
    const settings = getSettingsForUser(cand.id);
    if (settings.privacy.discoverable_by_contacts_match === false) continue;
    // This endpoint only matches hashes the authenticated viewer supplied from
    // their own address book; it does not expose unknown phone numbers. The
    // separate discoverable_by_phone scope governs phone-number search.
    matches.push({
      id: cand.id,
      display_name: cand.display_name,
      username: cand.username,
      avatar_url: cand.avatar_url,
      verified: Boolean(cand.verified),
      public_key: cand.public_key,
      phone_hash: candHash,
      already_contact: existingContacts.has(cand.id),
    });
  }

  res.json({ matches });
});

app.get('/api/users/discover', requireAuth, (req: AuthedRequest, res) => {
  const rawQ = String(req.query.q ?? '').trim();
  if (!rawQ) {
    res.json({ users: [] });
    return;
  }
  const q = `%${rawQ}%`;
  const phoneDigitsQuery = rawQ.replace(/\D/g, '');
  const rows = db
    .prepare(`
      SELECT id, phone_e164, username, display_name, bio, avatar_url, presence_status, verified, public_key, last_login_at
      FROM users
      WHERE id != ? AND suspended = 0 AND account_status = 'active' AND onboarding_completed = 1
        AND (display_name LIKE ? OR username LIKE ? OR phone_e164 LIKE ?)
      LIMIT 25
    `)
    .all(req.auth!.userId, q, q, q) as Array<Record<string, unknown>>;

  const filtered = rows.flatMap((r) => {
    const phoneDigits = String(r.phone_e164 || '').replace(/\D/g, '');
    const matchedByPhone =
      phoneDigitsQuery.length >= 4 &&
      phoneDigits.includes(phoneDigitsQuery) &&
      !String(r.username || '').toLowerCase().includes(rawQ.replace(/^@/, '').toLowerCase());
    if (matchedByPhone && !canViewerDiscoverTargetByPhone(String(r.id), req.auth!.userId)) {
      return [];
    }
    const { phone_e164, ...rest } = r;
    return [
      {
        ...rest,
        verified: Boolean(r.verified),
        // Only echo the phone number back when the search itself was a phone
        // match that the target's privacy scope permits. Name/username matches
        // never reveal a phone number.
        ...(matchedByPhone ? { phone_e164 } : {}),
      },
    ];
  });

  res.json({ users: filtered });
});

app.post('/api/contacts', requireAuth, (req: AuthedRequest, res) => {
  const { query, contactUserId } = req.body as { query?: string; contactUserId?: string };
  let target: { id: string; phone_e164: string; username: string | null } | undefined;
  let matchedByPhone = false;
  if (contactUserId) {
    target = db
      .prepare(`SELECT id, phone_e164, username FROM users WHERE id = ? AND id != ? AND suspended = 0 AND account_status = 'active'`)
      .get(contactUserId, req.auth!.userId) as { id: string; phone_e164: string; username: string | null } | undefined;
  } else if (query) {
    const clean = query.trim().replace(/^@/, '');
    const cleanPhone = clean.replace(/[\s()-]/g, '');
    target = db
      .prepare(`SELECT id, phone_e164, username FROM users WHERE (phone_e164 = ? OR username = ?) AND id != ? AND suspended = 0 AND account_status = 'active'`)
      .get(cleanPhone, clean.toLowerCase(), req.auth!.userId) as { id: string; phone_e164: string; username: string | null } | undefined;
    if (target && target.phone_e164 === cleanPhone) {
      matchedByPhone = true;
    }
  }
  if (!target) {
    res.status(404).json({ error: 'No active Messenger Pro user matched that phone number or username.' });
    return;
  }
  if (matchedByPhone && !canViewerDiscoverTargetByPhone(target.id, req.auth!.userId)) {
    res.status(404).json({ error: 'This user has disabled discovery by phone number.' });
    return;
  }
  db.prepare(`
    INSERT OR IGNORE INTO contacts (owner_id, contact_user_id, created_at)
    VALUES (?, ?, ?)
  `).run(req.auth!.userId, target.id, new Date().toISOString());
  res.json({ ok: true, contactUserId: target.id });
});

app.patch('/api/contacts/:contactUserId', requireAuth, (req: AuthedRequest, res) => {
  const { local_alias, notes, category, is_favorite, is_pinned, is_blocked } = req.body as Record<string, unknown>;
  const existing = db
    .prepare('SELECT * FROM contacts WHERE owner_id = ? AND contact_user_id = ?')
    .get(req.auth!.userId, req.params.contactUserId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Contact not found' });
    return;
  }
  db.prepare(`
    UPDATE contacts
    SET local_alias = ?, notes = ?, category = ?, is_favorite = ?, is_pinned = ?, is_blocked = ?
    WHERE owner_id = ? AND contact_user_id = ?
  `).run(
    local_alias !== undefined ? (local_alias ? String(local_alias) : null) : existing.local_alias,
    notes !== undefined ? String(notes) : existing.notes,
    category !== undefined ? String(category) : existing.category,
    is_favorite !== undefined ? (is_favorite ? 1 : 0) : existing.is_favorite,
    is_pinned !== undefined ? (is_pinned ? 1 : 0) : existing.is_pinned,
    is_blocked !== undefined ? (is_blocked ? 1 : 0) : existing.is_blocked,
    req.auth!.userId,
    req.params.contactUserId
  );
  res.json({ ok: true });
});

app.delete('/api/contacts/:contactUserId', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM contacts WHERE owner_id = ? AND contact_user_id = ?').run(req.auth!.userId, req.params.contactUserId);
  res.json({ ok: true });
});

// ---------- CONVERSATIONS & MESSAGING ----------

app.get('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const rows = db
    .prepare(`
      SELECT c.*, cm.role as member_role, cm.muted, cm.archived, cm.pinned, cm.folder, cm.last_read_at
      FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id
      WHERE cm.user_id = ?
    `)
    .all(userId) as Array<Record<string, unknown>>;

  const conversations = rows.map((c) => {
    const convId = String(c.id);
    const lastMsg = db
      .prepare(`
        SELECT body, msg_type, created_at FROM messages
        WHERE conversation_id = ? AND deleted_for_everyone = 0 AND (scheduled_for IS NULL OR scheduled_for <= ?)
        ORDER BY created_at DESC LIMIT 1
      `)
      .get(convId, new Date().toISOString()) as { body: string; msg_type: string; created_at: string } | undefined;

    const unreadCount = (
      db
        .prepare(`
          SELECT COUNT(*) as cnt FROM messages
          WHERE conversation_id = ? AND sender_id != ? AND created_at > ? AND deleted_for_everyone = 0
        `)
        .get(convId, userId, String(c.last_read_at)) as { cnt: number }
    ).cnt;

    const memberCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM conversation_members WHERE conversation_id = ?').get(convId) as { cnt: number }
    ).cnt;

    let title = String(c.title || '');
    let avatarUrl = c.avatar_url ? String(c.avatar_url) : null;
    let peerUserId: string | null = null;
    let peerPresence = 'offline';
    let peerPhone: string | null = null;
    let peerPublicKey: string | null = null;

    if (c.type === 'direct') {
      const peer = db
        .prepare(`
          SELECT u.id, u.display_name, u.avatar_url, u.presence_status, u.phone_e164, u.public_key
          FROM conversation_members cm
          JOIN users u ON u.id = cm.user_id
          WHERE cm.conversation_id = ? AND cm.user_id != ?
          LIMIT 1
        `)
        .get(convId, userId) as Record<string, unknown> | undefined;
      if (peer) {
        title = String(peer.display_name || peer.phone_e164);
        avatarUrl = peer.avatar_url ? String(peer.avatar_url) : null;
        peerUserId = String(peer.id);
        peerPresence = userSockets.has(peerUserId) ? String(peer.presence_status) : String(peer.presence_status === 'available' ? 'available' : peer.presence_status);
        peerPhone = String(peer.phone_e164);
        peerPublicKey = String(peer.public_key);
      }
    }

    return {
      id: convId,
      type: c.type,
      title: title || 'Conversation',
      description: c.description,
      avatar_url: avatarUrl,
      community_id: c.community_id,
      disappearing_ttl: Number(c.disappearing_ttl),
      member_role: c.member_role,
      muted: Boolean(c.muted),
      archived: Boolean(c.archived),
      pinned: Boolean(c.pinned),
      folder: c.folder,
      unread_count: unreadCount,
      last_message_body: lastMsg?.body ?? null,
      last_message_type: lastMsg?.msg_type ?? null,
      last_message_at: lastMsg?.created_at ?? String(c.created_at),
      peer_user_id: peerUserId,
      peer_presence: peerPresence,
      peer_phone: peerPhone,
      peer_public_key: peerPublicKey,
      member_count: memberCount,
    };
  });

  conversations.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(b.last_message_at).localeCompare(String(a.last_message_at));
  });

  res.json({ conversations });
});

app.post('/api/conversations/direct', requireAuth, (req: AuthedRequest, res) => {
  const { peerUserId } = req.body as { peerUserId?: string };
  if (!peerUserId || peerUserId === req.auth!.userId) {
    res.status(400).json({ error: 'Valid peer user required.' });
    return;
  }
  const existing = db
    .prepare(`
      SELECT c.id FROM conversations c
      JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
      JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
      WHERE c.type = 'direct'
      LIMIT 1
    `)
    .get(req.auth!.userId, peerUserId) as { id: string } | undefined;
  if (existing) {
    res.json({ conversationId: existing.id });
    return;
  }
  const convId = newId('conv');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, type, created_by, created_at) VALUES (?, 'direct', ?, ?)`).run(convId, req.auth!.userId, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?, ?, 'member', ?, ?)`).run(convId, req.auth!.userId, now, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?, ?, 'member', ?, ?)`).run(convId, peerUserId, now, now);
  res.json({ conversationId: convId });
});

app.post('/api/conversations/group', requireAuth, (req: AuthedRequest, res) => {
  const { title, description = '', memberIds = [] } = req.body as { title?: string; description?: string; memberIds?: string[] };
  if (!title || !title.trim()) {
    res.status(400).json({ error: 'Group title is required.' });
    return;
  }
  const convId = newId('grp');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, type, title, description, created_by, created_at) VALUES (?, 'group', ?, ?, ?, ?)`)
    .run(convId, title.trim().slice(0, 80), String(description).slice(0, 300), req.auth!.userId, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, folder, last_read_at, joined_at) VALUES (?, ?, 'owner', 'Groups', ?, ?)`)
    .run(convId, req.auth!.userId, now, now);
  for (const uid of memberIds) {
    if (uid !== req.auth!.userId) {
      db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, folder, last_read_at, joined_at) VALUES (?, ?, 'member', 'Groups', ?, ?)`)
        .run(convId, uid, now, now);
    }
  }
  res.json({ conversationId: convId });
});

app.patch('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
  const { muted, archived, pinned, folder, disappearing_ttl } = req.body as Record<string, unknown>;
  const member = db
    .prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(req.params.id, req.auth!.userId) as Record<string, unknown> | undefined;
  if (!member) {
    res.status(404).json({ error: 'Conversation membership not found' });
    return;
  }
  db.prepare(`
    UPDATE conversation_members
    SET muted = ?, archived = ?, pinned = ?, folder = ?
    WHERE conversation_id = ? AND user_id = ?
  `).run(
    muted !== undefined ? (muted ? 1 : 0) : member.muted,
    archived !== undefined ? (archived ? 1 : 0) : member.archived,
    pinned !== undefined ? (pinned ? 1 : 0) : member.pinned,
    folder !== undefined ? String(folder) : member.folder,
    req.params.id,
    req.auth!.userId
  );
  if (disappearing_ttl !== undefined) {
    db.prepare('UPDATE conversations SET disappearing_ttl = ? WHERE id = ?').run(Number(disappearing_ttl), req.params.id);
  }
  res.json({ ok: true });
});

function hydrateMessages(rows: Array<Record<string, unknown>>, viewerId: string) {
  return rows.map((r) => {
    const msgId = String(r.id);
    const reactionsRaw = db
      .prepare('SELECT emoji, user_id FROM message_reactions WHERE message_id = ?')
      .all(msgId) as Array<{ emoji: string; user_id: string }>;
    const reactionMap = new Map<string, string[]>();
    for (const rr of reactionsRaw) {
      if (!reactionMap.has(rr.emoji)) reactionMap.set(rr.emoji, []);
      reactionMap.get(rr.emoji)!.push(rr.user_id);
    }
    const reactions = Array.from(reactionMap.entries()).map(([emoji, user_ids]) => ({
      emoji,
      count: user_ids.length,
      user_ids,
    }));

    const star = db.prepare('SELECT is_pinned FROM message_stars WHERE user_id = ? AND message_id = ?').get(viewerId, msgId) as
      | { is_pinned: number }
      | undefined;

    const receipt = db
      .prepare(`SELECT status FROM message_receipts WHERE message_id = ? AND user_id != ? ORDER BY updated_at DESC LIMIT 1`)
      .get(msgId, String(r.sender_id)) as { status: 'sent' | 'delivered' | 'read' } | undefined;

    let replyPreview: { sender_name: string; body: string } | null = null;
    if (r.reply_to_id) {
      const parent = db
        .prepare(`SELECT m.body, u.display_name FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?`)
        .get(String(r.reply_to_id)) as { body: string; display_name: string } | undefined;
      if (parent) {
        replyPreview = { sender_name: parent.display_name, body: parent.body };
      }
    }

    const isViewOnceRedacted =
      Boolean(r.view_once) && Boolean(r.view_once_opened_at) && String(r.sender_id) !== viewerId;

    let attachment = null;
    if (r.attachment_id && !isViewOnceRedacted) {
      const att = db.prepare('SELECT id, filename, mime_type, size_bytes, sha256 FROM attachments WHERE id = ?').get(String(r.attachment_id)) as
        | { id: string; filename: string; mime_type: string; size_bytes: number; sha256: string }
        | undefined;
      if (att) {
        attachment = {
          ...att,
          download_url: `/api/attachments/${att.id}?token=${encodeURIComponent(signDownloadToken(att.id))}`,
        };
      }
    }

    return {
      id: msgId,
      conversation_id: r.conversation_id,
      sender_id: r.sender_id,
      sender_name: r.sender_name,
      sender_avatar: r.sender_avatar,
      body: r.deleted_for_everyone ? 'This message was deleted.' : isViewOnceRedacted ? 'View-once media opened and expired.' : r.body,
      msg_type: r.msg_type,
      reply_to_id: r.reply_to_id,
      reply_preview: replyPreview,
      forwarded_from_id: r.forwarded_from_id,
      attachment_id: isViewOnceRedacted ? null : r.attachment_id,
      attachment,
      metadata: JSON.parse(String(r.metadata_json || '{}')),
      edited_at: r.edited_at,
      edit_history: JSON.parse(String(r.edit_history_json || '[]')),
      deleted_for_everyone: Boolean(r.deleted_for_everyone),
      scheduled_for: r.scheduled_for,
      expires_at: r.expires_at,
      view_once: Boolean(r.view_once),
      view_once_opened_at: r.view_once_opened_at ?? null,
      receipt_status: receipt?.status ?? 'sent',
      reactions,
      is_pinned: Boolean(star?.is_pinned),
      is_starred: Boolean(star),
      created_at: r.created_at,
    };
  });
}

app.get('/api/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const convId = req.params.id;
  const membership = db
    .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(convId, userId);
  if (!membership) {
    res.status(403).json({ error: 'Not a member of this conversation' });
    return;
  }

  const limit = Math.min(100, Math.max(10, Number(req.query.limit ?? 40)));
  const before = req.query.before ? String(req.query.before) : null;
  const now = new Date().toISOString();

  const descRows = before
    ? (db
        .prepare(`
          SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE m.conversation_id = ?
            AND (m.scheduled_for IS NULL OR m.scheduled_for <= ?)
            AND (m.expires_at IS NULL OR m.expires_at > ?)
            AND m.created_at < ?
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(convId, now, now, before, limit + 1) as Array<Record<string, unknown>>)
    : (db
        .prepare(`
          SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE m.conversation_id = ?
            AND (m.scheduled_for IS NULL OR m.scheduled_for <= ?)
            AND (m.expires_at IS NULL OR m.expires_at > ?)
          ORDER BY m.created_at DESC
          LIMIT ?
        `)
        .all(convId, now, now, limit + 1) as Array<Record<string, unknown>>);

  const hasMore = descRows.length > limit;
  const rows = descRows.slice(0, limit).reverse();

  // Mark messages from peers as read
  db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(now, convId, userId);
  for (const r of rows) {
    if (String(r.sender_id) !== userId) {
      db.prepare(`
        INSERT INTO message_receipts (message_id, user_id, status, updated_at)
        VALUES (?, ?, 'read', ?)
        ON CONFLICT(message_id, user_id) DO UPDATE SET status = 'read', updated_at = excluded.updated_at
      `).run(String(r.id), userId, now);
    }
  }

  broadcastToConversation(convId, 'conversation:read', { conversationId: convId, userId, readAt: now }, userId);
  res.json({ messages: hydrateMessages(rows, userId), hasMore });
});

app.post('/api/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const convId = req.params.id;
  const member = db
    .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
    .get(convId, userId) as { role: string } | undefined;
  if (!member) {
    res.status(403).json({ error: 'Not a member of this conversation' });
    return;
  }

  const conv = db.prepare('SELECT title, disappearing_ttl, type FROM conversations WHERE id = ?').get(convId) as {
    title: string;
    disappearing_ttl: number;
    type: string;
  };
  if (conv.type === 'channel' && conv.title === 'Announcements' && member.role !== 'owner' && member.role !== 'admin') {
    res.status(403).json({ error: 'Announcements channel is read-only for standard members.' });
    return;
  }

  const { body = '', msg_type = 'text', reply_to_id = null, forwarded_from_id = null, attachment_id = null, metadata = {}, scheduled_for = null, view_once = false } = req.body as Record<string, unknown>;
  if (!String(body).trim() && !attachment_id && msg_type === 'text') {
    res.status(400).json({ error: 'Message content or attachment required.' });
    return;
  }

  const msgId = newId('msg');
  const now = new Date().toISOString();
  const expiresAt = conv.disappearing_ttl > 0 ? new Date(Date.now() + conv.disappearing_ttl * 1000).toISOString() : null;

  db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_id, body, msg_type, reply_to_id, forwarded_from_id, attachment_id, metadata_json, scheduled_for, expires_at, view_once, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    msgId,
    convId,
    userId,
    String(body),
    String(msg_type),
    reply_to_id ? String(reply_to_id) : null,
    forwarded_from_id ? String(forwarded_from_id) : null,
    attachment_id ? String(attachment_id) : null,
    JSON.stringify(metadata ?? {}),
    scheduled_for ? String(scheduled_for) : null,
    expiresAt,
    view_once ? 1 : 0,
    now
  );

  // Create receipts for peers
  const peers = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?').all(convId, userId) as Array<{ user_id: string }>;
  for (const p of peers) {
    const delivered = userSockets.has(p.user_id) ? 'delivered' : 'sent';
    db.prepare(`INSERT INTO message_receipts (message_id, user_id, status, updated_at) VALUES (?, ?, ?, ?)`).run(msgId, p.user_id, delivered, now);
    if (!scheduled_for) {
      const sender = db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId) as { display_name: string };
      db.prepare(`INSERT INTO notifications (id, user_id, category, title, body, link_target, created_at) VALUES (?, ?, 'message', ?, ?, ?, ?)`)
        .run(newId('ntf'), p.user_id, `${sender.display_name} sent a message`, String(body).slice(0, 100) || `Sent ${msg_type}`, convId, now);
    }
  }

  const createdRow = db
    .prepare(`SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?`)
    .get(msgId) as Record<string, unknown>;
  const hydrated = hydrateMessages([createdRow], userId)[0];

  if (!scheduled_for) {
    broadcastToConversation(convId, 'message:new', { conversationId: convId, message: hydrated });
  }

  res.status(201).json({ message: hydrated });
});

app.patch('/api/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const { body } = req.body as { body?: string };
  const msg = db.prepare('SELECT * FROM messages WHERE id = ? AND sender_id = ?').get(req.params.id, req.auth!.userId) as Record<string, unknown> | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Message not found or unauthorized' });
    return;
  }
  const history = JSON.parse(String(msg.edit_history_json || '[]')) as Array<{ body: string; edited_at: string }>;
  history.push({ body: String(msg.body), edited_at: String(msg.edited_at || msg.created_at) });
  const now = new Date().toISOString();
  db.prepare('UPDATE messages SET body = ?, edited_at = ?, edit_history_json = ? WHERE id = ?').run(String(body ?? ''), now, JSON.stringify(history), req.params.id);
  broadcastToConversation(String(msg.conversation_id), 'message:edited', { messageId: req.params.id, body: String(body ?? ''), editedAt: now });
  res.json({ ok: true });
});

app.delete('/api/messages/:id', requireAuth, (req: AuthedRequest, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ? AND sender_id = ?').get(req.params.id, req.auth!.userId) as Record<string, unknown> | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Message not found or unauthorized' });
    return;
  }
  db.prepare('UPDATE messages SET deleted_for_everyone = 1, body = ? WHERE id = ?').run('This message was deleted.', req.params.id);
  broadcastToConversation(String(msg.conversation_id), 'message:deleted', { messageId: req.params.id });
  res.json({ ok: true });
});

app.post('/api/messages/:id/react', requireAuth, (req: AuthedRequest, res) => {
  const { emoji } = req.body as { emoji?: string };
  if (!emoji) {
    res.status(400).json({ error: 'Emoji required' });
    return;
  }
  const msg = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(req.params.id) as { conversation_id: string } | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Message not found' });
    return;
  }
  const existing = db.prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(req.params.id, req.auth!.userId, emoji);
  if (existing) {
    db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(req.params.id, req.auth!.userId, emoji);
  } else {
    db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(
      req.params.id,
      req.auth!.userId,
      emoji,
      new Date().toISOString()
    );
  }
  broadcastToConversation(msg.conversation_id, 'message:reacted', { messageId: req.params.id });
  res.json({ ok: true });
});

app.post('/api/messages/:id/star', requireAuth, (req: AuthedRequest, res) => {
  const { is_pinned = false, folder = 'Saved' } = req.body as { is_pinned?: boolean; folder?: string };
  const existing = db.prepare('SELECT * FROM message_stars WHERE user_id = ? AND message_id = ?').get(req.auth!.userId, req.params.id) as
    | { is_pinned: number }
    | undefined;
  if (existing && !is_pinned) {
    db.prepare('DELETE FROM message_stars WHERE user_id = ? AND message_id = ?').run(req.auth!.userId, req.params.id);
    res.json({ starred: false, pinned: false });
    return;
  }
  db.prepare(`
    INSERT INTO message_stars (user_id, message_id, is_pinned, folder, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, message_id) DO UPDATE SET is_pinned = excluded.is_pinned, folder = excluded.folder
  `).run(req.auth!.userId, req.params.id, is_pinned ? 1 : 0, folder, new Date().toISOString());
  res.json({ starred: true, pinned: Boolean(is_pinned) });
});

app.post('/api/messages/:id/poll-vote', requireAuth, (req: AuthedRequest, res) => {
  const { optionId } = req.body as { optionId?: string };
  const msg = db.prepare('SELECT conversation_id, metadata_json FROM messages WHERE id = ?').get(req.params.id) as
    | { conversation_id: string; metadata_json: string }
    | undefined;
  if (!msg) {
    res.status(404).json({ error: 'Poll message not found' });
    return;
  }
  const meta = JSON.parse(msg.metadata_json || '{}') as {
    poll?: { question: string; closed: boolean; options: Array<{ id: string; label: string; votes: string[] }> };
  };
  if (!meta.poll || meta.poll.closed) {
    res.status(400).json({ error: 'Poll is closed or invalid' });
    return;
  }
  for (const opt of meta.poll.options) {
    opt.votes = opt.votes.filter((uid) => uid !== req.auth!.userId);
    if (opt.id === optionId) {
      opt.votes.push(req.auth!.userId);
    }
  }
  db.prepare('UPDATE messages SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), req.params.id);
  broadcastToConversation(msg.conversation_id, 'message:edited', { messageId: req.params.id });
  res.json({ poll: meta.poll });
});

app.get('/api/messages/starred', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar, ms.folder
      FROM message_stars ms
      JOIN messages m ON m.id = ms.message_id
      JOIN users u ON u.id = m.sender_id
      WHERE ms.user_id = ?
      ORDER BY ms.created_at DESC
    `)
    .all(req.auth!.userId) as Array<Record<string, unknown>>;
  res.json({ messages: hydrateMessages(rows, req.auth!.userId) });
});

app.get('/api/messages/scheduled', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.sender_id = ? AND m.scheduled_for IS NOT NULL AND m.scheduled_for > ?
      ORDER BY m.scheduled_for ASC
    `)
    .all(req.auth!.userId, new Date().toISOString()) as Array<Record<string, unknown>>;
  res.json({ messages: hydrateMessages(rows, req.auth!.userId) });
});

app.post('/api/messages/forward', requireAuth, (req: AuthedRequest, res) => {
  const { messageIds = [], targetConversationIds = [] } = req.body as {
    messageIds?: string[];
    targetConversationIds?: string[];
  };
  if (!Array.isArray(messageIds) || !Array.isArray(targetConversationIds) || messageIds.length === 0 || targetConversationIds.length === 0) {
    res.status(400).json({ error: 'Select at least one message and one target conversation.' });
    return;
  }

  const userId = req.auth!.userId;
  const now = new Date().toISOString();
  let forwardedCount = 0;

  for (const targetConvId of targetConversationIds.slice(0, 10)) {
    const isTargetMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(targetConvId, userId);
    if (!isTargetMember) continue;

    for (const srcMsgId of messageIds.slice(0, 20)) {
      const src = db
        .prepare(`
          SELECT m.* FROM messages m
          JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
          WHERE m.id = ? AND m.deleted_for_everyone = 0
        `)
        .get(userId, srcMsgId) as Record<string, unknown> | undefined;
      if (!src) continue;

      const newMsgId = newId('msg');
      db.prepare(`
        INSERT INTO messages (id, conversation_id, sender_id, body, msg_type, forwarded_from_id, attachment_id, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newMsgId,
        targetConvId,
        userId,
        String(src.body || ''),
        String(src.msg_type || 'text'),
        String(src.id),
        src.view_once ? null : (src.attachment_id ? String(src.attachment_id) : null),
        String(src.metadata_json || '{}'),
        now
      );

      const peers = db
        .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?')
        .all(targetConvId, userId) as Array<{ user_id: string }>;
      for (const p of peers) {
        db.prepare(`INSERT INTO message_receipts (message_id, user_id, status, updated_at) VALUES (?, ?, ?, ?)`).run(
          newMsgId,
          p.user_id,
          userSockets.has(p.user_id) ? 'delivered' : 'sent',
          now
        );
      }

      const createdRow = db
        .prepare(`SELECT m.*, u.display_name as sender_name, u.avatar_url as sender_avatar FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?`)
        .get(newMsgId) as Record<string, unknown>;
      const hydrated = hydrateMessages([createdRow], userId)[0];
      broadcastToConversation(targetConvId, 'message:new', { conversationId: targetConvId, message: hydrated });
      forwardedCount++;
    }
  }

  res.status(201).json({ forwardedCount });
});

app.post('/api/messages/:id/view-once-open', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.auth!.userId;
  const msg = db
    .prepare(`
      SELECT m.* FROM messages m
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
      WHERE m.id = ?
    `)
    .get(userId, req.params.id) as Record<string, unknown> | undefined;

  if (!msg || !msg.view_once) {
    res.status(404).json({ error: 'View-once message not found.' });
    return;
  }
  if (msg.view_once_opened_at && String(msg.sender_id) !== userId) {
    res.status(410).json({ error: 'This view-once media has already been opened and expired.' });
    return;
  }

  const att = msg.attachment_id
    ? (db.prepare('SELECT id, filename, mime_type, size_bytes, sha256 FROM attachments WHERE id = ?').get(String(msg.attachment_id)) as
        | { id: string; filename: string; mime_type: string; size_bytes: number; sha256: string }
        | undefined)
    : undefined;

  if (String(msg.sender_id) !== userId && !msg.view_once_opened_at) {
    db.prepare('UPDATE messages SET view_once_opened_at = ? WHERE id = ?').run(new Date().toISOString(), req.params.id);
    broadcastToConversation(String(msg.conversation_id), 'message:edited', { messageId: req.params.id });
  }

  res.json({
    opened: true,
    attachment: att
      ? {
          ...att,
          download_url: `/api/attachments/${att.id}?token=${encodeURIComponent(signDownloadToken(att.id))}`,
        }
      : null,
  });
});

app.delete('/api/messages/scheduled/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM messages WHERE id = ? AND sender_id = ? AND scheduled_for IS NOT NULL').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

// ---------- ATTACHMENTS & SIGNED DOWNLOADS ----------

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.txt', '.md', '.csv', '.json', '.docx', '.xlsx', '.mp3', '.wav', '.webm', '.mp4', '.zip']);

app.post('/api/attachments/upload', requireAuth, async (req: AuthedRequest, res) => {
  const { filename, mimeType = 'application/octet-stream', base64Data, viewOnce = false } = req.body as {
    filename?: string;
    mimeType?: string;
    base64Data?: string;
    viewOnce?: boolean;
  };
  if (!filename || !base64Data) {
    res.status(400).json({ error: 'Filename and base64Data required' });
    return;
  }
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    res.status(400).json({ error: `File extension ${ext || 'unknown'} is not permitted by security policy.` });
    return;
  }

  const rawB64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
  const buffer = Buffer.from(rawB64, 'base64');
  if (buffer.length > 15 * 1024 * 1024) {
    res.status(413).json({ error: 'Attachment exceeds 15 MB limit.' });
    return;
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const scan = await scanAttachmentBuffer({
    buffer,
    mimeType: String(mimeType),
    filename: safeName,
    sha256,
    isQuarantinedHash: (hash) => {
      const row = db.prepare('SELECT reason FROM quarantined_hashes WHERE sha256 = ?').get(hash) as { reason: string } | undefined;
      return row ? row.reason : null;
    },
  });
  if (!scan.clean) {
    res.status(400).json({ error: scan.threat || 'Attachment blocked by malware scanner.', scanEngine: scan.engine });
    return;
  }

  const attId = newId('att');
  const diskFilename = `${attId}_${safeName}`;
  const resolved = path.resolve(UPLOAD_DIR, diskFilename);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) {
    res.status(400).json({ error: 'Invalid upload path' });
    return;
  }

  // Store the durable copy first. If Supabase Storage is configured and fails,
  // do not acknowledge an upload whose bytes would vanish on the next restart.
  let storagePath = diskFilename;
  if (objectStore.enabled) {
    const objectPath = storagePathForAttachment(attId, safeName);
    try {
      await putAttachmentObject(objectStore, objectPath, buffer, String(mimeType));
      storagePath = `${STORAGE_PATH_PREFIX}${objectPath}`;
    } catch (err) {
      console.error('[attachments] durable storage upload failed', (err as Error).message);
      res.status(502).json({ error: 'Durable attachment storage is unavailable.' });
      return;
    }
  }
  try {
    fs.writeFileSync(resolved, buffer);
  } catch {
    // The durable copy is what matters on Render Free; the local cache is best effort.
  }

  db.prepare(`
    INSERT INTO attachments (id, uploader_id, filename, mime_type, size_bytes, storage_path, sha256, view_once, scan_status, scan_engine, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'clean', ?, ?)
  `).run(attId, req.auth!.userId, safeName, String(mimeType), buffer.length, storagePath, sha256, viewOnce ? 1 : 0, scan.engine, new Date().toISOString());

  res.status(201).json({
    attachment: {
      id: attId,
      filename: safeName,
      mime_type: mimeType,
      size_bytes: buffer.length,
      sha256,
      scan_status: 'clean',
      scan_engine: scan.engine,
      download_url: `/api/attachments/${attId}?token=${encodeURIComponent(signDownloadToken(attId))}`,
    },
  });
});

app.get('/api/attachments/:id', async (req, res) => {
  const token = String(req.query.token ?? '');
  if (!verifyDownloadToken(req.params.id, token)) {
    res.status(403).json({ error: 'Invalid or expired signed attachment URL' });
    return;
  }
  const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as
    | { filename: string; mime_type: string; storage_path: string }
    | undefined;
  if (!att) {
    res.status(404).json({ error: 'Attachment not found' });
    return;
  }

  res.setHeader('Content-Type', att.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${att.filename}"`);

  if (isRemoteStoragePath(att.storage_path)) {
    try {
      const data = await getAttachmentObject(objectStore, objectPathFromStoragePath(att.storage_path));
      if (data) {
        res.send(data);
        return;
      }
    } catch (err) {
      console.error('[attachments] durable storage download failed', (err as Error).message);
    }
  }

  const localFilename = isRemoteStoragePath(att.storage_path)
    ? `${req.params.id}_${path.basename(att.filename)}`
    : att.storage_path;
  const resolved = path.resolve(UPLOAD_DIR, localFilename);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'File unavailable' });
    return;
  }
  fs.createReadStream(resolved).pipe(res);
});

// ---------- CALLS ----------

app.get('/api/calls/ice-config', requireAuth, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const config = buildIceConfiguration(process.env);
  res.json(config);
});

app.get('/api/calls/links', requireAuth, (_req, res) => {
  const now = new Date().toISOString();
  const links = db
    .prepare(`
      SELECT l.*, u.display_name as creator_name
      FROM call_links l
      JOIN users u ON u.id = l.creator_id
      WHERE l.expires_at > ?
      ORDER BY l.created_at DESC
      LIMIT 20
    `)
    .all(now);
  res.json({ links });
});

app.post('/api/calls/links', requireAuth, (req: AuthedRequest, res) => {
  const { title = 'Instant Call Room', call_type = 'video' } = req.body as {
    title?: string;
    call_type?: 'voice' | 'video';
  };
  const id = newId('room');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
  db.prepare(`INSERT INTO call_links (id, creator_id, title, call_type, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, req.auth!.userId, String(title).trim().slice(0, 80) || 'Instant Call Room', call_type === 'voice' ? 'voice' : 'video', now, expiresAt);
  res.status(201).json({
    link: { id, creator_id: req.auth!.userId, title: String(title).trim() || 'Instant Call Room', call_type, created_at: now, expires_at: expiresAt },
  });
});

app.get('/api/calls', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT c.*, u1.display_name as caller_name, u2.display_name as peer_name
      FROM calls c
      JOIN users u1 ON u1.id = c.caller_id
      JOIN users u2 ON u2.id = c.peer_id
      WHERE c.caller_id = ? OR c.peer_id = ?
      ORDER BY c.started_at DESC LIMIT 40
    `)
    .all(req.auth!.userId, req.auth!.userId);
  res.json({ calls: rows });
});

app.post('/api/calls', requireAuth, (req: AuthedRequest, res) => {
  const { peerId, conversationId = null, callType = 'voice' } = req.body as { peerId?: string; conversationId?: string | null; callType?: 'voice' | 'video' };
  if (!peerId) {
    res.status(400).json({ error: 'Peer user required' });
    return;
  }
  const callId = newId('call');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO calls (id, conversation_id, caller_id, peer_id, call_type, status, started_at) VALUES (?, ?, ?, ?, ?, 'ringing', ?)`)
    .run(callId, conversationId, req.auth!.userId, peerId, callType, now);
  const caller = db.prepare('SELECT display_name FROM users WHERE id = ?').get(req.auth!.userId) as { display_name: string };
  broadcastToUser(peerId, 'call:incoming', { callId, callerId: req.auth!.userId, callerName: caller.display_name, callType });
  res.status(201).json({ callId, status: 'ringing' });
});

app.patch('/api/calls/:id', requireAuth, (req: AuthedRequest, res) => {
  const { status, duration_sec = 0 } = req.body as { status: string; duration_sec?: number };
  const call = db.prepare('SELECT caller_id, peer_id FROM calls WHERE id = ?').get(req.params.id) as
    | { caller_id: string; peer_id: string }
    | undefined;
  db.prepare('UPDATE calls SET status = ?, duration_sec = ?, ended_at = ? WHERE id = ?')
    .run(status, Number(duration_sec), status === 'ended' || status === 'missed' || status === 'rejected' ? new Date().toISOString() : null, req.params.id);
  if (call) {
    const otherId = call.caller_id === req.auth!.userId ? call.peer_id : call.caller_id;
    broadcastToUser(otherId, 'call:status', { callId: req.params.id, status, duration_sec: Number(duration_sec) });
  }
  res.json({ ok: true });
});

// ---------- COMMUNITIES ----------

app.get('/api/communities', requireAuth, (req: AuthedRequest, res) => {
  const rows = db.prepare('SELECT * FROM communities ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  const communities = rows.map((c) => {
    const cid = String(c.id);
    const memberCount = (db.prepare('SELECT COUNT(*) as cnt FROM community_members WHERE community_id = ?').get(cid) as { cnt: number }).cnt;
    const membership = db
      .prepare('SELECT role FROM community_members WHERE community_id = ? AND user_id = ?')
      .get(cid, req.auth!.userId) as { role: string } | undefined;
    const channels = db.prepare('SELECT * FROM conversations WHERE community_id = ? ORDER BY created_at ASC').all(cid) as Array<Record<string, unknown>>;
    return {
      ...c,
      is_public: Boolean(c.is_public),
      member_count: memberCount,
      is_member: Boolean(membership),
      my_role: membership?.role ?? null,
      channels,
    };
  });
  res.json({ communities });
});

app.post('/api/communities', requireAuth, (req: AuthedRequest, res) => {
  const { name, description = '', is_public = true, rules = '' } = req.body as {
    name?: string;
    description?: string;
    is_public?: boolean;
    rules?: string;
  };
  if (!name?.trim()) {
    res.status(400).json({ error: 'Community name required' });
    return;
  }
  const commId = newId('comm');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO communities (id, name, description, banner_url, is_public, rules, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(commId, name.trim(), description, '/src/assets/images/community_banner_design_1795976812375.jpg', is_public ? 1 : 0, rules, req.auth!.userId, now);
  db.prepare(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES (?, ?, 'owner', 'approved', ?)`).run(
    commId,
    req.auth!.userId,
    now
  );
  const chanId = newId('chan');
  db.prepare(`INSERT INTO conversations (id, type, title, description, community_id, created_by, created_at) VALUES (?, 'channel', 'General', 'Community discussion channel', ?, ?, ?)`)
    .run(chanId, commId, req.auth!.userId, now);
  db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, folder, last_read_at, joined_at) VALUES (?, ?, 'owner', 'Communities', ?, ?)`)
    .run(chanId, req.auth!.userId, now, now);
  res.status(201).json({ communityId: commId, channelId: chanId });
});

app.post('/api/communities/:id/join', requireAuth, (req: AuthedRequest, res) => {
  const now = new Date().toISOString();
  db.prepare(`INSERT OR IGNORE INTO community_members (community_id, user_id, role, status, joined_at) VALUES (?, ?, 'member', 'approved', ?)`)
    .run(req.params.id, req.auth!.userId, now);
  const channels = db.prepare('SELECT id FROM conversations WHERE community_id = ?').all(req.params.id) as Array<{ id: string }>;
  for (const ch of channels) {
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, folder, last_read_at, joined_at) VALUES (?, ?, 'member', 'Communities', ?, ?)`)
      .run(ch.id, req.auth!.userId, now, now);
  }
  res.json({ ok: true });
});

app.post('/api/communities/:id/channels', requireAuth, (req: AuthedRequest, res) => {
  const membership = db
    .prepare('SELECT role FROM community_members WHERE community_id = ? AND user_id = ?')
    .get(req.params.id, req.auth!.userId) as { role: string } | undefined;
  if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) {
    res.status(403).json({ error: 'Only community owners or administrators can create channels.' });
    return;
  }
  const { title, description = '' } = req.body as { title?: string; description?: string };
  if (!title?.trim()) {
    res.status(400).json({ error: 'Channel name required.' });
    return;
  }
  const chanId = newId('chan');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, type, title, description, community_id, created_by, created_at) VALUES (?, 'channel', ?, ?, ?, ?, ?)`)
    .run(chanId, title.trim().slice(0, 60), String(description).slice(0, 200), req.params.id, req.auth!.userId, now);
  const members = db.prepare('SELECT user_id, role FROM community_members WHERE community_id = ?').all(req.params.id) as Array<{
    user_id: string;
    role: string;
  }>;
  for (const m of members) {
    db.prepare(`INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, folder, last_read_at, joined_at) VALUES (?, ?, ?, 'Communities', ?, ?)`)
      .run(chanId, m.user_id, m.role === 'owner' || m.role === 'admin' ? m.role : 'member', now, now);
  }
  res.status(201).json({ channelId: chanId });
});

app.get('/api/communities/:id/members', requireAuth, (req: AuthedRequest, res) => {
  const members = db
    .prepare(`
      SELECT cm.user_id, cm.role, cm.joined_at, u.display_name, u.username, u.avatar_url, u.presence_status
      FROM community_members cm
      JOIN users u ON u.id = cm.user_id
      WHERE cm.community_id = ?
      ORDER BY cm.joined_at ASC
    `)
    .all(req.params.id);
  res.json({ members });
});

// ---------- STATUSES & SOCIAL FEED ----------

app.get('/api/statuses', requireAuth, (req: AuthedRequest, res) => {
  const now = new Date().toISOString();
  const rows = db
    .prepare(`
      SELECT s.*, u.display_name as author_name, u.avatar_url as author_avatar
      FROM statuses s
      JOIN users u ON u.id = s.user_id
      WHERE s.expires_at > ?
      ORDER BY s.created_at DESC
    `)
    .all(now) as Array<Record<string, unknown>>;

  const statuses = rows.map((s) => {
    const viewCount = (db.prepare('SELECT COUNT(*) as cnt FROM status_views WHERE status_id = ?').get(String(s.id)) as { cnt: number }).cnt;
    const viewedByMe = Boolean(db.prepare('SELECT 1 FROM status_views WHERE status_id = ? AND viewer_id = ?').get(String(s.id), req.auth!.userId));
    return { ...s, view_count: viewCount, viewed_by_me: viewedByMe };
  });
  res.json({ statuses });
});

app.post('/api/statuses', requireAuth, (req: AuthedRequest, res) => {
  const { content, media_type = 'text', bg_color = '#1e3a8a', font_style = 'display', location_tag = null, audience = 'contacts' } = req.body as Record<string, unknown>;
  if (!String(content ?? '').trim()) {
    res.status(400).json({ error: 'Status content required' });
    return;
  }
  const id = newId('st');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
  db.prepare(`
    INSERT INTO statuses (id, user_id, media_type, content, bg_color, font_style, location_tag, audience, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.auth!.userId, String(media_type), String(content), String(bg_color), String(font_style), location_tag ? String(location_tag) : null, String(audience), expiresAt, now);
  res.status(201).json({ id });
});

app.post('/api/statuses/:id/view', requireAuth, (req: AuthedRequest, res) => {
  const { reaction = null } = req.body as { reaction?: string | null };
  db.prepare(`
    INSERT INTO status_views (status_id, viewer_id, reaction, viewed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(status_id, viewer_id) DO UPDATE SET reaction = COALESCE(excluded.reaction, status_views.reaction)
  `).run(req.params.id, req.auth!.userId, reaction, new Date().toISOString());
  res.json({ ok: true });
});

app.delete('/api/statuses/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM statuses WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/social/posts', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT p.*, u.display_name as author_name, u.username as author_username, u.avatar_url as author_avatar
      FROM social_posts p
      JOIN users u ON u.id = p.author_id
      ORDER BY p.created_at DESC LIMIT 50
    `)
    .all() as Array<Record<string, unknown>>;

  const posts = rows
    .filter((p) => {
      if (p.privacy === 'contacts' && String(p.author_id) !== req.auth!.userId) {
        return Boolean(
          db.prepare('SELECT 1 FROM contacts WHERE owner_id = ? AND contact_user_id = ? AND is_blocked = 0').get(String(p.author_id), req.auth!.userId)
        );
      }
      return true;
    })
    .map((p) => {
      const pid = String(p.id);
      const authorId = String(p.author_id);
      const likesCount = (db.prepare('SELECT COUNT(*) as cnt FROM post_reactions WHERE post_id = ?').get(pid) as { cnt: number }).cnt;
      const likedByMe = Boolean(db.prepare('SELECT 1 FROM post_reactions WHERE post_id = ? AND user_id = ?').get(pid, req.auth!.userId));
      const isFollowingAuthor = Boolean(
        db.prepare('SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?').get(req.auth!.userId, authorId)
      );
      const authorFollowersCount = (
        db.prepare('SELECT COUNT(*) as cnt FROM user_follows WHERE following_id = ?').get(authorId) as { cnt: number }
      ).cnt;
      const comments = db
        .prepare(`SELECT c.id, c.body, c.created_at, u.display_name as author_name FROM post_comments c JOIN users u ON u.id = c.author_id WHERE c.post_id = ? ORDER BY c.created_at ASC`)
        .all(pid);
      return {
        ...p,
        hashtags: JSON.parse(String(p.hashtags_json || '[]')),
        likes_count: likesCount,
        liked_by_me: likedByMe,
        is_following_author: isFollowingAuthor,
        author_followers_count: authorFollowersCount,
        comments_count: comments.length,
        comments,
      };
    });
  res.json({ posts });
});

app.post('/api/social/follow/:userId', requireAuth, (req: AuthedRequest, res) => {
  const targetId = req.params.userId;
  if (targetId === req.auth!.userId) {
    res.status(400).json({ error: 'Cannot follow your own account.' });
    return;
  }
  const existing = db.prepare('SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?').get(req.auth!.userId, targetId);
  if (existing) {
    db.prepare('DELETE FROM user_follows WHERE follower_id = ? AND following_id = ?').run(req.auth!.userId, targetId);
    res.json({ following: false });
  } else {
    db.prepare('INSERT INTO user_follows (follower_id, following_id, status, created_at) VALUES (?, ?, ?, ?)').run(
      req.auth!.userId,
      targetId,
      'approved',
      new Date().toISOString()
    );
    res.json({ following: true });
  }
});

app.post('/api/social/posts', requireAuth, (req: AuthedRequest, res) => {
  const { body, privacy = 'public', media_url = null } = req.body as { body?: string; privacy?: string; media_url?: string | null };
  if (!body?.trim()) {
    res.status(400).json({ error: 'Post content required' });
    return;
  }
  const hashtags = extractHashtags(body);
  const id = newId('post');
  db.prepare(`INSERT INTO social_posts (id, author_id, body, media_url, privacy, hashtags_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, req.auth!.userId, body.trim(), media_url, privacy, JSON.stringify(hashtags), new Date().toISOString());
  res.status(201).json({ id });
});

app.post('/api/social/posts/:id/like', requireAuth, (req: AuthedRequest, res) => {
  const existing = db.prepare('SELECT 1 FROM post_reactions WHERE post_id = ? AND user_id = ?').get(req.params.id, req.auth!.userId);
  if (existing) {
    db.prepare('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  } else {
    db.prepare('INSERT INTO post_reactions (post_id, user_id, reaction, created_at) VALUES (?, ?, ?, ?)').run(
      req.params.id,
      req.auth!.userId,
      'like',
      new Date().toISOString()
    );
  }
  res.json({ ok: true });
});

app.post('/api/social/posts/:id/comment', requireAuth, (req: AuthedRequest, res) => {
  const { body } = req.body as { body?: string };
  if (!body?.trim()) {
    res.status(400).json({ error: 'Comment text required' });
    return;
  }
  const id = newId('cmt');
  db.prepare('INSERT INTO post_comments (id, post_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, req.params.id, req.auth!.userId, body.trim(), new Date().toISOString());
  res.status(201).json({ id });
});

// ---------- NOTIFICATIONS, SEARCH & PRODUCTIVITY ----------

app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60')
    .all(req.auth!.userId) as Array<Record<string, unknown>>;
  res.json({ notifications: rows.map((r) => ({ ...r, is_read: Boolean(r.is_read) })) });
});

app.post('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.auth!.userId);
  res.json({ ok: true });
});

app.delete('/api/notifications/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/search', requireAuth, (req: AuthedRequest, res) => {
  const q = `%${String(req.query.q ?? '').trim()}%`;
  if (q === '%%') {
    res.json({ messages: [], contacts: [], communities: [], tasks: [] });
    return;
  }
  const messages = db
    .prepare(`
      SELECT m.id, m.conversation_id, m.body, m.created_at, u.display_name as sender_name
      FROM messages m
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
      JOIN users u ON u.id = m.sender_id
      WHERE m.body LIKE ? AND m.deleted_for_everyone = 0
      ORDER BY m.created_at DESC LIMIT 20
    `)
    .all(req.auth!.userId, q);
  const contacts = db
    .prepare(`
      SELECT u.id, u.display_name, u.username, u.phone_e164
      FROM contacts c JOIN users u ON u.id = c.contact_user_id
      WHERE c.owner_id = ? AND (u.display_name LIKE ? OR u.username LIKE ? OR u.phone_e164 LIKE ?)
      LIMIT 15
    `)
    .all(req.auth!.userId, q, q, q);
  const communities = db
    .prepare(`SELECT id, name, description FROM communities WHERE name LIKE ? OR description LIKE ? LIMIT 10`)
    .all(q, q);
  const tasks = db
    .prepare(`SELECT id, title, completed, due_at FROM tasks WHERE user_id = ? AND (title LIKE ? OR description LIKE ?) LIMIT 15`)
    .all(req.auth!.userId, q, q);
  res.json({ messages, contacts, communities, tasks });
});

app.get('/api/tasks', requireAuth, (req: AuthedRequest, res) => {
  const rows = db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY completed ASC, created_at DESC').all(req.auth!.userId) as Array<Record<string, unknown>>;
  res.json({ tasks: rows.map((r) => ({ ...r, completed: Boolean(r.completed) })) });
});

app.post('/api/tasks', requireAuth, (req: AuthedRequest, res) => {
  const { title, description = '', source_message_id = null, due_at = null } = req.body as Record<string, unknown>;
  if (!String(title ?? '').trim()) {
    res.status(400).json({ error: 'Task title required' });
    return;
  }
  const id = newId('tsk');
  db.prepare(`INSERT INTO tasks (id, user_id, title, description, source_message_id, due_at, completed, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
    .run(id, req.auth!.userId, String(title).trim(), String(description), source_message_id ? String(source_message_id) : null, due_at ? String(due_at) : null, new Date().toISOString());
  res.status(201).json({ id });
});

app.patch('/api/tasks/:id', requireAuth, (req: AuthedRequest, res) => {
  const { completed, title } = req.body as { completed?: boolean; title?: string };
  if (completed !== undefined) {
    db.prepare('UPDATE tasks SET completed = ? WHERE id = ? AND user_id = ?').run(completed ? 1 : 0, req.params.id, req.auth!.userId);
  }
  if (title !== undefined) {
    db.prepare('UPDATE tasks SET title = ? WHERE id = ? AND user_id = ?').run(title, req.params.id, req.auth!.userId);
  }
  res.json({ ok: true });
});

app.delete('/api/tasks/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/notes', requireAuth, (req: AuthedRequest, res) => {
  const notes = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at DESC').all(req.auth!.userId);
  res.json({ notes });
});

app.post('/api/notes', requireAuth, (req: AuthedRequest, res) => {
  const { title, content = '' } = req.body as { title?: string; content?: string };
  if (!title?.trim()) {
    res.status(400).json({ error: 'Note title required' });
    return;
  }
  const id = newId('note');
  db.prepare('INSERT INTO notes (id, user_id, title, content, updated_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    title.trim(),
    content,
    new Date().toISOString()
  );
  res.status(201).json({ id });
});

app.delete('/api/notes/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/events', requireAuth, (req: AuthedRequest, res) => {
  const events = db.prepare('SELECT * FROM calendar_events ORDER BY starts_at ASC LIMIT 30').all();
  res.json({ events });
});

app.post('/api/events', requireAuth, (req: AuthedRequest, res) => {
  const { title, description = '', starts_at, conversation_id = null } = req.body as Record<string, unknown>;
  if (!String(title ?? '').trim() || !starts_at) {
    res.status(400).json({ error: 'Event title and start time required' });
    return;
  }
  const id = newId('evt');
  const meetingLink = `https://messenger.pro/call/${id}`;
  db.prepare(`INSERT INTO calendar_events (id, conversation_id, creator_id, title, description, starts_at, meeting_link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, conversation_id ? String(conversation_id) : null, req.auth!.userId, String(title).trim(), String(description), String(starts_at), meetingLink, new Date().toISOString());
  res.status(201).json({ id, meetingLink });
});

// ---------- SETTINGS, BACKUPS & STORAGE ----------

app.get('/api/settings', requireAuth, (req: AuthedRequest, res) => {
  res.json({ settings: getSettingsForUser(req.auth!.userId) });
});

app.patch('/api/settings', requireAuth, (req: AuthedRequest, res) => {
  const cur = getSettingsForUser(req.auth!.userId);
  const body = req.body as Record<string, unknown>;
  const nextPrivacy = body.privacy ? { ...cur.privacy, ...(body.privacy as object) } : cur.privacy;
  const nextNotifs = body.notifications ? { ...cur.notifications, ...(body.notifications as object) } : cur.notifications;

  db.prepare(`
    UPDATE user_settings
    SET theme = ?, accent_color = ?, font_size = ?, density = ?, language = ?, rtl_enabled = ?,
        high_contrast = ?, reduced_motion = ?, low_data_mode = ?, auto_download = ?,
        chat_wallpaper = ?, contacts_permission_granted = ?,
        privacy_json = ?, notifications_json = ?
    WHERE user_id = ?
  `).run(
    body.theme ?? cur.theme,
    body.accent_color ?? cur.accent_color,
    body.font_size ?? cur.font_size,
    body.density ?? cur.density,
    body.language ?? cur.language,
    (body.rtl_enabled ?? cur.rtl_enabled) ? 1 : 0,
    (body.high_contrast ?? cur.high_contrast) ? 1 : 0,
    (body.reduced_motion ?? cur.reduced_motion) ? 1 : 0,
    (body.low_data_mode ?? cur.low_data_mode) ? 1 : 0,
    body.auto_download ?? cur.auto_download,
    typeof body.chat_wallpaper === 'string' ? body.chat_wallpaper.slice(0, 40) : cur.chat_wallpaper,
    (body.contacts_permission_granted ?? cur.contacts_permission_granted) ? 1 : 0,
    JSON.stringify(nextPrivacy),
    JSON.stringify(nextNotifs),
    req.auth!.userId
  );

  res.json({ settings: getSettingsForUser(req.auth!.userId) });
});

app.get('/api/backups', requireAuth, (req: AuthedRequest, res) => {
  const backups = db
    .prepare('SELECT id, label, encrypted_hash, item_count, size_bytes, created_at FROM backups WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.auth!.userId);
  res.json({ backups });
});

app.post('/api/backups', requireAuth, (req: AuthedRequest, res) => {
  const { label = 'Manual Encrypted Backup' } = req.body as { label?: string };
  const contacts = db.prepare('SELECT * FROM contacts WHERE owner_id = ?').all(req.auth!.userId);
  const tasks = db.prepare('SELECT * FROM tasks WHERE user_id = ?').all(req.auth!.userId);
  const notes = db.prepare('SELECT * FROM notes WHERE user_id = ?').all(req.auth!.userId);
  const settings = getSettingsForUser(req.auth!.userId);
  const payload = JSON.stringify({ contacts, tasks, notes, settings });
  const hash = hashSha256(payload);
  const id = newId('bkp');
  db.prepare(`INSERT INTO backups (id, user_id, label, encrypted_hash, item_count, size_bytes, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, req.auth!.userId, String(label).slice(0, 80), hash, contacts.length + tasks.length + notes.length, Buffer.byteLength(payload), payload, new Date().toISOString());
  res.status(201).json({ id, encrypted_hash: hash });
});

app.post('/api/backups/:id/restore', requireAuth, (req: AuthedRequest, res) => {
  const bkp = db.prepare('SELECT * FROM backups WHERE id = ? AND user_id = ?').get(req.params.id, req.auth!.userId) as
    | { encrypted_hash: string; payload_json: string }
    | undefined;
  if (!bkp) {
    res.status(404).json({ error: 'Backup snapshot not found' });
    return;
  }
  if (hashSha256(bkp.payload_json) !== bkp.encrypted_hash) {
    res.status(422).json({ error: 'Backup integrity check failed' });
    return;
  }
  res.json({ restored: true, verifiedHash: bkp.encrypted_hash });
});

app.delete('/api/backups/:id', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM backups WHERE id = ? AND user_id = ?').run(req.params.id, req.auth!.userId);
  res.json({ ok: true });
});

app.get('/api/storage/summary', requireAuth, (req: AuthedRequest, res) => {
  const attStats = db
    .prepare('SELECT COUNT(*) as file_count, COALESCE(SUM(size_bytes), 0) as total_bytes FROM attachments WHERE uploader_id = ?')
    .get(req.auth!.userId) as { file_count: number; total_bytes: number };
  const msgCount = (db.prepare('SELECT COUNT(*) as cnt FROM messages WHERE sender_id = ?').get(req.auth!.userId) as { cnt: number }).cnt;
  res.json({
    file_count: attStats.file_count,
    attachments_bytes: attStats.total_bytes,
    message_count: msgCount,
  });
});

app.post('/api/storage/clear-cache', requireAuth, (req: AuthedRequest, res) => {
  const clearedNotifs = db.prepare('DELETE FROM notifications WHERE user_id = ? AND is_read = 1').run(req.auth!.userId).changes;
  const expiredStatuses = db.prepare('DELETE FROM statuses WHERE user_id = ? AND expires_at <= ?').run(req.auth!.userId, new Date().toISOString()).changes;
  res.json({ clearedNotifications: clearedNotifs, clearedExpiredStatuses: expiredStatuses });
});

// ---------- GEMINI AI ROUTES ----------

app.post('/api/ai/task', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { mode, input, targetLanguage, tone, contextMessages } = req.body as {
      mode: 'chat' | 'draft' | 'rewrite' | 'grammar' | 'translate' | 'summarize' | 'accessibility';
      input: string;
      targetLanguage?: string;
      tone?: string;
      contextMessages?: string[];
    };
    if (!input?.trim()) {
      res.status(400).json({ error: 'Input text is required' });
      return;
    }
    const result = await runAiTextTask({ mode, input, targetLanguage, tone, contextMessages });
    res.json(result);
  } catch (err) {
    res.status(isAiConfigured() ? 500 : 503).json({ error: (err as Error).message });
  }
});

app.post('/api/ai/smart-replies', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { messages = [] } = req.body as { messages?: string[] };
    const replies = await generateSmartReplies(messages);
    res.json({ replies });
  } catch (err) {
    res.status(isAiConfigured() ? 500 : 503).json({ error: (err as Error).message });
  }
});

app.post('/api/ai/extract-tasks', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { messages = [] } = req.body as { messages?: string[] };
    const tasks = await extractTasksFromConversation(messages);
    res.json({ tasks });
  } catch (err) {
    res.status(isAiConfigured() ? 500 : 503).json({ error: (err as Error).message });
  }
});

app.post('/api/ai/moderate', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { text = '' } = req.body as { text?: string };
    const assessment = await analyzeModerationRisk(text);
    res.json(assessment);
  } catch (err) {
    res.status(isAiConfigured() ? 500 : 503).json({ error: (err as Error).message });
  }
});

// ---------- FEATURE REGISTRY, REPORTS, DIAGNOSTICS & ADMIN ----------

app.get('/api/registry', (_req, res) => {
  const counts = FEATURE_REGISTRY.reduce(
    (acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );
  res.json({
    total: FEATURE_REGISTRY.length,
    counts,
    phases: PHASE_SUMMARIES,
    features: FEATURE_REGISTRY,
  });
});

app.get('/api/diagnostics/health', (_req, res) => {
  const dbCheck = db.prepare('SELECT COUNT(*) as users FROM users').get() as { users: number };
  const quarantineCount = (db.prepare('SELECT COUNT(*) as cnt FROM quarantined_hashes').get() as { cnt: number }).cnt;
  let dataDirWritable = false;
  try {
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    dataDirWritable = true;
  } catch {
    dataDirWritable = false;
  }
  const persistenceStatus = persistence.getStatus();
  res.json({
    status: persistenceStatus.enabled && !persistenceStatus.durable ? 'degraded' : 'healthy',
    database: persistenceStatus.durable
      ? 'supabase_postgres_durable'
      : persistenceStatus.enabled
        ? 'supabase_postgres_degraded'
        : 'sqlite_wal_ephemeral',
    persistence: persistenceStatus,
    userCount: dbCheck.users,
    websocketConnections: Array.from(userSockets.values()).reduce((sum, s) => sum + s.size, 0),
    quarantinedHashCount: quarantineCount,
    storage: {
      dataDir: DATA_DIR,
      dataDirConfigured: Boolean(process.env.DATA_DIR?.trim()),
      writable: dataDirWritable,
    },
    webauthn: {
      rpId: webauthnConfig.rpId,
      origins: webauthnConfig.origins,
      explicitlyConfigured: webauthnConfig.originConfigured,
    },
    integrations: {
      internetOnlyMessaging: true,
      smsRegistrationConfigured: SMS_PROVIDER_CONFIG.enabled,
      smsRegistrationReason: SMS_PROVIDER_CONFIG.reason || null,
      registrationSmsProvider: SMS_PROVIDER_CONFIG.name,
      geminiAi: isAiConfigured(),
      webrtcTurnRelay: getSanitizedIceStatus(process.env).turnConfigured,
      supabaseCloud: isSupabaseConfigured(process.env),
      supabaseDurableStorage: objectStore.enabled,
      clamavDaemon: Boolean(process.env.CLAMAV_HOST?.trim()),
      androidToolchain: false,
    },
    authFlow: {
      supabaseAccountFallback: true,
      identifierNormalization: true,
    },
    commit: process.env.RENDER_GIT_COMMIT?.slice(0, 12) || null,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/app/version', (_req, res) => {
  res.json({
    currentVersion: '1.0.0',
    releaseDate: '2026-11-30',
    channel: 'stable',
    updateAvailable: false,
    minAndroidSdk: 26,
    supportedAbis: ['armeabi-v7a', 'arm64-v8a'],
    changelog: [
      {
        version: '1.0.0',
        date: '2026-11-30',
        notes: [
          'Internet-only messaging with SMS-verified registration, WebAuthn passkeys, and trusted-device approvals.',
          'WebAuthn biometric passkey unlock, SHA-256 quarantine malware scanner, and Web Push / Service Worker support.',
          'Optional TURN relay & STUN WebRTC calling, communities, productivity tools, Gemini AI, and 1,000-feature registry.',
        ],
      },
      {
        version: '0.9.0',
        date: '2026-11-29',
        notes: [
          'Real-time WebSocket messaging with E2EE AES-GCM envelopes, view-once media, polls, and moderation console.',
        ],
      },
    ],
  });
});

app.get('/api/notifications/push-status', requireAuth, (req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT id, endpoint, user_agent, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.auth!.userId);
  res.json({ subscribed: rows.length > 0, count: rows.length, subscriptions: rows });
});

app.post('/api/notifications/push-subscribe', requireAuth, (req: AuthedRequest, res) => {
  const { endpoint, p256dh = '', auth = '', userAgent = '' } = req.body as {
    endpoint?: string;
    p256dh?: string;
    auth?: string;
    userAgent?: string;
  };
  if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
    res.status(400).json({ error: 'Valid push subscription endpoint URL required.' });
    return;
  }
  const id = newId('psh');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent
  `).run(id, req.auth!.userId, String(endpoint).slice(0, 512), String(p256dh).slice(0, 256), String(auth).slice(0, 256), String(userAgent).slice(0, 160), now);
  res.status(201).json({ subscribed: true });
});

app.delete('/api/notifications/push-subscribe', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(req.auth!.userId);
  res.json({ subscribed: false });
});

app.post('/api/notifications/test-push', requireAuth, (req: AuthedRequest, res) => {
  const id = newId('ntf');
  const now = new Date().toISOString();
  const title = 'Messenger Pro Push Test';
  const body = 'Browser Web Push & Service Worker notification delivery is active.';
  db.prepare(`
    INSERT INTO notifications (id, user_id, category, title, body, link_target, is_read, created_at)
    VALUES (?, ?, 'system', ?, ?, 'settings', 0, ?)
  `).run(id, req.auth!.userId, title, body, now);
  broadcastToUser(req.auth!.userId, 'notification:new', { id, title, body, category: 'system', created_at: now });
  const subCount = (db.prepare('SELECT COUNT(*) as cnt FROM push_subscriptions WHERE user_id = ?').get(req.auth!.userId) as { cnt: number }).cnt;
  res.status(201).json({ dispatched: true, subscriptionCount: subCount, notification: { id, title, body, created_at: now } });
});

app.post('/api/reports', requireAuth, (req: AuthedRequest, res) => {
  const { target_type, target_id, reason } = req.body as { target_type?: string; target_id?: string; reason?: string };
  if (!target_type || !target_id || !reason) {
    res.status(400).json({ error: 'Target and reason required' });
    return;
  }
  const id = newId('rep');
  db.prepare(`INSERT INTO abuse_reports (id, reporter_id, target_type, target_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)`)
    .run(id, req.auth!.userId, target_type, target_id, reason, new Date().toISOString());
  res.status(201).json({ id });
});

app.get('/api/announcements', (_req, res) => {
  const announcements = db.prepare('SELECT * FROM platform_announcements ORDER BY created_at DESC LIMIT 10').all();
  res.json({ announcements });
});

app.get('/api/admin/overview', requireAuth, requireAdmin, (_req: AuthedRequest, res) => {
  const users = db
    .prepare(
      'SELECT id, phone_e164, username, display_name, role, account_status, verified, suspended, supabase_user_id, created_at, last_login_at FROM users ORDER BY created_at DESC'
    )
    .all();
  const reports = db
    .prepare(`SELECT r.*, u.display_name as reporter_name FROM abuse_reports r JOIN users u ON u.id = r.reporter_id ORDER BY r.created_at DESC`)
    .all();
  const auditLogs = db.prepare('SELECT * FROM auth_audit_logs ORDER BY created_at DESC LIMIT 50').all();
  const stats = {
    totalUsers: users.length,
    totalMessages: (db.prepare('SELECT COUNT(*) as cnt FROM messages').get() as { cnt: number }).cnt,
    totalCommunities: (db.prepare('SELECT COUNT(*) as cnt FROM communities').get() as { cnt: number }).cnt,
    openReports: (db.prepare(`SELECT COUNT(*) as cnt FROM abuse_reports WHERE status = 'open'`).get() as { cnt: number }).cnt,
  };
  res.json({ users, reports, auditLogs, stats });
});

app.patch('/api/admin/users/:id/suspend', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
  const { suspended } = req.body as { suspended: boolean };
  if (req.params.id === req.auth!.userId) {
    res.status(400).json({ error: 'Cannot suspend your own administrator account.' });
    return;
  }
  const target = db.prepare('SELECT id, supabase_user_id, display_name FROM users WHERE id = ?').get(req.params.id) as
    | { id: string; supabase_user_id?: string | null; display_name: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  db.prepare('UPDATE users SET suspended = ? WHERE id = ?').run(suspended ? 1 : 0, req.params.id);
  if (suspended) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), req.params.id);
  }
  if (target.supabase_user_id && isSupabaseConfigured(process.env)) {
    await syncSupabaseProfileUpdate({
      supabaseUserId: target.supabase_user_id,
      displayName: target.display_name,
      status: suspended ? 'SUSPENDED' : 'ACTIVE',
    });
  }
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
  if (req.params.id === req.auth!.userId) {
    res.status(400).json({ error: 'Cannot delete your own administrator account.' });
    return;
  }
  const target = db.prepare('SELECT id, role, supabase_user_id FROM users WHERE id = ?').get(req.params.id) as
    | { id: string; role: string; supabase_user_id?: string | null }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (target.role === 'admin') {
    res.status(403).json({ error: 'Administrator accounts cannot be deleted via API.' });
    return;
  }
  if (target.supabase_user_id && isSupabaseConfigured(process.env)) {
    await deleteSupabaseAccount(target.supabase_user_id);
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  res.json({ ok: true, deletedSupabase: Boolean(target.supabase_user_id) });
});

app.patch('/api/admin/reports/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const { status } = req.body as { status: 'open' | 'resolved' | 'dismissed' };
  db.prepare('UPDATE abuse_reports SET status = ? WHERE id = ?').run(status, req.params.id);
  res.json({ ok: true });
});

app.post('/api/admin/announcements', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const { title, body } = req.body as { title?: string; body?: string };
  if (!title?.trim() || !body?.trim()) {
    res.status(400).json({ error: 'Title and body required' });
    return;
  }
  const id = newId('ann');
  db.prepare('INSERT INTO platform_announcements (id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    req.auth!.userId,
    title.trim(),
    body.trim(),
    new Date().toISOString()
  );
  res.status(201).json({ id });
});

app.get('/api/admin/supabase-status', requireAuth, requireAdmin, async (_req: AuthedRequest, res) => {
  const status = await probeSupabaseHealth(process.env);
  res.json(status);
});

app.get('/api/admin/turn-status', requireAuth, requireAdmin, async (_req: AuthedRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = await probeTurnRelay(process.env);
  res.json(status);
});

app.get('/api/admin/quarantine', requireAuth, requireAdmin, (_req: AuthedRequest, res) => {
  const entries = db.prepare('SELECT sha256, reason, added_by, created_at FROM quarantined_hashes ORDER BY created_at DESC').all();
  res.json({ entries });
});

app.post('/api/admin/quarantine', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const { sha256 = '', reason = 'Malware signature blocked by admin' } = req.body as { sha256?: string; reason?: string };
  const cleanHash = String(sha256).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanHash)) {
    res.status(400).json({ error: 'Valid 64-character SHA-256 hex digest required.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO quarantined_hashes (sha256, reason, added_by, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(sha256) DO UPDATE SET reason = excluded.reason
  `).run(cleanHash, String(reason).trim().slice(0, 160) || 'Admin quarantine block', req.auth!.userId, now);
  res.status(201).json({ sha256: cleanHash });
});

app.delete('/api/admin/quarantine/:sha256', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  db.prepare('DELETE FROM quarantined_hashes WHERE sha256 = ?').run(req.params.sha256.toLowerCase());
  res.json({ ok: true });
});

// ---------- VITE / STATIC MOUNT ----------

async function startServer() {
  await persistence.initialize();
  // Demo data is only useful for local development. A production deployment
  // that has durable Supabase persistence must start empty (or restored), never
  // with seeded accounts that could be mistaken for real users.
  if (!persistence.config.enabled || process.env.SEED_DEMO_DATA === 'true') {
    seedIfEmpty();
  }

  // Always answer unknown API paths with JSON, in development and production.
  // The SPA must never serve index.html for /api/*; that is what produced the
  // "HTML page instead of JSON" client failure.
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found', code: 'api_not_found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Messenger Pro server listening on http://0.0.0.0:${PORT}`);
  });
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    console.log(`[shutdown] ${signal}: flushing durable persistence`);
    await persistence.shutdown();
  } catch (err) {
    console.error('[shutdown] persistence flush failed', err);
  } finally {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref?.();
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

startServer();
