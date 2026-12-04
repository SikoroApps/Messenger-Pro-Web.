import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const configuredDataDir = process.env.DATA_DIR?.trim();
export const DATA_DIR = configuredDataDir
  ? path.resolve(configuredDataDir)
  : path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export const db = new Database(path.join(DATA_DIR, 'messenger.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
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
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_approvals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      phone_e164 TEXT NOT NULL,
      purpose TEXT NOT NULL,
      approval_code_hash TEXT NOT NULL,
      device_name TEXT NOT NULL,
      device_os TEXT NOT NULL,
      ip_addr TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_challenges (
      id TEXT PRIMARY KEY,
      purpose TEXT NOT NULL,
      challenge TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      phone_e164 TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otp_challenges (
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

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      device_os TEXT NOT NULL,
      ip_addr TEXT NOT NULL,
      trusted INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      phone_e164 TEXT NOT NULL,
      event_type TEXT NOT NULL,
      ip_addr TEXT NOT NULL,
      risk_score INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contacts (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      local_alias TEXT,
      notes TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'General',
      is_favorite INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_blocked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (owner_id, contact_user_id)
    );

    CREATE TABLE IF NOT EXISTS communities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      banner_url TEXT,
      is_public INTEGER NOT NULL DEFAULT 1,
      rules TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS community_members (
      community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'approved',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (community_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('direct', 'group', 'channel')),
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      community_id TEXT REFERENCES communities(id) ON DELETE CASCADE,
      disappearing_ttl INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      muted INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      folder TEXT NOT NULL DEFAULT 'All',
      last_read_at TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      storage_path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      view_once INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL DEFAULT '',
      msg_type TEXT NOT NULL DEFAULT 'text',
      reply_to_id TEXT,
      forwarded_from_id TEXT,
      attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      edited_at TEXT,
      edit_history_json TEXT NOT NULL DEFAULT '[]',
      deleted_for_everyone INTEGER NOT NULL DEFAULT 0,
      scheduled_for TEXT,
      expires_at TEXT,
      view_once INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS message_reactions (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id, emoji)
    );

    CREATE TABLE IF NOT EXISTS message_receipts (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS message_stars (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      folder TEXT NOT NULL DEFAULT 'Saved',
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, message_id)
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL CHECK (call_type IN ('voice', 'video')),
      status TEXT NOT NULL CHECK (status IN ('ringing', 'connected', 'ended', 'missed', 'rejected')),
      duration_sec INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS statuses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL DEFAULT 'text',
      content TEXT NOT NULL,
      bg_color TEXT NOT NULL DEFAULT '#1e293b',
      font_style TEXT NOT NULL DEFAULT 'sans',
      location_tag TEXT,
      audience TEXT NOT NULL DEFAULT 'contacts',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS status_views (
      status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
      viewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT,
      viewed_at TEXT NOT NULL,
      PRIMARY KEY (status_id, viewer_id)
    );

    CREATE TABLE IF NOT EXISTS social_posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      media_url TEXT,
      privacy TEXT NOT NULL DEFAULT 'public',
      hashtags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_reactions (
      post_id TEXT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL DEFAULT 'like',
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS post_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_follows (
      follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'approved',
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, following_id)
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      source_message_id TEXT,
      due_at TEXT,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      starts_at TEXT NOT NULL,
      meeting_link TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      link_target TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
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
      privacy_json TEXT NOT NULL,
      notifications_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      encrypted_hash TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS abuse_reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_announcements (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS call_links (
      id TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'Instant Call Room',
      call_type TEXT NOT NULL CHECK (call_type IN ('voice', 'video')) DEFAULT 'video',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webauthn_credentials (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL UNIQUE,
      public_key_spki TEXT NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0,
      device_label TEXT NOT NULL DEFAULT 'Platform Authenticator',
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL DEFAULT '',
      auth TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quarantined_hashes (
      sha256 TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      added_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_challenges(phone_e164, created_at);
    CREATE INDEX IF NOT EXISTS idx_otp_phone_purpose_status ON otp_challenges(phone_e164, purpose, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_auth_challenges_expiry ON auth_challenges(purpose, expires_at);
    CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_device_approvals_user ON device_approvals(user_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id, created_at);
  `);

  const otpCols = db.prepare(`PRAGMA table_info(otp_challenges)`).all() as Array<{ name: string }>;
  const otpColumnSet = new Set(otpCols.map((c) => c.name));
  const otpAdditions: Array<[string, string]> = [
    ['gateway_message_id', 'TEXT'],
    ['purpose', "TEXT NOT NULL DEFAULT 'registration'"],
    ['resend_available_at', 'TEXT'],
    ['consumed_at', 'TEXT'],
    ['request_ip', "TEXT NOT NULL DEFAULT ''"],
    ['display_name', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [column, definition] of otpAdditions) {
    if (!otpColumnSet.has(column)) {
      db.exec(`ALTER TABLE otp_challenges ADD COLUMN ${column} ${definition};`);
    }
  }

  const msgCols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
  if (!msgCols.some((c) => c.name === 'view_once_opened_at')) {
    db.exec(`ALTER TABLE messages ADD COLUMN view_once_opened_at TEXT;`);
  }

  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  const colSet = new Set(userCols.map((c) => c.name));
  if (!colSet.has('account_status')) {
    db.exec(`ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'active';`);
  }
  if (!colSet.has('password_hash')) {
    db.exec(`ALTER TABLE users ADD COLUMN password_hash TEXT;`);
  }
  if (!colSet.has('failed_login_attempts')) {
    db.exec(`ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!colSet.has('locked_until')) {
    db.exec(`ALTER TABLE users ADD COLUMN locked_until TEXT;`);
  }
  if (!colSet.has('recovery_codes_hash_json')) {
    db.exec(`ALTER TABLE users ADD COLUMN recovery_codes_hash_json TEXT NOT NULL DEFAULT '[]';`);
  }
  if (!colSet.has('supabase_user_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN supabase_user_id TEXT;`);
  }
  if (!colSet.has('phone_verified')) {
    db.exec(`ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!colSet.has('phone_verification_status')) {
    db.exec(`ALTER TABLE users ADD COLUMN phone_verification_status TEXT NOT NULL DEFAULT 'unverified';`);
  }
  if (!colSet.has('phone_verification_method')) {
    db.exec(`ALTER TABLE users ADD COLUMN phone_verification_method TEXT NOT NULL DEFAULT 'none';`);
  }
  if (!colSet.has('app_lock_enabled')) {
    db.exec(`ALTER TABLE users ADD COLUMN app_lock_enabled INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!colSet.has('app_lock_mode')) {
    db.exec(`ALTER TABLE users ADD COLUMN app_lock_mode TEXT;`);
  }

  const attCols = db.prepare(`PRAGMA table_info(attachments)`).all() as Array<{ name: string }>;
  const attSet = new Set(attCols.map((c) => c.name));
  if (!attSet.has('scan_status')) {
    db.exec(`ALTER TABLE attachments ADD COLUMN scan_status TEXT NOT NULL DEFAULT 'clean';`);
  }
  if (!attSet.has('scan_engine')) {
    db.exec(`ALTER TABLE attachments ADD COLUMN scan_engine TEXT NOT NULL DEFAULT 'builtin_magic_xss_sha256';`);
  }

  const setCols = db.prepare(`PRAGMA table_info(user_settings)`).all() as Array<{ name: string }>;
  const setColSet = new Set(setCols.map((c) => c.name));
  if (!setColSet.has('chat_wallpaper')) {
    db.exec(`ALTER TABLE user_settings ADD COLUMN chat_wallpaper TEXT NOT NULL DEFAULT 'default';`);
  }
  if (!setColSet.has('contacts_permission_granted')) {
    db.exec(`ALTER TABLE user_settings ADD COLUMN contacts_permission_granted INTEGER NOT NULL DEFAULT 0;`);
  }

  const aprvCols = db.prepare(`PRAGMA table_info(device_approvals)`).all() as Array<{ name: string }>;
  if (!aprvCols.some((c) => c.name === 'attempt_count')) {
    db.exec(`ALTER TABLE device_approvals ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;`);
  }

  ensureSeededDemoPasswords();
}

function ensureSeededDemoPasswords(): void {
  const demoSeededIds = ['usr_elena_01', 'usr_marcus_02', 'usr_priya_03'];
  for (const uid of demoSeededIds) {
    const row = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(uid) as
      | { id: string; password_hash: string | null }
      | undefined;
    if (row && !row.password_hash) {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = crypto.scryptSync('MessengerPro#2026', salt, 64).toString('hex');
      db.prepare('UPDATE users SET password_hash = ?, account_status = ? WHERE id = ?').run(`${salt}:${derived}`, 'active', uid);
    }
  }
}

export function seedIfEmpty(): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const now = new Date().toISOString();
  const minAgo = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
  const futureHrs = (hrs: number) => new Date(Date.now() + hrs * 3_600_000).toISOString();

  const defaultPrivacy = JSON.stringify({
    last_seen: 'contacts',
    online_status: 'everyone',
    profile_photo: 'everyone',
    bio: 'everyone',
    read_receipts: true,
    typing_indicators: true,
    group_invites: 'contacts',
    phone_visibility: 'contacts',
    discoverable_by_phone: 'everyone',
    discoverable_by_contacts_match: true,
  });
  const defaultNotifs = JSON.stringify({
    sound: true,
    vibration: true,
    preview_text: true,
    quiet_hours: false,
  });

  const insertUser = db.prepare(`
    INSERT INTO users (id, phone_e164, country_code, username, display_name, bio, avatar_url, status_text, presence_status, role, verified, public_key, onboarding_completed, created_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const insertSettings = db.prepare(`
    INSERT INTO user_settings (user_id, privacy_json, notifications_json) VALUES (?, ?, ?)
  `);

  const u1 = 'usr_elena_01';
  const u2 = 'usr_marcus_02';
  const u3 = 'usr_priya_03';

  insertUser.run(
    u1, '+14155550101', '+1', 'elena_vance', 'Elena Vance',
    'Staff Product Architect · End-to-End Communications',
    '/src/assets/images/avatar_user_elena_1795976810245.jpg',
    'Reviewing Phase 7 encryption specs', 'available', 'admin', 1,
    'pub_ed25519_elena_88a41c2e', minAgo(180), minAgo(2)
  );
  insertSettings.run(u1, defaultPrivacy, defaultNotifs);

  insertUser.run(
    u2, '+14155550102', '+1', 'marcus_chen', 'Marcus Chen',
    'Distributed Systems & Realtime Infrastructure',
    '/src/assets/images/avatar_user_marcus_1795976810701.jpg',
    'Testing WebSocket sync & WebRTC signaling', 'available', 'moderator', 1,
    'pub_ed25519_marcus_49d10b7a', minAgo(170), minAgo(4)
  );
  insertSettings.run(u2, defaultPrivacy, defaultNotifs);

  insertUser.run(
    u3, '+447700900103', '+44', 'priya_patel', 'Priya Patel',
    'Security Researcher · Zero-Trust & Mobile Cryptography',
    '/src/assets/images/avatar_user_priya_1795976810388.jpg',
    'Auditing RLS policies & TOTP verification', 'busy', 'user', 1,
    'pub_ed25519_priya_71f33e90', minAgo(160), minAgo(12)
  );
  insertSettings.run(u3, defaultPrivacy, defaultNotifs);

  // Contacts
  const insertContact = db.prepare(`
    INSERT INTO contacts (owner_id, contact_user_id, local_alias, notes, category, is_favorite, is_pinned, is_blocked, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  insertContact.run(u1, u2, null, 'Lead backend & WebSocket architect', 'Engineering', 1, 1, minAgo(120));
  insertContact.run(u1, u3, null, 'Security audit lead (London TZ)', 'Security', 1, 0, minAgo(110));
  insertContact.run(u2, u1, null, 'Product architecture lead', 'Engineering', 1, 1, minAgo(120));
  insertContact.run(u2, u3, null, 'Security review contact', 'Security', 0, 0, minAgo(100));
  insertContact.run(u3, u1, null, 'Messenger Pro admin', 'Engineering', 1, 0, minAgo(110));

  // Communities
  const commId = 'comm_architecture_01';
  db.prepare(`
    INSERT INTO communities (id, name, description, banner_url, is_public, rules, owner_id, created_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    commId,
    'Messenger Pro Guild',
    'Official engineering, security, and product design community for Messenger Pro builders.',
    '/src/assets/images/community_banner_design_1795976812375.jpg',
    '1. Verify safety numbers before sharing sensitive logs.\n2. Keep release channels focused on verified builds.\n3. Respect quiet hours across global timezones.',
    u1,
    minAgo(140)
  );
  db.prepare(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES (?, ?, ?, 'approved', ?)`).run(commId, u1, 'owner', minAgo(140));
  db.prepare(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES (?, ?, ?, 'approved', ?)`).run(commId, u2, 'admin', minAgo(135));
  db.prepare(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES (?, ?, ?, 'approved', ?)`).run(commId, u3, 'member', minAgo(130));

  // Conversations: 1 direct (Elena <-> Marcus), 1 direct (Elena <-> Priya), 1 group, 2 community channels
  const convDirect1 = 'conv_elena_marcus';
  const convDirect2 = 'conv_elena_priya';
  const convGroup1 = 'conv_release_squad';
  const convChanAnnounce = 'conv_comm_announcements';
  const convChanGeneral = 'conv_comm_engineering';

  const insertConv = db.prepare(`
    INSERT INTO conversations (id, type, title, description, avatar_url, community_id, disappearing_ttl, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertMember = db.prepare(`
    INSERT INTO conversation_members (conversation_id, user_id, role, muted, archived, pinned, folder, last_read_at, joined_at)
    VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?)
  `);

  insertConv.run(convDirect1, 'direct', '', '', null, null, 0, u1, minAgo(100));
  insertMember.run(convDirect1, u1, 'member', 1, 'Work', minAgo(5), minAgo(100));
  insertMember.run(convDirect1, u2, 'member', 1, 'Work', minAgo(10), minAgo(100));

  insertConv.run(convDirect2, 'direct', '', '', null, null, 86400, u1, minAgo(90));
  insertMember.run(convDirect2, u1, 'member', 0, 'Security', minAgo(20), minAgo(90));
  insertMember.run(convDirect2, u3, 'member', 0, 'Security', minAgo(15), minAgo(90));

  insertConv.run(convGroup1, 'group', 'Core Release Squad', 'Coordinating v1.0 web & Android ARM64 release checks', null, null, 0, u1, minAgo(85));
  insertMember.run(convGroup1, u1, 'owner', 1, 'Work', minAgo(12), minAgo(85));
  insertMember.run(convGroup1, u2, 'admin', 0, 'Work', minAgo(12), minAgo(85));
  insertMember.run(convGroup1, u3, 'moderator', 0, 'Work', minAgo(12), minAgo(85));

  insertConv.run(convChanAnnounce, 'channel', 'Announcements', 'Read-only platform release notes and security advisories', null, commId, 0, u1, minAgo(140));
  insertMember.run(convChanAnnounce, u1, 'owner', 0, 'Communities', minAgo(30), minAgo(140));
  insertMember.run(convChanAnnounce, u2, 'admin', 0, 'Communities', minAgo(30), minAgo(140));
  insertMember.run(convChanAnnounce, u3, 'member', 0, 'Communities', minAgo(30), minAgo(140));

  insertConv.run(convChanGeneral, 'channel', 'Realtime & Crypto', 'Technical discussions on WebSocket sync, WebRTC & safety numbers', null, commId, 0, u1, minAgo(138));
  insertMember.run(convChanGeneral, u1, 'owner', 0, 'Communities', minAgo(25), minAgo(138));
  insertMember.run(convChanGeneral, u2, 'admin', 0, 'Communities', minAgo(25), minAgo(138));
  insertMember.run(convChanGeneral, u3, 'member', 0, 'Communities', minAgo(25), minAgo(138));

  // Messages
  const insertMsg = db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_id, body, msg_type, reply_to_id, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertReceipt = db.prepare(`
    INSERT INTO message_receipts (message_id, user_id, status, updated_at) VALUES (?, ?, ?, ?)
  `);

  const m1 = 'msg_01';
  insertMsg.run(m1, convDirect1, u2, 'Hey Elena, **WebSocket delta sync** and phone OTP verification are live on the backend.', 'text', null, '{}', minAgo(28));
  insertReceipt.run(m1, u1, 'read', minAgo(25));

  const m2 = 'msg_02';
  insertMsg.run(m2, convDirect1, u1, 'Great work! Did you verify the `safety_number` fingerprint check and read receipts?', 'text', m1, '{}', minAgo(22));
  insertReceipt.run(m2, u2, 'read', minAgo(19));

  const m3 = 'msg_03';
  insertMsg.run(m3, convDirect1, u2, 'Confirmed. Every direct thread derives a symmetric 30-digit safety number and logs delivery state in SQLite.', 'text', null, '{}', minAgo(14));
  insertReceipt.run(m3, u1, 'delivered', minAgo(14));

  const m4 = 'msg_04';
  insertMsg.run(m4, convDirect2, u3, 'FYI I enabled 24h disappearing messages on this thread while reviewing the TOTP recovery codes.', 'text', null, '{}', minAgo(45));
  insertReceipt.run(m4, u1, 'read', minAgo(40));

  const m5 = 'msg_05';
  insertMsg.run(m5, convGroup1, u1, 'Which release checklist item should we verify next?', 'poll', null, JSON.stringify({
    poll: {
      question: 'Priority verification focus for today?',
      closed: false,
      options: [
        { id: 'opt1', label: 'Two-user real-time message delivery', votes: [u1, u2] },
        { id: 'opt2', label: 'File upload & signed download URLs', votes: [u3] },
        { id: 'opt3', label: 'TOTP 2FA & session revocation', votes: [] },
      ],
    },
  }), minAgo(35));

  const m6 = 'msg_06';
  insertMsg.run(m6, convChanAnnounce, u1, 'Welcome to **Messenger Pro Guild**. All 1,000 catalogue items (`MP-0001`–`MP-1000`) are tracked live in the Admin Feature Registry.', 'text', null, '{}', minAgo(90));

  const m7 = 'msg_07';
  insertMsg.run(m7, convChanGeneral, u2, 'Tip: Use `**bold**`, `*italic*`, `` `code` ``, `@mentions`, and `#hashtags` directly in any conversation.', 'text', null, '{}', minAgo(50));

  db.prepare(`INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)`).run(m3, u1, '👍', minAgo(10));
  db.prepare(`INSERT INTO message_stars (user_id, message_id, is_pinned, folder, created_at) VALUES (?, ?, 1, 'Security', ?)`).run(u1, m3, minAgo(9));

  // Calls history
  db.prepare(`INSERT INTO calls (id, conversation_id, caller_id, peer_id, call_type, status, duration_sec, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('call_01', convDirect1, u2, u1, 'video', 'ended', 412, minAgo(120), minAgo(113));
  db.prepare(`INSERT INTO calls (id, conversation_id, caller_id, peer_id, call_type, status, duration_sec, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('call_02', convDirect2, u3, u1, 'voice', 'missed', 0, minAgo(75), minAgo(74));

  // Statuses (24h stories)
  db.prepare(`INSERT INTO statuses (id, user_id, media_type, content, bg_color, font_style, location_tag, audience, expires_at, created_at) VALUES (?, ?, 'text', ?, ?, 'display', ?, 'contacts', ?, ?)`)
    .run('st_01', u2, 'Shipping real-time WebSocket signaling & E2EE safety numbers.', '#1e3a8a', 'San Francisco, CA', futureHrs(20), minAgo(65));
  db.prepare(`INSERT INTO statuses (id, user_id, media_type, content, bg_color, font_style, location_tag, audience, expires_at, created_at) VALUES (?, ?, 'text', ?, ?, 'mono', ?, 'contacts', ?, ?)`)
    .run('st_02', u3, 'Completed cryptographic audit on session rotation & PIN lock.', '#0f172a', 'London, UK', futureHrs(22), minAgo(40));

  // Social feed posts
  const post1 = 'post_01';
  db.prepare(`INSERT INTO social_posts (id, author_id, body, media_url, privacy, hashtags_json, created_at) VALUES (?, ?, ?, ?, 'public', ?, ?)`)
    .run(post1, u1, 'Architectural milestone: phone-only OTP onboarding, real-time messaging, and the 1,000-feature verification registry are running cleanly. #messengerpro #architecture', '/src/assets/images/community_banner_design_1795976812375.jpg', JSON.stringify(['#messengerpro', '#architecture']), minAgo(80));
  db.prepare(`INSERT INTO post_reactions (post_id, user_id, reaction, created_at) VALUES (?, ?, 'like', ?)`).run(post1, u2, minAgo(70));
  db.prepare(`INSERT INTO post_comments (id, post_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`).run('cmt_01', post1, u3, 'Clean separation between domain logic, SQLite persistence, and Supabase migration artifacts.', minAgo(55));
  db.prepare(`INSERT INTO user_follows (follower_id, following_id, status, created_at) VALUES (?, ?, 'approved', ?)`).run(u1, u2, minAgo(100));
  db.prepare(`INSERT INTO user_follows (follower_id, following_id, status, created_at) VALUES (?, ?, 'approved', ?)`).run(u1, u3, minAgo(100));

  // Tasks, Notes, Calendar Events
  db.prepare(`INSERT INTO tasks (id, user_id, title, description, source_message_id, due_at, completed, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
    .run('tsk_01', u1, 'Verify two-account real-time message delivery', 'Sign in with a second phone account and confirm live WebSocket delivery & read receipts.', m3, futureHrs(4), minAgo(15));
  db.prepare(`INSERT INTO tasks (id, user_id, title, description, source_message_id, due_at, completed, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`)
    .run('tsk_02', u1, 'Review Supabase RLS migration script', 'Audit 202611290001_initial_schema.sql and rls_policies.sql.', null, futureHrs(24), minAgo(95));

  db.prepare(`INSERT INTO notes (id, user_id, title, content, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run('note_01', u1, 'Release Verification Checklist', '1. Phone OTP verification\n2. Contact discovery\n3. Real-time messaging + attachments\n4. TOTP 2FA & PIN App Lock', minAgo(30));

  db.prepare(`INSERT INTO calendar_events (id, conversation_id, creator_id, title, description, starts_at, meeting_link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('evt_01', convGroup1, u1, 'Security & Release Readiness Sync', 'Review Phase 7 privacy controls and ARM64 Android build workflow.', futureHrs(3), 'https://messenger.pro/call/release-sync', minAgo(60));

  // Notifications
  db.prepare(`INSERT INTO notifications (id, user_id, category, title, body, link_target, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
    .run('ntf_01', u1, 'message', 'Marcus Chen sent a message', 'Confirmed. Every direct thread derives a symmetric 30-digit safety number...', convDirect1, minAgo(14));
  db.prepare(`INSERT INTO notifications (id, user_id, category, title, body, link_target, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
    .run('ntf_02', u1, 'call', 'Missed voice call from Priya Patel', 'Tap to return call or inspect call history.', 'calls', minAgo(74));

  // Platform announcement
  db.prepare(`INSERT INTO platform_announcements (id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run('ann_01', u1, 'Messenger Pro Platform Active', 'Phone-number authentication, real-time messaging, and the 1,000-feature verification registry are online.', now);

  ensureSeededDemoPasswords();
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}
