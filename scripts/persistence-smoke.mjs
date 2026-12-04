#!/usr/bin/env node
// Linux-only end-to-end proof that the Supabase persistence adapter actually
// survives a Render Free style restart (new, empty container filesystem).
//
// It runs a tiny in-process PostgREST-compatible server as the durable store,
// starts the real application with an empty DATA_DIR, performs a real WebAuthn
// registration, then restarts the application with a *different* empty DATA_DIR.
// The account, passkey and session must be restored from the fake Supabase.
//
// It also verifies fail-closed behaviour while the durable store is unreachable
// and that a queued write is flushed once it returns. A local fake SMS gateway
// proves the real registration path (provider acceptance, one-time code,
// cooldown, replay rejection, provider outage) without a paid provider.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = Number(process.env.PERSISTENCE_SMOKE_PORT || 3220);
const ORIGIN = `http://localhost:${PORT}`;
const RP_ID = 'localhost';
const OTP_DIAL_CODE = '+268';
const OTP_NATIONAL = '7612 3456';
const OTP_PHONE = '+26876123456';
const SESSION_SECRET = process.env.SESSION_SECRET || 'persistence-smoke-session-secret';

const TABLES = [
  { name: 'users', pk: ['id'] },
  { name: 'device_approvals', pk: ['id'] },
  { name: 'auth_challenges', pk: ['id'] },
  { name: 'otp_challenges', pk: ['id'] },
  { name: 'sessions', pk: ['id'] },
  { name: 'auth_audit_logs', pk: ['id'] },
  { name: 'webauthn_credentials', pk: ['id'] },
  { name: 'push_subscriptions', pk: ['id'] },
  { name: 'quarantined_hashes', pk: ['sha256'] },
  { name: 'contacts', pk: ['owner_id', 'contact_user_id'] },
  { name: 'communities', pk: ['id'] },
  { name: 'community_members', pk: ['community_id', 'user_id'] },
  { name: 'conversations', pk: ['id'] },
  { name: 'conversation_members', pk: ['conversation_id', 'user_id'] },
  { name: 'attachments', pk: ['id'] },
  { name: 'messages', pk: ['id'] },
  { name: 'message_reactions', pk: ['message_id', 'user_id', 'emoji'] },
  { name: 'message_receipts', pk: ['message_id', 'user_id'] },
  { name: 'message_stars', pk: ['user_id', 'message_id'] },
  { name: 'calls', pk: ['id'] },
  { name: 'call_links', pk: ['id'] },
  { name: 'statuses', pk: ['id'] },
  { name: 'status_views', pk: ['status_id', 'viewer_id'] },
  { name: 'social_posts', pk: ['id'] },
  { name: 'post_reactions', pk: ['post_id', 'user_id'] },
  { name: 'post_comments', pk: ['id'] },
  { name: 'user_follows', pk: ['follower_id', 'following_id'] },
  { name: 'tasks', pk: ['id'] },
  { name: 'notes', pk: ['id'] },
  { name: 'calendar_events', pk: ['id'] },
  { name: 'notifications', pk: ['id'] },
  { name: 'user_settings', pk: ['user_id'] },
  { name: 'backups', pk: ['id'] },
  { name: 'abuse_reports', pk: ['id'] },
  { name: 'platform_announcements', pk: ['id'] },
];

const specs = new Map(TABLES.map((spec) => [`mp_${spec.name}`, spec]));
const data = new Map(TABLES.map((spec) => [`mp_${spec.name}`, new Map()]));
const dirs = [];
let child = null;
let fake = null;
let fakeSms = null;

