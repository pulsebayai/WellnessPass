// 05 B8 — Maestro runScript helper (test-only) for the staff queue flows (spec Test strategy §5, AC-33, UX-AC-3/7/9/12/14).
// EPHEMERAL CI stack only: the same globals and the same localhost guard as checkin.js / member-wallet.js /
// fixture-role.js. Pool accounts are made, attached and granted with checkin.js (create_pool / attach / grant); this
// script never creates an account and never deletes anything.
// Data hygiene (docs/test-data.md "Queue actions (05)", D-38, O-5):
//   - every member it acts for is a MEMBER-POOL account (+91 90000 6xxxx–9xxxx, "E2E Tmp Maestro Member <n>"); any
//     other phone is refused, so a fixture wallet (…0001/…0002) is never checked in, cancelled or refunded;
//   - a check-in, `tea_done` and every `my_visits` read run with the pool member's OWN session (pin-login +
//     FIXTURE_PIN), never the service key; that session is signed out afterwards (scope local, so the app's session
//     on the emulator is untouched);
//   - `end` (flow clean-up) ends a pool member's still-active visit at CENTER through queue_cancel_visit, no refund,
//     actor = the fixture staff of that center, so every visit a 05 flow starts is ended and the pool stays reusable.
// M-4 (04 B10b): a failure names what failed, the HTTP status and at most a string `code` / `error_code`; a response
// body, a phone, a name, a PIN or a token is never printed.
// Inputs (runScript env): ACTION and
//   checkin       PHONE, CENTER [, AS]  → O-5 guard (no active visit anywhere), then pin-login + member-checkin
//                                         (Ginger, Hot, Vanilla). Sets output.token ("012"), output.tokenSpoken
//                                         ("0 1 2"), output.visitId; with AS also output.<AS>Token, <AS>TokenSpoken,
//                                         <AS>VisitId.
//   tea_done      PHONE, CENTER         → as the member: reads its active visit at CENTER from my_visits (tea must be
//                                         `served`), then queue-action {action:'tea_done'}; must answer ok:true.
//   expect_visit  PHONE, CENTER, TOKEN, STATUS [, TEA, SHAKE, REFUNDED] → as the member: exactly one my_visits row at
//                                         CENTER with that token today; its status (and tea_state / shake_state /
//                                         refunded when given) must equal the inputs. Sets output.visitId.
//   counts        CENTER [, FILTER]     → the tab badges the Queue of the fixture staff of CENTER should show today
//                                         (active visits of the current IST service day, as staff_queue; 11 B7, ux §2b
//                                         as built in B2: QueueScreen `badge`): FILTER mine (default) or all.
//                                         output.teaCount = teas queued + (mine: teas preparing/ready owned by the
//                                         fixture staff | all: every tea preparing/ready); output.shakeCount = the
//                                         same rule for shakes; output.postServeCount = served teas whose shake is
//                                         still locked (no filter). (05–11-A waitingCount/waitingPart retired: the
//                                         Shake tab no longer has a Waiting-for-tea section.) 11 B9: also
//                                         output.teaTab / shakeTab / postServeTab = the exact spoken tab labels
//                                         ("Tea counter, 1 token", "Post-serve, 2 teas waiting for Tea done"; N-4).
//   end           PHONE, CENTER         → clean-up: the pool member's active visits at CENTER are cancelled without
//                                         refund (reason "Maestro clean-up"); none → nothing. Never fails on "none".
// 07-B B10b (spec-07b Test strategy §8, UX-AC-B4/B12/B13; D-65). Guest visits have no account, so these three actions
// read and end visits through the service role only, on the ephemeral stack (guard above), at E2E Center only
// (`e2e-center`; any other CENTER is refused), with the fixture staff …0002 as the clean-up actor. They never touch a
// member, a membership or a wallet, and print nothing.
//   last_guest    CENTER                → exactly ONE active guest visit at CENTER today (the flow's own: every guest
//                                         flow runs end_guests first), else fails. Sets output.gToken ("015"),
//                                         output.gTokenSpoken ("0 1 5"), output.gVisitId.
//   expect_guest  CENTER, TOKEN, STATUS [, END_REASON, TEA, SHAKE] → exactly one guest visit at CENTER today with that
//                                         token; its status (and end_reason / tea state / shake state when given) must
//                                         equal the inputs, and it must have NO credit_ledger row (D-65).
//   end_guests    CENTER                → clean-up: every still-active guest visit at CENTER is cancelled through
//                                         queue_cancel_visit, refund false (a guest is never refundable, D-55 amended),
//                                         reason "Maestro clean-up", actor = the fixture staff; none → nothing. Sets
//                                         output.endedGuests.
// 11 A8 (spec Test strategy §5 "FIFO and one-open hygiene"; E-16 compat). Strict FIFO start and the one-open-token
// rule (AC-4/AC-7) mean a queued order or an open token left by an earlier flow would block this flow's own tokens, so
// every staff queue flow drains E2E Center in onFlowStart and onFlowComplete. Service role, ephemeral stack (guard
// above), E2E Center only, actor = the fixture staff …0002, prints nothing.
//   drain         CENTER                → every active visit at CENTER (any service day) is cancelled through
//                                         queue_cancel_visit, refund false, reason "Maestro clean-up": guest visits
//                                         and member-pool visits only (a visit of any other membership fails the
//                                         step, never cancelled); then no open order (preparing/ready) may still be
//                                         owned by the fixture staff, else it fails. A visit that ended meanwhile
//                                         (visit_not_active) counts as drained. Sets output.drained.
// 11 B2 (spec Test strategy §5 "One emulator = one UI user", C-1; ux §9 fixtures): the colleague of the signed-in
// fixture staff …0002 is a POOL staff member "E2E Tmp Maestro Staff <n>" (+91 90000 6xxxx–9xxxx, made by
// checkin.js create_pool, fixture PIN, never a membership, never deleted) acting through queue-action with its OWN
// session (pin-login + FIXTURE_PIN, signed out afterwards, scope local). E2E Center only (`guestCenterId()` first),
// ephemeral stack only (guard above), prints nothing; a failure names the status and the code only.
//   staff_create  PHONE, CENTER         → PHONE must be a fresh pool account ("E2E Tmp Maestro Member <n>" or already
//                                         "E2E Tmp Maestro Staff <n>") with NO membership anywhere; renames it to
//                                         "E2E Tmp Maestro Staff <n>" and gives it one active `staff` role at E2E
//                                         Center (service role, as checkin.js staff_role). Sets output.staffName,
//                                         output.staffPhone.
//   start_as      PHONE, CENTER, TOKEN, KIND (tea|shake)              → as that staff member: queue-action
//                                         {action:'start', orderId} for KIND of today's active visit TOKEN at the
//                                         centre; must answer ok:true (not a noop).
//   step_as       PHONE, CENTER, TOKEN, KIND, EXPECTED (preparing|ready|served) → as that staff member: queue-action
//                                         {action:'step', orderId, expectedState: EXPECTED}; must answer ok:true.
// 11 B4 (spec Test strategy §5 staff-takeover; ux §2e, §2h; UX-AC-10): the colleague takes over the UI user's token.
//   takeover_as   PHONE, CENTER, TOKEN, KIND (tea|shake)              → as that pool staff member: reads the order's
//                                         current owner (service role; the order must be preparing/ready with an
//                                         owner that is not the pool staff), then queue-action {action:'takeover',
//                                         orderId, expectedOwnerId: <that owner>}; must answer ok:true (not a noop).
/* global http, output, SUPABASE_URL, SERVICE_ROLE_KEY, FIXTURE_PIN, ACTION, AS, PHONE, CENTER, TOKEN, STATUS, TEA, SHAKE, REFUNDED, END_REASON, KIND, EXPECTED, FILTER */
if (typeof SUPABASE_URL === 'undefined' || typeof SERVICE_ROLE_KEY === 'undefined' || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error('queue.js needs maestro -e SUPABASE_URL=... -e SERVICE_ROLE_KEY=... (android-e2e.yml)');
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error('queue.js runs only against the local ephemeral stack');
}

var POOL_PHONE = /^\+9190000[6-9]\d{4}$/;
var POOL_NAME_PREFIX = 'E2E Tmp Maestro Member ';
// 11 B2: pool staff (the colleague in staff-fifo / staff-takeover); never gets a membership.
var STAFF_NAME_PREFIX = 'E2E Tmp Maestro Staff ';
// Fixture staff per fixture center (docs/test-data.md): the actor of a clean-up cancel.
var STAFF = { 'e2e-center': '+919000000002', 'e2e-center-b': '+919000000005' };
// Fixture centers are Asia/Kolkata (UTC+05:30, no DST): the service day staff_queue shows.
var IST_OFFSET_MS = 330 * 60 * 1000;
// Seeded placeholder menu (scripts/menu-default.ts) used by a script check-in.
var ORDER_CODES = { tea_flavor: 'ginger', tea_temperature: 'hot', shake: 'vanilla' };
var VISIT_STATUSES = ['active', 'completed', 'cancelled'];
var ORDER_STATES = ['locked', 'queued', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
var END_REASONS = ['served', 'staff_cancelled', 'day_closed'];
// 07-B: guest visits are made and ended only at E2E Center (spec-07b §B9 fixtures; docs/test-data.md).
var GUEST_CENTER = 'e2e-center';

var service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
  'Content-Type': 'application/json',
};
var rest = SUPABASE_URL + '/rest/v1/';
var functions = SUPABASE_URL + '/functions/v1/';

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
    throw new Error('queue.js: ' + what + ' failed ' + r.status + code);
  }
  return r;
}
function parse(r, what) {
  try {
    return JSON.parse(r.body);
  } catch (notJson) {
    void notJson;
    throw new Error('queue.js: ' + what + ' answered non-JSON');
  }
}
function rows(path, what, headers) {
  var list = parse(must(http.get(rest + path, { headers: headers || service }), [200], what), what);
  if (!Array.isArray(list)) throw new Error('queue.js: ' + what + ' answered no list');
  return list;
}
function one(path, what, headers) {
  var list = rows(path, what, headers);
  if (list.length !== 1) throw new Error('queue.js: expected 1 ' + what + ', got ' + list.length);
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
    throw new Error('queue.js: PHONE must be a +91 90000 6xxxx–9xxxx pool number (never a fixture)');
  }
  return PHONE;
}
function centerSlug() {
  if (typeof CENTER === 'undefined' || !STAFF[CENTER]) throw new Error('queue.js: CENTER must be a fixture center slug');
  return CENTER;
}
function centerId() {
  return one('centers?select=id&slug=eq.' + encodeURIComponent(centerSlug()), 'center').id;
}
/** Pool profile of PHONE; refuses anything not named "E2E Tmp Maestro Member …". */
function poolProfile() {
  var p = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool profile');
  if (String(p.display_name).indexOf(POOL_NAME_PREFIX) !== 0) throw new Error('queue.js: not a Maestro pool account');
  return p;
}
/** The pool account's membership at CENTER (re-checks the pool phone on the membership row itself). */
function poolMembership(userId, cid) {
  var m = one('center_memberships?select=id,phone_e164&user_id=eq.' + userId + '&center_id=eq.' + cid, 'pool membership');
  if (!POOL_PHONE.test(String(m.phone_e164))) throw new Error('queue.js: queue writes accept member-pool memberships only');
  return m.id;
}
/** 07-B guest actions: CENTER must be E2E Center (never e2e-center-b, never a pool or hosted center). */
function guestCenterId() {
  if (typeof CENTER === 'undefined' || CENTER !== GUEST_CENTER) throw new Error('queue.js: guest actions run at e2e-center only');
  return one('centers?select=id&slug=eq.' + GUEST_CENTER, 'center').id;
}
function tokenText(tokenNo) {
  if (!(tokenNo >= 1 && tokenNo <= 9999)) throw new Error('queue.js: token out of range ' + tokenNo);
  var t = String(tokenNo);
  while (t.length < 3) t = '0' + t;
  return t;
}
function istToday() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
function setToken(tokenNo, visitId) {
  if (!(tokenNo >= 1 && tokenNo <= 9999)) throw new Error('queue.js: token out of range ' + tokenNo);
  var t = String(tokenNo);
  while (t.length < 3) t = '0' + t;
  var spoken = t.split('').join(' ');
  output.token = t;
  output.tokenSpoken = spoken;
  output.visitId = visitId;
  if (typeof AS !== 'undefined' && AS) {
    if (!/^[a-z][a-zA-Z0-9]{0,15}$/.test(AS)) throw new Error('queue.js: bad AS');
    output[AS + 'Token'] = t;
    output[AS + 'TokenSpoken'] = spoken;
    output[AS + 'VisitId'] = visitId;
  }
}

