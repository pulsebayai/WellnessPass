// Turns JUnit XML files (junit-<suite>.xml) in a directory into a Markdown evidence summary.
// Usage: node scripts/regression-summary.ts <results-dir>
// Env: WP_ENV, GITHUB_SHA, WP_BASE_URL, WP_RUN_URL, WP_DATE (defaults to today, UTC)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

type Row = { suite: string; passed: number; failed: number; skipped: number };

const attr = (tag: string, name: string): number => {
  const m = tag.match(new RegExp(`\\b${name}="(\\d+)"`));
  return m ? Number(m[1]) : 0;
};

function parse(file: string): Row {
  const xml = readFileSync(file, 'utf8');
  const suites = [...xml.matchAll(/<testsuite\b[^>]*>/g)].map((m) => m[0]);
  let tests = 0, failed = 0, skipped = 0;
  for (const s of suites) {
    tests += attr(s, 'tests');
    failed += attr(s, 'failures') + attr(s, 'errors');
    skipped += attr(s, 'skipped');
  }
  const suite = path.basename(file).replace(/^junit-/, '').replace(/\.xml$/, '');
  return { suite, passed: Math.max(0, tests - failed - skipped), failed, skipped };
}

const dir = process.argv[2] ?? 'test-results';
const files = existsSync(dir)
  ? readdirSync(dir, { recursive: true })
      .map(String)
      .filter((f) => /(^|\/)junit-[^/]+\.xml$/.test(f))
      .sort()
      .map((f) => path.join(dir, f))
  : [];

const env = process.env;
const lines = [
  '## Wellness Pass test evidence',
  `- Environment: ${env.WP_ENV ?? 'local'}`,
  `- Commit: ${env.GITHUB_SHA ?? 'unknown'}`,
  `- Target URL: ${env.WP_BASE_URL ?? 'n/a'}`,
  `- Run: ${env.WP_RUN_URL ?? 'n/a'}`,
  `- Date: ${env.WP_DATE ?? new Date().toISOString().slice(0, 10)}`,
  '',
];

if (files.length === 0) {
  lines.push('No JUnit results found.');
} else {
  const rows = files.map(parse);
  const total = rows.reduce((a, r) => ({ suite: '**Total**', passed: a.passed + r.passed, failed: a.failed + r.failed, skipped: a.skipped + r.skipped }), { suite: '**Total**', passed: 0, failed: 0, skipped: 0 });
  lines.push('| Suite | Passed | Failed | Skipped |', '|---|---|---|---|');
  for (const r of [...rows, total]) lines.push(`| ${r.suite} | ${r.passed} | ${r.failed} | ${r.skipped} |`);
  lines.push('', `Result: ${total.failed > 0 ? 'FAILED' : 'PASSED'}`);
}
process.stdout.write(lines.join('\n') + '\n');
