// 04 B10 — Maestro runScript helper (test-only) for the check-in flows, through the service key of the EPHEMERAL CI
// stack (same globals and the same localhost guard as member-wallet.js / fixture-pin.js / fixture-role.js).
// Data hygiene (docs/test-data.md, spec Test strategy §6, D-38, O-5):
//   - every account it makes is a MEMBER-POOL account (+91 90000 6xxxx–9xxxx, "E2E Tmp Maestro Member <n>") and is
//     NEVER deleted; nothing here deletes anything;
//   - every write refuses a non-pool phone, so a fixture wallet (…0001/…0002) is never written or checked in;
//   - one fresh pool member per scenario; before every check-in (in-app or by this script) the "O-5 leftover" guard
//     asserts the member has no active visit, so a leftover is never mistaken for `active_visit_exists`.
// Membership and wallet writes go through the real SQL functions (admin_create_or_attach_member, admin_record_grant,
// admin_set_membership_status), as member-wallet.js. Actor: fixture center admin …0003 at E2E Center, fixture
// platform admin …0004 at E2E Center B and (10 S12) E2E Center Ice. A script check-in goes through `pin-login` + `member-checkin` with the pool
// member's OWN session (never the service key), and that session is signed out afterwards (scope local).
// Inputs (runScript env): ACTION and
//   create_pool   AS                    → pool account, 0 memberships, fixture PIN (…0001's seeded hash,
//                                         must_change_pin=false). Sets output.<AS>Phone (E.164), <AS>Local (10 digits),
//                                         <AS>Name, <AS>N.
//   attach        PHONE, CENTER         → admin_create_or_attach_member (existing account, consent, the fixture
//                                         membership's notice version).
//   grant         PHONE, CENTER, CREDITS → admin_record_grant, run-scoped order ID E2E-MAESTRO-<digits>.
//   pause         PHONE, CENTER         → admin_set_membership_status(paused, fixed test reason).
//   staff_role    PHONE, CENTER         → one active `staff` role_assignments row (as fixture-role.js does for fixtures).
//   assert_no_active PHONE              → "O-5 leftover" guard: no active visit at any center.
//   checkin       PHONE, CENTER         → O-5 guard, then pin-login (FIXTURE_PIN) + member-checkin (Ginger, Hot,
//                                         Vanilla). Sets output.token ("012") and output.tokenSpoken ("0 1 2").
//   expect_visits PHONE, CENTER, COUNT  → exactly COUNT visits of this member at CENTER and exactly COUNT debits (each
//                                         −1, one per visit); with COUNT ≥ 1 the newest must be active and sets
//                                         output.token / output.tokenSpoken from it.
//   accepted_ist  PHONE, CENTER         → (09 S7) reads only accepted_at of the one active visit; sets
//                                         output.checkedInSpoken = the time-row label "Checked in {d} {Month}, {h}:{mm} am|pm" (IST).
/* global http, json, output, SUPABASE_URL, SERVICE_ROLE_KEY, FIXTURE_PIN, ACTION, AS, PHONE, CENTER, CREDITS, COUNT */
if (typeof SUPABASE_URL === 'undefined' || typeof SERVICE_ROLE_KEY === 'undefined' || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error('checkin.js needs maestro -e SUPABASE_URL=... -e SERVICE_ROLE_KEY=... (android-e2e.yml)');
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error('checkin.js runs only against the local ephemeral stack');
}

var POOL_PHONE = /^\+9190000[6-9]\d{4}$/;
var POOL_NAME_PREFIX = 'E2E Tmp Maestro Member ';
var MEMBER_FIXTURE = '+919000000001';
var ACTORS = { 'e2e-center': '+919000000003', 'e2e-center-b': '+919000000004', 'e2e-center-ice': '+919000000004' };
// 10 S12 (O-6 (a), owner default 23 Dec): e2e-center-ice holds no fixture membership, so `attach` there reads the notice
// version from …0001's e2e-center membership; the other centers read their own (unchanged).
var NOTICE_FROM = { 'e2e-center-ice': 'e2e-center' };
// Seeded placeholder menu (scripts/menu-default.ts) used by a script check-in.
var ORDER_CODES = { tea_flavor: 'ginger', tea_temperature: 'hot', shake: 'vanilla' };

var headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
  'Content-Type': 'application/json',
};
var rest = SUPABASE_URL + '/rest/v1/';
var gotrue = SUPABASE_URL + '/auth/v1/admin/users';
var functions = SUPABASE_URL + '/functions/v1/';

