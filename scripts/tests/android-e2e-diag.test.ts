// 04 step B10c (issue #44; plan A-47 as amended, D-52, P-11): scripts/ci/android-e2e-diag.ts, the #44 job-log
// diagnostics printed after the Maestro run by scripts/ci/android-e2e-run.sh.
// CLI: node scripts/ci/android-e2e-diag.ts --console <file> --logcat <file> --focus <file> --debug <dir> --shots <dir>
//      --package <id>. Node built-ins only, no network, env read: GITHUB_STEP_SUMMARY only. Exit 0 on every finding;
// non-zero only for a usage error or an unreadable --console. Output per failed flow: a
// `::group::#44 diag — failed — <flow>` … `::endgroup::` block (message + #44 signature flag, flattened hierarchy,
// focus samples and filtered logcat lines in the window start − 10 s … end + 5 s, matching screenshot names);
// whole-stream crash/ANR blocks in `::group::#44 diag — crash/ANR` + `::warning title=App crash/ANR::<first line>`;
// digit runs ≥ 6 → `<N digits>` on every printed line; always `#44 summary: flows=<n> failed=<f> phone_input=<p>
// crash_anr=<c>`; with GITHUB_STEP_SUMMARY set, that line + a flow | result | duration | #44 signature table.
// Fixtures (scripts/tests/__fixtures__/android-e2e-diag/): console with signin-member Passed (31 s, ends 10:00:36) and
// member-wallet Failed (1m 2s, ends 10:01:40 → window 10:00:28 … 10:01:45) with the #44 message; logcat stream with
// marker lines in and out of that window; one FATAL for the app, one for com.example.otherapp; focus samples in and
// out of the window; one commands-(member-wallet).json with metadata.hierarchy; two screenshot names.
// Test data: the only number-like values are pool-range 9000060001 (+91 90000 6xxxx) and the made-up run 246813
// (not the fixture PIN); no real phone, member name or key. GITHUB_STEP_SUMMARY is removed from the child env unless a
// case sets it, so a CI run never appends to the real job summary.
// Red at the test commit: the module does not exist, so every child exits non-zero with `Cannot find module …
// scripts/ci/android-e2e-diag.ts` (code MODULE_NOT_FOUND; node's CJS loader, not ERR_MODULE_NOT_FOUND) and prints no
// group or summary. 'unreadable --console' asserts its stderr is not that error, so it is red now for the same reason
// and only green once the script itself refuses the missing file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const script = path.join(root, 'scripts', 'ci', 'android-e2e-diag.ts');
const fx = path.join(here, '__fixtures__', 'android-e2e-diag');
const PKG = 'com.pulsebay.wellnesspass';
const MISSING_MODULE = /MODULE_NOT_FOUND|Cannot find module/;

type Inputs = { console?: string; logcat?: string; focus?: string; debug?: string; shots?: string };

function run(inputs: Inputs = {}, summaryFile?: string) {
  const args = [
    script,
    '--console', inputs.console ?? path.join(fx, 'maestro-console.txt'),
    '--logcat', inputs.logcat ?? path.join(fx, 'logcat-stream.txt'),
    '--focus', inputs.focus ?? path.join(fx, 'focus.txt'),
    '--debug', inputs.debug ?? path.join(fx, 'maestro'),
    '--shots', inputs.shots ?? path.join(fx, 'shots'),
    '--package', PKG,
  ];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GITHUB_STEP_SUMMARY;
  if (summaryFile) env.GITHUB_STEP_SUMMARY = summaryFile;
  const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// Fails with the child's first stderr line (never the whole output, which may hold fixture values if unmasked).
function assertRan(r: { status: number | null; stderr: string }) {
  const lines = r.stderr.split('\n');
  const first = lines.find((l) => /Error/.test(l)) ?? lines.find((l) => l.trim()) ?? '';
  assert.equal(r.status, 0, `diag exited ${r.status}: ${first.trim()}`);
}

// Text of every group whose header starts with `header`, up to its ::endgroup::.
function groups(out: string, header: string): string[] {
  const res: string[] = [];
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(header)) continue;
    const body: string[] = [];
    for (i++; i < lines.length && !lines[i].startsWith('::endgroup::'); i++) body.push(lines[i]);
    res.push(body.join('\n'));
  }
  return res;
}

const FAILED_HDR = '::group::#44 diag — failed — ';
const CRASH_HDR = '::group::#44 diag — crash/ANR';
const SUMMARY = /^#44 summary: flows=2 failed=1 phone_input=1 crash_anr=1$/m;