/** Runs fn(userHeaders) with the pool member's own session, then signs that session out (scope local). */
function asMember(fn) {
  if (typeof FIXTURE_PIN === 'undefined' || !/^\d{6}$/.test(String(FIXTURE_PIN))) throw new Error('queue.js: needs FIXTURE_PIN');
  var login = must(http.post(functions + 'pin-login', {
    headers: { apikey: SERVICE_ROLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: poolPhone().slice(3), pin: String(FIXTURE_PIN) }),
  }), [200], 'pin-login');
  var session = parse(login, 'pin-login');
  if (!session || typeof session.access_token !== 'string') throw new Error('queue.js: pin-login returned no session');
  var user = {
    apikey: SERVICE_ROLE_KEY,
    Authorization: 'Bearer ' + session.access_token,
    'Content-Type': 'application/json',
  };
  try {
    return fn(user);
  } finally {
    http.post(SUPABASE_URL + '/auth/v1/logout?scope=local', { headers: user, body: '{}' });
  }
}
/** A queue-action / member-checkin answer: 200 with ok:true, else a failure naming the status and the code only. */
function accepted(r, what) {
  must(r, [200], what);
  var body = parse(r, what);
  if (!body || body.ok !== true) {
    throw new Error('queue.js: ' + what + ' refused' + (body && typeof body.code === 'string' ? ' ' + body.code : ''));
  }
  return body;
}
function noActiveVisit(userId) {
  var active = rows('visits?select=id&status=eq.active&user_id=eq.' + userId, 'active visits');
  if (active.length !== 0) throw new Error('queue.js: O-5 leftover: pool member already has ' + active.length + ' active visit(s)');
}

