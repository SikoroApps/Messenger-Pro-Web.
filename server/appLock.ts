import { hashPin, verifyPin } from './authCrypto';

export type AppLockMode = 'pin' | 'pattern';

export interface AppLockState {
  enabled: boolean;
  mode: AppLockMode | null;
}

export function defaultAppLockState(): AppLockState {
  return { enabled: false, mode: null };
}

export function validatePinSecret(pin: unknown): { valid: boolean; secret: string; error?: string } {
  const secret = String(pin ?? '').trim();
  if (!/^\d{4,6}$/.test(secret)) {
    return { valid: false, secret, error: 'PIN must be 4 to 6 digits.' };
  }
  return { valid: true, secret };
}

/**
 * Android/iOS style 3x3 pattern: 4-9 distinct nodes (0-8), entered in order.
 * Storing the canonical digit sequence prevents duplicate-node patterns and
 * keeps verification tokenisation unambiguous.
 */
export function validatePatternSecret(pattern: unknown): { valid: boolean; secret: string; error?: string } {
  const secret = String(pattern ?? '').replace(/[^0-8]/g, '');
  if (secret.length < 4 || secret.length > 9) {
    return { valid: false, secret, error: 'Pattern must connect 4 to 9 dots.' };
  }
  if (new Set(secret.split('')).size !== secret.length) {
    return { valid: false, secret, error: 'A pattern cannot reuse the same dot.' };
  }
  return { valid: true, secret };
}

export function validateAppLockSecret(mode: unknown, secret: unknown): { valid: boolean; mode: AppLockMode; secret: string; error?: string } {
  if (mode !== 'pin' && mode !== 'pattern') {
    return { valid: false, mode: 'pin', secret: '', error: 'App Lock mode must be pin or pattern.' };
  }
  const check = mode === 'pin' ? validatePinSecret(secret) : validatePatternSecret(secret);
  return { valid: check.valid, mode, secret: check.secret, ...(check.error ? { error: check.error } : {}) };
}

export function hashAppLockSecret(mode: AppLockMode, secret: string): string {
  // Both mode secrets are salted scrypt hashes. The mode is stored separately
  // so verification knows which UI to show; it is not a secret.
  const check = validateAppLockSecret(mode, secret);
  if (!check.valid) throw new Error(check.error || 'Invalid App Lock secret.');
  return hashPin(check.secret);
}

export function verifyAppLockSecret(mode: AppLockMode, secret: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const check = validateAppLockSecret(mode, secret);
  if (!check.valid) return false;
  return verifyPin(check.secret, stored);
}
