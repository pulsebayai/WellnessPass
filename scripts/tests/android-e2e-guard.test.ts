// Issue #44 fix (sdlc/product/references/issue-44-fix-design.md, owner approved 8 Dec): scripts/ci/android-e2e-guard.ts,
// the loopback settle helper + guarded relaunch backgrounded by scripts/ci/android-e2e-run.sh before `maestro test`.
// CLI under test: node scripts/ci/android-e2e-guard.ts --logcat <file> --port <n|0> --log <file> --package <id>
//                 [--confirm-ms <ms>] (default 1500; the tests pass a short value).
// Contract pinned by these tests (from the design; the items marked * are the tester's reading, see the #44 fix log):
// - * Once listening, the guard prints one stdout line containing `listening` and `127.0.0.1:<port>` (the real port,
//   also with --port 0). It binds 127.0.0.1 only. GET /settle → 200 JSON with a boolean `settled`; any other path → 404.
// - /settle polls `adb shell dumpsys activity recents` and `adb shell pidof <package>` (≈ every 250 ms) and answers
//   {"settled":true,…} after 2 consecutive polls with no task (`A=<uid>:<package>`) and no pid; bound 8 s, then 200
//   {"settled":false} and a `#44 settle timeout <UTC ISO>…` line in --log.
// - It tails --logcat (logcat -v threadtime,UTC,year, read as lines are appended). Launch-race signature: `Start proc
//   <P>:<package>/` (or `am_proc_start`) for pid P, then `am_kill [.., P, <package>, .., remove task]` within 5 s, then
//   after --confirm-ms `pidof` empty and `mCurrentFocus` (adb shell dumpsys window) not the package. On it: exactly one
//   `adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n <package>/.MainActivity`
//   for that pid, a `#44 relaunch <UTC ISO> pid=<P>` line in --log and `::warning title=#44 relaunch::…` on stdout.
//   Crash/ANR (kill reason crash/anr, a FATAL EXCEPTION of the pid), `stop <package>`, `clear data` and other packages
//   never match. Cap 3 per run, then `::warning title=#44 relaunch cap::` and no further relaunch.
// - * The 5 s window and the 30 s cooldown are measured on the logcat timestamps (signatures 40 s apart in logcat time
//   are "spaced", 10 s apart are "inside 30 s"), so the tests do not sleep 30 s; the confirm delay is wall-clock.
// - The guard never clears, stops, crashes or kills the app: the stub log never holds pm clear / am force-stop /
//   am crash / kill.
// adb is the PATH stub in __fixtures__/android-e2e-guard/bin (records every call, answers from per-case files; see its
// header). Negative cases (G2–G6) prove the guard was live: G2/G3 require the confirm query to have happened, G4–G6
// end with a valid control signature that must relaunch exactly once.
// Red at the test commit: the module does not exist, so every case fails at start-up with "guard did not start …
// module missing" (Cannot find module … android-e2e-guard.ts). The start-up check is what makes the negative cases
// meaningful once the module exists. Test data: no phone, name or key; pids are 4-digit made-up values.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const script = path.join(root, 'scripts', 'ci', 'android-e2e-guard.ts');
const fx = path.join(here, '__fixtures__', 'android-e2e-guard');
const PKG = 'com.pulsebay.wellnesspass';
const CONFIRM_MS = 300;
const MISSING_MODULE = /MODULE_NOT_FOUND|Cannot find module/;
const AM_START = /^am-start \| .*am start\b.*com\.pulsebay\.wellnesspass\/\.MainActivity/;
const RELAUNCH_LINE = (pid: number) =>
  new RegExp(`^#44 relaunch \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z pid=${pid}$`, 'm');
const allStubLogs: string[] = [];
const tmpDirs: string[] = [];

after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Device = { window?: string; pidof?: string; recents?: string; [file: string]: string | undefined };

type Guard = {
  child: ChildProcess;
  port: number;
  stdout: () => string;
  stderr: () => string;
  logcat: string;
  guardLog: string;
  stubLog: string;
  stop: () => Promise<void>;
};

// Device answers: keys are stub answer file names (window, pidof, recents, recents.1, …), values file contents.
async function startGuard(device: Device, label: string): Promise<Guard> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `wp-guard-${label}-`));
  tmpDirs.push(tmp);
  const dev = path.join(tmp, 'device');
  fs.mkdirSync(dev);
  for (const [k, v] of Object.entries(device)) if (v !== undefined) fs.writeFileSync(path.join(dev, k), v);
  const logcat = path.join(tmp, 'logcat-stream.txt');
  const guardLog = path.join(tmp, 'guard.txt');
  const stubLog = path.join(tmp, 'adb-calls.txt');
  fs.writeFileSync(logcat, '');
  fs.writeFileSync(stubLog, '');
  allStubLogs.push(stubLog);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${path.join(fx, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    ADB_STUB_LOG: stubLog,
    ADB_STUB_DIR: dev,
  };
  delete env.GITHUB_STEP_SUMMARY;
  const child = spawn(
    process.execPath,
    [script, '--logcat', logcat, '--port', '0', '--log', guardLog, '--package', PKG, '--confirm-ms', String(CONFIRM_MS)],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  let exited: number | null | undefined;
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (err += d));
  child.on('exit', (code) => (exited = code));
  const stop = async () => {
    if (exited === undefined) {
      child.kill('SIGTERM');
      for (let i = 0; i < 40 && exited === undefined; i++) await sleep(50);
      if (exited === undefined) child.kill('SIGKILL');
    }
  };
  let port = 0;
  for (let i = 0; i < 100 && !port && exited === undefined; i++) {
    const m = /listening[^\n]*127\.0\.0\.1:(\d+)/.exec(out);
    if (m) port = Number(m[1]);
    else await sleep(50);
  }
  if (!port) {
    await stop();
    const lines = err.split('\n');
    const first = (lines.find((l) => /Error/.test(l)) ?? lines.find((l) => l.trim()) ?? '').trim();
    assert.fail(
      `guard did not start (exit ${exited ?? 'none'}${MISSING_MODULE.test(err) ? ', module missing' : ''}): ${first}`,
    );
  }
  return { child, port, stdout: () => out, stderr: () => err, logcat, guardLog, stubLog, stop };
}

function blocks(name: string): string[] {
  return fs
    .readFileSync(path.join(fx, 'logcat', name), 'utf8')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
}

function append(g: Guard, block: string) {
  fs.appendFileSync(g.logcat, block + '\n');
}

function stubCalls(g: Guard, kind?: string): string[] {
  const lines = fs.readFileSync(g.stubLog, 'utf8').split('\n').filter(Boolean);
  return kind ? lines.filter((l) => l.startsWith(`${kind} | `)) : lines;
}

const amStarts = (g: Guard) => stubCalls(g).filter((l) => AM_START.test(l));
const guardLogText = (g: Guard) => (fs.existsSync(g.guardLog) ? fs.readFileSync(g.guardLog, 'utf8') : '');
const relaunchLines = (g: Guard) => guardLogText(g).split('\n').filter((l) => /^#44 relaunch \S+ pid=\d+$/.test(l));

async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(50);
  }
  return pred();
}

// Time for a confirm that must NOT end in a relaunch (confirm delay + adb round trips + margin).
const QUIET_MS = CONFIRM_MS + 1700;

function get(port: number, p: string, host = '127.0.0.1'): Promise<{ status: number; body: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: p, timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, ms: Date.now() - t0 }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Device answer fixture (stub answer file contents).
function fx_(name: string): string {
  return fs.readFileSync(path.join(fx, 'device', name), 'utf8');
}
// The race state after the kill: launcher focused, no app pid (pidof answers nothing), no task.
const launcherNoPid: Device = { window: fx_('window-launcher.txt'), recents: fx_('recents-clear.txt') };

// Appends a control signature (last block of the fixture) and requires exactly one relaunch, for its pid.
async function expectControlOnly(g: Guard, control: string, pid: number) {
  append(g, control);
  assert.ok(await waitFor(() => amStarts(g).length >= 1, 6000), 'control signature: no relaunch (guard not reading?)');
  await sleep(QUIET_MS);
  assert.equal(amStarts(g).length, 1, 'only the control signature relaunched');
  assert.match(guardLogText(g), RELAUNCH_LINE(pid), `relaunch line names the control pid ${pid}`);
  assert.equal(relaunchLines(g).length, 1, 'exactly one relaunch line');
}

