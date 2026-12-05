// 03 B6 — Maestro runScript helper (test-only) for the member wallet flows, through the service key of the
// EPHEMERAL CI stack (same globals and same localhost guard as fixture-pin.js / fixture-role.js).
// Every account it makes is a MEMBER-POOL account (+91 90000 6xxxx–9xxxx, "E2E Tmp Maestro Member <n>") and is
// NEVER deleted (D-38: memberships and wallet history are never deleted). Nothing here deletes anything, and it
// never writes a fixture wallet (…0001/…0002, docs/test-data.md, AC-29): attach/grant/pause refuse non-pool phones.
// Wallet and membership writes go through the real SQL functions (admin_create_or_attach_member,
// admin_record_grant, admin_set_membership_status), so each has its notes/status row and audit row like a console
// write. Actor: the fixture center admin …0003 at E2E Center, the fixture platform admin …0004 at E2E Center B.
// Inputs (runScript env): ACTION and
//   create_pool                         → pool account with 0 memberships and the fixture PIN (…0001's seeded hash,
//                                         must_change_pin=false; same account shape as admin-db createPoolMember).
//                                         Sets output.poolPhone (E.164), output.poolLocal (10 digits),
//                                         output.poolName, output.poolN (the random <n>).
//   attach  PHONE, CENTER               → admin_create_or_attach_member (existing account, consent true, notice
//                                         version = the one on the seeded fixture membership). Sets output.membershipId.
//   grant   PHONE, CENTER, CREDITS, ORDER_ID → admin_record_grant on that pool membership.
//   pause   PHONE, CENTER, REASON       → admin_set_membership_status(paused, REASON) on that pool membership.
/* global http, json, output, SUPABASE_URL, SERVICE_ROLE_KEY, ACTION, PHONE, CENTER, CREDITS, ORDER_ID, REASON */
if (typeof SUPABASE_URL === 'undefined' || typeof SERVICE_ROLE_KEY === 'undefined' || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error('member-wallet.js needs maestro -e SUPABASE_URL=... -e SERVICE_ROLE_KEY=... (android-e2e.yml)');
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error('member-wallet.js runs only against the local ephemeral stack');
}

var POOL_PHONE = /^\+9190000[6-9]\d{4}$/;
var POOL_NAME_PREFIX = 'E2E Tmp Maestro Member ';
var MEMBER_FIXTURE = '+919000000001';
var ACTORS = { 'e2e-center': '+919000000003', 'e2e-center-b': '+919000000004' };

var headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
  'Content-Type': 'application/json',
};
var rest = SUPABASE_URL + '/rest/v1/';
var gotrue = SUPABASE_URL + '/auth/v1/admin/users';

function must(r, okStatuses, what) {
  if (okStatuses.indexOf(r.status) < 0) throw new Error('member-wallet.js: ' + what + ' failed ' + r.status + ' ' + r.body);
  return r;
}
function rows(path, what) {
  return json(must(http.get(rest + path, { headers: headers }), [200], what).body);
}
function one(path, what) {
  var list = rows(path, what);
  if (list.length !== 1) throw new Error('member-wallet.js: expected 1 ' + what + ', got ' + list.length);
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
    throw new Error('member-wallet.js: PHONE must be a +91 90000 6xxxx–9xxxx pool number (never a fixture)');
  }
  return PHONE;
}
function center() {
  if (typeof CENTER === 'undefined' || !ACTORS[CENTER]) throw new Error('member-wallet.js: CENTER must be a fixture center slug');
  return one('centers?select=id&slug=eq.' + encodeURIComponent(CENTER), 'center').id;
}
function actor() {
  return one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(ACTORS[CENTER]), 'actor').id;
}
/** Pool profile of PHONE; refuses anything not named "E2E Tmp Maestro Member …". */
function poolProfile() {
  var p = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool profile');
  if (String(p.display_name).indexOf(POOL_NAME_PREFIX) !== 0) throw new Error('member-wallet.js: not a Maestro pool account');
  return p;
}
/** The pool account's membership at CENTER (re-checks the pool phone on the membership row itself). */
function poolMembership() {
  var p = poolProfile();
  var m = one('center_memberships?select=id,phone_e164&user_id=eq.' + p.id + '&center_id=eq.' + center(), 'pool membership');
  if (!POOL_PHONE.test(String(m.phone_e164))) throw new Error('member-wallet.js: wallet writes accept member-pool memberships only');
  return m.id;
}
/** Calls one admin SQL function with a fresh request id; throws unless it answers ok. */
function call(fn, args) {
  var body = { p_actor: actor(), p_request_id: uuid(), p_request_hash: hex(64) };
  for (var k in args) body[k] = args[k];
  var res = json(must(http.post(rest + 'rpc/' + fn, { headers: headers, body: JSON.stringify(body) }), [200], fn).body);
  if (!res || res.ok !== true) throw new Error('member-wallet.js: ' + fn + ' returned ' + JSON.stringify(res));
  return res;
}

if (ACTION === 'create_pool') {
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
  if (!created || !created.id) throw new Error('member-wallet.js: no free pool number after 5 draws');
  if (!POOL_PHONE.test(phone)) throw new Error('member-wallet.js: drew a non-pool number');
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
  output.poolPhone = phone;
  output.poolLocal = phone.slice(3);
  output.poolName = name;
  output.poolN = n;
} else if (ACTION === 'attach') {
  var prof = poolProfile();
  var centerId = center();
  // Same notice version the seed recorded on the fixture membership (PRIVACY_NOTICE_VERSION, D-42).
  var fixtureMember = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(MEMBER_FIXTURE), 'member fixture').id;
  var notice = one('center_memberships?select=consent_notice_version&user_id=eq.' + fixtureMember + '&center_id=eq.' + centerId,
    'fixture membership').consent_notice_version;
  var res = call('admin_create_or_attach_member', {
    p_center_id: centerId,
    p_phone_e164: poolPhone(),
    p_display_name: prof.display_name,
    p_consent: true,
    p_notice_version: notice,
    p_new_user_id: null,
    p_temp_pin_hash: null,
  });
  if (res.existingAccount !== true || !res.membershipId) throw new Error('member-wallet.js: attach did not attach an existing account');
  output.membershipId = res.membershipId;
} else if (ACTION === 'grant') {
  var credits = parseInt(String(CREDITS), 10);
  if (!(credits >= 1 && credits <= 100)) throw new Error('member-wallet.js: CREDITS must be 1–100');
  if (typeof ORDER_ID === 'undefined' || !/^E2E-MAESTRO-[0-9]+$/.test(ORDER_ID)) {
    throw new Error('member-wallet.js: ORDER_ID must be E2E-MAESTRO-<n>');
  }
  call('admin_record_grant', { p_membership_id: poolMembership(), p_credits: credits, p_order_ref: ORDER_ID });
} else if (ACTION === 'pause') {
  if (typeof REASON === 'undefined' || !REASON) throw new Error('member-wallet.js: pause needs REASON');
  call('admin_set_membership_status', { p_membership_id: poolMembership(), p_status: 'paused', p_reason: REASON });
} else {
  throw new Error('member-wallet.js: ACTION must be create_pool, attach, grant or pause');
}
output.memberWallet = ACTION + ' ok';
