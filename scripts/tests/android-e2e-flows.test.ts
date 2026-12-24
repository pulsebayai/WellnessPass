// maint android-e2e-speed §5 / §7 S4 (owner 10 Dec 2026; sdlc/maint/android-e2e-speed.md):
// scripts/ci/android-e2e-flows.sh — `workflow_dispatch` input `flows` (via env WP_FLOWS only) selects a subset of Maestro
// flows by deleting the other top-level flow files on the runner; empty = all flows.
// Contract pinned here (design §5):
// - Flow set = top-level apps/mobile/.maestro/*.yaml minus config.yaml (21 from 05; owner decision 6; 23 from 07-B,
//   ruled #17; 24 from 10 S12; 25 from 11 B2; 26 from 11 B4).
// - WP_FLOWS empty or whitespace → nothing changes; `scope=full` to $GITHUB_OUTPUT;
//   summary `### Android e2e scope: FULL (all <N> flows)`.
// - Else split on `,`, trim; each name matches ^[a-z0-9][a-z0-9-]*$, is not `config`, exists as <name>.yaml; an empty
//   item, input longer than 1000 chars or anything else → `::error title=flows::<reason>`, exit 2, nothing deleted.
//   Duplicates collapse.
// - Valid → every other top-level flow yaml deleted (never config.yaml, never scripts/); `scope=subset`; summary
//   `### Android e2e scope: SUBSET – NOT a full run (<k> of <N> flows: <names>). Does not count for a PR, nightly or
//   release.`; `::warning title=Android e2e subset::<k> of <N> flows`. (<names>: tester's reading — the selected names
//   joined by ", ", in input order or sorted.)
// Harness: the script is copied into a temp git repo next to a copy of apps/mobile/.maestro and run there (cwd = temp
// root), so whatever way it finds the directory (cwd, git toplevel or its own path) it can never prune the real tree.
// Red at the test commit: the script does not exist → every case fails with "flows script missing".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const REL = 'scripts/ci/android-e2e-flows.sh';
const script = path.join(root, REL);
const realMaestro = path.join(root, 'apps', 'mobile', '.maestro');
const SCAN_HOOK_VAR = ['EXPO', 'PUBLIC', 'WP', 'SCAN', 'HOOK'].join('_');
const tmpDirs: string[] = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const N = fs.readdirSync(realMaestro).filter((f) => f.endsWith('.yaml') && f !== 'config.yaml').length;

function listTree(dir: string, prefix = ''): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? [`${prefix}${e.name}/`, ...listTree(path.join(dir, e.name), `${prefix}${e.name}/`)] : [`${prefix}${e.name}`]))
    .sort();
}

type Run = { status: number | null; out: string; ghOut: string; summary: string; maestro: string };
function runFlows(wpFlows: string | undefined): Run {
  if (!fs.existsSync(script)) throw new Error(`flows script missing: ${REL} (T2 builder)`);
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-flows-'));
  tmpDirs.push(t);
  const maestro = path.join(t, 'apps', 'mobile', '.maestro');
  fs.cpSync(realMaestro, maestro, { recursive: true });
  fs.mkdirSync(path.join(t, 'scripts', 'ci'), { recursive: true });
  fs.copyFileSync(script, path.join(t, REL));
  execFileSync('git', ['init', '-q'], { cwd: t });
  const ghOut = path.join(t, '..', `${path.basename(t)}-out`);
  const ghSum = path.join(t, '..', `${path.basename(t)}-sum`);
  tmpDirs.push(ghOut, ghSum);
  fs.writeFileSync(ghOut, '');
  fs.writeFileSync(ghSum, '');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? t,
    GITHUB_OUTPUT: ghOut,
    GITHUB_STEP_SUMMARY: ghSum,
  };
  if (wpFlows !== undefined) env.WP_FLOWS = wpFlows;
  const r = spawnSync('bash', [path.join(t, REL)], { cwd: t, env, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, ghOut: fs.readFileSync(ghOut, 'utf8'), summary: fs.readFileSync(ghSum, 'utf8'), maestro };
}

const ALL = listTree(realMaestro);

test('S4 script exists and never names the scan-hook build variable', () => {
  assert.ok(fs.existsSync(script), `flows script missing: ${REL} (T2 builder)`);
  assert.ok(!fs.readFileSync(script, 'utf8').includes(SCAN_HOOK_VAR));
});

