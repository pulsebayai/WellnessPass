// 14 web-app S6 (batch W-SHIM; spec T4, §3, §3.4, §3.6, §6.1; plan Architect review I-1 W-1..W-6; rulings R2, R3).
// Tester-owned static and resolver checks over apps/mobile:
// (1) §6.1: non-test files in apps/mobile/src contain no HTML/eval sink.
// (2) `.web` export parity: every X.web.ts(x) has a native sibling X.ts(x) with the same export names (TypeScript
//     AST); the S6 set of `.web`/native files exists (non-vacuity).
// (3) `.web` files import no native-only module (expo-secure-store, NetInfo, expo-camera, expo-updates).
// (4) `_layout.tsx`: imports `installWebPlatform` from '../lib/webPlatform' and calls it once at module level right
//     after `initSentry();`; imports `WebShell` from '../components/web/WebShell' and wraps `<Stack>` in it;
//     nothing else of today's file is lost.
// (5) I-1 rules: no `Platform.OS` in non-test src/**; `IS_WEB` only in src/app/** (plus its definition in
//     lib/webCaps.*); none of autoComplete= / inputMode= / tabIndex= / onKeyDown= / onSubmitEditing= as a JSX
//     attribute in non-`.web` files under src/components/** and src/app/**; no source imports a `.web` file by path.
// (6) R3: `@react-native-community/netinfo` is imported only by src/lib/useOnline.ts; native useOnline.ts and
//     sentry.ts are byte-identical to main ea18c9f (spec §3: Android files unchanged).
// (7) R2: metro.config.js `resolver.resolveRequest` returns `{ type: 'empty' }` for (`expo-camera`, web) and
//     (`expo-camera/…`, web) without delegating, and delegates with the identical three arguments for everything
//     else (android/ios/null platform, `expo-camera-x`, `react`), to the upstream resolver when the default config
//     has one, else to `context.resolveRequest`; the file is today's plus exactly the spec §3.6 block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const mobile = path.join(root, 'apps', 'mobile');
const src = path.join(mobile, 'src');
const rel = (p: string) => path.relative(src, p).split(path.sep).join('/');
const read = (p: string) => fs.readFileSync(p, 'utf8');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const isTestPath = (r: string) =>
  /\.test\.tsx?$/.test(r) || r.startsWith('test-utils/') || r.includes('/test-utils/') || r.includes('__fixtures__/');
const allSrc = walk(src).filter((p) => /\.(ts|tsx|js|jsx)$/.test(p));
const sourceFiles = allSrc.filter((p) => !isTestPath(rel(p)));
const isWebFile = (r: string) => /\.web\.tsx?$/.test(r);

