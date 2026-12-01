import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, newId } from './db';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
function getSigningSecret(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_SECRET;
}

export function hashSha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashContactPhoneServer(e164: string): string {
  return hashSha256(`mp:contact:v1:${e164.trim()}`);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(pin, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  role: string;
  exp: number;
}

export function signAccessToken(payload: Omit<AccessTokenPayload, 'exp'>, ttlSeconds = 900): string {
  const full: AccessTokenPayload = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const body = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AccessTokenPayload;
    if (!parsed.sub || !parsed.sid || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signScopedToken(payload: Record<string, unknown>, ttlSeconds = 900): string {
  const full = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const body = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyScopedToken(token: string, expectedPurpose: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (parsed.purpose !== expectedPurpose || Number(parsed.exp) < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signDownloadToken(attachmentId: string, ttlSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const data = `${attachmentId}:${exp}`;
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  return `${exp}.${sig}`;
}

export function verifyDownloadToken(attachmentId: string, token: string): boolean {
  try {
    const [expStr, sig] = token.split('.');
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const expected = crypto.createHmac('sha256', getSigningSecret()).update(`${attachmentId}:${exp}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// Base32 TOTP RFC 6238
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(): string {
  const bytes = crypto.randomBytes(20);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32ToBuffer(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpCode(secret: string, counterOffset = 0): string {
  const key = base32ToBuffer(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + counterOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, code: string): boolean {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return false;
  return [-1, 0, 1].some((offset) => generateTotpCode(secret, offset) === trimmed);
}

export function logAuthEvent(
  userId: string | null,
  phoneE164: string,
  eventType: string,
  ipAddr: string,
  riskScore = 0,
  metadata: Record<string, unknown> = {}
): void {
  db.prepare(`
    INSERT INTO auth_audit_logs (id, user_id, phone_e164, event_type, ip_addr, risk_score, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(newId('aud'), userId, phoneE164, eventType, ipAddr, riskScore, JSON.stringify(metadata), new Date().toISOString());
}

export interface AuthedRequest extends Request {
  auth?: {
    userId: string;
    sessionId: string;
    role: string;
  };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice(7).trim();
  const payload = verifyAccessToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired access token' });
    return;
  }
  const session = db.prepare(`SELECT id, revoked_at, expires_at FROM sessions WHERE id = ? AND user_id = ?`).get(payload.sid, payload.sub) as
    | { id: string; revoked_at: string | null; expires_at: string }
    | undefined;
  if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Session revoked or expired' });
    return;
  }
  const user = db.prepare(`SELECT id, role, suspended, account_status FROM users WHERE id = ?`).get(payload.sub) as
    | { id: string; role: string; suspended: number; account_status: string }
    | undefined;
  if (!user) {
    res.status(401).json({ error: 'Account not found' });
    return;
  }
  if (user.suspended) {
    res.status(403).json({ error: 'Account is suspended' });
    return;
  }
  if (user.account_status && user.account_status !== 'active') {
    res.status(403).json({ error: 'Account activation pending verification.' });
    return;
  }
  req.auth = { userId: user.id, sessionId: session.id, role: user.role };
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.auth || (req.auth.role !== 'admin' && req.auth.role !== 'moderator')) {
    res.status(403).json({ error: 'Administrator or moderator role required' });
    return;
  }
  next();
}
