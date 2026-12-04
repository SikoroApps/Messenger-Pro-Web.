import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  validatePhoneNumber,
  formatPhoneDisplay,
  maskPhoneDisplay,
  validateUsername,
  normalizePhoneE164,
  validatePasswordStrength,
  hashContactPhoneClient,
  extractNormalizedPhonesFromText,
  parseLoginIdentifier,
  COUNTRY_CODES,
  countryFlag,
} from './phone';
import {
  parseMessageFormatting,
  extractHashtags,
  extractUrls,
  isSuspiciousUrl,
  computeSafetyNumber,
  calculateSecurityScore,
  encryptE2eeMessage,
  decryptE2eeMessage,
  classifyCallQuality,
  generateCalendarIcs,
  formatRegistryCsv,
} from './crypto';
import { FEATURE_REGISTRY, PHASE_SUMMARIES } from './featureRegistry';
import dgram from 'node:dgram';
import http from 'node:http';
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  evaluateOtpAttempt,
  generateOtpCode,
  hashOtpCode,
  resolveSmsProviderConfig,
  verifyOtpCode,
} from '../../server/smsOtp';
import { hashContactPhoneServer, hashPassword, verifyPassword, generateTotpSecret, generateTotpCode, verifyTotpCode } from '../../server/authCrypto';
import {
  buildIceConfiguration,
  buildTurnAllocateProbePacket,
  getSanitizedIceStatus,
  parseTurnEndpoint,
  parseValidTurnUrls,
  probeTurnRelay,
} from '../../server/ice';
import { detectDangerousPayload, scanAttachmentBuffer } from '../../server/scanner';
import {
  bufferToBase64Url,
  generateWebAuthnChallenge,
  resolveWebAuthnConfig,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
  verifyWebAuthnRegistrationClientData,
} from '../../server/webauthn';
import {
  activateSupabaseAccount,
  authenticateSupabaseAccount,
  checkSupabaseIdentityConflict,
  isSupabaseConfigured,
  isSupabaseUsernameTaken,
  mapSupabaseAccountStatus,
  probeSupabaseHealth,
  registerPendingSupabaseAccount,
  syncSupabaseProfileUpdate,
} from '../../server/supabase';
import {
  APP_TABLES,
  DIRTY_TABLE,
  buildDeleteUrl,
  buildUpsertUrl,
  chunkArray,
  diffRowKeys,
  isPlaceholderServiceKey,
  parseRowKey,
  remoteTableName,
  resolvePersistenceConfig,
  rowKeyFor,
  TABLE_PREFIX,
} from '../../server/supabasePersistence';
import {
  ATTACHMENT_BUCKET,
  isRemoteStoragePath,
  objectPathFromStoragePath,
  resolveObjectStoreConfig,
  storagePathForAttachment,
  STORAGE_PATH_PREFIX,
} from '../../server/objectStore';

test('Phone validation accepts valid US and UK numbers and rejects invalid formats', () => {
  const us = validatePhoneNumber('+1', '(415) 555-0101');
  assert.equal(us.valid, true);
  assert.equal(us.e164, '+14155550101');

  const uk = validatePhoneNumber('+44', '07700 900103');
  assert.equal(uk.valid, true);
  assert.equal(uk.e164, '+447700900103');

  const bad = validatePhoneNumber('+1', '12345');
  assert.equal(bad.valid, false);
  assert.ok(bad.error);
});

test('Phone formatting and masking produce expected E.164 display strings', () => {
  assert.equal(normalizePhoneE164('+1', '415-555-0101'), '+14155550101');
  assert.equal(formatPhoneDisplay('+14155550101'), '+1 (415) 555-0101');
  assert.equal(maskPhoneDisplay('+14155550101'), '+141 •••• 0101');
});

test('Username validation enforces length and allowed characters', () => {
  assert.deepEqual(validateUsername('@Elena_Vance'), { valid: true, normalized: 'elena_vance' });
  assert.equal(validateUsername('ab').valid, false);
  assert.equal(validateUsername('bad name!').valid, false);
});

test('Login identifiers strip @, ignore username case, and normalize formatted phone numbers', () => {
  const withAt = parseLoginIdentifier('@Elena_Vance');
  assert.equal(withAt.usernameLower, 'elena_vance');
  assert.equal(withAt.phoneE164, null);

  const withoutAt = parseLoginIdentifier('ELENA_VANCE');
  assert.equal(withoutAt.usernameLower, 'elena_vance');

  const formatted = parseLoginIdentifier('+1 (415) 555-0101');
  assert.equal(formatted.phoneE164, '+14155550101');
  assert.equal(formatted.phoneDigits, '14155550101');
  assert.equal(formatted.usernameLower, null);

  const international = parseLoginIdentifier('0044 7700 900103');
  assert.equal(international.phoneE164, '+447700900103');

  const bare = parseLoginIdentifier('14155550101');
  assert.equal(bare.phoneE164, '+14155550101');
  assert.equal(bare.usernameLower, '14155550101');
});

test('Password strength and scrypt hashing enforce strong passwords and timing-safe verification', () => {
  assert.equal(validatePasswordStrength('short').valid, false);
  assert.equal(validatePasswordStrength('onlylower1').valid, false);
  assert.equal(validatePasswordStrength('StrongPass#2026').valid, true);

  const stored = hashPassword('StrongPass#2026');
  assert.notEqual(stored, 'StrongPass#2026');
  assert.ok(stored.includes(':'));
  assert.equal(verifyPassword('StrongPass#2026', stored), true);
  assert.equal(verifyPassword('WrongPass#2026', stored), false);
});

test('Contact phone extraction and client/server SHA-256 hashing match deterministically', async () => {
  const extracted = extractNormalizedPhonesFromText('TEL;TYPE=CELL:+1 (415) 555-0101\n07700 900103', '+44');
  assert.deepEqual(extracted, ['+14155550101', '+447700900103']);

  const clientHash = await hashContactPhoneClient('+14155550101');
  const serverHash = hashContactPhoneServer('+14155550101');
  assert.equal(clientHash, serverHash);
  assert.equal(clientHash.length, 64);
});

test('RFC-6238 TOTP secret generation and verification succeed cleanly', () => {
  const secret = generateTotpSecret();
  const code = generateTotpCode(secret);
  assert.equal(code.length, 6);
  assert.equal(verifyTotpCode(secret, code), true);
  assert.equal(verifyTotpCode(secret, '000000'), false);
});

test('Message formatting parser splits bold, italic, code, links, mentions, and hashtags', () => {
  const segments = parseMessageFormatting('Hello **@elena_vance** check `status` at https://example.com #launch');
  assert.ok(segments.some((s) => s.type === 'bold' && s.value === '@elena_vance'));
  assert.ok(segments.some((s) => s.type === 'code' && s.value === 'status'));
  assert.ok(segments.some((s) => s.type === 'link' && s.value === 'https://example.com'));
  assert.ok(segments.some((s) => s.type === 'hashtag' && s.value === '#launch'));
  assert.deepEqual(extractHashtags('Update #Launch #Security #launch'), ['#launch', '#security']);
  assert.deepEqual(extractUrls('See https://a.test and http://b.test'), ['https://a.test', 'http://b.test']);
});

test('URL safety check flags direct IP and non-http protocols', () => {
  assert.equal(isSuspiciousUrl('https://messenger.example.com').suspicious, false);
  assert.equal(isSuspiciousUrl('http://192.168.1.50/login').suspicious, true);
  assert.equal(isSuspiciousUrl('javascript:alert(1)').suspicious, true);
});

test('Safety number derivation is symmetric between two public keys', () => {
  const ab = computeSafetyNumber('pub_alpha_123', 'pub_beta_456');
  const ba = computeSafetyNumber('pub_beta_456', 'pub_alpha_123');
  assert.equal(ab, ba);
  assert.equal(ab.split(' ').length, 6);
});

test('Security score calculates bounded score and actionable recommendations', () => {
  const weak = calculateSecurityScore({
    totpEnabled: false,
    appLockEnabled: false,
    trustedDevicesCount: 1,
    privacyStrictness: 'everyone',
    e2eeVerified: false,
  });
  assert.equal(weak.tier, 'Needs Attention');
  assert.ok(weak.recommendations.length >= 3);

  const strong = calculateSecurityScore({
    totpEnabled: true,
    appLockEnabled: true,
    trustedDevicesCount: 2,
    privacyStrictness: 'contacts',
    e2eeVerified: true,
  });
  assert.equal(strong.score, 100);
  assert.equal(strong.tier, 'Strong');
});

test('E2EE AES-GCM envelope encrypts and decrypts cleanly for the same key pair and rejects mismatched keys', async () => {
  const plaintext = 'Top secret architecture review at 14:00 UTC';
  const envelope = await encryptE2eeMessage(plaintext, 'pub-alpha-1', 'pub-beta-2');
  assert.ok(envelope.startsWith('[E2EE:AES-GCM:v1]'));
  assert.equal(envelope.includes(plaintext), false);

  const decrypted = await decryptE2eeMessage(envelope, 'pub-beta-2', 'pub-alpha-1');
  assert.equal(decrypted, plaintext);

  await assert.rejects(() => decryptE2eeMessage(envelope, 'pub-alpha-1', 'pub-gamma-3'));
  assert.equal(await decryptE2eeMessage('plain message', 'pub-alpha-1', 'pub-beta-2'), 'plain message');
});

