// maint nightly-green (sdlc/maint/nightly-green.md §7, §8; owner 11 Dec 2026, decisions 1, 2, 8, 9).
// One rolling `nightly-failure` tracking issue per nightly job and one comment per run.
//   node scripts/ci/nightly-issue.ts --job <regression|android> --result <success|failure|cancelled|skipped>
//                                    [--results <dir>]            (default: test-results)
// Env: GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_REF (required); WP_DATE (YYYY-MM-DD,
// default today UTC); NIGHTLY_ISSUE_TITLE (title override, §12 P2 proof only; also allows a non-main ref);
// FIXTURE_PIN only to mask it if present. GH_TOKEN is read by gh, never by this script. No other secret.
// GitHub access: `gh api` REST only, JSON parsed here. Never closes, edits, locks or deletes an issue.
// The comment carries the run link, the SHA and failing names only (JUnit testcase names, Playwright spec titles,
// timing ` FAIL` lines, drift cause lines), never a failure message or body. Name lines are masked (PIN, phones,
// standalone 6-digit runs) and posted in a code block (no @-mentions, no markdown from test names).
// Review fixes (reviewer T4): only comments by the Actions bot (login github-actions[bot], type Bot) count for the
// streak and for "already today"; NIGHTLY_ISSUE_TITLE must end with " (maint test)" and never equal a canonical
// title; timing lines excused by confirm-on-breach ("re-measured … PASS") are listed on every result; the Failing
// list holds at most 50 names and the body stays under 30 000 characters; a gh call that fails with HTTP 5xx or a
// secondary rate limit is retried once after NIGHTLY_ISSUE_RETRY_DELAY_MS (default 5000) ms. Before retrying the
// comment POST the script re-reads the comments and skips the retry when a bot comment with the same first line and
// run link already exists (GitHub may have accepted a POST that answered 5xx).
// Exit codes: 0 posted or nothing to do · 1 gh call failed · 2 usage error (before any gh call).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LABEL = 'nightly-failure';
const TITLES: Record<string, string> = {
  regression: 'Nightly regression (dev) — tracking',
  android: 'Nightly android e2e — tracking',
};
const RESULTS = new Set(['success', 'failure', 'cancelled', 'skipped']);
const SCRIPT_LINE = /^nightly (\d{4}-\d{2}-\d{2}) (green \((\d+)\/5\)|failure|not counted)/;
const OUTAGE_SIGNATURE = 'DNS resolution error';
const PER_PAGE = 100;
const MAX_PAGES = 20;
const OVERRIDE_SUFFIX = ' (maint test)';
const BOT_LOGIN = 'github-actions[bot]';
const MAX_NAMES = 50;
const BODY_BUDGET = 29_000; // < 30 000 (GitHub's comment limit is 65 536) with room for PIN masking
const MAX_LINE = 2_000; // one listed line never exceeds this (keeps the budget meaningful)
const DEFAULT_RETRY_DELAY_MS = 5_000;

function usage(msg: string): never {
  process.stderr.write(`nightly-issue: ${msg}\n`);
  process.stderr.write(
    'usage: node scripts/ci/nightly-issue.ts --job <regression|android> --result <success|failure|cancelled|skipped> [--results <dir>]\n',
  );
  process.exit(2);
}

// ---------- arguments and env ----------
const opts: Record<string, string> = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] ?? '';
  const m = a.match(/^--(job|result|results)(?:=(.*))?$/);
  if (!m) usage(`unknown argument ${JSON.stringify(a)}`);
  const key = m[1] as string;
  let val = m[2];
  if (val === undefined) {
    val = argv[i + 1];
    i++;
  }
  if (val === undefined || val === '') usage(`--${key} needs a value`);
  opts[key] = val;
}
const job = opts.job;
const result = opts.result;
if (!job || !(job in TITLES)) usage('--job must be regression or android');
if (!result || !RESULTS.has(result)) usage('--result must be success, failure, cancelled or skipped');
const resultsDir = opts.results ?? 'test-results';

const env = process.env;
const need = (k: string): string => {
  const v = env[k];
  if (!v) usage(`${k} is not set`);
  return v;
};
const repo = need('GITHUB_REPOSITORY');
const server = need('GITHUB_SERVER_URL');
const runId = need('GITHUB_RUN_ID');
const sha = need('GITHUB_SHA');
const ref = need('GITHUB_REF');
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) usage('GITHUB_REPOSITORY must be owner/repo');
const date = env.WP_DATE || new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) usage('WP_DATE must be YYYY-MM-DD');
const override = env.NIGHTLY_ISSUE_TITLE || '';
if (override && (!override.endsWith(OVERRIDE_SUFFIX) || Object.values(TITLES).includes(override))) {
  usage(`NIGHTLY_ISSUE_TITLE must end with "${OVERRIDE_SUFFIX}" and must not be a canonical tracking title`);
}
const retryDelayRaw = env.NIGHTLY_ISSUE_RETRY_DELAY_MS;
const retryDelayMs = retryDelayRaw === undefined || retryDelayRaw === '' ? DEFAULT_RETRY_DELAY_MS : Number(retryDelayRaw);
if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 120_000) {
  usage('NIGHTLY_ISSUE_RETRY_DELAY_MS must be an integer number of ms (0–120000)');
}
const title = override || (TITLES[job] as string);

if (result === 'skipped') {
  console.log(`nightly-issue: ${job} job was skipped; nothing to post`);
  process.exit(0);
}
if (ref !== 'refs/heads/main' && !override) {
  console.log('nightly-issue: not a main run (only main nightlies count); nothing to post');
  process.exit(0);
}

// ---------- failing names from the result files ----------
const decode = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

const names: string[] = [];
const excused: string[] = [];
const tags = new Set<string>();
const addName = (n: string) => {
  const clean = n.replace(/\s+/g, ' ').trim();
  if (clean && !names.includes(clean)) names.push(clean);
};
const noteText = (t: string) => {
  if (t.includes(OUTAGE_SIGNATURE)) tags.add('external outage');
};
const readIf = (f: string): string | null => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

function fromJUnit(xml: string): void {
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const inner = m[2] ?? '';
    if (!/<(failure|error)\b/.test(inner)) continue;
    const nm = (m[1] ?? '').match(/\bname="([^"]*)"/);
    addName(decode(nm?.[1] ?? '(unnamed test)'));
    noteText(decode(inner));
  }
}

type PwTest = { status?: string; results?: { error?: { message?: string }; errors?: { message?: string }[] }[] };
type PwSpec = { title?: string; file?: string; tests?: PwTest[] };
type PwSuite = { title?: string; file?: string; specs?: PwSpec[]; suites?: PwSuite[] };
function fromPlaywright(json: string): void {
  let report: { suites?: PwSuite[]; errors?: { message?: string }[] };
  try {
    report = JSON.parse(json);
  } catch {
    addName('web-e2e.json unreadable');
    return;
  }
  const walk = (s: PwSuite) => {
    for (const spec of s.specs ?? []) {
      const bad = (spec.tests ?? []).filter((t) => t.status === 'unexpected');
      if (bad.length === 0) continue;
      addName(`${spec.file ?? s.file ?? '?'} › ${spec.title ?? '(untitled)'}`);
      for (const t of bad) {
        for (const r of t.results ?? []) {
          noteText(r.error?.message ?? '');
          for (const e of r.errors ?? []) noteText(e.message ?? '');
        }
      }
    }
    for (const c of s.suites ?? []) walk(c);
  };
  for (const s of report.suites ?? []) walk(s);
  for (const e of report.errors ?? []) noteText(e.message ?? '');
}

// Confirm-on-breach passes (§6.3 B) are listed on every result, so excused nights stay visible (§16 R1).
const timingText = fs.existsSync(resultsDir) ? readIf(path.join(resultsDir, 'timing.txt')) : null;
for (const line of (timingText ?? '').split('\n').map((l) => l.trimEnd())) {
  if (line.includes('re-measured') && / PASS$/.test(line)) excused.push(line.replace(/\s+/g, ' ').trim());
}

if (result !== 'success' && fs.existsSync(resultsDir)) {
  const files = fs.readdirSync(resultsDir).sort();
  const hasPwJson = files.includes('web-e2e.json');
  for (const f of files) {
    if (!/^junit-.+\.xml$/.test(f)) continue;
    if (hasPwJson && f === 'junit-web-e2e.xml') continue; // the same tests, read from web-e2e.json
    const xml = readIf(path.join(resultsDir, f));
    if (xml) fromJUnit(xml);
  }
  const pw = hasPwJson ? readIf(path.join(resultsDir, 'web-e2e.json')) : null;
  if (pw) fromPlaywright(pw);
  for (const line of (timingText ?? '').split('\n').map((l) => l.trimEnd())) {
    if (!/ FAIL$/.test(line)) continue;
    addName(line);
    if (/^T7\b/.test(line)) tags.add('#87 T7');
  }
  const drift = readIf(path.join(resultsDir, 'drift.txt'));
  for (const line of (drift ?? '').split('\n').map((l) => l.trim())) {
    if (/^(DEV AHEAD OF MAIN|MIGRATION HISTORY DRIFT|SCHEMA DRIFT)/.test(line)) addName(line);
  }
}

// ---------- masking ----------
const pin = env.FIXTURE_PIN || '';
const maskPin = (s: string): string => (pin ? s.split(pin).join('[masked]') : s);
const clip = (s: string): string => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s);
const maskName = (s: string): string =>
  clip(maskPin(s))
    .replace(/\+91[\s-]*(?:\d[\s-]*){9}\d/g, '[phone]')
    .replace(/(?<!\d)[6-9]\d{9}(?!\d)/g, '[phone]')
    .replace(/(?<!\d)\d{6}(?!\d)/g, '[masked]')
    .replace(/`/g, "'");

// ---------- gh ----------
const sleep = (ms: number) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
const transient = (stderr: string) => /HTTP 5\d\d/.test(stderr) || /secondary rate limit/i.test(stderr);
type GhRun = { ok: boolean; stdout: string; stderr: string; status: number | null };
function ghOnce(args: string[], input?: unknown): GhRun {
  const r = spawnSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input: input === undefined ? undefined : JSON.stringify(input),
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: !r.error && r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status };
}
const firstErr = (r: GhRun) => r.stderr.split('\n')[0]?.slice(0, 200) ?? '';
// beforeRetry: called once before the retry; returning false means "do not resend" (the call counts as done).
function gh(args: string[], input?: unknown, beforeRetry?: () => boolean): unknown {
  let r = ghOnce(args, input);
  if (!r.ok && transient(r.stderr)) {
    process.stderr.write(`nightly-issue: gh api ${args[0]} failed (${firstErr(r)}); retrying once in ${retryDelayMs} ms\n`);
    sleep(retryDelayMs);
    if (beforeRetry && !beforeRetry()) return null;
    r = ghOnce(args, input);
  }
  if (!r.ok) {
    process.stderr.write(`nightly-issue: gh api ${args[0]} failed (exit ${r.status ?? 'none'}) ${firstErr(r)}\n`);
    process.exit(1);
  }
  const out = r.stdout.trim();
  if (!out) return null;
  try {
    return JSON.parse(out);
  } catch {
    process.stderr.write(`nightly-issue: gh api ${args[0]} returned non-JSON\n`);
    process.exit(1);
  }
}
function listAll<T>(base: string): T[] {
  const all: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const sep = base.includes('?') ? '&' : '?';
    const got = gh([`${base}${sep}per_page=${PER_PAGE}&page=${page}`]);
    if (!Array.isArray(got)) break;
    all.push(...(got as T[]));
    if (got.length < PER_PAGE) break;
  }
  return all;
}

type Issue = { number: number; title?: string; state?: string; pull_request?: unknown; labels?: ({ name?: string } | string)[] };
const hasLabel = (i: Issue) => (i.labels ?? []).some((l) => (typeof l === 'string' ? l : l?.name) === LABEL);
const open = listAll<Issue>(`repos/${repo}/issues?state=open&labels=${LABEL}`)
  .filter((i) => i && !i.pull_request && i.state === 'open' && i.title === title && hasLabel(i))
  .sort((a, b) => a.number - b.number);

let issueNo: number;
type Comment = { body?: string; user?: { login?: string; type?: string } | null };
const byBot = (c: Comment) => c?.user?.login === BOT_LOGIN && c?.user?.type === 'Bot';
let comments: Comment[] = [];
const found = open[0];
if (found) {
  issueNo = found.number;
  comments = listAll<Comment>(`repos/${repo}/issues/${issueNo}/comments`);
} else {
  const created = gh([`repos/${repo}/issues`, '-X', 'POST', '--input', '-'], { title, labels: [LABEL] }) as Issue | null;
  if (!created || typeof created.number !== 'number') {
    process.stderr.write('nightly-issue: issue creation returned no number\n');
    process.exit(1);
  }
  issueNo = created.number;
  console.log(`nightly-issue: created tracking issue #${issueNo}`);
}

// ---------- first line: counted or not, streak ----------
const scriptLines = comments
  .filter(byBot)
  .map((c) => (c.body ?? '').split('\n')[0] ?? '')
  .map((l) => l.match(SCRIPT_LINE))
  .filter((m): m is RegExpMatchArray => m !== null);
const alreadyToday = scriptLines.some((m) => m[1] === date);
let head: string;
if (alreadyToday) {
  head = `nightly ${date} not counted (${result}, not the first run of the day)`;
} else if (result === 'success') {
  const counted = scriptLines.filter((m) => m[2] !== 'not counted');
  const last = counted[counted.length - 1];
  const k = last && last[3] !== undefined ? Number(last[3]) : 0;
  head = `nightly ${date} green (${k + 1}/5)`;
} else {
  head = `nightly ${date} failure (${result})`;
}

const runUrl = `${server}/${repo}/actions/runs/${runId}`;
const lines = [head, '', `Job: ${job} · Run: ${runUrl} · SHA: ${sha}`];
if (result !== 'success' && tags.size > 0) lines.push(`Tags: ${[...tags].join(', ')}`);
if (excused.length > 0) {
  lines.push('', 'Excused (confirm-on-breach):', '```text', ...excused.slice(0, MAX_NAMES).map(maskName), '```');
}
if (result !== 'success') {
  if (names.length > 0) {
    // At most MAX_NAMES names, and only as many as keep the whole body under BODY_BUDGET; then "… and N more".
    const masked = names.map(maskName);
    const used = lines.join('\n').length + '\n\nFailing:\n```text\n```'.length;
    const moreReserve = `\n… and ${masked.length} more`.length;
    const listed: string[] = [];
    let size = used;
    for (const n of masked) {
      if (listed.length >= MAX_NAMES) break;
      const add = n.length + 1;
      const rest = masked.length - listed.length - 1;
      if (size + add + (rest > 0 ? moreReserve : 0) > BODY_BUDGET) break;
      listed.push(n);
      size += add;
    }
    const more = masked.length - listed.length;
    lines.push('', 'Failing:', '```text', ...listed, ...(more > 0 ? [`… and ${more} more`] : []), '```');
  } else {
    lines.push('', 'Failing: no failing test names in the result files (see the run log).');
  }
}
const body = maskPin(lines.join('\n'));

const commentsPath = `repos/${repo}/issues/${issueNo}/comments`;
// A POST answered with 5xx may still have been stored: re-read before resending, so a retry never duplicates it.
let storedAfterAll = false;
const alreadyPosted = (): boolean => {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = ghOnce([`${commentsPath}?per_page=${PER_PAGE}&page=${page}`]);
    if (!r.ok) return false; // cannot tell: resend (a possible duplicate is better than a lost night)
    let list: Comment[];
    try {
      list = JSON.parse(r.stdout) as Comment[];
    } catch {
      return false;
    }
    if (!Array.isArray(list)) return false;
    const hit = list.some((c) => byBot(c) && (c.body ?? '').split('\n')[0] === head && (c.body ?? '').includes(runUrl));
    if (hit) return true;
    if (list.length < PER_PAGE) return false;
  }
  return false;
};
gh([commentsPath, '-X', 'POST', '--input', '-'], { body }, () => {
  storedAfterAll = alreadyPosted();
  return !storedAfterAll;
});
if (storedAfterAll) console.log('nightly-issue: the failed comment POST was stored after all; not resent');
console.log(`nightly-issue: commented on #${issueNo}: ${head}`);
