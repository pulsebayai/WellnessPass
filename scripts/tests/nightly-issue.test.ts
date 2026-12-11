// maint nightly-green T1 (b) (sdlc/maint/nightly-green.md §8, §7, §13 decisions 1, 2, 8, 9; owner 11 Dec 2026).
// scripts/ci/nightly-issue.ts — one rolling `nightly-failure` tracking issue per nightly job, a comment per run.
// Harness: a GitHub CLI stub (__fixtures__/nightly-issue/bin/gh) first on PATH; it records every call in
// $GH_STUB_DIR/calls.jsonl and answers from issues.json / comments-<n>.json. Result fixtures:
// __fixtures__/nightly-issue/results-failure (Deno JUnit, Playwright JSON, timing.txt, drift.txt) and results-empty.
//
// Contract pinned here (the builder needs no design call):
//   node scripts/ci/nightly-issue.ts --job <regression|android> --result <success|failure|cancelled|skipped>
//                                    [--results <dir>]            (default: test-results, relative to the cwd)
//   Env: GITHUB_REPOSITORY (owner/repo), GITHUB_SERVER_URL, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_REF (all required, the
//        Actions defaults); WP_DATE (YYYY-MM-DD, default today UTC); NIGHTLY_ISSUE_TITLE (optional title override,
//        for the §12 P2 proof only); GH_TOKEN is read by gh only. No other secret is needed or read.
//   GitHub access: `gh api` (REST) only, JSON parsed by the script (no --jq/--template, no other gh subcommand).
//   Titles: regression → `Nightly regression (dev) — tracking`; android → `Nightly android e2e — tracking`.
//   1. Usage: missing/unknown --job or --result, or a required env var missing → exit 2, no gh call.
//   2. --result skipped → exit 0, no gh call (the job did not run).
//   3. GITHUB_REF other than refs/heads/main and no NIGHTLY_ISSUE_TITLE → exit 0, no gh call (only main runs are
//      canonical, §7); with NIGHTLY_ISSUE_TITLE the run posts to that title on any ref.
//   4. Find: the open issue (state=open) labelled nightly-failure whose title equals the title exactly; pull requests
//      (objects with `pull_request`) and other titles never match. None → create it once (POST …/issues, that title,
//      label nightly-failure), then comment on the new number. Found → comment only (never a second issue).
//   5. Every run posts exactly one comment (POST repos/<repo>/issues/<n>/comments). Its first line is one of
//        `nightly <date> green (<n>/5)`      success, counted
//        `nightly <date> failure…`           any other result (failure, cancelled), counted
//        `nightly <date> not counted…`       a script comment (first line `nightly <date> `) for this date already
//                                            exists: only the first completed run per day counts (decision 9 (c))
//      Streak n = 1 + k of the latest counted script comment when it is `green (k/5)`, else 1. Comments whose first
//      line is not a script line (humans) and `not counted` lines are skipped.
//   6. The comment carries the run link (<server>/<repo>/actions/runs/<id>), the SHA (first 7 chars at least) and, on
//      failure, the failing names only: JUnit testcases with <failure>/<error> (name attribute, XML entities decoded),
//      Playwright JSON specs whose test status is `unexpected` (file and title), timing.txt lines ending in ` FAIL`,
//      drift.txt lines (DEV AHEAD OF MAIN / MIGRATION HISTORY DRIFT / SCHEMA DRIFT). Never a failure message, error
//      text, page snapshot or passing name.
//   7. Masking before posting: the FIXTURE_PIN value if that env var is set (literal, anywhere), phone numbers
//      (`+91` with optional spaces/dashes and 10 digits; a bare 10-digit number starting 6–9 not inside a longer digit
//      run), and a standalone 6-digit run. 14-digit migration versions and the run id stay readable.
//   8. Tags on fixed strings only (never used to pass a run): a `T7 … FAIL` timing line → `#87 T7`; a failure text
//      (message or body) containing `DNS resolution error` → `external outage`. The text itself is never posted.
//   9. Never closes, edits, locks or deletes an issue (no PATCH/PUT/DELETE, no state=closed).
//  10. A gh failure → exit 1.
// Red at the test commit: the script does not exist → every case fails with "nightly-issue script missing".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const script = path.join(root, 'scripts', 'ci', 'nightly-issue.ts');
const FIX = path.join(here, '__fixtures__', 'nightly-issue');
const STUB_BIN = path.join(FIX, 'bin');

const tmpDirs: string[] = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
const mkTmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmpDirs.push(d);
  return d;
};

// The JUnit fixture is stored as `<suite>.junit.xml` (regression-summary.test.ts scans __fixtures__ recursively for
// junit-*.xml and must not count it) and copied to a temp results dir as `junit-<suite>.xml`, the name CI writes.
function resultsFrom(name: string): string {
  const src = path.join(FIX, name);
  const dst = mkTmp(`wp-nightly-${name}-`);
  for (const f of fs.readdirSync(src)) {
    if (f.startsWith('.')) continue;
    const m = f.match(/^(.+)\.junit\.xml$/);
    fs.copyFileSync(path.join(src, f), path.join(dst, m ? `junit-${m[1]}.xml` : f));
  }
  return dst;
}
const RESULTS_FAIL = resultsFrom('results-failure');
const RESULTS_EMPTY = resultsFrom('results-empty');

const REPO = 'example-org/example-repo';
const RUN_ID = '48689007194';
const SHA = 'abc1234def5678901234567890abcdef12345678';
const RUN_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}`;
const DATE = '2026-12-11';
const T_REG = 'Nightly regression (dev) — tracking';
const T_AND = 'Nightly android e2e — tracking';
const LABEL = { name: 'nightly-failure' };

type Call = {
  argv: string[];
  method?: string;
  path?: string;
  query?: Record<string, string>;
  fields?: [string, string][];
  body?: string;
  title?: string;
  labels?: string[];
  unsupported?: boolean;
};
type Issue = { number: number; title: string; state: string; labels: { name: string }[]; pull_request?: object };
type RunOpts = {
  args: string[];
  issues?: Issue[];
  comments?: Record<number, { body: string }[]>;
  env?: Record<string, string | undefined>;
  failPost?: boolean;
};
type RunOut = { status: number | null; stdout: string; stderr: string; calls: Call[] };

function requireScript(): void {
  assert.ok(fs.existsSync(script), 'nightly-issue script missing: scripts/ci/nightly-issue.ts');
}

function run(o: RunOpts): RunOut {
  requireScript();
  const stub = mkTmp('wp-gh-stub-');
  fs.writeFileSync(path.join(stub, 'issues.json'), JSON.stringify(o.issues ?? []));
  for (const [n, list] of Object.entries(o.comments ?? {})) {
    fs.writeFileSync(path.join(stub, `comments-${n}.json`), JSON.stringify(list));
  }
  if (o.failPost) fs.writeFileSync(path.join(stub, 'fail-post'), '');
  const cwd = mkTmp('wp-nightly-cwd-');
  const env: Record<string, string> = {
    PATH: `${STUB_BIN}${path.delimiter}${process.env.PATH ?? ''}`,
    HOME: cwd,
    GH_STUB_DIR: stub,
    GH_TOKEN: 'stub-token-not-a-secret',
    GITHUB_REPOSITORY: REPO,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: RUN_ID,
    GITHUB_SHA: SHA,
    GITHUB_REF: 'refs/heads/main',
    WP_DATE: DATE,
  };
  for (const [k, v] of Object.entries(o.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync(process.execPath, [script, ...o.args], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const logFile = path.join(stub, 'calls.jsonl');
  const calls: Call[] = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Call)
    : [];
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', calls };
}

const posts = (r: RunOut) => r.calls.filter((c) => c.method === 'POST');
const issueCreates = (r: RunOut) => posts(r).filter((c) => /^repos\/[^/]+\/[^/]+\/issues$/.test(c.path ?? ''));
const commentPosts = (r: RunOut) => posts(r).filter((c) => /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(c.path ?? ''));
const onlyComment = (r: RunOut): Call => {
  const cs = commentPosts(r);
  assert.equal(cs.length, 1, `exactly one comment expected, got ${cs.length}; stderr: ${r.stderr.slice(0, 400)}`);
  assert.equal(typeof cs[0].body, 'string', 'the comment has a body');
  return cs[0];
};
const firstLine = (body: string) => body.split('\n')[0];
const desc = (r: RunOut) => `exit ${r.status}; stdout: ${r.stdout.slice(0, 300)}; stderr: ${r.stderr.slice(0, 300)}`;

function assertNeverCloses(r: RunOut): void {
  for (const c of r.calls) {
    assert.ok(!c.unsupported, `unsupported gh call: ${JSON.stringify(c.argv)}`);
    assert.ok(!['PATCH', 'PUT', 'DELETE'].includes(c.method ?? ''), `never edits/closes/deletes: ${c.method} ${c.path}`);
    assert.ok(c.method === 'GET' || !(c.fields ?? []).some(([k, v]) => k === 'state' && v === 'closed'), 'never sets state=closed');
    assert.ok(!/\/lock$/.test(c.path ?? ''), 'never locks an issue');
  }
}

const openReg = (n = 77): Issue => ({ number: n, title: T_REG, state: 'open', labels: [LABEL] });

const failArgs = ['--job', 'regression', '--result', 'failure', '--results', RESULTS_FAIL];
const greenArgs = ['--job', 'regression', '--result', 'success', '--results', RESULTS_EMPTY];

test('nightly-issue: creates the tracking issue once when none is open (decoys never match), then comments on it', () => {
  const r = run({
    args: failArgs,
    issues: [
      { number: 60, title: `${T_REG} (maint test)`, state: 'open', labels: [LABEL] },
      { number: 61, title: 'Regression failed: dev 2026-12-10', state: 'open', labels: [LABEL] },
      { number: 62, title: T_REG, state: 'closed', labels: [LABEL] },
      { number: 63, title: T_REG, state: 'open', labels: [LABEL], pull_request: { url: 'https://example.invalid/pr/63' } },
      { number: 64, title: T_AND, state: 'open', labels: [LABEL] },
    ],
  });
  assert.equal(r.status, 0, desc(r));
  const creates = issueCreates(r);
  assert.equal(creates.length, 1, 'exactly one issue created');
  assert.equal(creates[0].path, `repos/${REPO}/issues`);
  assert.equal(creates[0].title, T_REG);
  assert.ok((creates[0].labels ?? []).includes('nightly-failure'), 'created with label nightly-failure');
  const c = onlyComment(r);
  assert.equal(c.path, `repos/${REPO}/issues/501/comments`, 'the comment goes to the newly created issue');
  assertNeverCloses(r);
});

test('nightly-issue: an open tracking issue gets a comment, never a second issue', () => {
  const r = run({ args: failArgs, issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  assert.equal(issueCreates(r).length, 0, 'no issue created');
  assert.equal(onlyComment(r).path, `repos/${REPO}/issues/77/comments`);
  assertNeverCloses(r);
});

test('nightly-issue: a failure comment lists the failing names, run link and SHA — never bodies, passing names or snapshots', () => {
  const r = run({ args: failArgs, issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.match(firstLine(body), new RegExp(`^nightly ${DATE} failure`));
  assert.ok(body.includes(RUN_URL), 'run link');
  assert.ok(body.includes(SHA.slice(0, 7)), 'SHA (at least 7 chars)');
  // Deno JUnit: failing testcases by name (entities decoded); passing ones absent.
  assert.ok(body.includes('a pending account\'s correct temp PIN'), 'JUnit failing name, &apos; decoded');
  assert.ok(body.includes('queue-action: refusal path for an unknown order'), 'second JUnit failing name');
  assert.ok(!body.includes('AC-12: a correct PIN on an active account signs in'), 'no passing JUnit name');
  assert.ok(!body.includes('token-less POST'), 'no passing JUnit name');
  // Playwright JSON: unexpected specs (file + title); expected ones absent.
  assert.ok(body.includes('console-a11y.spec.ts'), 'Playwright failing file');
  assert.ok(body.includes('/console/centers (PA) has no serious or critical axe violations'), 'Playwright failing title');
  assert.ok(body.includes('UX-AC-3 search finds'), 'second Playwright failing title');
  assert.ok(!body.includes('/console (Staff landing)'), 'no passing Playwright title');
  // timing.txt: FAIL lines only.
  assert.ok(body.includes('T7 member_check_in'), 'T7 FAIL line');
  assert.ok(body.includes('T11 queue_advance_order'), 'T11 FAIL line');
  assert.ok(!body.includes('T1 member wallet'), 'no PASS timing line');
  assert.ok(!body.includes('T8 member-checkin'), 'no PASS timing line');
  // drift.txt: the named cause, versions readable (not masked).
  assert.ok(body.includes('DEV AHEAD OF MAIN: 20261206000001 20261206000002'), 'drift line with readable versions');
  // Never bodies, messages or snapshots.
  for (const s of ['BODY-MUST-NOT-APPEAR', 'SECRET-PAGE-SNAPSHOT', '<title>', '&lt;title', 'supabase.co', 'AssertionError',
    'Test timeout of 30000ms', 'Values are not equal']) {
    assert.ok(!body.includes(s), `comment must not contain failure text: ${s}`);
  }
  assertNeverCloses(r);
});

test('nightly-issue: masks the PIN-shaped and phone-shaped values in names (no FIXTURE_PIN in env)', () => {
  const r = run({ args: failArgs, issues: [openReg(77)], env: { FIXTURE_PIN: undefined } });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  for (const s of ['246813', '90000 01234', '9000001234', '+919000001234', '+91 90000']) {
    assert.ok(!body.includes(s), `comment must not contain ${s}`);
  }
  assert.ok(body.includes(RUN_ID), 'the run id (11 digits) stays readable');
  assert.ok(body.includes('20261206000001'), '14-digit migration versions stay readable');
});

test('nightly-issue: a planted FIXTURE_PIN value is masked wherever it appears (literal, even inside a longer number)', () => {
  const results = mkTmp('wp-nightly-pin-');
  fs.writeFileSync(path.join(results, 'junit-functions.xml'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite name="x" tests="1" failures="1">' +
    '<testcase name="spoofed id 1357902 rejected" classname="x" time="0.1"><failure message="m">b</failure></testcase>' +
    '</testsuite></testsuites>\n');
  const r = run({
    args: ['--job', 'regression', '--result', 'failure', '--results', results],
    issues: [openReg(77)],
    env: { FIXTURE_PIN: '135790' },
  });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.ok(body.includes('spoofed id'), 'the failing name is listed');
  assert.ok(!body.includes('135790'), 'the FIXTURE_PIN value never reaches GitHub');
  for (const c of r.calls) assert.ok(!JSON.stringify(c).includes('135790'), 'no gh argument or input carries the PIN');
});

test('nightly-issue: tags fixed signatures — T7 FAIL → "#87 T7", a DNS resolution error page → "external outage"', () => {
  const r = run({ args: failArgs, issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.ok(body.includes('#87 T7'), 'tag #87 T7');
  assert.ok(body.includes('external outage'), 'tag external outage');
  assert.ok(!body.includes('DNS resolution error'), 'the matched failure text itself is not posted');
});

test('nightly-issue: no tag without its signature (green-free failure with only a T11 breach)', () => {
  const results = mkTmp('wp-nightly-t11-');
  fs.writeFileSync(path.join(results, 'timing.txt'),
    'T7 member_check_in (owner, 30 calls, rolled back): db p95 12.1 ms (limit 50 ms) PASS\n' +
    'T11 queue_advance_order (owner, 30 calls, rolled back): db p95 52.326 ms (limit 50 ms) FAIL\n');
  const r = run({ args: ['--job', 'regression', '--result', 'failure', '--results', results], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.ok(body.includes('T11 queue_advance_order'), 'T11 FAIL line listed');
  assert.ok(!body.includes('#87'), 'no #87 tag when T7 passed');
  assert.ok(!body.includes('external outage'), 'no outage tag without the signature');
});

test('nightly-issue: green run → "green (n/5)" with n read from the latest counted script comment (humans and not-counted skipped)', () => {
  const r = run({
    args: greenArgs,
    issues: [openReg(77)],
    comments: {
      77: [
        { body: 'nightly 2026-12-08 failure\nRun: x' },
        { body: 'nightly 2026-12-09 green (1/5)\nRun: x' },
        { body: 'nightly 2026-12-09 not counted (success, not the first run of the day)\nRun: x' },
        { body: 'nightly 2026-12-10 green (2/5)\nRun: x' },
        { body: 'Owner: looked at this, fine.\nnightly 2026-12-10 failure' },
      ],
    },
  });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.equal(firstLine(body), `nightly ${DATE} green (3/5)`);
  assert.ok(body.includes(RUN_URL), 'run link on green too');
  assertNeverCloses(r);
});

test('nightly-issue: green after a failure, and green on a fresh issue, start at 1/5', () => {
  const a = run({
    args: greenArgs,
    issues: [openReg(77)],
    comments: { 77: [{ body: 'nightly 2026-12-09 green (4/5)' }, { body: 'nightly 2026-12-10 failure\nT7 …' }] },
  });
  assert.equal(a.status, 0, desc(a));
  assert.equal(firstLine(onlyComment(a).body as string), `nightly ${DATE} green (1/5)`);
  const b = run({ args: greenArgs, issues: [] });
  assert.equal(b.status, 0, desc(b));
  assert.equal(issueCreates(b).length, 1, 'created on a green night too when missing');
  assert.equal(firstLine(onlyComment(b).body as string), `nightly ${DATE} green (1/5)`);
  assertNeverCloses(a);
  assertNeverCloses(b);
});

test('nightly-issue: a second run on the same date is "not counted" (first completed run per day counts, decision 9 (c))', () => {
  for (const result of ['success', 'failure']) {
    const r = run({
      args: ['--job', 'regression', '--result', result, '--results', result === 'success' ? RESULTS_EMPTY : RESULTS_FAIL],
      issues: [openReg(77)],
      comments: { 77: [{ body: 'nightly 2026-12-10 green (2/5)' }, { body: `nightly ${DATE} green (3/5)` }] },
    });
    assert.equal(r.status, 0, desc(r));
    const fl = firstLine(onlyComment(r).body as string);
    assert.match(fl, new RegExp(`^nightly ${DATE} not counted`), `${result}: ${fl}`);
    assert.doesNotMatch(fl, /green \(\d+\/5\)/, `${result}: no streak count on a not-counted run`);
  }
});

test('nightly-issue: cancelled counts as a failure line', () => {
  const r = run({ args: ['--job', 'regression', '--result', 'cancelled', '--results', RESULTS_EMPTY], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  assert.match(firstLine(onlyComment(r).body as string), new RegExp(`^nightly ${DATE} failure`));
});

test('nightly-issue: android job uses its own tracking issue; works without result files', () => {
  const r = run({
    args: ['--job', 'android', '--result', 'failure'],
    issues: [openReg(77), { number: 88, title: T_AND, state: 'open', labels: [LABEL] }],
  });
  assert.equal(r.status, 0, desc(r));
  assert.equal(issueCreates(r).length, 0);
  const c = onlyComment(r);
  assert.equal(c.path, `repos/${REPO}/issues/88/comments`);
  assert.match(firstLine(c.body as string), new RegExp(`^nightly ${DATE} failure`));
  assert.ok((c.body as string).includes(RUN_URL));
  const created = run({ args: ['--job', 'android', '--result', 'success'], issues: [openReg(77)] });
  assert.equal(created.status, 0, desc(created));
  assert.equal(issueCreates(created)[0]?.title, T_AND, 'creates the android title, not the regression one');
});

test('nightly-issue: a run off main posts nothing; NIGHTLY_ISSUE_TITLE (P2 proof) posts to that title on any ref', () => {
  const off = run({ args: failArgs, issues: [openReg(77)], env: { GITHUB_REF: 'refs/heads/maint/nightly-green' } });
  assert.equal(off.status, 0, desc(off));
  assert.equal(off.calls.length, 0, 'no gh call for a non-main run');
  const title = `${T_REG} (maint test)`;
  const proof = run({
    args: failArgs,
    issues: [openReg(77)],
    env: { GITHUB_REF: 'refs/heads/maint/nightly-green', NIGHTLY_ISSUE_TITLE: title },
  });
  assert.equal(proof.status, 0, desc(proof));
  assert.equal(issueCreates(proof)[0]?.title, title, 'override title created');
  assert.equal(onlyComment(proof).path, `repos/${REPO}/issues/501/comments`, 'never the real tracking issue (#77)');
  assertNeverCloses(proof);
});

test('nightly-issue: --result skipped posts nothing', () => {
  const r = run({ args: ['--job', 'android', '--result', 'skipped'], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  assert.equal(r.calls.length, 0);
});

test('nightly-issue: usage errors exit 2 before any gh call', () => {
  const cases: RunOpts[] = [
    { args: ['--job', 'nightly', '--result', 'failure'] },
    { args: ['--result', 'failure'] },
    { args: ['--job', 'regression'] },
    { args: ['--job', 'regression', '--result', 'green'] },
    { args: failArgs, env: { GITHUB_REPOSITORY: undefined } },
    { args: failArgs, env: { GITHUB_RUN_ID: undefined } },
    { args: failArgs, env: { GITHUB_SHA: undefined } },
    { args: failArgs, env: { GITHUB_REF: undefined } },
  ];
  for (const o of cases) {
    const r = run({ ...o, issues: [openReg(77)] });
    assert.equal(r.status, 2, `${JSON.stringify(o.args)} ${JSON.stringify(o.env ?? {})}: ${desc(r)}`);
    assert.equal(r.calls.length, 0, 'no gh call on a usage error');
  }
});

test('nightly-issue: a failing gh call exits 1', () => {
  const r = run({ args: failArgs, issues: [openReg(77)], failPost: true });
  assert.equal(r.status, 1, desc(r));
});