function log(message) {
  process.stdout.write(`[persistence-smoke] ${message}\n`);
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

function keyFor(spec, row) {
  return JSON.stringify(Object.fromEntries(spec.pk.map((column) => [column, row[column] ?? null])));
}

function filterRows(table, searchParams) {
  let rows = Array.from(data.get(table).values());
  for (const [key, value] of searchParams.entries()) {
    if (!value.startsWith('eq.')) continue;
    const wanted = value.slice(3);
    rows = rows.filter((row) => String(row[key] ?? '') === wanted);
  }
  const order = searchParams.get('order');
  if (order) {
    const columns = order.split(',').map((part) => part.split('.')[0]);
    rows.sort((a, b) => {
      for (const column of columns) {
        const left = String(a[column] ?? '');
        const right = String(b[column] ?? '');
        if (left < right) return -1;
        if (left > right) return 1;
      }
      return 0;
    });
  }
  return rows;
}

function startFakeSupabase() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const match = /^\/rest\/v1\/([A-Za-z0-9_]+)$/.exec(url.pathname);
    const table = match?.[1] || '';
    const spec = specs.get(table);
    res.setHeader('Content-Type', 'application/json');
    if (!spec) {
      res.statusCode = 404;
      res.end(JSON.stringify({ code: '42P01', message: `relation public.${table} does not exist` }));
      return;
    }

    if (req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 1000);
      const offset = Number(url.searchParams.get('offset') || 0);
      const rows = filterRows(table, url.searchParams).slice(offset, offset + limit);
      res.statusCode = 200;
      res.end(JSON.stringify(rows));
      return;
    }

    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const rows = JSON.parse(body || '[]');
          const onConflict = new Set((url.searchParams.get('on_conflict') || spec.pk.join(',')).split(','));
          const ignore = String(req.headers.prefer || '').includes('ignore-duplicates');
          for (const row of Array.isArray(rows) ? rows : [rows]) {
            const keyRow = Object.fromEntries(spec.pk.map((column) => [column, row[column]]));
            const key = keyFor(spec, keyRow);
            if (ignore && data.get(table).has(key)) continue;
            data.get(table).set(key, { ...(data.get(table).get(key) || {}), ...row });
          }
          res.statusCode = 204;
          res.end();
        } catch (err) {
          res.statusCode = 400;
          res.end(JSON.stringify({ message: String(err) }));
        }
      });
      return;
    }

    if (req.method === 'DELETE') {
      const rows = filterRows(table, url.searchParams);
      for (const row of rows) data.get(table).delete(keyFor(spec, row));
      res.statusCode = 204;
      res.end();
      return;
    }

    res.statusCode = 405;
    res.end(JSON.stringify({ message: 'method not allowed' }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        stop: () =>
          new Promise((done) => {
            server.close(done);
            server.closeAllConnections?.();
          }),
        start: () =>
          new Promise((done) => {
            server.listen(address.port, '127.0.0.1', () => done());
          }),
      });
    });
  });
}