/** Comment-free text (keeps line structure), so a rule never fires on a comment. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

// ---------- (1) §6.1 sinks ----------
const SINKS: [string, RegExp][] = [
  ['dangerouslySetInnerHTML', /dangerouslySetInnerHTML/],
  ['innerHTML', /\binnerHTML\b/],
  ['outerHTML', /\bouterHTML\b/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['document.write', /\bdocument\s*\.\s*write(ln)?\s*\(/],
  ['eval(', /(?<![\w$.])eval\s*\(/],
  ['new Function(', /\bnew\s+Function\s*\(/],
];

test('§6.1: no HTML or eval sink in non-test apps/mobile/src files', () => {
  assert.ok(sourceFiles.length > 50, `too few source files scanned (${sourceFiles.length})`);
  const hits: string[] = [];
  for (const f of sourceFiles) {
    const text = stripComments(read(f));
    for (const [name, re] of SINKS) if (re.test(text)) hits.push(`${rel(f)}: ${name}`);
  }
  assert.deepEqual(hits, []);
});

// ---------- (2) export parity ----------
function exportNames(file: string): string[] {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Set<string>();
  const hasMod = (n: ts.Node, k: ts.SyntaxKind) => (ts.canHaveModifiers(n) ? ts.getModifiers(n) ?? [] : []).some((m) => m.kind === k);
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st)) {
      names.add('default');
      continue;
    }
    if (ts.isExportDeclaration(st)) {
      if (!st.exportClause) names.add(`* from ${(st.moduleSpecifier as ts.StringLiteral)?.text}`);
      else if (ts.isNamedExports(st.exportClause)) for (const e of st.exportClause.elements) names.add(e.name.text);
      else names.add(`* as ${st.exportClause.name.text}`);
      continue;
    }
    if (!hasMod(st, ts.SyntaxKind.ExportKeyword)) continue;
    if (hasMod(st, ts.SyntaxKind.DefaultKeyword)) {
      names.add('default');
      continue;
    }
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    } else if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) &&
      st.name
    ) {
      names.add(st.name.text);
    }
  }
  return [...names].sort();
}

const S6_WEB = [
  'lib/secureStorage.web.ts',
  'lib/useOnline.web.ts',
  'lib/sentry.web.ts',
  'lib/webPlatform.web.ts',
  'lib/webCaps.web.ts',
  'lib/webProps.web.ts',
  'components/web/NativeOnly.web.tsx',
  'components/web/WebShell.web.tsx',
  'app/scan.web.tsx',
];
const nativeSibling = (r: string) => r.replace(/\.web\.(tsx?)$/, '.$1');

test('S6 `.web` files and their native siblings exist (non-vacuity)', () => {
  const missing: string[] = [];
  for (const r of S6_WEB) {
    if (!fs.existsSync(path.join(src, r))) missing.push(r);
    if (!fs.existsSync(path.join(src, nativeSibling(r)))) missing.push(nativeSibling(r));
  }
  assert.deepEqual(missing, []);
});

test('`.web` export parity: every X.web.ts(x) exports exactly the names of its native X.ts(x)', () => {
  const webFiles = sourceFiles.filter((f) => isWebFile(rel(f)));
  assert.ok(webFiles.length >= S6_WEB.length, `expected ≥ ${S6_WEB.length} .web files, found ${webFiles.length}`);
  const problems: string[] = [];
  for (const f of webFiles) {
    const sib = path.join(src, nativeSibling(rel(f)));
    if (!fs.existsSync(sib)) {
      problems.push(`${rel(f)}: no native sibling ${rel(sib)}`);
      continue;
    }
    const a = exportNames(f);
    const b = exportNames(sib);
    if (a.length === 0) problems.push(`${rel(f)}: exports nothing`);
    if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${rel(f)} exports [${a}] but ${rel(sib)} exports [${b}]`);
  }
  assert.deepEqual(problems, []);
});

test('export names of the S6 shims match their contracts', () => {
  const want: Record<string, string[]> = {
    'lib/useOnline.web.ts': ['useOnline'],
    'lib/sentry.web.ts': ['Sentry', 'initSentry'],
    'lib/webCaps.web.ts': ['IS_WEB'],
    'lib/webProps.web.ts': ['webCheckboxProps', 'webHeadingProps', 'webHiddenProps', 'webInertProps', 'webRadioProps', 'webSheetProps', 'webSubmitProps', 'webTabProps', 'webTextInputProps'],
    'components/web/NativeOnly.web.tsx': ['NativeOnly'],
    'components/web/WebShell.web.tsx': ['WebShell'],
    'app/scan.web.tsx': ['default'],
  };
  for (const [r, names] of Object.entries(want)) {
    const f = path.join(src, r);
    assert.ok(fs.existsSync(f), `${r} missing`);
    assert.deepEqual(exportNames(f), [...names].sort(), r);
  }
  const wp = path.join(src, 'lib/webPlatform.web.ts');
  assert.ok(fs.existsSync(wp), 'lib/webPlatform.web.ts missing');
  assert.ok(exportNames(wp).includes('installWebPlatform'), 'webPlatform.web exports installWebPlatform');
});

// ---------- (3) no native-only imports in `.web` files ----------
const NATIVE_ONLY = ['expo-secure-store', '@react-native-community/netinfo', 'expo-camera', 'expo-updates'];
function importSpecifiers(file: string): string[] {
  const text = stripComments(read(file));
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)) out.push(m[1]!);
  return out;
}

test('`.web` files import no expo-secure-store, NetInfo, expo-camera or expo-updates', () => {
  const webFiles = sourceFiles.filter((f) => isWebFile(rel(f)));
  assert.ok(webFiles.length >= S6_WEB.length, `expected ≥ ${S6_WEB.length} .web files, found ${webFiles.length}`);
  const hits: string[] = [];
  for (const f of webFiles) {
    for (const s of importSpecifiers(f)) {
      if (NATIVE_ONLY.some((n) => s === n || s.startsWith(n + '/'))) hits.push(`${rel(f)} imports ${s}`);
    }
  }
  assert.deepEqual(hits, []);
});

// ---------- (4) _layout.tsx hook + wrap ----------
test('_layout.tsx: installWebPlatform imported from ../lib/webPlatform and called once, right after initSentry()', () => {
  const text = read(path.join(src, 'app', '_layout.tsx'));
  const code = stripComments(text);
  assert.match(code, /^import\s*\{\s*installWebPlatform\s*\}\s*from\s*['"]\.\.\/lib\/webPlatform['"];?\s*$/m);
  assert.equal((code.match(/\binstallWebPlatform\s*\(\s*\)/g) ?? []).length, 1, 'exactly one installWebPlatform() call');
  const lines = code.split('\n').map((l) => l.trimEnd());
  const sentryAt = lines.findIndex((l) => /^initSentry\(\);?$/.test(l));
  const hookAt = lines.findIndex((l) => /^installWebPlatform\(\);?$/.test(l));
  assert.ok(sentryAt >= 0, 'initSentry(); stays at module level');
  assert.ok(hookAt >= 0, 'installWebPlatform(); is a module-level statement');
  const between = lines.slice(Math.min(sentryAt, hookAt) + 1, Math.max(sentryAt, hookAt)).filter((l) => l.trim() !== '');
  assert.deepEqual(between, [], 'installWebPlatform(); sits next to initSentry();');
  const fnAt = lines.findIndex((l) => /^function RootLayout\b/.test(l));
  assert.ok(fnAt > hookAt, 'the call runs at module load, before RootLayout is defined');
});

test('_layout.tsx: <Stack> wrapped in <WebShell> from ../components/web/WebShell; today\'s parts kept', () => {
  const code = stripComments(read(path.join(src, 'app', '_layout.tsx')));
  assert.match(code, /^import\s*\{\s*WebShell\s*\}\s*from\s*['"]\.\.\/components\/web\/WebShell['"];?\s*$/m);
  const open = code.indexOf('<WebShell>');
  const stack = code.indexOf('<Stack screenOptions={{ headerShown: false }} />');
  const close = code.indexOf('</WebShell>');
  assert.ok(open >= 0 && close >= 0, '<WebShell> … </WebShell> present');
  assert.ok(stack > open && stack < close, '<Stack …/> sits inside <WebShell>');
  assert.equal((code.match(/<WebShell>/g) ?? []).length, 1);
  assert.equal((code.match(/<Stack\b/g) ?? []).length, 1);
  assert.match(code, /<StatusBar style="dark" \/>/);
  assert.match(code, /^import\s*\{\s*initSentry,\s*Sentry\s*\}\s*from\s*['"]\.\.\/lib\/sentry['"];?\s*$/m);
  assert.match(code, /^export default Sentry\.wrap\(RootLayout\);?\s*$/m);
});

// ---------- (5) I-1 rules ----------
test('I-1 W-3: no Platform.OS in non-test apps/mobile/src files', () => {
  const hits = sourceFiles.filter((f) => /\bPlatform\s*\.\s*OS\b/.test(stripComments(read(f)))).map(rel);
  assert.deepEqual(hits, []);
});

test('I-1 W-3: IS_WEB is read only in src/app/** route files (and defined only in lib/webCaps.*)', () => {
  const hits: string[] = [];
  for (const f of sourceFiles) {
    const r = rel(f);
    if (r === 'lib/webCaps.ts' || r === 'lib/webCaps.web.ts') continue;
    if (r.startsWith('app/')) continue;
    if (/\bIS_WEB\b/.test(stripComments(read(f)))) hits.push(r);
  }
  assert.deepEqual(hits, []);
});

const WEB_ONLY_PROPS = ['autoComplete', 'inputMode', 'tabIndex', 'onKeyDown', 'onSubmitEditing'];
test('I-1 W-2: no web-only prop written inline as a JSX attribute in non-.web components/** and app/** files', () => {
  const hits: string[] = [];
  for (const f of sourceFiles) {
    const r = rel(f);
    if (!(r.startsWith('components/') || r.startsWith('app/')) || isWebFile(r)) continue;
    const code = stripComments(read(f));
    for (const p of WEB_ONLY_PROPS) if (new RegExp(`(?<![\\w$.])${p}\\s*=`).test(code)) hits.push(`${r}: ${p}=`);
  }
  assert.deepEqual(hits, []);
});

test('no source file imports a `.web` module by explicit path (Metro picks the sibling per platform)', () => {
  const hits: string[] = [];
  for (const f of sourceFiles) for (const s of importSpecifiers(f)) if (/\.web(\.tsx?)?$/.test(s)) hits.push(`${rel(f)} imports ${s}`);
  assert.deepEqual(hits, []);
});

// ---------- (6) NetInfo only in useOnline.ts; native files byte-identical ----------
test('R3: @react-native-community/netinfo is imported only by src/lib/useOnline.ts', () => {
  const importers = sourceFiles
    .filter((f) => importSpecifiers(f).some((s) => s === '@react-native-community/netinfo' || s.startsWith('@react-native-community/netinfo/')))
    .map(rel);
  assert.deepEqual(importers, ['lib/useOnline.ts']);
});

// Pinned from main ea18c9f (spec §3: Android source files stay byte-identical; §3.4 and §3.7 add `.web` siblings).
const NATIVE_PINS: Record<string, string> = {
  'lib/useOnline.ts': 'f3faa230b9b9b970dbaffb8728e5cd95849af836314919626cad60bfb9af03c9',
  'lib/sentry.ts': 'fff006a0c549f8bb8a6dc2c804d7f9179eb0800b723a733bfb6527a0d5e85371',
  'app/scan.tsx': '1cc89b6299e58a91089927b7d5e1182f424d0299e79993a35dcb937a452afa45',
};
test('native useOnline.ts, sentry.ts and app/scan.tsx are byte-identical to main', () => {
  for (const [r, sha] of Object.entries(NATIVE_PINS)) {
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(src, r))).digest('hex'), sha, r);
  }
});

// ---------- (7) R2 metro resolver ----------
const METRO = path.join(mobile, 'metro.config.js');
const mreq = createRequire(METRO);
type Resolved = unknown;
type Ctx = { resolveRequest: (c: Ctx, m: string, p: string | null) => Resolved; [k: string]: unknown };
type Resolver = (c: Ctx, m: string, p: string | null) => Resolved;
type Call = { args: unknown[] };

function spy(ret: unknown): ((...a: unknown[]) => unknown) & { calls: Call[] } {
  const calls: Call[] = [];
  const f = (...args: unknown[]) => {
    calls.push({ args });
    return ret;
  };
  return Object.assign(f, { calls });
}

/** Loads metro.config.js fresh (EXPO_PUBLIC_WP_SCAN_HOOK unset); `upstream` replaces the default config's resolver. */
function loadMetro(upstream?: Resolver): { resolver: { resolveRequest: unknown; blockList: unknown } } {
  const saved = process.env.EXPO_PUBLIC_WP_SCAN_HOOK;
  delete process.env.EXPO_PUBLIC_WP_SCAN_HOOK;
  const expoMetroPath = mreq.resolve('expo/metro-config');
  const savedCache = mreq.cache[expoMetroPath];
  try {
    delete mreq.cache[METRO];
    if (upstream) {
      const real = mreq('expo/metro-config') as { getDefaultConfig: (d: string) => { resolver: Record<string, unknown> } };
      const wrapped = {
        ...real,
        getDefaultConfig: (d: string) => {
          const c = real.getDefaultConfig(d);
          c.resolver.resolveRequest = upstream;
          return c;
        },
      };
      mreq.cache[expoMetroPath] = { id: expoMetroPath, filename: expoMetroPath, loaded: true, exports: wrapped } as never;
    }
    return mreq(METRO) as { resolver: { resolveRequest: unknown; blockList: unknown } };
  } finally {
    delete mreq.cache[METRO];
    if (upstream) {
      if (savedCache) mreq.cache[expoMetroPath] = savedCache;
      else delete mreq.cache[expoMetroPath];
    }
    if (saved === undefined) delete process.env.EXPO_PUBLIC_WP_SCAN_HOOK;
    else process.env.EXPO_PUBLIC_WP_SCAN_HOOK = saved;
  }
}