// M-4 (04 B10b): a failure names what failed, the HTTP status and, when the body is JSON with a string `code`
// (PostgREST / edge) or `error_code` (GoTrue), that code. Never the raw body or any other field (it may echo a
// phone, a name or a token).
function must(r, okStatuses, what) {
  if (okStatuses.indexOf(r.status) < 0) {
    var code = '';
    try {
      var b = JSON.parse(r.body);
      if (b && typeof b.code === 'string') code = ' ' + b.code;
      else if (b && typeof b.error_code === 'string') code = ' ' + b.error_code;
    } catch (notJson) {
      // Not JSON: status only (the parse error text may quote the body, so it is never used).
      void notJson;
      code = '';
    }
    throw new Error('checkin.js: ' + what + ' failed ' + r.status + code);
  }
  return r;
}
function rows(path, what) {
  return json(must(http.get(rest + path, { headers: headers }), [200], what).body);
}
function one(path, what) {
  var list = rows(path, what);
  if (list.length !== 1) throw new Error('checkin.js: expected 1 ' + what + ', got ' + list.length);
  return list[0];
}
function hex(n) {
  var s = '';
  for (var i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}
function uuid() {
  var h = hex(32);
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
}
function poolPhone() {
  if (typeof PHONE === 'undefined' || !POOL_PHONE.test(PHONE)) {
    throw new Error('checkin.js: PHONE must be a +91 90000 6xxxx–9xxxx pool number (never a fixture)');
  }
  return PHONE;
}
function centerSlug() {
  if (typeof CENTER === 'undefined' || !ACTORS[CENTER]) throw new Error('checkin.js: CENTER must be a fixture center slug');
  return CENTER;
}
function centerId() {
  return one('centers?select=id&slug=eq.' + encodeURIComponent(centerSlug()), 'center').id;
}
function actor() {
  return one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(ACTORS[centerSlug()]), 'actor').id;
}
/** Pool profile of PHONE; refuses anything not named "E2E Tmp Maestro Member …". */
function poolProfile() {
  var p = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool profile');
  if (String(p.display_name).indexOf(POOL_NAME_PREFIX) !== 0) throw new Error('checkin.js: not a Maestro pool account');
  return p;
}
/** The pool account's membership at CENTER (re-checks the pool phone on the membership row itself). */
function poolMembership() {
  var p = poolProfile();
  var m = one('center_memberships?select=id,phone_e164&user_id=eq.' + p.id + '&center_id=eq.' + centerId(), 'pool membership');
  if (!POOL_PHONE.test(String(m.phone_e164))) throw new Error('checkin.js: wallet writes accept member-pool memberships only');
  return m.id;
}
/** Calls one admin SQL function with a fresh request id; throws unless it answers ok. */
function call(fn, args) {
  var body = { p_actor: actor(), p_request_id: uuid(), p_request_hash: hex(64) };
  for (var k in args) body[k] = args[k];
  var res = json(must(http.post(rest + 'rpc/' + fn, { headers: headers, body: JSON.stringify(body) }), [200], fn).body);
  if (!res || res.ok !== true) throw new Error('checkin.js: ' + fn + ' returned ' + JSON.stringify(res));
  return res;
}
/** "O-5 leftover" guard: a pool member is used for one scenario only, so it must have no active visit anywhere. */
function assertNoActive(userId) {
  var active = rows('visits?select=id&status=eq.active&user_id=eq.' + userId, 'active visits');
  if (active.length !== 0) throw new Error('checkin.js: O-5 leftover: pool member already has ' + active.length + ' active visit(s)');
}
function setToken(tokenNo) {
  if (!(tokenNo >= 1 && tokenNo <= 9999)) throw new Error('checkin.js: token out of range ' + tokenNo);
  var t = String(tokenNo);
  while (t.length < 3) t = '0' + t;
  output.token = t;
  output.tokenSpoken = t.split('').join(' ');
}

