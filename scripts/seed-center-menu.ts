// Writes the placeholder center menu (scripts/menu-default.ts) to ONE existing center (04 AC-20, R-5; spec l.291).
// Run by the owner on staging/prod (the staging test center at 04-A release; Pondicherry once its content exists, Q11);
// the production-gate hook blocks Claude from running it against anything but local or dev.
// Writes only through public.ops_upsert_menu_item, upserting by (center, kind, code): ids stay stable, drifted labels
// and sort orders are restored, every MENU_DEFAULT item is set active (items outside MENU_DEFAULT are left alone).
// Idempotent. Writes no ledger, visit, order or audit row. Never prints the service key.
// Usage: node scripts/seed-center-menu.ts --slug <slug> [--confirm-env=<project ref>]
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Local or approved non-production refs (scripts/assert-dev-ref.sh)
// need no --confirm-env; any other project needs --confirm-env equal to its ref.
// Exit codes: 0 done · 1 missing env or write failure · 2 bad arguments or unknown slug (nothing written) · 3 target
// refused (before any network use).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
// Direct file import: root does not depend on @wp/domain (see seed-fixtures.ts). slug.ts has no imports.
import { isValidCenterSlug } from '../packages/domain/src/slug.ts';
import { MENU_DEFAULT } from './menu-default.ts';

const USAGE =
  'Usage: node scripts/seed-center-menu.ts --slug <center slug> [--confirm-env=<project ref>]\n' +
  'Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. --confirm-env is required for any project that is not local or dev.\n';

function fail(message: string, code = 1): never {
  process.stderr.write(message.endsWith('\n') ? message : `${message}\n`);
  process.exit(code);
}

// (1) Arguments first: nothing from the environment, no network.
function parseArgs(argv: string[]): { slug: string; confirmEnv: string | null } {
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(slug|confirm-env)(?:=(.*))?$/s.exec(argv[i]!);
    if (!m) fail(`Unknown argument.\n${USAGE}`, 2);
    const value = m[2] ?? argv[++i];
    if (value === undefined || m[1]! in values) fail(USAGE, 2);
    values[m[1]!] = value;
  }
  if (values.slug === undefined) fail(USAGE, 2);
  if (!isValidCenterSlug(values.slug)) {
    fail(`--slug must be a center slug (3-40 lowercase letters/digits in hyphen-separated runs, not reserved).\n${USAGE}`, 2);
  }
  return { slug: values.slug, confirmEnv: values['confirm-env'] ?? null };
}

const args = parseArgs(process.argv.slice(2));

// (2) Target guard, still before any client exists. The URL itself is never echoed (only a matched ref).
const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
if (!url) fail(`SUPABASE_URL is required.\n${USAGE}`);
const devOrLocal = spawnSync('bash', [path.join(here, 'assert-dev-ref.sh'), url], { encoding: 'utf8' }).status === 0;
if (!devOrLocal) {
  const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url)?.[1];
  if (!ref) {
    fail('refusing: SUPABASE_URL is not local, not an approved non-production project and not a https://<ref>.supabase.co URL', 3);
  }
  if (args.confirmEnv !== ref) {
    fail(`refusing: ${ref} is not local or an approved non-production project; re-run with --confirm-env=${ref} to confirm this target`, 3);
  }
}
if (!key) fail(`SUPABASE_SERVICE_ROLE_KEY is required.\n${USAGE}`);

// (3) Only now load the client.
const { createClient } = await import('@supabase/supabase-js');
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

let centerId: string;
try {
  const c = await admin.from('centers').select('id').eq('slug', args.slug).maybeSingle();
  if (c.error) throw new Error(c.error.message);
  if (!c.data) fail(`no center with slug ${args.slug}; nothing was written`, 2);
  centerId = c.data.id as string;
} catch (e) {
  fail(`seed-center-menu failed before writing anything: ${why(e)}`);
}

let written = 0;
try {
  for (const item of MENU_DEFAULT) {
    const r = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: centerId, p_kind: item.kind, p_code: item.code, p_label: item.label,
      p_sort_order: item.sortOrder, p_is_active: true,
    });
    if (r.error) throw new Error(r.error.message);
    written++;
  }
} catch (e) {
  fail(`seed-center-menu failed after ${written} of ${MENU_DEFAULT.length} items (re-run to finish; it is idempotent): ${why(e)}`);
}

process.stdout.write(`seeded menu ${args.slug} (${MENU_DEFAULT.length} items)\n`);
