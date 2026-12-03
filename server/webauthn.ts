import crypto from 'node:crypto';

export function base64UrlToBuffer(b64u: string): Buffer {
  const pad = '='.repeat((4 - (b64u.length % 4)) % 4);
  const b64 = (b64u + pad).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}

export function bufferToBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateWebAuthnChallenge(): string {
  return bufferToBase64Url(crypto.randomBytes(32));
}

export interface WebAuthnRuntimeConfig {
  rpId: string;
  rpName: string;
  origins: string[];
  /** True when an operator explicitly configured APP_URL/WEBAUTHN_ORIGINS/WEBAUTHN_RP_ID. */
  originConfigured: boolean;
}

function normalizeOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
    // Non-local WebAuthn origins must be HTTPS; plain HTTP would allow
    // origin/signature relay from a downgraded page.
    if (parsed.protocol === 'http:' && !isLoopback) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolve the relying-party configuration from the environment.
 *
 * Production deployments should set APP_URL (or WEBAUTHN_ORIGINS) and
 * WEBAUTHN_RP_ID. We deliberately never accept a wildcard origin: WebAuthn
 * origin checks must be exact, otherwise an attacker-controlled origin could
 * relay assertions.
 */
export function resolveWebAuthnConfig(env: Record<string, string | undefined> = process.env): WebAuthnRuntimeConfig {
  const rpName = env.WEBAUTHN_RP_NAME?.trim() || 'Messenger Pro';
  // Render injects RENDER_EXTERNAL_URL for the public service URL, so passkey
  // RP ID/origin checks work without duplicating it in APP_URL.
  const appUrl = env.APP_URL?.trim() || env.RENDER_EXTERNAL_URL?.trim();
  let appOrigin: string | null = null;
  let appHost: string | null = null;
  if (appUrl) {
    const normalized = normalizeOrigin(appUrl);
    if (normalized) {
      appOrigin = normalized;
      try {
        appHost = new URL(appUrl).hostname;
      } catch {
        appHost = null;
      }
    }
  }

  const rpId = env.WEBAUTHN_RP_ID?.trim() || appHost || 'localhost';
  const origins = new Set<string>();
  if (appOrigin) origins.add(appOrigin);

  for (const raw of String(env.WEBAUTHN_ORIGINS || '').split(',')) {
    const normalized = normalizeOrigin(raw.trim());
    if (normalized) origins.add(normalized);
  }

  // WebAuthn requires every allowed origin to be the RP ID or a subdomain of
  // it. Drop any origin that does not satisfy that relationship so a
  // configuration mistake cannot create a cross-origin assertion relay.
  for (const origin of Array.from(origins)) {
    try {
      const hostname = new URL(origin).hostname;
      if (hostname !== rpId && !hostname.endsWith(`.${rpId}`)) {
        origins.delete(origin);
      }
    } catch {
      origins.delete(origin);
    }
  }

  const originConfigured = origins.size > 0 || Boolean(env.WEBAUTHN_RP_ID?.trim());

  if (origins.size === 0) {
    origins.add('http://localhost:3000');
  }

  return { rpId, rpName, origins: Array.from(origins), originConfigured };
}

export function isAllowedWebAuthnOrigin(origin: unknown, allowedOrigins: string[]): boolean {
  const normalized = normalizeOrigin(String(origin || ''));
  if (!normalized) return false;
  return allowedOrigins.some((allowed) => normalizeOrigin(allowed) === normalized);
}

function clientDataOriginIsValid(clientData: { origin?: unknown; crossOrigin?: unknown }, allowedOrigins: string[]): boolean {
  if (clientData.crossOrigin === true) return false;
  return isAllowedWebAuthnOrigin(clientData.origin, allowedOrigins);
}