test('failed flow → group with hierarchy, focus and in-window logcat only', () => {
  const r = run();
  assertRan(r);
  const failed = groups(r.stdout, `${FAILED_HDR}member-wallet`);
  assert.equal(failed.length, 1, 'exactly one failed group for member-wallet');
  assert.equal(groups(r.stdout, FAILED_HDR).length, 1, 'no group for the passed flow signin-member');
  const g = failed[0];
  // message + #44 signature flag
  assert.ok(g.includes('Assertion is false: id: phone-input is visible'), 'failure message');
  assert.match(g, /signature/i, 'states whether the failure is the #44 signature');
  // hierarchy: nodes with resource-id / text / accessibilityText / hintText, with bounds; unlabelled node omitted
  for (const m of ['loading-screen', 'HIERARCHY_TEXT_MARKER', 'HIERARCHY_A11Y_MARKER', 'HIERARCHY_HINT_MARKER']) {
    assert.ok(g.includes(m), `hierarchy node ${m}`);
  }
  assert.ok(g.includes('[400,1100][680,1180]'), 'node bounds printed');
  assert.ok(!g.includes('[7,7][77,77]'), 'node without resource-id/text/accessibilityText/hintText not printed');
  assert.ok(!g.includes('no hierarchy recorded'), 'hierarchy was recorded');
  // focus samples in the window only
  assert.ok(g.includes('com.pulsebay.wellnesspass/com.pulsebay.wellnesspass.MainActivity'), 'in-window focus sample');
  assert.ok(!g.includes('NexusLauncherActivity'), 'focus sample before the window excluded');
  assert.ok(!g.includes('OutOfWindowFocusMarker'), 'focus sample after the window excluded');
  // logcat: in-window lines of the app pid or a listed tag; nothing outside the window or from other tags/pids
  assert.ok(g.includes('IN_WINDOW_APP_PID_MARKER'), 'in-window line of the app pid (from Start proc)');
  assert.ok(g.includes('IN_WINDOW_TAG_MARKER'), 'in-window ActivityManager line');
  assert.ok(g.includes('APP_CRASH_MARKER'), 'in-window AndroidRuntime line');
  assert.ok(!g.includes('OUT_OF_WINDOW_BEFORE_MARKER'), 'logcat line before the window excluded');
  assert.ok(!g.includes('OUT_OF_WINDOW_AFTER_MARKER'), 'logcat line after the window excluded');
  assert.ok(!g.includes('IRRELEVANT_TAG_MARKER'), 'in-window line of another pid with an unlisted tag excluded');
  // screenshot names matching the flow
  assert.ok(g.includes('member-wallet-failure.png'), 'matching screenshot named');
  assert.ok(!g.includes('signin-member-other.png'), 'screenshot of another flow not named');
});

test('digits ≥ 6 scrubbed', () => {
  const r = run();
  assertRan(r);
  const all = r.stdout + r.stderr;
  assert.ok(!all.includes('9000060001'), 'pool test number never printed');
  assert.ok(!all.includes('246813'), '6-digit run never printed');
  assert.ok(r.stdout.includes('<10 digits>'), '10-digit run masked as <10 digits>');
  assert.ok(r.stdout.includes('<6 digits>'), '6-digit run masked as <6 digits>');
  const g = groups(r.stdout, `${FAILED_HDR}member-wallet`).join('\n');
  assert.ok(g.includes('port=54321'), '5-digit run kept (only runs ≥ 6 are masked)');
  for (const line of all.split('\n')) assert.doesNotMatch(line, /\d{6}/, 'no printed line holds a run of ≥ 6 digits');
});

test('FATAL of the app → crash group + warning + crash_anr=1, exit 0; of another package → not reported', () => {
  const r = run();
  assertRan(r);
  const crash = groups(r.stdout, CRASH_HDR);
  assert.ok(crash.length >= 1, 'crash/ANR group printed');
  const c = crash.join('\n');
  assert.ok(c.includes('FATAL EXCEPTION'), 'FATAL line in the crash group');
  assert.ok(c.includes(`Process: ${PKG}`), 'app Process line in the crash group');
  assert.ok(c.includes('APP_CRASH_MARKER'), 'following lines of the app FATAL printed');
  assert.ok(!c.includes('com.example.otherapp'), 'another package FATAL not in the crash group');
  assert.ok(!c.includes('OTHER_PACKAGE_CRASH_MARKER'), 'another package FATAL not in the crash group');
  const warnings = r.stdout.split('\n').filter((l) => l.startsWith('::warning title=App crash/ANR::'));
  assert.equal(warnings.length, 1, 'exactly one App crash/ANR warning (the app FATAL only)');
  assert.match(warnings[0], /FATAL EXCEPTION/, 'warning carries the first line of the block');
  assert.ok(!r.stdout.split('\n').some((l) => l.startsWith('::error')), 'reported as a warning, never an error');
  assert.match(r.stdout, SUMMARY, 'summary counts one crash/ANR');
});