test('G1: launch-race signature → one am start, #44 relaunch line, ::warning', async () => {
  const g = await startGuard(launcherNoPid, 'g1');
  try {
    append(g, blocks('signature.txt')[0]!);
    assert.ok(await waitFor(() => amStarts(g).length >= 1, 6000), 'no am start recorded for the signature');
    await sleep(QUIET_MS);
    const starts = amStarts(g);
    assert.equal(starts.length, 1, 'exactly one am start');
    for (const part of ['-W', '-a android.intent.action.MAIN', '-c android.intent.category.LAUNCHER', `-n ${PKG}/.MainActivity`]) {
      assert.ok(starts[0]!.includes(part), `am start carries ${part}`);
    }
    assert.match(guardLogText(g), RELAUNCH_LINE(4321), '#44 relaunch <UTC ISO> pid=4321 in --log');
    assert.ok(
      g.stdout().split('\n').some((l) => l.startsWith('::warning title=#44 relaunch::')),
      '::warning title=#44 relaunch:: printed',
    );
  } finally {
    await g.stop();
  }
});

test('G2: live pid at confirm time → no am start', async () => {
  const g = await startGuard({ ...launcherNoPid, pidof: '4321' }, 'g2');
  try {
    append(g, blocks('signature.txt')[0]!);
    assert.ok(await waitFor(() => stubCalls(g, 'pidof').length >= 1, 6000), 'guard never confirmed (no pidof query)');
    await sleep(QUIET_MS);
    assert.equal(amStarts(g).length, 0, 'no relaunch while the app pid is alive');
    assert.equal(relaunchLines(g).length, 0, 'no relaunch line');
  } finally {
    await g.stop();
  }
});

test('G3: focus on our package → no am start', async () => {
  const g = await startGuard({ ...launcherNoPid, window: fx_('window-app.txt') }, 'g3');
  try {
    append(g, blocks('signature.txt')[0]!);
    assert.ok(await waitFor(() => stubCalls(g, 'window').length >= 1, 6000), 'guard never confirmed (no dumpsys window)');
    await sleep(QUIET_MS);
    assert.equal(amStarts(g).length, 0, 'no relaunch while the app has focus');
    assert.equal(relaunchLines(g).length, 0, 'no relaunch line');
  } finally {
    await g.stop();
  }
});

test('G4: kill reasons crash / anr / stop / clear data and a FATAL EXCEPTION never match', async () => {
  const g = await startGuard(launcherNoPid, 'g4');
  try {
    const b = blocks('kill-reasons.txt');
    assert.equal(b.length, 6, 'fixture: 5 non-matching blocks + 1 control');
    for (const blk of b.slice(0, 5)) {
      append(g, blk);
      await sleep(QUIET_MS);
      assert.equal(amStarts(g).length, 0, `no relaunch for: ${blk.split('\n').find((l) => /am_kill|FATAL/.test(l))}`);
    }
    await expectControlOnly(g, b[5]!, 4400);
  } finally {
    await g.stop();
  }
});

test('G5: remove task of another package → no am start', async () => {
  const g = await startGuard(launcherNoPid, 'g5');
  try {
    const b = blocks('other-package.txt');
    append(g, b[0]!);
    await sleep(QUIET_MS);
    assert.equal(amStarts(g).length, 0, 'no relaunch for another package');
    await expectControlOnly(g, b[1]!, 4410);
  } finally {
    await g.stop();
  }
});

test('G6: remove task more than 5 s after Start proc → no am start', async () => {
  const g = await startGuard(launcherNoPid, 'g6');
  try {
    const b = blocks('late-kill.txt');
    append(g, b[0]!);
    await sleep(QUIET_MS);
    assert.equal(amStarts(g).length, 0, 'no relaunch for a kill 6.1 s after Start proc');
    await expectControlOnly(g, b[1]!, 4420);
  } finally {
    await g.stop();
  }
});

