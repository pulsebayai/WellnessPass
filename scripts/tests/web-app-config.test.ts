// 14 web-app S3 (spec T4, §3.9, §3.10, OD-3, R-6; AC-2). Tester-owned.
// (1) apps/mobile/app.json deep-equals __fixtures__/app-json-14.json = the 0e4e610 file minus exactly `expo.platforms`
//     (OD-3: that one deletion is the only approved app.json change; any other key change fails here).
// (2) apps/mobile/app.config.ts default export, called with that config (as Expo passes it), WP_E2E unset:
//     - WP_WEB unset → today's resolved config (P4): platforms ['android'], `web` exactly as app.json (no bundler/output);
//     - WP_WEB=1 → platforms ['android','web'], web = { ...app.json web, bundler: 'metro', output: 'single' };
//     - `updates` and `plugins` identical in both modes; nothing else differs.
// (3) apps/mobile/package.json: dependencies `react-dom` exactly "19.3.0" and `react-native-web` exactly "~0.21.4",
//     neither in devDependencies; `scripts` unchanged (packageJson:scripts is a fingerprint source, §3.9).
// (4) R-6 WP_WEB placement: across tracked files except sdlc/**, *.md and test paths (architecture.md → Test paths),
//     \bWP_WEB\b appears only in apps/mobile/app.config.ts and scripts/web-app-build.ts; eas.json has none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const mobile = path.join(root, 'apps', 'mobile');
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

const fixture = readJson(path.join(here, '__fixtures__', 'app-json-14.json'));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Expo config is untyped JSON here
type AnyConfig = Record<string, any>;

async function resolveConfig(env: { WP_WEB?: string }): Promise<AnyConfig> {
  const mod = await import(pathToFileURL(path.join(mobile, 'app.config.ts')).href);
  const fn = mod.default as (ctx: { config: AnyConfig; projectRoot: string; staticConfigPath: string | null; packageJsonPath: string | null }) => AnyConfig;
  const saved = { WP_WEB: process.env.WP_WEB, WP_E2E: process.env.WP_E2E };
  delete process.env.WP_E2E;
  if (env.WP_WEB === undefined) delete process.env.WP_WEB;
  else process.env.WP_WEB = env.WP_WEB;
  try {
    // A fresh deep copy each call, so the function cannot leak state between modes.
    const config = structuredClone(fixture.expo);
    return fn({
      config,
      projectRoot: mobile,
      staticConfigPath: path.join(mobile, 'app.json'),
      packageJsonPath: path.join(mobile, 'package.json'),
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// Today's (0e4e610) resolution of today's app.json with WP_E2E unset: updates enabled (real projectId), the
// expo-build-properties plugin appended with cleartext off. P4: without WP_WEB the new pair must give exactly this.
function todaysResolved(): AnyConfig {
  return {
    ...structuredClone(fixture.expo),
    platforms: ['android'],
    updates: { ...fixture.expo.updates, enabled: true },
    plugins: [...structuredClone(fixture.expo.plugins), ['expo-build-properties', { android: { usesCleartextTraffic: false } }]],
  };
}

test('fixture app-json-14.json is non-vacuous: no expo.platforms, the keys the app needs are there', () => {
  assert.equal('platforms' in fixture.expo, false);
  assert.equal(fixture.expo.slug, 'wellnesspass');
  assert.equal(fixture.expo.android.package, 'com.pulsebay.wellnesspass');
  assert.deepEqual(fixture.expo.web, { favicon: './assets/favicon.png' });
  assert.deepEqual(fixture.expo.runtimeVersion, { policy: 'appVersion' });
});

test('OD-3: apps/mobile/app.json deep-equals app-json-14.json (only expo.platforms removed)', () => {
  const appJson = readJson(path.join(mobile, 'app.json'));
  assert.deepStrictEqual(appJson, fixture);
});

test('app.config.ts without WP_WEB resolves to today\'s config (platforms android only, web untouched)', async () => {
  const got = await resolveConfig({});
  assert.deepStrictEqual(got.platforms, ['android']);
  assert.deepStrictEqual(got.web, { favicon: './assets/favicon.png' });
  assert.deepStrictEqual(got, todaysResolved());
});

test('app.config.ts with WP_WEB=1 adds web to platforms and web.bundler metro + output single', async () => {
  const got = await resolveConfig({ WP_WEB: '1' });
  assert.deepStrictEqual(got.platforms, ['android', 'web']);
  assert.deepStrictEqual(got.web, { favicon: './assets/favicon.png', bundler: 'metro', output: 'single' });
  const expected = { ...todaysResolved(), platforms: ['android', 'web'], web: { favicon: './assets/favicon.png', bundler: 'metro', output: 'single' } };
  assert.deepStrictEqual(got, expected);
});

test('app.config.ts: only WP_WEB === "1" switches web on ("0", "true", "" stay android-only)', async () => {
  for (const v of ['0', 'true', '', ' 1']) {
    const got = await resolveConfig({ WP_WEB: v });
    assert.deepStrictEqual(got.platforms, ['android'], `WP_WEB=${JSON.stringify(v)}`);
    assert.deepStrictEqual(got.web, { favicon: './assets/favicon.png' }, `WP_WEB=${JSON.stringify(v)}`);
  }
});

test('app.config.ts: updates and plugins are identical with and without WP_WEB', async () => {
  const a = await resolveConfig({});
  const b = await resolveConfig({ WP_WEB: '1' });
  assert.deepStrictEqual(b.updates, a.updates);
  assert.deepStrictEqual(b.plugins, a.plugins);
});

test('apps/mobile/package.json: react-dom 19.3.0 and react-native-web ~0.21.4 in dependencies only', () => {
  const pkg = readJson(path.join(mobile, 'package.json'));
  assert.equal(pkg.dependencies?.['react-dom'], '19.3.0');
  assert.equal(pkg.dependencies?.['react-native-web'], '~0.21.4');
  assert.equal(pkg.devDependencies?.['react-dom'], undefined);
  assert.equal(pkg.devDependencies?.['react-native-web'], undefined);
  assert.equal(pkg.peerDependencies?.['react-dom'], undefined);
  assert.equal(pkg.peerDependencies?.['react-native-web'], undefined);
  // react-dom must match react exactly (Expo 58 bundled pair).
  assert.equal(pkg.dependencies?.['react-dom'], pkg.dependencies?.react);
});

test('apps/mobile/package.json: scripts unchanged (packageJson:scripts is a fingerprint source)', () => {
  const pkg = readJson(path.join(mobile, 'package.json'));
  assert.deepStrictEqual(pkg.scripts, {
    start: 'expo start',
    android: 'expo run:android',
    typecheck: 'tsc --noEmit',
    test: 'jest --ci --reporters=default --reporters=jest-junit',
    'export:android': 'expo export -p android --output-dir dist',
    build: 'expo export -p android --output-dir dist',
  });
});

// ---- R-6: WP_WEB placement ----
const WP_WEB_RE = /\bWP_WEB\b/;
const ALLOWED_WP_WEB = new Set(['apps/mobile/app.config.ts', 'scripts/web-app-build.ts']);

/** architecture.md → Test paths (tester-only), plus sdlc/** and *.md (docs), excluded from the placement scan. */
export function isExcludedPath(rel: string): boolean {
  if (rel.startsWith('sdlc/') || rel.endsWith('.md')) return true;
  if (/\.test\.(ts|tsx|sh)$/.test(rel)) return true;
  if (rel.startsWith('scripts/tests/') || rel.startsWith('apps/web/e2e/') || rel.startsWith('apps/mobile/.maestro/')) return true;
  if (rel.startsWith('supabase/tests/') || rel === 'apps/web/playwright.config.ts') return true;
  if (/(^|\/)(__fixtures__|test-utils)\//.test(rel)) return true;
  return false;
}

function wpWebFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const files = out.split('\0').filter(Boolean);
  assert.ok(files.length > 100, 'git ls-files returned too few files');
  const hits: string[] = [];
  for (const rel of files) {
    if (isExcludedPath(rel)) continue;
    const abs = path.join(root, rel);
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) continue; // binary
    if (WP_WEB_RE.test(buf.toString('utf8'))) hits.push(rel);
  }
  return hits.sort();
}

test('R-6 matcher and exclusions are non-vacuous', () => {
  assert.ok(WP_WEB_RE.test("process.env.WP_WEB === '1'"));
  assert.ok(WP_WEB_RE.test('WP_WEB=1 expo export'));
  assert.ok(!WP_WEB_RE.test('EXPO_PUBLIC_WP_WEBSITE'));
  assert.ok(!WP_WEB_RE.test('WP_WEB_APP_ORIGINS'));
  assert.equal(isExcludedPath('scripts/tests/web-app-config.test.ts'), true);
  assert.equal(isExcludedPath('sdlc/features/14-web-app/spec.md'), true);
  assert.equal(isExcludedPath('apps/mobile/src/lib/x.web.test.ts'), true);
  assert.equal(isExcludedPath('apps/mobile/app.config.ts'), false);
  assert.equal(isExcludedPath('apps/mobile/eas.json'), false);
  assert.equal(isExcludedPath('.github/workflows/ci.yml'), false);
});

test('R-6: WP_WEB appears only in apps/mobile/app.config.ts and scripts/web-app-build.ts', () => {
  const hits = wpWebFiles();
  const stray = hits.filter((f) => !ALLOWED_WP_WEB.has(f));
  assert.deepStrictEqual(stray, [], `WP_WEB outside the allowed files: ${stray.join(', ')}`);
  assert.ok(hits.includes('apps/mobile/app.config.ts'), 'app.config.ts must read WP_WEB (§3.9)');
});

test('R-6: eas.json has no WP_WEB', () => {
  const eas = fs.readFileSync(path.join(mobile, 'eas.json'), 'utf8');
  assert.equal(WP_WEB_RE.test(eas), false);
});
