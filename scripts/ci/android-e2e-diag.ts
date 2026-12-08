// 04 step B10c (issue #44; plan A-47 as amended, D-52): job-log diagnostics for the Maestro Android run.
//   node scripts/ci/android-e2e-diag.ts --console <file> --logcat <file> --focus <file> --debug <dir> --shots <dir>
//        --package <id> [--guard <file>]
// Called by scripts/ci/android-e2e-run.sh after Maestro. Observes and reports only: the job's result stays Maestro's.
// Node built-ins only, no network; the only env read is GITHUB_STEP_SUMMARY.
// Output: per failed flow a `::group::#44 diag — failed — <flow>` block (message, #44 signature flag, hierarchy of
// the failed command, focus samples and filtered logcat lines in the window start − 10 s … end + 5 s, screenshot
// names); whole-stream crash/ANR blocks + one `::warning title=App crash/ANR::` per block (report-only); always one
// `#44 summary: flows=<n> failed=<f> phone_input=<p> crash_anr=<c>` line. With --guard (issue #44 fix: the
// scripts/ci/android-e2e-guard.ts log) the summary gains ` relaunch=<r> settle_timeout=<s>` and each failed flow's group
// lists the guard lines in its window; a missing guard file → `guard log not captured` and zero counts. Every printed line has digit runs ≥ 6
// replaced by `<N digits>`, so fixture phones and the fixture PIN never reach the log.
// Exit codes: 0 on every finding (missing logcat/focus/debug/shots → `<input>: not captured`) · 1 unreadable
// --console · 2 usage error.
import fs from 'node:fs';
import path from 'node:path';

const DAY = 86400;
const WINDOW_BEFORE_S = 10;
const WINDOW_AFTER_S = 5;
const MAX_HIERARCHY_LINES = 120;
const MAX_LOGCAT_LINES = 300;
const CRASH_FOLLOW_LINES = 30;
const LOGCAT_TAGS = new Set([
  'AndroidRuntime',
  'ActivityManager',
  'ActivityTaskManager',
  'ReactNativeJS',
  'ReactNative',
  'DEBUG',
  'libc',
  'lowmemorykiller',
  'lmkd',
  'am_anr',
  'am_crash',
  'am_proc_start',
  'am_proc_died',
  'am_kill',
]);

const mask = (s: string): string => s.replace(/\d{6,}/g, (m) => `<${m.length} digits>`);
const out = (s: string): void => {
  for (const line of s.split('\n')) process.stdout.write(`${mask(line)}\n`);
};
const err = (s: string): void => {
  process.stderr.write(`${mask(s)}\n`);
};

// ---- arguments ---------------------------------------------------------------------------------------------
type Args = Record<
  'console' | 'logcat' | 'focus' | 'debug' | 'shots' | 'package' | 'guard',
  string | undefined
>;
function parseArgs(argv: string[]): Args | null {
  const a: Args = {
    console: undefined,
    logcat: undefined,
    focus: undefined,
    debug: undefined,
    shots: undefined,
    package: undefined,
    guard: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) return null;
    const name = k.slice(2);
    if (!(name in a) || i + 1 >= argv.length) return null;
    a[name as keyof Args] = argv[++i];
  }
  return a;
}

