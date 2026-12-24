// 14 web app build (spec AC-1, §4.2, §4.2a, §4.3, §4.4; plan S7).
//   EXPO_PUBLIC_SUPABASE_URL=<url> [EXPO_PUBLIC_SUPABASE_ANON_KEY=<public key>] node scripts/web-app-build.ts
// 1. checkEnv: refuses (exit 1, before any export) a URL that is not https://<20-char ref>.supabase.co or
//    http://127.0.0.1|localhost:<port>, an `sb_secret_` key, or a JWT key whose payload role is service_role. Reasons
//    name the variable, never its value.
// 2. Runs `pnpm --filter @wp/mobile exec expo export -p web --output-dir dist-web --clear` with WP_WEB=1 and
//    EXPO_PUBLIC_WP_SCAN_HOOK=0 for the child only.
// 3. Post-processes apps/mobile/dist-web: copies scripts/web-app/static/wp-watchdog.js, inserts the watchdog tag first
//    in <head>, replaces every <noscript> by the ux one first in <body>, deletes metadata.json.
// 4. checkExport on the processed tree (exit 1 on any reason), then writes .vercel/output/{config.json, static/}
//    (Build Output API v3, routes of §4.3, headers of §4.4).
// Reads no secret; prints no URL or key value.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const URL_VAR = 'EXPO_PUBLIC_SUPABASE_URL';
const KEY_VAR = 'EXPO_PUBLIC_SUPABASE_ANON_KEY';
const HOSTED_RE = /^https:\/\/[a-z]{20}\.supabase\.co\/?$/;
const LOCAL_RE = /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}\/?$/;

const WATCHDOG_TAG = '<script src="/wp-watchdog.js"></script>';
const NOSCRIPT_TEXT = 'Turn on JavaScript to use Wellness Pass.';
const NOSCRIPT_TAG = `<noscript>${NOSCRIPT_TEXT}</noscript>`;

type Env = Record<string, string | undefined>;

function jwtRole(value: string): string | null {
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { role?: unknown };
    return typeof payload?.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

/** AC-1 refusals; [] = ok. Reasons name the variable, never its value. */
export function checkEnv(env: Env): string[] {
  const reasons: string[] = [];
  const url = env[URL_VAR];
  if (!url) {
    reasons.push(`${URL_VAR} is not set`);
  } else if (!HOSTED_RE.test(url) && !LOCAL_RE.test(url)) {
    reasons.push(`${URL_VAR} is not a hosted Supabase project origin (https, 20-char ref) or a local stack origin (http, loopback, port)`);
  }
  const key = env[KEY_VAR];
  if (key) {
    if (key.startsWith('sb_secret_')) reasons.push(`${KEY_VAR} is a secret key (sb_secret_), not a public key`);
    else if (jwtRole(key) === 'service_role') reasons.push(`${KEY_VAR} is a service_role JWT, not a public key`);
  }
  return reasons;
}

/** spec §4.4 Content-Security-Policy; `upgrade-insecure-requests` only for an https Supabase URL. */
export function cspFor(supabaseUrl: string): string {
  const origin = new URL(supabaseUrl).origin;
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    `font-src 'self' data:; connect-src ${origin} https://*.ingest.sentry.io https://*.ingest.us.sentry.io ` +
    "https://*.ingest.de.sentry.io; manifest-src 'self'; base-uri 'none'; form-action 'none'; " +
    "frame-ancestors 'none'; object-src 'none'; worker-src 'none'";
  return origin.startsWith('https://') ? `${csp}; upgrade-insecure-requests` : csp;
}

function securityHeaders(supabaseUrl: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Security-Policy': cspFor(supabaseUrl),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (new URL(supabaseUrl).protocol === 'https:') h['Strict-Transport-Security'] = 'max-age=63072000; includeSubDomains';
  return h;
}

/** spec §4.3 routes, in order (Build Output API v3 config.json). */
export function routesFor(supabaseUrl: string): { version: 3; routes: object[] } {
  return {
    version: 3,
    routes: [
      { src: '^/_expo/static/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
      { src: '^/(.*)$', headers: securityHeaders(supabaseUrl), continue: true },
      { src: '^/(index\\.html)?$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
      { src: '^/wp-watchdog\\.js$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
      { src: '^/favicon\\.ico$', headers: { 'Cache-Control': 'public, max-age=3600' }, continue: true },
      { handle: 'filesystem' },
      { src: '^/_expo/.*$', status: 404 },
      { src: '^/(.*)$', dest: '/index.html', headers: { 'Cache-Control': 'no-cache' } },
    ],
  };
}

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}

const TEXT_EXT = new Set(['.js', '.mjs', '.html', '.json', '.map', '.css', '.txt', '.svg']);
/** R6: a key-shaped secret, not the bare prefix (supabase-js carries the literal `sb_secret_` in its own key check). */
const SECRET_KEY_RE = /sb_secret_[A-Za-z0-9_-]{8,}/;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
/** R39: deploy-job secrets whose exact values must never reach the export (spec §4.5). */
export const BUILD_FORBIDDEN_ENV = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'PIN_LOGIN_FORWARD_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_TOKEN'] as const;
/** R39: shorter values are ignored, so short or empty values cannot false-match. */
const FORBIDDEN_VALUE_MIN = 8;

/**
 * AC-1 / R2 / R4 / §4.2a checks on the static root (the dir holding index.html); [] = ok. Never echoes a value.
 * R39: `env` values (length ≥ 8) of BUILD_FORBIDDEN_ENV are refused in any text file; the reason names the variable only.
 */
export function checkExport(dir: string, env: Env = {}): string[] {
  const reasons: string[] = [];
  const forbidden: [string, string][] = [];
  for (const name of BUILD_FORBIDDEN_ENV) {
    const v = env[name];
    if (typeof v === 'string' && v.length >= FORBIDDEN_VALUE_MIN) forbidden.push([name, v]);
  }
  const files = walk(dir);
  for (const f of files) {
    if (f.includes('e2e-scan')) reasons.push(`${f}: e2e-scan route in the web export`);
    if (!TEXT_EXT.has(path.extname(f).toLowerCase())) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    if (SECRET_KEY_RE.test(text)) reasons.push(`${f}: contains an sb_secret_ key`);
    if (text.includes('PIN_LOGIN_FORWARD_SECRET')) reasons.push(`${f}: contains PIN_LOGIN_FORWARD_SECRET`);
    for (const m of text.match(JWT_RE) ?? []) {
      if (jwtRole(m) === 'service_role') {
        reasons.push(`${f}: contains a service_role JWT`);
        break;
      }
    }
    if (f.endsWith('.js') && text.includes('getUserMedia')) reasons.push(`${f}: contains getUserMedia (R2)`);
    for (const [name, v] of forbidden) {
      if (text.includes(v)) reasons.push(`${f}: contains the value of ${name}`);
    }
  }
  const indexPath = path.join(dir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    reasons.push('index.html missing');
    return reasons;
  }
  const html = fs.readFileSync(indexPath, 'utf8');
  const noscripts = [...html.matchAll(/<noscript(?:\s[^>]*)?>([\s\S]*?)<\/noscript>/gi)];
  const openings = (html.match(/<noscript[\s>]/gi) ?? []).length;
  if (openings !== 1 || noscripts.length !== 1) {
    reasons.push(`index.html: expected exactly one <noscript>, found ${openings}`);
  } else if (noscripts[0][1].trim() !== NOSCRIPT_TEXT) {
    reasons.push('index.html: <noscript> text is not the ux copy');
  }
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\ssrc\s*=/i.test(` ${m[1]}`)) {
      reasons.push('index.html: a <script> without src (inline script)');
      break;
    }
  }
  return reasons;
}

