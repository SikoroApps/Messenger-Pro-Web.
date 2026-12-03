import type { Request, Response, NextFunction } from 'express';
import { db, newId } from './db';
import { verifyAccessToken } from './authCrypto';

// Re-export the pure authentication primitives for existing callers.
export * from './authCrypto';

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