function resolverOf(upstream?: Resolver): Resolver {
  const c = loadMetro(upstream);
  assert.equal(typeof c.resolver.resolveRequest, 'function', 'metro.config.js sets resolver.resolveRequest (R2 block)');
  return c.resolver.resolveRequest as Resolver;
}

const EMPTY_CASES: [string, string][] = [
  ['expo-camera', 'web'],
  ['expo-camera/build/Camera', 'web'],
  ['expo-camera/x', 'web'],
];
const DELEGATE_CASES: [string, string | null][] = [
  ['expo-camera', 'android'],
  ['expo-camera/x', 'android'],
  ['expo-camera', 'ios'],
  ['expo-camera', null],
  ['expo-camera-x', 'web'],
  ['./expo-camera', 'web'],
  ['react', 'web'],
  ['react', 'android'],
];

test('R2: web + expo-camera (and expo-camera/…) resolve to { type: "empty" } without delegating', () => {
  const resolve = resolverOf();
  for (const [m, p] of EMPTY_CASES) {
    const ctxResolve = spy({ type: 'sourceFile', filePath: '/x' });
    const ctx: Ctx = { resolveRequest: ctxResolve as never };
    assert.deepStrictEqual(resolve(ctx, m, p), { type: 'empty' }, `${m} on ${p}`);
    assert.equal(ctxResolve.calls.length, 0, `${m} on ${p} must not delegate`);
  }
});

