#!/usr/bin/env node
// Linux-only end-to-end auth smoke test.
//
// It boots the real production server against a temporary DATA_DIR, performs a
// real WebAuthn registration + assertion with a locally generated P-256 key,
// exercises trusted-device approval, App Lock, and verifies that the session
// and database survive a full server restart.
//
// This intentionally does not run on platforms where better-sqlite3 has no
// native binding. It is invoked from .github/workflows/ci.yml on ubuntu-latest.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = Number(process.env.SMOKE_PORT || 3210);
const ORIGIN = `http://localhost:${PORT}`;
const RP_ID = 'localhost';
const PHONE = '+14155550199';
const SESSION_SECRET = process.env.SESSION_SECRET || 'smoke-test-session-secret';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-auth-smoke-'));
let child = null;

function log(message) {
  process.stdout.write(`[auth-smoke] ${message}\n`);
}

function bufferToBase64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function cborHead(major, length) {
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
}

const cborText = (s) => Buffer.concat([cborHead(3, Buffer.byteLength(s)), Buffer.from(s)]);
const cborBytes = (b) => Buffer.concat([cborHead(2, b.length), b]);
const cborUint = (n) => cborHead(0, n);
const cborNeg = (n) => cborHead(1, -1 - n);
const cborMap = (entries) => Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [k, v])]);

function buildAttestation({ publicKey, credentialId, rpId }) {
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = cborMap([
    [cborUint(1), cborUint(2)],
    [cborUint(3), cborNeg(-7)],
    [cborNeg(-1), cborUint(1)],
    [cborNeg(-2), cborBytes(Buffer.from(jwk.x, 'base64url'))],
    [cborNeg(-3), cborBytes(Buffer.from(jwk.y, 'base64url'))],
  ]);
  const credentialIdLength = Buffer.alloc(2);
  credentialIdLength.writeUInt16BE(credentialId.length);
  const authData = Buffer.concat([
    crypto.createHash('sha256').update(rpId).digest(),
    Buffer.from([0x41]),
    Buffer.alloc(4),
    Buffer.alloc(16),
    credentialIdLength,
    credentialId,
    coseKey,
  ]);
  return cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), Buffer.from([0xa0])],
    [cborText('authData'), cborBytes(authData)],
  ]);
}

function buildAssertion({ privateKey, challenge, origin, rpId, signCount }) {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
  const authData = Buffer.alloc(37);
  crypto.createHash('sha256').update(rpId).digest().copy(authData, 0);
  authData[32] = 0x01;
  authData.writeUInt32BE(signCount, 33);
  const clientDataHash = crypto.createHash('sha256').update(clientData).digest();
  const signature = crypto.sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);
  return {
    clientDataJsonB64u: bufferToBase64Url(clientData),
    authenticatorDataB64u: bufferToBase64Url(authData),
    signatureB64u: bufferToBase64Url(signature),
  };
}

