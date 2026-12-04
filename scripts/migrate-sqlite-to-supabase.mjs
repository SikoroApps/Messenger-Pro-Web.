#!/usr/bin/env node
// Safe, additive SQLite -> Supabase PostgreSQL migration for Messenger Pro Web.
//
// Safety properties:
//   * Dry-run by default. Writes require --apply.
//   * Never deletes or truncates remote data during a migration.
//   * Never overwrites an existing remote row unless both --update-existing and
//     --i-understand-overwrites are supplied.
//   * Writes a report containing the primary keys that did not exist remotely
//     before the run. --rollback-report can delete exactly those rows later.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     node scripts/migrate-sqlite-to-supabase.mjs --db ./data/messenger.db
//
//   ... --apply --report migration-report.json
//   ... --rollback-report migration-report.json --confirm-rollback

import crypto from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';
import Database from 'better-sqlite3';

const TABLE_PREFIX = 'mp_';
const PAGE_SIZE = 1000;
const CHUNK_SIZE = 200;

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

function parseArgs(argv) {
  const args = { apply: false, updateExisting: false, confirmOverwrites: false, confirmRollback: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') args.apply = true;
    else if (arg === '--update-existing') args.updateExisting = true;
    else if (arg === '--i-understand-overwrites') args.confirmOverwrites = true;
    else if (arg === '--confirm-rollback') args.confirmRollback = true;
    else if (arg === '--db') args.db = argv[++i];
    else if (arg === '--report') args.report = argv[++i];
    else if (arg === '--rollback-report') args.rollbackReport = argv[++i];
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function keyFor(spec, row) {
  return JSON.stringify(Object.fromEntries(spec.pk.map((column) => [column, row[column] ?? null])));
}

function parseKey(text) {
  return JSON.parse(text);
}

function chunk(items, size) {
  const result = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

function envConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey || /^MY_/i.test(serviceKey)) {
    throw new Error('SUPABASE_URL and a real SUPABASE_SERVICE_ROLE_KEY are required');
  }
  return { url, serviceKey };
}

function headers(config, extra = {}) {
  return {
    apikey: config.serviceKey,
    Authorization: `Bearer ${config.serviceKey}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function fetchKeys(config, spec) {
  const keys = [];
  let offset = 0;
  for (let page = 0; page < 10000; page += 1) {
    const url = new URL(`${config.url}/rest/v1/${TABLE_PREFIX}${spec.name}`);
    url.searchParams.set('select', spec.pk.join(','));
    url.searchParams.set('order', spec.pk.map((column) => `${column}.asc`).join(','));
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(offset));
    const res = await fetch(url, { headers: headers(config) });
    if (res.status === 404) {
      throw new Error(
        `Table ${TABLE_PREFIX}${spec.name} is missing. Apply supabase/migrations/202612040010_mp_durable_persistence.sql first.`
      );
    }
    if (!res.ok) throw new Error(`GET ${spec.name} keys failed: ${res.status} ${JSON.stringify(await readJson(res)).slice(0, 300)}`);
    const rows = await readJson(res);
    if (!Array.isArray(rows)) throw new Error(`GET ${spec.name} keys returned a non-array body`);
    for (const row of rows) keys.push(keyFor(spec, row));
    if (rows.length < PAGE_SIZE) break;
    offset += rows.length;
  }
  return keys;
}

async function fetchRowsByKeys(config, spec, keys) {
  const rows = [];
  for (const key of keys) {
    const parsed = parseKey(key);
    const url = new URL(`${config.url}/rest/v1/${TABLE_PREFIX}${spec.name}`);
    url.searchParams.set('select', '*');
    for (const column of spec.pk) url.searchParams.set(column, `eq.${String(parsed[column] ?? '')}`);
    const res = await fetch(url, { headers: headers(config) });
    if (!res.ok) throw new Error(`GET ${spec.name} row failed: ${res.status}`);
    const body = await readJson(res);
    if (Array.isArray(body)) rows.push(...body);
  }
  return rows;
}

async function uploadRows(config, spec, rows, updateExisting) {
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    const url = new URL(`${config.url}/rest/v1/${TABLE_PREFIX}${spec.name}`);
    url.searchParams.set('on_conflict', spec.pk.join(','));
    const preference = updateExisting ? 'resolution=merge-duplicates' : 'resolution=ignore-duplicates';
    const res = await fetch(url, {
      method: 'POST',
      headers: headers(config, { Prefer: `${preference},return=minimal` }),
      body: JSON.stringify(batch),
    });
    if (!res.ok) {
      throw new Error(
        `POST ${spec.name} failed: ${res.status} ${JSON.stringify(await readJson(res)).slice(0, 500)}`
      );
    }
  }
}

async function rollback(config, reportPath) {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (!report || !report.tables) throw new Error('Invalid rollback report');
  let deleted = 0;
  for (const spec of [...TABLES].reverse()) {
    const keys = report.tables[spec.name]?.insertedKeys || [];
    for (const keyText of keys) {
      const key = parseKey(keyText);
      const url = new URL(`${config.url}/rest/v1/${TABLE_PREFIX}${spec.name}`);
      for (const column of spec.pk) url.searchParams.set(column, `eq.${String(key[column] ?? '')}`);
      const res = await fetch(url, { method: 'DELETE', headers: headers(config, { Prefer: 'return=minimal' }) });
      if (!res.ok) throw new Error(`Rollback delete ${spec.name} failed: ${res.status}`);
      deleted += 1;
    }
  }
  console.log(`Rollback complete: deleted ${deleted} row(s) that this migration previously inserted.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(0, 30).join('\n'));
    return;
  }
  const config = envConfig();

  if (args.rollbackReport) {
    if (!args.confirmRollback) throw new Error('Rollback is destructive; add --confirm-rollback');
    await rollback(config, args.rollbackReport);
    return;
  }

  if (args.updateExisting && !args.confirmOverwrites) {
    throw new Error('--update-existing can overwrite existing users/data; add --i-understand-overwrites');
  }
  if (!args.db) throw new Error('--db <path-to-messenger.db> is required');
  if (!fs.existsSync(args.db)) throw new Error(`SQLite database not found: ${args.db}`);

  const db = new Database(args.db, { fileMustExist: true });
  db.pragma('query_only = ON');
  db.pragma('busy_timeout = 5000');
  const report = {
    createdAt: new Date().toISOString(),
    source: args.db,
    applied: args.apply,
    updateExisting: args.updateExisting,
    tables: {},
  };

  try {
    for (const spec of TABLES) {
      const exists = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(spec.name);
      if (!exists) {
        console.log(`[skip] ${spec.name}: not present in source database`);
        continue;
      }
      const rows = db.prepare(`SELECT * FROM "${spec.name}"`).all();
      const sourceKeys = rows.map((row) => keyFor(spec, row));
      const remoteKeys = await fetchKeys(config, spec);
      const remoteSet = new Set(remoteKeys);
      const insertedKeys = sourceKeys.filter((key) => !remoteSet.has(key));

      const canonical = rows
        .slice()
        .sort((a, b) => keyFor(spec, a).localeCompare(keyFor(spec, b)))
        .map((row) => JSON.stringify(row, Object.keys(row).sort()));
      const sourceHash = crypto.createHash('sha256').update(canonical.join('\n')).digest('hex');

      report.tables[spec.name] = {
        sourceRows: rows.length,
        remoteRowsBefore: remoteKeys.length,
        newRows: insertedKeys.length,
        sourceHash,
        insertedKeys: args.apply ? insertedKeys : [],
      };
      console.log(
        `[${args.apply ? 'migrate' : 'dry-run'}] ${spec.name}: source=${rows.length} remote=${remoteKeys.length} new=${insertedKeys.length}`
      );

      if (args.apply && rows.length) {
        await uploadRows(config, spec, rows, args.updateExisting);
        const verifiedKeys = await fetchKeys(config, spec);
        const verifiedSet = new Set(verifiedKeys);
        const missing = sourceKeys.filter((key) => !verifiedSet.has(key));
        report.tables[spec.name].verified = missing.length === 0;
        report.tables[spec.name].missingAfterApply = missing.length;
        if (missing.length) {
          throw new Error(`${spec.name}: ${missing.length} row(s) missing after upload; no deletion was performed`);
        }
      }
    }
  } finally {
    db.close();
  }

  if (args.report) {
    fs.writeFileSync(args.report, JSON.stringify(report, null, 2));
    console.log(`Report written to ${args.report}`);
  }

  if (!args.apply) {
    console.log('Dry-run complete. Re-run with --apply to write missing rows (no deletes).');
  } else {
    console.log('Migration complete. Existing remote rows were not deleted.');
  }
}

main().catch((err) => {
  console.error(`[migration] FAIL: ${err?.stack || err}`);
  process.exitCode = 1;
});