test('R2: every other request delegates to context.resolveRequest with the identical three arguments', () => {
  const resolve = resolverOf();
  for (const [m, p] of DELEGATE_CASES) {
    const sentinel = { type: 'sourceFile', filePath: `/resolved/${m}/${p}` };
    const ctxResolve = spy(sentinel);
    const ctx: Ctx = { resolveRequest: ctxResolve as never, marker: 'ctx' };
    const out = resolve(ctx, m, p);
    assert.equal(out, sentinel, `${m} on ${p}: returns the delegate's result`);
    assert.equal(ctxResolve.calls.length, 1, `${m} on ${p}: delegated once`);
    const args = ctxResolve.calls[0]!.args;
    assert.equal(args.length, 3);
    assert.equal(args[0], ctx);
    assert.equal(args[1], m);
    assert.equal(args[2], p);
  }
});

test('R2: with an upstream resolver in the default config, other requests go to it (identical args), not to context', () => {
  const upstream = spy({ type: 'sourceFile', filePath: '/upstream' });
  const resolve = resolverOf(upstream as never);
  for (const [m, p] of DELEGATE_CASES) {
    const before = upstream.calls.length;
    const ctxResolve = spy({ type: 'sourceFile', filePath: '/ctx' });
    const ctx: Ctx = { resolveRequest: ctxResolve as never };
    assert.deepStrictEqual(resolve(ctx, m, p), { type: 'sourceFile', filePath: '/upstream' }, `${m} on ${p}`);
    assert.equal(upstream.calls.length, before + 1);
    const args = upstream.calls[before]!.args;
    assert.equal(args.length, 3);
    assert.equal(args[0], ctx);
    assert.equal(args[1], m);
    assert.equal(args[2], p);
    assert.equal(ctxResolve.calls.length, 0);
  }
  for (const [m, p] of EMPTY_CASES) {
    const before = upstream.calls.length;
    assert.deepStrictEqual(resolve({ resolveRequest: spy(null) as never }, m, p), { type: 'empty' });
    assert.equal(upstream.calls.length, before, `${m} on ${p} must not reach the upstream resolver`);
  }
});

