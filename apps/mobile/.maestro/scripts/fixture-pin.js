// 02 step 30 — Maestro runScript helper (test-only) for temporary-PIN flows, through the service key of the
// EPHEMERAL CI stack (same globals and same localhost guard as fixture-role.js).
// Inputs (runScript env): ACTION and
//   create_temp            → throwaway member "E2E Tmp Maestro" with a random +91 90000 5xxxx phone and the temporary
//                            PIN below (must_change_pin=true). Sets output.tmpLocal (10 digits) and output.tmpPhone.
//   delete_temp            → deletes every "E2E Tmp Maestro" user in the +91 90000 5xxxx range (GoTrue; rows cascade).
//   reset   PHONE, CENTER  → real admin_reset_pin for a fixture user at a fixture center, actor = fixture platform
//                            admin …0004: temporary PIN below, must_change_pin=true, lockout cleared, sessions deleted.
//   restore PHONE          → fixture user back to the fixture PIN: copies …0001's seeded hash, must_change_pin=false,
//                            counters cleared (seed-fixtures.ts gives every fixture user the same FIXTURE_PIN hash).
// Temporary PIN: 739146 (test value, passes isValidPin, differs from FIXTURE_PIN). Hash: bcryptjs, cost 8 (BCRYPT_COST).
/* global http, json, output, SUPABASE_URL, SERVICE_ROLE_KEY, ACTION, PHONE, CENTER */
if (typeof SUPABASE_URL === 'undefined' || typeof SERVICE_ROLE_KEY === 'undefined' || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error('fixture-pin.js needs maestro -e SUPABASE_URL=... -e SERVICE_ROLE_KEY=... (android-e2e.yml)');
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error('fixture-pin.js runs only against the local ephemeral stack');
}

var TEMP_PIN_HASH = '$2b$08$a4Dk3STA6.FYr1ilua0M/.or7HbqOb5nfQTbkAk2Gzb98GYZLQz5q'; // bcrypt('739146', 8)
var TMP_NAME = 'E2E Tmp Maestro';
var MEMBER_FIXTURE = '+919000000001';
var PLATFORM_ADMIN_FIXTURE = '+919000000004';

var headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
  'Content-Type': 'application/json',
};
var rest = SUPABASE_URL + '/rest/v1/';
var gotrue = SUPABASE_URL + '/auth/v1/admin/users';

function must(r, okStatuses, what) {
  if (okStatuses.indexOf(r.status) < 0) throw new Error('fixture-pin.js: ' + what + ' failed ' + r.status + ' ' + r.body);
  return r;
}
function rows(path, what) {
  return json(must(http.get(rest + path, { headers: headers }), [200], what).body);
}
function oneId(path, what) {
  var list = rows(path, what);
  if (list.length !== 1) throw new Error('fixture-pin.js: expected 1 ' + what + ', got ' + list.length);
  return list[0].id;
}
function patch(path, body, what) {
  must(http.request(rest + path, { method: 'PATCH', headers: headers, body: JSON.stringify(body) }), [200, 204], what);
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
function fixturePhone() {
  if (!/^\+9190000000\d\d$/.test(PHONE)) throw new Error('fixture-pin.js: PHONE must be a +91 90000 000xx fixture');
  return PHONE;
}
function deleteTemps() {
  var list = rows('profiles?select=id&phone_e164=like.%2B91900005*&display_name=eq.' + encodeURIComponent(TMP_NAME), 'temp users');
  for (var i = 0; i < list.length; i++) {
    must(http.request(gotrue + '/' + list[i].id, { method: 'DELETE', headers: headers }), [200, 204, 404], 'delete temp user');
  }
}

if (ACTION === 'create_temp') {
  deleteTemps(); // leftovers of an aborted earlier flow on the same stack
  var created = null;
  var phone = '';
  for (var attempt = 0; attempt < 4 && !created; attempt++) {
    phone = '+91900005' + String(Math.floor(Math.random() * 10000) + 10000).slice(1);
    var r = http.post(gotrue, { headers: headers, body: JSON.stringify({ phone: phone, phone_confirm: true }) });
    if (r.status === 200 || r.status === 201) created = json(r.body);
  }
  if (!created || !created.id) throw new Error('fixture-pin.js: createUser failed');
  var id = created.id;
  must(http.request(gotrue + '/' + id, {
    method: 'PUT',
    headers: headers,
    body: JSON.stringify({ email: 'u-' + id + '@users.wellnesspass.invalid', email_confirm: true }),
  }), [200], 'set synthetic email');
  must(http.post(rest + 'profiles', {
    headers: headers,
    body: JSON.stringify({ id: id, display_name: TMP_NAME, phone_e164: phone }),
  }), [201], 'insert profile');
  must(http.post(rest + 'auth_pins', {
    headers: headers,
    body: JSON.stringify({ user_id: id, pin_hash: TEMP_PIN_HASH, must_change_pin: true }),
  }), [201], 'insert auth_pins');
  output.tmpPhone = phone;
  output.tmpLocal = phone.slice(3);
} else if (ACTION === 'delete_temp') {
  deleteTemps();
} else if (ACTION === 'reset') {
  if (!/^e2e-center(-b)?$/.test(CENTER)) throw new Error('fixture-pin.js: CENTER must be a fixture center slug');
  var userId = oneId('profiles?select=id&phone_e164=eq.' + encodeURIComponent(fixturePhone()), 'profile');
  var actorId = oneId('profiles?select=id&phone_e164=eq.' + encodeURIComponent(PLATFORM_ADMIN_FIXTURE), 'platform admin');
  var centerId = oneId('centers?select=id&slug=eq.' + encodeURIComponent(CENTER), 'center');
  var res = must(http.post(rest + 'rpc/admin_reset_pin', {
    headers: headers,
    body: JSON.stringify({
      p_actor: actorId,
      p_request_id: uuid(),
      p_request_hash: hex(64),
      p_center_id: centerId,
      p_user_id: userId,
      p_temp_pin_hash: TEMP_PIN_HASH,
      p_reason: 'Maestro reset test',
    }),
  }), [200], 'admin_reset_pin');
  var body = json(res.body);
  if (!body || body.ok !== true) throw new Error('fixture-pin.js: admin_reset_pin returned ' + res.body);
} else if (ACTION === 'restore') {
  var target = oneId('profiles?select=id&phone_e164=eq.' + encodeURIComponent(fixturePhone()), 'profile');
  var source = oneId('profiles?select=id&phone_e164=eq.' + encodeURIComponent(MEMBER_FIXTURE), 'member fixture');
  var pins = rows('auth_pins?select=pin_hash&user_id=eq.' + source, 'fixture hash');
  if (pins.length !== 1) throw new Error('fixture-pin.js: fixture hash not found');
  patch('auth_pins?user_id=eq.' + target, {
    pin_hash: pins[0].pin_hash,
    must_change_pin: false,
    failed_attempts: 0,
    locked_until: null,
    updated_at: new Date().toISOString(),
  }, 'restore fixture PIN');
} else {
  throw new Error('fixture-pin.js: ACTION must be create_temp, delete_temp, reset or restore');
}
output.fixturePin = ACTION + ' ok';