async function request(pathname, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${ORIGIN}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

async function expectStatus(pathname, options, status) {
  const res = await request(pathname, options);
  assert.equal(res.status, status, `${options?.method || 'GET'} ${pathname} -> ${res.status}: ${JSON.stringify(res.body)}`);
  return res;
}

async function startServer(label) {
  child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      DATA_DIR: dataDir,
      SESSION_SECRET,
      APP_URL: ORIGIN,
      // Ensure the smoke test never talks to Supabase or external services.
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) process.stderr.write(`[auth-smoke] server ${label} exited ${code}\n${output}\n`);
  });

  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const health = await request('/api/diagnostics/health');
      if (health.status === 200) {
        log(`server ${label} healthy (userCount=${health.body.userCount})`);
        return health.body;
      }
    } catch {
      // not ready yet
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Server ${label} did not become healthy.\n${output}`);
}

async function stopServer() {
  if (!child) return;
  const proc = child;
  child = null;
  try {
    process.kill(-proc.pid, 'SIGTERM');
  } catch {
    try { proc.kill('SIGTERM'); } catch { /* ignore */ }
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 8000);
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function main() {
  log(`data dir ${dataDir}`);
  const firstHealth = await startServer('first');

  assert.equal(firstHealth.storage.dataDirConfigured, true);
  assert.equal(firstHealth.storage.writable, true);
  assert.equal(firstHealth.storage.dataDir, dataDir);
  assert.equal(firstHealth.webauthn.rpId, RP_ID);

  // --- Real WebAuthn registration for a brand-new account -------------------
  const options = await expectStatus('/api/auth/registration/options', {
    method: 'POST',
    body: { dialCode: '+1', nationalNumber: '4155550199', displayName: 'Smoke Test' },
  }, 200);
  assert.equal(options.body.rp.id, RP_ID);
  assert.equal(options.body.origin, ORIGIN);

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialId = crypto.randomBytes(16);
  const attestationObject = buildAttestation({ publicKey, credentialId, rpId: RP_ID });
  const registrationClientData = Buffer.from(
    JSON.stringify({ type: 'webauthn.create', challenge: options.body.challenge, origin: ORIGIN })
  );
  const registration = await expectStatus('/api/auth/registration/verify', {
    method: 'POST',
    body: {
      challengeToken: options.body.challengeToken,
      credentialId: bufferToBase64Url(credentialId),
      attestationObjectB64u: bufferToBase64Url(attestationObject),
      clientDataJsonB64u: bufferToBase64Url(registrationClientData),
      deviceLabel: 'Smoke passkey',
      deviceName: 'Smoke Browser',
      deviceOs: 'Linux',
    },
  }, 201);
  assert.equal(registration.body.user.phone_verified, false);
  assert.equal(registration.body.user.phone_verification_status, 'unverified');
  const accessToken = registration.body.accessToken;
  assert.ok(accessToken);

  // Duplicate phone registration must be rejected without taking over the account.
  const duplicate = await expectStatus('/api/auth/registration/options', {
    method: 'POST',
    body: { dialCode: '+1', nationalNumber: '4155550199' },
  }, 409);
  assert.equal(duplicate.body.existingAccount, true);

  // --- Real passkey sign-in -------------------------------------------------
  const loginOptions = await expectStatus('/api/auth/login/options', {
    method: 'POST',
    body: { dialCode: '+1', nationalNumber: '4155550199' },
  }, 200);
  assert.equal(loginOptions.body.found, true);
  assert.equal(loginOptions.body.methods.passkey, true);
  assert.equal(loginOptions.body.rpId, RP_ID);
  assert.ok(loginOptions.body.allowCredentials.includes(bufferToBase64Url(credentialId)));

  const assertion = buildAssertion({
    privateKey,
    challenge: loginOptions.body.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
    signCount: 1,
  });
  const login = await expectStatus('/api/auth/login/passkey', {
    method: 'POST',
    body: {
      challengeToken: loginOptions.body.challengeToken,
      credentialId: bufferToBase64Url(credentialId),
      ...assertion,
      deviceName: 'Smoke Browser',
      deviceOs: 'Linux',
    },
  }, 200);
  assert.ok(login.body.accessToken);

  // A replayed challenge/nonce must fail.
  await expectStatus('/api/auth/login/passkey', {
    method: 'POST',
    body: {
      challengeToken: loginOptions.body.challengeToken,
      credentialId: bufferToBase64Url(credentialId),
      ...assertion,
    },
  }, 401);

  // --- App Lock ON / verify / OFF ------------------------------------------
  await expectStatus('/api/auth/app-lock/set', {
    method: 'POST',
    token: accessToken,
    body: { enabled: true, mode: 'pin', secret: '2468' },
  }, 200);
  const unlocked = await expectStatus('/api/auth/app-lock/verify', {
    method: 'POST',
    token: accessToken,
    body: { secret: '2468' },
  }, 200);
  assert.equal(unlocked.body.unlocked, true);
  await expectStatus('/api/auth/app-lock/verify', {
    method: 'POST',
    token: accessToken,
    body: { secret: '1357' },
  }, 401);
  await expectStatus('/api/auth/app-lock/set', {
    method: 'POST',
    token: accessToken,
    body: { enabled: false, currentSecret: '2468' },
  }, 200);
  await expectStatus('/api/auth/app-lock/verify', {
    method: 'POST',
    token: accessToken,
    body: { secret: '2468' },
  }, 401);

  // --- Trusted-device approval: reject then approve+consume ----------------
  const rejectRequest = await expectStatus('/api/auth/device-approvals/request', {
    method: 'POST',
    body: { identifier: PHONE, purpose: 'login', deviceName: 'Rejected device', deviceOs: 'Linux' },
  }, 201);
  const pending = await expectStatus('/api/auth/device-approvals', { token: accessToken }, 200);
  assert.ok(pending.body.approvals.some((a) => a.id === rejectRequest.body.approvalId));
  await expectStatus(`/api/auth/device-approvals/${rejectRequest.body.approvalId}/respond`, {
    method: 'POST',
    token: accessToken,
    body: { decision: 'rejected' },
  }, 200);
  await expectStatus(`/api/auth/device-approvals/${rejectRequest.body.approvalId}/consume`, {
    method: 'POST',
    body: { pollToken: rejectRequest.body.pollToken, deviceName: 'Rejected device', deviceOs: 'Linux' },
  }, 401);

  const approvalRequest = await expectStatus('/api/auth/device-approvals/request', {
    method: 'POST',
    body: { identifier: PHONE, purpose: 'login', deviceName: 'Approved device', deviceOs: 'Linux' },
  }, 201);
  await expectStatus(`/api/auth/device-approvals/${approvalRequest.body.approvalId}/respond`, {
    method: 'POST',
    token: accessToken,
    body: { decision: 'approved' },
  }, 200);
  const approved = await expectStatus(`/api/auth/device-approvals/${approvalRequest.body.approvalId}/consume`, {
    method: 'POST',
    body: { pollToken: approvalRequest.body.pollToken, deviceName: 'Approved device', deviceOs: 'Linux' },
  }, 200);
  assert.ok(approved.body.accessToken);

  // --- Restart the real server and prove DB + session persistence ----------
  const usersBefore = (await request('/api/diagnostics/health')).body.userCount;
  await stopServer();
  const restarted = await startServer('restart');
  assert.equal(restarted.userCount, usersBefore);
  assert.equal(restarted.storage.dataDir, dataDir);
  await expectStatus('/api/auth/sessions', { token: accessToken }, 200);
  log(`session and ${usersBefore} user(s) survived restart`);

  await stopServer();
  log('PASS');
}

main()
  .catch(async (err) => {
    process.stderr.write(`[auth-smoke] FAIL: ${(err).stack || err}\n`);
    await stopServer().catch(() => undefined);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });
