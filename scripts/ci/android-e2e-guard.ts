// Issue #44 fix (sdlc/product/references/issue-44-fix-design.md, owner approved 8 Dec 2026): loopback settle helper
// and guarded relaunch for the Maestro Android run.
//   node scripts/ci/android-e2e-guard.ts --logcat <file> --port <n|0> --log <file> --package <id> [--confirm-ms <ms>]
// Backgrounded by scripts/ci/android-e2e-run.sh after the logcat stream and before `maestro test`; killed after it.
// - GET /settle (127.0.0.1 only): polls `adb shell dumpsys activity recents` + `adb shell pidof <package>` every 250 ms
//   until 2 consecutive polls show no task and no pid → 200 {"settled":true,"ms":…}; bound 8 s → 200
//   {"settled":false,…} and `#44 settle timeout <UTC ISO> ms=<n>` in --log. Any other path → 404.
// - Tails --logcat for the launch-race signature: `Start proc P:<package>/` (or am_proc_start) → `remove task` kill
//   of P within 5 s (logcat time) → after --confirm-ms no pid and focus not on the package. Then one launcher start
//   of <package>/.MainActivity for that pid, `#44 relaunch <UTC ISO> pid=P` in --log, `::warning title=#44 relaunch::`.
//   30 s cooldown (logcat time), cap 3 per run (then `::warning title=#44 relaunch cap::`). Crashes, ANRs, other kill
//   reasons and other packages never match.
// Never clears, stops or crashes the app and never signals any process. No secret is read or printed; adb calls
// carry no key. Node built-ins only.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';

const WINDOW_MS = 5000;
const COOLDOWN_MS = 30000;
const RELAUNCH_CAP = 3;
const SETTLE_BOUND_MS = 8000;
const SETTLE_POLL_MS = 250;
const SETTLE_CLEAR_POLLS = 2;
const TAIL_MS = 100;
const ADB_TIMEOUT_MS = 5000;
// The only app-affecting adb call: one launcher start per matched signature (`-W` waits for the launch).
const LAUNCHER_START = ['am', 'start', '-W'];

type Args = { logcat: string; port: number; log: string; package: string; confirmMs: number };

function parseArgs(argv: string[]): Args | null {
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!k.startsWith('--') || v === undefined) return null;
    raw[k.slice(2)] = v;
  }
  const known = new Set(['logcat', 'port', 'log', 'package', 'confirm-ms']);
  if (Object.keys(raw).some((k) => !known.has(k))) return null;
  const port = Number(raw.port);
  const confirmMs = raw['confirm-ms'] === undefined ? 1500 : Number(raw['confirm-ms']);
  if (!raw.logcat || !raw.log || !/^[A-Za-z0-9_.]+$/.test(raw.package ?? '')) return null;
  if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
  if (!Number.isFinite(confirmMs) || confirmMs < 0) return null;
  return { logcat: raw.logcat, port, log: raw.log, package: raw.package, confirmMs };
}

const parsed = parseArgs(process.argv.slice(2));
if (!parsed) {
  process.stderr.write(
    'usage: node scripts/ci/android-e2e-guard.ts --logcat <file> --port <n> --log <file> --package <id> [--confirm-ms <ms>]\n',
  );
  process.exit(2);
}
const args: Args = parsed;
const { package: pkg, confirmMs } = args;
const esc = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const say = (s: string): void => {
  process.stdout.write(`${s}\n`);
};
function record(line: string): void {
  try {
    fs.appendFileSync(args.log, `${line}\n`);
  } catch (e) {
    process.stderr.write(
      `#44 guard: cannot write --log (${(e as NodeJS.ErrnoException).code ?? 'error'})\n`,
    );
  }
}
try {
  fs.appendFileSync(args.log, '');
} catch {
  /* reported on the first write */
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- adb ------------------------------------------------------------------------------------------------------
type AdbResult = { ok: boolean; code: number | null; stdout: string };
function adb(shellArgs: string[], timeoutMs = ADB_TIMEOUT_MS): Promise<AdbResult> {
  return new Promise((resolve) => {
    execFile(
      'adb',
      ['shell', ...shellArgs],
      { timeout: Math.max(250, timeoutMs), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ ok: !error, code, stdout: String(stdout ?? '') });
      },
    );
  });
}

