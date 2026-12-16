// 02 step 34 follow-up (step 33b verifier finding 2): AC-33 / D-32 for the whole functions run, not only for
// console-admin. console-admin.test.ts scans /tmp/functions.log for its own temporary PINs and phones, but it runs
// before pin-change.test.ts, pin-login*.test.ts and pin-race.test.ts, so a PIN or phone those suites send could
// reach the log unnoticed. This file is named `zz-…` so it is collected last (deno test sorts the files it collects
// from a directory by name, and ci.yml passes `supabase/functions/_shared supabase/tests/functions` in that order);
// it scans the log once every other suite has run.
// LOCAL STACK ONLY (`ignore: !LOCAL`; /tmp/functions.log is written by ci.yml `supabase functions serve > …`); on the
// local stack a missing log file fails, as AC-33 does. Read-only: it sends no request and writes nothing.
//
// Approach (the other suites may not be edited and export nothing, and most phones/PINs are drawn at random):
//   1. Known PIN literals: every quoted 6-digit literal in the PIN suites' source text (pin-change, pin-race,
//      pin-login, pin-login-pending; read as text, not imported), e.g. TEMP / NEW_PIN / WRONG / weak PINs.
//   2. Any PIN-shaped value next to a PIN key: `pin`, `currentPin`, `newPin`, `tempPin`, `pin_…` (any case, JSON
//      escaped or not) followed by `:` or `=` and a 6-digit run, which covers randomly suggested PINs.
//   3. Any phone of the fixture range +91 90000 xxxxx (seed 0xxxx, throwaway 5xxxx; docs/test-data.md) in E.164,
//      91-, 0091-, trunk-0 or national form.
// Matching reuses AC-33's owner-approved strict matcher (copied from console-admin.test.ts, not imported): drop each
// line's leading RFC3339 timestamp, then match whole digit runs only. Expected: green before and after any build
// (guard); it turns red only if a function logs a PIN or a phone.
import { assert } from 'jsr:@std/assert@1';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const LOG_PATH = '/tmp/functions.log';
const PIN_SUITES = ['pin-change.test.ts', 'pin-race.test.ts', 'pin-login.test.ts', 'pin-login-pending.test.ts'];

// ---- AC-33 strict matcher (copy of console-admin.test.ts "AC-33 … functions log", owner-approved 2026-12-02) ----
const strip = (text: string) =>
  text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
const holds = (stripped: string, digits: string) => new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(stripped);
const phoneRe = (national: string) => `(?:\\+?91|0091|0)?${national}`;

