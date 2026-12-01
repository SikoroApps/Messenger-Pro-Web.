export function base64UrlToUint8Array(b64u: string): Uint8Array {
  const pad = '='.repeat((4 - (b64u.length % 4)) % 4);
  const b64 = (b64u + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function arrayBufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function arrayBufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function isWebAuthnSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && Boolean(navigator.credentials);
}

export async function createBrowserPasskey(options: {
  challenge: string;
  rpName: string;
  userId: string;
  userName: string;
  displayName: string;
  excludeCredentials?: string[];
}): Promise<{
  credentialId: string;
  publicKeySpkiB64: string;
  clientDataJsonB64u: string;
}> {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn / Biometric Passkey API is not supported in this browser.');
  }
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: base64UrlToUint8Array(options.challenge) as BufferSource,
    rp: { name: options.rpName, id: window.location.hostname },
    user: {
      id: new TextEncoder().encode(options.userId),
      name: options.userName,
      displayName: options.displayName,
    },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // ES256 P-256
    authenticatorSelection: {
      userVerification: 'preferred',
      residentKey: 'preferred',
    },
    timeout: 60_000,
    excludeCredentials: (options.excludeCredentials || []).map((id) => ({
      type: 'public-key',
      id: base64UrlToUint8Array(id) as BufferSource,
    })),
  };

  const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error('Biometric passkey creation was cancelled.');
  }
  const resp = cred.response as AuthenticatorAttestationResponse & { getPublicKey?: () => ArrayBuffer | null };
  const spki = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null;
  if (!spki) {
    throw new Error('Browser did not expose SPKI public key for WebAuthn verification.');
  }
  return {
    credentialId: arrayBufferToBase64Url(cred.rawId),
    publicKeySpkiB64: arrayBufferToBase64(spki),
    clientDataJsonB64u: arrayBufferToBase64Url(resp.clientDataJSON),
  };
}

export async function signBrowserPasskeyAssertion(options: {
  challenge: string;
  allowCredentials: string[];
}): Promise<{
  credentialId: string;
  clientDataJsonB64u: string;
  authenticatorDataB64u: string;
  signatureB64u: string;
}> {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn / Biometric Passkey API is not supported in this browser.');
  }
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64UrlToUint8Array(options.challenge) as BufferSource,
    rpId: window.location.hostname,
    allowCredentials: options.allowCredentials.map((id) => ({
      type: 'public-key',
      id: base64UrlToUint8Array(id) as BufferSource,
    })),
    userVerification: 'preferred',
    timeout: 60_000,
  };

  const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error('Biometric verification was cancelled.');
  }
  const resp = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: arrayBufferToBase64Url(cred.rawId),
    clientDataJsonB64u: arrayBufferToBase64Url(resp.clientDataJSON),
    authenticatorDataB64u: arrayBufferToBase64Url(resp.authenticatorData),
    signatureB64u: arrayBufferToBase64Url(resp.signature),
  };
}