export function verifyWebAuthnAssertion(params: {
  expectedChallenge: string;
  expectedRpId: string;
  allowedOrigins: string[];
  clientDataJsonB64u: string;
  authenticatorDataB64u: string;
  signatureB64u: string;
  publicKeySpkiB64: string;
  previousSignCount: number;
}): { ok: boolean; newSignCount: number; error?: string } {
  try {
    const clientDataRaw = base64UrlToBuffer(params.clientDataJsonB64u);
    const clientData = JSON.parse(clientDataRaw.toString('utf8')) as {
      type?: string;
      challenge?: string;
      origin?: string;
      crossOrigin?: boolean;
    };

    if (clientData.type !== 'webauthn.get') {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Invalid WebAuthn assertion type' };
    }
    if (clientData.challenge !== params.expectedChallenge) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'WebAuthn challenge mismatch' };
    }
    if (!clientDataOriginIsValid(clientData, params.allowedOrigins)) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'WebAuthn origin mismatch' };
    }

    const authData = base64UrlToBuffer(params.authenticatorDataB64u);
    if (authData.length < 37) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Malformed authenticatorData' };
    }

    const expectedRpIdHash = crypto.createHash('sha256').update(params.expectedRpId).digest();
    const actualRpIdHash = authData.subarray(0, 32);
    if (!crypto.timingSafeEqual(expectedRpIdHash, actualRpIdHash)) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'WebAuthn relying-party ID mismatch' };
    }

    const flags = authData[32];
    const userPresent = Boolean(flags & 0x01);
    if (!userPresent) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'User presence flag not set' };
    }

    const signCount = authData.readUInt32BE(33);
    if (signCount > 0 && params.previousSignCount > 0 && signCount <= params.previousSignCount) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Cloned authenticator counter detected' };
    }

    const clientDataHash = crypto.createHash('sha256').update(clientDataRaw).digest();
    const signedPayload = Buffer.concat([authData, clientDataHash]);
    const signature = base64UrlToBuffer(params.signatureB64u);
    const spkiDer = Buffer.from(params.publicKeySpkiB64, 'base64');

    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    const verified = crypto.verify('sha256', signedPayload, keyObj, signature);
    if (!verified) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Cryptographic signature verification failed' };
    }

    return { ok: true, newSignCount: signCount };
  } catch (err) {
    return {
      ok: false,
      newSignCount: params.previousSignCount,
      error: (err as Error).message || 'WebAuthn verification error',
    };
  }
}