// Returns the exit code; the process ends on its own so queued stdout drains (a non-blocking pipe from the
// runner would otherwise lose the tail of the output, incl. the summary line, on process.exit).
function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args || !args.console || !args.package) {
    err(
      'usage: node scripts/ci/android-e2e-diag.ts --console <file> --logcat <file> --focus <file> --debug <dir> --shots <dir> --package <id> [--guard <file>]',
    );
    return 2;
  }
  const pkg = args.package;

  let consoleText: string;
  try {
    consoleText = fs.readFileSync(args.console, 'utf8');
  } catch (e) {
    err(`#44 diag: cannot read --console (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    return 1;
  }

  function readOptional(label: string, file: string | undefined): string | null {
    if (!file) {
      out(`${label}: not captured`);
      return null;
    }
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      out(`${label}: not captured`);
      return null;
    }
  }
  function dirOptional(label: string, dir: string | undefined): string | null {
    if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
    out(`${label}: not captured`);
    return null;
  }

  // ---- time helpers (seconds of the UTC day; windows may wrap midnight) ------------------------------------
  const tod = (h: string, m: string, s: string): number =>
    Number(h) * 3600 + Number(m) * 60 + Number(s);
  const mod = (n: number): number => ((n % DAY) + DAY) % DAY;
  function inWindow(t: number, start: number, end: number): boolean {
    return mod(t - start) <= mod(end - start);
  }

  // ---- console -------------------------------------------------------------------------------------------------
  type Flow = {
    name: string;
    result: 'passed' | 'failed';
    duration: string;
    seconds: number;
    end: number;
    message: string;
  };
  const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g; // eslint-disable-line no-control-regex
  const FLOW_RE =
    /^(\d{2}):(\d{2}):(\d{2})\s+.*?\[(Passed|Failed)\]\s+(\S.*?)\s+\(([^()]*)\)(?:\s+\((.*)\))?\s*$/;

  function parseDuration(d: string): number {
    let s = 0;
    const h = /(\d+)\s*h/.exec(d);
    const m = /(\d+)\s*m(?!s)/.exec(d);
    const sec = /(\d+(?:\.\d+)?)\s*s/.exec(d);
    if (h) s += Number(h[1]) * 3600;
    if (m) s += Number(m[1]) * 60;
    if (sec) s += Math.round(Number(sec[1]));
    return s;
  }

  const flows: Flow[] = [];
  for (const raw of consoleText.split('\n')) {
    const mt = FLOW_RE.exec(raw.replace(ANSI, '').trimEnd());
    if (!mt) continue;
    flows.push({
      name: mt[5],
      result: mt[4] === 'Passed' ? 'passed' : 'failed',
      duration: mt[6],
      seconds: parseDuration(mt[6]),
      end: tod(mt[1], mt[2], mt[3]),
      message: mt[7] ?? '',
    });
  }
  const isSignature = (f: Flow): boolean =>
    f.result === 'failed' && f.message.includes('phone-input');

  // ---- optional inputs -------------------------------------------------------------------------------------------
  const logcatText = readOptional('logcat', args.logcat);
  const focusText = readOptional('focus', args.focus);
  const debugDir = dirOptional('debug', args.debug);
  const shotsDir = dirOptional('shots', args.shots);
  const guardGiven = args.guard !== undefined;
  let guardText: string | null = null;
  if (guardGiven) {
    try {
      guardText = fs.readFileSync(args.guard as string, 'utf8');
    } catch {
      out('guard log not captured');
    }
  }

  // ---- guard log (issue #44 fix) ---------------------------------------------------------------------------------
  type GuardLine = { raw: string; t: number; kind: 'relaunch' | 'settle_timeout' };
  const GUARD_RE =
    /^#44 (relaunch|settle timeout) \d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z(?:\s|$)/;
  const guardLines: GuardLine[] = [];
  for (const raw of (guardText ?? '').split('\n')) {
    const mt = GUARD_RE.exec(raw.trimEnd());
    if (!mt) continue;
    if (mt[1] === 'relaunch' && !/ pid=\d+$/.test(raw.trimEnd())) continue;
    guardLines.push({
      raw: raw.trimEnd(),
      t: tod(mt[2], mt[3], mt[4]),
      kind: mt[1] === 'relaunch' ? 'relaunch' : 'settle_timeout',
    });
  }

  type LogLine = { raw: string; t: number | null; pid: string | null; tag: string | null };
  const LOG_RE =
    /^(?:\d{4}-\d{2}-\d{2}\s+)?(\d{2}):(\d{2}):(\d{2})\.\d+(?:\s+[+-]\d{4})?\s+(\d+)\s+(\d+)\s+[VDIWEFAS]\s+(.*?)\s*:\s?(.*)$/;
  const logLines: LogLine[] = (logcatText ?? '')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((raw) => {
      const mt = LOG_RE.exec(raw);
      return mt
        ? { raw, t: tod(mt[1], mt[2], mt[3]), pid: mt[4], tag: mt[6].trim() }
        : { raw, t: null, pid: null, tag: null };
    });
  const escPkg = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startProcRe = new RegExp(`Start proc (\\d+):${escPkg}(?:[/:\\s]|$)`);
  const appPids = new Set<string>();
  for (const l of logLines) {
    const mt = startProcRe.exec(l.raw);
    if (mt) appPids.add(mt[1]);
  }

  type FocusSample = { t: number; lines: string[] };
  const focusSamples: FocusSample[] = [];
  {
    let cur: FocusSample | null = null;
    for (const raw of (focusText ?? '').split('\n')) {
      const mt = /^==\s+\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})/.exec(raw);
      if (mt) {
        cur = { t: tod(mt[1], mt[2], mt[3]), lines: [raw] };
        focusSamples.push(cur);
      } else if (cur && raw.trim()) cur.lines.push(raw);
    }
  }

  // ---- hierarchy -----------------------------------------------------------------------------------------------
  function walkFiles(dir: string, acc: string[] = []): string[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkFiles(p, acc);
      else if (e.isFile()) acc.push(p);
    }
    return acc;
  }
  const allDebugFiles = debugDir ? walkFiles(debugDir) : [];
  // Maestro 2.x writes one folder per flow: <debug>/.maestro/tests/<run>/<flow name>/commands.json, with the failed
  // step's tree in screen-hierarchy/step-NNN-*.json and its screenshots next to it; older layouts use
  // commands-(<flow name>).json. Both are read.
  const debugFiles = allDebugFiles.filter((f) => /^commands(-.*)?\.json$/.test(path.basename(f)));
  const normName = (x: string): string => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  // Files inside the per-flow folder of `flow` (a path segment equal to the flow name, or equal after normalising).
  function flowFolderFiles(flow: string): { file: string; rel: string }[] {
    if (!debugDir) return [];
    const res: { file: string; rel: string }[] = [];
    for (const exactOnly of [true, false]) {
      for (const file of allDebugFiles) {
        const segs = path.relative(debugDir, file).split(path.sep);
        const i = segs
          .slice(0, -1)
          .findIndex((d) =>
            exactOnly ? d === flow : normName(d) !== '' && normName(d) === normName(flow),
          );
        if (i >= 0) res.push({ file, rel: segs.slice(i + 1).join('/') });
      }
      if (res.length > 0) break;
    }
    return res;
  }

  type Node = { attributes?: Record<string, unknown>; children?: Node[] };
  const LABELS = ['resource-id', 'text', 'accessibilityText', 'hintText'];
  function flatten(node: Node | undefined, depth: number, acc: string[]): void {
    if (!node || typeof node !== 'object') return;
    const a = node.attributes ?? {};
    const parts: string[] = [];
    for (const k of LABELS) {
      const v = a[k];
      if (typeof v === 'string' && v !== '') parts.push(`${k}=${JSON.stringify(v)}`);
    }
    if (parts.length > 0) {
      if (typeof a.bounds === 'string') parts.push(a.bounds);
      acc.push(`${'  '.repeat(Math.min(depth, 20))}${parts.join(' ')}`);
    }
    for (const c of node.children ?? []) flatten(c, depth + 1, acc);
  }

  const capped = (acc: string[]): string[] =>
    acc.length > MAX_HIERARCHY_LINES
      ? [...acc.slice(0, MAX_HIERARCHY_LINES), `… ${acc.length - MAX_HIERARCHY_LINES} more nodes`]
      : acc;

  function hierarchyFor(flow: string): string[] {
    const folder = flowFolderFiles(flow);
    const fromCommands = hierarchyFromCommands(flow, folder);
    if (fromCommands.length > 0) return fromCommands;
    // Per-flow layout: the last screen-hierarchy file (highest step number) is the failed step's tree.
    const trees = folder
      .filter((x) => x.rel.startsWith('screen-hierarchy/') && x.rel.endsWith('.json'))
      .sort((a, b) => a.rel.localeCompare(b.rel, 'en', { numeric: true }));
    for (const t of trees.reverse()) {
      let doc: unknown;
      try {
        doc = JSON.parse(fs.readFileSync(t.file, 'utf8'));
      } catch {
        continue;
      }
      const root = (
        Array.isArray(doc)
          ? { children: doc }
          : doc && typeof doc === 'object' && 'hierarchy' in doc
            ? (doc as { hierarchy: Node }).hierarchy
            : doc
      ) as Node;
      const acc: string[] = [];
      flatten(root, 0, acc);
      if (acc.length > 0) return [`(from ${t.rel})`, ...capped(acc)];
    }
    if (trees.length > 0) {
      let keys = 'unreadable';
      try {
        const doc: unknown = JSON.parse(fs.readFileSync(trees[0].file, 'utf8'));
        keys =
          doc && typeof doc === 'object' ? Object.keys(doc).slice(0, 20).join(',') : typeof doc;
      } catch {
        /* keep "unreadable" */
      }
      return [
        'no hierarchy recorded',
        `(${trees[0].rel} has no labelled node; top-level keys: ${keys})`,
      ];
    }
    return [];
  }

  function hierarchyFromCommands(flow: string, folder: { file: string; rel: string }[]): string[] {
    const inFolder = folder.filter((x) => x.rel === 'commands.json').map((x) => x.file);
    const exact = [
      ...inFolder,
      ...debugFiles.filter((f) => path.basename(f) === `commands-(${flow}).json`),
    ];
    // Fallbacks: name contained as is, then contained after dropping case and non-alphanumerics (Maestro may
    // sanitise the flow name in file names).
    const contained = debugFiles.filter(
      (f) => /^commands-/.test(path.basename(f)) && path.basename(f).includes(flow),
    );
    const files =
      exact.length > 0
        ? exact
        : contained.length > 0
          ? contained
          : normName(flow) === ''
            ? []
            : debugFiles.filter(
                (f) =>
                  /^commands-/.test(path.basename(f)) &&
                  normName(path.basename(f)).includes(normName(flow)),
              );
    for (const f of files) {
      let cmds: unknown;
      try {
        cmds = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        continue;
      }
      if (!Array.isArray(cmds)) continue;
      type Cmd = { metadata?: { status?: string; hierarchy?: Node } };
      const withH = (cmds as Cmd[]).filter((c) => c?.metadata?.hierarchy);
      const pick = withH.filter((c) => c.metadata?.status === 'FAILED').at(-1) ?? withH.at(-1);
      if (!pick) continue;
      const acc: string[] = [];
      flatten(pick.metadata?.hierarchy, 0, acc);
      if (acc.length === 0) continue;
      return capped(acc);
    }
    return [];
  }

  // ---- per failed flow -----------------------------------------------------------------------------------------
  const shotNames = shotsDir ? walkFiles(shotsDir).map((f) => path.basename(f)) : [];
  // Maestro also keeps its failure screenshots in its debug output (under --debug, not copied to --shots).
  const debugShotNames = allDebugFiles
    .filter((f) => f.endsWith('.png'))
    .map((f) => path.basename(f));

  for (const f of flows.filter((x) => x.result === 'failed')) {
    const start = mod(f.end - f.seconds - WINDOW_BEFORE_S);
    const end = mod(f.end + WINDOW_AFTER_S);
    out(`::group::#44 diag — failed — ${f.name}`);
    out(`message: ${f.message || '(none)'}`);
    out(`#44 signature (phone-input not visible): ${isSignature(f) ? 'yes' : 'no'}`);
    out(`duration: ${f.duration}`);

    out('-- hierarchy of the failed command');
    if (!debugDir) out('debug: not captured');
    else {
      const h = hierarchyFor(f.name);
      if (h.length > 0) out(h.join('\n'));
      else {
        out('no hierarchy recorded');
        const names = debugFiles.map((x) => path.basename(x));
        out(
          `commands files under --debug (${names.length}): ${names.slice(0, 40).join(', ') || 'none'}`,
        );
        if (names.length === 0 && debugDir) {
          // Where Maestro actually wrote its debug output (names only), so the next run shows the layout.
          const all = walkFiles(debugDir).map((x) => path.relative(debugDir, x));
          out(`files under --debug (${all.length}): ${all.slice(0, 40).join(', ') || 'none'}`);
        }
      }
    }

    out('-- focus samples in the window');
    if (focusText === null) out('focus: not captured');
    else {
      const s = focusSamples.filter((x) => inWindow(x.t, start, end));
      out(
        s.length > 0
          ? s.map((x) => x.lines.join('\n')).join('\n')
          : 'no focus sample in the window',
      );
    }

    out(
      `-- logcat in the window (app pid${appPids.size === 1 ? '' : 's'} ${[...appPids].join(',') || 'unknown'} or listed tags; last ${MAX_LOGCAT_LINES})`,
    );
    if (logcatText === null) out('logcat: not captured');
    else {
      const sel = logLines.filter(
        (l) =>
          l.t !== null &&
          inWindow(l.t, start, end) &&
          ((l.pid !== null && appPids.has(l.pid)) ||
            (l.tag !== null && LOGCAT_TAGS.has(l.tag)) ||
            /Application Not Responding|isn't responding/.test(l.raw)),
      );
      out(
        sel.length > 0
          ? sel
              .slice(-MAX_LOGCAT_LINES)
              .map((l) => l.raw)
              .join('\n')
          : 'no matching logcat line in the window',
      );
    }

    if (guardGiven) {
      out('-- guard lines in the window');
      if (guardText === null) out('guard log not captured');
      else {
        const g = guardLines.filter((x) => inWindow(x.t, start, end));
        out(g.length > 0 ? g.map((x) => x.raw).join('\n') : 'no guard line in the window');
      }
    }

    out('-- screenshots');
    if (!shotsDir) out('shots: not captured');
    else {
      const names = [
        ...[...shotNames, ...debugShotNames].filter((n) => n.includes(f.name)),
        ...flowFolderFiles(f.name)
          .filter((x) => x.rel.endsWith('.png'))
          .map((x) => `${f.name}/${x.rel}`),
      ];
      out(names.length > 0 ? names.join('\n') : 'no screenshot for this flow');
    }
    out('::endgroup::');
  }

  // ---- crash / ANR (whole stream, report-only) -----------------------------------------------------------------
  let crashAnr = 0;
  {
    const raws = logLines.map((l) => l.raw);
    const markers = [
      new RegExp(`am_(?:crash|anr).*${escPkg}`),
      new RegExp(`ANR in ${escPkg}`),
      new RegExp(`>>> ${escPkg} <<<`),
    ];
    const processRe = new RegExp(`Process: ${escPkg}(?:[,\\s]|$)`);
    let coveredUntil = -1;
    for (let i = 0; i < raws.length; i++) {
      if (i <= coveredUntil) continue;
      let hit = false;
      if (raws[i].includes('FATAL EXCEPTION')) {
        for (let j = i + 1; j <= Math.min(i + 3, raws.length - 1); j++)
          if (processRe.test(raws[j])) hit = true;
      } else if (markers.some((re) => re.test(raws[i]))) hit = true;
      if (!hit) continue;
      crashAnr++;
      const last = Math.min(i + CRASH_FOLLOW_LINES, raws.length - 1);
      out('::group::#44 diag — crash/ANR');
      out(raws.slice(i, last + 1).join('\n'));
      out('::endgroup::');
      out(`::warning title=App crash/ANR::${raws[i].replace(/[\r\n]/g, ' ')}`);
      coveredUntil = last;
    }
  }

  // ---- summary -------------------------------------------------------------------------------------------------
  const failed = flows.filter((f) => f.result === 'failed');
  const summary = `#44 summary: flows=${flows.length} failed=${failed.length} phone_input=${failed.filter(isSignature).length} crash_anr=${crashAnr}${
    guardGiven
      ? ` relaunch=${guardLines.filter((g) => g.kind === 'relaunch').length} settle_timeout=${guardLines.filter((g) => g.kind === 'settle_timeout').length}`
      : ''
  }`;
  out(summary);

  const stepSummary = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummary) {
    const cell = (s: string): string => s.replace(/\|/g, '\\|');
    const rows = flows.map(
      (f) =>
        `| ${cell(f.name)} | ${f.result} | ${cell(f.duration)} | ${f.result === 'failed' ? (isSignature(f) ? 'yes' : 'no') : '—'} |`,
    );
    const md = [
      summary,
      '',
      '| flow | result | duration | #44 signature |',
      '|---|---|---|---|',
      ...rows,
      '',
    ].join('\n');
    try {
      fs.appendFileSync(stepSummary, `${mask(md)}\n`);
    } catch {
      err('#44 diag: step summary not written');
    }
  }
  return 0;
}

process.exitCode = main();