function startFakeSms() {
  const state = { mode: 'ok', messages: [] };
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end(JSON.stringify({ error: 'method not allowed' }));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (state.mode === 'fail') {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: 'gateway unavailable' }));
        return;
      }
      let payload = null;
      try {
        payload = JSON.parse(raw);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'invalid json' }));
        return;
      }
      state.messages.push(payload);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, message_id: `smoke_msg_${state.messages.length}` }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}/send`,
        messages: state.messages,
        setMode: (mode) => {
          state.mode = mode;
        },
        stop: () =>
          new Promise((done) => {
            server.close(done);
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function otpCodeFromMessage(payload) {
  const match = /code:\s*(\d{6})/i.exec(String(payload?.message || ''));
  assert.ok(match, `SMS gateway payload did not contain a six-digit code: ${JSON.stringify(payload)}`);
  return match[1];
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

async function startServer(label, { dataDir, supabaseUrl }) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(PORT),
    DATA_DIR: dataDir,
    SESSION_SECRET,
    APP_URL: ORIGIN,
    SUPABASE_URL: supabaseUrl || '',
    SUPABASE_ANON_KEY: '',
    SUPABASE_SERVICE_ROLE_KEY: supabaseUrl ? 'service-test-key' : '',
    SMS_PROVIDER: fakeSms ? 'generic' : '',
    SMS_PROVIDER_URL: fakeSms ? fakeSms.url : '',
    SMS_PROVIDER_API_KEY: fakeSms ? 'smoke-real-key' : '',
    SMS_PROVIDER_SENDER: 'MessengerPro',
    GEMINI_API_KEY: '',
    SEED_DEMO_DATA: 'false',
  };
  child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      process.stderr.write(`[persistence-smoke] server ${label} exited ${code}\n${output}\n`);
    }
  });

  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const health = await request('/api/diagnostics/health');
      if (health.status === 200) {
        log(`server ${label} healthy (userCount=${health.body.userCount}, durable=${health.body.persistence?.durable})`);
        return { health: health.body, output: () => output };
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
    try {
      proc.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
      resolve();
    }, 8000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function registerPasskey() {
  const options = await expectStatus(
    '/api/auth/registration/options',
    {
      method: 'POST',
      body: { dialCode: '+1', nationalNumber: '4155550288', displayName: 'Durable Smoke' },
    },
    200
  );
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentialId = crypto.randomBytes(16);
  const attestationObject = buildAttestation({ publicKey, credentialId, rpId: RP_ID });
  const clientData = Buffer.from(
    JSON.stringify({ type: 'webauthn.create', challenge: options.body.challenge, origin: ORIGIN })
  );
  const registration = await expectStatus(
    '/api/auth/registration/verify',
    {
      method: 'POST',
      body: {
        challengeToken: options.body.challengeToken,
        credentialId: bufferToBase64Url(credentialId),
        attestationObjectB64u: bufferToBase64Url(attestationObject),
        clientDataJsonB64u: bufferToBase64Url(clientData),
        deviceLabel: 'Durable passkey',
        deviceName: 'Durable Browser',
        deviceOs: 'Linux',
      },
    },
    201
  );
  return { accessToken: registration.body.accessToken, privateKey, credentialId };
}

async function passkeyLogin(privateKey, credentialId) {
  const options = await expectStatus(
    '/api/auth/login/options',
    { method: 'POST', body: { dialCode: '+1', nationalNumber: '4155550288' } },
    200
  );
  assert.equal(options.body.found, true);
  assert.ok(options.body.allowCredentials.includes(bufferToBase64Url(credentialId)));
  const assertion = buildAssertion({
    privateKey,
    challenge: options.body.challenge,
    origin: ORIGIN,
    rpId: RP_ID,
    signCount: 1,
  });
  const login = await expectStatus(
    '/api/auth/login/passkey',
    {
      method: 'POST',
      body: {
        challengeToken: options.body.challengeToken,
        credentialId: bufferToBase64Url(credentialId),
        ...assertion,
        deviceName: 'Durable Browser',
        deviceOs: 'Linux',
      },
    },
    200
  );
  return login.body.accessToken;
}

async function registerWithOtp() {
  // Provider outage: no code may be generated, stored, or returned.
  fakeSms.setMode('fail');
  const outage = await expectStatus(
    '/api/auth/otp/request',
    { method: 'POST', body: { dialCode: OTP_DIAL_CODE, nationalNumber: OTP_NATIONAL, displayName: 'SMS Durable' } },
    502
  );
  assert.equal(outage.body.code, 'sms_provider_failed');
  assert.equal(fakeSms.messages.length, 0);
  fakeSms.setMode('ok');

  const invalidPhone = await expectStatus(
    '/api/auth/otp/request',
    { method: 'POST', body: { dialCode: '+268', nationalNumber: '761234' } },
    400
  );
  assert.equal(invalidPhone.body.code, 'invalid_phone');

  const requested = await expectStatus(
    '/api/auth/otp/request',
    { method: 'POST', body: { dialCode: OTP_DIAL_CODE, nationalNumber: OTP_NATIONAL, displayName: 'SMS Durable' } },
    200
  );
  assert.equal(requested.body.phoneE164, OTP_PHONE);
  assert.equal(requested.body.deliveredVia, 'generic');
  assert.equal(Object.prototype.hasOwnProperty.call(requested.body, 'code'), false);
  assert.equal(fakeSms.messages.length, 1);
  const code = otpCodeFromMessage(fakeSms.messages[0]);
  assert.equal(code.length, 6);

  const cooldown = await expectStatus(
    '/api/auth/otp/request',
    { method: 'POST', body: { dialCode: OTP_DIAL_CODE, nationalNumber: OTP_NATIONAL } },
    429
  );
  assert.equal(cooldown.body.code, 'otp_resend_cooldown');

  const wrongCode = code === '000000' ? '111111' : '000000';
  const wrong = await expectStatus(
    '/api/auth/otp/verify',
    { method: 'POST', body: { otpId: requested.body.otpId, phoneE164: OTP_PHONE, code: wrongCode } },
    401
  );
  assert.equal(wrong.body.code, 'otp_invalid');
  assert.equal(wrong.body.attemptsRemaining, 4);

  const verified = await expectStatus(
    '/api/auth/otp/verify',
    { method: 'POST', body: { otpId: requested.body.otpId, phoneE164: OTP_PHONE, code, deviceName: 'SMS Browser', deviceOs: 'Linux' } },
    201
  );
  assert.equal(verified.body.phoneVerified, true);
  assert.equal(verified.body.passkeyEnrollmentRequired, true);
  assert.equal(verified.body.user.phone_verified, true);
  assert.equal(verified.body.user.phone_verification_method, 'sms');
  assert.equal(verified.body.user.account_status, 'active');

  const replay = await expectStatus(
    '/api/auth/otp/verify',
    { method: 'POST', body: { otpId: requested.body.otpId, phoneE164: OTP_PHONE, code } },
    401
  );
  assert.equal(replay.body.code, 'otp_consumed');

  const existing = await expectStatus(
    '/api/auth/otp/request',
    { method: 'POST', body: { dialCode: OTP_DIAL_CODE, nationalNumber: OTP_NATIONAL } },
    409
  );
  assert.equal(existing.body.code, 'account_exists');

  return verified.body.accessToken;
}

async function waitForDurable(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const health = await request('/api/diagnostics/health');
    if (
      health.status === 200 &&
      health.body.persistence?.durable === true &&
      health.body.persistence?.pendingChanges === 0
    ) {
      return health.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('durable persistence did not recover in time');
}

async function main() {
  fake = await startFakeSupabase();
  log(`fake Supabase PostgREST at ${fake.url}`);
  fakeSms = await startFakeSms();
  log(`fake SMS gateway at ${fakeSms.url}`);

  const firstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-persist-first-'));
  const secondDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-persist-restart-'));
  const thirdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-persist-third-'));
  dirs.push(firstDir, secondDir, thirdDir);

  const first = await startServer('first', { dataDir: firstDir, supabaseUrl: fake.url });
  assert.equal(first.health.persistence.enabled, true);
  assert.equal(first.health.persistence.schemaReady, true);
  assert.equal(first.health.persistence.hydrated, true);
  assert.equal(first.health.persistence.durable, true);
  assert.equal(first.health.database, 'supabase_postgres_durable');

  const { accessToken, privateKey, credentialId } = await registerPasskey();
  const created = await expectStatus('/api/auth/sessions', { token: accessToken }, 200);
  assert.ok(Array.isArray(created.body.sessions));
  assert.equal((await request('/api/diagnostics/health')).body.userCount, 1);
  const otpAccessToken = await registerWithOtp();
  await expectStatus('/api/auth/sessions', { token: otpAccessToken }, 200);
  assert.equal((await request('/api/diagnostics/health')).body.userCount, 2);
  log('SMS OTP registration, cooldown, replay rejection and provider outage verified');
  await stopServer();

  // Render Free deploy: brand-new container, empty DATA_DIR, same Supabase.
  const restarted = await startServer('fresh-container', { dataDir: secondDir, supabaseUrl: fake.url });
  assert.equal(restarted.health.userCount, 2, 'accounts must be restored from Supabase, not local disk');
  assert.equal(restarted.health.persistence.durable, true);
  await expectStatus('/api/auth/sessions', { token: accessToken }, 200);
  await expectStatus('/api/auth/sessions', { token: otpAccessToken }, 200);
  const returning = await expectStatus(
    '/api/auth/login/options',
    { method: 'POST', body: { dialCode: OTP_DIAL_CODE, nationalNumber: OTP_NATIONAL } },
    200
  );
  assert.equal(returning.body.found, true);
  assert.equal(returning.body.methods.passkey, false);
  const loginToken = await passkeyLogin(privateKey, credentialId);
  assert.ok(loginToken);
  log('account, passkey, SMS-registered account and sessions survived a fresh-container restart via Supabase');

  // Durable store outage: writes must not pretend to be safe.
  await fake.stop();
  const denied = await request('/api/auth/app-lock/set', {
    method: 'POST',
    token: accessToken,
    body: { enabled: true, mode: 'pin', secret: '2468' },
  });
  assert.equal(denied.status, 503, `expected fail-closed write, got ${denied.status}: ${JSON.stringify(denied.body)}`);
  const degraded = await request('/api/diagnostics/health');
  assert.equal(degraded.status, 200);
  assert.equal(degraded.body.persistence.durable, false);
  assert.equal(degraded.body.status, 'degraded');

  await fake.start();
  const recovered = await waitForDurable();
  assert.equal(recovered.persistence.durable, true);
  log('writes fail closed during an outage and flush after recovery');

  await stopServer();

  // The queued App Lock change must be present after another fresh restart.
  const third = await startServer('after-outage', { dataDir: thirdDir, supabaseUrl: fake.url });
  assert.equal(third.health.userCount, 2);
  const appLock = await expectStatus('/api/auth/app-lock', { token: accessToken }, 200);
  assert.equal(appLock.body.enabled, true);
  assert.equal(appLock.body.mode, 'pin');

  await stopServer();
  await fake.stop().catch(() => undefined);
  await fakeSms.stop().catch(() => undefined);
  log('PASS');
}

main()
  .catch(async (err) => {
    process.stderr.write(`[persistence-smoke] FAIL: ${err?.stack || err}\n`);
    await stopServer().catch(() => undefined);
    if (fake) await fake.stop().catch(() => undefined);
    if (fakeSms) await fakeSms.stop().catch(() => undefined);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const dir of dirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });
