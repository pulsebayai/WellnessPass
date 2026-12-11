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
// Review-fix contract (reviewer T4, 11 Dec 2026; the repo is public, so anyone can comment on the tracking issue):
//  11. (I-1) Only comments with `user.login === 'github-actions[bot]'` AND `user.type === 'Bot'` are script comments,
//      both for the streak (item 5) and for "a script line for this date already exists" (not counted). Any other
//      author (a human, a look-alike login, a `Bot` with another login, no `user`) is ignored, whatever its first line.
//  12. (I-2) NIGHTLY_ISSUE_TITLE, when set and non-empty, must end with ` (maint test)` and must not equal any
//      canonical title (either job's); otherwise exit 2 before any gh call, on any ref. An empty value = unset.
//  13. (I-4) On every result (green included) timing.txt lines (from --results) that contain `re-measured` and end in
//      ` PASS` are listed, masked like names, in a block: a line exactly `Excused (confirm-on-breach):`, then a line
//      exactly "```text", the lines, then "```". No such line → no `Excused` text at all. The first line is unchanged
//      (a green night with an excused gate is still `green (<n>/5)`, §7).
//  14. (I-5) The failing-names list holds at most 50 names (first 50 in collection order) and then, inside the same
//      fence, a final line exactly `… and <N> more` (U+2026, N = names not listed). The comment body stays under
//      30 000 characters whatever the names' lengths (the listed count may then be below 50; N stays exact).
//  15. (I-5) Each gh call that fails with an HTTP 5xx (stderr matches /HTTP 5\d\d/, as gh prints `gh: <msg> (HTTP 502)`) or a secondary rate limit (stderr
//      contains `secondary rate limit`, any case) is retried once, after NIGHTLY_ISSUE_RETRY_DELAY_MS milliseconds
//      (tests set 0; the default is the builder's). Any other failure is not retried. A failure that remains → exit 1.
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
  failed?: string;
};
type Issue = { number: number; title: string; state: string; labels: { name: string }[]; pull_request?: object };
type User = { login: string; type: string };
type Comment = { body: string; user?: User };
type FailPlan = { method: string; route: string; kind: '5xx' | '503' | 'secondary' | '422'; times: number }[];
type RunOpts = {
  args: string[];
  issues?: Issue[];
  comments?: Record<number, Comment[]>;
  env?: Record<string, string | undefined>;
  failPost?: boolean;
  failPlan?: FailPlan;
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
  if (o.failPlan) fs.writeFileSync(path.join(stub, 'fail-plan.json'), JSON.stringify(o.failPlan));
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
    NIGHTLY_ISSUE_RETRY_DELAY_MS: '0',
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
// Review-fix I-1: the script counts only comments by the Actions bot; every fixture comment that stands for a script
// comment is authored by BOT, human comments by HUMAN.
const BOT: User = { login: 'github-actions[bot]', type: 'Bot' };
const HUMAN: User = { login: 'example-owner', type: 'User' };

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
        { body: 'nightly 2026-12-08 failure\nRun: x', user: BOT },
        { body: 'nightly 2026-12-09 green (1/5)\nRun: x', user: BOT },
        { body: 'nightly 2026-12-09 not counted (success, not the first run of the day)\nRun: x', user: BOT },
        { body: 'nightly 2026-12-10 green (2/5)\nRun: x', user: BOT },
        { body: 'Owner: looked at this, fine.\nnightly 2026-12-10 failure', user: HUMAN },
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
    comments: { 77: [{ body: 'nightly 2026-12-09 green (4/5)', user: BOT }, { body: 'nightly 2026-12-10 failure\nT7 …', user: BOT }] },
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
      comments: { 77: [{ body: 'nightly 2026-12-10 green (2/5)', user: BOT }, { body: `nightly ${DATE} green (3/5)`, user: BOT }] },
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

// ---------------------------------------------------------------------------------------------------------------------
// Review-fix round (reviewer T4, 11 Dec 2026): contract items 11–15 in the header. Red until scripts/ci/nightly-issue.ts
// implements them.

/** The fenced block that follows a line exactly `header` ("```text" … "```"); null when the header line is absent. */
function fencedBlock(body: string, header: string): string[] | null {
  const ls = body.split('\n');
  const i = ls.indexOf(header);
  if (i < 0) return null;
  assert.equal(ls[i + 1], '```text', `"${header}" is followed by a \`\`\`text fence`);
  const end = ls.indexOf('```', i + 2);
  assert.ok(end > i + 1, `"${header}" block is closed by \`\`\``);
  return ls.slice(i + 2, end);
}
const okCalls = (r: RunOut) => r.calls.filter((c) => !c.failed);
const okCommentPosts = (r: RunOut) => commentPosts(r).filter((c) => !c.failed);

test('nightly-issue (I-1): a non-bot "green (4/5)" comment is ignored for the streak; bot comments decide', () => {
  const spoofs: (User | undefined)[] = [
    HUMAN,
    { login: 'github-actions[bot]', type: 'User' },
    { login: 'github-actions', type: 'Bot' },
    { login: 'evil-actions[bot]', type: 'Bot' },
    undefined,
  ];
  for (const u of spoofs) {
    const r = run({
      args: greenArgs,
      issues: [openReg(77)],
      comments: {
        77: [
          { body: 'nightly 2026-12-09 green (1/5)\nRun: x', user: BOT },
          { body: 'nightly 2026-12-10 green (2/5)\nRun: x', user: BOT },
          u === undefined ? { body: 'nightly 2026-12-10 green (4/5)' } : { body: 'nightly 2026-12-10 green (4/5)', user: u },
        ],
      },
    });
    assert.equal(r.status, 0, desc(r));
    assert.equal(firstLine(onlyComment(r).body as string), `nightly ${DATE} green (3/5)`, `author ${JSON.stringify(u ?? null)}`);
  }
});

test('nightly-issue (I-1): a non-bot "failure" comment after a bot green does not reset the streak', () => {
  const r = run({
    args: greenArgs,
    issues: [openReg(77)],
    comments: {
      77: [
        { body: 'nightly 2026-12-10 green (2/5)\nRun: x', user: BOT },
        { body: 'nightly 2026-12-10 failure\nRun: x', user: HUMAN },
      ],
    },
  });
  assert.equal(r.status, 0, desc(r));
  assert.equal(firstLine(onlyComment(r).body as string), `nightly ${DATE} green (3/5)`);
});

test('nightly-issue (I-1): a non-bot comment for today ("nightly <today> failure") does not make the run "not counted"', () => {
  for (const result of ['success', 'failure']) {
    const r = run({
      args: ['--job', 'regression', '--result', result, '--results', result === 'success' ? RESULTS_EMPTY : RESULTS_FAIL],
      issues: [openReg(77)],
      comments: {
        77: [
          { body: 'nightly 2026-12-10 green (2/5)', user: BOT },
          { body: `nightly ${DATE} failure`, user: HUMAN },
          { body: `nightly ${DATE} green (3/5)`, user: { login: 'github-actions[bot]', type: 'User' } },
        ],
      },
    });
    assert.equal(r.status, 0, desc(r));
    const fl = firstLine(onlyComment(r).body as string);
    assert.doesNotMatch(fl, /not counted/, `${result}: ${fl}`);
    assert.equal(fl.startsWith(result === 'success' ? `nightly ${DATE} green (3/5)` : `nightly ${DATE} failure`), true, `${result}: ${fl}`);
  }
});

test('nightly-issue (I-1): a bot comment for today still makes the run "not counted"', () => {
  const r = run({
    args: greenArgs,
    issues: [openReg(77)],
    comments: { 77: [{ body: `nightly ${DATE} failure`, user: BOT }] },
  });
  assert.equal(r.status, 0, desc(r));
  assert.match(firstLine(onlyComment(r).body as string), new RegExp(`^nightly ${DATE} not counted`));
});

test('nightly-issue (I-2): NIGHTLY_ISSUE_TITLE equal to a canonical title → exit 2, no gh call (any ref, either job)', () => {
  for (const t of [T_REG, T_AND]) {
    for (const ref of ['refs/heads/maint/nightly-green', 'refs/heads/main']) {
      for (const jobName of ['regression', 'android']) {
        const r = run({
          args: ['--job', jobName, '--result', 'failure', '--results', RESULTS_FAIL],
          issues: [openReg(77)],
          env: { GITHUB_REF: ref, NIGHTLY_ISSUE_TITLE: t },
        });
        assert.equal(r.status, 2, `${t} on ${ref} (${jobName}): ${desc(r)}`);
        assert.equal(r.calls.length, 0, `${t} on ${ref} (${jobName}): no gh call`);
      }
    }
  }
});

test('nightly-issue (I-2): NIGHTLY_ISSUE_TITLE without the " (maint test)" suffix → exit 2, no gh call', () => {
  for (const t of ['my test issue', `${T_REG} test`, `${T_REG} (maint test) `, `${T_REG} (maint-test)`, '(maint test) first']) {
    const r = run({ args: failArgs, issues: [openReg(77)], env: { GITHUB_REF: 'refs/heads/maint/nightly-green', NIGHTLY_ISSUE_TITLE: t } });
    assert.equal(r.status, 2, `${JSON.stringify(t)}: ${desc(r)}`);
    assert.equal(r.calls.length, 0, `${JSON.stringify(t)}: no gh call`);
  }
});

test('nightly-issue (I-2): a valid override posts to it on any ref; an empty override is unset (main posts to the canonical issue)', () => {
  const t = `${T_AND} (maint test)`;
  const v = run({
    args: ['--job', 'android', '--result', 'success'],
    issues: [openReg(77), { number: 88, title: T_AND, state: 'open', labels: [LABEL] }],
    env: { GITHUB_REF: 'refs/heads/maint/nightly-green', NIGHTLY_ISSUE_TITLE: t },
  });
  assert.equal(v.status, 0, desc(v));
  assert.equal(issueCreates(v)[0]?.title, t);
  assert.equal(onlyComment(v).path, `repos/${REPO}/issues/501/comments`, 'never the canonical #88');
  const e = run({ args: failArgs, issues: [openReg(77)], env: { NIGHTLY_ISSUE_TITLE: '' } });
  assert.equal(e.status, 0, desc(e));
  assert.equal(onlyComment(e).path, `repos/${REPO}/issues/77/comments`, 'empty override on main → canonical issue');
});

const EXCUSED_T7 =
  'T7 member_check_in (owner, 30 calls, rolled back): db p95 201.834 ms, re-measured 40.1 ms (limit 50 ms) PASS';
function timingResults(lines: string[]): string {
  const d = mkTmp('wp-nightly-timing-');
  fs.writeFileSync(path.join(d, 'timing.txt'), lines.join('\n') + '\n');
  return d;
}

test('nightly-issue (I-4): green run with a "re-measured … PASS" gate → green (n/5) and an Excused block listing it', () => {
  const results = timingResults([
    'volume timing (D-43): target dev, run 48689007194-1',
    'T1 member wallet: my_memberships + first 20 history rows: db p95 3.2 ms (limit 50 ms) PASS',
    EXCUSED_T7,
    'T8 member-checkin: p95 812 ms over 20 calls (limit 1500 ms; region ap-south-1 on all) PASS',
    'RESULT: PASS',
  ]);
  const r = run({
    args: ['--job', 'regression', '--result', 'success', '--results', results],
    issues: [openReg(77)],
    comments: { 77: [{ body: 'nightly 2026-12-10 green (1/5)', user: BOT }] },
  });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.equal(firstLine(body), `nightly ${DATE} green (2/5)`);
  const ex = fencedBlock(body, 'Excused (confirm-on-breach):');
  assert.ok(ex, `Excused block present; body: ${body.slice(0, 600)}`);
  assert.deepEqual(ex, [EXCUSED_T7]);
  assert.ok(!body.includes('T1 member wallet'), 'plain PASS gates are not listed');
  assert.ok(!body.includes('T8 member-checkin'), 'plain PASS gates are not listed');
});

test('nightly-issue (I-4): green run without a re-measured gate → no Excused block', () => {
  for (const results of [
    RESULTS_EMPTY,
    timingResults(['T7 member_check_in (owner, 30 calls, rolled back): db p95 12.1 ms (limit 50 ms) PASS', 'RESULT: PASS']),
  ]) {
    const r = run({ args: ['--job', 'regression', '--result', 'success', '--results', results], issues: [openReg(77)] });
    assert.equal(r.status, 0, desc(r));
    const body = onlyComment(r).body as string;
    assert.equal(firstLine(body), `nightly ${DATE} green (1/5)`);
    assert.ok(!body.includes('Excused'), `no Excused text; body: ${body.slice(0, 400)}`);
  }
});

test('nightly-issue (I-4): a failure run lists excused gates too; a re-measured FAIL is failing, not excused; masked like names', () => {
  const t11Fail = 'T11 queue_advance_order (owner, 30 calls, rolled back): db p95 60.2 ms, re-measured 58.0 ms (limit 50 ms) FAIL';
  const results = timingResults([
    `${EXCUSED_T7.replace('40.1 ms', '40.1 ms run 135790')}`,
    t11Fail,
  ]);
  const r = run({
    args: ['--job', 'regression', '--result', 'failure', '--results', results],
    issues: [openReg(77)],
    env: { FIXTURE_PIN: undefined },
  });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.match(firstLine(body), new RegExp(`^nightly ${DATE} failure`));
  const ex = fencedBlock(body, 'Excused (confirm-on-breach):');
  assert.ok(ex, 'Excused block present on a failure run');
  assert.equal(ex.length, 1, `one excused line: ${JSON.stringify(ex)}`);
  assert.ok(ex[0].startsWith('T7 member_check_in'), ex[0]);
  assert.ok(!ex[0].includes('135790'), 'excused lines are masked like names (standalone 6-digit run)');
  assert.ok(!ex.some((l) => l.includes('T11')), 'a re-measured FAIL is not excused');
  assert.ok(body.includes('T11 queue_advance_order'), 'the re-measured FAIL is listed as failing');
});

function junitWith(names: string[]): string {
  const d = mkTmp('wp-nightly-many-');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const cases = names.map((n) => `<testcase name="${esc(n)}" classname="x" time="0.1"><failure message="m">b</failure></testcase>`);
  fs.writeFileSync(path.join(d, 'junit-functions.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite name="x" tests="${names.length}" failures="${names.length}">` +
    cases.join('') + '</testsuite></testsuites>\n');
  return d;
}
const failingBlock = (body: string) => {
  const b = fencedBlock(body, 'Failing:');
  assert.ok(b, `Failing block present; body starts: ${body.slice(0, 300)}`);
  return b;
};
const caseName = (i: number) => `bulk case ${String(i).padStart(3, '0')} stays listed in order`;

test('nightly-issue (I-5): 120 failing names → the first 50, then "… and 70 more" inside the fence', () => {
  const names = Array.from({ length: 120 }, (_, i) => caseName(i + 1));
  const r = run({ args: ['--job', 'regression', '--result', 'failure', '--results', junitWith(names)], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  const b = failingBlock(body);
  assert.equal(b.length, 51, `50 names + 1 more-line, got ${b.length}`);
  assert.deepEqual(b.slice(0, 50), names.slice(0, 50));
  assert.equal(b[50], '… and 70 more');
  assert.ok(body.length < 30_000, `body ${body.length} chars`);
});

test('nightly-issue (I-5): exactly 50 names → all listed, no "… and" line', () => {
  const names = Array.from({ length: 50 }, (_, i) => caseName(i + 1));
  const r = run({ args: ['--job', 'regression', '--result', 'failure', '--results', junitWith(names)], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const b = failingBlock(onlyComment(r).body as string);
  assert.deepEqual(b, names);
});

test('nightly-issue (I-5): very long names keep the body under 30 000 characters with an exact "… and N more"', () => {
  const total = 80;
  const names = Array.from({ length: total }, (_, i) => `${caseName(i + 1)} ${'x'.repeat(1_500)}`);
  const r = run({ args: ['--job', 'regression', '--result', 'failure', '--results', junitWith(names)], issues: [openReg(77)] });
  assert.equal(r.status, 0, desc(r));
  const body = onlyComment(r).body as string;
  assert.ok(body.length < 30_000, `body ${body.length} chars`);
  const b = failingBlock(body);
  const more = b[b.length - 1] ?? '';
  const m = more.match(/^… and (\d+) more$/);
  assert.ok(m, `last line of the Failing block is "… and N more": ${more.slice(0, 80)}`);
  const listed = b.length - 1;
  assert.ok(listed >= 1 && listed <= 50, `listed ${listed}`);
  assert.equal(Number(m[1]), total - listed, 'N = names not listed');
  for (let i = 0; i < listed; i++) {
    assert.ok((b[i] ?? '').startsWith(caseName(i + 1)), `listed name ${i + 1} is the ${i + 1}th failing name, in order`);
  }
});

test('nightly-issue (I-5): a 5xx on the first gh call is retried once, then the run completes', () => {
  const r = run({
    args: failArgs,
    issues: [openReg(77)],
    failPlan: [{ method: 'GET', route: '^repos/[^/]+/[^/]+/issues$', kind: '5xx', times: 1 }],
  });
  assert.equal(r.status, 0, desc(r));
  assert.equal(r.calls[0]?.failed, '5xx', 'the first call failed');
  const lists = r.calls.filter((c) => c.method === 'GET' && /\/issues$/.test(c.path ?? ''));
  assert.ok(lists.length >= 2 && lists[1]?.failed === undefined, 'the same list call was retried and succeeded');
  assert.equal(okCommentPosts(r).length, 1, 'one comment posted');
  assert.equal(okCommentPosts(r)[0]?.path, `repos/${REPO}/issues/77/comments`);
});

test('nightly-issue (I-5): a secondary rate limit (HTTP 403) or a 503 on the comment POST is retried once', () => {
  for (const kind of ['secondary', '503'] as const) {
    const r = run({
      args: failArgs,
      issues: [openReg(77)],
      failPlan: [{ method: 'POST', route: '/comments$', kind, times: 1 }],
    });
    assert.equal(r.status, 0, `${kind}: ${desc(r)}`);
    const cps = commentPosts(r);
    assert.equal(cps.length, 2, `${kind}: two comment attempts`);
    assert.equal(cps[0]?.failed, kind);
    assert.equal(cps[1]?.failed, undefined);
    assert.equal(cps[1]?.body, cps[0]?.body, `${kind}: the retry sends the same body`);
  }
});

test('nightly-issue (I-5): a gh failure that remains after the one retry → exit 1 (two attempts, no third)', () => {
  const r = run({
    args: failArgs,
    issues: [openReg(77)],
    failPlan: [{ method: 'POST', route: '/comments$', kind: '5xx', times: 5 }],
  });
  assert.equal(r.status, 1, desc(r));
  assert.equal(commentPosts(r).length, 2, 'exactly one retry');
  assert.equal(okCalls(r).filter((c) => c.method === 'POST').length, 0, 'nothing posted');
});

test('nightly-issue (I-5): a client error (HTTP 422) is not retried → exit 1 after one attempt', () => {
  const r = run({
    args: failArgs,
    issues: [openReg(77)],
    failPlan: [{ method: 'POST', route: '/comments$', kind: '422', times: 5 }],
  });
  assert.equal(r.status, 1, desc(r));
  assert.equal(commentPosts(r).length, 1, 'no retry on a 4xx that is not a secondary rate limit');
});
