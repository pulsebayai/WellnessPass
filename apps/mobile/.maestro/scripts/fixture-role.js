// 02 step 14 — Maestro runScript helper (test-only). Adds or revokes ONE staff role of a fixture user
// at a fixture center, through PostgREST with the service key of the EPHEMERAL CI stack.
// Inputs (runScript env): ACTION = 'ensure' | 'revoke', PHONE (E.164 fixture), CENTER (fixture slug).
// Globals (maestro -e, wired in android-e2e.yml by the builder): SUPABASE_URL, SERVICE_ROLE_KEY.
/* global http, json, output, SUPABASE_URL, SERVICE_ROLE_KEY, ACTION, PHONE, CENTER */
// Refuses anything but a local stack: never point this at hosted dev/staging/prod.
if (typeof SUPABASE_URL === 'undefined' || typeof SERVICE_ROLE_KEY === 'undefined' || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error('fixture-role.js needs maestro -e SUPABASE_URL=... -e SERVICE_ROLE_KEY=... (android-e2e.yml)');
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error('fixture-role.js runs only against the local ephemeral stack');
}
if (!/^\+9190000000\d\d$/.test(PHONE)) throw new Error('fixture-role.js: PHONE must be a +91 90000 000xx fixture');
if (!/^e2e-center(-b)?$/.test(CENTER)) throw new Error('fixture-role.js: CENTER must be a fixture center slug');

var headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
  'Content-Type': 'application/json',
  Prefer: 'return=minimal',
};
var rest = SUPABASE_URL + '/rest/v1/';

function getOne(path, what) {
  var r = http.get(rest + path, { headers: headers });
  if (r.status !== 200) throw new Error('fixture-role.js: ' + what + ' lookup failed ' + r.status + ' ' + r.body);
  var rows = json(r.body);
  if (rows.length !== 1) throw new Error('fixture-role.js: expected 1 ' + what + ', got ' + rows.length);
  return rows[0].id;
}

var userId = getOne('profiles?select=id&phone_e164=eq.' + encodeURIComponent(PHONE), 'profile');
var centerId = getOne('centers?select=id&slug=eq.' + encodeURIComponent(CENTER), 'center');
var activeFilter = 'role_assignments?user_id=eq.' + userId + '&center_id=eq.' + centerId + '&revoked_at=is.null';

if (ACTION === 'ensure') {
  var existing = http.get(rest + activeFilter + '&select=id', { headers: headers });
  if (existing.status !== 200) throw new Error('fixture-role.js: assignment lookup failed ' + existing.status);
  if (json(existing.body).length === 0) {
    var ins = http.post(rest + 'role_assignments', {
      headers: headers,
      body: JSON.stringify({ user_id: userId, role: 'staff', center_id: centerId }),
    });
    if (ins.status !== 201) throw new Error('fixture-role.js: insert failed ' + ins.status + ' ' + ins.body);
  }
} else if (ACTION === 'revoke') {
  var upd = http.request(rest + activeFilter, {
    method: 'PATCH',
    headers: headers,
    body: JSON.stringify({ revoked_at: new Date().toISOString() }),
  });
  if (upd.status !== 204) throw new Error('fixture-role.js: revoke failed ' + upd.status + ' ' + upd.body);
} else {
  throw new Error('fixture-role.js: ACTION must be ensure or revoke');
}
output.fixtureRole = ACTION + ' ok';
