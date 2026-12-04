// Durable persistence for Messenger Pro Web on Render Free.
//
// Render Free has an ephemeral container filesystem, so the SQLite database is
// only a fast local cache. This module mirrors every application table to the
// existing Supabase PostgreSQL project through PostgREST using the server-only
// service-role key. On boot the cache is restored from PostgreSQL; after every
// mutation the changed rows are flushed back. The rest of the server keeps its
// existing synchronous SQLite data-access code and authentication checks.
//
// The module deliberately has no dependency on better-sqlite3 at import time so
// that it can be unit-tested without the native binding.

export interface TableSpec {
  /** Application (SQLite) table name. */
  name: string;
  /** Primary-key columns, in a stable order. */
  pk: readonly string[];
}

/**
 * Source order is dependency order: parents before children. Upserts follow
 * this order; deletes use the reverse so foreign keys never block them.
 *
 * This list must stay in sync with server/db.ts (a unit test enforces it).
 */
export const APP_TABLES: readonly TableSpec[] = [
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

export const TABLE_PREFIX = 'mp_';
export const DIRTY_TABLE = '_sync_dirty_rows';
const PAGE_SIZE = 1000;
const UPSERT_CHUNK = 200;
const HTTP_TIMEOUT_MS = 15_000;
const FLUSH_INTERVAL_MS = 1_000;
const RETRY_INTERVAL_MS = 15_000;

export interface PersistenceConfig {
  enabled: boolean;
  /** Normalized Supabase base URL, without a trailing slash. */
  url: string;
  /** Server-only service-role key. Never log or expose this value. */
  serviceKey: string;
  projectHost: string;
  reason: string;
}

export interface PersistenceStatus {
  enabled: boolean;
  mode: 'supabase_postgrest' | 'sqlite_local_only';
  tablePrefix: string;
  projectHost: string | null;
  schemaReady: boolean;
  hydrated: boolean;
  durable: boolean;
  pendingChanges: number;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  reason: string;
}

export interface SyncDatabase {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes?: number };
  };
  exec(sql: string): unknown;
  transaction(fn: () => void): () => void;
}

export interface PersistenceLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface DurablePersistence {
  readonly config: PersistenceConfig;
  initialize(): Promise<boolean>;
  flushNow(): Promise<boolean>;
  getStatus(): PersistenceStatus;
  pendingChanges(): number;
  shutdown(): Promise<void>;
  /** True only after a successful hydrate and before a later failure. */
  isDurable(): boolean;
}

export function remoteTableName(appTable: string): string {
  return `${TABLE_PREFIX}${appTable}`;
}

export function isPlaceholderServiceKey(value: string | undefined): boolean {
  const key = String(value ?? '').trim();
  if (!key) return true;
  return /^MY_/i.test(key) || /your[-_ ]?(supabase[-_ ]?)?service/i.test(key);
}

export function resolvePersistenceConfig(
  env: Record<string, string | undefined> = process.env
): PersistenceConfig {
  const url = String(env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

  if (!url) {
    return { enabled: false, url: '', serviceKey: '', projectHost: '', reason: 'SUPABASE_URL is not set' };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { enabled: false, url: '', serviceKey: '', projectHost: '', reason: 'SUPABASE_URL is not a valid URL' };
  }
  const localHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !localHost) {
    return {
      enabled: false,
      url,
      serviceKey: '',
      projectHost: parsed.hostname,
      reason: 'SUPABASE_URL must use https (http is allowed only for local tests)',
    };
  }
  if (isPlaceholderServiceKey(serviceKey)) {
    return {
      enabled: false,
      url,
      serviceKey: '',
      projectHost: parsed.hostname,
      reason: 'SUPABASE_SERVICE_ROLE_KEY is missing or still a placeholder',
    };
  }
  return { enabled: true, url, serviceKey, projectHost: parsed.hostname, reason: '' };
}