test('R2: the blockList still drops e2e-scan.tsx when EXPO_PUBLIC_WP_SCAN_HOOK is unset (unchanged)', () => {
  const c = loadMetro();
  const list = ([] as unknown[]).concat(c.resolver.blockList ?? []) as RegExp[];
  const target = path.resolve(mobile, 'src/app/e2e-scan.tsx');
  assert.ok(list.some((re) => re instanceof RegExp && re.test(target)), 'e2e-scan.tsx is blocked');
});

// Spec §3.6 block (ruling R2), compared line by line with trailing spaces trimmed.
const R2_BLOCK = `// 14 A1 (R2): expo-camera never enters a web bundle. Web only; every other platform resolves exactly as before.
const upstreamResolveRequest = c.resolver.resolveRequest;
c.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && (moduleName === 'expo-camera' || moduleName.startsWith('expo-camera/'))) {
    return { type: 'empty' };
  }
  return upstreamResolveRequest
    ? upstreamResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};`;
// sha256 of main ea18c9f metro.config.js after the same normalisation (lines trimEnd, ≥ 3 newlines → 2, trim + '\n').
const METRO_MAIN_NORM_SHA = '95ea0f64f5eea2d062e8a1d5e852e04b564672bd7b8d44b4a5debac5ee495624';
const normText = (s: string) => s.split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';

test('R2: metro.config.js = main + exactly the spec §3.6 block, after the blockList block and before module.exports', () => {
  const text = normText(read(METRO));
  const block = normText(R2_BLOCK).trimEnd();
  const at = text.indexOf(block);
  assert.ok(at >= 0, 'the spec §3.6 resolver block is present verbatim');
  assert.equal(text.indexOf(block, at + 1), -1, 'the block appears once');
  const blockListAt = text.indexOf('c.resolver.blockList = [');
  const exportsAt = text.indexOf('module.exports = c;');
  assert.ok(blockListAt >= 0 && blockListAt < at, 'after the blockList block');
  assert.ok(exportsAt > at, 'before module.exports');
  const without = normText(text.slice(0, at) + text.slice(at + block.length));
  assert.equal(createHash('sha256').update(without).digest('hex'), METRO_MAIN_NORM_SHA, 'nothing else in metro.config.js changed');
});