if (ACTION === 'create_pool') {
  if (typeof AS === 'undefined' || !/^[a-z][a-zA-Z0-9]{0,15}$/.test(AS)) throw new Error('checkin.js: create_pool needs AS');
  var fixtureUser = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(MEMBER_FIXTURE), 'member fixture').id;
  var fixtureHash = one('auth_pins?select=pin_hash&user_id=eq.' + fixtureUser, 'fixture hash').pin_hash;
  var n = String(Math.floor(Math.random() * 9000) + 1000);
  var name = POOL_NAME_PREFIX + n;
  var created = null;
  var phone = '';
  for (var attempt = 0; attempt < 5 && !created; attempt++) {
    phone = '+9190000' + String(60000 + Math.floor(Math.random() * 40000));
    if (rows('profiles?select=id&phone_e164=eq.' + encodeURIComponent(phone), 'pool pre-check').length !== 0) continue;
    var r = http.post(gotrue, { headers: headers, body: JSON.stringify({ phone: phone, phone_confirm: true }) });
    if (r.status === 200 || r.status === 201) created = json(r.body);
  }
  if (!created || !created.id) throw new Error('checkin.js: no free pool number after 5 draws');
  if (!POOL_PHONE.test(phone)) throw new Error('checkin.js: drew a non-pool number');
  var id = created.id;
  must(http.request(gotrue + '/' + id, {
    method: 'PUT',
    headers: headers,
    body: JSON.stringify({ email: 'u-' + id + '@users.wellnesspass.invalid', email_confirm: true }),
  }), [200], 'set synthetic email');
  must(http.post(rest + 'profiles', {
    headers: headers,
    body: JSON.stringify({ id: id, display_name: name, phone_e164: phone }),
  }), [201], 'insert profile');
  must(http.post(rest + 'auth_pins', {
    headers: headers,
    body: JSON.stringify({ user_id: id, pin_hash: fixtureHash, must_change_pin: false }),
  }), [201], 'insert auth_pins');
  output[AS + 'Phone'] = phone;
  output[AS + 'Local'] = phone.slice(3);
  output[AS + 'Name'] = name;
  output[AS + 'N'] = n;
} else if (ACTION === 'attach') {
  var prof = poolProfile();
  var cid = centerId();
  // Same notice version the seed recorded on the fixture membership (PRIVACY_NOTICE_VERSION, D-42).
  var fixtureMember = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(MEMBER_FIXTURE), 'member fixture').id;
  var noticeCid = NOTICE_FROM[centerSlug()]
    ? one('centers?select=id&slug=eq.' + encodeURIComponent(NOTICE_FROM[centerSlug()]), 'notice center').id
    : cid;
  var notice = one('center_memberships?select=consent_notice_version&user_id=eq.' + fixtureMember + '&center_id=eq.' + noticeCid,
    'fixture membership').consent_notice_version;
  var res = call('admin_create_or_attach_member', {
    p_center_id: cid,
    p_phone_e164: poolPhone(),
    p_display_name: prof.display_name,
    p_consent: true,
    p_notice_version: notice,
    p_new_user_id: null,
    p_temp_pin_hash: null,
  });
  if (res.existingAccount !== true || !res.membershipId) throw new Error('checkin.js: attach did not attach an existing account');
} else if (ACTION === 'grant') {
  var credits = parseInt(String(CREDITS), 10);
  if (!(credits >= 1 && credits <= 100)) throw new Error('checkin.js: CREDITS must be 1–100');
  var orderRef = 'E2E-MAESTRO-' + String(Math.floor(Math.random() * 900000000) + 100000000);
  call('admin_record_grant', { p_membership_id: poolMembership(), p_credits: credits, p_order_ref: orderRef });
} else if (ACTION === 'pause') {
  call('admin_set_membership_status', { p_membership_id: poolMembership(), p_status: 'paused', p_reason: 'Maestro check-in pause' });
} else if (ACTION === 'staff_role') {
  var staffId = poolProfile().id;
  var scid = centerId();
  var existing = rows('role_assignments?select=id&revoked_at=is.null&user_id=eq.' + staffId + '&center_id=eq.' + scid, 'assignment');
  if (existing.length === 0) {
    must(http.post(rest + 'role_assignments', {
      headers: headers,
      body: JSON.stringify({ user_id: staffId, role: 'staff', center_id: scid }),
    }), [201], 'insert staff role');
  }
} else if (ACTION === 'assert_no_active') {
  assertNoActive(poolProfile().id);
} else if (ACTION === 'checkin') {
  var member = poolProfile();
  poolMembership(); // the pool member has a membership at CENTER (pool phone re-checked on it)
  assertNoActive(member.id);
  var ccid = centerId();
  var items = {};
  var menu = rows('menu_items?select=id,kind,code&is_active=eq.true&center_id=eq.' + ccid, 'menu');
  for (var i = 0; i < menu.length; i++) {
    if (ORDER_CODES[menu[i].kind] === menu[i].code) items[menu[i].kind] = menu[i].id;
  }
  if (!items.tea_flavor || !items.tea_temperature || !items.shake) throw new Error('checkin.js: seeded menu items missing');
  if (typeof FIXTURE_PIN === 'undefined' || !/^\d{6}$/.test(String(FIXTURE_PIN))) throw new Error('checkin.js: needs FIXTURE_PIN');
  var login = must(http.post(functions + 'pin-login', {
    headers: { apikey: SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: poolPhone().slice(3), pin: String(FIXTURE_PIN) }),
  }), [200], 'pin-login');
  var session = json(login.body);
  if (!session || !session.access_token) throw new Error('checkin.js: pin-login returned no session');
  var answer = http.post(functions + 'member-checkin', {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      idempotencyKey: uuid(),
      centerSlug: centerSlug(),
      teaFlavorId: items.tea_flavor,
      surprise: false,
      temperatureId: items.tea_temperature,
      shakeId: items.shake,
    }),
  });
  // Sign the script's own session out (scope local: the app's session on the emulator is untouched).
  http.post(SUPABASE_URL + '/auth/v1/logout?scope=local', {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: '{}',
  });
  must(answer, [200], 'member-checkin');
  var accepted = json(answer.body);
  if (!accepted || accepted.ok !== true || typeof accepted.tokenNo !== 'number') {
    throw new Error('checkin.js: member-checkin did not accept: ' + answer.body);
  }
  setToken(accepted.tokenNo);
} else if (ACTION === 'expect_visits') {
  var want = parseInt(String(COUNT), 10);
  if (!(want >= 0 && want <= 5)) throw new Error('checkin.js: COUNT must be 0–5');
  var vu = poolProfile().id;
  var vc = centerId();
  var visits = rows('visits?select=id,token_no,status,accepted_at&order=accepted_at.desc&user_id=eq.' + vu + '&center_id=eq.' + vc, 'visits');
  if (visits.length !== want) throw new Error('checkin.js: expected ' + want + ' visit(s) at ' + CENTER + ', got ' + visits.length);
  var debits = rows('credit_ledger?select=id,quantity,visit_id&entry_type=eq.debit&user_id=eq.' + vu + '&center_id=eq.' + vc, 'debits');
  if (debits.length !== want) throw new Error('checkin.js: expected ' + want + ' debit(s) at ' + CENTER + ', got ' + debits.length);
  for (var d = 0; d < debits.length; d++) {
    if (debits[d].quantity !== -1) throw new Error('checkin.js: a debit is not −1: ' + debits[d].quantity);
  }
  if (want >= 1) {
    if (visits[0].status !== 'active') throw new Error('checkin.js: newest visit is ' + visits[0].status + ', expected active');
    setToken(visits[0].token_no);
  }
} else if (ACTION === 'accepted_ist') {
  // 09 S7 (AC-17, plan N-1): reads ONLY `accepted_at` of the pool member's one active visit at CENTER and sets the
  // visit card time-row label (ux N3), e.g. "Checked in 21 December, 10:42 am", as an independent oracle: fixed
  // +05:30, no Intl, no device zone. Logs nothing (no key, URL, phone or timestamp); a failure names only the cause.
  var au = poolProfile().id;
  var ac = centerId();
  var at = String(one('visits?select=accepted_at&status=eq.active&user_id=eq.' + au + '&center_id=eq.' + ac, 'active visit').accepted_at);
  var ap = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)$/.exec(at);
  if (!ap) throw new Error('checkin.js: accepted_at is not an ISO timestamp');
  var offMin = 0;
  if (ap[8] !== 'Z') {
    var sign = ap[8].charAt(0) === '-' ? -1 : 1;
    var digits = ap[8].slice(1).replace(':', '');
    offMin = sign * (parseInt(digits.slice(0, 2), 10) * 60 + (digits.length > 2 ? parseInt(digits.slice(2, 4), 10) : 0));
  }
  var utcMs = Date.UTC(+ap[1], +ap[2] - 1, +ap[3], +ap[4], +ap[5], +ap[6]) - offMin * 60000;
  var ist = new Date(utcMs + 330 * 60000);
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
    'November', 'December'];
  var ih = ist.getUTCHours();
  var im = ist.getUTCMinutes();
  output.checkedInSpoken = 'Checked in ' + ist.getUTCDate() + ' ' + MONTHS_LONG[ist.getUTCMonth()] + ', ' +
    (ih % 12 === 0 ? 12 : ih % 12) + ':' + (im < 10 ? '0' : '') + im + ' ' + (ih < 12 ? 'am' : 'pm');
} else {
  throw new Error('checkin.js: ACTION must be create_pool, attach, grant, pause, staff_role, assert_no_active, checkin, expect_visits or accepted_ist');
}
output.checkin = ACTION + ' ok';
