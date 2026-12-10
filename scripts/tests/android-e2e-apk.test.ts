// maint android-e2e-speed §4.3 / §7 S5 (owner 10 Dec 2026; sdlc/maint/android-e2e-speed.md):
// scripts/ci/android-e2e-apk.sh verify --hit true|false — the gate between the Actions cache and the emulator.
// Constants (design): APK=apps/mobile/android/app/build/outputs/apk/release/app-release.apk (the path
// android-e2e-run.sh installs), STORE=.e2e-apk, FP=.e2e-apk-fp/manifest.txt; all relative to the repo root.
// Contract pinned here:
// - hit=false: needs $APK with the E2E marker (`e2e-scan` in assets/index.android.bundle); then STORE is rewritten with
//   app-release.apk, manifest.txt (= FP) and apk.sha256; exit 0. No APK or no marker → exit 1, one
//   `::error title=e2e apk::<reason>`, STORE not written.
// - hit=true: needs STORE/{app-release.apk,manifest.txt,apk.sha256}; manifest byte-equal to FP; sha256 of the stored APK
//   equal to apk.sha256; marker present; then the stored APK is copied to $APK; exit 0. Any mismatch → exit 1 and
//   nothing copied.
// - Summary: `E2E APK: built and stored (…)` / `E2E APK: cache hit (…)`.
// - The script never names the scan-hook build variable. The `ndk` subcommand is not tested here (needs sdkmanager;
//   verified on the cold run log, design §7 S5).
// Harness: tiny zips built with `zip` in a temp git repo that holds a copy of the script (cwd = temp root). The
// apk.sha256 format is the script's own: hit=true stores are produced by a hit=false run and then tampered with.
// Red at the test commit: the script does not exist → every case fails with "apk script missing".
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
const REL = 'scripts/ci/android-e2e-apk.sh';
const script = path.join(root, REL);
const APK = 'apps/mobile/android/app/build/outputs/apk/release/app-release.apk';
const STORE = '.e2e-apk';
const FP = '.e2e-apk-fp/manifest.txt';
const SCAN_HOOK_VAR = ['EXPO', 'PUBLIC', 'WP', 'SCAN', 'HOOK'].join('_');
const MANIFEST = 'wp-e2e-apk-fingerprint v1\nfile 100644 0123456789abcdef0123456789abcdef01234567 apps/mobile/package.json\ntool image ubuntu24\n';
const tmpDirs: string[] = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
const mkTmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmpDirs.push(d);
  return d;
};
const sha = (p: string) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// A fake APK: a zip with assets/index.android.bundle (binary-ish, like a Hermes bytecode file).
function makeApk(dest: string, marker: boolean, salt = ''): void {
  const d = mkTmp('wp-apk-zip-');
  fs.mkdirSync(path.join(d, 'assets'));
  const body = Buffer.concat([
    Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0x00, 0x00, 0x60, 0x00]),
    Buffer.from(`\u0000./index.tsx\u0000./visit.tsx\u0000${marker ? './e2e-scan.tsx\u0000e2e-scan' : './checkin.tsx'}\u0000${salt}`),
    Buffer.from([0xff, 0x00, 0x0a, 0x01]),
  ]);
  fs.writeFileSync(path.join(d, 'assets', 'index.android.bundle'), body);
  fs.writeFileSync(path.join(d, 'AndroidManifest.xml'), Buffer.from([0x03, 0x00, 0x08, 0x00]));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { force: true });
  execFileSync('zip', ['-q', '-X', '-r', dest, 'AndroidManifest.xml', 'assets'], { cwd: d });
}

function repo(): string {
  if (!fs.existsSync(script)) throw new Error(`apk script missing: ${REL} (T2 builder)`);
  const t = mkTmp('wp-apk-repo-');
  fs.mkdirSync(path.join(t, 'scripts', 'ci'), { recursive: true });
  fs.copyFileSync(script, path.join(t, REL));
  execFileSync('git', ['init', '-q'], { cwd: t });
  fs.mkdirSync(path.join(t, path.dirname(FP)), { recursive: true });
  fs.writeFileSync(path.join(t, FP), MANIFEST);
  return t;
}

type Run = { status: number | null; out: string; summary: string };
function verify(cwd: string, hit: string): Run {
  const sum = path.join(mkTmp('wp-apk-sum-'), 'summary');
  fs.writeFileSync(sum, '');
  const r = spawnSync('bash', [path.join(cwd, REL), 'verify', '--hit', hit], {
    cwd,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? cwd, GITHUB_STEP_SUMMARY: sum },
    encoding: 'utf8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, summary: fs.readFileSync(sum, 'utf8') };
}
const refused = (r: Run) => {
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error title=e2e apk::\S/);
};