// ---------- (8) 14 S11 rulings R10/R12 (spec §3.12, T10 "S11 rulings tests") ----------
// (a) `role`/`aria-*` values for web reach native files only through `webProps` spreads: no `aria-level=` or
//     `aria-hidden=` written inline in non-`.web` components/** and app/** files (RN 0.88 honours `aria-hidden` on
//     Android). A list of its own; WEB_ONLY_PROPS above is unchanged.
const WEB_ONLY_ARIA = ['aria-level', 'aria-hidden'];
test('R10/R12: no aria-level= or aria-hidden= written inline in non-.web components/** and app/** files', () => {
  const hits: string[] = [];
  for (const f of sourceFiles) {
    const r = rel(f);
    if (!(r.startsWith('components/') || r.startsWith('app/')) || isWebFile(r)) continue;
    const code = stripComments(read(f));
    for (const p of WEB_ONLY_ARIA) if (new RegExp(`(?<![\\w$.-])${p}\\s*=`).test(code)) hits.push(`${r}: ${p}=`);
  }
  assert.deepEqual(hits, []);
});

// (b) R12: in each listed file, every JSX opening element that carries `accessibilityElementsHidden` also spreads
//     `webHiddenProps()` in the same opening tag (TypeScript AST, per element). S12 and 14-B append their files.
const R12_FILES = [
  'components/SignInScreen.tsx',
  'components/SetPinScreen.tsx',
  'components/MemberWallet.tsx',
  'components/StatusBadge.tsx',
  'components/OfflineBanner.tsx',
  'components/ErrorLine.tsx',
  'components/ActiveVisitRow.tsx',
  'components/OrderStatePill.tsx',
  'components/CenterSwitcher.tsx',
  'components/VisitStatusScreen.tsx',
  // 14 S12 (spec §3.12 "later steps": the check-in screens reached on web; BottomSheet is not in the member flow)
  'components/checkin/ConfirmCenterScreen.tsx',
  'components/checkin/CheckInBlocked.tsx',
  'components/checkin/OrderScreen.tsx',
  'components/ChoiceTile.tsx',
  // 14-B B2 (ruling R24: files with a static `accessibilityElementsHidden`; QueueScreen is NOT listed: its only such
  // attributes are the two list containers' `={!visible}`, which R-INERT below covers)
  'components/StaffCenterChooser.tsx',
  'components/queue/QueueOrderCard.tsx',
  'components/queue/TakeOverSheet.tsx',
  'components/queue/GuestVisitSheet.tsx',
  'components/ConnectionStatusLine.tsx',
  'components/HomeScreen.tsx',
  // 14-B B3 (plan-14B B3 row: CancelSheet R12 l.295, l.312 at BASE_14B; the request path is untouched)
  'components/queue/CancelSheet.tsx',
];

type HiddenSite = { line: number; spread: boolean };
function hiddenSites(file: string): HiddenSite[] {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: HiddenSite[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const props = n.attributes.properties;
      const hidden = props.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'accessibilityElementsHidden');
      if (hidden) {
        const spread = props.some(
          (p) =>
            ts.isJsxSpreadAttribute(p) &&
            ts.isCallExpression(p.expression) &&
            ts.isIdentifier(p.expression.expression) &&
            p.expression.expression.text === 'webHiddenProps' &&
            p.expression.arguments.length === 0,
        );
        out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, spread });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

test('R12: every accessibilityElementsHidden element in the R12 files also spreads {...webHiddenProps()}', () => {
  const missing: string[] = [];
  let sites = 0;
  for (const r of R12_FILES) {
    const f = path.join(src, r);
    assert.ok(fs.existsSync(f), `${r} missing`);
    const found = hiddenSites(f);
    assert.ok(found.length > 0, `${r}: no accessibilityElementsHidden element (list out of date)`);
    sites += found.length;
    for (const s of found) if (!s.spread) missing.push(`${r}:${s.line}`);
  }
  assert.ok(sites >= R12_FILES.length, 'non-vacuity: hidden glyph sites found');
  assert.deepEqual(missing, []);
});

test('R12: each R12 file imports webHiddenProps from the webProps module (one source, W-2)', () => {
  const bad: string[] = [];
  for (const r of R12_FILES) {
    const code = stripComments(read(path.join(src, r)));
    if (!/import\s*\{[^}]*\bwebHiddenProps\b[^}]*\}\s*from\s*['"](\.\.\/lib|\.\.\/\.\.\/lib|\.)\/webProps['"]/.test(code)) bad.push(r);
  }
  assert.deepEqual(bad, []);
});

// ---------- (9) 14-B B2 rulings R19/R21/R23/R24 (plan-14B "Architect rulings R18–R30"; spec §3.12) ----------
// Appended by the 14-B tester; the cases above are unchanged except the approved aligned edit of the S6 export list
// (l.154: + webInertProps, webTabProps; owner default, standing instruction 22 Dec 23:09, R19/R23).