test('G7: once per pid, 30 s cooldown, cap 3 per run', async () => {
  const g = await startGuard(launcherNoPid, 'g7a');
  try {
    const b = blocks('repeat.txt');
    append(g, b[0]!);
    assert.ok(await waitFor(() => amStarts(g).length >= 1, 6000), 'first signature relaunched');
    append(g, b[1]!); // same pid again
    append(g, b[2]!); // another pid 10 s later (logcat time): inside the cooldown
    await sleep(QUIET_MS);
    assert.equal(amStarts(g).length, 1, 'same pid twice + a second signature inside 30 s → one relaunch');
    assert.equal(relaunchLines(g).length, 1, 'one relaunch line');
  } finally {
    await g.stop();
  }
  const s = await startGuard(launcherNoPid, 'g7b');
  try {
    const b = blocks('spaced.txt');
    assert.equal(b.length, 5, 'fixture: five signatures 40 s apart');
    for (let i = 0; i < 5; i++) {
      append(s, b[i]!);
      if (i < 3) assert.ok(await waitFor(() => amStarts(s).length >= i + 1, 6000), `signature ${i + 1} relaunched`);
      else await sleep(QUIET_MS);
    }
    assert.equal(amStarts(s).length, 3, 'five spaced signatures → 3 relaunches');
    assert.equal(relaunchLines(s).length, 3, 'three relaunch lines');
    for (const pid of [4341, 4342, 4343]) assert.match(guardLogText(s), RELAUNCH_LINE(pid), `relaunch pid=${pid}`);
    assert.ok(
      s.stdout().split('\n').some((l) => l.startsWith('::warning title=#44 relaunch cap::')),
      '::warning title=#44 relaunch cap:: printed',
    );
  } finally {
    await s.stop();
  }
});

test('G8: /settle → settled:true once recents no longer list the task', async () => {
  const ours = fx_('recents-ours.txt');
  const g = await startGuard(
    { window: fx_('window-launcher.txt'), 'recents.1': ours, 'recents.2': ours, 'recents.3': ours, recents: fx_('recents-clear.txt') },
    'g8',
  );
  try {
    const r = await get(g.port, '/settle');
    assert.equal(r.status, 200, '/settle answers 200');
    const body = JSON.parse(r.body) as { settled?: unknown };
    assert.equal(body.settled, true, 'settled:true');
    assert.ok(stubCalls(g, 'recents').length >= 5, 'polled recents until 2 consecutive clear polls (3 with task + 2)');
    assert.ok(stubCalls(g, 'pidof').length >= 1, 'pidof checked');
    assert.ok(!/#44 settle timeout/.test(guardLogText(g)), 'no settle timeout line');
    assert.equal(amStarts(g).length, 0, 'settle never starts the app');
  } finally {
    await g.stop();
  }
});

test('G9: /settle with the task never gone → settled:false within 8.5 s + #44 settle timeout', async () => {
  const g = await startGuard({ window: fx_('window-launcher.txt'), recents: fx_('recents-ours.txt') }, 'g9');
  try {
    const r = await get(g.port, '/settle');
    assert.equal(r.status, 200, 'a timeout still answers 200');
    const body = JSON.parse(r.body) as { settled?: unknown };
    assert.equal(body.settled, false, 'settled:false');
    assert.ok(r.ms <= 8500, `answered within 8.5 s (took ${r.ms} ms)`);
    assert.ok(stubCalls(g, 'recents').length >= 2, 'it polled (not a fixed sleep)');
    assert.ok(
      await waitFor(() => /^#44 settle timeout \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/m.test(guardLogText(g)), 2000),
      '#44 settle timeout <UTC ISO> line in --log',
    );
  } finally {
    await g.stop();
  }
});

test('G10: never clears/stops/crashes/kills the app; 127.0.0.1 only; unknown path → 404', async () => {
  const g = await startGuard(launcherNoPid, 'g10');
  try {
    assert.match(g.stdout(), /listening[^\n]*127\.0\.0\.1:\d+/, 'listens on 127.0.0.1');
    const r = await get(g.port, '/nope');
    assert.equal(r.status, 404, 'unknown path → 404');
    const r2 = await get(g.port, '/');
    assert.equal(r2.status, 404, '/ → 404');
    const external = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && a.family === 'IPv4' && !a.internal);
    if (external) {
      await assert.rejects(get(g.port, '/settle', external.address), `not reachable on ${external.address}`);
    }
  } finally {
    await g.stop();
  }
  // Every stub log of this file (G1–G10).
  for (const log of allStubLogs) {
    const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    assert.doesNotMatch(text, /pm\s+clear|am\s+force-stop|am\s+crash|(^|[\s|])kill(\s|$)/m, `forbidden adb call in ${path.basename(path.dirname(log))}`);
  }
});