export function verifyWebAuthnRegistrationClientData(params: {
  expectedChallenge: string;
  clientDataJsonB64u: string;
  allowedOrigins: string[];
}): { ok: boolean; error?: string } {
  try {
    const raw = base64UrlToBuffer(params.clientDataJsonB64u);
    const parsed = JSON.parse(raw.toString('utf8')) as {
      type?: string;
      challenge?: string;
      origin?: string;
      crossOrigin?: boolean;
    };
    if (parsed.type !== 'webauthn.create') {
      return { ok: false, error: 'Invalid registration type' };
    }
    if (parsed.challenge !== params.expectedChallenge) {
      return { ok: false, error: 'Registration challenge mismatch' };
    }
    if (!clientDataOriginIsValid(parsed, params.allowedOrigins)) {
      return { ok: false, error: 'Registration origin mismatch' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Invalid clientDataJSON' };
  }
}

// ---------------------------------------------------------------------------
// Minimal deterministic CBOR decoder for WebAuthn attestation objects.
// We only need maps, arrays, byte strings, text strings and integers. This is
// intentionally dependency-free so production does not pull in a large codec
// just to inspect the authenticator data.
// ---------------------------------------------------------------------------

type CborValue = number | string | boolean | null | Uint8Array | CborValue[] | Map<CborValue, CborValue>;

interface CborReadResult {
  value: CborValue;
  offset: number;
}

function readCborLength(buffer: Buffer, offset: number, additional: number): { length: number; offset: number } {
  if (additional < 24) return { length: additional, offset };
  if (additional === 24) {
    if (offset + 1 > buffer.length) throw new Error('Truncated CBOR length');
    return { length: buffer.readUInt8(offset), offset: offset + 1 };
  }
  if (additional === 25) {
    if (offset + 2 > buffer.length) throw new Error('Truncated CBOR length');
    return { length: buffer.readUInt16BE(offset), offset: offset + 2 };
  }
  if (additional === 26) {
    if (offset + 4 > buffer.length) throw new Error('Truncated CBOR length');
    return { length: buffer.readUInt32BE(offset), offset: offset + 4 };
  }
  if (additional === 27) {
    if (offset + 8 > buffer.length) throw new Error('Truncated CBOR length');
    const big = buffer.readBigUInt64BE(offset);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CBOR length too large');
    return { length: Number(big), offset: offset + 8 };
  }
  throw new Error('Indefinite-length CBOR is not supported for attestation objects');
}

function decodeCbor(buffer: Buffer, offset = 0, depth = 0): CborReadResult {
  if (depth > 32) throw new Error('CBOR nesting too deep');
  if (offset >= buffer.length) throw new Error('Truncated CBOR item');
  const first = buffer[offset];
  offset += 1;
  const major = first >> 5;
  const additional = first & 0x1f;

  if (major === 7) {
    if (additional === 20) return { value: false, offset };
    if (additional === 21) return { value: true, offset };
    if (additional === 22) return { value: null, offset };
    throw new Error('Unsupported CBOR simple value');
  }

  const lengthInfo = readCborLength(buffer, offset, additional);
  offset = lengthInfo.offset;
  const length = lengthInfo.length;

  if (major === 0) return { value: length, offset };
  if (major === 1) return { value: -1 - length, offset };
  if (major === 2) {
    if (offset + length > buffer.length) throw new Error('Truncated CBOR byte string');
    const value = buffer.subarray(offset, offset + length);
    return { value: new Uint8Array(value), offset: offset + length };
  }
  if (major === 3) {
    if (offset + length > buffer.length) throw new Error('Truncated CBOR text string');
    const value = buffer.subarray(offset, offset + length).toString('utf8');
    return { value, offset: offset + length };
  }
  if (major === 4) {
    const value: CborValue[] = [];
    for (let i = 0; i < length; i += 1) {
      const item = decodeCbor(buffer, offset, depth + 1);
      value.push(item.value);
      offset = item.offset;
    }
    return { value, offset };
  }
  if (major === 5) {
    const value = new Map<CborValue, CborValue>();
    for (let i = 0; i < length; i += 1) {
      const key = decodeCbor(buffer, offset, depth + 1);
      const val = decodeCbor(buffer, key.offset, depth + 1);
      value.set(key.value, val.value);
      offset = val.offset;
    }
    return { value, offset };
  }
  if (major === 6) {
    // Tags are not needed for WebAuthn attestation/authData. Decode the tagged
    // value but preserve its semantics.
    return decodeCbor(buffer, offset, depth + 1);
  }
  throw new Error('Unsupported CBOR major type');
}

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length <= 0xff) return Buffer.from([0x81, length]);
  if (length <= 0xffff) {
    const out = Buffer.alloc(3);
    out[0] = 0x82;
    out.writeUInt16BE(length, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = 0x84;
  out.writeUInt32BE(length, 1);
  return out;
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function coseEc2ToSpki(cose: CborValue): Buffer {
  if (!(cose instanceof Map)) throw new Error('Credential public key is not a COSE map');
  const kty = Number(cose.get(1));
  const alg = Number(cose.get(3));
  const crv = Number(cose.get(-1));
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (kty !== 2 || alg !== -7 || crv !== 1) {
    throw new Error('Only ES256 (COSE EC2 P-256) passkeys are supported');
  }
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
    throw new Error('Invalid COSE P-256 coordinate');
  }
  // SubjectPublicKeyInfo for id-ecPublicKey / prime256v1.
  const algorithm = derTag(
    0x30,
    Buffer.concat([
      Buffer.from('06072a8648ce3d0201', 'hex'), // 1.2.840.10045.2.1
      Buffer.from('06082a8648ce3d030107', 'hex'), // 1.2.840.10045.3.1.7
    ])
  );
  const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(x), Buffer.from(y)]);
  const publicKey = derTag(0x03, Buffer.concat([Buffer.from([0x00]), point]));
  return derTag(0x30, Buffer.concat([algorithm, publicKey]));
}