test('Call quality classification, ICS calendar export, and registry CSV export behave accurately', () => {
  assert.deepEqual(classifyCallQuality(45, 0.2), { grade: 'Excellent', bars: 4 });
  assert.deepEqual(classifyCallQuality(140, 1.5), { grade: 'Good', bars: 3 });
  assert.deepEqual(classifyCallQuality(250, 4.5), { grade: 'Fair', bars: 2 });
  assert.deepEqual(classifyCallQuality(500, 9.2), { grade: 'Poor', bars: 1 });

  const ics = generateCalendarIcs({
    id: 'evt-1',
    title: 'Security Audit, Q4',
    description: 'Line 1\nLine 2',
    meeting_link: 'https://messenger.pro/?call=room-1',
    starts_at: '2026-12-01T15:00:00.000Z',
  });
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('BEGIN:VEVENT'));
  assert.ok(ics.includes('SUMMARY:Security Audit\\, Q4'));
  assert.ok(ics.includes('DTSTART:20261201T150000Z'));
  assert.ok(ics.includes('URL:https://messenger.pro/?call=room-1'));
  assert.ok(ics.includes('END:VCALENDAR'));

  const csv = formatRegistryCsv(FEATURE_REGISTRY.slice(0, 3));
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 4);
  assert.ok(lines[0].startsWith('ID,Phase,Phase Name,Title,Status'));
  assert.ok(lines[1].includes('MP-0001'));
});

test('Feature registry contains exactly 1,000 unique IDs MP-0001 through MP-1000 across 10 phases', () => {
  assert.equal(FEATURE_REGISTRY.length, 1000);
  assert.equal(PHASE_SUMMARIES.length, 10);
  for (const phase of PHASE_SUMMARIES) {
    assert.equal(phase.count, 100);
  }
  const ids = new Set(FEATURE_REGISTRY.map((f) => f.id));
  assert.equal(ids.size, 1000);
  assert.equal(FEATURE_REGISTRY[0].id, 'MP-0001');
  assert.equal(FEATURE_REGISTRY[999].id, 'MP-1000');
});

test('WebRTC ICE config falls back to STUN when TURN credentials are missing, partial, placeholder, or invalid', () => {
  const empty = buildIceConfiguration({});
  assert.equal(empty.turnConfigured, false);
  assert.equal(empty.mode, 'stun-only');
  assert.equal(empty.iceServers.length, 1);
  assert.ok(Array.isArray(empty.iceServers[0].urls));

  // Partial config (URL without username/credential) must NOT enable TURN
  const missingCreds = buildIceConfiguration({ TURN_SERVER_URL: 'turn:relay.example.com:3478' });
  assert.equal(missingCreds.turnConfigured, false);
  assert.equal(missingCreds.mode, 'stun-only');
  assert.equal(missingCreds.iceServers.length, 1);

  // Placeholder values must be rejected safely
  const placeholder = buildIceConfiguration({
    TURN_SERVER_URL: 'turn:relay.example.com:3478',
    TURN_USERNAME: 'MY_TURN_USERNAME',
    TURN_CREDENTIAL: 'MY_TURN_CREDENTIAL',
  });
  assert.equal(placeholder.turnConfigured, false);
  assert.equal(placeholder.mode, 'stun-only');

  // Invalid URI schemes or embedded credentials must be rejected
  assert.deepEqual(parseValidTurnUrls('https://not-turn.example.com'), []);
  assert.deepEqual(parseValidTurnUrls('turn:user:pass@relay.example.com:3478'), []);
  assert.deepEqual(parseValidTurnUrls('turn:relay.example.com:99999'), []);
});

test('WebRTC ICE config automatically enables TURN relay when valid URL and credentials are configured', () => {
  const env = {
    TURN_SERVER_URL: 'turn:relay.example.com:3478?transport=udp, turns:relay.example.com:5349?transport=tcp',
    TURN_USERNAME: 'ephemeral-user-01',
    TURN_CREDENTIAL: 's3cr3t-hmac-token',
  };
  const cfg = buildIceConfiguration(env);
  assert.equal(cfg.turnConfigured, true);
  assert.equal(cfg.mode, 'stun+turn');
  assert.equal(cfg.iceServers.length, 2);
  assert.deepEqual(cfg.iceServers[1], {
    urls: ['turn:relay.example.com:3478?transport=udp', 'turns:relay.example.com:5349?transport=tcp'],
    username: 'ephemeral-user-01',
    credential: 's3cr3t-hmac-token',
  });

  // Sanitized status must never leak credentials or URLs
  const status = getSanitizedIceStatus(env);
  assert.deepEqual(status, { turnConfigured: true, mode: 'stun+turn' });
  assert.equal(JSON.stringify(status).includes('s3cr3t-hmac-token'), false);
  assert.equal(JSON.stringify(status).includes('relay.example.com'), false);
});

test('Attachment scanner blocks PE, ELF, Mach-O executables, SVG/HTML XSS payloads, and quarantined SHA-256 hashes', async () => {
  const mz = Buffer.from([0x4d, 0x5a, 0x90, 0x00]);
  assert.ok(detectDangerousPayload(mz, 'image/png', 'photo.png'));

  const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02]);
  assert.ok(detectDangerousPayload(elf, 'application/octet-stream', 'payload.bin'));

  const macho = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00]);
  assert.ok(detectDangerousPayload(macho, 'application/octet-stream', 'universal'));

  const xssSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>fetch("/steal")</script></svg>', 'utf8');
  assert.ok(detectDangerousPayload(xssSvg, 'image/svg+xml', 'avatar.svg'));

  const cleanPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(detectDangerousPayload(cleanPng, 'image/png', 'safe.png'), null);

  const quarantined = await scanAttachmentBuffer({
    buffer: cleanPng,
    mimeType: 'image/png',
    filename: 'safe.png',
    sha256: 'deadbeef'.repeat(8),
    isQuarantinedHash: (h) => (h.startsWith('deadbeef') ? 'known-malware-sample' : null),
  });
  assert.equal(quarantined.clean, false);
  assert.equal(quarantined.engine, 'quarantine_hash_index');

  const cleanScan = await scanAttachmentBuffer({
    buffer: cleanPng,
    mimeType: 'image/png',
    filename: 'safe.png',
    sha256: '01234567'.repeat(8),
    isQuarantinedHash: () => null,
  });
  assert.equal(cleanScan.clean, true);
});

