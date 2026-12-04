#!/usr/bin/env node
// Builds supabase/apply-mp-schema.sql from the three ordered migrations.
//
// The individual migrations stay canonical (they are what Supabase CLI applies
// in order). The bundle exists because pasting three separate files into the
// Supabase SQL editor is easy to get wrong (wrong order, a skipped file, or a
// partial run). The bundle:
//   * runs as one transaction, so a failure rolls back instead of leaving a
//     half-created namespace,
//   * creates tables/columns/indexes first and applies the RLS lockdown last,
//   * keeps every statement additive and repeatable (IF NOT EXISTS /
//     ADD COLUMN IF NOT EXISTS / guarded DO blocks),
//   * never drops, truncates, or deletes application data.
//
// Usage:
//   node scripts/build-supabase-bundle.mjs          # write the bundle
//   node scripts/build-supabase-bundle.mjs --check  # fail if it is stale

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const BUNDLE_OUTPUT = 'supabase/apply-mp-schema.sql';

/**
 * Ordered for safety, not by filename number:
 *   1. create every mp_* table, index, and the private Storage bucket;
 *   2. add the later OTP columns/index (idempotent against 0010);
 *   3. enable RLS and revoke browser roles last, so there is no window where a
 *      newly created table is reachable without the lockdown.
 */
export const BUNDLE_SOURCES = [
  {
    file: 'supabase/migrations/202612040010_mp_durable_persistence.sql',
    phase: 'PHASE 1/3 - tables, indexes, and private attachment bucket',
  },
  {
    file: 'supabase/migrations/202612040012_mp_sms_otp_registration.sql',
    phase: 'PHASE 2/3 - additive SMS OTP columns and index',
  },
  {
    file: 'supabase/migrations/202612040011_mp_durable_rls.sql',
    phase: 'PHASE 3/3 - enable RLS and grant only service_role',
  },
];

/** Remove only the outer transaction statements, never a DO-block BEGIN. */
export function stripOuterTransaction(sql) {
  return sql
    .replace(/^[ \t]*BEGIN;[ \t]*$/gim, '')
    .replace(/^[ \t]*COMMIT;[ \t]*$/gim, '')
    .trim();
}

export function buildBundle(root = process.cwd()) {
  const rule = '-- ' + '='.repeat(73);
  const sections = BUNDLE_SOURCES.map(({ file, phase }) => {
    const source = stripOuterTransaction(fs.readFileSync(path.join(root, file), 'utf8'));
    if (!source) throw new Error(`Migration source is empty: ${file}`);
    return `${rule}\n-- ${phase}\n-- Source: ${file}\n${rule}\n\n${source}`;
  });

  return `-- Messenger Pro Web - complete Supabase schema for the existing project
--
-- GENERATED FILE - do not edit by hand.
-- Regenerate with: node scripts/build-supabase-bundle.mjs
--
-- This is the single ordered script to paste into the existing Supabase
-- project's SQL editor. It is the same DDL as:
--   supabase/migrations/202612040010_mp_durable_persistence.sql
--   supabase/migrations/202612040012_mp_sms_otp_registration.sql
--   supabase/migrations/202612040011_mp_durable_rls.sql
--
-- Properties:
--   * One transaction: any failure rolls the whole run back.
--   * Additive and repeatable: IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
--   * No DROP, TRUNCATE, or DELETE of application data.
--   * Does not touch the existing public tables (profiles, messages, ...).
--   * Namespaced tables only: public.mp_*.
--   * RLS is applied last; anon/authenticated are revoked and only service_role
--     is granted access. No permissive policy is created.
--
-- Do NOT run supabase/migrations/202611290001_initial_schema.sql against this
-- project. That legacy migration targets a different schema.

BEGIN;

${sections.join('\n\n')}

COMMIT;
`;
}

function main() {
  const root = process.cwd();
  const check = process.argv.includes('--check');
  const outPath = path.join(root, BUNDLE_OUTPUT);
  const expected = buildBundle(root);

  if (check) {
    const actual = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    if (actual !== expected) {
      console.error(
        `[supabase-bundle] ${BUNDLE_OUTPUT} is stale. Run: node scripts/build-supabase-bundle.mjs`
      );
      process.exitCode = 1;
      return;
    }
    console.log(`[supabase-bundle] ${BUNDLE_OUTPUT} is current`);
    return;
  }

  fs.writeFileSync(outPath, expected);
  console.log(`[supabase-bundle] wrote ${BUNDLE_OUTPUT} (${expected.split('\n').length} lines)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