export function rowKeyFor(spec: TableSpec, row: Record<string, unknown>): string {
  const key: Record<string, unknown> = {};
  for (const column of spec.pk) key[column] = row[column] ?? null;
  return JSON.stringify(key);
}

export function parseRowKey(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid sync row key');
  }
  return parsed as Record<string, unknown>;
}

export function buildUpsertUrl(baseUrl: string, spec: TableSpec): string {
  const url = new URL(`${baseUrl}/rest/v1/${remoteTableName(spec.name)}`);
  url.searchParams.set('on_conflict', spec.pk.join(','));
  return url.toString();
}

export function buildDeleteUrl(
  baseUrl: string,
  spec: TableSpec,
  key: Record<string, unknown>
): string {
  const url = new URL(`${baseUrl}/rest/v1/${remoteTableName(spec.name)}`);
  for (const column of spec.pk) {
    url.searchParams.set(column, `eq.${String(key[column] ?? '')}`);
  }
  return url.toString();
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Keys present locally but absent remotely (or vice versa). */
export function diffRowKeys(
  left: readonly string[],
  right: readonly string[]
): { onlyLeft: string[]; onlyRight: string[] } {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return {
    onlyLeft: left.filter((key) => !rightSet.has(key)),
    onlyRight: right.filter((key) => !leftSet.has(key)),
  };
}

class SchemaMissingError extends Error {}

interface DirtyRow {
  table_name: string;
  row_key: string;
  updated_at: string;
}

function localColumns(db: SyncDatabase, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name?: unknown }>;
  return rows.map((row) => String(row.name ?? '')).filter(Boolean);
}

function localRow(db: SyncDatabase, spec: TableSpec, key: Record<string, unknown>): Record<string, unknown> | undefined {
  const where = spec.pk.map((column) => `"${column}" = ?`).join(' AND ');
  const params = spec.pk.map((column) => key[column] ?? null);
  return db.prepare(`SELECT * FROM "${spec.name}" WHERE ${where}`).get(...params) as
    | Record<string, unknown>
    | undefined;
}