// A repo whose STORE was written by a successful hit=false run, with the install-path APK removed (as on a cache hit).
function storedRepo(): { t: string; apkSha: string } {
  const t = repo();
  makeApk(path.join(t, APK), true);
  const apkSha = sha(path.join(t, APK));
  const r = verify(t, 'false');
  assert.equal(r.status, 0, r.out);
  fs.rmSync(path.join(t, 'apps', 'mobile', 'android'), { recursive: true, force: true });
  return { t, apkSha };
}

test('S5 script exists and never names the scan-hook build variable', () => {
  assert.ok(fs.existsSync(script), `apk script missing: ${REL} (T2 builder)`);
  assert.ok(!fs.readFileSync(script, 'utf8').includes(SCAN_HOOK_VAR));
});

test('S5 hit=false, E2E marker present → exit 0; store holds the APK, the manifest and its sha256', () => {
  const t = repo();
  makeApk(path.join(t, APK), true);
  const r = verify(t, 'false');
  assert.equal(r.status, 0, r.out);
  const s = path.join(t, STORE);
  assert.equal(sha(path.join(s, 'app-release.apk')), sha(path.join(t, APK)));
  assert.equal(fs.readFileSync(path.join(s, 'manifest.txt'), 'utf8'), MANIFEST);
  assert.ok(fs.readFileSync(path.join(s, 'apk.sha256'), 'utf8').includes(sha(path.join(t, APK))));
  assert.match(r.summary, /E2E APK: built and stored/);
});

test('S5 hit=false, no E2E marker → exit 1, ::error, store not written', () => {
  const t = repo();
  makeApk(path.join(t, APK), false);
  refused(verify(t, 'false'));
  assert.ok(!fs.existsSync(path.join(t, STORE)), 'a non-E2E APK must never reach the store');
});

test('S5 hit=false, no APK built → exit 1, store not written', () => {
  const t = repo();
  refused(verify(t, 'false'));
  assert.ok(!fs.existsSync(path.join(t, STORE)));
});

test('S5 hit=true, all match → exit 0 and the stored APK is copied to the install path', () => {
  const { t, apkSha } = storedRepo();
  const r = verify(t, 'true');
  assert.equal(r.status, 0, r.out);
  assert.equal(sha(path.join(t, APK)), apkSha);
  assert.match(r.summary, /E2E APK: cache hit/);
});

test('S5 hit=true, manifest differs by one byte → refused, nothing installed', () => {
  const { t } = storedRepo();
  const m = path.join(t, STORE, 'manifest.txt');
  const buf = fs.readFileSync(m);
  buf[buf.length - 2] ^= 0x01;
  fs.writeFileSync(m, buf);
  refused(verify(t, 'true'));
  assert.ok(!fs.existsSync(path.join(t, APK)));
});

test('S5 hit=true, this run\'s fingerprint manifest differs → refused', () => {
  const { t } = storedRepo();
  fs.appendFileSync(path.join(t, FP), 'tool node v99.0.0\n');
  refused(verify(t, 'true'));
  assert.ok(!fs.existsSync(path.join(t, APK)));
});

test('S5 hit=true, apk.sha256 does not match the stored APK → refused', () => {
  const { t } = storedRepo();
  makeApk(path.join(t, STORE, 'app-release.apk'), true, 'other build');
  refused(verify(t, 'true'));
  assert.ok(!fs.existsSync(path.join(t, APK)));
});

test('S5 hit=true, stored APK lacks the E2E marker (sha256 consistent) → refused', () => {
  const { t, apkSha } = storedRepo();
  const stored = path.join(t, STORE, 'app-release.apk');
  makeApk(stored, false);
  const shaFile = path.join(t, STORE, 'apk.sha256');
  fs.writeFileSync(shaFile, fs.readFileSync(shaFile, 'utf8').split(apkSha).join(sha(stored)));
  refused(verify(t, 'true'));
  assert.ok(!fs.existsSync(path.join(t, APK)));
});

for (const missing of ['app-release.apk', 'manifest.txt', 'apk.sha256']) {
  test(`S5 hit=true, store lacks ${missing} → refused`, () => {
    const { t } = storedRepo();
    fs.rmSync(path.join(t, STORE, missing));
    refused(verify(t, 'true'));
    assert.ok(!fs.existsSync(path.join(t, APK)));
  });
}