if (ACTION === 'checkin') {
  var member = poolProfile();
  var ccid = centerId();
  poolMembership(member.id, ccid);
  noActiveVisit(member.id);
  var items = {};
  var menu = rows('menu_items?select=id,kind,code&is_active=eq.true&center_id=eq.' + ccid, 'menu');
  for (var i = 0; i < menu.length; i++) {
    if (ORDER_CODES[menu[i].kind] === menu[i].code) items[menu[i].kind] = menu[i].id;
  }
  if (!items.tea_flavor || !items.tea_temperature || !items.shake) throw new Error('queue.js: seeded menu items missing');
  var placed = asMember(function (user) {
    return accepted(http.post(functions + 'member-checkin', {
      headers: user,
      body: JSON.stringify({
        idempotencyKey: uuid(),
        centerSlug: centerSlug(),
        teaFlavorId: items.tea_flavor,
        surprise: false,
        temperatureId: items.tea_temperature,
        shakeId: items.shake,
      }),
    }), 'member-checkin');
  });
  if (typeof placed.tokenNo !== 'number' || typeof placed.visitId !== 'string') throw new Error('queue.js: member-checkin answer has no token');
  setToken(placed.tokenNo, placed.visitId);
} else if (ACTION === 'tea_done') {
  var tm = poolProfile();
  var tcid = centerId();
  poolMembership(tm.id, tcid);
  asMember(function (user) {
    var v = one('my_visits?select=visit_id,tea_state&status=eq.active&center_id=eq.' + tcid, 'active my_visits row', user);
    if (v.tea_state !== 'served') throw new Error('queue.js: tea_done needs tea served, is ' + String(v.tea_state));
    accepted(http.post(functions + 'queue-action', {
      headers: user,
      body: JSON.stringify({ action: 'tea_done', idempotencyKey: uuid(), visitId: v.visit_id }),
    }), 'queue-action tea_done');
  });
} else if (ACTION === 'expect_visit') {
  var em = poolProfile();
  var ecid = centerId();
  poolMembership(em.id, ecid);
  var tokenNo = parseInt(String(TOKEN), 10);
  if (!(tokenNo >= 1 && tokenNo <= 9999)) throw new Error('queue.js: TOKEN must be 1–9999');
  if (VISIT_STATUSES.indexOf(String(STATUS)) < 0) throw new Error('queue.js: STATUS must be active, completed or cancelled');
  var row = asMember(function (user) {
    return one('my_visits?select=visit_id,status,tea_state,shake_state,refunded,is_current_day&center_id=eq.' + ecid +
      '&token_no=eq.' + tokenNo + '&is_current_day=is.true', 'my_visits row for the token', user);
  });
  var problems = [];
  if (row.status !== STATUS) problems.push('status ' + String(row.status) + ' (want ' + STATUS + ')');
  if (typeof TEA !== 'undefined' && TEA) {
    if (ORDER_STATES.indexOf(String(TEA)) < 0) throw new Error('queue.js: bad TEA');
    if (row.tea_state !== TEA) problems.push('tea ' + String(row.tea_state) + ' (want ' + TEA + ')');
  }
  if (typeof SHAKE !== 'undefined' && SHAKE) {
    if (ORDER_STATES.indexOf(String(SHAKE)) < 0) throw new Error('queue.js: bad SHAKE');
    if (row.shake_state !== SHAKE) problems.push('shake ' + String(row.shake_state) + ' (want ' + SHAKE + ')');
  }
  if (typeof REFUNDED !== 'undefined' && REFUNDED) {
    if (REFUNDED !== 'true' && REFUNDED !== 'false') throw new Error('queue.js: REFUNDED must be true or false');
    if (String(row.refunded) !== REFUNDED) problems.push('refunded ' + String(row.refunded) + ' (want ' + REFUNDED + ')');
  }
  if (problems.length) throw new Error('queue.js: visit ' + tokenNo + ': ' + problems.join(', '));
  output.visitId = row.visit_id;
} else if (ACTION === 'counts') {
  var qcid = centerId();
  var qfilter = typeof FILTER !== 'undefined' && FILTER ? String(FILTER) : 'mine';
  if (qfilter !== 'mine' && qfilter !== 'all') throw new Error('queue.js: FILTER must be mine or all');
  var qme = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(STAFF[centerSlug()]), 'fixture staff').id;
  var visits = rows('visits?select=id&status=eq.active&center_id=eq.' + qcid + '&service_day=eq.' + istToday(), 'active visits today');
  var tea = 0;
  var shake = 0;
  var postServe = 0;
  if (visits.length) {
    var ids = visits.map(function (v) { return v.id; }).join(',');
    var orders = rows('orders?select=visit_id,kind,state,owner_id&visit_id=in.(' + ids + ')', 'orders');
    var byVisit = {};
    for (var o = 0; o < orders.length; o++) {
      byVisit[orders[o].visit_id] = byVisit[orders[o].visit_id] || {};
      byVisit[orders[o].visit_id][orders[o].kind] = orders[o];
    }
    var counted = function (ord) {
      if (!ord) return false;
      if (ord.state === 'queued') return true;
      if (ord.state !== 'preparing' && ord.state !== 'ready') return false;
      return qfilter === 'all' || ord.owner_id === qme;
    };
    for (var k = 0; k < visits.length; k++) {
      var st = byVisit[visits[k].id] || {};
      if (counted(st.tea)) tea++;
      if (counted(st.shake)) shake++;
      if (st.tea && st.tea.state === 'served' && st.shake && st.shake.state === 'locked') postServe++;
    }
  }
  output.teaCount = String(tea);
  output.shakeCount = String(shake);
  output.postServeCount = String(postServe);
  // 11 B9 (designer ruling N-4, ux §2b / §7 queue.plural): the exact spoken tab labels, singular at n = 1 and plural
  // for every other n (0 included), so flows match the label the app renders without a `tokens?` alternation.
  var noun = function (n, one, many) { return n === 1 ? one : many; };
  output.teaTab = 'Tea counter, ' + tea + ' ' + noun(tea, 'token', 'tokens');
  output.shakeTab = 'Shake counter, ' + shake + ' ' + noun(shake, 'token', 'tokens');
  output.postServeTab = 'Post-serve, ' + postServe + ' ' + noun(postServe, 'tea', 'teas') + ' waiting for Tea done';
} else if (ACTION === 'end') {
  var xm = poolProfile();
  var xcid = centerId();
  poolMembership(xm.id, xcid);
  var open = rows('visits?select=id&status=eq.active&user_id=eq.' + xm.id + '&center_id=eq.' + xcid, 'active visits');
  if (open.length) {
    var actor = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(STAFF[centerSlug()]), 'fixture staff').id;
    for (var x = 0; x < open.length; x++) {
      var res = parse(must(http.post(rest + 'rpc/queue_cancel_visit', {
        headers: service,
        body: JSON.stringify({
          p_actor: actor,
          p_request_id: uuid(),
          p_request_hash: hex(64),
          p_visit_id: open[x].id,
          p_reason: 'Maestro clean-up',
          p_refund: false,
        }),
      }), [200], 'queue_cancel_visit'), 'queue_cancel_visit');
      if (!res || res.ok !== true) {
        throw new Error('queue.js: clean-up cancel refused' + (res && typeof res.code === 'string' ? ' ' + res.code : ''));
      }
    }
  }
  output.ended = String(open.length);
} else if (ACTION === 'last_guest') {
  var lgcid = guestCenterId();
  var lg = rows('visits?select=id,token_no&kind=eq.guest&status=eq.active&center_id=eq.' + lgcid +
    '&service_day=eq.' + istToday(), 'active guest visits today');
  if (lg.length !== 1) throw new Error('queue.js: expected 1 active guest visit at the center today, got ' + lg.length);
  output.gToken = tokenText(lg[0].token_no);
  output.gTokenSpoken = output.gToken.split('').join(' ');
  output.gVisitId = lg[0].id;
} else if (ACTION === 'expect_guest') {
  var egcid = guestCenterId();
  var gTokenNo = parseInt(String(TOKEN), 10);
  if (!(gTokenNo >= 1 && gTokenNo <= 9999)) throw new Error('queue.js: TOKEN must be 1–9999');
  if (VISIT_STATUSES.indexOf(String(STATUS)) < 0) throw new Error('queue.js: STATUS must be active, completed or cancelled');
  var gv = one('visits?select=id,kind,status,end_reason&kind=eq.guest&center_id=eq.' + egcid + '&token_no=eq.' + gTokenNo +
    '&service_day=eq.' + istToday(), 'guest visit for the token');
  var gProblems = [];
  if (gv.kind !== 'guest') gProblems.push('kind ' + String(gv.kind));
  if (gv.status !== STATUS) gProblems.push('status ' + String(gv.status) + ' (want ' + STATUS + ')');
  if (typeof END_REASON !== 'undefined' && END_REASON) {
    if (END_REASONS.indexOf(String(END_REASON)) < 0) throw new Error('queue.js: bad END_REASON');
    if (gv.end_reason !== END_REASON) gProblems.push('end_reason ' + String(gv.end_reason) + ' (want ' + END_REASON + ')');
  }
  var gOrders = rows('orders?select=kind,state&visit_id=eq.' + gv.id, 'guest orders');
  var gState = {};
  for (var go = 0; go < gOrders.length; go++) gState[gOrders[go].kind] = gOrders[go].state;
  if (gOrders.length !== 2 || !gState.tea || !gState.shake) gProblems.push('orders ' + gOrders.length + ' (want 1 tea + 1 shake)');
  if (typeof TEA !== 'undefined' && TEA) {
    if (ORDER_STATES.indexOf(String(TEA)) < 0) throw new Error('queue.js: bad TEA');
    if (gState.tea !== TEA) gProblems.push('tea ' + String(gState.tea) + ' (want ' + TEA + ')');
  }
  if (typeof SHAKE !== 'undefined' && SHAKE) {
    if (ORDER_STATES.indexOf(String(SHAKE)) < 0) throw new Error('queue.js: bad SHAKE');
    if (gState.shake !== SHAKE) gProblems.push('shake ' + String(gState.shake) + ' (want ' + SHAKE + ')');
  }
  // D-65: a guest visit never has a ledger row.
  var gLedger = rows('credit_ledger?select=id&visit_id=eq.' + gv.id, 'guest ledger rows');
  if (gLedger.length !== 0) gProblems.push('ledger rows ' + gLedger.length + ' (want 0)');
  if (gProblems.length) throw new Error('queue.js: guest visit ' + gTokenNo + ': ' + gProblems.join(', '));
  output.gVisitId = gv.id;
} else if (ACTION === 'end_guests') {
  var xgcid = guestCenterId();
  var gOpen = rows('visits?select=id&kind=eq.guest&status=eq.active&center_id=eq.' + xgcid, 'active guest visits');
  if (gOpen.length) {
    var gActor = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(STAFF[GUEST_CENTER]), 'fixture staff').id;
    for (var gx = 0; gx < gOpen.length; gx++) {
      var gRes = parse(must(http.post(rest + 'rpc/queue_cancel_visit', {
        headers: service,
        body: JSON.stringify({
          p_actor: gActor,
          p_request_id: uuid(),
          p_request_hash: hex(64),
          p_visit_id: gOpen[gx].id,
          p_reason: 'Maestro clean-up',
          p_refund: false,
        }),
      }), [200], 'queue_cancel_visit (guest)'), 'queue_cancel_visit (guest)');
      if (!gRes || gRes.ok !== true) {
        throw new Error('queue.js: guest clean-up cancel refused' + (gRes && typeof gRes.code === 'string' ? ' ' + gRes.code : ''));
      }
    }
  }
  output.endedGuests = String(gOpen.length);
} else if (ACTION === 'drain') {
  var dcid = guestCenterId();
  var dActor = one('profiles?select=id&phone_e164=eq.' + encodeURIComponent(STAFF[GUEST_CENTER]), 'fixture staff').id;
  var dOpen = rows('visits?select=id,kind,membership_id&status=eq.active&center_id=eq.' + dcid, 'active visits at the center');
  var drained = 0;
  for (var dx = 0; dx < dOpen.length; dx++) {
    if (dOpen[dx].kind !== 'guest') {
      var dm = one('center_memberships?select=phone_e164&id=eq.' + dOpen[dx].membership_id, 'membership of an active visit');
      if (!POOL_PHONE.test(String(dm.phone_e164))) throw new Error('queue.js: drain found an active visit outside the member pool');
    }
    var dRes = parse(must(http.post(rest + 'rpc/queue_cancel_visit', {
      headers: service,
      body: JSON.stringify({
        p_actor: dActor,
        p_request_id: uuid(),
        p_request_hash: hex(64),
        p_visit_id: dOpen[dx].id,
        p_reason: 'Maestro clean-up',
        p_refund: false,
      }),
    }), [200], 'queue_cancel_visit (drain)'), 'queue_cancel_visit (drain)');
    if (!dRes || (dRes.ok !== true && dRes.code !== 'visit_not_active')) {
      throw new Error('queue.js: drain cancel refused' + (dRes && typeof dRes.code === 'string' ? ' ' + dRes.code : ''));
    }
    drained++;
  }
  var stillOpen = rows('orders?select=id&owner_id=eq.' + dActor + '&state=in.(preparing,ready)', 'open orders of the fixture staff');
  if (stillOpen.length !== 0) throw new Error('queue.js: drain left ' + stillOpen.length + ' open order(s) owned by the fixture staff');
  output.drained = String(drained);
} else if (ACTION === 'staff_create') {
  var sccid = guestCenterId();
  var sp = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool profile');
  var sname = String(sp.display_name);
  var sn = '';
  if (sname.indexOf(POOL_NAME_PREFIX) === 0) sn = sname.slice(POOL_NAME_PREFIX.length);
  else if (sname.indexOf(STAFF_NAME_PREFIX) === 0) sn = sname.slice(STAFF_NAME_PREFIX.length);
  else throw new Error('queue.js: staff_create needs a Maestro pool account');
  if (!/^\d{1,6}$/.test(sn)) throw new Error('queue.js: staff_create: unexpected pool name suffix');
  // A staff pool account never holds a wallet (D-38: memberships are never deleted).
  if (rows('center_memberships?select=id&user_id=eq.' + sp.id, 'memberships of the pool staff').length !== 0) {
    throw new Error('queue.js: staff_create: the pool account already has a membership');
  }
  var staffName = STAFF_NAME_PREFIX + sn;
  if (sname !== staffName) {
    must(http.request(rest + 'profiles?id=eq.' + sp.id, {
      method: 'PATCH',
      headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ display_name: staffName }),
    }), [204], 'rename pool staff');
  }
  if (rows('role_assignments?select=id&revoked_at=is.null&user_id=eq.' + sp.id + '&center_id=eq.' + sccid, 'staff role').length === 0) {
    must(http.post(rest + 'role_assignments', {
      headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: sp.id, role: 'staff', center_id: sccid }),
    }), [201], 'insert pool staff role');
  }
  output.staffName = staffName;
  output.staffPhone = poolPhone();
} else if (ACTION === 'start_as' || ACTION === 'step_as') {
  var acid = guestCenterId();
  var ap = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool staff profile');
  if (String(ap.display_name).indexOf(STAFF_NAME_PREFIX) !== 0) throw new Error('queue.js: ' + ACTION + ' acts only as a Maestro pool staff member');
  if (rows('role_assignments?select=id&revoked_at=is.null&role=eq.staff&user_id=eq.' + ap.id + '&center_id=eq.' + acid, 'staff role').length !== 1) {
    throw new Error('queue.js: ' + ACTION + ': the pool staff has no active staff role at the center');
  }
  if (KIND !== 'tea' && KIND !== 'shake') throw new Error('queue.js: KIND must be tea or shake');
  var aTokenNo = parseInt(String(TOKEN), 10);
  if (!(aTokenNo >= 1 && aTokenNo <= 9999)) throw new Error('queue.js: TOKEN must be 1–9999');
  var av = one('visits?select=id&status=eq.active&center_id=eq.' + acid + '&token_no=eq.' + aTokenNo +
    '&service_day=eq.' + istToday(), 'active visit for the token');
  var ao = one('orders?select=id&visit_id=eq.' + av.id + '&kind=eq.' + KIND, 'order of the visit');
  var abody = { idempotencyKey: uuid(), orderId: ao.id };
  if (ACTION === 'start_as') {
    abody.action = 'start';
  } else {
    if (EXPECTED !== 'preparing' && EXPECTED !== 'ready' && EXPECTED !== 'served') {
      throw new Error('queue.js: EXPECTED must be preparing, ready or served');
    }
    abody.action = 'step';
    abody.expectedState = EXPECTED;
  }
  var aAnswer = asMember(function (user) {
    return accepted(http.post(functions + 'queue-action', { headers: user, body: JSON.stringify(abody) }), 'queue-action ' + abody.action);
  });
  if (aAnswer.noop === true) throw new Error('queue.js: ' + ACTION + ' was a noop');
  output.acted = ACTION + ' ' + KIND + ' ' + tokenText(aTokenNo);
} else if (ACTION === 'takeover_as') {
  var tkCid = guestCenterId();
  var xp = one('profiles?select=id,display_name&phone_e164=eq.' + encodeURIComponent(poolPhone()), 'pool staff profile');
  if (String(xp.display_name).indexOf(STAFF_NAME_PREFIX) !== 0) throw new Error('queue.js: takeover_as acts only as a Maestro pool staff member');
  if (rows('role_assignments?select=id&revoked_at=is.null&role=eq.staff&user_id=eq.' + xp.id + '&center_id=eq.' + tkCid, 'staff role').length !== 1) {
    throw new Error('queue.js: takeover_as: the pool staff has no active staff role at the center');
  }
  if (KIND !== 'tea' && KIND !== 'shake') throw new Error('queue.js: KIND must be tea or shake');
  var xTokenNo = parseInt(String(TOKEN), 10);
  if (!(xTokenNo >= 1 && xTokenNo <= 9999)) throw new Error('queue.js: TOKEN must be 1–9999');
  var xv = one('visits?select=id&status=eq.active&center_id=eq.' + tkCid + '&token_no=eq.' + xTokenNo +
    '&service_day=eq.' + istToday(), 'active visit for the token');
  var xo = one('orders?select=id,state,owner_id&visit_id=eq.' + xv.id + '&kind=eq.' + KIND, 'order of the visit');
  if (xo.state !== 'preparing' && xo.state !== 'ready') throw new Error('queue.js: takeover_as: the order is not open');
  if (typeof xo.owner_id !== 'string' || xo.owner_id === xp.id) throw new Error('queue.js: takeover_as: the order has no other owner');
  var xbody = { action: 'takeover', idempotencyKey: uuid(), orderId: xo.id, expectedOwnerId: xo.owner_id };
  var xAnswer = asMember(function (user) {
    return accepted(http.post(functions + 'queue-action', { headers: user, body: JSON.stringify(xbody) }), 'queue-action takeover');
  });
  if (xAnswer.noop === true) throw new Error('queue.js: takeover_as was a noop');
  output.acted = ACTION + ' ' + KIND + ' ' + tokenText(xTokenNo);
} else {
  throw new Error('queue.js: ACTION must be checkin, tea_done, expect_visit, counts, end, last_guest, expect_guest, end_guests, drain, staff_create, start_as, step_as or takeover_as');
}
output.queue = ACTION + ' ok';