function countDirty(db: SyncDatabase): number {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${DIRTY_TABLE}`).get() as { cnt?: unknown } | undefined;
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Installs SQLite triggers that record the primary key of every changed row in
 * a small dirty table. This is intentionally DB-native: it works for HTTP
 * routes and WebSocket writes without wrapping 200+ query call sites.
 */
export function installDirtyTracking(db: SyncDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${DIRTY_TABLE} (
      table_name TEXT NOT NULL,
      row_key TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (table_name, row_key)
    );
  `);

  for (const spec of APP_TABLES) {
    const keyArgs = spec.pk.map((column) => `'${column}', NEW."${column}"`).join(', ');
    const oldKeyArgs = spec.pk.map((column) => `'${column}', OLD."${column}"`).join(', ');
    const base = `_sync_${spec.name}`;
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS "${base}_ins" AFTER INSERT ON "${spec.name}" BEGIN
        INSERT INTO ${DIRTY_TABLE} (table_name, row_key, updated_at)
        VALUES ('${spec.name}', json_object(${keyArgs}), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(table_name, row_key) DO UPDATE SET updated_at = excluded.updated_at;
      END;
      CREATE TRIGGER IF NOT EXISTS "${base}_upd" AFTER UPDATE ON "${spec.name}" BEGIN
        INSERT INTO ${DIRTY_TABLE} (table_name, row_key, updated_at)
        VALUES ('${spec.name}', json_object(${keyArgs}), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(table_name, row_key) DO UPDATE SET updated_at = excluded.updated_at;
      END;
      CREATE TRIGGER IF NOT EXISTS "${base}_del" AFTER DELETE ON "${spec.name}" BEGIN
        INSERT INTO ${DIRTY_TABLE} (table_name, row_key, updated_at)
        VALUES ('${spec.name}', json_object(${oldKeyArgs}), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(table_name, row_key) DO UPDATE SET updated_at = excluded.updated_at;
      END;
    `);
  }
}

function markAllRowsDirty(db: SyncDatabase): void {
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO ${DIRTY_TABLE} (table_name, row_key, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(table_name, row_key) DO UPDATE SET updated_at = excluded.updated_at`
  );
  const transaction = db.transaction(() => {
    for (const spec of APP_TABLES) {
      const rows = db.prepare(`SELECT * FROM "${spec.name}"`).all() as Array<Record<string, unknown>>;
      for (const row of rows) insert.run(spec.name, rowKeyFor(spec, row), now);
    }
  });
  transaction();
}

function clearDirtyRows(db: SyncDatabase): void {
  try {
    db.prepare(`DELETE FROM ${DIRTY_TABLE}`).run();
  } catch {
    // The dirty table may not exist if persistence has never been initialised.
  }
}

function parseResponseText(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function defaultLogger(): PersistenceLogger {
  return {
    info: (message, meta) => console.log(`[persistence] ${message}`, meta ?? ''),
    warn: (message, meta) => console.warn(`[persistence] ${message}`, meta ?? ''),
    error: (message, meta) => console.error(`[persistence] ${message}`, meta ?? ''),
  };
}

export function createSupabasePersistence(
  db: SyncDatabase,
  env: Record<string, string | undefined> = process.env,
  logger: PersistenceLogger = defaultLogger()
): DurablePersistence {
  const config = resolvePersistenceConfig(env);
  let schemaReady = false;
  let hydrated = false;
  let lastSyncAt: string | null = null;
  let lastError: string | null = null;
  let lastErrorAt: string | null = null;
  let initializing: Promise<boolean> | null = null;
  let flushChain: Promise<boolean> = Promise.resolve(true);
  let interval: ReturnType<typeof setInterval> | null = null;
  let retryInterval: ReturnType<typeof setInterval> | null = null;
  let lastReportedError: string | null = null;

  const status = (): PersistenceStatus => ({
    enabled: config.enabled,
    mode: config.enabled ? 'supabase_postgrest' : 'sqlite_local_only',
    tablePrefix: TABLE_PREFIX,
    projectHost: config.projectHost || null,
    schemaReady,
    hydrated,
    durable: Boolean(config.enabled && schemaReady && hydrated && !lastError),
    pendingChanges: countDirty(db),
    lastSyncAt,
    lastError,
    lastErrorAt,
    reason: config.reason,
  });

  const recordError = (err: unknown, context: string): void => {
    const message = `${context}: ${errorMessage(err)}`;
    lastError = message;
    lastErrorAt = new Date().toISOString();
    if (lastReportedError !== message) {
      lastReportedError = message;
      logger.error(message.slice(0, 500));
    }
  };

  const recordSuccess = (): void => {
    lastSyncAt = new Date().toISOString();
    lastError = null;
    lastErrorAt = null;
    lastReportedError = null;
  };

  const restHeaders = (): Record<string, string> => ({
    apikey: config.serviceKey,
    Authorization: `Bearer ${config.serviceKey}`,
    'Content-Type': 'application/json',
  });

  async function fetchJson(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
    const res = await fetch(url, {
      ...init,
      headers: { ...restHeaders(), ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const text = await res.text();
    return { status: res.status, body: parseResponseText(text) };
  }

  function isMissingTable(status: number, body: unknown): boolean {
    if (status !== 404) return false;
    if (body && typeof body === 'object') {
      const record = body as Record<string, unknown>;
      const code = String(record.code ?? '');
      if (code === '42P01' || code === 'PGRST205') return true;
      const message = String(record.message ?? '').toLowerCase();
      if (message.includes('could not find the table') || message.includes('does not exist')) return true;
    }
    return true;
  }

  async function fetchRows(
    spec: TableSpec,
    options: { limit?: number } = {}
  ): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    const max = options.limit ?? Number.POSITIVE_INFINITY;
    let offset = 0;
    for (let page = 0; page < 10_000; page += 1) {
      const url = new URL(`${config.url}/rest/v1/${remoteTableName(spec.name)}`);
      url.searchParams.set('select', '*');
      url.searchParams.set('order', spec.pk.map((column) => `${column}.asc`).join(','));
      url.searchParams.set('limit', String(Math.min(PAGE_SIZE, Math.max(1, max - rows.length))));
      url.searchParams.set('offset', String(offset));
      const { status, body } = await fetchJson(url.toString());
      if (status === 404 && isMissingTable(status, body)) {
        throw new SchemaMissingError(`table ${remoteTableName(spec.name)} is missing`);
      }
      if (status < 200 || status >= 300) {
        throw new Error(`GET ${remoteTableName(spec.name)} -> ${status} ${JSON.stringify(body).slice(0, 300)}`);
      }
      if (!Array.isArray(body)) throw new Error(`GET ${remoteTableName(spec.name)} returned a non-array body`);
      const pageRows = body as Array<Record<string, unknown>>;
      rows.push(...pageRows);
      if (rows.length >= max || pageRows.length < PAGE_SIZE) break;
      offset += pageRows.length;
    }
    return rows;
  }

  async function upsertRows(spec: TableSpec, rows: Array<Record<string, unknown>>): Promise<void> {
    if (!rows.length) return;
    const url = buildUpsertUrl(config.url, spec);
    for (const chunk of chunkArray(rows, UPSERT_CHUNK)) {
      const { status, body } = await fetchJson(url, {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(chunk),
      });
      if (status < 200 || status >= 300) {
        throw new Error(`UPSERT ${remoteTableName(spec.name)} -> ${status} ${JSON.stringify(body).slice(0, 400)}`);
      }
    }
  }

  async function deleteRows(spec: TableSpec, keys: Array<Record<string, unknown>>): Promise<void> {
    for (const key of keys) {
      const { status, body } = await fetchJson(buildDeleteUrl(config.url, spec, key), {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
      });
      if (status < 200 || status >= 300) {
        throw new Error(`DELETE ${remoteTableName(spec.name)} -> ${status} ${JSON.stringify(body).slice(0, 300)}`);
      }
    }
  }

  async function hydrate(): Promise<void> {
    // Fetch everything first so a partial/outage cannot wipe the local cache.
    const remote = new Map<string, Array<Record<string, unknown>>>();
    const fetched = await Promise.all(
      APP_TABLES.map(async (spec) => ({ spec, rows: await fetchRows(spec) }))
    );
    for (const { spec, rows } of fetched) remote.set(spec.name, rows);

    // Writes made while persistence was degraded (for example before the SQL
    // migrations were applied) are still pending locally. They must win over the
    // remote copy for their own primary keys instead of being deleted by a later
    // hydrate. Everything else mirrors the durable store exactly.
    const pendingDirty = db
      .prepare(`SELECT table_name, row_key, updated_at FROM ${DIRTY_TABLE}`)
      .all() as DirtyRow[];
    const pendingKeys = new Set(pendingDirty.map((row) => `${row.table_name}\u0000${row.row_key}`));
    const isPending = (spec: TableSpec, key: string): boolean =>
      pendingKeys.has(`${spec.name}\u0000${key}`);

    const transaction = db.transaction(() => {
      // Delete local rows that no longer exist remotely (children first).
      for (const spec of [...APP_TABLES].reverse()) {
        const remoteRows = remote.get(spec.name) ?? [];
        const remoteKeys = new Set(remoteRows.map((row) => rowKeyFor(spec, row)));
        const localRows = db.prepare(`SELECT * FROM "${spec.name}"`).all() as Array<Record<string, unknown>>;
        for (const row of localRows) {
          const key = rowKeyFor(spec, row);
          if (remoteKeys.has(key)) continue;
          if (isPending(spec, key)) continue;
          const parsed = parseRowKey(key);
          const where = spec.pk.map((column) => `"${column}" = ?`).join(' AND ');
          db.prepare(`DELETE FROM "${spec.name}" WHERE ${where}`).run(
            ...spec.pk.map((column) => parsed[column] ?? null)
          );
        }
      }

      // Upsert remote rows (parents first), leaving pending local rows untouched.
      for (const spec of APP_TABLES) {
        const rows = remote.get(spec.name) ?? [];
        if (!rows.length) continue;
        const columns = localColumns(db, spec.name);
        if (!columns.length) throw new Error(`local table ${spec.name} is missing`);
        const pkSet = new Set(spec.pk);
        const updateColumns = columns.filter((column) => !pkSet.has(column));
        const placeholders = columns.map(() => '?').join(', ');
        const conflict = spec.pk.map((column) => `"${column}"`).join(', ');
        const update = updateColumns.length
          ? `DO UPDATE SET ${updateColumns.map((column) => `"${column}" = excluded."${column}"`).join(', ')}`
          : 'DO NOTHING';
        const statement = db.prepare(
          `INSERT INTO "${spec.name}" (${columns.map((column) => `"${column}"`).join(', ')})
           VALUES (${placeholders})
           ON CONFLICT(${conflict}) ${update}`
        );
        for (const row of rows) {
          if (isPending(spec, rowKeyFor(spec, row))) continue;
          statement.run(...columns.map((column) => row[column] ?? null));
        }
      }
    });
    transaction();

    // Hydration itself fires the dirty triggers for every mirrored row. Discard
    // those and restore the genuinely pending local changes captured above so
    // the next flush uploads only real user mutations.
    clearDirtyRows(db);
    if (pendingDirty.length) {
      const restore = db.prepare(
        `INSERT INTO ${DIRTY_TABLE} (table_name, row_key, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(table_name, row_key) DO UPDATE SET updated_at = excluded.updated_at`
      );
      const restoreDirty = db.transaction(() => {
        for (const row of pendingDirty) restore.run(row.table_name, row.row_key, row.updated_at);
      });
      restoreDirty();
    }
  }

  async function doFlush(): Promise<boolean> {
    if (!config.enabled) return true;
    // Before the schema exists we run local-only and report durable=false. Once
    // a previous successful hydrate has happened, failures are fail-closed.
    if (!hydrated) return true;
    if (!schemaReady) return false;

    const dirty = db.prepare(`SELECT table_name, row_key, updated_at FROM ${DIRTY_TABLE}`).all() as DirtyRow[];
    if (!dirty.length) {
      recordSuccess();
      return true;
    }

    const grouped = new Map<string, string[]>();
    for (const row of dirty) {
      const list = grouped.get(row.table_name) ?? [];
      list.push(row.row_key);
      grouped.set(row.table_name, list);
    }

    try {
      const operations: Array<{
        spec: TableSpec;
        upserts: Array<Record<string, unknown>>;
        deletes: Array<Record<string, unknown>>;
      }> = [];

      for (const spec of APP_TABLES) {
        const keys = grouped.get(spec.name);
        if (!keys?.length) continue;
        const upserts: Array<Record<string, unknown>> = [];
        const deletes: Array<Record<string, unknown>> = [];
        for (const keyText of keys) {
          const key = parseRowKey(keyText);
          const row = localRow(db, spec, key);
          if (row) upserts.push(row);
          else deletes.push(key);
        }
        operations.push({ spec, upserts, deletes });
      }

      for (const operation of operations) {
        await upsertRows(operation.spec, operation.upserts);
      }
      for (const operation of [...operations].reverse()) {
        await deleteRows(operation.spec, operation.deletes);
      }

      // Only clear the exact dirty entries observed at the start of this flush.
      // A row that was mutated again while the HTTP calls were in flight keeps a
      // newer updated_at and therefore stays queued for the next flush instead
      // of being silently acknowledged without being uploaded.
      const clearOne = db.prepare(
        `DELETE FROM ${DIRTY_TABLE} WHERE table_name = ? AND row_key = ? AND updated_at = ?`
      );
      const clearProcessed = db.transaction(() => {
        for (const row of dirty) clearOne.run(row.table_name, row.row_key, row.updated_at);
      });
      clearProcessed();
      recordSuccess();
      return true;
    } catch (err) {
      recordError(err, 'sync failed');
      return false;
    }
  }

  function flushNow(): Promise<boolean> {
    if (!config.enabled) return Promise.resolve(true);
    const run = flushChain.then(() => doFlush());
    flushChain = run.then(
      () => true,
      () => false
    );
    return run;
  }

  async function initializeOnce(): Promise<boolean> {
    if (!config.enabled) {
      logger.info('durable persistence disabled; using ephemeral SQLite only', { reason: config.reason });
      return false;
    }
    if (hydrated) return true;

    try {
      installDirtyTracking(db);
      // Probe every table in parallel, not just users: a partially populated
      // remote schema must never be overwritten by an "empty users table" local
      // upload, and sequential probes would exceed the Render health timeout if
      // Supabase were unreachable.
      const probes = await Promise.all(
        APP_TABLES.map(async (spec) => (await fetchRows(spec, { limit: 1 })).length > 0)
      );
      const remoteHasAnyRows = probes.some(Boolean);
      schemaReady = true;

      if (remoteHasAnyRows) {
        await hydrate();
        hydrated = true;
        if (countDirty(db) > 0) {
          const flushed = await flushNow();
          if (!flushed) throw new Error(lastError ?? 'pending local changes could not be uploaded');
        }
        recordSuccess();
        logger.info('durable persistence ready; local cache restored from Supabase', {
          host: config.projectHost,
          tables: APP_TABLES.length,
        });
      } else {
        // First run: preserve the existing local SQLite database by uploading
        // it, rather than discarding it in favour of an empty remote schema.
        hydrated = true;
        markAllRowsDirty(db);
        const ok = await flushNow();
        if (!ok) throw new Error(lastError ?? 'initial upload failed');
        logger.info('durable persistence ready; local cache uploaded to Supabase', {
          host: config.projectHost,
        });
      }
      return true;
    } catch (err) {
      schemaReady = false;
      hydrated = false;
      const missing = err instanceof SchemaMissingError;
      recordError(err, missing ? 'Supabase schema is not ready' : 'Supabase initialisation failed');
      if (missing) {
        logger.warn(
          'Apply supabase/migrations/202612040010_mp_durable_persistence.sql and ' +
            'supabase/migrations/202612040011_mp_durable_rls.sql, then restart. ' +
            'The server continues with an ephemeral local cache in the meantime.'
        );
      }
      return false;
    }
  }

  function initialize(): Promise<boolean> {
    if (initializing) return initializing;
    initializing = initializeOnce().finally(() => {
      initializing = null;
    });
    return initializing;
  }

  function startIntervals(): void {
    if (!config.enabled || interval) return;
    interval = setInterval(() => {
      if (!hydrated) return;
      if (countDirty(db) > 0) void flushNow();
    }, FLUSH_INTERVAL_MS);
    interval.unref?.();

    retryInterval = setInterval(() => {
      if (!hydrated) void initialize();
    }, RETRY_INTERVAL_MS);
    retryInterval.unref?.();
  }

  async function shutdown(): Promise<void> {
    if (interval) clearInterval(interval);
    if (retryInterval) clearInterval(retryInterval);
    interval = null;
    retryInterval = null;
    await flushNow();
  }

  if (config.enabled) startIntervals();

  return {
    config,
    initialize,
    flushNow,
    getStatus: status,
    pendingChanges: () => countDirty(db),
    shutdown,
    isDurable: () => Boolean(config.enabled && schemaReady && hydrated && !lastError),
  };
}