// Owner decision 6 (05 B9, 10 Dec): 05 adds 5 flows (16 → 21), named here so the count cannot drift silently.
const FLOWS_05 = ['staff-queue', 'member-done-tea', 'staff-counter-switch', 'staff-cancel-refund', 'staff-center-chooser'];
// 07-B B10b (ruled #17, owner 15 Dec 14:56): 07-B adds 2 flows (21 → 23), named here as 05's are.
const FLOWS_07B = ['staff-guest', 'staff-guest-cancel'];
// 10 S12 (owner default under the standing instruction of 22 Dec 23:09, ruled 23 Dec): 10 adds 1 flow (23 → 24).
const FLOWS_10 = ['checkin-ice'];
// 11 B2 (spec Test strategy §5; owner default under the standing instruction of 22 Dec 23:09, additive exact-set growth
// as 10's row above): 11-B adds staff-fifo here (24 → 25); 11 B4 adds staff-takeover (25 → 26).
const FLOWS_11 = ['staff-fifo', 'staff-takeover'];
test('S4 the real flow set is 26 flows (16 + the 5 from 05 + the 2 from 07-B + the 1 from 10 + the 2 from 11 B2/B4) plus config.yaml and scripts/', () => {
  assert.equal(N, 26);
  for (const f of FLOWS_05) assert.ok(ALL.includes(`${f}.yaml`), `05 flow missing: ${f}.yaml`);
  for (const f of FLOWS_07B) assert.ok(ALL.includes(`${f}.yaml`), `07-B flow missing: ${f}.yaml`);
  for (const f of FLOWS_10) assert.ok(ALL.includes(`${f}.yaml`), `10 flow missing: ${f}.yaml`);
  for (const f of FLOWS_11) assert.ok(ALL.includes(`${f}.yaml`), `11 flow missing: ${f}.yaml`);
  assert.ok(ALL.includes('config.yaml') && ALL.includes('scripts/'));
});

for (const [label, value] of [['unset', undefined], ['empty', ''], ['whitespace', '  \t ']] as Array<[string, string | undefined]>) {
  test(`S4 WP_FLOWS ${label} → all kept, scope=full, FULL summary`, () => {
    const r = runFlows(value);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(listTree(r.maestro), ALL);
    assert.match(r.ghOut, /^scope=full$/m);
    assert.ok(r.summary.split('\n').includes(`### Android e2e scope: FULL (all ${N} flows)`), r.summary);
  });
}

test('S4 "signin-member, checkin" → exactly those two + config.yaml + scripts/, scope=subset, SUBSET summary + warning', () => {
  const r = runFlows('signin-member, checkin');
  assert.equal(r.status, 0, r.out);
  const kept = listTree(r.maestro);
  const scripts = ALL.filter((f) => f.startsWith('scripts/'));
  assert.deepEqual(kept, ['checkin.yaml', 'config.yaml', ...scripts, 'signin-member.yaml'].sort());
  assert.match(r.ghOut, /^scope=subset$/m);
  const line = new RegExp(
    `^### Android e2e scope: SUBSET – NOT a full run \\(2 of ${N} flows: (signin-member, checkin|checkin, signin-member)\\)\\. ` +
      'Does not count for a PR, nightly or release\\.$',
    'm',
  );
  assert.match(r.summary, line);
  assert.match(r.out, new RegExp(`::warning title=Android e2e subset::2 of ${N} flows`));
});

test('S4 duplicates collapse: "checkin,checkin" → 1 flow', () => {
  const r = runFlows('checkin,checkin');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(listTree(r.maestro).filter((f) => f.endsWith('.yaml')), ['checkin.yaml', 'config.yaml']);
  assert.match(r.summary, new RegExp(`SUBSET – NOT a full run \\(1 of ${N} flows: checkin\\)`));
});

const INVALID: Array<[string, string]> = [
  ['unknown flow', 'nope'],
  ['config', 'config'],
  ['path traversal', '../x'],
  ['slash', 'a/b'],
  ['glob', '*'],
  ['empty item', 'checkin,,signin-member'],
  ['upper case', 'Signin-Member'],
  ['yaml suffix', 'checkin.yaml'],
  ['leading dash', '-checkin'],
  ['shell metachar', 'checkin;rm -rf .'],
  ['over 1000 chars (valid names)', `${'checkin,'.repeat(125)}checkin`],
];
for (const [label, value] of INVALID) {
  test(`S4 invalid input (${label}) → exit 2, ::error title=flows::, nothing deleted`, () => {
    const r = runFlows(value);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /::error title=flows::\S/);
    assert.deepEqual(listTree(r.maestro), ALL);
  });
}
