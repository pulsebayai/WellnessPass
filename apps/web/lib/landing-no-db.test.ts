// 04 step A14 (AC-19, UX-AC-26; spec UX §10, Test strategy §1 row 19; plan batch W1): the `/c/<slug>` landing reads
// nothing. Static check of apps/web/app/c/[slug]/page.tsx and of every local module it imports (one level): no Supabase
// client, no server data helper, no cookies()/headers() read, no fetch. A missing page fails (ENOENT), so this cannot
// pass before the page exists. The rendered behaviour (200 for every valid slug, identical body, 404 for a bad one)
// is proven by e2e/checkin-landing.spec.ts.
// Red at the test commit: ENOENT for app/c/[slug]/page.tsx.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = path.join(webRoot, 'app', 'c', '[slug]', 'page.tsx');

/** Module specifiers imported (static or dynamic) by a source file. */
function importsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g)) out.push(m[1] ?? '');
  for (const m of src.matchAll(/import\s*['"]([^'"]+)['"]/g)) out.push(m[1] ?? '');
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1] ?? '');
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1] ?? '');
  return out;
}

/** Resolves a local specifier ('./x', '../x', '@/x') to an existing source file of apps/web, else null. */
function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(webRoot, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Comments stripped, so a comment that mentions cookies() cannot fail the check, and a commented import cannot pass it. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const FORBIDDEN_MODULES = [/^@supabase\//, /supabase/i, /^next\/headers$/, /^@sentry\//];
const FORBIDDEN_CALLS: Array<[RegExp, string]> = [
  [/\bcookies\s*\(/, 'cookies()'],
  [/\bheaders\s*\(/, 'headers()'],
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bcreateClient\s*\(|\bcreateServerClient\s*\(|\bcreateBrowserClient\s*\(/, 'a Supabase client'],
  [/\.from\s*\(\s*['"]|\.rpc\s*\(/, 'a database query'],
  [/process\.env\b(?!\.NEXT_PUBLIC_WP_WEB_APP_URL\b)/, 'an environment read (only NEXT_PUBLIC_WP_WEB_APP_URL is allowed, 14 L-1 #1)'],
];

describe('landing /c/[slug] reads no data (AC-19)', () => {
  it('no Supabase client import, no cookies()/headers() read', () => {
    const page = fs.readFileSync(PAGE, 'utf8'); // ENOENT until the page exists
    const files: Array<[string, string]> = [[PAGE, page]];
    for (const spec of importsOf(page)) {
      const local = resolveLocal(spec, PAGE);
      if (local) files.push([local, fs.readFileSync(local, 'utf8')]);
    }
    for (const [file, src] of files) {
      const rel = path.relative(webRoot, file);
      for (const spec of importsOf(src)) {
        for (const bad of FORBIDDEN_MODULES) expect(bad.test(spec), `${rel} imports ${spec}`).toBe(false);
      }
      const body = code(src);
      for (const [re, what] of FORBIDDEN_CALLS) expect(re.test(body), `${rel} uses ${what}`).toBe(false);
    }
  });
});
