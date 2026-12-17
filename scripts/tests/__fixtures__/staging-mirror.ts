// maint pre-staging S1 (plan §2.3): a throw-away mirror of the repo's scripts/ directory whose copy of
// assert-dev-ref.sh lists a fake staging ref in STAGING_REFS, so the guard callers can be run against a staging-like
// target without touching the real allow-list.
// Layout (mkdtemp): <tmp>/scripts/ holds REAL COPIES of assert-dev-ref.sh (STAGING_REFS sed-replaced) and of the
// three guard callers (seed-fixtures.ts, bootstrap-platform-admin.ts, seed-center-menu.ts), because each finds the
// guard next to itself (`path.dirname(import.meta.url)`); every other scripts/ entry is a symlink. <tmp>/packages,
// <tmp>/node_modules and <tmp>/package.json are symlinks to the repo root, so `../packages/…` and bare imports resolve.
// The real scripts/assert-dev-ref.sh must have exactly one `STAGING_REFS="…"` line; otherwise this throws (that is the
// expected red reason before S2).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Fake 20-char ref, never a real project. */
export const FAKE_STAGING_REF = 'stagingfaketestref01';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const COPIED = new Set(['assert-dev-ref.sh', 'seed-fixtures.ts', 'bootstrap-platform-admin.ts', 'seed-center-menu.ts']);

export type StagingMirror = { dir: string; scripts: string; cleanup: () => void };

export function makeStagingMirror(): StagingMirror {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-staging-mirror-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const scripts = path.join(dir, 'scripts');
    fs.mkdirSync(scripts);
    for (const name of ['packages', 'node_modules', 'package.json']) fs.symlinkSync(path.join(root, name), path.join(dir, name));
    for (const name of fs.readdirSync(path.join(root, 'scripts'))) {
      const src = path.join(root, 'scripts', name);
      if (COPIED.has(name)) fs.copyFileSync(src, path.join(scripts, name));
      else fs.symlinkSync(src, path.join(scripts, name));
    }
    const guard = path.join(scripts, 'assert-dev-ref.sh');
    const text = fs.readFileSync(guard, 'utf8');
    const lines = text.split('\n').filter((l) => /^\s*STAGING_REFS=/.test(l));
    if (lines.length !== 1 || !/^STAGING_REFS="[a-z0-9]*"$/.test(lines[0]!)) {
      throw new Error(`scripts/assert-dev-ref.sh: want exactly one STAGING_REFS="…" line, found ${lines.length}`);
    }
    fs.writeFileSync(guard, text.replace(/^STAGING_REFS="[a-z0-9]*"$/m, `STAGING_REFS="${FAKE_STAGING_REF}"`));
    return { dir, scripts, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}
