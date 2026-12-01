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

export function verifyWebAuthnAssertion(params: {
  expectedChallenge: string;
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
    };

    if (clientData.type !== 'webauthn.get') {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Invalid WebAuthn assertion type' };
    }
    if (clientData.challenge !== params.expectedChallenge) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'WebAuthn challenge mismatch' };
    }

    const authData = base64UrlToBuffer(params.authenticatorDataB64u);
    if (authData.length < 37) {
      return { ok: false, newSignCount: params.previousSignCount, error: 'Malformed authenticatorData' };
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
}): { ok: boolean; error?: string } {
  try {
    const raw = base64UrlToBuffer(params.clientDataJsonB64u);
    const parsed = JSON.parse(raw.toString('utf8')) as { type?: string; challenge?: string };
    if (parsed.type !== 'webauthn.create') {
      return { ok: false, error: 'Invalid registration type' };
    }
    if (parsed.challenge !== params.expectedChallenge) {
      return { ok: false, error: 'Registration challenge mismatch' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Invalid clientDataJSON' };
  }
}