test('WebAuthn FIDO2 registration and ES256 assertion verification validate real signatures and block tampering/cloning', () => {
  const challenge = generateWebAuthnChallenge();
  assert.ok(challenge.length >= 32);

  const regClientData = bufferToBase64Url(Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: 'http://localhost:3000' })));
  assert.equal(
    verifyWebAuthnRegistrationClientData({
      expectedChallenge: challenge,
      clientDataJsonB64u: regClientData,
      allowedOrigins: ['http://localhost:3000'],
    }).ok,
    true
  );
  assert.equal(
    verifyWebAuthnRegistrationClientData({
      expectedChallenge: 'wrong-challenge',
      clientDataJsonB64u: regClientData,
      allowedOrigins: ['http://localhost:3000'],
    }).ok,
    false
  );
  assert.equal(
    verifyWebAuthnRegistrationClientData({
      expectedChallenge: challenge,
      clientDataJsonB64u: regClientData,
      allowedOrigins: ['https://evil.example'],
    }).ok,
    false
  );

  // --- Minimal CBOR encoder used only to build a realistic "none" attestation.
  const cborHead = (major: number, length: number): Buffer => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 256) return Buffer.from([(major << 5) | 24, length]);
    if (length < 65536) {
      const b = Buffer.alloc(3);
      b[0] = (major << 5) | 25;
      b.writeUInt16BE(length, 1);
      return b;
    }
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(length, 1);
    return b;
  };
  const cborText = (s: string) => Buffer.concat([cborHead(3, Buffer.byteLength(s)), Buffer.from(s)]);
  const cborBytes = (b: Buffer) => Buffer.concat([cborHead(2, b.length), b]);
  const cborUint = (n: number) => cborHead(0, n);
  const cborNeg = (n: number) => cborHead(1, -1 - n);
  const cborMap = (entries: Array<[Buffer, Buffer]>) =>
    Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [k, v])]);

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiB64 = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string; y?: string };
  const x = Buffer.from(jwk.x || '', 'base64url');
  const y = Buffer.from(jwk.y || '', 'base64url');
  const coseKey = cborMap([
    [cborUint(1), cborUint(2)], // kty: EC2
    [cborUint(3), cborNeg(-7)], // alg: ES256
    [cborNeg(-1), cborUint(1)], // crv: P-256
    [cborNeg(-2), cborBytes(x)],
    [cborNeg(-3), cborBytes(y)],
  ]);
  const credentialId = crypto.randomBytes(16);
  const credentialIdLength = Buffer.alloc(2);
  credentialIdLength.writeUInt16BE(credentialId.length);
  const authData = Buffer.concat([
    crypto.createHash('sha256').update('localhost').digest(),
    Buffer.from([0x41]), // user presence + attested credential data
    Buffer.alloc(4), // sign count
    Buffer.alloc(16), // AAGUID
    credentialIdLength,
    credentialId,
    coseKey,
  ]);
  const attestationObject = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), Buffer.from([0xa0])],
    [cborText('authData'), cborBytes(authData)],
  ]);

  const registration = verifyWebAuthnRegistration({
    expectedChallenge: challenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u: regClientData,
    attestationObjectB64u: bufferToBase64Url(attestationObject),
  });
  assert.equal(registration.ok, true, registration.error);
  assert.equal(registration.credentialId, bufferToBase64Url(credentialId));
  assert.equal(registration.publicKeySpkiB64, spkiB64);
  assert.equal(registration.signCount, 0);

  // Attestation for a different RP ID must be rejected.
  const wrongRpAuthData = Buffer.from(authData);
  crypto.createHash('sha256').update('evil.example').digest().copy(wrongRpAuthData, 0);
  const wrongRpAttestation = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), Buffer.from([0xa0])],
    [cborText('authData'), cborBytes(wrongRpAuthData)],
  ]);
  const wrongRp = verifyWebAuthnRegistration({
    expectedChallenge: challenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u: regClientData,
    attestationObjectB64u: bufferToBase64Url(wrongRpAttestation),
  });
  assert.equal(wrongRp.ok, false);

  // Unsupported/forged attestation format is rejected rather than trusted.
  const packedAttestation = cborMap([
    [cborText('fmt'), cborText('packed')],
    [cborText('attStmt'), Buffer.from([0xa0])],
    [cborText('authData'), cborBytes(authData)],
  ]);
  const packed = verifyWebAuthnRegistration({
    expectedChallenge: challenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u: regClientData,
    attestationObjectB64u: bufferToBase64Url(packedAttestation),
  });
  assert.equal(packed.ok, false);

  const authChallenge = generateWebAuthnChallenge();
  const clientDataRaw = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: authChallenge, origin: 'http://localhost:3000' }));
  const clientDataJsonB64u = bufferToBase64Url(clientDataRaw);

  const buildAuthData = (flagsByte: number, counter: number, rpId = 'localhost') => {
    const rpIdHash = crypto.createHash('sha256').update(rpId).digest();
    const buf = Buffer.alloc(37);
    rpIdHash.copy(buf, 0);
    buf[32] = flagsByte;
    buf.writeUInt32BE(counter, 33);
    return buf;
  };

  const signAssertion = (authData: Buffer, cDataRaw: Buffer) => {
    const clientDataHash = crypto.createHash('sha256').update(cDataRaw).digest();
    const signedPayload = Buffer.concat([authData, clientDataHash]);
    return bufferToBase64Url(crypto.sign('sha256', signedPayload, privateKey));
  };

  const validAuthData = buildAuthData(0x01, 5);
  const validSig = signAssertion(validAuthData, clientDataRaw);

  const okRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u,
    authenticatorDataB64u: bufferToBase64Url(validAuthData),
    signatureB64u: validSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 2,
  });
  assert.equal(okRes.ok, true, okRes.error);
  assert.equal(okRes.newSignCount, 5);

  // Reject an assertion from a different origin.
  const evilClientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: authChallenge, origin: 'https://evil.example' }));
  const evilSig = signAssertion(validAuthData, evilClientData);
  const evilOriginRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u: bufferToBase64Url(evilClientData),
    authenticatorDataB64u: bufferToBase64Url(validAuthData),
    signatureB64u: evilSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 2,
  });
  assert.equal(evilOriginRes.ok, false);

  // Reject an assertion whose authenticator data is bound to another RP ID.
  const wrongRpAssertionData = buildAuthData(0x01, 6, 'evil.example');
  const wrongRpSig = signAssertion(wrongRpAssertionData, clientDataRaw);
  const wrongRpRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u,
    authenticatorDataB64u: bufferToBase64Url(wrongRpAssertionData),
    signatureB64u: wrongRpSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 2,
  });
  assert.equal(wrongRpRes.ok, false);

  // Reject cloned / non-incrementing counter
  const cloneRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u,
    authenticatorDataB64u: bufferToBase64Url(validAuthData),
    signatureB64u: validSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 5,
  });
  assert.equal(cloneRes.ok, false);

  // Reject missing User Presence flag
  const noUpData = buildAuthData(0x00, 6);
  const noUpSig = signAssertion(noUpData, clientDataRaw);
  const noUpRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u,
    authenticatorDataB64u: bufferToBase64Url(noUpData),
    signatureB64u: noUpSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 2,
  });
  assert.equal(noUpRes.ok, false);

  // Reject tampered signature
  const badSigRes = verifyWebAuthnAssertion({
    expectedChallenge: authChallenge,
    expectedRpId: 'localhost',
    allowedOrigins: ['http://localhost:3000'],
    clientDataJsonB64u,
    authenticatorDataB64u: bufferToBase64Url(buildAuthData(0x01, 7)),
    signatureB64u: validSig,
    publicKeySpkiB64: spkiB64,
    previousSignCount: 2,
  });
  assert.equal(badSigRes.ok, false);
});

test('WebAuthn relying-party config requires explicit origins and never wildcards preview hosts', () => {
  const unconfigured = resolveWebAuthnConfig({});
  assert.equal(unconfigured.rpId, 'localhost');
  assert.equal(unconfigured.originConfigured, false);
  assert.deepEqual(unconfigured.origins, ['http://localhost:3000']);

  const configured = resolveWebAuthnConfig({
    APP_URL: 'https://messenger.example.com',
    WEBAUTHN_ORIGINS: 'https://preview.messenger.example.com',
  });
  assert.equal(configured.rpId, 'messenger.example.com');
  assert.equal(configured.originConfigured, true);
  assert.ok(configured.origins.includes('https://messenger.example.com'));
  assert.ok(configured.origins.includes('https://preview.messenger.example.com'));

  const crossDomain = resolveWebAuthnConfig({
    APP_URL: 'https://messenger.example.com',
    WEBAUTHN_ORIGINS: 'https://evil.example.com',
  });
  assert.equal(crossDomain.origins.includes('https://evil.example.com'), false);

  // Plain HTTP is accepted only for loopback development, never for a public host.
  const insecure = resolveWebAuthnConfig({ APP_URL: 'http://messenger.example.com' });
  assert.equal(insecure.originConfigured, false);
  assert.equal(insecure.origins.includes('http://messenger.example.com'), false);

  const wildcard = resolveWebAuthnConfig({ WEBAUTHN_ORIGINS: '*', APP_URL: '' });
  assert.equal(wildcard.origins.includes('*'), false);

  const render = resolveWebAuthnConfig({ RENDER_EXTERNAL_URL: 'https://messenger-pro.onrender.com' });
  assert.equal(render.rpId, 'messenger-pro.onrender.com');
  assert.equal(render.originConfigured, true);
  assert.deepEqual(render.origins, ['https://messenger-pro.onrender.com']);
});