export interface VerifiedRegistration {
  ok: boolean;
  credentialId?: string;
  publicKeySpkiB64?: string;
  signCount?: number;
  error?: string;
}

/**
 * Verify a WebAuthn registration response end-to-end on the server:
 * - clientDataJSON challenge/type/origin
 * - attestationObject CBOR structure
 * - RP ID hash inside authenticatorData
 * - user-presence and attested-credential flags
 * - credential ID and COSE public key extracted from authenticatorData
 *
 * The public key is extracted from the authenticator's signed data instead of
 * trusting a separate client-supplied SPKI field.
 */
export function verifyWebAuthnRegistration(params: {
  expectedChallenge: string;
  expectedRpId: string;
  allowedOrigins: string[];
  clientDataJsonB64u: string;
  attestationObjectB64u: string;
}): VerifiedRegistration {
  const clientData = verifyWebAuthnRegistrationClientData({
    expectedChallenge: params.expectedChallenge,
    clientDataJsonB64u: params.clientDataJsonB64u,
    allowedOrigins: params.allowedOrigins,
  });
  if (!clientData.ok) return { ok: false, error: clientData.error };

  try {
    const attestationRaw = base64UrlToBuffer(params.attestationObjectB64u);
    const decoded = decodeCbor(attestationRaw).value;
    if (!(decoded instanceof Map)) return { ok: false, error: 'Malformed attestation object' };
    const fmt = decoded.get('fmt');
    const authDataValue = decoded.get('authData');
    if (typeof fmt !== 'string' || !fmt) return { ok: false, error: 'Missing attestation format' };
    // This RP requests attestation "none". Accepting arbitrary attestation
    // formats without validating their attStmt would be misleading, so we fail
    // closed instead of pretending to verify an attestation statement.
    if (fmt !== 'none') {
      return { ok: false, error: 'Unsupported attestation format; only self-attestation ("none") is accepted.' };
    }
    if (!(authDataValue instanceof Uint8Array)) return { ok: false, error: 'Missing authenticatorData in attestation object' };

    const authData = Buffer.from(authDataValue);
    if (authData.length < 37) return { ok: false, error: 'Malformed authenticatorData' };

    const expectedRpIdHash = crypto.createHash('sha256').update(params.expectedRpId).digest();
    if (!crypto.timingSafeEqual(expectedRpIdHash, authData.subarray(0, 32))) {
      return { ok: false, error: 'WebAuthn relying-party ID mismatch' };
    }

    const flags = authData[32];
    if (!(flags & 0x01)) return { ok: false, error: 'User presence flag not set' };
    if (!(flags & 0x40)) return { ok: false, error: 'Attested credential data flag not set' };

    const signCount = authData.readUInt32BE(33);
    let offset = 37;
    if (authData.length < offset + 18) return { ok: false, error: 'Truncated attested credential data' };
    offset += 16; // AAGUID
    const credentialIdLength = authData.readUInt16BE(offset);
    offset += 2;
    if (credentialIdLength === 0 || authData.length < offset + credentialIdLength) {
      return { ok: false, error: 'Invalid credential ID length' };
    }
    const credentialId = authData.subarray(offset, offset + credentialIdLength);
    offset += credentialIdLength;

    const cose = decodeCbor(authData, offset).value;
    const spki = coseEc2ToSpki(cose);
    const key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec') {
      return { ok: false, error: 'Registration did not produce an EC public key' };
    }

    return {
      ok: true,
      credentialId: bufferToBase64Url(credentialId),
      publicKeySpkiB64: spki.toString('base64'),
      signCount,
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'Invalid attestation object' };
  }
}