// ---- extensions for values this file cannot know in advance ----
/** National numbers of the fixture range: 90000 followed by any 5 digits (as a phoneRe body). */
const FIXTURE_NATIONAL = '90000\\d{5}';
/** A 6-digit run right after a PIN-named key: `"pin":"123456"`, `\"newPin\":\"123456\"`, `currentPin=123456`. */
const PIN_KEY_VALUE = /(?<![A-Za-z])(?:pin|currentpin|newpin|temppin|pin_[a-z_]+)\\?["']?\s*[:=]\s*\\?["']?(\d{6})(?!\d)/gi;
const pinKeyValues = (stripped: string) => [...stripped.matchAll(PIN_KEY_VALUE)].map((m) => m[1]);

/** Quoted 6-digit literals ('123456', "123456", `123456`) in a suite's source text. */
async function pinLiterals(file: string): Promise<string[]> {
  const src = await Deno.readTextFile(new URL(`./${file}`, import.meta.url));
  return [...src.matchAll(/['"`](\d{6})['"`]/g)].map((m) => m[1]);
}

Deno.test('functions-log scan: matcher self-checks (no file access)', () => {
  // AC-33's checks, unchanged.
  assert(holds(strip('{"pin":"482913"}'), '482913'), 'finds a PIN in a log line');
  assert(!holds(strip('2026-12-02T02:29:47.958482913Z serving…'), '482913'), 'ignores the timestamp');
  assert(holds(strip('{"phone":"+919000000001"}'), phoneRe('9000000001')), 'finds an E.164 phone');
  assert(!holds(strip('n=290000000012 x'), phoneRe('9000000001')), 'ignores a longer digit run');
  // Fixture range.
  for (const line of ['{"phone":"+919000051234"}', 'phone=9000001234 x', 'p=09000051234', 'p=00919000051234', 'p=919000051234']) {
    assert(holds(strip(line), phoneRe(FIXTURE_NATIONAL)), `finds a fixture-range phone in ${line}`);
  }
  for (const line of ['2026-12-03T03:47:56.900001234Z serving', 'id=29000051234x', 'n=9000151234', 'n=90000512345', 'n=900005123']) {
    assert(!holds(strip(line), phoneRe(FIXTURE_NATIONAL)), `no fixture-range phone in ${line}`);
  }
  // PIN next to a key.
  const keyed: [string, string[]][] = [
    ['{"pin":"482913"}', ['482913']],
    ['{\\"currentPin\\":\\"590284\\",\\"newPin\\":\\"736152\\"}', ['590284', '736152']],
    ['tempPin=613970 rest', ['613970']],
    ['{"PIN": 907316}', ['907316']],
    ['{"pin_hint":"111111"}', ['111111']],
    ['{"pin":"4829131"}', []],
    ['{"spin":"482913"}', []],
    ['{"pin_hash":"$2a$08$abc"}', []],
    ['pin-login: revoke failed 0b6f2c1e-1111-4000-8000-000000000001 403', []],
  ];
  for (const [line, want] of keyed) assert(JSON.stringify(pinKeyValues(strip(line))) === JSON.stringify(want), `PIN-key scan of ${line}`);
});

Deno.test({
  name: 'AC-33 / D-32 (whole run): no PIN-suite PIN, no PIN-keyed 6-digit value and no +91 90000 fixture phone in /tmp/functions.log (local stack only, runs last, fails if the file is missing)',
  ignore: !LOCAL,
  fn: async () => {
    const literals = new Set<string>();
    for (const f of PIN_SUITES) for (const p of await pinLiterals(f)) literals.add(p);
    // pin-change.test.ts and pin-race.test.ts hold the temporary / new PINs this scan exists for (finding 2).
    for (const p of ['590284', '736152']) assert(literals.has(p), `self-check: literal ${p} extracted from the PIN suites`);

    const log = strip(await Deno.readTextFile(LOG_PATH));
    assert(log.trim().length > 0, `${LOG_PATH} is empty: the functions were not served or the log was not written`);

    const leakedLiterals = [...literals].filter((p) => holds(log, p));
    assert(leakedLiterals.length === 0, `functions log holds ${leakedLiterals.length} PIN(s) sent by the PIN suites`);
    const keyed = pinKeyValues(log);
    assert(keyed.length === 0, `functions log holds ${keyed.length} 6-digit value(s) next to a PIN key`);
    assert(!holds(log, phoneRe(FIXTURE_NATIONAL)), 'functions log holds a +91 90000 fixture phone number');
  },
});

// ===============================================================================================================
// 03 step A8 (appended): D-32 for the 03 console-admin member suite. console-admin-members.test.ts sends temporary
// PINs as quoted literals (its TEMP_PINS / OLD_PIN / WEAK_PINS) and member-pool phones (+91 90000 6xxxx–9xxxx, drawn
// at random) with "E2E Tmp Member <runId> <n>" names. The scan above already covers the whole +91 90000 range; this
// case pins the pool range and that suite's PIN literals by name, in every phone form, and the pool name prefix.
const MEMBER_SUITE = 'console-admin-members.test.ts';
/** National numbers of the member pool: 90000 6xxxx–9xxxx (as a phoneRe body). */
const POOL_NATIONAL = '90000[6-9]\\d{4}';
const POOL_NAME = 'E2E Tmp Member';

Deno.test('03 member pool scan: matcher self-checks (no file access)', () => {
  for (const line of ['{"phone":"+919000061234"}', 'phone=9000099999 x', 'p=09000070000', 'p=00919000080001', 'p=919000060000']) {
    assert(holds(strip(line), phoneRe(POOL_NATIONAL)), `finds a pool phone in ${line}`);
  }
  for (const line of ['p=+919000051234', 'p=9000001234', '2026-12-04T03:47:56.900006123Z serving', 'n=90000612345', 'n=290000612345']) {
    assert(!holds(strip(line), phoneRe(POOL_NATIONAL)), `no pool phone in ${line}`);
  }
});

Deno.test({
  name: 'no pool phone/temp PIN in any form — no console-admin-members PIN literal, no +91 90000 6xxxx–9xxxx phone (E.164, 91-, 0091-, trunk-0, national) and no "E2E Tmp Member" name in /tmp/functions.log (local stack only, runs last, fails if the file is missing)',
  ignore: !LOCAL,
  fn: async () => {
    const literals = new Set(await pinLiterals(MEMBER_SUITE));
    // self-checks: the suite's TEMP_PINS, OLD_PIN and a weak PIN are extracted
    for (const p of ['590317', '704361', '381604', '123456']) assert(literals.has(p), `self-check: literal ${p} extracted from ${MEMBER_SUITE}`);

    const log = strip(await Deno.readTextFile(LOG_PATH));
    assert(log.trim().length > 0, `${LOG_PATH} is empty: the functions were not served or the log was not written`);
    const leaked = [...literals].filter((p) => holds(log, p));
    assert(leaked.length === 0, `functions log holds ${leaked.length} PIN(s) sent by ${MEMBER_SUITE}`);
    assert(!holds(log, phoneRe(POOL_NATIONAL)), 'functions log holds a +91 90000 6xxxx–9xxxx member-pool phone number');
    assert(!log.includes(POOL_NAME), 'functions log holds a member-pool display name');
  },
});

// ===============================================================================================================
// 07 step A3 (appended): D-32 for the 07 console-admin ledger.adjust suite. console-admin-adjust.test.ts sends no PIN
// (sessions are minted by test-utils/session.ts), member-pool phones (+91 90000 6xxxx–9xxxx) of the fixed pool
// "E2E Adjust Pool 1–3" / "E2E Adjust CA 1–2" (and, locally, fresh "E2E Tmp Member" pool users) and reasons carrying
// the run marker "E2E adjust <runId>". The functions may log only fixed text, codes, statuses and UUIDs, never the
// reason or the quantity (spec A3 builder line). This case pins the pool range, the pool name prefix and the marker
// prefix by name. Expected green before and after the A3 build (guard; it turns red only if console-admin logs one).
const ADJUST_SUITE = 'console-admin-adjust.test.ts';
const ADJUST_MARKER = 'E2E adjust ';
const ADJUST_POOL_NAME = 'E2E Adjust ';

Deno.test({
  name: '07 adjust suite: no PIN, phone or reason marker in the functions log — no PIN literal of console-admin-adjust.test.ts, no +91 90000 6xxxx–9xxxx phone (every form), no "E2E Adjust" pool name and no "E2E adjust <runId>" reason marker in /tmp/functions.log (local stack only, runs last, fails if the file is missing)',
  ignore: !LOCAL,
  fn: async () => {
    const src = await Deno.readTextFile(new URL(`./${ADJUST_SUITE}`, import.meta.url));
    // self-checks: the suite still uses the marker and the pool names this scan looks for
    assert(src.includes('`E2E adjust ${personas.runId}`'), `self-check: ${ADJUST_SUITE} builds its reasons from the "${ADJUST_MARKER}<runId>" marker`);
    assert(src.includes("'E2E Adjust Pool 1'") && src.includes("'E2E Adjust CA 1'"), `self-check: ${ADJUST_SUITE} uses the fixed "E2E Adjust" pool`);

    const log = strip(await Deno.readTextFile(LOG_PATH));
    assert(log.trim().length > 0, `${LOG_PATH} is empty: the functions were not served or the log was not written`);
    const leaked = (await pinLiterals(ADJUST_SUITE)).filter((p) => holds(log, p));
    assert(leaked.length === 0, `functions log holds ${leaked.length} PIN-shaped literal(s) sent by ${ADJUST_SUITE}`);
    assert(!holds(log, phoneRe(POOL_NATIONAL)), 'functions log holds a +91 90000 6xxxx–9xxxx member-pool phone number');
    assert(!log.includes(ADJUST_POOL_NAME), 'functions log holds an "E2E Adjust" pool display name');
    assert(!log.includes(ADJUST_MARKER), 'functions log holds an "E2E adjust <runId>" reason marker');
  },
});

// ===============================================================================================================
// 07-B step B3 (appended): D-32 for the 07-B guest suite. queue-action-guest.test.ts sends no PIN (sessions are minted
// by test-utils/session.ts), uses the fixed pool "E2E Guest Staff 1–2" / "E2E Guest CA" (+91 90000 6xxxx–9xxxx) and
// throwaway +91 90000 5xxxx users, and carries the run marker "E2E guest <runId>" inside request bodies (B4 adds it as
// the cancel reason). queue-action may log only fixed text, codes, statuses and UUIDs, never a body, a selection, a
// reason or a name (spec-07b Privacy; plan-07b B3 verifier line). This case pins the pool range, the pool name prefix
// and the marker prefix by name. Expected green before and after the B3 build (guard; it turns red only if
// queue-action logs one).
const GUEST_SUITE = 'queue-action-guest.test.ts';
const GUEST_MARKER = 'E2E guest ';
const GUEST_POOL_NAME = 'E2E Guest ';

Deno.test({
  name: 'functions log: guest suite holds no PIN, phone or run marker — no PIN literal of queue-action-guest.test.ts, no +91 90000 fixture or member-pool phone (every form), no "E2E Guest" pool name and no "E2E guest <runId>" marker in /tmp/functions.log (local stack only, runs last, fails if the file is missing)',
  ignore: !LOCAL,
  fn: async () => {
    const src = await Deno.readTextFile(new URL(`./${GUEST_SUITE}`, import.meta.url));
    const utils = await Deno.readTextFile(new URL('./test-utils/guest.ts', import.meta.url));
    // self-checks: the suite still builds its marker and uses the fixed "E2E Guest" pool this scan looks for
    assert(src.includes('`E2E guest ${personas.runId}`'), `self-check: ${GUEST_SUITE} builds its marker from "${GUEST_MARKER}<runId>"`);
    assert(src.includes('REASON'), `self-check: ${GUEST_SUITE} sends the marker`);
    assert(utils.includes("'E2E Guest Staff 1'") && utils.includes("'E2E Guest CA'"), 'self-check: test-utils/guest.ts names the fixed "E2E Guest" pool');

    const log = strip(await Deno.readTextFile(LOG_PATH));
    assert(log.trim().length > 0, `${LOG_PATH} is empty: the functions were not served or the log was not written`);
    const leaked = (await pinLiterals(GUEST_SUITE)).filter((p) => holds(log, p));
    assert(leaked.length === 0, `functions log holds ${leaked.length} PIN-shaped literal(s) sent by ${GUEST_SUITE}`);
    assert(!holds(log, phoneRe(FIXTURE_NATIONAL)), 'functions log holds a +91 90000 phone number');
    assert(!holds(log, phoneRe(POOL_NATIONAL)), 'functions log holds a +91 90000 6xxxx–9xxxx member-pool phone number');
    assert(!log.includes(GUEST_POOL_NAME), 'functions log holds an "E2E Guest" pool display name');
    assert(!log.includes(GUEST_MARKER), 'functions log holds an "E2E guest <runId>" marker');
  },
});