test('Supabase config detection, identity conflict checks, and unconfigured health probe fail cleanly without leaking secrets', async () => {
  assert.equal(isSupabaseConfigured({}), false);
  assert.equal(isSupabaseConfigured({ SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon' }), true);

  const unconfigured = await probeSupabaseHealth({});
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.serviceRoleConfigured, false);
  assert.equal(unconfigured.reachable, false);
  assert.equal(unconfigured.authHealthy, false);
  assert.equal(unconfigured.authAdminReady, false);
  assert.equal(unconfigured.profilesTableReady, false);
  assert.equal(unconfigured.rlsStatus.enforcedForAnon, false);
  assert.ok(unconfigured.error);

  const conflict = await checkSupabaseIdentityConflict('+14155550199', 'test_user', null, {});
  assert.deepEqual(conflict, { configured: false, phoneConflict: false, usernameConflict: false });

  const usernameCheck = await isSupabaseUsernameTaken('elena_vance', null, {});
  assert.deepEqual(usernameCheck, { checked: false, taken: false });

  const reg = await registerPendingSupabaseAccount(
    { localUserId: 'usr_1', phoneE164: '+14155550199', username: 'test_user', displayName: 'Test User', password: 'StrongPassword!123' },
    {}
  );
  assert.equal(reg.synced, false);

  const act = await activateSupabaseAccount(
    { supabaseUserId: 'uuid-1', phoneE164: '+14155550199', username: 'test_user', displayName: 'Test User' },
    {}
  );
  assert.equal(act.synced, false);
});

test('Supabase-only accounts sign in by @username, case, and phone; pending stays pending; wrong password fails', async () => {
  type MockProfile = {
    id: string;
    username: string;
    username_lower: string | null;
    display_name: string;
    phone: string | null;
    email: string | null;
    bio: string;
    status: string;
  };
  type MockAuthUser = {
    id: string;
    phone?: string;
    email?: string;
    phone_confirmed_at?: string | null;
    user_metadata?: Record<string, unknown>;
  };

  const profiles: MockProfile[] = [
    {
      id: 'uuid-alice',
      username: 'Alice',
      username_lower: 'alice',
      display_name: 'Alice Example',
      phone: '+14155550111',
      email: null,
      bio: '',
      status: 'ACTIVE',
    },
    {
      id: 'uuid-bob',
      username: 'bob',
      username_lower: 'bob',
      display_name: 'Bob Pending',
      phone: '+14155550112',
      email: null,
      bio: '',
      status: 'PENDING_VERIFICATION',
    },
    {
      id: 'uuid-charlie',
      username: 'Charlie',
      username_lower: null,
      display_name: 'Charlie Legacy',
      phone: '+14155550113',
      email: null,
      bio: '',
      status: 'ACTIVE',
    },
  ];
  const authUsers = new Map<string, MockAuthUser>([
    ['uuid-alice', { id: 'uuid-alice', phone: '+14155550111', phone_confirmed_at: '2026-01-01T00:00:00.000Z', user_metadata: { role: 'admin' } }],
    ['uuid-bob', { id: 'uuid-bob', phone: '+14155550112', phone_confirmed_at: null, user_metadata: {} }],
    ['uuid-charlie', { id: 'uuid-charlie', phone: '+14155550113', phone_confirmed_at: '2026-01-01T00:00:00.000Z', user_metadata: {} }],
    [
      'uuid-dana',
      {
        id: 'uuid-dana',
        phone: '+14155550114',
        phone_confirmed_at: '2026-01-01T00:00:00.000Z',
        user_metadata: { username: 'Dana', username_lower: 'dana', display_name: 'Dana Authonly', account_status: 'active' },
      },
    ],
  ]);
  const passwords = new Map<string, { id: string; password: string; confirmed: boolean }>([
    ['+14155550111', { id: 'uuid-alice', password: 'Correct#Pass123', confirmed: true }],
    ['+14155550112', { id: 'uuid-bob', password: 'Correct#Pass123', confirmed: false }],
    ['+14155550113', { id: 'uuid-charlie', password: 'Correct#Pass123', confirmed: true }],
    ['+14155550114', { id: 'uuid-dana', password: 'Correct#Pass123', confirmed: true }],
  ]);
  let capturedProfileUpsert: Record<string, unknown> | null = null;
  let capturedProfilePatch: Record<string, unknown> | null = null;
  let capturedAuthCreate: Record<string, unknown> | null = null;

  const readBody = (req: http.IncomingMessage) =>
    new Promise<Record<string, any>>((resolve) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(data || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  const mockServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && url.pathname === '/rest/v1/profiles') {
      let rows = profiles;
      const phoneFilter = url.searchParams.get('phone');
      const usernameLowerFilter = url.searchParams.get('username_lower');
      const usernameFilter = url.searchParams.get('username');
      if (phoneFilter?.startsWith('eq.')) {
        const target = phoneFilter.slice(3);
        rows = profiles.filter((p) => p.phone === target);
      } else if (phoneFilter?.startsWith('like.')) {
        const suffix = phoneFilter.slice(5).replace(/^\*/, '');
        rows = profiles.filter((p) => (p.phone || '').replace(/\D/g, '').endsWith(suffix));
      } else if (usernameLowerFilter?.startsWith('eq.')) {
        const target = usernameLowerFilter.slice(3);
        rows = profiles.filter((p) => p.username_lower === target);
      } else if (usernameFilter?.startsWith('ilike.')) {
        const target = usernameFilter.slice(6).toLowerCase();
        rows = profiles.filter((p) => String(p.username || '').toLowerCase() === target);
      } else {
        rows = [];
      }
      send(200, rows);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/auth/v1/admin/users') {
      send(200, { users: Array.from(authUsers.values()) });
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/auth/v1/admin/users/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop() || '');
      const user = authUsers.get(id);
      if (!user) send(404, { message: 'User not found' });
      else send(200, user);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/auth/v1/token') {
      const body = await readBody(req);
      const credential = passwords.get(String(body.phone || body.email || ''));
      if (!credential || credential.password !== body.password) {
        send(400, { code: 'invalid_credentials', error_description: 'Invalid login credentials' });
        return;
      }
      if (!credential.confirmed) {
        send(400, { code: 'phone_not_confirmed', message: 'Phone not confirmed' });
        return;
      }
      send(200, { user: { id: credential.id } });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/auth/v1/admin/users') {
      const body = await readBody(req);
      capturedAuthCreate = body;
      const id = 'uuid-new-user';
      authUsers.set(id, {
        id,
        phone: body.phone,
        phone_confirmed_at: null,
        user_metadata: body.user_metadata || {},
      });
      send(200, { id });
      return;
    }

    if ((req.method === 'POST' || req.method === 'PATCH') && url.pathname === '/rest/v1/profiles') {
      const body = await readBody(req);
      if (Object.prototype.hasOwnProperty.call(body, 'username_lower')) {
        send(400, {
          code: '428C9',
          message:
            'Column "username_lower" is a generated column; cannot insert a non-DEFAULT value into column "username_lower".',
        });
        return;
      }
      if (req.method === 'POST') {
        capturedProfileUpsert = body;
        send(201, [body]);
      } else {
        capturedProfilePatch = body;
        send(200, [body]);
      }
      return;
    }

    send(404, { message: 'Not found' });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const env = {
    SUPABASE_URL: `http://127.0.0.1:${port}`,
    SUPABASE_ANON_KEY: 'anon-test-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  };

  try {
    assert.equal(mapSupabaseAccountStatus('ACTIVE'), 'active');
    assert.equal(mapSupabaseAccountStatus('PENDING_VERIFICATION'), 'pending_verification');
    assert.equal(mapSupabaseAccountStatus('banned'), 'suspended');

    const alice = await authenticateSupabaseAccount(parseLoginIdentifier('@ALICE'), 'Correct#Pass123', env);
    assert.equal(alice.found, true);
    assert.equal(alice.verified, true);
    assert.equal(alice.accountStatus, 'active');
    assert.equal(alice.supabaseUserId, 'uuid-alice');
    assert.equal(alice.profile?.usernameLower, 'alice');

    const aliceByPhone = await authenticateSupabaseAccount(
      parseLoginIdentifier('+1 (415) 555-0111'),
      'Correct#Pass123',
      env
    );
    assert.equal(aliceByPhone.found, true);
    assert.equal(aliceByPhone.verified, true);
    assert.equal(aliceByPhone.supabaseUserId, 'uuid-alice');

    const legacyCase = await authenticateSupabaseAccount(parseLoginIdentifier('cHaRlIe'), 'Correct#Pass123', env);
    assert.equal(legacyCase.found, true);
    assert.equal(legacyCase.verified, true);
    assert.equal(legacyCase.supabaseUserId, 'uuid-charlie');

    const wrongPassword = await authenticateSupabaseAccount(parseLoginIdentifier('alice'), 'Wrong#Pass123', env);
    assert.equal(wrongPassword.found, true);
    assert.equal(wrongPassword.verified, false);

    const pending = await authenticateSupabaseAccount(parseLoginIdentifier('bob'), 'Correct#Pass123', env);
    assert.equal(pending.found, true);
    assert.equal(pending.verified, true);
    assert.equal(pending.requiresConfirmation, true);
    assert.equal(pending.accountStatus, 'pending_verification');

    const missing = await authenticateSupabaseAccount(parseLoginIdentifier('missing_user'), 'Correct#Pass123', env);
    assert.equal(missing.found, false);
    assert.equal(missing.verified, false);

    const authOnly = await authenticateSupabaseAccount(parseLoginIdentifier('@DANA'), 'Correct#Pass123', env);
    assert.equal(authOnly.found, true);
    assert.equal(authOnly.verified, true);
    assert.equal(authOnly.supabaseUserId, 'uuid-dana');
    assert.equal(authOnly.profile?.usernameLower, 'dana');
    assert.equal(authOnly.accountStatus, 'active');

    const authOnlyWrong = await authenticateSupabaseAccount(parseLoginIdentifier('dana'), 'Wrong#Pass123', env);
    assert.equal(authOnlyWrong.found, true);
    assert.equal(authOnlyWrong.verified, false);

    const registered = await registerPendingSupabaseAccount(
      {
        localUserId: 'usr_test',
        phoneE164: '+14155550199',
        username: 'Test_User',
        displayName: 'Test User',
        password: 'Correct#Pass123',
      },
      env
    );
    assert.equal(registered.synced, true);
    const profileUpsert = capturedProfileUpsert as Record<string, unknown> | null;
    assert.equal(profileUpsert?.username, 'Test_User');
    assert.equal(Object.prototype.hasOwnProperty.call(profileUpsert || {}, 'username_lower'), false);
    const createdAuth = capturedAuthCreate as { user_metadata?: Record<string, unknown> } | null;
    assert.equal(createdAuth?.user_metadata?.username_lower, 'test_user');

    const updated = await syncSupabaseProfileUpdate(
      {
        supabaseUserId: 'uuid-alice',
        username: 'Alice_Renamed',
        displayName: 'Alice Renamed',
        bio: 'Updated bio',
      },
      env
    );
    assert.equal(updated.synced, true);
    const profilePatch = capturedProfilePatch as Record<string, unknown> | null;
    assert.equal(profilePatch?.username, 'Alice_Renamed');
    assert.equal(Object.prototype.hasOwnProperty.call(profilePatch || {}, 'username_lower'), false);
  } finally {
    await new Promise<void>((resolve, reject) => mockServer.close((err) => (err ? reject(err) : resolve())));
  }
});

test('TURN URI parser, RFC-5766 Allocate probe packet, and live UDP TURN handshake probe succeed without leaking credentials', async () => {
  assert.deepEqual(parseTurnEndpoint('turn:relay.example.com:3478?transport=udp'), {
    scheme: 'turn',
    host: 'relay.example.com',
    port: 3478,
    transport: 'udp',
  });
  assert.deepEqual(parseTurnEndpoint('turns:relay.example.com'), {
    scheme: 'turns',
    host: 'relay.example.com',
    port: 5349,
    transport: 'tls',
  });

  const { packet, txId } = buildTurnAllocateProbePacket();
  assert.equal(packet.length, 28);
  assert.equal(packet.readUInt16BE(0), 0x0003);
  assert.equal(packet.readUInt32BE(4), 0x2112a442);
  assert.equal(packet.subarray(8, 20).equals(txId), true);

  const emptyProbe = await probeTurnRelay({});
  assert.equal(emptyProbe.configured, false);
  assert.equal(emptyProbe.turnResponding, false);

  // Spin up local UDP responder mimicking RFC 5766 401 Allocate Challenge -> 0x0103 Allocate Success
  const udpServer = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => udpServer.bind(0, '127.0.0.1', resolve));
  const addr = udpServer.address();

  udpServer.on('message', (msg, rinfo) => {
    const hasIntegrity = msg.length > 48; // Step-2 packet includes USERNAME, REALM, NONCE, MESSAGE-INTEGRITY
    if (!hasIntegrity) {
      const realm = Buffer.from('messengerpro.local', 'utf8');
      const nonce = Buffer.from('nonce123', 'utf8');
      const pad4 = (len: number) => len + ((4 - (len % 4)) % 4);
      const rAttr = Buffer.alloc(4 + pad4(realm.length));
      rAttr.writeUInt16BE(0x0014, 0);
      rAttr.writeUInt16BE(realm.length, 2);
      realm.copy(rAttr, 4);
      const nAttr = Buffer.alloc(4 + pad4(nonce.length));
      nAttr.writeUInt16BE(0x0015, 0);
      nAttr.writeUInt16BE(nonce.length, 2);
      nonce.copy(nAttr, 4);

      const header = Buffer.alloc(20);
      header.writeUInt16BE(0x0113, 0); // Allocate Error Response (401 Challenge)
      header.writeUInt16BE(rAttr.length + nAttr.length, 2);
      header.writeUInt32BE(0x2112a442, 4);
      msg.subarray(8, 20).copy(header, 8);
      udpServer.send(Buffer.concat([header, rAttr, nAttr]), rinfo.port, rinfo.address);
    } else {
      const resp = Buffer.alloc(20);
      resp.writeUInt16BE(0x0103, 0); // Allocate Success Response
      resp.writeUInt16BE(0, 2);
      resp.writeUInt32BE(0x2112a442, 4);
      msg.subarray(8, 20).copy(resp, 8);
      udpServer.send(resp, rinfo.port, rinfo.address);
    }
  });

  try {
    const probe = await probeTurnRelay({
      TURN_SERVER_URL: `turn:127.0.0.1:${addr.port}?transport=udp`,
      TURN_USERNAME: 'probe-user',
      TURN_CREDENTIAL: 'probe-secret-never-leaked',
    });
    assert.equal(probe.configured, true);
    assert.equal(probe.reachable, true);
    assert.equal(probe.turnResponding, true);
    assert.equal(probe.authenticated, true);
    assert.equal(probe.endpoints[0].responseCode, '0x0103');
    assert.equal(JSON.stringify(probe).includes('probe-secret-never-leaked'), false);
    assert.equal(JSON.stringify(probe).includes('probe-user'), false);
  } finally {
    udpServer.close();
  }
});



// ---------------------------------------------------------------------------
// Internet-only phone identity, passkey / trusted-device access, App Lock
// ---------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  APPROVAL_TTL_MS,
  PHONE_VERIFICATION_NOTICE,
  consumeApproval,
  consumeChallenge,
  createApprovalRecord,
  decideApproval,
  effectiveApprovalStatus,
  phoneVerificationStatus,
} from '../../server/deviceAuth';
import {
  defaultAppLockState,
  hashAppLockSecret,
  validateAppLockSecret,
  validatePatternSecret,
  validatePinSecret,
  verifyAppLockSecret,
} from '../../server/appLock';

const repoFile = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

test('SMS-first registration and passkey/trusted-device sign-in coexist with retired password routes', () => {
  const server = repoFile('server.ts');
  const authFlow = repoFile('src/components/AuthFlow.tsx');
  const otpEdge = repoFile('supabase/functions/otp-dispatch/index.ts');

  // Real SMS registration endpoints exist; passkey sign-in is unchanged.
  assert.match(server, /app\.post\('\/api\/auth\/otp\/request', async/);
  assert.match(server, /app\.post\('\/api\/auth\/otp\/verify', async/);
  assert.match(server, /app\.post\('\/api\/auth\/registration\/options'/);
  assert.match(server, /app\.post\('\/api\/auth\/registration\/verify'/);
  assert.match(server, /\/api\/auth\/login\/passkey/);
  assert.match(server, /\/api\/auth\/device-approvals\/:id\/consume/);
  assert.match(server, /app\.post\('\/api\/auth\/login', async \(_req, res\) => \{\s*res\.status\(410\)/);
  assert.match(server, /app\.post\('\/api\/auth\/register', async \(_req, res\) => \{\s*res\.status\(410\)/);

  // The retired Supabase edge bridge must not create a second SMS path.
  assert.doesNotMatch(otpEdge, /signInWithOtp/);
  assert.doesNotMatch(otpEdge, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(otpEdge, /status: 410/);

  // The client uses SMS for new accounts, then passkeys/trusted devices for access.
  assert.doesNotMatch(authFlow, /type="password"/i);
  assert.doesNotMatch(authFlow, /\/api\/auth\/login'/);
  assert.doesNotMatch(authFlow, /\bTOTP\b/i);
  assert.doesNotMatch(authFlow, /authenticator/i);
  assert.match(authFlow, /\/api\/auth\/otp\/request/);
  assert.match(authFlow, /\/api\/auth\/otp\/verify/);
  assert.match(authFlow, /\/api\/auth\/webauthn\/register-verify/);
  assert.match(authFlow, /enrollPasskey/);
  assert.match(authFlow, /\/api\/auth\/login\/passkey/);
  assert.match(authFlow, /\/api\/auth\/device-approvals\/request/);
});

test('Registration enforces one account per phone and reports duplicate accounts', () => {
  const server = repoFile('server.ts');
  const registration = server.slice(
    server.indexOf("app.post('/api/auth/registration/options'"),
    server.indexOf("app.post('/api/auth/registration/verify'")
  );
  assert.match(registration, /SELECT \* FROM users WHERE phone_e164 = \?/);
  assert.match(registration, /status\(409\)/);
  assert.match(registration, /existingAccount: true/);
  assert.match(registration, /phoneVerificationNotice/);
  assert.match(registration, /isRateLimited/);
});

test('SMS provider config fails closed without real server-only credentials', () => {
  assert.equal(resolveSmsProviderConfig({}).enabled, false);
  assert.match(resolveSmsProviderConfig({}).reason, /not configured/);
  assert.equal(
    resolveSmsProviderConfig({ SMS_PROVIDER: 'generic', SMS_PROVIDER_URL: 'https://sms.example.test/send' }).enabled,
    false
  );
  assert.equal(
    resolveSmsProviderConfig({
      SMS_PROVIDER: 'generic',
      SMS_PROVIDER_URL: 'http://sms.example.test/send',
      SMS_PROVIDER_API_KEY: 'real-key',
    }).enabled,
    false
  );
  const enabled = resolveSmsProviderConfig({
    SMS_PROVIDER: 'generic',
    SMS_PROVIDER_URL: 'https://sms.example.test/send/',
    SMS_PROVIDER_API_KEY: 'real-key',
    SMS_PROVIDER_SENDER: 'MessengerPro',
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.url, 'https://sms.example.test/send');
});

test('SMS OTP codes are random, keyed-hashed, expiring, attempt-limited and single-use', () => {
  const env = { SESSION_SECRET: 'otp-unit-secret' };
  const code = generateOtpCode();
  assert.match(code, /^\d{6}$/);
  assert.notEqual(generateOtpCode(), generateOtpCode());
  const codeHash = hashOtpCode(code, env);
  assert.notEqual(codeHash, code);
  assert.equal(verifyOtpCode(codeHash, code, env), true);
  assert.equal(verifyOtpCode(codeHash, code, { SESSION_SECRET: 'different-secret' }), false);
  assert.equal(verifyOtpCode(codeHash, '12345', env), false);

  const now = Date.parse('2026-12-04T00:00:00.000Z');
  const base = {
    id: 'otp_1',
    phoneE164: '+26876123456',
    codeHash,
    attempts: 0,
    status: 'pending',
    expiresAt: new Date(now + OTP_TTL_MS).toISOString(),
    consumedAt: null as string | null,
    purpose: 'registration',
  };
  assert.equal(evaluateOtpAttempt(base, '000000', now, OTP_MAX_ATTEMPTS, env).ok, false);
  const firstWrong = evaluateOtpAttempt(base, '000000', now, OTP_MAX_ATTEMPTS, env);
  assert.equal(firstWrong.ok, false);
  assert.equal(firstWrong.attemptsUsed, 1);
  assert.equal(evaluateOtpAttempt({ ...base, attempts: OTP_MAX_ATTEMPTS }, code, now, OTP_MAX_ATTEMPTS, env).ok, false);
  const expired = evaluateOtpAttempt(base, code, now + OTP_TTL_MS + 1, OTP_MAX_ATTEMPTS, env);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');
  assert.equal(evaluateOtpAttempt({ ...base, purpose: 'login' }, code, now, OTP_MAX_ATTEMPTS, env).ok, false);
  const valid = evaluateOtpAttempt(base, code, now, OTP_MAX_ATTEMPTS, env);
  assert.equal(valid.ok, true);
  assert.equal(evaluateOtpAttempt({ ...base, status: 'verified', consumedAt: new Date(now).toISOString() }, code, now, OTP_MAX_ATTEMPTS, env).ok, false);
  assert.equal(OTP_RESEND_COOLDOWN_MS, 60_000);
});

test('OTP endpoints return JSON-only failures and never expose a code or provider secret', () => {
  const server = repoFile('server.ts');
  const request = server.slice(server.indexOf("app.post('/api/auth/otp/request'"), server.indexOf("app.post('/api/auth/otp/verify'"));
  const verify = server.slice(server.indexOf("app.post('/api/auth/otp/verify'"), server.indexOf("app.post('/api/auth/registration/options'"));
  const api = repoFile('src/lib/api.ts');

  assert.match(request, /status\(503\)\.json/);
  assert.match(request, /code: 'sms_provider_not_configured'/);
  assert.match(request, /status\(502\)\.json/);
  assert.match(request, /status\(429\)\.json/);
  assert.match(request, /status\(409\)\.json/);
  assert.match(request, /hashOtpCode\(code, process\.env\)/);
  assert.doesNotMatch(request, /res\.status\(200\)\.json\(\{[^}]*\bcode:/);
  assert.match(verify, /\\d\{6\}/);
  assert.match(verify, /evaluateOtpAttempt/);
  assert.match(verify, /status = 'verified'/);
  assert.match(verify, /1, 1, 'verified', 'sms'/);
  assert.match(verify, /phone_verified/);
  assert.doesNotMatch(verify, /password_hash/);
  assert.match(api, /returned an HTML page instead of JSON/);
});

test('Unknown API routes never fall back to the HTML SPA shell', () => {
  const server = repoFile('server.ts');
  const fallback = server.slice(server.indexOf("app.use('/api/*'", server.indexOf('async function startServer')));
  assert.match(fallback, /res\.status\(404\)\.json/);
  assert.match(fallback, /code: 'api_not_found'/);
  assert.ok(fallback.indexOf("app.use('/api/*'") < fallback.indexOf('express.static'), 'JSON API fallback must precede static hosting');
});

test('+268 registration uses E.164 normalization and existing numbers cannot be re-registered', () => {
  const sz = validatePhoneNumber('+268', '7612 3456');
  assert.equal(sz.valid, true);
  assert.equal(sz.e164, '+26876123456');

  const server = repoFile('server.ts');
  const request = server.slice(server.indexOf("app.post('/api/auth/otp/request'"), server.indexOf("app.post('/api/auth/otp/verify'"));
  assert.match(request, /phoneFromAuthBody\(req\.body as Record<string, unknown>\)/);
  assert.match(request, /SELECT 1 FROM users WHERE phone_e164 = \?/);
  assert.match(request, /existingAccount: true/);
  assert.match(request, /sendSmsOtp/);
  assert.match(request, /maskPhoneDisplay/);

  const migration = repoFile('supabase/migrations/202612040012_mp_sms_otp_registration.sql');
  assert.match(migration, /ADD COLUMN IF NOT EXISTS purpose/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS resend_available_at/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS consumed_at/);
  assert.doesNotMatch(migration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
});

test('Trusted-device approvals reject self-approval, expire, bind purpose, and are single-use', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const record = createApprovalRecord({ id: 'aprv_1', userId: 'usr_1', purpose: 'login', nowMs: now });
  assert.equal(record.status, 'pending');
  assert.equal(Date.parse(record.expiresAt) - now, APPROVAL_TTL_MS);

  // The unauthenticated requesting browser cannot approve itself.
  assert.equal(decideApproval(record, 'approved', 'usr_attacker', now).ok, false);
  assert.equal(decideApproval(record, 'approved', '', now).ok, false);

  // Wrong purpose cannot be consumed even after approval.
  const approved = decideApproval(record, 'approved', 'usr_1', now);
  assert.equal(approved.ok, true);
  assert.equal(consumeApproval(approved.value!, 'recovery', now).ok, false);

  // Approved requests can be consumed exactly once.
  const consumed = consumeApproval(approved.value!, 'login', now);
  assert.equal(consumed.ok, true);
  assert.equal(consumed.status, 'consumed');
  assert.equal(consumeApproval(consumed.value!, 'login', now).ok, false);
  assert.equal(consumeApproval(consumed.value!, 'login', now).status, 'consumed');

  // Expired and rejected requests never become usable.
  const expired = createApprovalRecord({ id: 'aprv_2', userId: 'usr_1', purpose: 'login', nowMs: now - APPROVAL_TTL_MS - 1 });
  assert.equal(effectiveApprovalStatus(expired, now), 'expired');
  assert.equal(decideApproval(expired, 'approved', 'usr_1', now).ok, false);
  const rejected = decideApproval(record, 'rejected', 'usr_1', now);
  assert.equal(rejected.status, 'rejected');
  assert.equal(consumeApproval(rejected.value!, 'login', now).ok, false);
});

test('Passkey challenges are purpose-bound, expiring, and single-use', () => {
  const now = Date.now();
  const base = {
    id: 'chl_1',
    purpose: 'webauthn_auth',
    challenge: 'random-challenge',
    userId: 'usr_1',
    phoneE164: null as string | null,
    expiresAt: new Date(now + 60_000).toISOString(),
    consumedAt: null as string | null,
  };
  assert.equal(consumeChallenge(undefined, 'webauthn_auth', now).ok, false);
  assert.equal(consumeChallenge(base, 'webauthn_register', now).ok, false);
  const first = consumeChallenge(base, 'webauthn_auth', now);
  assert.equal(first.ok, true);
  assert.ok(first.value?.consumedAt);
  assert.equal(consumeChallenge(first.value, 'webauthn_auth', now).ok, false);
  const expired = { ...base, expiresAt: new Date(now - 1).toISOString() };
  assert.equal(consumeChallenge(expired, 'webauthn_auth', now).ok, false);
});

test('Typed phone numbers are never claimed as telecom-verified', () => {
  for (const legacyFlag of [true, false, 1, '1', null, undefined]) {
    assert.deepEqual(phoneVerificationStatus(legacyFlag), {
      phone_verified: false,
      phone_verification_status: 'unverified',
      phone_verification_method: 'none',
    });
  }
  assert.match(PHONE_VERIFICATION_NOTICE, /SMS code/);
  assert.match(PHONE_VERIFICATION_NOTICE, /unverified/);
});

test('App Lock defaults to OFF and validates only 4-6 digit PINs or 4-9 unique pattern dots', () => {
  assert.deepEqual(defaultAppLockState(), { enabled: false, mode: null });

  assert.equal(validatePinSecret('1234').valid, true);
  assert.equal(validatePinSecret('123456').valid, true);
  assert.equal(validatePinSecret('123').valid, false);
  assert.equal(validatePinSecret('1234567').valid, false);
  assert.equal(validatePinSecret('12a4').valid, false);

  assert.equal(validatePatternSecret('0123').valid, true);
  assert.equal(validatePatternSecret('012345678').valid, true);
  assert.equal(validatePatternSecret('012').valid, false);
  assert.equal(validatePatternSecret('0012').valid, false);
  assert.equal(validateAppLockSecret('pattern', '0-1-2-3').valid, true);
  assert.equal(validateAppLockSecret('pin', '1234').mode, 'pin');
  assert.equal(validateAppLockSecret('nonsense', '1234').valid, false);
});

test('App Lock secrets are salted-hashed and never stored in plaintext', () => {
  const pinHash = hashAppLockSecret('pin', '2468');
  assert.notEqual(pinHash, '2468');
  assert.equal(pinHash.includes('2468'), false);
  assert.equal(verifyAppLockSecret('pin', '2468', pinHash), true);
  assert.equal(verifyAppLockSecret('pin', '1357', pinHash), false);
  assert.equal(verifyAppLockSecret('pattern', '0123', pinHash), false);
  assert.equal(verifyAppLockSecret('pin', '2468', null), false);

  const patternHash = hashAppLockSecret('pattern', '012345');
  assert.equal(verifyAppLockSecret('pattern', '012345', patternHash), true);
  assert.equal(verifyAppLockSecret('pattern', '543210', patternHash), false);

  // Different secrets must not share a hash (salt is random per call).
  assert.notEqual(hashAppLockSecret('pin', '2468'), hashAppLockSecret('pin', '2468'));
});

test('Database migrations are additive and preserve existing users and feature registry', () => {
  const db = repoFile('server/db.ts');
  assert.equal(/\bDROP\s+TABLE\b/i.test(db), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(db), false);
  assert.equal(/\bTRUNCATE\b/i.test(db), false);
  assert.match(db, /CREATE TABLE IF NOT EXISTS users/);
  assert.match(db, /CREATE TABLE IF NOT EXISTS auth_challenges/);
  assert.match(db, /ALTER TABLE users ADD COLUMN phone_verification_status/);
  assert.match(db, /ALTER TABLE users ADD COLUMN app_lock_enabled/);
  assert.match(db, /ALTER TABLE users ADD COLUMN app_lock_mode/);

  // Feature IDs remain intact in the 1,000-entry registry.
  assert.equal(FEATURE_REGISTRY.length, 1000);
  assert.equal(FEATURE_REGISTRY[0].id, 'MP-0001');
  assert.equal(FEATURE_REGISTRY[999].id, 'MP-1000');
});

test('Passwordless Supabase sync never writes the generated profiles.username_lower column', () => {
  const supabase = repoFile('server/supabase.ts');
  const start = supabase.indexOf('export async function syncPasswordlessSupabaseAccount');
  assert.ok(start > 0);
  const end = supabase.indexOf('export async function registerPendingSupabaseAccount', start);
  const fn = supabase.slice(start, end);
  assert.match(fn, /phone_confirm: params\.phoneVerified === true/);
  assert.match(fn, /phone_verification_status: params\.phoneVerified \? 'verified' : 'unverified'/);
  // Passkey-only accounts stay explicitly unverified; SMS registration opts in.
  const pending = supabase.slice(supabase.indexOf('export async function registerPendingSupabaseAccount'));
  assert.match(pending, /phone_confirm: false/);
  assert.match(fn, /profiles\?on_conflict=id/);
  assert.doesNotMatch(fn, /username_lower\s*:/);
  assert.match(fn, /username_lower is GENERATED ALWAYS/);
});

test('Country selector covers all ISO regions with flags and E.164 calling codes', () => {
  assert.ok(COUNTRY_CODES.length >= 240, `expected all countries, got ${COUNTRY_CODES.length}`);
  assert.equal(new Set(COUNTRY_CODES.map((c) => c.iso)).size, COUNTRY_CODES.length);
  assert.ok(COUNTRY_CODES.every((c) => /^\+\d{1,4}$/.test(c.dial) && c.minDigits > 0 && c.maxDigits >= c.minDigits));
  const sz = COUNTRY_CODES.find((c) => c.iso === 'SZ');
  assert.equal(sz?.dial, '+268');
  assert.equal(countryFlag('SZ'), '🇸🇿');
  assert.equal(countryFlag('US'), '🇺🇸');
});

test('Eswatini (+268) phone numbers register and validate like every other country', () => {
  const sz = validatePhoneNumber('+268', '7612 3456');
  assert.equal(sz.valid, true);
  assert.equal(sz.e164, '+26876123456');
  assert.equal(validatePhoneNumber('+268', '761234').valid, false);
  assert.equal(parseLoginIdentifier('+268 7612 3456').phoneE164, '+26876123456');
});

test('New phone/passkey accounts are active, unverified, and issued a trusted session', () => {
  const server = repoFile('server.ts');
  const start = server.indexOf("app.post('/api/auth/registration/verify'");
  const end = server.indexOf("app.post('/api/auth/login/options'", start);
  const registration = server.slice(start, end);
  assert.match(registration, /INSERT INTO users/);
  assert.match(registration, /'active'/);
  assert.match(registration, /'unverified'/);
  assert.match(registration, /'none'/);
  assert.match(registration, /INSERT INTO webauthn_credentials/);
  assert.match(registration, /issueSessionAndTokens/);
  assert.equal(registration.includes('totpSecret'), false);
  assert.doesNotMatch(registration, /password_hash/);

  const db = repoFile('server/db.ts');
  assert.match(db, /phone_e164 TEXT NOT NULL UNIQUE/);
});

test('Session issuance marks new devices trusted and bind access tokens to the session', () => {
  const server = repoFile('server.ts');
  const issueStart = server.indexOf('function issueSessionAndTokens');
  const issueEnd = server.indexOf('function generateInternalUsername', issueStart);
  const issue = server.slice(issueStart, issueEnd);
  assert.match(issue, /INSERT INTO sessions/);
  assert.match(issue, /expires_at, created_at\)\s*VALUES \(\?, \?, \?, \?, \?, \?, 1, \?, \?\)/);
  assert.match(issue, /signAccessToken\(\{ sub: String\(userRow\.id\), sid: sessionId/);
  assert.match(issue, /refresh_token_hash/);

  const consumeStart = server.indexOf("app.post('/api/auth/device-approvals/:id/consume'");
  const consumeEnd = server.indexOf("app.get('/api/auth/device-approvals'", consumeStart);
  const consume = server.slice(consumeStart, consumeEnd);
  assert.match(consume, /consumeApproval/);
  assert.match(consume, /UPDATE device_approvals SET status = 'consumed'/);
  assert.match(consume, /issueSessionAndTokens/);

  const passkeyStart = server.indexOf("app.post('/api/auth/login/passkey'");
  const passkeyEnd = server.indexOf("app.post('/api/auth/recovery/options'", passkeyStart);
  const passkey = server.slice(passkeyStart, passkeyEnd);
  assert.match(passkey, /consumeAuthChallenge/);
  assert.match(passkey, /UPDATE webauthn_credentials SET sign_count/);
  assert.match(passkey, /issueSessionAndTokens/);
});

test('Passkey registration verifies attestation server-side and never trusts a client-supplied SPKI', () => {
  const server = repoFile('server.ts');
  const webauthn = repoFile('server/webauthn.ts');

  assert.match(webauthn, /export function verifyWebAuthnRegistration/);
  assert.match(webauthn, /Attested credential data flag not set/);
  assert.match(webauthn, /WebAuthn relying-party ID mismatch/);
  assert.match(webauthn, /clientDataOriginIsValid/);
  assert.match(webauthn, /only self-attestation/);

  const newAccountStart = server.indexOf("app.post('/api/auth/registration/verify'");
  const newAccountEnd = server.indexOf("app.post('/api/auth/login/options'", newAccountStart);
  const newAccount = server.slice(newAccountStart, newAccountEnd);
  assert.match(newAccount, /verifyWebAuthnRegistration\(/);
  assert.match(newAccount, /attestationObjectB64u/);
  assert.doesNotMatch(newAccount, /publicKeySpkiB64\s*[?:]/);
  assert.match(newAccount, /registration\.credentialId/);
  assert.match(newAccount, /registration\.publicKeySpkiB64/);

  const enrollStart = server.indexOf("app.post('/api/auth/webauthn/register-verify'");
  const enrollEnd = server.indexOf("app.post('/api/auth/webauthn/auth-options'", enrollStart);
  const enroll = server.slice(enrollStart, enrollEnd);
  assert.match(enroll, /requireAuth/);
  assert.match(enroll, /verifyWebAuthnRegistration\(/);
  assert.match(enroll, /attestationObjectB64u/);
  assert.doesNotMatch(enroll, /publicKeySpkiB64\s*[?:]/);
  assert.match(enroll, /SELECT 1 FROM webauthn_credentials WHERE credential_id = \?/);
  // Existing-account migration is additive: enroll a passkey, never rewrite/delete the user.
  assert.match(enroll, /INSERT INTO webauthn_credentials/);
  assert.doesNotMatch(enroll, /DELETE FROM users|UPDATE users|DELETE FROM webauthn_credentials/);
});

test('Supabase persistence is required for durable storage and health reports honestly', () => {
  const db = repoFile('server/db.ts');
  assert.match(db, /process\.env\.DATA_DIR/);
  assert.match(db, /export const DATA_DIR/);
  assert.match(db, /path\.resolve\(configuredDataDir\)/);

  const server = repoFile('server.ts');
  const healthStart = server.indexOf("app.get('/api/diagnostics/health'");
  const healthEnd = server.indexOf('});', server.indexOf('timestamp:', healthStart)) + 3;
  const health = server.slice(healthStart, healthEnd);
  assert.match(health, /storage:/);
  assert.match(health, /dataDirConfigured/);
  assert.match(health, /writable/);
  assert.match(health, /webauthn:/);
  assert.match(health, /rpId: webauthnConfig\.rpId/);
  assert.match(health, /persistence: persistenceStatus/);
  assert.match(health, /durable/);
  assert.match(health, /supabase_postgres_durable/);

  // Hydrate before listening, flush mutations before acknowledging them, and
  // never seed demo accounts into a production Supabase-backed deployment.
  assert.match(server, /await persistence\.initialize\(\)/);
  assert.match(server, /persistence\.flushNow\(\)/);
  assert.match(server, /SEED_DEMO_DATA/);
  assert.match(server, /process\.on\('SIGTERM'/);
});

test('Persistence config fails closed on missing/placeholder/unsafe Supabase settings', () => {
  assert.equal(
    resolvePersistenceConfig({ SUPABASE_URL: 'https://demo.supabase.co' }).enabled,
    false
  );
  assert.equal(
    resolvePersistenceConfig({
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'MY_SERVICE_ROLE_KEY',
    }).enabled,
    false
  );
  assert.equal(
    resolvePersistenceConfig({
      SUPABASE_URL: 'http://demo.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
    }).enabled,
    false
  );
  const enabled = resolvePersistenceConfig({
    SUPABASE_URL: 'https://demo.supabase.co/',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.url, 'https://demo.supabase.co');
  assert.equal(enabled.projectHost, 'demo.supabase.co');
  assert.equal(isPlaceholderServiceKey(''), true);
  assert.equal(isPlaceholderServiceKey('MY_ANON_KEY'), true);
  assert.equal(isPlaceholderServiceKey('real-looking-key'), false);

  const local = resolvePersistenceConfig({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  });
  assert.equal(local.enabled, true, 'localhost http is allowed for tests');
});

test('Every SQLite application table has a namespaced Supabase mirror definition', () => {
  const schema = repoFile('server/db.ts');
  const created = Array.from(schema.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g)).map(
    (match) => match[1]
  );
  assert.ok(created.length >= 35, `expected at least 35 SQLite tables, found ${created.length}`);
  assert.deepEqual(
    new Set(APP_TABLES.map((table) => table.name)),
    new Set(created),
    'APP_TABLES must exactly cover server/db.ts'
  );
  assert.equal(DIRTY_TABLE, '_sync_dirty_rows');
  assert.equal(TABLE_PREFIX, 'mp_');
  for (const table of APP_TABLES) {
    assert.equal(remoteTableName(table.name), `mp_${table.name}`);
    assert.ok(table.pk.length >= 1);
  }
});

test('Durable SQL migration creates every mirror table and RLS denies browser roles', () => {
  const migration = repoFile('supabase/migrations/202612040010_mp_durable_persistence.sql');
  const rls = repoFile('supabase/migrations/202612040011_mp_durable_rls.sql');
  for (const table of APP_TABLES) {
    assert.match(
      migration,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.mp_${table.name}\\b`),
      `migration is missing mp_${table.name}`
    );
    assert.ok(rls.includes(`'mp_${table.name}'`), `RLS migration is missing mp_${table.name}`);
  }
  assert.match(migration, /CREATE EXTENSION IF NOT EXISTS "pgcrypto"/);
  assert.match(migration, /IF NOT EXISTS storage\.buckets|INSERT INTO storage\.buckets/);
  assert.doesNotMatch(migration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.match(rls, /ENABLE ROW LEVEL SECURITY/);
  assert.match(rls, /REVOKE ALL ON TABLE public\.%I FROM anon, authenticated/);
  assert.match(rls, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.%I TO service_role/);
  assert.doesNotMatch(rls, /CREATE\s+POLICY|USING\s*\(\s*true\s*\)/i);
});

test('Combined Supabase apply script is ordered, repeatable, and generated from the migrations', () => {
  // The generator is the single source of truth for the combined script, so a
  // stale bundle fails CI instead of being pasted into production by mistake.
  execFileSync(process.execPath, ['scripts/build-supabase-bundle.mjs', '--check'], {
    cwd: process.cwd(),
    stdio: 'pipe',
  });

  const bundle = repoFile('supabase/apply-mp-schema.sql');
  const sqlOnly = bundle
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');

  assert.equal((bundle.match(/^BEGIN;$/gm) || []).length, 1, 'bundle must have one transaction');
  assert.equal((bundle.match(/^COMMIT;$/gm) || []).length, 1, 'bundle must commit once');
  assert.ok(bundle.indexOf('BEGIN;') < bundle.indexOf('CREATE TABLE'), 'BEGIN must precede DDL');
  assert.ok(bundle.lastIndexOf('COMMIT;') > bundle.lastIndexOf('ENABLE ROW LEVEL SECURITY'));

  const tablePhase = bundle.indexOf('PHASE 1/3');
  const otpPhase = bundle.indexOf('PHASE 2/3');
  const rlsPhase = bundle.indexOf('PHASE 3/3');
  assert.ok(tablePhase > 0 && otpPhase > tablePhase && rlsPhase > otpPhase, 'phases are out of order');

  for (const table of APP_TABLES) {
    assert.match(
      bundle,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.mp_${table.name}\\b`),
      `bundle is missing mp_${table.name}`
    );
    assert.ok(bundle.includes(`'mp_${table.name}'`), `bundle RLS is missing mp_${table.name}`);
  }

  for (const column of ['gateway_message_id', 'purpose', 'resend_available_at', 'consumed_at', 'request_ip', 'display_name']) {
    assert.match(bundle, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`));
  }

  assert.match(bundle, /CREATE EXTENSION IF NOT EXISTS "pgcrypto"/);
  assert.match(bundle, /INSERT INTO storage\.buckets/);
  assert.match(bundle, /ENABLE ROW LEVEL SECURITY/);
  assert.match(bundle, /REVOKE ALL ON TABLE public\.%I FROM anon, authenticated/);
  assert.doesNotMatch(sqlOnly, /\bDROP\s+(TABLE|COLUMN)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(sqlOnly, /CREATE TABLE IF NOT EXISTS (public\.)?profiles\b/);
});

test('Postgres mirror columns exactly match the SQLite application schema', () => {
  const parseCreateTables = (source: string, prefix: string): Map<string, Set<string>> => {
    const tables = new Map<string, Set<string>>();
    const block = new RegExp(
      `CREATE TABLE IF NOT EXISTS\\s+${prefix}([a-z_]+)\\s*\\(([\\s\\S]*?)\\n\\s*\\);`,
      'g'
    );
    let match: RegExpExecArray | null;
    while ((match = block.exec(source))) {
      const columns = new Set<string>();
      for (const rawLine of match[2].split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const first = line.split(/\s+/)[0];
        if (/^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)$/i.test(first)) continue;
        if (/^[a-z_][a-z0-9_]*$/i.test(first)) columns.add(first.toLowerCase());
      }
      tables.set(match[1], columns);
    }
    return tables;
  };

  const sqlite = parseCreateTables(repoFile('server/db.ts'), '');
  for (const match of repoFile('server/db.ts').matchAll(
    /ALTER TABLE\s+([a-z_]+)\s+ADD COLUMN\s+([a-z_]+)/gi
  )) {
    sqlite.get(match[1])?.add(match[2].toLowerCase());
  }

  const postgres = parseCreateTables(
    repoFile('supabase/migrations/202612040010_mp_durable_persistence.sql'),
    'public\\.mp_'
  );
  for (const match of repoFile('supabase/migrations/202612040010_mp_durable_persistence.sql').matchAll(
    /ALTER TABLE public\.mp_([a-z_]+) ADD COLUMN IF NOT EXISTS ([a-z_]+)/g
  )) {
    postgres.get(match[1])?.add(match[2].toLowerCase());
  }

  assert.equal(sqlite.size, 35);
  for (const [table, columns] of sqlite) {
    const mirrored = postgres.get(table);
    assert.ok(mirrored, `Postgres migration is missing table ${table}`);
    const missing = [...columns].filter((column) => !mirrored.has(column));
    const extra = [...mirrored].filter((column) => !columns.has(column));
    assert.deepEqual(missing, [], `${table} is missing Postgres columns`);
    assert.deepEqual(extra, [], `${table} has unexpected Postgres columns`);
  }
});

test('Row-key, URL and batching helpers are deterministic and parameterized', () => {
  const contacts = APP_TABLES.find((table) => table.name === 'contacts')!;
  const key = rowKeyFor(contacts, { owner_id: 'usr_a', contact_user_id: 'usr_b' });
  assert.deepEqual(parseRowKey(key), { owner_id: 'usr_a', contact_user_id: 'usr_b' });
  assert.equal(key, rowKeyFor(contacts, { contact_user_id: 'usr_b', owner_id: 'usr_a' }));

  const upsert = buildUpsertUrl('https://demo.supabase.co', contacts);
  assert.match(upsert, /\/rest\/v1\/mp_contacts\?/);
  assert.match(upsert, /on_conflict=owner_id%2Ccontact_user_id/);

  const del = buildDeleteUrl('https://demo.supabase.co', contacts, {
    owner_id: 'usr a',
    contact_user_id: 'usr/b',
  });
  assert.match(del, /owner_id=eq\.usr\+a/);
  assert.match(del, /contact_user_id=eq\.usr%2Fb/);

  assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(diffRowKeys(['a', 'b'], ['b', 'c']), { onlyLeft: ['a'], onlyRight: ['c'] });
});

test('Attachment object storage uses a private Supabase bucket and survives restarts', () => {
  const disabled = resolveObjectStoreConfig({});
  assert.equal(disabled.enabled, false);
  const enabled = resolveObjectStoreConfig({
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.bucket, ATTACHMENT_BUCKET);
  assert.equal(ATTACHMENT_BUCKET, 'mp-attachments');

  const path = storagePathForAttachment('att_1', 'photo.png');
  assert.equal(path, 'att_1_photo.png');
  const stored = `${STORAGE_PATH_PREFIX}${path}`;
  assert.equal(isRemoteStoragePath(stored), true);
  assert.equal(isRemoteStoragePath('att_1_photo.png'), false);
  assert.equal(objectPathFromStoragePath(stored), path);

  const server = repoFile('server.ts');
  assert.match(server, /putAttachmentObject\(/);
  assert.match(server, /getAttachmentObject\(/);
  assert.match(server, /Durable attachment storage is unavailable/);
});

test('Phone discovery defaults away from everyone and name searches never leak phone numbers', () => {
  const server = repoFile('server.ts');
  assert.match(server, /discoverable_by_phone: 'contacts'/);
  assert.doesNotMatch(server, /discoverable_by_phone: 'everyone'/);
  assert.match(server, /discoverable_by_phone \|\| 'nobody'/);

  const discoverStart = server.indexOf("app.get('/api/users/discover'");
  const discoverEnd = server.indexOf("app.post('/api/contacts'", discoverStart);
  const discover = server.slice(discoverStart, discoverEnd);
  assert.match(discover, /if \(!rawQ\)/);
  assert.match(discover, /canViewerDiscoverTargetByPhone/);
  assert.match(discover, /matchedByPhone \? \{ phone_e164 \} : \{\}/);
  assert.doesNotMatch(discover, /return true;/);

  // Address-book hash matching is separate from public phone discovery.
  const matchStart = server.indexOf("app.post('/api/contacts/match-hashes'");
  const matchEnd = server.indexOf("app.get('/api/users/discover'", matchStart);
  const match = server.slice(matchStart, matchEnd);
  assert.match(match, /discoverable_by_contacts_match/);
  assert.doesNotMatch(match, /canViewerDiscoverTargetByPhone/);
});

test('Production deployment is Render Free + Supabase, without a persistent Render disk', () => {
  const readme = repoFile('README.md');
  const env = repoFile('.env.example');
  const ci = repoFile('.github/workflows/ci.yml');
  const render = repoFile('render.yaml');
  const migrationScript = repoFile('scripts/migrate-sqlite-to-supabase.mjs');

  assert.match(readme, /Supabase PostgreSQL is the system of record/i);
  assert.match(readme, /Render Free does not provide a persistent disk/i);
  assert.match(readme, /202612040010_mp_durable_persistence\.sql/);
  assert.match(readme, /202612040011_mp_durable_rls\.sql/);
  assert.match(readme, /persistence\.durable/);
  assert.match(env, /SUPABASE_URL=/);
  assert.match(env, /SUPABASE_SERVICE_ROLE_KEY=/);
  assert.match(env, /APP_URL=/);
  assert.match(env, /WEBAUTHN_RP_ID=/);
  assert.doesNotMatch(env, /mount a persistent disk/i);

  assert.match(ci, /runs-on: ubuntu-latest/);
  assert.match(ci, /npm ci/);
  assert.match(ci, /npm test/);
  assert.match(ci, /npx tsc --noEmit/);
  assert.match(ci, /npm run build/);
  assert.match(ci, /scripts\/auth-smoke\.mjs/);
  assert.match(ci, /scripts\/persistence-smoke\.mjs/);

  const smoke = repoFile('scripts/auth-smoke.mjs');
  assert.match(smoke, /api\/diagnostics\/health/);
  assert.match(smoke, /api\/auth\/registration\/verify/);
  assert.match(smoke, /api\/auth\/login\/passkey/);
  assert.match(smoke, /device-approvals/);
  assert.match(smoke, /app-lock/);
  assert.match(smoke, /survived restart/);

  assert.match(render, /plan: free/);
  assert.doesNotMatch(render, /^    disk:/m);
  assert.doesNotMatch(render, /mountPath:/);
  assert.doesNotMatch(render, /key: DATA_DIR/);
  assert.match(render, /key: APP_URL/);
  assert.match(render, /key: SUPABASE_URL/);
  assert.match(render, /key: SUPABASE_SERVICE_ROLE_KEY/);

  // Migration script must remain additive/safe by default.
  assert.match(migrationScript, /dry-run/i);
  assert.match(migrationScript, /resolution=ignore-duplicates/);
  assert.match(migrationScript, /--i-understand-overwrites/);
  assert.match(migrationScript, /--confirm-rollback/);
  assert.doesNotMatch(migrationScript, /\bTRUNCATE\b/i);
});
