// maint android-e2e-speed §4.2 / §7 S1–S2 (owner 10 Dec 2026; sdlc/maint/android-e2e-speed.md):
// scripts/ci/android-e2e-fingerprint.sh — the input fingerprint that keys reuse of the E2E-variant APK.
// CLI under test: bash scripts/ci/android-e2e-fingerprint.sh [--out-dir <dir>] (run from the repo root).
// Contract pinned here (design §4.2):
// - Manifest <out-dir>/manifest.txt starts `wp-e2e-apk-fingerprint v1`; `file <mode> <blob> <path>` per tracked input
//   (apps/mobile, packages, root package/lock/workspace/.nvmrc/.npmrc/tsconfig.base.json, patches, the android-e2e
//   workflow, the script itself) minus .maestro, mobile/packages tests, __fixtures__, test-utils, with
//   apps/mobile/src/app/** re-included in full; `env <NAME> sha256:<hex>` for EXPO_*/WP_*/SENTRY_*/EAS_*/NODE_ENV
//   (value never printed); `tool node|java|ndk|image` lines.
// - key=wp-e2e-apk-v1-<sha256 of manifest.txt>, cacheable=true|false, ndk=<x.y.z|unknown> to $GITHUB_OUTPUT and stdout;
//   a step-summary line `E2E APK fingerprint: <key> (<n> files, <m> env)`.
// - Fail closed (cacheable=false, a ::notice, exit 0): a modified tracked input or an untracked non-ignored file under
//   the inputs; a `workspace:` dependency of apps/mobile outside packages/. Exit 2 on a usage error only.
// - The script never names the scan-hook build variable (eas-scan-hook.test.sh case 2 scans scripts/ci/**).
// Harness: a throwaway repo built from `git archive HEAD` (works on CI's shallow checkout), plus the working-tree copy of
// the script committed into it; each case is a `git clone --shared` of that base with one committed change. PATH shims:
// `java` (fixed version line) and, for one case, a `node` wrapper. The script runs with a minimal explicit env, so the
// runner's own variables never leak into the key.
// Red at the test commit: the script does not exist → every case fails with "fingerprint script missing".
// Test data: no phone, name or key; the planted canary value is made up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const REL = 'scripts/ci/android-e2e-fingerprint.sh';
const script = path.join(root, REL);
const SCAN_HOOK_VAR = ['EXPO', 'PUBLIC', 'WP', 'SCAN', 'HOOK'].join('_');
const KEY_RE = /^wp-e2e-apk-v1-[0-9a-f]{64}$/;
const JAVA_LINE = 'openjdk version "17.0.99" 2026-01-20';
const tmpDirs: string[] = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
const mkTmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmpDirs.push(d);
  return d;
};
const GIT_ID = ['-c', 'user.name=wp-test', '-c', 'user.email=wp-test@example.test', '-c', 'commit.gpgsign=false'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8' });

function shims(javaLine: string, nodeVersion?: string) {
  const dir = mkTmp('wp-fp-bin-');
  fs.writeFileSync(path.join(dir, 'java'), `#!/usr/bin/env bash\necho '${javaLine}' >&2\necho 'OpenJDK Runtime Environment (fake)' >&2\n`, { mode: 0o755 });
  if (nodeVersion) {
    const real = process.execPath;
    fs.writeFileSync(
      path.join(dir, 'node'),
      `#!/usr/bin/env bash\nif [ "$*" = "-p process.version" ]; then echo '${nodeVersion}'; exit 0; fi\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
  }
  return dir;
}
const defaultShims = shims(JAVA_LINE);

let baseDir: string | undefined;
function base(): string {
  if (!fs.existsSync(script)) throw new Error(`fingerprint script missing: ${REL} (T2 builder)`);
  if (baseDir) return baseDir;
  const d = mkTmp('wp-fp-base-');
  const tar = execFileSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', d], { input: tar });
  fs.mkdirSync(path.join(d, 'scripts', 'ci'), { recursive: true });
  fs.copyFileSync(script, path.join(d, REL));
  git(d, 'init', '-q');
  git(d, 'add', '-A', '-f', '.');
  git(d, 'commit', '-qm', 'base');
  baseDir = d;
  return d;
}
function clone(): string {
  const b = base();
  const d = path.join(mkTmp('wp-fp-case-'), 'repo');
  git(path.dirname(d), 'clone', '--quiet', '--shared', b, d);
  return d;
}
function commitChange(repo: string, rel: string, content: string) {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const old = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  fs.writeFileSync(p, old + content);
  git(repo, 'add', '-f', rel);
  git(repo, 'commit', '-qm', `change ${rel}`);
}

type Run = { status: number | null; stdout: string; out: Record<string, string>; summary: string; manifest: string; manifestPath: string };
function fingerprint(repo: string, opts: { env?: Record<string, string>; bin?: string; args?: string[] } = {}): Run {
  const t = mkTmp('wp-fp-run-');
  const outDir = path.join(t, 'fp');
  const ghOut = path.join(t, 'gh-output');
  const ghSum = path.join(t, 'gh-summary');
  fs.writeFileSync(ghOut, '');
  fs.writeFileSync(ghSum, '');
  const env: Record<string, string> = {
    PATH: `${opts.bin ?? defaultShims}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: process.env.HOME ?? t,
    LC_ALL: 'C',
    ImageOS: 'ubuntu24',
    GITHUB_OUTPUT: ghOut,
    GITHUB_STEP_SUMMARY: ghSum,
    ...(opts.env ?? {}),
  };
  const r = spawnSync('bash', [path.join(repo, REL), ...(opts.args ?? ['--out-dir', outDir])], { cwd: repo, env, encoding: 'utf8' });
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(ghOut, 'utf8').split('\n')) {
    const m = /^(key|cacheable|ndk)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  const manifestPath = path.join(outDir, 'manifest.txt');
  return {
    status: r.status,
    stdout: `${r.stdout}${r.stderr}`,
    out,
    summary: fs.readFileSync(ghSum, 'utf8'),
    manifest: fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : '',
    manifestPath,
  };
}
function okKey(r: Run): string {
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}`);
  assert.equal(r.out.cacheable, 'true', `cacheable should be true\n${r.stdout}`);
  assert.match(r.out.key ?? '', KEY_RE);
  return r.out.key;
}
let baseKeyMemo: string | undefined;
const baseKey = () => (baseKeyMemo ??= okKey(fingerprint(clone())));

test('S1 script exists and never names the scan-hook build variable', () => {
  assert.ok(fs.existsSync(script), `fingerprint script missing: ${REL} (T2 builder)`);
  assert.ok(!fs.readFileSync(script, 'utf8').includes(SCAN_HOOK_VAR), `${REL} must not contain ${SCAN_HOOK_VAR}`);
});

test('S1 clean tree: same key twice, key format, cacheable=true, outputs and summary', () => {
  const a = fingerprint(clone());
  const b = fingerprint(clone());
  const ka = okKey(a);
  assert.equal(okKey(b), ka, 'same tree → same key');
  assert.equal(a.out.ndk, 'unknown', 'no RN libs.versions.toml in the clone → ndk=unknown');
  assert.ok(a.stdout.includes(`key=${ka}`), 'key printed to stdout');
  assert.match(a.summary, new RegExp(`E2E APK fingerprint: ${ka} \\(\\d+ files, \\d+ env\\)`));
  assert.match(a.stdout, /::warning title=e2e apk::NDK version not found; NDK pre-install skipped/);
});

test('S1 manifest shape: header, inputs, exclusions, tools; key = sha256(manifest.txt)', () => {
  const r = fingerprint(clone());
  const key = okKey(r);
  const bytes = fs.readFileSync(r.manifestPath);
  assert.equal(key, `wp-e2e-apk-v1-${createHash('sha256').update(bytes).digest('hex')}`);
  const lines = r.manifest.split('\n').filter(Boolean);
  assert.equal(lines[0], 'wp-e2e-apk-fingerprint v1');
  const files = lines.filter((l) => l.startsWith('file ')).map((l) => {
    const m = /^file (\d{6}) ([0-9a-f]{40,64}) (.+)$/.exec(l);
    assert.ok(m, `bad file line: ${l}`);
    return m[3];
  });
  for (const must of ['apps/mobile/package.json', 'apps/mobile/app.config.ts', 'apps/mobile/app.json', 'apps/mobile/eas.json',
    'apps/mobile/metro.config.js', 'packages/domain/package.json', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    '.nvmrc', 'tsconfig.base.json', '.github/workflows/android-e2e.yml', REL]) {
    assert.ok(files.includes(must), `manifest lacks ${must}`);
  }
  assert.ok(files.some((f) => f.startsWith('apps/mobile/src/app/')), 'apps/mobile/src/app/** is an input');
  for (const f of files) {
    assert.ok(!f.startsWith('apps/mobile/.maestro/'), `excluded flow in manifest: ${f}`);
    assert.ok(!/\.test\.tsx?$/.test(f) || f.startsWith('apps/mobile/src/app/'), `excluded test in manifest: ${f}`);
    assert.ok(!f.includes('/__fixtures__/') && !f.includes('/test-utils/'), `excluded test path in manifest: ${f}`);
    assert.ok(!/^(apps\/web|supabase|sdlc|scripts\/tests)\//.test(f), `non-input in manifest: ${f}`);
  }
  const fileLines = lines.filter((l) => l.startsWith('file '));
  assert.deepEqual(fileLines, [...fileLines].sort(), 'file section sorted with LC_ALL=C sort (ASCII lines)');
  assert.ok(lines.includes(`tool java ${JAVA_LINE}`), 'tool java = first line of java -version');
  assert.ok(lines.includes(`tool node ${process.version}`), 'tool node = node -p process.version');
  assert.ok(lines.includes('tool ndk unknown'));
  assert.ok(lines.includes('tool image ubuntu24'));
});

const CHANGES: Array<[string, string, string]> = [
  ['mobile source', 'apps/mobile/src/components/ZzProbe.tsx', 'export const zz = 1;\n'],
  ['route-dir test file (re-included)', 'apps/mobile/src/app/zz-probe.test.tsx', 'export {};\n'],
  ['domain source', 'packages/domain/src/zz-probe.ts', 'export const zz = 1;\n'],
  ['lockfile', 'pnpm-lock.yaml', '\n# zz probe\n'],
  ['app.json', 'apps/mobile/app.json', '\n'],
  ['eas.json', 'apps/mobile/eas.json', '\n'],
  ['metro.config.js', 'apps/mobile/metro.config.js', '\n// zz probe\n'],
  ['app.config.ts', 'apps/mobile/app.config.ts', '\n// zz probe\n'],
  ['android-e2e workflow', '.github/workflows/android-e2e.yml', '\n# zz probe\n'],
];
for (const [label, rel, content] of CHANGES) {
  test(`S2 key changes after a committed change to ${label} (${rel})`, () => {
    const k0 = baseKey();
    const repo = clone();
    commitChange(repo, rel, content);
    assert.notEqual(okKey(fingerprint(repo)), k0);
  });
}

const NON_INPUTS: Array<[string, string, string]> = [
  ['a Maestro flow', 'apps/mobile/.maestro/signin-member.yaml', '\n# zz probe\n'],
  ['a component test', 'apps/mobile/src/components/ZzProbe.test.tsx', 'export {};\n'],
  ['apps/web', 'apps/web/zz-probe.ts', 'export {};\n'],
  ['sdlc', 'sdlc/zz-probe.md', 'probe\n'],
  ['supabase', 'supabase/zz-probe.sql', 'select 1;\n'],
];
for (const [label, rel, content] of NON_INPUTS) {
  test(`S2 key unchanged after a committed change to ${label} (${rel})`, () => {
    const k0 = baseKey();
    const repo = clone();
    commitChange(repo, rel, content);
    assert.equal(okKey(fingerprint(repo)), k0);
  });
}

test('S2 env inputs: EXPO_PUBLIC_X and WP_E2E values change the key; an unrelated variable does not', () => {
  const repo = clone();
  const k0 = okKey(fingerprint(repo));
  const kx1 = okKey(fingerprint(repo, { env: { EXPO_PUBLIC_X: 'a' } }));
  const kx2 = okKey(fingerprint(repo, { env: { EXPO_PUBLIC_X: 'b' } }));
  assert.notEqual(kx1, k0);
  assert.notEqual(kx2, kx1);
  const w1 = okKey(fingerprint(repo, { env: { WP_E2E: '1' } }));
  const w0 = okKey(fingerprint(repo, { env: { WP_E2E: '0' } }));
  assert.notEqual(w1, w0);
  assert.equal(okKey(fingerprint(repo, { env: { UNRELATED_ZZ: 'x' } })), k0);
});

test('S2 tool inputs: java version, node version and ImageOS change the key', () => {
  const repo = clone();
  const k0 = okKey(fingerprint(repo));
  assert.notEqual(okKey(fingerprint(repo, { bin: shims('openjdk version "21.0.1" 2026-01-20') })), k0);
  assert.notEqual(okKey(fingerprint(repo, { bin: shims(JAVA_LINE, 'v99.0.0') })), k0);
  assert.notEqual(okKey(fingerprint(repo, { env: { ImageOS: 'ubuntu22' } })), k0);
});

test('S2 NDK: version read from RN libs.versions.toml (ignored node_modules), changes the key; malformed → unknown', () => {
  const repo = clone();
  const k0 = okKey(fingerprint(repo));
  const toml = path.join(repo, 'apps/mobile/node_modules/react-native/gradle/libs.versions.toml');
  fs.mkdirSync(path.dirname(toml), { recursive: true });
  fs.writeFileSync(toml, '[versions]\nminSdk = "24"\nndkVersion = "27.1.12297006"\n');
  const a = fingerprint(repo);
  const ka = okKey(a);
  assert.equal(a.out.ndk, '27.1.12297006');
  assert.ok(a.manifest.split('\n').includes('tool ndk 27.1.12297006'));
  assert.notEqual(ka, k0);
  fs.writeFileSync(toml, '[versions]\nndkVersion = "27.2.12479018"\n');
  const b = fingerprint(repo);
  assert.equal(b.out.ndk, '27.2.12479018');
  assert.notEqual(okKey(b), ka);
  fs.writeFileSync(toml, '[versions]\nndkVersion = "27.1; rm -rf /"\n');
  const c = fingerprint(repo);
  assert.equal(c.out.ndk, 'unknown');
  assert.equal(okKey(c), k0);
});

test('S2 fail closed: a modified, uncommitted input file → cacheable=false with a notice, exit 0', () => {
  const repo = clone();
  fs.appendFileSync(path.join(repo, 'apps/mobile/app.json'), '\n');
  const r = fingerprint(repo);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.out.cacheable, 'false');
  assert.match(r.stdout, /::notice[^\n]*::\S/);
});

test('S2 fail closed: an untracked, non-ignored file under the inputs → cacheable=false with a notice', () => {
  const repo = clone();
  fs.writeFileSync(path.join(repo, 'apps/mobile/src/zz-untracked.ts'), 'export {};\n');
  const r = fingerprint(repo);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.out.cacheable, 'false');
  assert.match(r.stdout, /::notice[^\n]*::\S/);
});

test('S2 an untracked file outside the inputs keeps the tree cacheable and the key unchanged', () => {
  const k0 = baseKey();
  const repo = clone();
  fs.writeFileSync(path.join(repo, 'sdlc/zz-untracked.md'), 'probe\n');
  assert.equal(okKey(fingerprint(repo)), k0);
});

test('S2 fail closed: apps/mobile workspace dependency outside packages/ → cacheable=false', () => {
  const repo = clone();
  const pj = path.join(repo, 'apps/mobile/package.json');
  const pkg = JSON.parse(fs.readFileSync(pj, 'utf8')) as { dependencies: Record<string, string> };
  pkg.dependencies['@wp/web'] = 'workspace:*';
  fs.writeFileSync(pj, `${JSON.stringify(pkg, null, 2)}\n`);
  git(repo, 'commit', '-qam', 'workspace dep outside packages');
  const r = fingerprint(repo);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.out.cacheable, 'false');
});

test('S2 env values are never printed: a planted canary is absent from manifest, stdout, outputs and summary', () => {
  const canary = 'zz-canary-123';
  const repo = clone();
  const t = mkTmp('wp-fp-canary-');
  const r = fingerprint(repo, { env: { EXPO_PUBLIC_SECRETISH: canary }, args: ['--out-dir', path.join(t, 'fp')] });
  assert.equal(r.status, 0, r.stdout);
  const manifest = fs.readFileSync(path.join(t, 'fp', 'manifest.txt'), 'utf8');
  assert.match(manifest, /^env EXPO_PUBLIC_SECRETISH sha256:[0-9a-f]{64}$/m);
  for (const [where, text] of [['manifest', manifest], ['stdout/stderr', r.stdout], ['summary', r.summary], ['outputs', JSON.stringify(r.out)]]) {
    assert.ok(!text.includes(canary), `canary leaked into ${where}`);
  }
});

test('S1 usage error → exit 2', () => {
  const r = fingerprint(clone(), { args: ['--bogus'] });
  assert.equal(r.status, 2, r.stdout);
});