test('missing logcat/focus/debug → not captured, exit 0', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-diag-missing-'));
  try {
    const r = run({
      logcat: path.join(tmp, 'no-logcat.txt'),
      focus: path.join(tmp, 'no-focus.txt'),
      debug: path.join(tmp, 'no-debug'),
    });
    assertRan(r);
    const lines = r.stdout.split('\n');
    for (const name of ['logcat', 'focus', 'debug']) {
      assert.ok(lines.some((l) => l.includes(name) && /not captured/.test(l)), `${name}: not captured`);
    }
    assert.equal(groups(r.stdout, `${FAILED_HDR}member-wallet`).length, 1, 'failed group still printed');
    assert.match(r.stdout, /^#44 summary: flows=2 failed=1 phone_input=1 crash_anr=0$/m, 'summary still printed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('summary line + step-summary table', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-diag-summary-'));
  const file = path.join(tmp, 'step-summary.md');
  try {
    const r = run({}, file);
    assertRan(r);
    const summaries = r.stdout.split('\n').filter((l) => l.startsWith('#44 summary:'));
    assert.equal(summaries.length, 1, 'exactly one #44 summary line in the job log');
    assert.match(r.stdout, SUMMARY);
    assert.ok(fs.existsSync(file), 'GITHUB_STEP_SUMMARY file written');
    const md = fs.readFileSync(file, 'utf8');
    assert.match(md, SUMMARY, 'summary line in the step summary');
    assert.match(md, /\|\s*flow\s*\|\s*result\s*\|\s*duration\s*\|\s*#44 signature\s*\|/i, 'table header');
    assert.match(md, /\|\s*member-wallet\s*\|\s*failed\s*\|[^\n]*1m 2s[^\n]*\|/i, 'failed flow row with duration');
    assert.match(md, /\|\s*signin-member\s*\|\s*passed\s*\|[^\n]*31s[^\n]*\|/i, 'passed flow row with duration');
    assert.doesNotMatch(md, /\d{6}/, 'no run of ≥ 6 digits in the step summary');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- Issue #44 fix (issue-44-fix-design.md, owner approved 8 Dec): --guard <file> -------------------------------
// guard.txt fixture: `#44 settle timeout 2026-12-08T10:00:05.000Z ms=8000` (before the member-wallet window) and
// `#44 relaunch 2026-12-08T10:00:40.300Z pid=4321` (inside the window 10:00:28 … 10:01:45). With --guard the summary
// gains ` relaunch=<r> settle_timeout=<s>`; without it the format is unchanged (the SUMMARY cases above).
// Red at the test commit: the diag script rejects the unknown --guard (usage error), so the first assertion of each
// case fails with "no relaunch= field".
function runWithGuard(guard: string) {
  const args = [
    script,
    '--console', path.join(fx, 'maestro-console.txt'),
    '--logcat', path.join(fx, 'logcat-stream.txt'),
    '--focus', path.join(fx, 'focus.txt'),
    '--debug', path.join(fx, 'maestro'),
    '--shots', path.join(fx, 'shots'),
    '--package', PKG,
    '--guard', guard,
  ];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GITHUB_STEP_SUMMARY;
  const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function assertGuardSummary(r: { status: number | null; stdout: string; stderr: string }) {
  const line = r.stdout.split('\n').find((l) => l.startsWith('#44 summary:')) ?? '';
  assert.match(line, / relaunch=\d+/, `no relaunch= field in the summary (diag exited ${r.status}; summary: "${line}")`);
  assertRan(r);
}

test('D1: --guard → summary ends with relaunch=1 settle_timeout=1', () => {
  const r = runWithGuard(path.join(fx, 'guard.txt'));
  assertGuardSummary(r);
  const summaries = r.stdout.split('\n').filter((l) => l.startsWith('#44 summary:'));
  assert.equal(summaries.length, 1, 'exactly one #44 summary line');
  assert.match(
    r.stdout,
    /^#44 summary: flows=2 failed=1 phone_input=1 crash_anr=1 relaunch=1 settle_timeout=1$/m,
    'summary with relaunch/settle_timeout counts',
  );
});

test('D2: relaunch line inside a failed flow window appears in its group', () => {
  const r = runWithGuard(path.join(fx, 'guard.txt'));
  assertGuardSummary(r);
  const g = groups(r.stdout, `${FAILED_HDR}member-wallet`);
  assert.equal(g.length, 1, 'exactly one failed group for member-wallet');
  assert.ok(g[0]!.includes('#44 relaunch 2026-12-08T10:00:40.300Z pid=4321'), 'in-window relaunch line in the group');
  assert.ok(!g[0]!.includes('#44 settle timeout'), 'guard line before the window not in the group');
});

test('D3: --guard file missing → relaunch=0 settle_timeout=0, "guard log not captured", exit 0', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-diag-noguard-'));
  try {
    const r = runWithGuard(path.join(tmp, 'no-guard.txt'));
    assertGuardSummary(r);
    assert.ok(r.stdout.split('\n').some((l) => /guard log not captured/.test(l)), 'guard log not captured');
    assert.match(r.stdout, /^#44 summary: flows=2 failed=1 phone_input=1 crash_anr=1 relaunch=0 settle_timeout=0$/m);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unreadable --console → non-zero exit', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-diag-noconsole-'));
  try {
    const r = run({ console: path.join(tmp, 'no-console.txt') });
    // A missing diag module also exits non-zero: require the refusal to come from the script itself.
    assert.ok(!MISSING_MODULE.test(r.stderr), 'diag script missing (Cannot find module / MODULE_NOT_FOUND): it must exist and refuse the input itself');
    assert.ok(r.status !== 0 && r.status !== null, `non-zero exit for an unreadable --console (got ${r.status})`);
    assert.ok(!/^#44 summary:/m.test(r.stdout), 'no summary for an unreadable console');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
