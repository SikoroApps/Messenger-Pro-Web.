/**
 * Pure, deterministic state-transition helpers for internet-only account
 * access. Keeping these separate from Express/SQLite makes the security rules
 * (expiry, rejection, single-use consumption and approver identity) directly
 * testable without a database or network connection.
 */

export type ApprovalPurpose = 'login' | 'recovery' | 'activate' | 'password_reset';
export type ApprovalDecision = 'approved' | 'rejected';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';

export interface ApprovalRecord {
  id: string;
  userId: string;
  purpose: ApprovalPurpose | string;
  status: ApprovalStatus | string;
  expiresAt: string;
}

export interface ChallengeRecord {
  id: string;
  purpose: string;
  challenge: string;
  userId: string | null;
  phoneE164: string | null;
  expiresAt: string;
  consumedAt?: string | null;
}

export interface TransitionResult<T> {
  ok: boolean;
  value?: T;
  status?: ApprovalStatus;
  error?: string;
}

export const APPROVAL_TTL_MS = 5 * 60_000;
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;

export const PHONE_VERIFICATION_NOTICE =
  'Creating a passkey alone does not prove phone ownership. New accounts created with a real SMS code are marked SMS-verified; passkey-only accounts remain unverified. Sign-in is protected by the passkey and/or approval from an already signed-in trusted device.';

export function phoneVerificationStatus(phoneVerified: unknown): {
  phone_verified: false;
  phone_verification_status: 'unverified';
  phone_verification_method: 'none';
} {
  // Deliberately ignores legacy account-activation flags: a number typed into
  // a form can never prove SIM ownership. Only a future telecom integration
  // could set this to true.
  void phoneVerified;
  return {
    phone_verified: false,
    phone_verification_status: 'unverified',
    phone_verification_method: 'none',
  };
}

export function effectiveApprovalStatus(record: Pick<ApprovalRecord, 'status' | 'expiresAt'>, nowMs = Date.now()): ApprovalStatus {
  if (record.status === 'pending' && new Date(record.expiresAt).getTime() <= nowMs) {
    return 'expired';
  }
  if (record.status === 'approved' || record.status === 'rejected' || record.status === 'expired' || record.status === 'consumed') {
    return record.status;
  }
  return 'pending';
}

export function createApprovalRecord(params: {
  id: string;
  userId: string;
  purpose: ApprovalPurpose;
  nowMs?: number;
  ttlMs?: number;
  expiresAt?: string;
}): ApprovalRecord {
  const now = params.nowMs ?? Date.now();
  return {
    id: params.id,
    userId: params.userId,
    purpose: params.purpose,
    status: 'pending',
    expiresAt: params.expiresAt ?? new Date(now + (params.ttlMs ?? APPROVAL_TTL_MS)).toISOString(),
  };
}

/**
 * A signed-in trusted device may approve or reject. The requesting browser is
 * unauthenticated and therefore cannot approve its own request; the server
 * additionally scopes the DB lookup to the authenticated approver's user_id.
 */
export function decideApproval(
  record: ApprovalRecord,
  decision: ApprovalDecision,
  approverUserId: string,
  nowMs = Date.now()
): TransitionResult<ApprovalRecord> {
  if (!approverUserId || approverUserId !== record.userId) {
    return { ok: false, error: 'Only a signed-in trusted device for this account can approve the request.' };
  }
  const status = effectiveApprovalStatus(record, nowMs);
  if (status !== 'pending') {
    return { ok: false, status, error: status === 'expired' ? 'This approval request has expired.' : 'This approval request is no longer pending.' };
  }
  if (decision !== 'approved' && decision !== 'rejected') {
    return { ok: false, error: 'Decision must be approved or rejected.' };
  }
  return { ok: true, status: decision, value: { ...record, status: decision } };
}

export function consumeApproval(
  record: ApprovalRecord,
  expectedPurpose: ApprovalPurpose | string,
  nowMs = Date.now()
): TransitionResult<ApprovalRecord> {
  if (record.purpose !== expectedPurpose) {
    return { ok: false, error: 'Approval purpose mismatch.' };
  }
  const status = effectiveApprovalStatus(record, nowMs);
  if (status === 'expired') return { ok: false, status, error: 'This approval request has expired.' };
  if (status === 'rejected') return { ok: false, status, error: 'This approval request was rejected.' };
  if (status === 'consumed') return { ok: false, status, error: 'This approval request has already been used.' };
  if (status !== 'approved') return { ok: false, status, error: 'This approval request has not been approved yet.' };
  return { ok: true, status: 'consumed', value: { ...record, status: 'consumed' } };
}

export function consumeChallenge(
  record: ChallengeRecord | undefined,
  expectedPurpose: string,
  nowMs = Date.now()
): TransitionResult<ChallengeRecord> {
  if (!record) return { ok: false, error: 'Challenge not found.' };
  if (record.purpose !== expectedPurpose) return { ok: false, error: 'Challenge purpose mismatch.' };
  if (record.consumedAt) return { ok: false, error: 'Challenge has already been used.' };
  if (new Date(record.expiresAt).getTime() <= nowMs) return { ok: false, error: 'Challenge has expired.' };
  return { ok: true, value: { ...record, consumedAt: new Date(nowMs).toISOString() } };
}

export function approvalUserCanSignIn(user: { suspended?: unknown; account_status?: unknown }): boolean {
  if (user.suspended) return false;
  return !user.account_status || user.account_status === 'active' || user.account_status === 'pending_verification';
}
