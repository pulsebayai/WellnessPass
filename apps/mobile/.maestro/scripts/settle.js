// Issue #44 fix (sdlc/product/references/issue-44-fix-design.md, owner approved 8 Dec) — Maestro runScript helper
// (test-only). Runs between `- clearState` and `- launchApp` in every flow: asks the run script's loopback helper
// (scripts/ci/android-e2e-guard.ts) to wait until the cleared package has no task in recents and no pid, so the
// async task removal of `pm clear` cannot kill the freshly launched app. The helper bounds the wait (8 s) and
// answers 200 also on a timeout (logged there as `#44 settle timeout`); this script never sleeps itself.
// Global (maestro -e, passed by scripts/ci/android-e2e-run.sh): SETTLE_URL = http://127.0.0.1:54390.
// - SETTLE_URL unset or empty (a local `pnpm test:e2e:android`): logs `settle: skipped`, does nothing.
// - SETTLE_URL set: must be loopback http, else throws; a failed call or a non-200 answer throws, so the flow
//   fails loudly instead of silently losing the settle.
/* global http, output, SETTLE_URL */
if (typeof SETTLE_URL === 'undefined' || !SETTLE_URL) {
  console.log('settle: skipped');
} else {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(SETTLE_URL)) {
    throw new Error('settle.js: SETTLE_URL must be http://127.0.0.1:<port>');
  }
  var settle = http.get(SETTLE_URL + '/settle');
  if (settle.status !== 200) throw new Error('settle.js: /settle answered ' + settle.status);
  console.log('settle: ' + settle.body);
  output.settle = settle.body;
}