/** §4.2a: watchdog tag first in <head>; every <noscript> replaced by the ux one, first in <body>. */
function processIndex(html: string): string {
  let out = html.replace(/<noscript(?:\s[^>]*)?>[\s\S]*?<\/noscript>/gi, '');
  const head = /<head(?:\s[^>]*)?>/i.exec(out);
  if (!head) throw new Error('index.html has no <head>');
  out = out.slice(0, head.index + head[0].length) + `\n    ${WATCHDOG_TAG}` + out.slice(head.index + head[0].length);
  const body = /<body(?:\s[^>]*)?>/i.exec(out);
  if (!body) throw new Error('index.html has no <body>');
  out = out.slice(0, body.index + body[0].length) + `\n    ${NOSCRIPT_TAG}` + out.slice(body.index + body[0].length);
  return out;
}

function fail(lines: string[]): never {
  for (const l of lines) console.error(`web-app-build: ${l}`);
  process.exit(1);
}

function main(): void {
  const envReasons = checkEnv(process.env);
  if (envReasons.length > 0) fail(envReasons);
  const supabaseUrl = process.env[URL_VAR] as string;

  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const exportDir = path.join(root, 'apps', 'mobile', 'dist-web');
  const outDir = path.join(root, '.vercel', 'output');
  fs.rmSync(outDir, { recursive: true, force: true });

  const r = spawnSync('pnpm', ['--filter', '@wp/mobile', 'exec', 'expo', 'export', '-p', 'web', '--output-dir', 'dist-web', '--clear'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, WP_WEB: '1', EXPO_PUBLIC_WP_SCAN_HOOK: '0' },
  });
  if (r.error) fail([`could not run pnpm: ${r.error.name}`]);
  if (r.status !== 0) fail([`expo export failed (exit ${r.status ?? r.signal})`]);

  fs.copyFileSync(path.join(root, 'scripts', 'web-app', 'static', 'wp-watchdog.js'), path.join(exportDir, 'wp-watchdog.js'));
  fs.rmSync(path.join(exportDir, 'metadata.json'), { force: true });
  const indexPath = path.join(exportDir, 'index.html');
  if (!fs.existsSync(indexPath)) fail(['expo export wrote no index.html']);
  fs.writeFileSync(indexPath, processIndex(fs.readFileSync(indexPath, 'utf8')));

  const exportReasons = checkExport(exportDir, process.env);
  if (exportReasons.length > 0) fail(exportReasons);

  fs.mkdirSync(outDir, { recursive: true });
  fs.cpSync(exportDir, path.join(outDir, 'static'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'config.json'), `${JSON.stringify(routesFor(supabaseUrl), null, 2)}\n`);
  console.log(`web-app-build: wrote .vercel/output (${walk(path.join(outDir, 'static')).length} static files)`);
}

const invoked = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : '';
if (invoked === fs.realpathSync(fileURLToPath(import.meta.url))) main();