// (a) R24 new rule R12B: in each listed file, every JSX opening element whose `importantForAccessibility` is the STRING
//     LITERAL "no" also spreads `webHiddenProps()` in the same opening tag (expressions such as
//     `{visible ? 'auto' : 'no-hide-descendants'}` and the literal "no-hide-descendants" are not matched). An element
//     that is in both R12 and R12B carries one spread. B3 appends NotServedScreen.
const R12B_FILES = [
  'components/queue/QueueScreen.tsx',
  'components/StaffCenterChooser.tsx',
  'components/queue/QueueOrderCard.tsx',
  'components/queue/GuestTag.tsx',
  // 14-B B3 (plan-14B B3 row: NotServedScreen R12B l.210, l.297, l.332, l.352 at BASE_14B)
  'components/queue/NotServedScreen.tsx',
];

type NoSite = { line: number; spreads: number; wrapsFocusable: boolean };
function isWebHiddenSpread(p: ts.JsxAttributeLike): boolean {
  return (
    ts.isJsxSpreadAttribute(p) &&
    ts.isCallExpression(p.expression) &&
    ts.isIdentifier(p.expression.expression) &&
    p.expression.expression.text === 'webHiddenProps' &&
    p.expression.arguments.length === 0
  );
}
function stringLiteralValue(p: ts.JsxAttribute): string | null {
  const init = p.initializer;
  if (!init) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression)) return init.expression.text;
  return null;
}
function importantNoSites(file: string): NoSite[] {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: NoSite[] = [];
  const focusable = (n: ts.Node): boolean => {
    let found = false;
    const walkInner = (m: ts.Node) => {
      if ((ts.isJsxOpeningElement(m) || ts.isJsxSelfClosingElement(m)) && /^(Pressable|TextInput|TouchableOpacity|Button)$/.test(m.tagName.getText(sf))) found = true;
      if (!found) ts.forEachChild(m, walkInner);
    };
    ts.forEachChild(n, walkInner);
    return found;
  };
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const props = n.attributes.properties;
      const no = props.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'importantForAccessibility' && stringLiteralValue(p) === 'no');
      if (no) {
        const owner = ts.isJsxOpeningElement(n) ? n.parent : n;
        out.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
          spreads: props.filter(isWebHiddenSpread).length,
          wrapsFocusable: ts.isJsxElement(owner) ? focusable(owner) : false,
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

test('R12B (R24): every importantForAccessibility="no" element in the R12B files spreads {...webHiddenProps()} exactly once', () => {
  const missing: string[] = [];
  let sites = 0;
  for (const r of R12B_FILES) {
    const f = path.join(src, r);
    assert.ok(fs.existsSync(f), `${r} missing`);
    const found = importantNoSites(f);
    assert.ok(found.length > 0, `${r}: no importantForAccessibility="no" element (list out of date)`);
    sites += found.length;
    for (const s of found) if (s.spreads !== 1) missing.push(`${r}:${s.line} (${s.spreads} webHiddenProps spreads)`);
  }
  assert.ok(sites >= R12B_FILES.length, 'non-vacuity: R12B glyph sites found');
  assert.deepEqual(missing, []);
});

test('R12B (R24 guard): no importantForAccessibility="no" site in the R12B files wraps a focusable element', () => {
  const bad: string[] = [];
  for (const r of R12B_FILES) for (const s of importantNoSites(path.join(src, r))) if (s.wrapsFocusable) bad.push(`${r}:${s.line}`);
  assert.deepEqual(bad, [], 'an aria-hidden subtree with a Pressable/TextInput → Blocked - needs architect (R24)');
});

test('R12B: each R12B file imports webHiddenProps from the webProps module (one source, W-2)', () => {
  const bad: string[] = [];
  for (const r of R12B_FILES) {
    const code = stripComments(read(path.join(src, r)));
    if (!/import\s*\{[^}]*\bwebHiddenProps\b[^}]*\}\s*from\s*['"](\.\.\/lib|\.\.\/\.\.\/lib|\.)\/webProps['"]/.test(code)) bad.push(r);
  }
  assert.deepEqual(bad, []);
});

// (b) R23 + R24 new rule R-INERT: in QueueScreen.tsx every JSX opening element with a NON-literal
//     `accessibilityElementsHidden={<expr>}` also spreads `webInertProps(<expr>)` with the same expression text (the
//     hidden counter lists, `!visible`); ≥ 2 sites (the tea/shake list and the Post-serve list); never webHiddenProps
//     there (that would hide the visible list too, R24).
type InertSite = { line: number; expr: string; inertArgs: string[]; hiddenSpread: boolean };
function inertSites(file: string): InertSite[] {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: InertSite[] = [];
  const norm = (t: string) => t.replace(/\s+/g, '');
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const props = n.attributes.properties;
      for (const p of props) {
        if (!ts.isJsxAttribute(p) || p.name.getText(sf) !== 'accessibilityElementsHidden') continue;
        const init = p.initializer;
        if (!init || !ts.isJsxExpression(init) || !init.expression) continue; // bare attribute = static true
        const e = init.expression;
        if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) continue; // literal
        const inertArgs = props
          .filter(
            (q): q is ts.JsxSpreadAttribute =>
              ts.isJsxSpreadAttribute(q) &&
              ts.isCallExpression(q.expression) &&
              ts.isIdentifier(q.expression.expression) &&
              q.expression.expression.text === 'webInertProps',
          )
          .map((q) => norm((q.expression as ts.CallExpression).arguments.map((a) => a.getText(sf)).join(',')));
        out.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
          expr: norm(e.getText(sf)),
          inertArgs,
          hiddenSpread: props.some(isWebHiddenSpread),
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

test('R-INERT (R23/R24): each conditional accessibilityElementsHidden in QueueScreen.tsx spreads webInertProps(<same expr>) once', () => {
  const r = 'components/queue/QueueScreen.tsx';
  const found = inertSites(path.join(src, r));
  assert.ok(found.length >= 2, `non-vacuity: ≥ 2 conditional hidden list containers (found ${found.length})`);
  const bad: string[] = [];
  for (const s of found) {
    if (s.inertArgs.length !== 1 || s.inertArgs[0] !== s.expr) bad.push(`${r}:${s.line} accessibilityElementsHidden={${s.expr}} but webInertProps(${s.inertArgs.join(' | ') || '—'})`);
    if (s.hiddenSpread) bad.push(`${r}:${s.line} spreads webHiddenProps on a list container (would hide the visible list)`);
  }
  assert.deepEqual(bad, []);
});

test('R-INERT: QueueScreen.tsx imports webInertProps from ../../lib/webProps', () => {
  const code = stripComments(read(path.join(src, 'components/queue/QueueScreen.tsx')));
  assert.match(code, /import\s*\{[^}]*\bwebInertProps\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/lib\/webProps['"]/);
});

// (c) R19/R23: `aria-selected` and `inert` reach native files only through the webProps spreads: neither is written
//     inline as a JSX attribute in non-`.web` components/** and app/** files. A list of its own; WEB_ONLY_PROPS and
//     WEB_ONLY_ARIA above are unchanged.
const WEB_ONLY_14B = ['aria-selected', 'inert'];
test('R19/R23: no aria-selected= or inert= written inline in non-.web components/** and app/** files', () => {
  const hits: string[] = [];
  for (const f of sourceFiles) {
    const r = rel(f);
    if (!(r.startsWith('components/') || r.startsWith('app/')) || isWebFile(r)) continue;
    const code = stripComments(read(f));
    for (const p of WEB_ONLY_14B) if (new RegExp(`(?<![\\w$.-])${p}\\s*=`).test(code)) hits.push(`${r}: ${p}=`);
  }
  assert.deepEqual(hits, []);
});

// (d) R21: the Queue's web-only second header row pair exists with the one export (the generic `.web` parity test
//     above then pins native = web names); R19 the tab bar takes its keyboard from webTabProps.
test('R21: components/web/WebQueueBar.tsx and .web.tsx exist and export exactly WebQueueBar', () => {
  for (const r of ['components/web/WebQueueBar.tsx', 'components/web/WebQueueBar.web.tsx']) {
    const f = path.join(src, r);
    assert.ok(fs.existsSync(f), `${r} missing`);
    assert.deepEqual(exportNames(f), ['WebQueueBar'], r);
  }
});

test('R19: CounterTabBar.tsx spreads {...webTabProps(…)} on its tab Pressable, imported from ../../lib/webProps', () => {
  const r = 'components/queue/CounterTabBar.tsx';
  const code = stripComments(read(path.join(src, r)));
  assert.match(code, /import\s*\{[^}]*\bwebTabProps\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/lib\/webProps['"]/);
  const sf = ts.createSourceFile(r, read(path.join(src, r)), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let onPressable = 0;
  const visit = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText(sf) === 'Pressable') {
      if (n.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p) && ts.isCallExpression(p.expression) && p.expression.expression.getText(sf) === 'webTabProps')) onPressable += 1;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.equal(onPressable, 1, 'exactly one Pressable (the local Tab) spreads webTabProps');
});