// true: a pid exists · false: none (pidof exit 1 with no output) · null: unknown (adb failed).
async function appPidAlive(timeoutMs?: number): Promise<boolean | null> {
  const r = await adb(['pidof', pkg], timeoutMs);
  if (/\d/.test(r.stdout)) return true;
  if (r.ok || r.code === 1) return false;
  return null;
}

// true: focus on the package · false: focus elsewhere (or null focus) · null: unknown.
async function focusOnApp(): Promise<boolean | null> {
  const r = await adb(['dumpsys', 'window']);
  if (!r.ok) return null;
  const line = r.stdout.split('\n').find((l) => l.includes('mCurrentFocus'));
  if (line === undefined) return null;
  return new RegExp(`(^|[\\s{/])${esc}/`).test(line);
}

// ---- /settle --------------------------------------------------------------------------------------------------
const taskRe = new RegExp(`A=\\d+:${esc}(?![\\w.])`);

async function settle(): Promise<{ settled: boolean; ms: number; polls: number }> {
  const t0 = Date.now();
  const deadline = t0 + SETTLE_BOUND_MS;
  let clear = 0;
  let polls = 0;
  while (Date.now() < deadline) {
    const left = deadline - Date.now();
    const [recents, alive] = await Promise.all([
      adb(['dumpsys', 'activity', 'recents'], left),
      appPidAlive(left),
    ]);
    polls++;
    const noTask = recents.ok && !taskRe.test(recents.stdout);
    if (noTask && alive === false) {
      clear++;
      if (clear >= SETTLE_CLEAR_POLLS) return { settled: true, ms: Date.now() - t0, polls };
    } else clear = 0;
    const wait = Math.min(SETTLE_POLL_MS, deadline - Date.now());
    if (wait > 0) await sleep(wait);
  }
  return { settled: false, ms: Date.now() - t0, polls };
}

// ---- logcat tail + launch-race signature ------------------------------------------------------------------------
const TS_RE = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})/;
const startProcRe = new RegExp(`Start proc (\\d+):${esc}/`);
const amProcStartRe = new RegExp(`am_proc_start\\s*:\\s*\\[\\d+,(\\d+),\\d+,${esc},`);
const amKillRe = new RegExp(`am_kill\\s*:\\s*\\[\\d+,(\\d+),${esc},-?\\d+,([^\\]]*)\\]`);
const killingRe = new RegExp(`Killing (\\d+):${esc}/\\S*\\s+\\(adj -?\\d+\\):\\s*(.*?)\\s*$`);
const processRe = new RegExp(`Process: ${esc}, PID: (\\d+)`);
const amCrashAnrRe = new RegExp(`am_(?:crash|anr)\\s*:\\s*\\[\\d+,(\\d+),${esc},`);

const startedAt = new Map<string, number>(); // pid → logcat ms of its first Start proc / am_proc_start
const crashed = new Set<string>(); // pids with a FATAL EXCEPTION / am_crash / am_anr
const killSeen = new Set<string>(); // pids whose kill has been handled (once per pid)
let lastRelaunchKillMs: number | null = null;
let relaunches = 0;
let queue: Promise<void> = Promise.resolve();

function lineTime(line: string): number | null {
  const m = TS_RE.exec(line);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
}

async function handleSignature(pid: string, killMs: number): Promise<void> {
  if (lastRelaunchKillMs !== null && killMs - lastRelaunchKillMs < COOLDOWN_MS) {
    say(`#44 guard: launch-race signature pid=${pid} inside the 30 s cooldown, no relaunch`);
    return;
  }
  await sleep(confirmMs);
  if (crashed.has(pid)) return;
  const alive = await appPidAlive();
  if (alive !== false) return;
  const focus = await focusOnApp();
  if (focus !== false) return;
  if (relaunches >= RELAUNCH_CAP) {
    say(
      `::warning title=#44 relaunch cap::launch-race signature pid=${pid}; cap of ${RELAUNCH_CAP} relaunches reached, no relaunch`,
    );
    return;
  }
  relaunches++;
  lastRelaunchKillMs = killMs;
  const r = await adb([
    ...LAUNCHER_START,
    '-a',
    'android.intent.action.MAIN',
    '-c',
    'android.intent.category.LAUNCHER',
    '-n',
    `${pkg}/.MainActivity`,
  ]);
  const at = new Date().toISOString();
  record(`#44 relaunch ${at} pid=${pid}`);
  say(
    `::warning title=#44 relaunch::launch-race signature (remove task kill of pid ${pid}); relaunched once${r.ok ? '' : ' (launcher start reported an error)'}`,
  );
}

function onLine(line: string): void {
  const t = lineTime(line);
  let m = startProcRe.exec(line) ?? amProcStartRe.exec(line);
  if (m) {
    if (t !== null && !startedAt.has(m[1])) startedAt.set(m[1], t);
    return;
  }
  m = processRe.exec(line) ?? amCrashAnrRe.exec(line);
  if (m) {
    crashed.add(m[1]);
    return;
  }
  m = amKillRe.exec(line) ?? killingRe.exec(line);
  if (!m) return;
  const pid = m[1];
  const reason = m[2].trim();
  if (killSeen.has(pid)) return;
  killSeen.add(pid);
  if (reason !== 'remove task' || t === null || crashed.has(pid)) return;
  const start = startedAt.get(pid);
  if (start === undefined || t - start < 0 || t - start > WINDOW_MS) return;
  queue = queue.then(() => handleSignature(pid, t)).catch(() => undefined);
}

let offset = 0;
try {
  offset = fs.statSync(args.logcat).size;
} catch {
  offset = 0;
}
let partial = '';
function tail(): void {
  let fd: number;
  try {
    fd = fs.openSync(args.logcat, 'r');
  } catch {
    return;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < offset) {
      offset = 0;
      partial = '';
    }
    while (offset < size) {
      const buf = Buffer.alloc(Math.min(1 << 20, size - offset));
      const n = fs.readSync(fd, buf, 0, buf.length, offset);
      if (n <= 0) break;
      offset += n;
      const text = partial + buf.subarray(0, n).toString('utf8');
      const lines = text.split('\n');
      partial = lines.pop() ?? '';
      for (const l of lines) onLine(l.replace(/\r$/, ''));
    }
  } finally {
    fs.closeSync(fd);
  }
}
const tailTimer = setInterval(tail, TAIL_MS);

// ---- server ---------------------------------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  const url = (req.url ?? '').split('?')[0];
  if (req.method !== 'GET' || url !== '/settle') {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found\n');
    return;
  }
  settle().then(
    (s) => {
      if (!s.settled) {
        record(`#44 settle timeout ${new Date().toISOString()} ms=${s.ms}`);
        say(`::warning title=#44 settle timeout::${pkg} still had a task or pid after ${s.ms} ms`);
      } else say(`#44 guard: settled in ${s.ms} ms (${s.polls} polls)`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ settled: s.settled, ms: s.ms }));
    },
    () => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('settle failed\n');
    },
  );
});
server.on('error', (e: NodeJS.ErrnoException) => {
  say(
    `::warning title=#44 guard::cannot listen on 127.0.0.1:${args.port} (${e.code ?? 'error'}); settle and relaunch are off`,
  );
  clearInterval(tailTimer);
  process.exitCode = 1;
  server.close();
});
server.listen(args.port, '127.0.0.1', () => {
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : args.port;
  say(`#44 guard: listening on 127.0.0.1:${port} (package ${pkg})`);
});

function shutdown(): void {
  clearInterval(tailTimer);
  server.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
