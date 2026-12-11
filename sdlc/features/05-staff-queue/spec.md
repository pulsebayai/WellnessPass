# Spec: Staff tea and shake queues, visit end, cancel and refund
Intent: ./intent.md (approved, owner 9 Dec 2026; O-1..O-9 as recommended) · Status: approved (owner, 9 Dec 2026 08:46) · Date: 2026-12-09
Drafted by sdlc-architect (technical sections); UX by sdlc-designer (`ux-draft.md`, merged by the orchestrator); Test strategy by sdlc-tester.
Locks: 05 will hold the schema and architecture locks once roadmap PR #74 merges. Until then architecture.md is not edited; its changes are listed under "Proposed architecture changes".
Milestones: **05-A** = migrations M1–M3, Edge Function `queue-action`, the domain queue module, the console token column and nightly checks. It can merge alone and holds every 05 migration. **05-B** = the Android staff queue, the staff active center, the cancel/refund sheet, the "Not served" list and the member "Done with tea". 05-B has no migration and no native change, and ships by EAS Update on APK 1.1.0.

## User stories & acceptance criteria
**A** = Milestone 05-A. **B** = Milestone 05-B. UX-AC-* are the designer's. "Nothing written" means no new row in `visits`, `orders`, `credit_ledger`, `credit_ledger_notes` or `audit_events`, and no change to a visit or order. For codes returned after the claim, only the idempotency row is written (A-11). "Staff@A" means an actor with an active `staff` or `center_admin` role at active center A.

**Order and visit state machine (server)**
- **AC-1 Staff advance [A] (QUE-02/03).** Given staff@A and an order at A whose visit is `active`, when they call `queue-action` `{action:'advance', orderId, expectedState}` with `expectedState` equal to the order's state, then in one transaction the order moves to `nextStaffState(kind, expectedState)`:
  - tea `queued→preparing`, `preparing→served`, `served→completed`;
  - shake `queued→preparing`, `preparing→served`.

  The new state's timestamp column and `state_changed_at` are set to `now()`, one `order.advanced` audit row is written, and the response is 200 `{ok:true, noop:false, orderId, kind, state, visitId, visitStatus, tokenNo, teaState, shakeState}`. Any other `expectedState` gives 400 `invalid_transition` and writes nothing. This includes shake `locked`, `served`, `completed` and `cancelled`.
- **AC-2 Shake unlock [A] (D-04, intent metric 4).** In the transaction that moves tea to `completed` (staff advance or member `tea_done`), the visit's shake moves `locked→queued` with `queued_at = state_changed_at = now()`. A shake never leaves `locked` in any other way. The DB backstop is AC-13.
- **AC-3 Visit completes [A].** Shake `preparing→served` sets, in the same transaction, the visit to `status='completed'`, `end_reason='served'` and `ended_at=now()`. `response.visitStatus` is `completed`. The member can check in again at A (a new visit, a new debit, the next token).
- **AC-4 Compare-and-set [A] (intent metric 3).**
  - If the order's state at the time of the lock equals the target state, the response is 200 `{ok:true, noop:true, …current}`, with no write and no audit row. Example: member "Done with tea" and staff "Tea done" for the same tea.
  - If the state differs from both `expectedState` and the target, the response is 409 `state_changed` `{currentState, tokenNo, visitStatus}` and nothing is written.
  - If the visit is no longer `active`, the response is 409 `visit_not_active` `{visitStatus, endReason}` and nothing is written.

  All three responses are stored and replayed for their key.
- **AC-5 Races [A].** 20 iterations each (pg via `admin-sql-concurrency`), and 3 over HTTP:
  - Two sessions with different keys send the same `(orderId, expectedState)` concurrently. Result: exactly 1 transition and 1 audit row; the other gets `noop:true`.
  - Two phones acting on one order: **never a skipped edge**, **audit rows = transitions**, and a call whose expected state is stale (the current state at the lock is neither its `expectedState` nor its target, AC-4) always gets `state_changed` with nothing written; a call whose target is already the current state gets `noop:true` (AC-4). Consecutive edges from two phones (phone 1 `queued→preparing`, then phone 2 `preparing→served`) are legitimate, and both succeed.
  - Member `tea_done` concurrent with staff advance `served→completed` gives 1 write, and the shake is unlocked once.
  - Advance concurrent with cancel: either the advance wins and the cancel then cancels the remaining open orders, or the cancel wins and the advance gets `visit_not_active`. There is never a cancelled visit with an open order, and never a completed visit with an unserved shake.
- **AC-6 Idempotent [A].** The same key and the same body sent 5×, sequentially and concurrently, give 1 transition, 1 audit row and identical responses. The same key with a different body gives 409 `idempotency_conflict` and nothing written. Keys are per actor (D-48).
- **AC-7 Caller and authZ [A].**
  - A missing, malformed, expired or signed-out bearer gets 401 `unauthorized` (`getUser`, D-34 parity).
  - A pending PIN change gets 403 `pin_change_required`.
  - More than 120 calls per 60 s per actor gets 429 `rate_limited`. A non-POST gets 405.
  - An unknown order or visit id gets 404 `not_found`.
  - These callers get 403 `forbidden`: staff of another center, a member, a center admin of B, and a platform admin with no staff/center_admin role at A. The matrix has PA "—" for queue actions.
  - An inactive center gets 403 `forbidden` before the claim (its roles grant nothing), or 409 `center_inactive` (stored) when the deactivation committed while the call was in flight.
  - Staff may advance or cancel orders of their **own** visit. Refunding it is refused (AC-11).

**Member "Done with tea"**
- **AC-8 [A] (D-04, O-4).** Given member M with own active visit V at A whose tea is `served`, when M calls `{action:'tea_done', visitId}`, then tea becomes `completed`, the shake becomes `queued` (AC-2), and one `order.advanced` audit row is written with `actor_role='self'`. The response has the AC-1 shape.
  - Tea already `completed`: `noop:true`.
  - Tea `queued` or `preparing`: `state_changed`.
  - Visit not active: `visit_not_active`.
  - The visit is someone else's or unknown: `not_found`, nothing written.
  - Inactive center: `center_inactive`.
  - A paused membership is allowed.

**Cancel and refund**
- **AC-9 Cancel [A] (O-1 staff cancel, D-03).** Given staff@A and an active visit V at A, when they call `{action:'cancel', visitId, reason, refund:false}`, then:
  - every order of V in `locked`, `queued` or `preparing` becomes `cancelled` (`cancelled_at = now()`);
  - a tea already `served` or `completed` keeps its state;
  - V becomes `cancelled`, `end_reason='staff_cancelled'`, `ended_at=now()`;
  - one `visit.cancelled` audit row is written with the reason;
  - there is **no refund**, and the debit stays.

  Response 200 `{ok:true, visitId, tokenNo, visitStatus:'cancelled', endReason, teaState, shakeState, refundEntryId:null}`. A reason that is null or has a trimmed length outside 3–200 gets 400 `reason_required`. `refund` not a boolean gets 400 `invalid_request`. V not active gets 409 `visit_not_active`. All of these write nothing.
- **AC-10 Refund [A] (O-2, O-3 (a)).**
  - **Cancel with refund.** `{action:'cancel', visitId, reason, refund:true}` cancels as in AC-9 and, in the same transaction, writes:
    - one `refund` ledger row (+1, `visit_id` = V, same membership);
    - one `credit_ledger_notes` row (reason, actor, `actor_role` staff|center_admin, `request_id`);
    - **one** audit row `visit.cancelled` whose `after.refund_entry_id` is the refund id.

    `refundEntryId` is returned and the member's balance is SUM + 1.
  - **Refund of a cancelled visit.** `{action:'refund', visitId, reason}` on a visit that is already `cancelled` (staff-cancelled or day-closed) writes one refund row, one notes row and one `credit.refunded` audit row. Response 200 `{ok:true, entryId, visitId, tokenNo}`.
  - Neither response returns a balance to staff (O-5).
  - The member sees the refund in `ledger_history`, with `visit_token_no` and without reason or actor (D-36).
- **AC-11 Refund refusals [A].**
  - The visit's member is the actor (D-41): 403 `forbidden`, nothing written. This applies to `refund`, and to `cancel` with `refund:true`; a cancel without refund of one's own visit is accepted.
  - The visit is `active`, for `action:'refund'`: 409 `not_refundable` `{visitStatus}`.
  - The visit is `completed` (shake served): 409 `not_refundable`. Refunds of served shakes are 07 overrides.
  - A refund already exists: 409 `already_refunded` `{entryId}`.
  - The reason fails the rule: 400 `reason_required`.
  - Inactive center: `forbidden` before the claim or `center_inactive` after it.
  - A paused membership is refunded (O-2).
  - Concurrent refunds of one visit, with different keys and actors (20 iterations), give exactly 1 refund; every other call gets `already_refunded`.
  - There is no time limit in SQL. The app's "Not served" list covers 7 service days (R-3).
- **AC-12 Ledger backstop for refunds [A] (D-45 pattern, enforced by the DB).** As owner:
  - A `refund` is rejected with 22023 `credit_ledger: entry type reserved` when any of these holds: `visit_id` is null; `quantity ≠ 1`; the visit is not `cancelled`, belongs to another membership, has a shake not in state `cancelled`, or has no −1 debit of its own; or the center is inactive.
  - With that trigger disabled, the CHECK `credit_ledger_shape` still rejects a refund whose `quantity ≠ 1`, whose `visit_id` is null, or that has a subscription, void or order_ref (23514).
  - A second refund for one visit: 23505 (`credit_ledger_one_refund_per_visit`).
  - A refund committed without a notes row (non-null reason, actor_role staff|center_admin) and without its audit row (`credit.refunded` naming the entry, or `visit.cancelled` with `after.refund_entry_id`) fails at commit with 23514.
  - The 03 rules (membership lock, non-negative balance, voids) and the 04 debit rule still apply unchanged. 0017 l.162 and 0025 l.198/201 stay green, because those refunds are still refused with 22023.
- **AC-13 State backstop [A] (intent metric 4).** As owner, raw UPDATEs:
  - Any order transition outside the edge table (M1) gets 23514 `orders: invalid transition`. That includes a same-state update, `served→preparing`, tea `queued→served` and shake `locked→preparing`.
  - A visit status change other than `active→completed` or `active→cancelled` gets 23514 `visits: invalid status change`. A mismatched `end_reason` gets 23514 (check constraint), including a null `end_reason` on a completed or cancelled visit (A4 amendment).
  - At commit (deferred triggers), these fail with 23514 `visits: state mismatch`:
    - an `active` visit with a shake out of `locked` while its tea is not `completed`, or with any cancelled order;
    - a `completed` visit whose tea is not `completed` or whose shake is not `served`;
    - a `cancelled` visit with an order in `locked|queued|preparing`, or with a shake not `cancelled`.
  - Timestamps are written by the trigger only. Values supplied in an UPDATE are overwritten, and a set timestamp never changes.

**Visit end (O-1)**
- **AC-14 Lazy end in check-in [A] (O-1 (c)).** Given pool member P with an `active` visit V1 at A whose `service_day` is before A's current service day:
  - When P checks in at A (key K), then under the membership lock V1 is closed: its open orders become `cancelled`, V1 becomes `cancelled` with `end_reason='day_closed'`, and one `visit.day_closed` audit row is written with `actor_role='system'`, `actor_id` null, `request_id` null and `after.source='check_in'`.
  - The check-in then proceeds exactly as in 04: a new visit with today's token, and one debit. P's balance is SUM − 1, and V1's debit is kept (D-03, no automatic refund).
  - If the check-in is then refused under the lock (`no_credits`, `menu_item_unavailable`), V1 is still closed, together with the stored refusal (R-8).
  - An active visit of the **current** service day still gets `active_visit_exists`, unchanged (04 AC-4/AC-33). A paused membership or an inactive center returns its 04 code without closing anything.
- **AC-15 Scheduled end [A] (O-1 (b), owner R-1).** `private.close_stale_visits()` closes every `active` visit whose `service_day` is before its center's current service day, as AC-14 but with `after.source='schedule'`. It skips memberships it cannot lock at once (`SKIP LOCKED`; a later run or the next check-in closes them) and returns the count. pg_cron runs it every 15 min (`wp-close-stale-visits`). After a run with a fixed clock, 0 stale active visits remain (pgTAP, intent metric 6). A second run closes 0.
- **AC-16 04 behaviour unchanged [A].** Every 04 test (0023–0029, the 04 prelude, `member-checkin.test.ts`, the concurrency cases) passes. The only edits are the contract changes listed in "Existing tests whose expectations change" (Test strategy §9 #1–#16). Each keeps its property and none weakens a test. The critical one is #11: the 04 isolation prelude must walk its completed visit through real states. The D-45 debit rule, tokens (D-46) and refusal order are unchanged. The `visits_one_active` handler stays unreachable: every 05 writer only moves visits out of `active`, and every visit insert is still in `member_check_in` under the membership `FOR UPDATE`.

**Reads**
- **AC-17 Staff reads [A] (D-49 superseded, O-5).**
  - `staff_queue` returns, to staff@A, A's visits of A's current service day (filter `visit_status=eq.active` in the app). Each row has: token, both orders (id, state, labels, `surprise`, `queued_at`, `state_changed_at`), the per-center `member_name`, `is_own` and `refunded`.
  - `staff_unserved_visits` returns A's `cancelled` visits of the last 7 service days (`NOT_SERVED_WINDOW_DAYS`) with `end_reason`, `service_day` and `refunded`.
  - Neither view has a phone, a balance, a profile name or another center's row. Members, PA and CB read 0 rows.
- **AC-18 Member reads [A] (C-1).**
  - `my_visits` gains, appended, `end_reason`, `ended_at`, `is_current_day` and `refunded`. The member can read a visit by `visit_id` in any status.
  - `ledger_history.visit_token_no` is filled for the member's own debit **and refund** rows, and for CA@A/PA readers of A's rows (04 R-4 closed). It stays 0 rows for staff, who do not read the ledger.
- **AC-19 TV-safe read [A] (06 input).** `public.tv_board(p_center_slug)` returns, for an active center, the orders of the current service day:
  - which orders (amended 10 Dec, A21a, reviewer I-1): on visits that are not `cancelled`, every **open** order (`queued`, `preparing`) and each `served` order only while `served_at > now() − tv_served_linger_s` (the platform setting, read by the function; linger 0 → no served row). `completed` (tea) and `locked`, `cancelled` are never returned. Open rows come first, then served rows: `order by (state = 'served'), kind, queued_at, token_no`, at most 200 rows. So a served row can never push an open row out of the result, and the linger is applied by the server, not by the TV;
  - exactly these columns: `token_no, kind, state, queued_at, state_changed_at` (pgTAP column-list assertion);
  - no ids, labels, names, phones or balances;
  - an unknown, malformed or inactive slug returns 0 rows (no oracle).

  In 05, EXECUTE is granted to service_role only; 06 chooses its access model. It is the TV's **poll source** (AC-19a).
- **AC-19a Refresh by polling, target "interval + 1 s" [A, B] (owner 9 Dec 08:33; D-57).** There is no Realtime in R1.
  - The TV (06) polls `tv_board` every `tv_poll_interval_ms`. The staff queue (05-B) polls `staff_queue` every `staff_poll_interval_ms`. Both values come from `platform_settings` (AC-19b): default 2000 ms, bounds 1000–30000.
  - **Target:** p95 from a staff tap's server commit to the change being visible on the TV or another staff phone ≤ the interval + 1 s (≤ 3 s at the default). The phone that acted refreshes at once after the answer.
  - **Two proofs, two scopes:** the CI visibility check (AC-25) measures from A's received answer (just after commit). It is accepted as a **mechanics** check (poller cadence and read path on the ephemeral stack). The **real chain** (tap → server → TV or second phone) is measured by the staging stopwatch on a real phone and TV at the release gate.
  - **Why the target holds:** the visible delay is the wait for the next poll (≤ interval) plus one read round trip. So the target holds when the p95 read round trip is ≤ 1 s. T14 gates that read (AC-25), and the CI visibility test proves the whole chain on the ephemeral stack.
  - **Polling rules:** a poll runs only while the screen is focused or visible and the app is in the foreground or the page visible, and online. There is one read in flight at a time. The app pauses when the screen is hidden, the app is backgrounded or the browser tab is hidden (`document.visibilityState`), and reads once on return.
  - **Staleness:** a client whose last successful read is older than **2 × interval** shows its "Reconnecting…" / "Couldn't update" state and never presents the old data as current (`pollIsStale`, FR-9). For the TV this is a 06 UX-AC: dim or hide tokens, never show stale tokens as current.
  - The member status screen keeps 10 s (D-48, unchanged).
- **AC-19b Platform poll settings [A] (owner 08:33).** One platform-wide row in `platform_settings` holds `staff_poll_interval_ms` and `tv_poll_interval_ms` (each default 2000, CHECK 1000–30000) and `tv_served_linger_s` (default 60, 0–600).
  - **Read:** staff, center admins and platform admins read the three values (RLS + column grant). The TV path reads them with the service role. Members and anon read nothing.
  - **Write:** only a platform admin, via `admin_set_platform_settings` (`console-admin` action `platform.settings`). It is idempotent and writes one `platform.settings_changed` audit row with the before/after values.
  - **Refusals:** values out of bounds give 400 `invalid_value` and write nothing. A non-platform-admin gets `forbidden`. Identical values give 200 `{ok:true, noop:true}` with no audit row.
  - **Clients:** a client reads the settings at start, on foreground and every 10 min (`SETTINGS_REFRESH_MS`). If the **first** settings read fails, the client uses `DEFAULT_POLL_INTERVAL_MS` (2000). A **later** failed read keeps the last good value. Every value read passes through `normalizePollInterval`: a non-integer or out-of-range value → 2000. A change reaches running clients within 10 min, with no redeploy.
  - A per-center override is later (08).
- **AC-20 Isolation and grants [A].** The matrix below holds. The 0008 coverage guard lists the new objects. D-14/A-37 apply to every new object, and there are no new sequences. New public definer functions are EXECUTE for service_role only. The private EXECUTE set for `authenticated` grows by exactly `queue_member_name` and `visit_refunded` (D-24 extended).
- **AC-21 Audit [A] (D-22, D-23).** Exactly one audit row per mutating request: `order.advanced`, `visit.cancelled` (reason required) or `credit.refunded` (reason required). There is one `visit.day_closed` system row per closed visit. A noop or refusal writes no audit row. `before`/`after` hold ids, states, codes, token and service day only: no name, phone, label, PIN or balance in staff-facing data. `balance_after` appears only in `credit.refunded` and `visit.cancelled` with a refund, which are admin-only rows.
- **AC-22 Logs [A] (D-32).** `queue-action` logs only fixed text, codes, statuses and UUIDs. The reason text is never logged. The `zz-functions-log` check covers it.
- **AC-23 Console token column [A] (04 R-4).** Member detail → credit history shows `formatToken(visit_token_no)` on `debit` and `refund` rows and is empty otherwise (copy and placement per UX §6). The query adds `visit_token_no`, and nothing else changes.
- **AC-24 Wait metrics [A] (intent metric 9).** For any center and day, tea wait = `served_at − queued_at` and shake wait = `served_at − queued_at` of the shake. Each is one SQL query over `orders` with no join to audit rows.
- **AC-25 Performance and reconciliation [A].** Nightly (b) on dev volume:
  - T10: `staff_queue` read DB p95 ≤ 50 ms.
  - T11: `queue_advance_order` DB p95 ≤ 50 ms.
  - T12: `queue-action` HTTP p95 ≤ 1.5 s, pinned to ap-south-1. The median is reported, not gated.
  - The AC-2 reconciliation is extended to refunds and stale visits (NFR). It reports 0 mismatches.
  - **T14 poll read round trip (makes "interval + 1 s" checkable):** 20 × HTTP `GET staff_queue?select=<the app's column list>&center_id=eq.<vol-a>&visit_status=eq.active` as the probe admin from the runner, against vol-a's live queue as it is (HTTP cannot see T10's uncommitted rows, so typically 0–1 rows on dev). It therefore measures the round trip, not the payload. DB time at 150 rows is gated by T10, and payload size is bounded in NFR (≈ 5 KB). **p95 ≤ 1 s** (the runner is in the US, so this is pessimistic for Indian phones); the median is reported. `tv_board` HTTP timing belongs to 06's access path.
  - **CI visibility check (ephemeral stack, functions job):** a Deno test with two staff sessions. Session B polls `staff_queue` every 2000 ms on a real clock. Session A sends 10 `advance` calls at random offsets. For each call, (time B first sees the new state − time A received the answer) ≤ 2000 + 1000 ms, at p95 and max.
- **AC-26 No regression [A].** All 01–04 tests pass, except the contract changes in §9 (none weakening).

**Android [B]** (functional only; screens and copy are UX-AC)
- **AC-27 Staff active center (D-29).** One staff/center_admin center opens the queue directly. With more than one, a picker opens and the choice is stored as `wp_staff_center:<userId>` in SecureStore. A stored id that is no longer among the assignments opens the picker. The value only filters reads (`center_id=eq.`) and is never sent with an action. Actions are addressed by order or visit id, and SQL derives the center (D-30). The chooser and the Queue render in place inside the home route (no navigation), so the 02/03 foreground role re-read, the unsolicited-sign-out notice and the Member view toggle keep working while the Queue is shown (plan-gate amendment, 9 Dec).
- **AC-28 Queue reads.**
  - One read: `staff_queue?center_id=eq.<c>&visit_status=eq.active`. Both tabs and the "waiting for tea" list come from it.
  - It runs every `staff_poll_interval_ms` (platform setting, default 2000 ms; AC-19b) while the screen is focused, the app is in the foreground and online, with one read in flight at a time. It also runs once after every definite action answer, on pull-to-refresh and on return to the foreground.
  - The select names explicit columns (no `select=*`) to keep the payload small.
  - A read is stale after 2 × interval (AC-19a).
  - All reads sit behind `useStaffQueue(centerId)` and go through the timed client (D-53).
- **AC-29 Action contract.**
  - One idempotency key per (order or visit, intended action), created on the tap.
  - No answer (network, `QUEUE_ACTION_TIMEOUT_MS` = 10 s, 5xx): the same key on "Try again".
  - Any definite answer: the key is dropped.
  - The function is invoked with `region:'ap-south-1'`.
  - While a call is in flight, only that order's (card's) action is disabled (per order, UX R-3). The card changes only on the server's answer.
- **AC-30 Cancel/refund sheet.**
  - The sheet sends exactly one call: `cancel` with `refund` true or false, and one reason. "Not served" sends `refund`.
  - The refund choice is hidden when `is_own` or `refunded` is true.
- **AC-31 Not served.** `staff_unserved_visits?center_id=eq.<c>&order=service_day.desc,token_no.desc&limit=50`, paged by `offset`. It is read on open and on pull-to-refresh, with no polling.
- **AC-32 Member status and Done with tea (C-1).**
  - The first read finds the active visit at the center (04, D-51). Later reads use `my_visits?visit_id=eq.<id>`, in any status.
  - "Done with tea" appears only when `tea_state='served'` and calls `tea_done`.
  - `completed`, `cancelled` and `refunded` render per UX.
  - An `active` visit with `is_current_day=false` is treated as ended: the wallet offers Check in, and the check-in closes it (AC-14).
- **AC-33 Taps and counter switch (intent metrics 1, 8).** Maestro:
  - each forward transition takes 1 tap on the card;
  - one staff member advances tea, switches to Shake, advances, switches back, and both tabs show the server state;
  - 5 staff taps per visit are reported.
- **AC-34 No native change.** `mobile-native-unchanged` stays green against `mobile-native-04.json`: no new dependency and no `app.json` change.
- **AC-35 No regression [B].** All 01–04 mobile and web tests pass, except the contract changes in §9 #9, #10, #14 and #15. These cover: staff home → queue or chooser; Member view and the console hint moving into More (designer confirms); later visit reads by id; the console token column; `cancelled` labels.

### Isolation matrix (AC-20; pgTAP `0030_isolation_05`; personas as in 04: anon · M member@A · MAB · M2 other member@A · S staff@A · SM staff@A + member@A · CA · CB · PA · T member@A pending PIN · MC member@C inactive · **SC staff@C inactive** (new))
| Object / op | anon | M | MAB | M2 | S | SM | CA | CB | PA | T | MC | SC |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `visits`, `orders` SELECT | 42501 | own@A | own@A,B | own | all@A | all@A | all@A | all@B | all | 0 | 0 | 0 |
| `menu_items` SELECT | 42501 | active@A | active@A,B | active@A | all@A | all@A | all@A | all@B | all | 0 | 0 | 0 |
| `my_visits` (+4 cols) | 42501 | own@A | own@A,B | own | 0 | own@A | 0 | 0 | 0 | 0 | 0 | 0 |
| `staff_queue` | 42501 | 0 | 0 | 0 | today@A | today@A | today@A | today@B | 0 | 0 | 0 | 0 |
| `staff_unserved_visits` | 42501 | 0 | 0 | 0 | cancelled 7 d@A | same | same | @B | 0 | 0 | 0 | 0 |
| `staff_queue.member_name` | — | — | — | — | A names | A names | A names | B names | — | — | — | — |
| `ledger_history.visit_token_no` | 42501 | own | own | own | 0 rows | own | A rows filled | B rows filled | filled | 0 | 0 | 0 |
| `platform_settings` SELECT (3 granted columns) | 42501 | 0 | 0 | 0 | 1 row | 1 row | 1 row | 1 row | 1 row | 0 | 0 | 0 |
| `platform_settings.updated_by`, `updated_at`, `id` | 42501 (no column grant) for every client persona |
| INSERT/UPDATE/DELETE/TRUNCATE any 04/05 table or view | 42501 for every persona incl. service_role |
| EXECUTE `queue_*`, `member_complete_tea`, `tv_board`, `private.close_*`, `private.day_close_visit` | no for every client persona |
| EXECUTE `private.queue_member_name`, `private.visit_refunded` | authenticated (returns null/false outside own staff centers) |
Extra cells: S reading via `private.queue_member_name(<membership at B>)` gets null; T, a dead session and SC get null/false. `staff_queue` never contains a row of S's own member visits at B (SM@B member).

## Functional requirements
- FR-1 State machine in SQL (trigger edges + deferred invariants) and `@wp/domain` `queue.ts`, which mirror each other; tea completion unlocks the shake, and shake served completes the visit (A).
- FR-2 One server call per tap (`queue-action` → one service-role SQL function): compare-and-set, idempotency, one audit row (A).
- FR-3 Member `tea_done` on their own served tea (A, B).
- FR-4 Staff cancel; cancel with optional refund in one transaction; refund of a cancelled visit. Refund = +1, at most one per visit, never automatic (A, B).
- FR-5 Visit end: a lazy close in `member_check_in`, plus a 15-min pg_cron close, with `end_reason` (A).
- FR-6 Reads: staff/admin policies on `visits`/`orders`/`menu_items`; views `staff_queue` and `staff_unserved_visits`; extended `my_visits`; `tv_board` for 06 (A).
- FR-6a Platform poll settings: the `platform_settings` row, its read policy and column grant, `admin_set_platform_settings` and the `console-admin` action `platform.settings`. No edit UI in 05 (R-10) (A).
- FR-7 Per-transition timestamps on `orders` (A).
- FR-8 Console token column (A).
- FR-9 Domain (`packages/domain`, pure). New `queue.ts`, import-free and synced to `_shared` by `scripts/sync-domain.sh`:
  - `STAFF_NEXT_STATE` = `{tea:{queued:'preparing', preparing:'served', served:'completed'}, shake:{queued:'preparing', preparing:'served'}}`;
  - `nextStaffState(kind, state): OrderState | null`;
  - `VISIT_END_REASONS = ['served','staff_cancelled','day_closed']`;
  - `QUEUE_ACTIONS = ['advance','tea_done','cancel','refund']`;
  - `QUEUE_ACTION_TIMEOUT_MS = 10_000`;
  - `DEFAULT_POLL_INTERVAL_MS = 2_000`, `POLL_INTERVAL_MIN_MS = 1_000`, `POLL_INTERVAL_MAX_MS = 30_000`, `normalizePollInterval(n: unknown): number` (an integer 1000–30000 is kept; anything else → `DEFAULT_POLL_INTERVAL_MS`, not the nearest bound, because a bad value signals a broken read, not a tuning intent); the settings cache rule: the first failed read → default, a later failed read keeps the last good value;
  - `pollIsStale(lastOkAtMs, nowMs, intervalMs): boolean` (`nowMs − lastOkAtMs > 2 × intervalMs`);
  - `SETTINGS_REFRESH_MS = 600_000`, `SERVED_LINGER_DEFAULT_S = 60`;
  - `REASON_MIN = 3`, `REASON_MAX = 200`, `isValidReason(s): boolean` (trimmed length 3–200; "trimmed" = JS `String.prototype.trim()`, which the SQL functions mirror exactly, M2 "Reason trim", A21a);
  - `NOT_SERVED_WINDOW_DAYS = 7`;
  - `validateQueueRequest(body): {ok:true, value} | {ok:false, code:'invalid_request'|'invalid_transition'|'reason_required'}`, implementing the exact key-set rules in API.

  `errorCopy.ts` gains surface `'queue'` (ctx `token`, `center`, `state`) and the codes `state_changed`, `visit_not_active`, `invalid_transition`, `not_refundable`, `already_refunded`. Copy is the designer's; `checkin` gets `state_changed` and `visit_not_active` for Done with tea. `orderStateLabel` gains `cancelled` copy (designer) (A).
- FR-10 Android: staff active center, queue tabs, cards, cancel/refund sheet, Not served, member Done with tea and ended states (B).

## Non-functional requirements
- **Performance.** Volume: the 03/04 dev volume seed (vol-a, vol-b, probe admin `+91 90000 29990`, who is center_admin at vol-a [Likely; tester confirms]). No persistent visits are seeded. T10/T11 create their queue inside the timed transaction and roll back.
  - **T10 `staff_queue` DB:** one transaction. As owner, `member_check_in` for 150 volume members (0032–0181) at vol-a, then advance 50 teas to `preparing` and 25 to `completed` via `queue_advance_order`. Then 3 warm-ups + 30 × (`set local role authenticated`, probe-admin real session claims, `explain (analyze, format json) select * from public.staff_queue where center_id = <vol-a> and visit_status = 'active'`, `reset role`). Then `rollback`. **p95 Execution Time ≤ 50 ms.** Plan: centers → visits by `visits_token_per_day (center_id, service_day, …)` → orders by `orders_one_per_kind (visit_id, kind)`; 2 helper calls per row (≈ 150 rows) [Likely < 10 ms]. **Amended 10 Dec (05 T10 fix, #82):** the estimate was wrong — dev run 48471332193 measured T10 p95 299.0 ms (≈ 1 ms per definer call). Gate and query unchanged; the views now join `private.queue_visit_extras()` once per query and filter centers with `= any (array(select private.my_center_ids(…)))` (05-M4); expected ≈ 8–12 ms on dev [Likely], from the local reproduction scaled to the dev probe (`t10-fix.md` §10); proven by the post-merge dev run.
  - **T11 `queue_advance_order` DB:** volume members **0182–0211** (`+91 90000 20181…20210`; disjoint from T7 0002–0031, T10 0032–0181 and T8 0001), 30 × `begin; <check-in for member n>; t0; select public.queue_advance_order(<probe admin>, …, <tea order>, 'queued'); set constraints all immediate; t1; rollback;` **p95 ≤ 50 ms**, with every call `ok`.
  - **T12 `queue-action` HTTP:** 20 × POST as the probe admin with `x-region: ap-south-1`, `{action:'advance', orderId:<random uuid>, expectedState:'queued'}`. Each must be 404 `not_found`, with `x-sb-edge-region` = ap-south-1. **p95 ≤ 1.5 s**; the median is reported (intent target ≈ 700 ms is observed on staging, not gated). This is the refusal path (auth + rate limit + claim-free lookup), so nothing is written on dev, and the write cost is covered by T11 [Likely; mirrors 04 T8].
  - **Poll load and egress** (Supabase egress: free plan 5 GB/month on dev and staging, Pro 250 GB on prod):
    - A staff poll is ≈ 10 active rows × ~400 B + ~0.7 KB headers ≈ 5 KB uncompressed (gzip, which OkHttp requests by default, cuts JSON ~3–4× [Likely]).
    - At 2 s that is 1,800 polls/h ≈ 9 MB/h per open phone (≈ 3 MB gzipped).
    - A TV (`tv_board`, ≤ 20 rows × ~120 B) is ≈ 3 KB per poll ≈ 5 MB/h. Rows = open orders + orders served within `tv_served_linger_s` (A21a), so the count follows the live queue, not the day's total: at the pilot peak ≈ 10 open + ≈ 2 served per kind per minute of linger ≈ ≤ 20 rows at the default 60 s [Likely]. The 200-row cap (≈ 24 KB) is a ceiling for an abnormal queue (> 200 open orders, or many serves at linger 600 s), never the steady state.
    - Pilot prod (2 phones + 1 TV, 10 h/day): ≈ 7 GB/month uncompressed, well inside Pro.
    - Dev/staging risk: one phone or TV left polling all day on dev ≈ 3–6 GB/month, so the pause-when-hidden rule (AC-19a) is mandatory, and staging tests should close the queue screen.
    - DB cost: T10 ≤ 50 ms per read, ~1.5 reads/s per center.
  - **Reconciliation, extended** (read-only, all of dev, after T8; 0 mismatches each):
    - (1) 04 AC-2 unchanged: per center, count(debit) = count(visits), and every visit has exactly one −1 debit.
    - (2) Every `refund` is +1, its visit `cancelled` with shake `cancelled`, its visit has its debit, at most one per visit, its notes row carries a reason and actor_role staff|center_admin, and its audit row exists (`credit.refunded` naming it, or `visit.cancelled` with `after.refund_entry_id`).
    - (3) count(refund) ≤ count(cancelled visits) per center.
    - (4) Every visit's states satisfy the AC-13 invariant.
    - (5) **Stale visits:** 0 `active` visits whose `service_day` < the center's current service day, counted only once **20 min** have passed since center-local midnight (the job runs every 15 min, plus 5 min run grace). Before that the check reports "within grace", not a failure.
- **Concurrency. Lock order for every 05 writer:** idempotency key → membership `FOR UPDATE` → center `FOR SHARE` → visit `FOR UPDATE` → its orders `FOR UPDATE` (`order by kind`: tea, then shake).
  - `member_check_in` keeps its 04 order and inserts the lazy close after the center `FOR SHARE` and before the token advisory lock.
  - `close_stale_visits` takes membership `FOR UPDATE SKIP LOCKED` → visit → orders and never locks a center.
  - The refund insert then takes FK `FOR KEY SHARE` on the visit and membership it already holds.
  - No 05 path locks a center and then waits on a membership, or locks an order before its membership. Combined with 04 Risk 15, there is no cycle with `admin_set_center_active` or the check-in [Certain by construction].
  - No new advisory-lock class.
  - Two phones acting on one member serialise on the membership row (ms).
- **Security.** Writes go only through `queue-action` → one definer function per action (D-22). `verify_jwt:false` with `getUser`. The actor is the verified user. Rate limit `queue-action:<actor>` is 120 per 60 s. The body is ≤ 4 KB. There is no CORS (native only). The `refund` writer is constrained by the DB trigger and the deferred check (AC-12). Staff reads are row-limited by RLS (`my_center_ids`, D-34 session check), and names come only through `private.queue_member_name`, which repeats the center check.
- **Privacy.** Staff see the per-center display name, token and drinks; no phone, balance or profile name (O-5). Cancel and refund reasons are kept in admin-only `credit_ledger_notes` and in audit rows, never in member or staff reads. The TV read has no personal data.
- **Live updates (O-6; final owner ruling 9 Dec 08:33; D-57): polling only, no Realtime in R1.**
  - TV (06): `tv_board` every `tv_poll_interval_ms`. Staff queue (05-B): `staff_queue` every `staff_poll_interval_ms`. Member status: 10 s (D-48).
  - Target "interval + 1 s" (AC-19a); intervals are platform settings (AC-19b).
  - Polling replaces the 08:23 Realtime design (center topic keys, broadcast triggers, heartbeat), which is withdrawn.
  - Polling is a snapshot every time, so there is no event ordering, no duplicates and no reconnect replay to handle: a missed poll is repaired by the next one. Staleness is judged by the age of the last successful read (2 × interval).
  - The refresh source stays behind `useStaffQueue` (and 06's equivalent), so a later push design can replace it without UI change.
  - The compare-and-set keeps stale staff screens safe.
- **Reliability.** No offline queue. Keys per AC-29. A lost answer is recovered by replay or by the next read.
- **Accessibility.** Raw codes and states come from the API; copy and labels come from the domain and the designer.

## Data model changes
Postgres 17. Three migrations in 05-A. Names are fixed; the builder may only bump the date so they sort after `20261206000002`. Each has `supabase/migrations/down/<name>.down.sql`. **No sequences** (A-37: nothing to revoke; 0013 still runs). **No new advisory-lock class.**
- **M1 `20261210000001_queue_states.sql`:** enum, columns, constraints, indexes, trigger functions and triggers, ledger refund rules, policies, helpers, views, grants, the audit constraint.
- **M2 `20261210000002_queue_functions.sql`:** `private.close_visit`, `private.day_close_visit`, the four action functions, `tv_board`, and `member_check_in` replaced with the lazy close.
- **M3 `20261210000003_close_stale_visits_job.sql`:** `private.close_stale_visits` and its pg_cron schedule. This is a separate file so it can be removed alone if the A1 probe fails (Risks 3).
- **Platform settings** (`platform_settings`, `admin_set_platform_settings`) are in **M1** and **M2** (sections "M1 platform settings" and M2).

### M1 types, columns, constraints, indexes
```sql
create type public.visit_end_reason as enum ('served', 'staff_cancelled', 'day_closed');
grant usage on type public.visit_end_reason to authenticated, service_role;

alter table public.visits add column end_reason public.visit_end_reason;
alter table public.visits add constraint visits_end_reason check (coalesce(case status   -- A4 amendment: NULL fails
  when 'active' then end_reason is null
  when 'completed' then end_reason = 'served'
  when 'cancelled' then end_reason in ('staff_cancelled', 'day_closed') end, false));
create index visits_center_cancelled on public.visits (center_id, service_day desc) where status = 'cancelled';

alter table public.orders add column preparing_at timestamptz, add column served_at timestamptz,
  add column completed_at timestamptz, add column cancelled_at timestamptz;
alter table public.orders drop constraint orders_queued_time,
  add constraint orders_queued_time check (state in ('locked', 'cancelled') or queued_at is not null),
  add constraint orders_locked_unqueued check (state <> 'locked' or queued_at is null),
  add constraint orders_preparing_time check (state not in ('preparing', 'served', 'completed') or preparing_at is not null),
  add constraint orders_served_time check (state not in ('served', 'completed') or served_at is not null),
  add constraint orders_completed_time check ((state = 'completed') = (completed_at is not null)),
  add constraint orders_cancelled_time check ((state = 'cancelled') = (cancelled_at is not null));

create unique index credit_ledger_one_refund_per_visit on public.credit_ledger (visit_id) where entry_type = 'refund';
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (coalesce(case entry_type  -- A4 amendment: fail closed
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0
  when 'refund' then quantity = 1 and visit_id is not null and subscription_id is null and voids_entry_id is null and order_ref is null end, false));

alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded') or reason is not null);
```
Existing rows satisfy every new constraint [Certain]: 04 writes only active visits, tea `queued` with `queued_at`, and shake `locked` with null `queued_at`; no refund row exists (the trigger refused them); no `visit.cancelled` or `credit.refunded` audit row exists.

**NULL-safe CHECKs (A4 amendment, 9 Dec, architect; builder A4 blocker 3).** A CHECK passes when its expression is NULL. The first text of `visits_end_reason` gave NULL for a `completed` or `cancelled` visit with `end_reason` null (`null = 'served'`, `null in (…)`), so such a visit was accepted; AC-13 and 0033 (the "… without end_reason → 23514" cases) require 23514. Ruling: option (a), `check (coalesce(case … end, false))`, as in the block above; the constraint name and SQLSTATE stay, so the tests are unchanged. Option (b) (null-safe branches) works too but must be repeated in every branch; option (c) (change the tests) would weaken AC-13 and is rejected. Scan of every other CHECK and trigger condition in M1–M3:

| Object | NULL can make it pass? | Action |
|---|---|---|
| `visits_end_reason` | **yes** (completed/cancelled with null `end_reason`) | `coalesce(…, false)` (above) |
| `credit_ledger_shape` (A5 part) | not today (`entry_type`, `quantity` NOT NULL; all six enum values have a branch; every other term is `is [not] null` or on a NOT NULL column), but a CASE without ELSE passes any **future** `ledger_entry_type` value | `coalesce(…, false)` (above), so a type added later (e.g. 07) is refused until it gets its own branch. No outcome changes today: 0017 l.212 and the 0034 shape cases stay 23514 |
| `orders_queued_time`, `orders_locked_unqueued`, `orders_preparing_time`, `orders_served_time`, `orders_completed_time`, `orders_cancelled_time` | no: `state` is NOT NULL and the other terms are `is [not] null` | none |
| `audit_reason_required` | no: `action` is NOT NULL, `reason is not null` is never NULL | none |
| `platform_settings` checks (`id`, three bounds) | no: all NOT NULL (`id` is the PK) | none |
| `orders_before_update` edge test (trigger) | an `IF NOT (x IN (…))` with a NULL `x` skips the raise | written null-safe: `if not coalesce((old.kind::text, old.state::text, new.state::text) in (…11 edges…), false) then raise …` (builder text, accepted) |
| `visit_state_check` shape test (trigger) | a missing visit or order row reads NULL and would skip the raise | `if not coalesce(case v_status when 'active' then … when 'completed' then … when 'cancelled' then … end, false) then raise …`: a missing row is a mismatch (builder text, accepted) |
| `visits_before_update`, refund branch of `credit_ledger_reserved_types`, `credit_ledger_refund_complete` | no: `is distinct from`, `status` NOT NULL, `exists (…)` | none |

**Step placement of `audit_reason_required` (A4 amendment, 9 Dec, architect).** It ships in **A5** (with the refund rules), not A4: no A4 test asserts it, and no planned test refuses a reasonless `visit.cancelled`/`credit.refunded` row (the M2 writers always pass a reason), so in A4 it would land without ever going red. A5's `0034` gains two cases first (owner insert of a `visit.cancelled` and of a `credit.refunded` audit row with `reason` null → 23514 `audit_reason_required`; red before A5 because the 03 form accepts them). The SQL text is unchanged; the `…01.down` restore of the 03 form moves with it. Planner updates the plan Migrations table and A5.

Not changed by 05 and recorded only: the 04 CHECK `orders_shape` (`case kind … end`, no ELSE) is safe while `order_kind` has its two values; whoever adds an `order_kind` value must wrap it the same way.

**Refund rule placement (decision).**
- **Option A (chosen):** the refund shape goes in the CHECK (`quantity = 1`, `visit_id` not null) **and** the state rule goes in the trigger. Refund rows did not exist before, and no 03/04 test inserts a raw refund that must succeed: 0017 l.212 (−1 with the trigger disabled) is still 23514, and 0017 l.162 and 0025 l.198/201 are still 22023 from the trigger, which fires before the CHECK. So the stronger form costs no test edit.
- Option B (trigger only, the D-45 debit pattern) is weaker against an owner who disables triggers, and gains nothing.

### M1 trigger functions (`language plpgsql security invoker set search_path = ''`; EXECUTE revoked from public, anon, authenticated)
| Function | Trigger | Rule |
|---|---|---|
| `private.orders_before_insert()` (**create or replace**) | unchanged | 04 body verbatim + `new.preparing_at := null; new.served_at := null; new.completed_at := null; new.cancelled_at := null;` before `return new` |
| `private.orders_before_update()` (**create or replace**) | unchanged | (1) 04 identity check verbatim, same message (state, `state_changed_at`, `queued_at` and the four new timestamps are the only free columns). (2) `(old.kind, old.state, new.state)` must be one of: tea `queued→preparing`, `preparing→served`, `served→completed`, `queued→cancelled`, `preparing→cancelled`; shake `locked→queued`, `queued→preparing`, `preparing→served`, `locked→cancelled`, `queued→cancelled`, `preparing→cancelled`. Anything else, including the same state, raises 23514 `'orders: invalid transition'`; the test is null-safe: `not coalesce((old.kind::text, old.state::text, new.state::text) in (…), false)` (A4 amendment). (3) Server timestamps: `new.queued_at := old.queued_at; new.preparing_at := old.preparing_at; new.served_at := old.served_at; new.completed_at := old.completed_at; new.cancelled_at := old.cancelled_at;`, then set the column of `new.state` to `pg_catalog.now()` (`queued` → `queued_at`, only for the shake unlock; `preparing` → `preparing_at`; `served` → `served_at`; `completed` → `completed_at`; `cancelled` → `cancelled_at`), and `new.state_changed_at := pg_catalog.now()` |
| `private.visits_before_update()` (**create or replace**) | unchanged | (1) 04 identity check verbatim; the message becomes `'visits: only status, ended_at and end_reason may change'`. (2) If `new.status is distinct from old.status`: allowed only for `old.status = 'active'` and `new.status in ('completed','cancelled')`, else 23514 `'visits: invalid status change'`; then `new.ended_at := pg_catalog.now()`. If status is unchanged: `new.ended_at := old.ended_at`, and `new.end_reason is distinct from old.end_reason` raises 23514 `'visits: invalid status change'`. |
| `private.visit_state_check()` **new** | **constraint triggers** `orders_state_consistent` AFTER UPDATE ON `orders` and `visits_state_consistent` AFTER UPDATE ON `visits`, both `deferrable initially deferred for each row` | `v_id` from `if tg_table_name = 'orders' then v_id := new.visit_id; else v_id := new.id; end if;` (A4 amendment: not a CASE expression, because PL/pgSQL resolves `new.visit_id` inside a CASE even on a `visits` row and fails with "record new has no field visit_id"). Read the visit status and the tea and shake states. Raise 23514 `'visits: state mismatch'` unless one holds, tested as `not coalesce(case v_status … end, false)` so a missing visit or order row is a mismatch (A4 amendment): **active**: tea ∈ {queued, preparing, served, completed}, and (tea = completed ⇒ shake ∈ {queued, preparing}), and (tea ≠ completed ⇒ shake = locked); **completed**: tea = completed and shake = served; **cancelled**: tea ∈ {served, completed, cancelled} and shake = cancelled. `return null`. |
| `private.credit_ledger_reserved_types()` (**create or replace**; trigger unchanged, still after `credit_ledger_before_insert` by name, N1) | unchanged | The debit branch is 04 verbatim. The refund branch replaces `raise` with: allowed only if `new.visit_id is not null and new.quantity = 1` and exists a visit `v` with `v.id = new.visit_id`, `v.membership_id = new.membership_id`, `v.status = 'cancelled'`, its shake order `state = 'cancelled'`, a ledger row `entry_type = 'debit' and quantity = -1 and visit_id = v.id and membership_id = new.membership_id`, and its center `is_active`. Otherwise 22023 `'credit_ledger: entry type reserved'`. The membership status is not checked (paused allowed, O-2). |
| `private.credit_ledger_refund_complete()` **new** | **constraint trigger** `credit_ledger_refund_complete` AFTER INSERT ON `credit_ledger` `deferrable initially deferred for each row when (new.entry_type = 'refund')` | At commit, require a `credit_ledger_notes` row for `new.id` with `reason is not null` and `actor_role in ('staff','center_admin')`, **and** an `audit_events` row with (`action = 'credit.refunded' and object_id = new.id`) or (`action = 'visit.cancelled' and after->>'refund_entry_id' = new.id::text`). Else 23514 `'credit_ledger: refund needs a reason, an actor and an audit row'`. `return null`. **(A5 follow-up, 9 Dec, architect)** the audit lookup is keyed on `audit_events_object (object_type, object_id)` so it is an index probe, not a scan per refund at commit: `exists (select 1 from public.audit_events a where (a.object_type = 'ledger_entry' and a.object_id = new.id and a.action = 'credit.refunded') or (a.object_type = 'visit' and a.object_id = new.visit_id and a.action = 'visit.cancelled' and a.after->>'refund_entry_id' = new.id::text))` (`new.visit_id` is NOT NULL for every refund by the CHECK). Applied by the **A9** builder (where the writers land) as `create or replace function private.credit_ledger_refund_complete()` in M2, recorded as a deviation; same name, signature, grants, trigger and error text; the `…02.down` restores the A5 body. A9 tester adds to `0035` first: an owner transaction inserting a refund, its notes row and a `visit.cancelled` audit row whose `after.refund_entry_id` names the refund but whose `object_id` is another visit (and one with `object_type` ≠ `'visit'`) → 23514 at commit (red under the A5 body, which ignores `object_type`/`object_id`). |

### M1 RLS policies (drop and recreate the three 04 policies; SELECT only, to authenticated)
| Table | Policy | USING |
|---|---|---|
| `visits`, `orders` | `<t>_select` | `(user_id = (select auth.uid()) and not (select private.pin_change_pending()) and center_id in (select private.my_member_center_ids())) or center_id in (select private.my_center_ids('{staff,center_admin}')) or (select private.is_platform_admin())` |
| `menu_items` | `menu_items_select` | `(is_active and center_id in (select private.my_member_center_ids())) or center_id in (select private.my_center_ids('{staff,center_admin}')) or (select private.is_platform_admin())` |
Index on `center_id` exists for all three (`visits_center_time`, `orders_center_queue`, `menu_items_center_kind`).

**Staff reads (decision).** Staff need the per-center display name and a refund flag, but `center_memberships` and `credit_ledger` are not readable by staff (03 matrix). The two blocked tables are the names and the refund flag.

| Option | Approach | Cost |
|---|---|---|
| (a) | Extend `center_memberships` RLS to staff | Exposes phone and consent columns to staff; column grants cannot differ by row. **Rejected.** |
| (b) | Public definer RPC `staff_queue(center_id)` granted to authenticated | Breaks 0009 "every public definer: no authenticated EXECUTE"; authZ written by hand inside the function |
| (c) | Definer view (`security_invoker=false`) with a hand-written center filter | Bypasses RLS; one filter mistake leaks across centers |
| (d) **chosen** | `security_invoker` views over the RLS'd tables, plus two private helpers (D-24 category) that return the name or the refund flag only for the caller's staff centers | Rows stay decided by RLS. The private authenticated EXECUTE set grows by 2 (intentional 0009/0028 change). Two helper calls per row (T10 gates it) |

### M1 helpers (`language sql stable security definer set search_path = ''`; revoke EXECUTE from public, anon, authenticated; grant EXECUTE to authenticated, service_role)
```sql
create function private.queue_member_name(p_membership_id uuid) returns text ... as $$
  select m.display_name from public.center_memberships m
   where m.id = p_membership_id
     and m.center_id in (select private.my_center_ids('{staff,center_admin}'))
$$;
create function private.visit_refunded(p_visit_id uuid) returns boolean ... as $$
  select exists (select 1 from public.credit_ledger e join public.visits v on v.id = e.visit_id
                  where e.visit_id = p_visit_id and e.entry_type = 'refund'
                    and v.center_id in (select private.my_center_ids('{staff,center_admin}')))
$$;
```
`my_center_ids` already requires `session_live()` and no pending PIN (D-34), so a dead session gets null/false.

### M1 views (`with (security_invoker = true)`; revoke all from anon, authenticated, service_role; grant SELECT to authenticated, service_role)
- **`public.staff_queue`**
  ```sql
  select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
         v.accepted_at, v.ended_at,
         private.queue_member_name(v.membership_id) as member_name,
         (v.user_id = (select auth.uid())) as is_own,
         t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
         t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
         s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
         s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
         private.visit_refunded(v.id) as refunded
    from public.visits v
    join public.centers c on c.id = v.center_id
    join public.orders t on t.visit_id = v.id and t.kind = 'tea'
    join public.orders s on s.visit_id = v.id and s.kind = 'shake'
   where v.center_id in (select private.my_center_ids('{staff,center_admin}'))
     and v.service_day = (pg_catalog.now() at time zone c.timezone)::date
  ```
- **`public.staff_unserved_visits`:** the same select list. The where clause is `v.center_id in (select private.my_center_ids('{staff,center_admin}')) and v.status = 'cancelled' and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7` (7 = `NOT_SERVED_WINDOW_DAYS`, in SQL as a literal).
- **`public.my_visits`** (**create or replace**, `security_invoker` restated, the 04 columns unchanged and in order). Four columns are appended:
  - `v.end_reason`, `v.ended_at`;
  - `(v.service_day = (pg_catalog.now() at time zone c.timezone)::date) as is_current_day`;
  - `exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund') as refunded`. Under the member's RLS this reads their own ledger rows.
- **`public.ledger_history`:** no change. With the new visits policy, the `visit_token_no` of CA/PA rows fills itself, and refund rows carry `visit_id`.

### M1 platform settings (owner 08:33; AC-19b)
```sql
create table public.platform_settings (
  id uuid primary key default '00000000-0000-4000-8000-000000000001'
     check (id = '00000000-0000-4000-8000-000000000001'),                 -- single row; fixed id = audit object_id
  staff_poll_interval_ms integer not null default 2000 check (staff_poll_interval_ms between 1000 and 30000),
  tv_poll_interval_ms integer not null default 2000 check (tv_poll_interval_ms between 1000 and 30000),
  tv_served_linger_s integer not null default 60 check (tv_served_linger_s between 0 and 600),
  updated_at timestamptz not null default now(),
  updated_by uuid                                                          -- null = migration default; no FK (as audit)
);
insert into public.platform_settings default values;
alter table public.platform_settings enable row level security;
create policy platform_settings_select on public.platform_settings
  for select to authenticated
  using ((select private.is_platform_admin())
         or exists (select 1 from private.my_center_ids('{staff,center_admin}')));
revoke all on public.platform_settings from anon, authenticated, service_role;
grant select (staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s) on public.platform_settings to authenticated;
grant select on public.platform_settings to service_role;
```
- The policy uses the D-24 helpers, so a dead session, a pending PIN or an inactive-only staff reads 0 rows. Members read nothing.
- **Trigger** `platform_settings_guard`: `private.platform_settings_guard()` BEFORE DELETE OR UPDATE OR INSERT, plus a statement trigger BEFORE TRUNCATE.
  - DELETE, TRUNCATE and a second INSERT → 42501 `'platform_settings: single row, never deleted'`.
  - UPDATE of `id` → 42501.
  - UPDATE sets `updated_at := now()`.
- Writes happen only in `admin_set_platform_settings` (M2). No client or service_role write grant.
- No sequence.

### M2 functions### M2 functions
All are `language plpgsql security definer set search_path = ''`, with qualified names. Public functions: `revoke execute … from public, anon, authenticated; grant execute … to service_role`. Private ones: revoke from public, anon, authenticated, with no grant. The actor is always `p_actor`. The shared step order is the 02/03 order (0)–(7) (A-11).

**Reason trim (amended 10 Dec, A21a, reviewer N-1).** Wherever this section says `btrim(p_reason)`, M2 writes exactly
```sql
pg_catalog.btrim(p_reason, E' \t\n\r\u000B\u000C                 　﻿')
```
inline (no new helper object, so the 0008/0009/0037 object lists do not change). The 25 characters are exactly the ECMAScript `WhiteSpace` + `LineTerminator` set that `String.prototype.trim()` removes (TAB, VT, FF, SP, NBSP, ZWNBSP, the other `Zs` characters U+1680, U+2000–U+200A, U+202F, U+205F, U+3000, and LF, CR, LS, PS), so the SQL trim equals the domain's `isValidReason` trim and the stored reason (notes and audit) never starts or ends with a tab, newline or other whitespace. Inner whitespace is kept. The E-string `\u` escapes need a UTF-8 server encoding (every Supabase database is UTF-8 [Certain]). The domain (`queue.ts`, synced to `_shared/queue.ts`) does **not** change: JS `trim()` is the reference. Accepted residual: JS counts UTF-16 code units and SQL `char_length` counts code points, so a reason made of 2 astral characters (e.g. 2 emoji, JS length 4) passes the Edge Function and gets `reason_required` from SQL: the same code and status, nothing written.
- **`private.close_visit(p_visit_id uuid, p_reason public.visit_end_reason) returns jsonb`.** The caller already holds the membership lock.
  1. `p_reason` null or not in (`staff_cancelled`, `day_closed`) raises `'close_visit: invalid reason'` (P0001, a bug), before any read or lock (amended 10 Dec, A21a, reviewer N-2: a distinct message per fault).
  2. `select … from visits where id = p_visit_id for update`. None or not `active` raises `'close_visit: visit not active'` (P0001, a bug).
  3. `perform 1 from orders where visit_id = p_visit_id order by kind for update`.
  4. Record `tea_before` and `shake_before`.
  5. `update orders set state = 'cancelled' where visit_id = p_visit_id and state in ('locked','queued','preparing')`.
  6. `update visits set status = 'cancelled', end_reason = p_reason where id = p_visit_id`.
  7. Return `{tea_before, shake_before, tea_after, shake_after, token_no, service_day, center_id}`.
- **`private.day_close_visit(p_visit_id uuid, p_source text) returns void`.** `p_source` must be `'check_in'` or `'schedule'`. It calls `close_visit(p_visit_id, 'day_closed')`, then inserts one audit row: `actor_id` null, `actor_role 'system'`, `action 'visit.day_closed'`, `object_type 'visit'`, `object_id` = visit, `center_id`, `reason` null, `before {status:'active', tea_state, shake_state}`, `after {status:'cancelled', end_reason:'day_closed', tea_state, shake_state, token_no, service_day, source}`, `request_id` null.
- **`public.queue_advance_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid, p_expected_state public.order_state) returns jsonb`**

| Step | Rule | Code (stored?) |
|---|---|---|
| (0) | Null actor, key, hash, order or expected state, or the hash `!~ '^[0-9a-f]{64}$'` | `invalid_request` (no) |
| (1) | `idempotent_response` | replay |
| (2) | `private.user_pin_pending(p_actor)` | `pin_change_required` (no) |
| (3) | Read the order (no lock): none → `not_found`. `o.center_id` not in `private.user_center_ids(p_actor, '{staff,center_admin}')` → `forbidden`. `v_to := ` the edge from the `STAFF_NEXT_STATE` table for `(o.kind, p_expected_state)`, written as a SQL `case`; null → `invalid_transition` | all (no) |
| (4) | `idem_claim(p_actor, p_request_id, 'order.advance', p_request_hash)` | |
| (5) | Lock per NFR: membership (the visit's `membership_id`, read unlocked; it is immutable) `FOR UPDATE`; `centers.is_active` `FOR SHARE` → false gives `center_inactive`; visit `FOR UPDATE`; orders `FOR UPDATE order by kind`. Then: visit not `active` → `visit_not_active {visitStatus, endReason}`; order state = `v_to` → ok `noop:true` (no audit); order state ≠ `p_expected_state` → `state_changed {currentState, tokenNo, visitStatus}`. Otherwise: update the order to `v_to`; if tea and `v_to='completed'`, update the shake `set state='queued' where state='locked'`; if shake and `v_to='served'`, update the visit `set status='completed', end_reason='served'` | refusals and noop stored |
| (6) | Audit `order.advanced`, `actor_role` = the actor's role at that center (`staff`\|`center_admin`, from `role_assignments`, one active per center), `object_type 'order'`, `before {state}`, `after {state, kind, visit_id, token_no, shake_unlocked, visit_completed}` | |
| (7) | `idem_complete` with `{ok:true, noop:false, orderId, kind, state, visitId, visitStatus, tokenNo, teaState, shakeState}` | |

- **`public.member_complete_tea(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid) returns jsonb`.**
  1. (0)–(2) as above.
  2. (3) The visit `where id = p_visit_id and user_id = p_actor`; none → `not_found`.
  3. (4) Claim `'order.tea_done'`.
  4. (5) Locks as above. Visit not active → `visit_not_active`. Center inactive → `center_inactive`. Tea `completed` → ok `noop:true`. Tea ≠ `served` → `state_changed`. Otherwise tea → `completed` and the shake is unlocked.
  5. (6) Audit `order.advanced`, `actor_role 'self'`.
  6. (7) The response has the advance shape.
- **`public.queue_cancel_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid, p_reason text, p_refund boolean) returns jsonb`.**
  1. (0) Null actor, key, hash, visit or `p_refund` → `invalid_request`.
  2. (3) The visit (unlocked): none → `not_found`; role check as advance → `forbidden`; `p_refund` and `v.user_id = p_actor` → `forbidden` (D-41); `p_reason` null or `char_length(btrim(p_reason))` not 3–200 → `reason_required`.
  3. (4) Claim `'visit.cancel'`.
  4. (5) Locks. Center inactive → `center_inactive`. Visit not `active` → `visit_not_active`. Otherwise `v_close := private.close_visit(p_visit_id, 'staff_cancelled')`. If `p_refund`:
     - insert `credit_ledger (membership_id, user_id, center_id, entry_type 'refund', quantity 1, visit_id)`;
     - insert `credit_ledger_notes (entry_id, user_id, center_id, reason btrim(p_reason), actor_id, actor_role, request_id)`;
     - compute the balance.

     A unique violation on `credit_ledger_one_refund_per_visit` → `already_refunded` (stored; unreachable under the lock, defensive).
  5. (6) One audit row: `visit.cancelled`, `object_type 'visit'`, `object_id` = `p_visit_id` (A5 follow-up, 9 Dec, architect: the refund audit lookup depends on it), `reason btrim(p_reason)`, `before {status:'active', tea_state, shake_state}`, `after {status:'cancelled', end_reason:'staff_cancelled', tea_state, shake_state, token_no, service_day, refund_entry_id (uuid|null), balance_after (only when refunded)}`.
  6. (7) The response is AC-9's.
- **`public.queue_refund_visit(p_actor uuid, p_request_id uuid, p_request_hash text, p_visit_id uuid, p_reason text) returns jsonb`.**
  1. (3) As for cancel. Own → `forbidden`. Reason rule → `reason_required`.
  2. (4) Claim `'ledger.refund'`.
  3. (5) Locks. Center inactive → `center_inactive`. Visit `status <> 'cancelled'` → `not_refundable {visitStatus}`. An existing refund → `already_refunded {entryId}`. Otherwise insert the refund, the notes row and the balance as for cancel (unique violation → `already_refunded`).
  4. (6) Audit `credit.refunded`, `object_type 'ledger_entry'`, `object_id` = the refund entry, the reason, `after {membership_id, visit_id, debit_entry_id, token_no, quantity:1, balance_after}`.
  5. (7) `{ok:true, entryId, visitId, tokenNo}`.
- **`public.tv_board(p_center_slug text) returns table (token_no integer, kind public.order_kind, state public.order_state, queued_at timestamptz, state_changed_at timestamptz)`** (`language sql stable security definer set search_path = ''`). **Amended 10 Dec (A21a, reviewer I-1; M2 fixed in place, never db-pushed).** Signature, result columns, grants and the 0-row rule for an unknown/malformed/inactive slug are unchanged. The body is exactly:
  ```sql
  select v.token_no, o.kind, o.state, o.queued_at, o.state_changed_at
    from public.centers c
    join public.visits v on v.center_id = c.id
    join public.orders o on o.visit_id = v.id
   where c.slug = p_center_slug
     and c.is_active
     and v.service_day = private.service_day(c.timezone, pg_catalog.now())
     and v.status <> 'cancelled'
     and (o.state in ('queued', 'preparing')
          or (o.state = 'served'
              and o.served_at > pg_catalog.now() - pg_catalog.make_interval(secs => coalesce(
                    (select s.tv_served_linger_s from public.platform_settings s), 60)::double precision)))
   order by (o.state = 'served'), o.kind, o.queued_at, v.token_no
   limit 200
  ```
  - **Linger is server-side**, by `served_at` (D-58; set once by the trigger, never changed). Strict `>`: linger 0 returns no served row, even one served in the same transaction; a row served exactly `linger` seconds ago is out. A changed `tv_served_linger_s` applies at the next call. `coalesce(…, 60)` is defensive only (`platform_settings` is a guarded single row; 60 = `SERVED_LINGER_DEFAULT_S`).
  - **Tea:** a served tea shows until the member (or staff) marks it completed or the linger ends, whichever is first; `completed` is never shown (the member has the drink). **Shake:** a served shake (its visit is then `completed`) shows for the linger.
  - **Order and cap:** open rows (`false`) sort before served rows (`true`), so the 200-row cap can only drop served rows, and only after every open row; within each group `kind, queued_at, token_no` as before. For the rows of 0038 (45)/(46)/(54) the result is unchanged.
  - `state_changed_at` of a returned served row equals its `served_at` (served is the last edge a shake takes, and a tea that leaves `served` leaves the result), so 06 needs no extra column.
  - Privacy unchanged: the function reads `platform_settings` as owner (definer), returns no id, label, name, phone, balance or setting value.

  EXECUTE is for service_role only in 05.
- **`public.member_check_in`** (**create or replace**, same signature and grants). The body is 04 (`20261206000002`) verbatim, except:
  - `declare` adds `v_visit_day date;`.
  - In step (5), the `else` branch's active-visit `select` becomes:
    ```sql
    select v.id, v.token_no, v.service_day into v_visit, v_token, v_visit_day from public.visits v
     where v.membership_id = v_membership and v.status = 'active';
    if v_visit is not null and v_visit_day < private.service_day(v_center.timezone, v_now) then
      perform private.day_close_visit(v_visit, 'check_in');   -- O-1 (c): lazy end, debit kept, no refund
      v_visit := null;
      v_token := null;
    end if;
    ```
  - The header comment's lock order gains "→ (stale visit) visit FOR UPDATE → orders FOR UPDATE" before the advisory lock.

  Nothing else changes: the debit insert, the audit row, the codes and the order are untouched.

**Choice for O-1 (decision).**

| Option | Gives | Costs or risks |
|---|---|---|
| (c) lazy close inside `member_check_in` | Atomic; no infrastructure; a member is never blocked | Touches the only debit writer. Mitigated: a 6-line block before the token step, the debit path verbatim, every 04 test unedited |
| Edge-Function pre-call | Leaves SQL untouched | Two transactions; breaks "one SQL function per request" |
| (b) pg_cron alone | Tidy data | A member is blocked if the job is late or broken; no alerting (D-32) |

**Chosen: (c) + (b).** (c) is the guarantee. (b) gives intent metric 6 and lets staff refund yesterday's no-shows before the member returns. The member app also treats a stale active visit as ended (`is_current_day`), so (c) is reachable even when (b) is late.

### M3 (pg_cron)
```sql
create extension if not exists pg_cron with schema pg_catalog;   -- [Uncertain] A1 probe: local CI stack + hosted dev
create function private.close_stale_visits() returns integer language plpgsql security definer set search_path = '' as $$
-- for r in (select v.id, v.membership_id from public.visits v join public.centers c on c.id = v.center_id
--            where v.status = 'active' and v.service_day < (pg_catalog.now() at time zone c.timezone)::date
--            order by v.accepted_at limit 500):
--   perform 1 from public.center_memberships m where m.id = r.membership_id for update skip locked; if not found → continue;
--   re-read the visit (status = 'active' and still stale) else continue;
--   perform private.day_close_visit(r.id, 'schedule'); n := n + 1;
-- return n;
$$;
revoke execute on function private.close_stale_visits() from public, anon, authenticated;
select cron.schedule('wp-close-stale-visits', '*/15 * * * *', $$select private.close_stale_visits()$$);

```
**CI determinism (Test strategy Q4, decided):** in CI the jobs never fire. Right after `supabase start`, every CI job that starts a stack runs one psql step as `postgres` against the **local** stack only: `select cron.alter_job(jobid, active := false) from cron.job where jobname like 'wp-%';`. Tests call `private.close_stale_visits()` directly, and never toggle jobs. Catalog tests assert each job's name, schedule, command and username; `active = true` is asserted only on hosted dev (nightly). The migration itself stays identical everywhere (no environment branch in SQL). The rollback tests re-apply M3 and so re-schedule the jobs active; they assert schema only and run no time-dependent case. **Amended 10 Dec (A21b, reviewer N-5):** because each migration-test step (`02_app_role`, `03_down`, `04_down`, `05_down`) may reset or re-apply migrations and so re-activate `wp-close-stale-visits` for the rest of the `db` job, the `db` job runs the same switch-off step again **immediately after each migration-test step** (four extra steps, identical `run:` line). The other jobs keep exactly one switch-off step (they run no migration test).
The jobs run as the migration role (postgres). A visit spanning midnight is closed at the first run after center-local midnight. Queues and the TV show only the current service day anyway.

### M1–M3 grants summary
| Object | anon | authenticated | service_role |
|---|---|---|---|
| `staff_queue`, `staff_unserved_visits`, `my_visits` (re-stated) | revoke all | revoke all; SELECT | revoke all; SELECT |
| type `visit_end_reason` | — | USAGE | USAGE |
| `private.queue_member_name`, `private.visit_refunded` | no | EXECUTE (D-24) | EXECUTE |
| trigger functions (incl. `platform_settings_guard`), `private.close_visit`, `private.day_close_visit`, `private.close_stale_visits` | no | no | no (definer callers and pg_cron run as owner) |
| `platform_settings` (RLS on, policy above) | revoke all | revoke all; SELECT on 3 columns | revoke all; SELECT |
| `admin_set_platform_settings` | no | no | EXECUTE |
| `queue_advance_order`, `member_complete_tea`, `queue_cancel_visit`, `queue_refund_visit`, `tv_board` | no | no | EXECUTE |
| tables | unchanged (SELECT only; no write grant to anyone) | | |

### Down scripts (dev/staging only)
- **`…03.down`:** `select cron.unschedule('wp-close-stale-visits')`; drop `private.close_stale_visits`. The extension stays; dropping it could remove other jobs.
- **`…02.down`:** `member_check_in` is restored verbatim from `20261206000002`, with its grants. Drop `admin_set_platform_settings`, `tv_board`, the four action functions, `private.day_close_visit` and `private.close_visit`.
- **`…01.down`:**
  - table `platform_settings` dropped with its policy, guard triggers and function;
  - views: `my_visits` restored to the 04 definition and grants; `staff_queue` and `staff_unserved_visits` dropped;
  - helpers: both dropped;
  - policies: the three 04 policies restored verbatim;
  - triggers: `credit_ledger_refund_complete`, `orders_state_consistent` and `visits_state_consistent` dropped, with their functions;
  - trigger functions: `credit_ledger_reserved_types`, `orders_before_insert`, `orders_before_update` and `visits_before_update` restored verbatim from `20261206000001`;
  - ledger: the refund index dropped; `credit_ledger_shape` restored to the 04 form;
  - audit: `audit_reason_required` restored to the 03 form;
  - orders: the six order constraints and four columns dropped, and `orders_queued_time` re-added as `check (state = 'locked' or queued_at is not null) not valid` (cancelled-from-locked shakes may exist);
  - visits: `visits_end_reason`, the index and the column dropped; the enum dropped.

  **Refund rows, `credit.refunded` and `visit.*` audit rows, and closed visits stay.** They are append-only and valid under the 04 shape (refund `quantity > 0`, visits status/ended_at). The rollback test is `supabase/tests/migrations/05_down.test.sh` (04 pattern). Prod has no 05 data before the release, so rollback there means not promoting.

  **The downs are one-way once the environment holds 05 data (F1, verifier A14, 9 Dec).** `…01.down` drops `visits.end_reason` and the four order timestamps, so completed/cancelled visits and advanced/cancelled orders keep their state but lose those values. Re-applying the same M1 text over that data aborts (whole M1 transaction rolled back, nothing applied) on `visits_end_reason` and on `orders_preparing_time`, `orders_served_time`, `orders_completed_time` and `orders_cancelled_time`. `05_down.test.sh` re-ups from a clean reset, so it does not cover this. Rule and roll-forward: "Backward compatibility & data migration" → "Roll-forward after a down".

## Existing code affected
| File | Change | Current coverage [Certain: file list] | M. |
|---|---|---|---|
| `supabase/migrations/` (+ `down/`) | M1–M3 | 0001–0029 | A |
| `supabase/functions/queue-action/index.ts` (new) | API below; structure copied from `member-checkin` (actorFrom, boundedText, canonical, sqlResponse) | new `queue-action.test.ts` | A |
| `supabase/functions/_shared/queue.ts` (synced), `scripts/sync-domain.sh` | add `queue.ts` | `domain-sync.test.sh` | A |
| `supabase/config.jsonc` | `"queue-action": { "verify_jwt": false }` | — | A |
| `.github/workflows/deploy.yml` | deploy `queue-action --no-verify-jwt` | — | A |
| `.github/workflows/regression.yml` | 05 Deno files; step (b) T10–T12, T14 + reconciliation lines (in the test script) | `regression-wiring.test.sh` | A |
| `.github/workflows/ci.yml`, `android-e2e.yml` | every job that starts a stack: one cron-disable psql step after `supabase start` (M3 note). Realtime stays excluded everywhere (no change to `-x`). Never batched (CI change, D-44) | `regression-wiring.test.sh` | A |
| `supabase/functions/console-admin/index.ts` | new action `platform.settings` `{staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS}` (integers) → `admin_set_platform_settings`; codes `invalid_value` 400, `forbidden` 403 | `console-admin.test.ts` (append) | A |
| `packages/domain/src/queue.ts` (new), `errorCopy.ts`, `orderLabels.ts`, `index.ts` | FR-9 | `errorCopy.test.ts`, `orderLabels.test.ts`, new `queue.test.ts` | A |
| `apps/web/app/console/members/[membershipId]/page.tsx`, `components/console/LedgerHistoryTable.tsx` | `visit_token_no` in the select; Token column (AC-23) | `member-detail.spec.ts` | A |
| `docs/test-data.md` | pool members may check in repeatedly once their visit ends; tests end their visits (cancel); fixture wallets still never written | — | A |
| `apps/mobile/src/app/index.tsx`, `components/StaffHome.tsx` | staff branch renders the chooser or the Queue in place (`app/index.tsx` unchanged); the "Queues arrive soon" card removed | `HomeScreen.test.tsx`, `routing.test.tsx` | B |
| new `apps/mobile/src/app/queue/index.tsx` (guard route only), `app/queue/not-served.tsx`, components (designer names; the Queue is a component rendered by the staff home) | queue, sheet, Not served; routes take no params (D-51) | new | B |
| new `apps/mobile/src/lib/queue.ts`, `useStaffQueue.ts`, `useStaffCenter.ts` | reads, `invoke('queue-action', {region:'ap-south-1'})` with a 10 s abort, `wp_staff_center:<userId>` | new | B |
| `apps/mobile/src/lib/visits.ts`, `useVisitStatus.ts`, `components/VisitStatusScreen.tsx`, `MemberWallet.tsx` / `ActiveVisitRow.tsx` | read by `visit_id` after the first read; Done with tea; `is_current_day` | `visits.test.ts`, `VisitStatusScreen.test.tsx`, `ActiveVisitRow.test.tsx` | B |
| `apps/mobile/src/components/LedgerList.tsx` | token line also on `refund` rows | `LedgerList.test.tsx` | B |
| `apps/mobile/.maestro/` | staff queue flows (tester) | — | B |

**Existing tests whose expectations change.** The tester's Test strategy §9 #1–#16 is the authoritative list (checked against the files). Architect verdict for each row: **contract change, not weakening.** Each case keeps its property or asserts more.
| # | Test | Change (summary; §9 has the line numbers) | Architect ruling |
|---|---|---|---|
| 1 | `0008` coverage guard | + `staff_queue`, `staff_unserved_visits`, `platform_settings` → 0030 | contract change, not weakening |
| 2, 3 | `0009` l.84–89, `0028` l.166–173 private EXECUTE set | + `queue_member_name`, `visit_refunded` (exact set kept) | contract change, not weakening (D-24 extended) |
| 4 | `0023` S/SM/CA/CB/PA cells for `visits`/`orders`/`menu_items` and CA/CB/PA `visit_token_no`; **`0029` l.193–196 (menu as CA/PA) and l.246–272 (`with_token=0`)** | 0/null → 05 matrix values (exact row sets) | contract change, not weakening (D-49 superseded) |
| 5 | `0029` l.158–167 `my_visits` columns | + 4 appended in order | contract change, not weakening |
| 6 | `0024` l.134–136 and l.157–170 (raw inserts of non-active visits used to hit `visits_end_time`), l.417–420 (owner UPDATE to `completed`) | add the matching `end_reason` (`served` for completed, `staff_cancelled` for cancelled) so the **same** `visits_end_time` constraint is the one that fires. CHECK constraints are evaluated in name order, and `visits_end_reason` sorts first. The UPDATE also gains `end_reason='served'`; under the 05 state backstop its orders must already be tea `completed` / shake `served`, or the case asserts the 23514 `visits: state mismatch` at commit instead (tester picks the one that keeps its property). My earlier text ("only status and ended_at" message / `orders_queued_time` text) was wrong: no 04 case asserts either | contract change, not weakening |
| 7 | `migrations/04_down.test.sh` l.138 | apply only the two 04 files with `psql` + `migration repair --status applied`. `03_down.test.sh` needs **no** change (it already uses `db reset --version`) | contract change, not weakening |
| 8 | `volume-timing.test.sh` | + T10–T12, T14, reconciliation (5 parts), self-test verdicts | stricter |
| 9 | `HomeScreen.test.tsx` l.19–30, l.164; Maestro `staff-multi-center`, `staff-member-view`, `staff-checkin-member-view`, `access-changed` | staff home → queue or chooser; Member view and the console hint move into More, and the hint copy changes. **Flag for the designer:** confirm the moved Member view and the copy "Manage staff and members on the web console." | contract change, not weakening |
| 10 | `visits.test.ts` l.99–168, `VisitStatusScreen.test.tsx` later-read cases | later reads `visit_id=eq.`; first read unchanged; `MY_VISITS_COLUMNS` + 4 | contract change, not weakening (C-1) |
| **11 (critical)** | `test-utils/isolation_prelude_04.psql` l.174–176 sets a visit `completed` with tea `queued`, shake `locked` | must walk the real edges (tea → preparing → served → completed, which unlocks the shake; shake → preparing → served, which completes the visit with `end_reason='served'`) as owner. Otherwise M1's `visits_end_reason` CHECK and the deferred state check abort 0023, 0024 and 0029 at load. 0029 l.180–183 (MAB@B row) then reads tea `completed`, shake `served` | contract change, not weakening (the prelude stays a valid completed visit, now reachable by the 05 rules) |
| 12 | `0020` guard (d) | `my_visits` now reads `credit_ledger` (`refunded`) → covered elsewhere 0030 | contract change, not weakening |
| 13 | `0023` guard (d) | `staff_queue`, `staff_unserved_visits` read `visits`/`orders` → covered elsewhere 0030 | contract change, not weakening |
| 14 | `member-detail-debit.spec.ts` l.80–83 (asserts **no** token) | flip to the AC-23 positive assertions | contract change, not weakening (04 R-4 closed) |
| 15 | `orderLabels.test.ts` l.44–54 (`cancelled` → UNKNOWN) | `cancelled` gets the designer's copy | contract change, not weakening |
| 16 | `errorCopy.test.ts`, web `lib/error-copy.test.ts`, `domain-sync.test.sh` (+ `queue.ts`), `regression-wiring.test.sh` | additions | stricter |
Unchanged by design [Likely; tester confirms]: 0017 (l.162, l.212), 0025 l.198/201, 0026 (`member_check_in` with no stale visit), 0027, 0013, `03_down.test.sh`.

## Backward compatibility & data migration
- No data is rewritten. New columns are nullable, and existing rows satisfy every new constraint (M1 note).
- **APK 1.1.0 with the 04 JS (before 05-B lands):** members keep checking in. The status screen polls `status=eq.active`, so a served or cancelled visit shows "This visit has ended…" (04 copy, acceptable). A stale visit is closed by the job. No new APK: 05-B is JS-only (EAS Update, runtime `appVersion` 1.1.0).
- **05-A alone:** nothing calls `queue-action`. The job starts closing yesterday's dev/staging visits, which unblocks pool members and staging testers. The console shows tokens.
- **Deploy order:** `db push` (M1→M3) → functions (`queue-action --no-verify-jwt`; `member-checkin` unchanged) → web → EAS Update (05-B).
- **Test data:** tests that check in use pool members with their own grant and end their visits through `queue-action` cancel, so the pool can be reused. Fixture wallets are never debited or refunded.
- **A21a in-place M2 fix (10 Dec):** M2 has never been `db push`ed to any persistent database (dev/staging/prod; plan Migrations, N-6), so `tv_board`, the reason trim and the `close_visit` message are fixed in the M2 file itself, not in a new migration. `tv_board` has no consumer yet (06 not built), so its narrower result is not a breaking change. `…02.down` stays valid unchanged (same function names and signatures).

### Roll-forward after a down (F1, architect, 9 Dec)
**Rule.** On an environment that holds 05 data (any visit not `active`, or any order not in `queued`/`locked`), a fault in 05 is fixed by a **forward-fix migration** on top of M1–M3 (05 holds the schema lock until A21; after that, whoever holds it). The downs are for an environment without 05 data, or an emergency where the owner accepts that the roll-forward needs the backfill below. A down is never followed by re-applying the unchanged M1.

**Why.** After `…01.down`, the facts the dropped columns held are still derivable, so the backfill is exact, not invented:
- `visits.end_reason`: `completed` has one writer (shake served) → `served`; `cancelled` has two writers, told apart by their audit rows (`visit.day_closed` → `day_closed`, `visit.cancelled` → `staff_cancelled`; both `object_type 'visit'`, `object_id` = the visit).
- Order timestamps: the column of the order's current state equals `state_changed_at` (set by the 05 trigger in the same statement). Earlier states come from the `order.advanced` audit row (`object_id` = the order, `after->>'state'` = that state); its `occurred_at` defaults to `now()` in the same transaction as the trigger's `now()`, so it is equal [Likely: M2 never sets `occurred_at`]. `queued_at` is a 04 column and survives the down.

**Roll-forward (only after a down with 05 data present).**
1. Check history: `supabase migration list` on dev **and** staging. If `20261210000001` is still applied on any environment, roll that environment back too (same procedure) or do not use this path: a changed M1 under an applied version would diverge silently (no checksum). Prod never has M1 before R1.
2. Roll-forward PR (architect + tester + builder, never batched): re-add M1–M3 under the **same versions** (test file names unchanged), with M1 changed only by **block B** below: B-1 immediately after `alter table public.visits add column end_reason …;` and before `visits_end_reason`; B-2 and B-3 immediately after the `add column … cancelled_at timestamptz;` statement and before the `orders_queued_time` constraint. Both are before the `create or replace` of `visits_before_update`/`orders_before_update`, so the 04 trigger bodies are still active: they leave `end_reason`, the four timestamps and `state_changed_at` free (04 identity lists, `20261206000001` l.106/l.155) [Certain]. The 05 bodies would refuse these updates (same status / same state). M2 and M3 re-apply unchanged (create or replace / `cron.schedule` upsert by name). On a fresh or 04-only database every update in B touches 0 rows.
3. The tester first adds a case to `05_down.test.sh`: 05 data (one served visit, one staff-cancelled with refund, one day-closed, one tea `preparing`→cancelled) → downs → re-up with the changed M1 → `end_reason` and the four timestamps equal their pre-down values. Red before the builder's M1 change (the unchanged M1 aborts on `visits_end_reason`).
4. Deploy per the usual order, then run the nightly reconciliation (b) parts 1–5 on dev (0 mismatches) before any further 05 work.

**Block B (exact SQL).**
```sql
-- B-1 (F1): visits ended by 05 before a down. No-op on a fresh or 04-only database.
update public.visits v set end_reason = case
    when v.status = 'completed' then 'served'::public.visit_end_reason
    when exists (select 1 from public.audit_events a where a.object_type = 'visit' and a.object_id = v.id
                  and a.action = 'visit.day_closed') then 'day_closed'::public.visit_end_reason
    when exists (select 1 from public.audit_events a where a.object_type = 'visit' and a.object_id = v.id
                  and a.action = 'visit.cancelled') then 'staff_cancelled'::public.visit_end_reason
  end
 where v.status <> 'active' and v.end_reason is null;
do $$ begin
  if exists (select 1 from public.visits where status <> 'active' and end_reason is null) then
    raise exception 'F1 backfill: ended visit without a 05 audit row' using errcode = '23514';
  end if;
end $$;

-- B-2 (F1): orders moved by 05 before a down.
update public.orders o set
  preparing_at = coalesce(
    (select min(a.occurred_at) from public.audit_events a where a.object_type = 'order' and a.object_id = o.id
       and a.action = 'order.advanced' and a.after->>'state' = 'preparing'),
    case when o.state = 'preparing' then o.state_changed_at end),
  served_at = coalesce(
    (select min(a.occurred_at) from public.audit_events a where a.object_type = 'order' and a.object_id = o.id
       and a.action = 'order.advanced' and a.after->>'state' = 'served'),
    case when o.state = 'served' then o.state_changed_at end),
  completed_at = case when o.state = 'completed' then o.state_changed_at end,
  cancelled_at = case when o.state = 'cancelled' then o.state_changed_at end
 where o.state not in ('queued', 'locked')
   and o.preparing_at is null and o.served_at is null and o.completed_at is null and o.cancelled_at is null;

-- B-3 (F1): fail closed with a clear message instead of a bare constraint error.
do $$ begin
  if exists (select 1 from public.orders where (state in ('preparing', 'served', 'completed') and preparing_at is null)
                                            or (state in ('served', 'completed') and served_at is null)) then
    raise exception 'F1 backfill: advanced order without a 05 audit row' using errcode = '23514';
  end if;
end $$;
```
A B-1/B-3 exception means a row was written outside the M2 functions (e.g. an owner edit): M1 aborts, nothing is applied, route to the architect; never fill such a row with a guess. A cancelled order that never reached preparing keeps `preparing_at` null (allowed; the 05 trigger would also leave it null). A tea that was `served` when its visit was cancelled keeps `served` with `served_at` from the audit row.

**Options considered.**
| Option | Cost now | Effect |
|---|---|---|
| **A (chosen): rule + block B written here, applied only in a roll-forward PR after a real down with 05 data** | none (docs) | Forward fix stays the default; the backfill is ready and exact. Cost if used: one never-batched PR that edits M1 and one new `05_down` case. |
| B: add block B to M1 now (before A21), plus the `05_down` re-up-over-data case | one migration step (never batched, ≈ 0.5) before the merge checkpoint | Downs become two-way with the same file; adds SQL that runs (as a 0-row no-op) on every environment incl. prod. Planner/owner may choose it; no architect objection. |
| C: forbid downs once an environment holds 05 data | none | Simplest, but removes the emergency path the plan's rollback order relies on. Rejected. |

## API / interfaces
### Error codes (05 additions; 02–04 tables stay the source for the rest)
| Code | HTTP | Extra | Stored |
|---|---|---|---|
| `invalid_transition` | 400 | — | no |
| `state_changed` | 409 | `currentState`, `tokenNo`, `visitStatus` | yes |
| `visit_not_active` | 409 | `visitStatus`, `endReason` | yes |
| `not_refundable` | 409 | `visitStatus` | yes |
| `already_refunded` | 409 | `entryId` | yes |
| reused: `invalid_request` 400, `reason_required` 400, `unauthorized` 401, `forbidden` 403, `pin_change_required` 403, `not_found` 404, `method_not_allowed` 405, `center_inactive` 409 (stored after the claim), `idempotency_conflict` 409, `rate_limited` 429, `error` 500 | | | |
A noop is 200 `{ok:true, noop:true, …}`, never `state_changed` (designer R-1 preference adopted).

### Edge Function `queue-action` (POST; `verify_jwt:false`; region ap-south-1)
Sequence:
1. method;
2. Bearer shape → `getUser` (401/500 as `member-checkin`);
3. `hit_rate_limit('queue-action:<actor>', 60)` > 120 → 429;
4. a JSON object ≤ 4 KB, else `invalid_request`;
5. `validateQueueRequest` (domain). The key set must be **exactly** one of the following, with no extra keys and every key present:
   - `{action:'advance', idempotencyKey: uuid, orderId: uuid, expectedState: OrderState}`;
   - `{action:'tea_done', idempotencyKey, visitId: uuid}`;
   - `{action:'cancel', idempotencyKey, visitId, reason: string (≤ 400 chars raw), refund: boolean}`;
   - `{action:'refund', idempotencyKey, visitId, reason: string}`.

   A violation is `invalid_request`. An `expectedState` that is not an enum value is `invalid_request`; an enum value that is not a staff edge is `invalid_transition`. A reason with a trimmed length outside 3–200 is `reason_required`.
6. `request_hash` = SHA-256 of the canonical body without `idempotencyKey`;
7. `rpc(<function by action>)`;
8. the `sqlResponse` mapping (ok 200; known code → status; else 500).

No CORS headers. Logs per D-32: the reason is never logged. Clients call `supabase.functions.invoke('queue-action', {body, region:'ap-south-1'})` with their own 10 s abort. The D-53 `/functions/v1/` backstop (20 s) stays above it.

### Polling contract (05-B staff, 06 TV; D-57)
| Item | Staff queue (05-B) | TV (06) |
|---|---|---|
| Source | `staff_queue` (RLS, explicit column list) | `tv_board(slug)` (service role in 05; 06 picks its access path) |
| Interval | `platform_settings.staff_poll_interval_ms` | `platform_settings.tv_poll_interval_ms` (read by 06's server with the service role) |
| Settings refresh | start, foreground, every 10 min; fallback `DEFAULT_POLL_INTERVAL_MS` | same rule, in 06 |
| Runs when | screen focused, app foreground, online; one read in flight | page visible (`visibilityState`), online; one read in flight |
| Extra reads | after each definite action answer; pull-to-refresh | on becoming visible |
| Stale | `pollIsStale(lastOk, now, interval)` → "Couldn't update / Reconnecting…", data not shown as current | same; tokens dimmed or hidden (06 UX-AC) |
| Target | commit → visible ≤ interval + 1 s (p95) | same |
`tv_served_linger_s` (amended 10 Dec, A21a, reviewer I-1): **`tv_board` applies the linger itself** (served rows only while `served_at > now() − linger`, open rows first, cap 200; M2 `tv_board`). 06 renders what each poll returns and does not filter by linger; a served token leaves the board at the first poll after `served_at + linger` (≤ linger + `tv_poll_interval_ms`). 06 reads `tv_served_linger_s` only if its UI needs it (e.g. a fade); it is never needed for correctness.
**Supersedes** the Realtime wording in the merged UX section (R-7 line and the staff refresh of "5 s"). The UX lines are updated to "polling at the platform staff interval".

### Platform settings write (AC-19b; 05-A)
`public.admin_set_platform_settings(p_actor uuid, p_request_id uuid, p_request_hash text, p_staff_poll_interval_ms integer, p_tv_poll_interval_ms integer, p_tv_served_linger_s integer) returns jsonb`. It is a 02-pattern definer function, EXECUTE for service_role only.
1. (0) Null actor, key or hash, or a malformed hash → `invalid_request`.
2. (1) Replay.
3. (2) `actor_gate` ≠ `platform_admin` → `forbidden` (`pin_change_required` passes through).
4. (3) Any null or out-of-bounds value → `invalid_value`.
5. (4) Claim `'platform.settings'`.
6. (5) `select … for update` on the row. Values identical → ok `noop:true` (stored, no audit). Otherwise update with `updated_by = p_actor`.
7. (6) One audit row: `actor_role 'platform_admin'`, action `platform.settings_changed`, `object_type 'platform_settings'`, `object_id` = the fixed id, `center_id` null, reason null, `before`/`after` = the three values.
8. (7) `idem_complete`: `{ok:true, noop, staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS}`.

Error code added: `invalid_value` (400, not stored).

### Reads (RLS)
- Staff queue: `staff_queue?select=*&center_id=eq.<c>&visit_status=eq.active`. The app sorts tea by `tea_queued_at` and shake by `shake_queued_at` (strict FIFO).
- Not served: `staff_unserved_visits?select=*&center_id=eq.<c>&order=service_day.desc,token_no.desc&limit=50&offset=<n>`.
- Member status: first `my_visits?select=*&status=eq.active&center_id=eq.<c>` (04), then `my_visits?select=*&visit_id=eq.<id>`.
- Console history: the 03 select + `visit_token_no`.
- 06: `rpc('tv_board', {p_center_slug})` via service role, or a grant chosen by 06.

### Mobile routes (D-51)
The Queue has no screen route of its own: the staff branch of the home route renders the center chooser or the Queue in place, so the 02/03 session, role re-read, access-ended notice and Member view duties stay in one place. `/queue` is a guard route only: it reads no params, renders nothing and returns to the existing home (`back()` if possible, else `replace('/')`). `/queue/not-served` takes **no params**. The center comes from `useStaffCenter` (SecureStore + `my_role_assignments`), and every write needs a tap. No route renders param text. _(Amended at the plan gate, 9 Dec: architect ruling on tester F2, option (a); recorded as plan deviation.)_

## UX flows & screens
_Designer section (merged by orchestrator, 9 Dec; source ux-draft.md)._

Binding inputs: intent (approved, owner ruling 9 Dec: O-1 (c) + staff cancel, O-2, O-3 (a), O-4 yes, O-5, O-6 architect, O-7 keep 4 tea states, O-8 D-22, O-9 split), architecture (order states, D-03, D-04, D-17, D-22, D-29, D-30 analogue, D-36, D-41, D-48, D-51, D-53), ui-reference.md, 04 spec UX §0–§14 (state copy, a11y mechanics 9.1–9.7, status screen §8), the 02/03 mobile code (`StaffHome`, `HomeScreen`, `CenterSwitcher`, `useMemberCenter`, `VisitStatusScreen`, `useVisitStatus`, `OrderStatePill`, `ErrorLine`, `TryAgain`, `OfflineBanner`) and prototype v0.3 staff mode ("Counter workspace", tabs "Tea · n" / "Shake · n", queue cards with token, status, member name, drink line and one action button; empty "No active tea orders."). The PRD docx could not be read as text in this session; §8 UX rules are taken from the orchestrator brief (staff mobile-only, one-handed, large targets, queue-first, connection state, no ambiguous double taps) [Likely complete].

Deliberate differences from the prototype: (1) tea has 3 staff steps, not 2 (O-7: `queued → preparing → served → completed`; the prototype's "Mark tea Completed" from Preparing skips Served); (2) the debit happens at acceptance (D-03), so the prototype footnote "Shake debit occurs only when staff marks it Served" is dropped; (3) "Tea is complimentary" → "free" (04 words rule); (4) tabs move to the bottom (one-handed reach, §0).

Everything below is **05-B** (Android) unless tagged [A]. Example data: read-only fixture names ("E2E Member") for display; every write example uses a never-deleted pool member shown as "E2E Tmp Member". Field and code names are proposals; the architect's API wins (see Reconciliation at the end).

### 0. Cross-cutting rules (05 additions)
1. **Words.** "Queue" (the list), "counter" (tea counter, shake counter), "Tea done" (staff and member action that sets tea `completed`; never "Completed" on a button), "Served" (handed over at the counter), "Cancel visit", "Refund 1 credit" (button), "refund" (noun). Token as `formatToken` and read digit by digit (04 §0). Member names are the per-center display name from the membership (O-5); never a phone, balance or other center's data on any staff screen.
2. **Staff state labels** (new `staffOrderStateLabel(kind, state)` next to `orderStateLabel` in `@wp/domain`; text + glyph, glyph hidden from TalkBack; pills as 04: ink on mint, ink on line for waiting; never muted on line):

   | Kind · state | Staff pill | Glyph | Next action (primary button) | Busy label |
   |---|---|---|---|---|
   | tea `queued` | In queue | ○ | Start preparing | Starting… |
   | tea `preparing` | Preparing | ◐ | Mark served | Marking served… |
   | tea `served` | Served, drinking | ● | Tea done | Saving… |
   | tea `completed` | (card leaves the Tea queue) | — | — | — |
   | shake `locked` | Waiting for tea | ‖ | (none on the shake card; "Tea done" appears only when tea is `served`, §2c) | — |
   | shake `queued` | In queue | ○ | Start preparing | Starting… |
   | shake `preparing` | Preparing | ◐ | Mark served | Marking served… |
   | shake `served` | (card leaves; visit complete) | — | — | — |
   | `cancelled` / unknown | (card leaves) | — | — | — |

   Member labels (04 §0 `orderStateLabel`) are unchanged; staff and member wording differ on purpose ("Served, drinking" vs "Ready at the tea counter").
3. **One tap per state change, server-confirmed (intent metric 1, architecture "a queue action is disabled until the server confirms").** Each forward transition is exactly **one tap on the card's primary button**, from the queue screen, no confirm dialog. The tap sends `{orderId, expectedState, idempotencyKey}` (architect's names). While in flight: that card's button shows the busy label + hidden spinner, `accessibilityState.disabled`; the card's overflow is disabled; **other cards stay usable** (one in-flight action per order, not per screen; see Reconciliation R-3). No optimistic change: the pill and button change only after the server's answer.
4. **Confirmation beat (no ambiguous double taps, PRD §8).** After a confirmed transition the card shows, for **800 ms**, a confirmed button (mint fill, ink text, "✓" hidden from TalkBack, e.g. "✓ Preparing", `accessibilityState.disabled`) before the next action label appears. A tap during the beat does nothing. A double tap therefore advances one step only: the second tap lands on a disabled busy or confirmed button. The card **never moves under the finger** during the beat: a card leaving the list (tea done, shake served, cancelled) stays in place with "✓ Tea done" / "✓ Served" for the beat, then collapses; cards below it slide up only after the beat. FIFO position never changes because of a state change (list order = `queued_at`, §2).
5. **Vibration** (RN `Vibration`, already used by 04, no native change): one short vibration (`Vibration.vibrate(40)`) when the server confirms a staff transition, so the action is confirmed without looking. None on refusals, refreshes or new orders [Likely; owner Q-2].
6. **Idempotency (D-48 rules applied to staff actions).** One key per (card, intended transition), created on the tap. **No answer** (network error, timeout, 5xx) → same key on "Try again"; **any definite answer** (2xx or 4xx) → key dropped. If a refresh shows the order already in the target state while a "no answer" error is showing, the error clears, the key is dropped and the card shows the new state (no beat, no vibration: nothing was confirmed to this phone). Keys live in screen memory only. Time limit: staff action calls go through the timed client (D-53) with a caller abort of **10 s** [Likely; architect sets, e.g. `QUEUE_ACTION_TIMEOUT_MS`], shorter than check-in because the staff member is waiting at the counter.
7. **Live updates (O-6; owner 9 Dec 08:33: polling only).** All reads sit behind one hook `useStaffQueue(centerId)` (like 04 `useVisitStatus`). **Polling** every `staff_poll_interval_ms` (platform setting, default 2 s) while the queue is focused, the app is in the foreground and online, one read in flight, plus one read right after every confirmed action, pull-to-refresh, tab switch never triggers a read (both tabs come from one read). "Reconnecting…" means a poll failed once; the stale state shows once the last good read is older than 2 × interval. The status line (§2a) shows freshness. [architect edit, owner ruling 08:33]
8. **Large font / small width.** Designed at 360 × 640 dp, works at 320 dp and font scale 200 %: list scrolls, cards stack content vertically, token `maxFontSizeMultiplier` 1.5 (never wraps), names wrap (no ellipsis), buttons `minHeight` 56 and wrap. **Exception to 04 §0 "no fixed bottom bar":** the counter tab bar (§2b) is fixed at the bottom for one-handed switching; its labels use `maxFontSizeMultiplier` 1.3 and the bar grows in height (min 64 dp) rather than truncating; the list gets bottom padding equal to the bar height so the last card is never covered. Proposed for ui-reference (§11).
9. **Accessibility mechanics** (04 §0 9.1–9.7 apply). Additions: queue action targets ≥ 56 dp (ui-reference "staff ≥ 56 dp for queue actions in 05"), overflow and tabs ≥ 48 dp; **focus or announce, never both**: a refusal on a card after a tap moves focus to the card's error line (focus-only, like 04 F1); background changes (new orders, another phone's update, refresh failure) are announced politely and never move focus; a card collapsing after the beat moves focus (if it was inside that card) to the next card's summary, else to the tab content heading.
10. **Route params (D-51).** New routes take only ids: `/queue` (guard route, no params, renders nothing, returns to home; the Queue itself is rendered in place by the staff home, center from the device preference checked against the staff member's own assignment read), `/queue/not-served` (no params). No param is rendered; no action runs because of a link; every write needs a tap.

### 1. Android: Staff active center (D-29) — B
| | |
|---|---|
| Purpose | Put the counter worker on one center's queue with zero taps on most launches. |
| Data | The staff member's active assignments at active centers (the 02 home read: `role_assignments` + centers, roles `staff`/`center_admin`). Preference key `wp_staff_center:<userId>` in SecureStore (same pattern as `wp_member_center`, UI only, never authZ, never sent). Hook `useStaffCenter(userId, centers)` mirrors `useMemberCenter` (unknown/stale id → chooser, not a silent pick, see below). |
| 1 center | Staff mode opens the Queue (§2) for it directly. No chooser, nothing stored. |
| > 1 center, stored choice still valid | Queue for the stored center directly. Header shows the center name + "Change" (§2a). |
| > 1 center, no valid stored choice | **Choose your center** screen (replaces today's `StaffHome` card list): h1 "Choose your center" · intro "Pick the center where you're working now. You can change it at any time." · one row per center (sorted by name; name, location, role "Staff"/"Center admin"; ≥ 56 dp; `accessibilityRole="radio"` in a radiogroup, as `CenterSwitcher`) · tap = choose, store, open Queue (1 tap). Header keeps "Sign out" and, when available, "Member view" (03 §9c) as a row under the list. No "Queues arrive soon" card any more. |
| Change | Queue header "Change" → the same screen as a full-screen modal with "Close"; the current center is `checked`; choosing another stores it, closes, focus to the Queue header (center name), announcement "Showing E2E Center B queue." (as `CenterSwitcher`). |
| States | **Loading:** existing 02 loading. **Offline at launch:** 02 rule "Offline: showing last known centers" applies to the chooser; the Queue opens with the offline state (§2g). **0 usable centers** (every assignment revoked or every center inactive): 02 behaviour (the app re-reads roles; mode becomes member, or the 02 access-changed path) [Certain: unchanged]. **Stored center no longer assigned / inactive:** chooser with an info line (mint, "i", not announced, focus on h1): "You no longer have access to {stored center}. Choose a center." when the stored id matches a known center name in this run, else no line. |
| a11y | Focus on h1 on open; rows read "E2E Center, Puducherry, Center admin"; chosen row "checked". |
| Sentry test button (01 AC-15) | Designer B9 (h), as built accepted for R1: "Send test error to Sentry (dev only)" shows only on this chooser in staff mode (dev/staging builds only, as on the member shell), never on the Queue or in "More" (keeps the counter screen clean). A one-center staff member tests Sentry through Member view or a two-center test account. |

### 2. Android: Queue (counter workspace) — B
Entry: staff mode start (§1), Change center, back from Not served (§5). Hardware back on the Queue = Android default (leave app); Member view stays reachable from "More".

#### 2a. Layout (top to bottom; TalkBack order)
1. Offline banner (02 `OfflineBanner`, "No connection") when offline.
2. **Header** (paper, 56 dp): eyebrow "COUNTER" · center name (20, semibold, `accessibilityRole="header"`) · text button "Change" (only with > 1 center; label "Change center") · text button "More" (label "More options") → menu (§2h). Prototype "Counter workspace" title dropped (space for the list). **Top inset (designer B9 (i), #90):** the Queue screen's root container has a fixed `paddingTop: 48` (cream above the paper header), the same value as the Not served header and the check-in screens, so the offline banner, "Change" and "More" sit fully below the status bar on an edge-to-edge phone. A safe-area-inset pattern for every screen stays in #90 (later).
3. **Status line** (one element, muted 14 on cream ≥ 4.5:1 [Certain: 4.99:1, corrected 10 Dec, §9a]): "● Live · updated 10:42 am" when fresh; "Reconnecting… · last updated 10:42 am" (a poll failed once); "! Couldn't update. Last updated 10:42 am." + inline `TryAgain` (≥ 48 dp) once the last good read is older than 2 × `staff_poll_interval_ms` (`pollIsStale`) while online [architect edit, owner 08:33]; offline: "Last updated 10:42 am". Glyphs hidden from TalkBack.
4. **Notice slot** (mint, "i"; at most one; polite, not focused): state-changed and other background notices (§2e). Disappears after 8 s or on the next tap anywhere on the queue. **Toast slot** directly below it (mint, "✓"; success toasts of §4, 4 s, polite). Notice and toast may show together (designer B9 (b)): they report different events, each keeps its own timer, the notice stays above the toast, and neither clears the other.
5. **Tab content heading** (h2, `accessibilityRole="header"`): "Tea queue" / "Shake queue", with the count in its label ("Tea queue, 3 orders").
6. **List** (scroll; pull-to-refresh label "Refresh queue"): order cards in **strict FIFO by `queued_at`** of the tab's order kind (tea: check-in time; shake: unlock time), oldest first. Only the center's **current service day** (O-1 (c)). Shake tab adds the "Waiting for tea" section (§2c) below its queue.
7. **Counter tab bar** (fixed bottom, §0 8): two tabs, each half width, ≥ 64 dp: "Tea · 3" and "Shake · 2". Selected tab: green fill, paper text (7.71:1) + top underline 3 dp + bold; unselected: paper fill, ink text; never colour alone (selected also bold + underline + `accessibilityState.selected`). `accessibilityRole="tablist"` / `"tab"`, labels "Tea counter, 3 orders" / "Shake counter, 2 orders, 1 waiting for tea".

#### 2b. Counter switch (PRD §11 "one person covers both counters without losing order state")
- One tap on a tab switches the list; no read, no reset: each tab keeps its own scroll position, any in-flight action keeps running (its card shows the result when the tab is shown again; a refusal on a hidden tab also raises a polite notice "Token 012 on the tea counter: {copy}"), and the last tab is kept for this run (memory only; every launch opens Tea) [Likely].
- **Badge counts** = cards in that tab's main list: Tea = tea `queued` + `preparing` + `served`; Shake = shake `queued` + `preparing`. "Waiting for tea" is not in the Shake badge (it is spoken in the tab label and shown in the section heading). Counts update with every read; a count change is not announced (new orders are, §2e).

#### 2c. Order card (`QueueOrderCard`)
| Part | Detail |
|---|---|
| Container | Paper card, radius 24, line border, padding 16; one card per order. Card being acted on keeps its place (§0 4). |
| Row 1 | **Token** left (36 sp, bold, tabular, `maxFontSizeMultiplier` 1.5) · state pill right (§0 2) · overflow button "⋯" at the top right (48 × 48 dp, label "More for token 0 1 2"), kept away from the primary button (> 24 dp gap). |
| Row 2 | Member display name (18, semibold, ink; wraps). |
| Row 3 | Drinks: tea card "Ginger · Warm" (Surprise me: "Mint · Warm · surprise", the flavor the server chose; staff must make the resolved flavor); shake card "Vanilla". Muted line "Waiting 4 min" (from `queued_at`, device clock, whole minutes, "Waiting under 1 min" below 1; not shown in `served`) [Likely; owner Q-4]. |
| Primary button | Full width at the **bottom of the card** (thumb side), `minHeight` 56, green fill + paper text; label = next action (§0 2). Busy, beat and offline styles per §0 3–4 and ui-reference "Disabled". No button for shake `locked` (it is in the Waiting section instead). |
| Error line | Under the primary button (danger, "!"): refusal or no-answer copy (§7), plus "Try again" (≥ 48 dp) for no answer only. |
| a11y | Summary is one element: "Token 0 1 2, E2E Member, Ginger, warm, in queue, waiting 4 minutes." (surprise: "…, Mint, warm, surprise, …"). Spoken wait (designer B9 (e), as built): "waiting under 1 minute" below 1, "waiting 1 minute" at 1, "waiting {n} minutes" from 2; nothing in `served`. Then the primary button ("Start preparing, token 0 1 2"), then the overflow. Pill glyph hidden. |

**Shake tab "Waiting for tea" section** (below the shake queue; heading h3 "Waiting for tea · 2", label "Waiting for tea, 2 visits"): one compact card per visit whose shake is `locked`, FIFO by tea `queued_at`. Content: token, name, shake label, tea state as text ("Tea in queue" / "Tea preparing" / "Tea served"). Action: **"Tea done"** primary button only when tea is `served` (1 tap, same rules as §0 3–4; sets tea `completed`, which unlocks the shake: the card collapses after the beat and the shake card appears in the queue above at its unlock time, i.e. at the bottom of the queue). Tea not yet served: no button, line "Tea isn't served yet." (muted). Overflow "⋯" as on order cards. Section hidden when empty.

#### 2d. Taps (intent metric 1; Maestro counts these)
| Transition | Where | Taps from the Queue screen |
|---|---|---|
| tea queued → preparing | Tea tab card "Start preparing" | 1 |
| tea preparing → served | Tea tab card "Mark served" | 1 |
| tea served → completed (shake unlocks) | Tea tab card "Tea done", **or** Shake tab Waiting card "Tea done", **or** member "Done with tea" (0 staff taps) | 1 |
| shake queued → preparing | Shake tab card "Start preparing" | 1 |
| shake preparing → served (visit completes) | Shake tab card "Mark served" | 1 |
| switch counter | tab | 1 (not a state change) |
| cancel visit (no refund) | "⋯" → "Cancel visit…" → reason chip → "Cancel visit" | 4 (not a forward transition; deliberate, §4; owner Q-3) |
| cancel + refund | as above + "Refund 1 credit" checkbox | 5 |
| refund an ended visit | More → Not served → "Refund 1 credit…" → reason chip → "Refund 1 credit" | 5 (rare; §5) |

**Per visit:** 5 staff taps on the tabs where the work is (tea ×3, shake ×2); 4 when the member taps "Done with tea"; one person covering both counters adds 1 tap per counter switch (typically 2 per visit at quiet times, fewer at peak because switches are shared across visits). Taps are counted from the Queue screen with the right tab showing; no state change needs more than 1. testIDs for Maestro (builder): `queue-tab-tea`, `queue-tab-shake`, `queue-card-<kind>-<token>`, `queue-action-<kind>-<token>`, `queue-more-<kind>-<token>`, `waiting-card-<token>`, `waiting-action-<token>` [Likely].

#### 2e. Background changes and announcements (polite, never moving focus)
- **New orders** on the visible tab after a read: "New tea order, token 0 1 3." or "2 new tea orders." (one announcement per read). New cards appear at the bottom (FIFO), so nothing above the finger moves. No vibration.
- **Another phone moved an order** (seen by a read, not by this phone's action): the card updates in place; no notice (normal at a busy counter).
- **`state_changed` answer to this phone's tap:** the card re-renders with the server's current state (from the reply), button = that state's next action, the error line is replaced by an info line on the card (ink, "i", not danger): "Already updated on another phone. Now: Preparing." Focus moves to that line (focus-only, the staff member just acted). No vibration. If the order has left the tab (completed, served, cancelled): the card shows the info line "Already done on another phone." for the 800 ms beat, then collapses; focus moves per §0 9.
- **A card collapsing because of a read** while TalkBack focus is on it: focus moves to the next card's summary (or the heading) with no announcement.

#### 2f. Empty, loading, error
| State | Behaviour |
|---|---|
| Loading (first read) | List area: "Loading the queue…" (spinner hidden, one element; **not focused and not announced**: designer ruling B4b, 10 Dec, below). Tabs show "Tea" / "Shake" without counts (labels "Tea counter" / "Shake counter"); the tab content heading reads "Tea queue" / "Shake queue" without a count; tabs work. Counts appear with the first good read and never show "0" before it. |
| First read fails (online) | Card: "! We couldn't load the queue." + primary "Try again" (56 dp); focus to the message. Header, Change and More work. |
| Empty Tea | Dashed card: "No tea orders right now. New check-ins appear here." |
| Empty Shake (queue and waiting both empty) | Dashed card: "No shake orders right now. A shake joins this queue when its tea is done." |
| Shake queue empty, waiting not empty | Dashed card "No shakes to make yet." above the Waiting section. |
| Refresh failing | §2a status line; the last list stays; actions stay enabled (the server decides; `state_changed` makes a stale tap safe). |
| Menu/labels | Labels come from the order snapshot (D-46), so a menu edit never changes a card. |

**Designer ruling B4b (10 Dec) — loading focus and loading counts.**
1. **No focus move on mount.** The Queue renders in place as the staff home (plan Deviation D-8), so it is the first screen after sign-in or launch; TalkBack's own placement on the new window (header: center name) is the right landing point. Focusing "Loading the queue…" would put focus on an element that unmounts within about a second, and TalkBack then drops focus to an unpredictable place; it would also break "focus or announce, never both" for a background event (the first read is not a user action). Rule: from mount, the Queue moves focus only (a) after this phone's own tap (refusal/`state_changed` line, collapse per §0 9), (b) to "We couldn't load the queue." when the first read fails, (c) to the center name after a Change-center choice (§1). Nothing is announced when the first read succeeds (the list simply appears). Supersedes "focus on it" in the Loading row (09 Dec text).
2. **No counts before the first good read** (D-57: never present unknown or empty data as current; "Tea · 0" reads as "the queue is empty" to a staff member glancing at the bar). Until the first successful read — while loading, after a first-read failure, and offline at launch with no read yet — tabs read "Tea" / "Shake" (labels "Tea counter" / "Shake counter", no waiting count) and the heading reads "Tea queue" / "Shake queue". After the first good read, counts always come from the last good read; a later failed read keeps them and the status line (§2a 3) shows staleness. Component: `CounterTabBar` gains an **optional** prop `countsKnown?: boolean` (default `true`, so B4a callers and tests are unchanged; P-18 "optional props only"); `false` → count-less text and labels, `teaCount`/`shakeCount`/`waitingCount` ignored.

#### 2g. Offline, access changed, center inactive, session
| State | Behaviour |
|---|---|
| Offline | Banner "No connection"; list stays, pills greyed (04 §8 R-3 style: pill fill removed, muted on paper 5.37:1, glyph kept); every primary button and "⋯" disabled (ui-reference "Disabled", no opacity) with the reason under each primary button: "Connect to the internet to update orders."; status line "Last updated 10:42 am"; reads resume and the list refreshes on reconnect without a tap (no action is auto-sent, D-48 / 04 §6 rule). An action that was in flight when the connection dropped ends as no answer (§7). |
| Access changed (role removed or center assignment suspended mid-shift; server `forbidden`, or a read returns the center as no longer assigned) | The app re-reads assignments. Center gone: the Queue is replaced by a full screen (info tone, "i"): h1 "You no longer have access to the queue at E2E Center" · body "Ask your center admin if this is a mistake." · primary "Choose another center" (if any remain) or "OK" (→ 02 home logic). Focus on h1. Not a sign-out (that is only for `unauthorized` / `pin_change_required`). |
| Center inactive (`center_inactive`, or the center drops out as inactive) | Full screen: h1 "E2E Center is turned off" · body "Queue actions are paused while the center is turned off. Ask your center admin." · primary "Choose another center" / "OK". |
| Session ended (`unauthorized`, `pin_change_required`) | 02 R9: sign-in screen with "Your access changed. Please sign in again." |
| Rate limited | Card error "Too many changes in a short time. Wait a minute and try again." (02 copy). |

#### 2h. "More" menu (bottom sheet, §4 sheet component)
Items (≥ 56 dp rows, in this order): "Not served (refunds)" → §5 · "Member view" (only when the staff member has ≥ 1 membership, 03 §9c) · "Sign out". Title "More", "Close" button; hardware back closes; focus to the title on open, back to "More" on close. Center admins see "Manage staff and members on the web console." as a muted line at the bottom (02 hint kept).

### 3. Android: Member "Done with tea" and visit end (`VisitStatusScreen` changes) — B
| | |
|---|---|
| Done with tea | In the space 04 reserved (under the cards, above "1 shake credit used…"), shown **only when tea is `served`** and the visit is active: primary "Done with tea" (52 dp, green) + sub-line (muted) "Tap when you've finished your tea. Your shake then joins the shake queue." Accessible label "Done with tea, your shake then joins the shake queue". One tap = one call (member action, idempotency per §0 6: key per press, same key after no answer). Busy: "Saving…", disabled. **Success** (including the server's "already completed" success, e.g. staff tapped first): immediate re-read; the existing state-change announcement plays once ("Tea: done. Shake: in queue."); button gone; no vibration, no extra notice. **No answer:** error line under the button "! We couldn't confirm. Try again to check." + `TryAgain` (same key); focus to the line. **`state_changed`** (tea not served any more, e.g. cancelled): re-read and show what the read says, no error (`visit_not_active` the same). **Other definite refusals (designer B9 (d)):** `rate_limited` → "! Too many changes in a short time. Wait a minute and try again." (as built); `unauthorized` / `pin_change_required` → as built (02 R9 path); **every other code** (`forbidden`, `not_found`, `center_inactive`, `invalid_transition`, `invalid_request`, `idempotency_conflict`, `method_not_allowed`, `error`, unknown) → error line "! We couldn't update your tea. Ask at the counter." with **no** Try again, focus to the line (focus-only), then one re-read. Never the console or check-in copy ("Reload the page…", "Center not found.", "…isn't taking check-ins", "We couldn't confirm your order…"). **Offline:** disabled, reason "Connect to the internet to tell the counter." |
| Refresh | Unchanged 10 s polling (04 O-4; D-48); no Realtime in R1 (owner 08:33); the hook stays `useVisitStatus`. [architect edit] |
| Shake unlocked | Shake card goes from "‖ Waiting for tea" to "○ In queue" with the 04 helper "Wait for token 012 at the shake counter."; announcement as above. |
| Optional vibration | One vibration when tea or shake becomes `served` while the screen is focused (the member is waiting at the counter) [Likely; owner Q-2; no native change]. |
| **Visit read after the first read (conflict C-1):** | Today `fetchActiveVisit` filters `status=active`, so the instant the shake is served (visit `completed`) or the visit is cancelled the read returns null and the screen shows "This visit has ended…" — "Enjoy your shake!" (04 §8) would never show. **05 rule:** the first read finds the active visit at the center (unchanged, D-51); every later read on this screen reads **that `visit_id`** (any status), so the screen can show completed and cancelled. Polling stops when the visit is no longer active. |
| Completed | 04 §8 unchanged: mint token block, h1 "Enjoy your shake!", "Your visit at E2E Center is complete.", "Back to home". Announcement on the transition: "Shake: served. Visit complete." |
| Cancelled (new) | Token block mint/ink as completed; h1 "Your visit was cancelled"; body "Token 012 at E2E Center was cancelled at the counter." + refund line: refunded → "1 shake credit was returned to your balance at E2E Center."; not refunded → "Ask at the counter if you have a question about your credit." The reason is never shown to the member (D-36 analogue). The 04 line "1 shake credit used at {center}." is **not** shown on the cancelled screen (designer B9 (c), as built: it would contradict the refund line); it stays on the active and completed screens. Announcement on the transition: "Your visit was cancelled." Needs `my_visits.refunded` (or equivalent) (Reconciliation R-5). "Back to home". |
| Ended from an earlier day (O-1 (c)) | Not reachable from the status screen (it reads the current active visit); the wallet row is gone after the lazy end. Unchanged copy "This visit has ended. Ask at the counter if something's wrong." covers any null read. |
| Wallet row | 04 §1 row disappears when the visit is no longer active (unchanged). |
| History | `refund` rows: label "Refund" (03 `ledgerEntryLabel`, unchanged), secondary line "Token 012" (needs `ledger_history.visit_token_no` for refund rows too), change "+1"; TalkBack "Refund, token 0 1 2, 9 December 2026, 1 credit added". No reason, no actor (D-36). |

### 4. Android: Cancel visit and refund sheet — B (O-2, O-3 (a))
| | |
|---|---|
| Entry | Order card or Waiting card "⋯" → sheet "Token 012" with one row "Cancel visit…" (≥ 56 dp, danger text on `#f7e8df`) and "Close". Second tap opens the cancel sheet in place. (A one-row menu keeps the destructive action two deliberate taps away from the primary button.) Also: Not served list → "Refund 1 credit…" (§5) opens the same sheet in refund-only mode. |
| Sheet component | New shared `BottomSheet` (RN `Modal`, slide-up, no native dependency): paper, radius 24 top, max 90 % height, scrolls; title + "Close" (48 dp) in one header row, "Close" at the top right (designer B9 (g): as built, accepted; TalkBack reaches it right after the title); focus trapped in the sheet, focus to the title on open, back to the trigger ("⋯" of that card, or the card summary if the card is gone) on close; hardware back = Close; tapping the scrim closes only when nothing is in flight. |
| Cancel layout (TalkBack order) | Title (h2) "Cancel token 012?" · one line "E2E Member · Ginger · Warm · Vanilla" · consequence line "Both drinks leave the queue. The credit stays used unless you refund it." · **Reason** (radiogroup "Reason", required): chips (≥ 48 dp, wrap) "Member left", "Ordered by mistake", "Couldn't make the drink", "Other"; "Other" shows a text field "Reason" (3–200 characters trimmed, ui-reference) · **Refund** checkbox (≥ 56 dp row, `accessibilityRole="checkbox"`): "Refund 1 shake credit to E2E Member", sub-line "Adds 1 credit back at E2E Center." — **unchecked by default** (D-03: no automatic refund) · primary (danger on `#f7e8df`, 56 dp): "Cancel visit" or, when Refund is checked, "Cancel visit and refund 1 credit" · secondary "Keep visit" (closes). |
| Validation | Primary stays enabled; pressing it with no reason chosen sends nothing and shows "! Choose a reason." under the chips; **on every such press focus moves to the "Reason" radiogroup** (one `focus` accessibility event on the group, after the hint "Choose a reason." is set, so TalkBack reads "Reason, radio group, Choose a reason."; nothing announced, no live region; 04 F1 mechanics; designer B9 (a): as built moved no focus — fix). "Other" with < 3 chars: "! Enter a reason (at least 3 characters)." (ui-reference) under the field as a polite live region, focus stays on the primary (as built, accepted for R1 by designer B9 (a); supersedes "focus to the field"). The chosen chip text (or the free text) is the reason sent; one reason serves the cancel and the refund. |
| Refund shown? | Shown only when the shake is not served (always true for an open visit). **Hidden, with a muted info line instead:** own membership (D-41): "You can't refund your own visit. Ask another staff member." · already refunded: "This visit's credit was already refunded." (refund-only entry never offers a second one). Paused membership: refund allowed (O-2), no extra line. |
| Busy | Primary label "Cancelling…" / "Refunding…"; chips, checkbox, field, Keep and Close disabled; one in-flight request, key frozen with the payload (D-48: same key after no answer). |
| Success | Sheet closes; the card shows "✓ Cancelled" for the beat and collapses; vibration (§0 5); toast "Token 012 cancelled." or "Token 012 cancelled. 1 credit refunded." (toast `role=status` equivalent: polite announcement; 4 s) — a toast is fine here because it is a success, never the only place for an error. Focus per §0 9. |
| Refusals (in the sheet, error line above the primary, focus-only) | `visit_not_active` "This visit has already ended. Nothing was changed." (queue re-read) · `already_refunded` "This visit's credit was already refunded." (refund unchecked and hidden; cancel can be sent again) · `not_refundable` "The shake was served, so this visit can't be refunded here." · `forbidden` with own membership "You can't refund your own visit. Ask another staff member."; `forbidden` otherwise → §2g access changed · `center_inactive` → §2g · `reason_required` "! Choose a reason." · `rate_limited` 02 copy · no answer "! We couldn't confirm this change. Try again to check." + "Try again" (same key; the sheet stays, inputs locked; "Keep visit" re-enabled and closes without sending). |
| Partial outcome | None by design: cancel + refund is one server call, one transaction (architect; Reconciliation R-4). If the architect splits them, this sheet must show which half succeeded; designer prefers one call. |

### 5. Android: Not served (refunds of ended visits) — B
| | |
|---|---|
| Purpose | Let staff refund a visit whose shake was never served after the card has left the queue: cancelled without refund, or ended unserved by the O-1 (c) lazy end / a day change. Minimal: one list, one action. |
| Entry | Queue "More" → "Not served (refunds)". Route `/queue/not-served` (no params, D-51). |
| Layout | Header "Back" · h1 "Not served" · intro "Visits at E2E Center from the last 7 days where the shake was not served. Refund only if the member should get the credit back." · list, newest first: row = token + service day ("Today" / "Yesterday" / "Mon 7 Dec") · member name · status text ("Cancelled" / "Ended, not served") · right side: **"Refund 1 credit…"** button (≥ 48 dp) or "✓ Refunded" (text, no button) or, for own membership, "Your own visit" (no button). Window 7 service days [Likely; architect decides the read]. Paging: first 50 rows + "Show more". |
| Action | Opens §4 in refund-only mode: title "Refund token 012?", line "E2E Member · Yesterday · Cancelled", consequence "Adds 1 shake credit back at E2E Center.", reason chips (same set; "Member left" → reads fine for a no-show), primary "Refund 1 credit", secondary "Keep as is". Success: row shows "✓ Refunded", toast "1 credit refunded for token 012.". Refusals as §4. **`already_refunded` (e.g. another phone refunded first; designer B9 (f)):** the sheet stays open with "! This visit's credit was already refunded." focused (as built), and the row behind it switches at once to "✓ Refunded" with no "Refund 1 credit…" button (same as a refund this phone made), **no toast** (this phone refunded nothing); "Keep as is" / Close / back close the sheet (focus as on any close, as built); a later read keeps "✓ Refunded". |
| States | Loading "Loading visits…" · empty dashed card "No unserved visits in the last 7 days." · error "! We couldn't load these visits." + Try again · offline: banner, buttons disabled with reason "Connect to the internet to refund." · access changed / center inactive: §2g. Read once on open + pull-to-refresh (no polling). |

### 6. [A] Console: token column (04 R-4) — mention only
Member detail → credit history table gets a **"Token"** column after "Entry" (the 04 header; wording fix 9 Dec): `012` for `debit` and `refund` rows of a visit, empty otherwise; read by screen readers as "token 0 1 2". No other console change in 05 (console refunds → 07, O-3). One Playwright check (UX-AC-21).

### 7. Error code → copy (proposed; architect owns names)
New `ErrorCopySurface` **`'queue'`** (staff Android: card, sheet, Not served) with ctx `token`, `center`, `state` (staff pill label); member "Done with tea" uses the existing `'checkin'` surface.
| Code (HTTP) | Surface | Copy / behaviour |
|---|---|---|
| `state_changed` (409, + `currentState`, `tokenNo`) **new** | queue | info, not error: "Already updated on another phone. Now: {state}." / left the tab: "Already done on another phone." (§2e) |
| `state_changed` | checkin | silent re-read (§3) |
| `visit_not_active` (409) **new** | queue | "This visit has already ended. Nothing was changed." |
| `already_refunded` (409) **new** | queue | "This visit's credit was already refunded." |
| `not_refundable` (409) **new** | queue | "The shake was served, so this visit can't be refunded here." |
| `not_found` (404, reused) | queue | "Token {token} isn't in the queue any more." + re-read |
| `forbidden` (403, reused) | queue | own membership (refund): "You can't refund your own visit. Ask another staff member."; else §2g access changed |
| `center_inactive` (409, reused) | queue | §2g "{center} is turned off" screen |
| `reason_required` (400, reused) | queue | "Choose a reason." |
| `rate_limited`, `idempotency_conflict`, `invalid_request`, `error`, no answer | queue | rate: 02 copy; others: "We couldn't confirm this change. Try again to check." (same key only after no answer) |
| `unauthorized`, `pin_change_required` | both | 02 R9 |
| no answer / 5xx | checkin (Done with tea) | "We couldn't confirm. Try again to check." |

### 8. Copy deck (new strings; keys for the builder)
| Key | Copy |
|---|---|
| staffCenter.* | Choose your center / Pick the center where you're working now. You can change it at any time. / Change / Change center / Close / You no longer have access to {center}. Choose a center. / Showing {center} queue. |
| queue.header | COUNTER / More / More options |
| queue.status | ● Live · updated {time} / Reconnecting… · last updated {time} / Couldn't update. Last updated {time}. / Last updated {time} |
| queue.tabs | Tea · {n} / Shake · {n} / Tea counter, {n} orders / Shake counter, {n} orders, {w} waiting for tea |
| queue.heading | Tea queue / Shake queue / Tea queue, {n} orders / Shake queue, {n} orders |
| queue.card | Waiting {n} min / Waiting under 1 min / {flavor} · {temp} · surprise / More for token {digits} / Token {digits}, {name}, {drinks}, {state lower}, waiting {n} minutes. (spoken wait: waiting under 1 minute / waiting 1 minute / waiting {n} minutes, B9 (e)) |
| queue.actions | Start preparing / Starting… / Mark served / Marking served… / Tea done / Saving… / ✓ Preparing / ✓ Served / ✓ Tea done / ✓ Cancelled / {action}, token {digits} |
| queue.states | §0 2 staff pills: In queue / Preparing / Served, drinking / Waiting for tea |
| queue.waiting | Waiting for tea · {n} / Waiting for tea, {n} visits / Tea in queue / Tea preparing / Tea served / Tea isn't served yet. |
| queue.empty | No tea orders right now. New check-ins appear here. / No shake orders right now. A shake joins this queue when its tea is done. / No shakes to make yet. |
| queue.load | Loading the queue… / We couldn't load the queue. / Try again / Refresh queue |
| queue.offline | Connect to the internet to update orders. |
| queue.announce | New tea order, token {digits}. / {n} new tea orders. / New shake order, token {digits}. / {n} new shake orders. / Token {token} on the {kind} counter: {copy} |
| queue.access | You no longer have access to the queue at {center} / Ask your center admin if this is a mistake. / {center} is turned off / Queue actions are paused while the center is turned off. Ask your center admin. / Choose another center / OK |
| queue.more | More / Not served (refunds) / Member view / Sign out / Manage staff and members on the web console. |
| cancel.* | Token {token} / Cancel visit… / Cancel token {token}? / Both drinks leave the queue. The credit stays used unless you refund it. / Reason / Member left / Ordered by mistake / Couldn't make the drink / Other / Refund 1 shake credit to {name} / Adds 1 credit back at {center}. / Cancel visit / Cancel visit and refund 1 credit / Keep visit / Cancelling… / Choose a reason. / Token {token} cancelled. / Token {token} cancelled. 1 credit refunded. |
| refund.* | Refund token {token}? / Adds 1 shake credit back at {center}. / Refund 1 credit / Refunding… / Keep as is / 1 credit refunded for token {token}. / You can't refund your own visit. Ask another staff member. / This visit's credit was already refunded. |
| notServed.* | Not served / Visits at {center} from the last 7 days where the shake was not served. Refund only if the member should get the credit back. / Cancelled / Ended, not served / Refund 1 credit… / ✓ Refunded / Your own visit / Today / Yesterday / Loading visits… / No unserved visits in the last 7 days. / We couldn't load these visits. / Connect to the internet to refund. / Show more |
| status.doneTea | Done with tea / Tap when you've finished your tea. Your shake then joins the shake queue. / Done with tea, your shake then joins the shake queue / Saving… / We couldn't confirm. Try again to check. / Connect to the internet to tell the counter. / We couldn't update your tea. Ask at the counter. (B9 (d)) |
| status.cancelled | Your visit was cancelled / Token {token} at {center} was cancelled at the counter. / 1 shake credit was returned to your balance at {center}. / Ask at the counter if you have a question about your credit. / Your visit was cancelled. (announcement) / Shake: served. Visit complete. (announcement) |
| ledger.refund.secondary | Token {token} / a11y: Refund, token {digits}, {date}, 1 credit added |
| console.history (A) | Token |

### 9. New and changed shared components (parallel-overlap impact)
| Component | Where | New / changed | Used by | Overlap |
|---|---|---|---|---|
| `QueueScreen`, `QueueOrderCard`, `WaitingForTeaCard`, `CounterTabBar` | `apps/mobile/src/components/queue/` | new | 05 | None (06 is web). |
| `StaffCenterChooser` (replaces `StaffHome` card list) + `useStaffCenter` | components / `src/lib/` | new; `StaffHome` changed ("Queues arrive soon" card removed) | 05 | Low; `HomeScreen` staff branch changes; 08 may add an admin entry. Chooser copies `CenterSwitcher` (not generalised, to leave 03 tests untouched). |
| `BottomSheet` (RN `Modal`) + `ReasonPicker` (chips + Other field) | `apps/mobile/src/components/` | **new shared** | 05 cancel/refund, More menu; later mobile overrides | Medium for 07 only if 07 adds mobile UI (it is console in R1). |
| `useStaffQueue(centerId)`, `useQueueAction` (per-card key, busy, beat, no-answer retry) | `src/lib/` | new | 05 | Polling only in R1 (owner 08:33); the source stays behind `useStaffQueue`. |
| `ConnectionStatusLine` ("● Live · updated…") | components | new | 05 queue; could serve 04 status "Updated…" later | Low. |
| `VisitStatusScreen` + `useVisitStatus` | existing | changed: Done with tea, read by `visit_id` after the first read, cancelled state | 04/05 | High within 05 only (04 tests stay; new describe blocks). |
| `staffOrderStateLabel`, error codes + surface `'queue'`, `ledgerEntryLabel` refund secondary | `packages/domain` | new / changed | mobile; 06 TV may reuse staff/TV wording | **06 overlap:** TV labels should come from the same module; 06 designer picks TV wording. |
| `LedgerList` | existing | changed: token secondary on `refund` rows | 03/04/05 | Low. |
| Console history table (A) | `apps/web` | changed: Token column | 05-A | Low; 07 audit view later. |
| `colors.dangerSoft` | `apps/mobile/src/lib/theme.ts` | new token (B3, N-11) | 05 sheets; later mobile destructive actions | Low; additive key, 04 tokens unchanged. |

#### 9a. Colour tokens for 05-B (designer, 10 Dec, architect N-11; UX-AC-23)
**Exactly one new token:** `dangerSoft: '#f7e8df'` in `colors` (`apps/mobile/src/lib/theme.ts`). Every other 05-B colour reuses an existing token; no other key is added or changed. Ratios are WCAG 2.x relative luminance, the same formula as `theme-contrast.test.ts`.

| Token | Hex | New? | 05-B use |
|---|---|---|---|
| `dangerSoft` | `#f7e8df` | **new** | Fill behind danger text: the "Cancel visit…" row (§4 Entry) and the cancel/refund primary button (§4 layout, §11 4). Decorative fill only; the label text identifies the button. |
| `danger` | `#9b2c1f` | existing | Text on `dangerSoft`; "!" error lines on cards/sheets (paper) and screen (cream). |
| `green` / `paper` | `#245c48` / `#fffefa` | existing | Queue primary buttons, selected counter tab (paper text on green fill). |
| `mint` / `ink` | `#dcebe1` / `#173b32` | existing | Staff pills (○ ◐ ●), confirmation beat button ("✓ Preparing"), notice slot ("i"), cancelled token block. |
| `line` / `ink` | `#e3e8de` / `#173b32` | existing | "‖ Waiting for tea" pill (waiting style). `muted` on `line` stays banned (4.35:1). |
| `muted` / `paper` | `#5c6e65` / `#fffefa` | existing | Greyed pills offline (fill removed, muted text on the paper card, glyph kept), "Waiting 4 min", "Tea isn't served yet.". |
| `muted` / `cream` | `#5c6e65` / `#f6f6ef` | existing | Status line (§2a 3), offline reasons under buttons, center-admin hint. |

| Text on background (B3 pair) | Ratio | ≥ 4.5:1 |
|---|---|---|
| `paper` on `green` | 7.71:1 | yes |
| `ink` on `mint` | 9.96:1 | yes |
| `ink` on `line` | 9.87:1 | yes |
| `muted` on `paper` (incl. greyed pill) | 5.37:1 | yes |
| `muted` on `cream` | 4.99:1 | yes |
| `danger` on `dangerSoft` | 6.33:1 | yes |
| (reference) `danger` on `paper` / on `cream` | 7.50:1 / 6.98:1 | yes (04 pairs) |

Correction: §2a 3 earlier quoted muted on cream as 5.36:1; the computed value is 4.99:1 (still ≥ 4.5:1, no design change).

### 10. UX acceptance criteria ([A] 05-A, [B] 05-B; ♿ accessibility). Fixtures: staff at E2E Center (and E2E Center + B for chooser cases); every write uses a never-deleted pool member; doubles = jest-expo test doubles.
- **UX-AC-1 [B]** Given a staff member with one active center, when staff mode opens, then the Tea queue for that center shows with no chooser and no "Queues arrive soon" card; given two centers and no stored choice, then "Choose your center" lists both, and one tap opens that center's queue; given a restart, then that center's queue opens directly; given the stored center's assignment was removed, then the chooser shows with "You no longer have access to {center}. Choose a center.".
- **UX-AC-2 [B]** Given one tea order of each state (queued, preparing, served) at E2E Center, when the Tea tab shows, then cards are in `queued_at` order, each shows token, member display name, "Ginger · Warm", the staff pill text + glyph, and exactly one primary button "Start preparing" / "Mark served" / "Tea done"; no phone number or balance appears anywhere on the screen.
- **UX-AC-3 [B]** (Maestro tap count, intent metric 1) Given a pool member's fresh check-in, when the staff member taps, from the Queue: Tea "Start preparing", "Mark served", "Tea done", then the Shake tab, "Start preparing", "Mark served", then exactly 6 taps were made (5 state changes + 1 switch), each state change took 1 tap, the pill changed after each tap, and the visit no longer appears in either tab; the member's status screen shows "Enjoy your shake!".
- **UX-AC-4 [B]** (jest-expo, action double held) Given "Start preparing" pressed, then the button reads "Starting…" and is disabled, the overflow is disabled, other cards' buttons stay enabled, and no state changes on screen until the double answers; given a double tap, then exactly one request is sent; given the answer, then "✓ Preparing" shows for 800 ms during which presses send nothing, then "Mark served" appears; `Vibration.vibrate` is called once.
- **UX-AC-5 [B]** (jest-expo) Given the action double gives no answer (timeout), then the card shows "! We couldn't confirm this change. Try again to check." + "Try again" with focus on the line; when Try again is pressed, then the double receives the same idempotency key, expected state and order id; given instead a later queue read shows the order in the target state, then the error clears with no vibration; given a definite answer then a new press, then a new key is sent.
- **UX-AC-6 [B]** (jest-expo) Given the double answers `state_changed` with current state `served` for a "Start preparing" press, then the card shows pill "Served, drinking", button "Tea done", and the info line "Already updated on another phone. Now: Served, drinking." focused, with no danger styling and no vibration; given `state_changed` with `completed`, then "Already done on another phone." shows for the beat and the card leaves the list.
- **UX-AC-7 [B]** (Maestro, PRD §11 counter switch, intent metric 8) Given orders in both queues, when the staff member advances a tea, switches to Shake, advances a shake, and switches back, then each tab shows the server state, the Tea tab's scroll position is unchanged, and the badges equal the cards in each main list (Shake badge excludes "Waiting for tea").
- **UX-AC-8 [B]** Given a visit whose tea is `served` and shake `locked`, when the Shake tab shows, then "Waiting for tea · 1" lists it with "Tea served" and a "Tea done" button; when it is pressed, then after the beat the waiting card leaves and a shake card with "Start preparing" appears at the end of the shake queue; given tea not served, then the waiting card shows "Tea isn't served yet." and no button.
- **UX-AC-9 [B]** Given a test member's status screen with tea `served`, then "Done with tea" and its sub-line show; when pressed, then "Saving…" shows, and after success the shake card reads "○ In queue" and "Tea: done. Shake: in queue." is announced once; given staff already completed the tea (server success without a second write), then the screen shows the same result with no error; given tea not `served`, then no "Done with tea" button exists; offline, then it is disabled with "Connect to the internet to tell the counter." under it.
- **UX-AC-10 [B]** (jest-expo, visit double) Given the status screen showing an active visit, when the next read of that `visit_id` returns status `completed`, then "Enjoy your shake!" shows (not "This visit has ended…") and polling stops; when it returns `cancelled` with `refunded` true, then "Your visit was cancelled", "Token 012 at E2E Center was cancelled at the counter." and "1 shake credit was returned to your balance at E2E Center." show; with `refunded` false, the last line is "Ask at the counter if you have a question about your credit."; no reason text appears.
- **UX-AC-11 [B]** Given a card's "⋯", when "Cancel visit…" is chosen, then the sheet shows "Cancel token {token}?", the consequence line, the four reason chips, the Refund checkbox **unchecked**, primary "Cancel visit" and "Keep visit"; pressing "Cancel visit" with no reason sends nothing and shows "! Choose a reason."; checking Refund changes the primary to "Cancel visit and refund 1 credit"; "Other" with 2 characters shows "! Enter a reason (at least 3 characters).".
- **UX-AC-12 [B]** Given a pool member's visit, when the staff member cancels with "Member left" and Refund checked, then one request is sent, the card shows "✓ Cancelled" and leaves, "Token {token} cancelled. 1 credit refunded." is shown, the member's wallet balance is back to its pre-check-in value at that center, and the history shows "Refund · Token {token} +1" above "Shake · Token {token} −1".
- **UX-AC-13 [B]** Given the staff member's own visit (staff who is also a member at that center), then the cancel sheet shows no Refund checkbox and "You can't refund your own visit. Ask another staff member."; given a double answering `forbidden` for a refund on someone else's visit, then the access-changed screen shows; given `already_refunded`, `not_refundable`, `visit_not_active`, `center_inactive`, then the §7 copy shows in the sheet or the §2g screen.
- **UX-AC-14 [B]** Given a pool member's visit cancelled without refund today, when the staff member opens More → "Not served (refunds)", then a row shows the token, "Today", the member name, "Cancelled" and "Refund 1 credit…"; refunding it with a reason shows "✓ Refunded" on the row and a second refund is not offered; given none, then "No unserved visits in the last 7 days.".
- **UX-AC-15 [B]** (jest-expo, fake timers, queue double) Given the Queue focused and online, then a read runs on open and every `staff_poll_interval_ms` (the double returns 2000; also a case with 5000 and one with an invalid value → 2000), not while unfocused, backgrounded or offline, and once after every confirmed action; a new order on the visible tab announces "New tea order, token 0 1 3." once; "● Live · updated {time}" updates on each read; after failed reads the status line shows "! Couldn't update. Last updated {time}." with Try again; the list stays.
- **UX-AC-16 [B]** Given the Queue loaded, when the device goes offline, then the banner shows, the list stays with greyed pills, every primary button and "⋯" is disabled with "Connect to the internet to update orders." under each primary button, and reads resume without a tap on reconnect; no action is sent automatically.
- **UX-AC-17 [B]** Given the staff member's role at E2E Center is removed while the Queue is open (server `forbidden` on a tap, or the next assignment read), then "You no longer have access to the queue at E2E Center" shows with "Choose another center" (if another center remains) or "OK", and the app does not sign out; given the center is deactivated, then "E2E Center is turned off" shows; given `unauthorized`, then the 02 sign-in screen with "Your access changed. Please sign in again.".
- **UX-AC-18 [B]** Given empty queues, then the Tea tab shows "No tea orders right now. New check-ins appear here." and the Shake tab "No shake orders right now. A shake joins this queue when its tea is done."; first-load failure shows "! We couldn't load the queue." + "Try again" (focused). Given the first read is still pending or has failed, then the tabs read "Tea" / "Shake" with labels "Tea counter" / "Shake counter" (no "· 0", no "orders"), the heading reads "Tea queue" / "Shake queue" without a count, the tabs still switch, and no focus move or announcement happens on mount; given the first read then succeeds, then counts appear in tabs and heading with no focus move (designer ruling B4b, §2f).
- **UX-AC-19 [B]** Given each 05 code in §7 (forced via doubles), then `errorCopy(code, {surface:'queue', token, center, state})` returns the exact copy (Vitest) and it renders at the stated place (one jest-expo render per place).
- **UX-AC-20 [B]** Given a staff member with a refund row in their own member history (Member view) or a member with a refund, then the history row reads "Refund", secondary "Token {token}", "+1", TalkBack "Refund, token 0 1 2, {date}, 1 credit added".
- **UX-AC-21 [A]** Given the console member detail of a member with a check-in debit, then the history table has a "Token" column showing the 3-digit token on the debit row and nothing on grant rows; after 05-B, the refund row shows the same token.
- **UX-AC-22 [B] ♿** (jest-expo + manual TalkBack) Given the Queue with TalkBack, then the elements in order are: banner (if offline) → center name (header) → Change → More → status line → notice (if any) → tab heading "Tea queue, n orders" → per card: summary ("Token 0 1 2, E2E Member, Ginger, warm, in queue, waiting 4 minutes."), primary button ("Start preparing, token 0 1 2"), "More for token 0 1 2" → Waiting section (Shake) → tab bar (role tab, `selected` on the current tab, labels "Tea counter, 3 orders"); glyphs are not read.
- **UX-AC-23 [B] ♿** Given every 05 screen, then queue primary buttons and the counter tabs are ≥ 56 / 64 dp high, overflow, chips, checkbox rows, Try again and header buttons ≥ 48 dp, the overflow is ≥ 24 dp from the primary button, the selected tab differs by bold + underline + `selected` state (not colour alone), and status is text + glyph; every new colour pair (paper on green 7.71:1, ink on mint, ink on line, muted on paper/cream, danger on `dangerSoft` `#f7e8df` (6.33:1), greyed pills muted on paper; tokens and ratios §9a) is ≥ 4.5:1 (colour-pair unit test).
- **UX-AC-24 [B] ♿** Given a tap that gets a refusal or `state_changed`, then focus moves to that card's line and nothing is announced; given a background change (new order, another phone's update, refresh failure), then it is announced politely once and focus does not move; given the focused card collapses, then focus moves to the next card's summary (or the tab heading).
- **UX-AC-25 [B] ♿** Given the cancel sheet with TalkBack, then focus starts on the title, stays inside the sheet, the reason chips are a radiogroup with checked state, the Refund row is a checkbox with checked state, the focus order is title → Close → summary line → consequence → reason chips → (Other field) → Refund checkbox → primary → "Keep visit" (amended designer B9 (g): Close sits in the header row at the top right, so it follows the title; was "… → Keep visit → Close"), hardware back closes the sheet, and focus returns to that card's "More" (or the card summary).
- **UX-AC-26 [B] ♿** Given a 320 dp render at font scale 200 % (jest-expo), then the Queue list scrolls above a fixed tab bar whose labels have `maxFontSizeMultiplier` 1.3 and whose height grows, the last card is not covered (bottom padding = bar height), tokens have `maxFontSizeMultiplier` 1.5, names wrap without ellipsis, and the cancel sheet scrolls with its primary reachable; manual on a real phone: one-handed use of tabs and primary buttons with the right thumb on a 6.5" phone.
- **UX-AC-27 [B]** Given a link `wellnesspass://queue?centerId=<other center>&token=012` (or any params), then nothing from the params is rendered, the Queue opens on the device-preference center if it is in the staff member's own assignments (else the chooser), and nothing is written (D-51).

### 11. Proposed ui-reference changes (designer proposes; orchestrator/owner applies)
1. **Staff queue:** action buttons ≥ 56 dp, full width at the bottom of the card; overflow "⋯" top right, ≥ 24 dp from the primary; strict FIFO; cards never move under the finger during the 800 ms confirmation beat.
2. **Confirmation beat:** after a server-confirmed staff action, "✓ {new state}" on a mint, disabled button for 800 ms, then the next action; one short vibration (RN `Vibration`, 40 ms).
3. **Counter tab bar (Android staff):** fixed bottom tablist, ≥ 64 dp, selected = green fill + paper text + bold + 3 dp underline + `selected` state; labels `maxFontSizeMultiplier` 1.3; the only allowed fixed bottom bar (exception to 04 §0).
4. **Bottom sheet (Android):** paper, radius 24 top, title + Close, focus trapped, back closes, focus returns to the trigger; destructive confirm = danger text on `#f7e8df`, secondary "Keep …" always present.
5. **Reason picker (Android):** preset chips (radiogroup) + "Other" with the ui-reference Reason field (3–200 chars); chip text is the stored reason.
6. **Connection status line:** "● Live · updated {time}" / "Reconnecting… · last updated {time}" / "! Couldn't update. Last updated {time}." + Try again / offline "Last updated {time}"; muted 14 on cream.
7. **Info vs error on cards:** a conflict the user did not cause (`state_changed`) is info ("i", ink on mint), never danger.
8. Re-flag (04 R-8): the 02 `○ Inactive` badge is muted on line (4.35:1) and fails; still open outside 05.

### 12. Reconciliation with the architect's likely model (to settle at the spec gate)
- **R-1 State names.** UX assumes tea `queued → preparing → served → completed`, shake `locked → queued → preparing → served`, visit `active → completed | cancelled` (+ lazy end per O-1 (c)). **"Served" for tea = handed over at the counter; "completed" = member finished (button "Tea done").** If the architect records the lazy end as `cancelled` + end reason, the Not served list shows "Ended, not served" from the reason, and the member never sees it (D-40-like: their wallet row just disappears). Staff "Tea done" on a tea already `completed` by the member must be a success without a write (intent), shown as `state_changed` → "Already done on another phone." only if the server answers that way; designer prefers the server's plain success for this one case so staff see "✓ Tea done" (either is safe).
- **R-2 Staff read** must give per order: order id, kind, state, `queued_at`, labels snapshot, surprise flag, token, visit id, member display name, **an own-membership flag** (D-41, hide refund), and for the Waiting section the visit's tea state; Not served needs status/end reason, service day, `refunded`. No phone, no balance (O-5).
- **R-3 "Disabled until the server confirms the previous one"** (architecture cross-cutting): UX reads it **per order**, not per screen, so one slow call does not freeze the whole counter. If the architect wants per screen, only §0 3 and UX-AC-4 change.
- **R-4 Cancel + refund = one call** with one reason (preferred); separate refund call for Not served.
- **R-5 Member read:** `my_visits` by `visit_id` for any status (or an equivalent), plus `refunded` for the cancelled state; `ledger_history.visit_token_no` also for `refund` rows (member and console).
- **R-6 Timeouts:** staff action caller abort ~10 s (D-53 class), backstop by the timed client's `/functions/v1/` rule.
- **R-7 Live updates (O-6), final owner ruling 9 Dec 08:33:** polling only, at the platform intervals, for both the TV (06, `tv_poll_interval_ms`) and the staff queue (05-B, `staff_poll_interval_ms`), default 2 s; target commit → visible ≤ interval + 1 s; the staff "● Live · updated…" line reflects the last successful poll, and "Reconnecting…" / stale after 2 × interval. No Realtime in R1.
- **R-8 Error codes** §7 (`state_changed` + `currentState`, `visit_not_active`, `already_refunded`, `not_refundable`; reuse `forbidden`, `not_found`, `center_inactive`, `reason_required`), surface `'queue'`.

### 13. Open UX questions for the owner (recommendation first)
- **Q-1 Tab bar at the bottom** (one-handed) instead of the prototype's top tabs. Recommend bottom.
- **Q-2 Vibration** on each confirmed staff action (40 ms) and on the member's tea/shake `served`. Recommend yes for staff, yes for member (no native change).
- **Q-3 Cancel takes 4 taps (5 with refund)**, above the ≤ 2 target, because it is destructive and needs a reason. Recommend accept: the ≤ 2 target covers forward transitions only.
- **Q-4 "Waiting 4 min"** on cards (device clock vs server time). Recommend show it; it helps FIFO fairness and peak-wait awareness.
- **Q-5 Reason chips** "Member left", "Ordered by mistake", "Couldn't make the drink", "Other". Recommend these four; owner may add center-specific ones later (08).
- **Q-6 Not served window** 7 service days. Recommend 7 (covers a week of no-shows; refunds later go through 07).
- **Q-7 Screen timeout:** no keep-awake (no native change). Recommend staff set the phone's screen timeout to 10 min; add to the staging checklist.

**Architect answers to the designer's reconciliation (ux-draft §12; binding for the merge):**
- **R-1 (states):** confirmed as assumed. A lazy or scheduled end is `cancelled` + `end_reason='day_closed'`, shown as "Ended, not served". The member does see completed and cancelled states through the visit-by-id read (C-1). Staff "Tea done" on a tea the member already completed returns **plain success** (`noop:true`), not `state_changed`.
- **R-2 (staff read):** `staff_queue` carries every field asked for. `is_own` is the own-membership flag. The visit's tea state is on the same row, for the Shake tab's Waiting list. Not served: `staff_unserved_visits` (7 service days, `end_reason`, `service_day`, `refunded`). No phone, no balance.
- **R-3:** "disabled until the server confirms" is **per order** (per card). The architecture.md wording is updated (Proposed changes 6).
- **R-4:** cancel + refund is **one call**: `cancel` with `refund:true`, one reason, one transaction and one audit row (`visit.cancelled` with `refund_entry_id`). A separate `refund` call serves Not served. No partial outcome.
- **R-5:** `my_visits?visit_id=eq.<id>` works in any status, with `refunded`, `end_reason` and `is_current_day`. `ledger_history.visit_token_no` is filled for refund rows (member and console).
- **R-6:** `QUEUE_ACTION_TIMEOUT_MS = 10_000`; the timed client's 20 s functions backstop is unchanged.
- **R-7:** **polling only** (owner 08:33) at `staff_poll_interval_ms` (platform setting, default 2 s), no Realtime, so no channel-state signal is needed. "Reconnecting…" maps to "a poll failed once"; stale after 2 × interval.
- **R-8:** codes as in API. The designer's names are adopted (`visit_not_active`, `state_changed` with `currentState`), plus `invalid_transition`. A `forbidden` refund on one's own visit is told apart in the app by `is_own` before sending; the server's `forbidden` is the backstop.

## Test strategy
(tester, 9 Dec 2026, revised after the owner's polling-only ruling (08:33, D-57/D-59); from the architect sections (AC-1..35 incl. AC-19a/19b, M1–M3, `queue-action`, `platform_settings`, T10–T12, T14, the CI visibility check) and the designer's UX-AC-1..27. The architect's names and API win. There is no Realtime in R1, so no Realtime test exists.) Suites: **pg** pgTAP `supabase/tests/` · **fn** Deno `supabase/tests/functions/` · **vt** Vitest (domain; web `lib/**`) · **jx** jest-expo · **pw** Playwright `apps/web/e2e/` · **mo** Maestro `apps/mobile/.maestro/` · **sh** `scripts/tests/` · **M** manual. Where: **PR** = CI ephemeral stack (mo only with the `mobile-e2e` label, D-07; every 05-B PR carries it) · **L** = ephemeral only (direct SQL, races, timezone tricks, real-clock visibility) · **N** = also the hosted-dev nightly · **S** = `@smoke`, read-only, prod-safe · **M** = manual (R1 staging checklist). Every test joins regression and goes red before its step's code. vt/jx/sh run locally first; pg/fn/pw/mo go red → green in CI only (D-08). D-44: the tester records each red run id, the failing test names and the reason.

### 1. AC → test map
New **05-A**:
- pg `0030_isolation_05` + `test-utils/isolation_prelude_05.psql` (loads prelude_04, adds current-day visits at A/B, a cancelled visit inside and one outside the 7-day window, a stale active visit, one refund, persona **SC**)
- pg `0031_platform_probe_05` (A1, §4), `0032_characterization_05` (§2), `0033_queue_states`, `0034_refund_backstop`, `0035_queue_functions`, `0036_visit_end`, `0037_grants_05`, `0038_reads_05`, `0039_platform_settings`
- sh `supabase/tests/migrations/05_down.test.sh`
- fn `queue-action.test.ts` (L + N), `queue-visibility.test.ts` (L) and `test-utils/queue.ts`
- vt `packages/domain/src/queue.test.ts` (incl. `normalizePollInterval`, `pollIsStale`)
- pw `console-token.spec.ts`

New **05-B**:
- jx `components/queue/{QueueScreen,QueueOrderCard,WaitingForTeaCard,CounterTabBar,CancelSheet,NotServedScreen}.test.tsx`, `components/{StaffCenterChooser,BottomSheet,ReasonPicker,ConnectionStatusLine}.test.tsx`, `lib/{queue,useStaffQueue,useStaffCenter,useQueueAction,usePollSettings}.test.ts` (names follow the designer's components; the builder's final names win)
- mo `staff-queue.yaml`, `staff-counter-switch.yaml`, `staff-cancel-refund.yaml`, `member-done-tea.yaml`, `staff-center-chooser.yaml`, `scripts/queue.js`
- sh `maestro-taps.test.sh`

**Appended** (existing cases untouched): fn `admin-sql-concurrency` (§3), `console-admin.test.ts` (`platform.settings`), `zz-functions-log` (unchanged; covers the new function by scanning the whole log); vt `errorCopy.test.ts`, `orderLabels.test.ts` (`staffOrderStateLabel`), web `lib/error-copy.test.ts`; jx `VisitStatusScreen`, `LedgerList`, `routing`, `theme-contrast`; pw `smoke`; sh `regression-wiring`, `volume-timing`. **Changed** (owner ruling): §9.

| AC | Tests (file: cases) | M. | Where |
|---|---|---|---|
| 1 | pg 0035: every staff edge (tea ×3, shake ×2). For each: the state, its `<state>_at`, `state_changed_at` = now(); 1 `order.advanced` audit row; response keys exactly as specified. Every non-edge `expectedState` (shake `locked`/`served`/`completed`/`cancelled`, tea `completed`/`cancelled`/`locked`) → `invalid_transition` with 0 rows and no idempotency row. fn: same over HTTP (200 shape; 400) | A | PR; fn N |
| 2 | pg 0035: tea → `completed` by staff and by `tea_done` sets shake `queued` with `queued_at = state_changed_at = now()`, in the same transaction. pg 0033: a raw shake `locked→queued` with tea not completed → 23514 `visits: state mismatch` at `set constraints all immediate` | A | PR |
| 3 | pg 0035: shake `preparing→served` → visit `completed`/`served`/`ended_at` = now(), `visitStatus='completed'`. pg + fn: the same member checks in again at A → new visit, a new debit, token +1 | A | PR; N |
| 4 | pg 0035: target already reached → 200 `noop:true`, 0 audit; other state → 409 `state_changed {currentState, tokenNo, visitStatus}`; visit not active → `visit_not_active {visitStatus, endReason}`. Each is stored: a replay returns the same body, and a before/after count shows only the idempotency row | A | PR |
| 5 | §3 races (L 20 via SQL, N 3 via HTTP), against the revised AC-5 wording (never a skipped edge, audit rows = transitions, a stale expected state → `state_changed`; consecutive edges from two phones both succeed) | A | PR; N |
| 6 | pg 0035: same key + body 5× sequentially → identical jsonb, 1 transition, 1 audit; same key with another body → `idempotency_conflict`, nothing written. fn: 5× concurrent → identical bodies; the same UUID used by two actors → two independent results (D-48) | A | PR; N |
| 7 | fn: no bearer, malformed, expired and **signed-out** session → 401 with nothing written; pending PIN → 403; the 121st call in 60 s → 429; GET → 405; body > 4 KB → `invalid_request`; unknown order/visit → 404. `forbidden` for S of B, a member, CB and a PA without a role at A. Inactive center → `forbidden` (before the claim). pg 0035: deactivation committed between claim and lock → stored `center_inactive`; staff advance and cancel their own visit → ok | A | PR; N |
| 8 | pg 0035 `member_complete_tea`: served → completed + shake unlocked, audit `actor_role='self'`; completed → noop; queued/preparing → `state_changed`; another member's or an unknown visit → `not_found`, 0 rows; inactive center → `center_inactive`; paused membership → ok. fn: one HTTP pass per code | A | PR; N |
| 9 | pg 0035 `queue_cancel_visit` from each open tea state (queued, preparing, served, completed): open orders → `cancelled` + `cancelled_at`, a served/completed tea kept, visit `cancelled`/`staff_cancelled`, 1 `visit.cancelled` audit with the reason, balance unchanged (no refund). Reason null / 2 / 201 trimmed chars → `reason_required`; `refund:'yes'` → `invalid_request`; not active → `visit_not_active`; each writes nothing. **A21a (N-1, N-2):** a reason of only tab/newline/CR/NBSP/U+FEFF around 2 visible chars → `reason_required`; `E'\t\n Member left \r\n'` (cancel with refund, and refund) → ok, notes and audit `reason` = `'Member left'` exactly; owner calls `private.close_visit(<active visit>, 'served')` → P0001 `close_visit: invalid reason`, `(<ended visit>, 'staff_cancelled')` → P0001 `close_visit: visit not active` | A | PR; N |
| 10 | pg 0035: cancel with `refund:true` → 1 refund +1 (`visit_id`, membership), 1 notes row (reason, actor, role, `request_id`), **one** audit row with `after.refund_entry_id`, balance = SUM + 1, no balance in the response. `refund` on a staff-cancelled and on a day-closed visit → refund + notes + 1 `credit.refunded` audit. pg 0038: member `ledger_history` shows the refund with `visit_token_no`, without reason or actor | A | PR; N |
| 11 | pg 0035: own visit → `forbidden` for `refund` and for `cancel`+`refund:true`, with nothing written (`cancel` with `refund:false` of one's own visit → ok); `active` → `not_refundable`; `completed` → `not_refundable`; second refund → `already_refunded {entryId}`; bad reason; inactive center; paused membership → ok. Concurrent refunds: §3 | A | PR |
| 12 | pg 0034 as owner: each 22023 condition from the spec, one case per clause; with the trigger disabled, CHECK 23514 for qty ≠ 1, null visit, subscription/void/order_ref set; second refund → 23505 `credit_ledger_one_refund_per_visit`; refund without notes, without audit, with notes from `actor_role='self'` → 23514 at `set constraints … immediate`; the complete set passes. 03 rules fire first (non-negative, voids). 0017 l.162/212 and 0025 l.198/201 stay green unedited | A | PR |
| 13 | pg 0033 as owner: every forbidden edge incl. same-state, `served→preparing`, tea `queued→served`, shake `locked→preparing` → 23514 `orders: invalid transition`; every allowed edge passes the row trigger; visit status changes other than active→completed/cancelled → 23514 `visits: invalid status change`; `end_reason` mismatch → 23514; deferred `visits: state mismatch` for each listed shape (one DO block per case, `set constraints … immediate`, as in 0024 A4); timestamps supplied in an UPDATE are overwritten and a set timestamp never changes | A | PR |
| 14 | pg 0036 (stale visit = owner insert with `service_day = private.service_day(tz, now()) − 1` plus its debit in the same transaction): check-in closes V1 (orders cancelled, `day_closed`, 1 `visit.day_closed` audit with `actor_role 'system'`, null actor and request, `after.source='check_in'`), then exactly the 04 accept (new token, 1 debit, SUM − 1; V1's debit kept, 0 refund rows). Refused after the close (`no_credits`, `menu_item_unavailable`) → V1 closed + stored refusal. A same-day active visit → `active_visit_exists`, nothing closed; paused membership / inactive center → the 04 code, V1 still active. fn L: same via HTTP using the timezone trick (§8) | A | PR; L |
| 15 | pg 0036: `close_stale_visits()` called directly on 3 stale visits (2 centers, 2 timezones) + 1 current one → returns 3, 3 `source='schedule'` audit rows, 0 stale remain (metric 6); the second run → 0. SKIP LOCKED is in §3 (needs two sessions). pg 0031 part 2: `cron.job` holds `wp-close-stale-visits` with schedule `*/15 * * * *`, the exact command and username `postgres`; `active` is **not** asserted in CI (the CI step switches jobs off, M3 note) and is asserted `true` on hosted dev by the nightly | A | PR; N |
| 16 | every 04 file unedited except §9; pg 0036 `visits_one_active` handler still unreachable (catalog check: only `member_check_in` inserts visits among the definer functions, `pg_proc.prosrc` grep) | A | PR |
| 17 | pg 0038 `staff_queue`: today's rows only (the stale and the B visits are absent), exact column list (`columns_are` + attnum order), no `phone_e164`/balance/profile name column, `is_own` true only for SM's own visit, `refunded` true only for the refunded one. `staff_unserved_visits`: cancelled only, day 0–6 in, day 7 out, `end_reason` per row. Cells per persona in 0030 | A | PR |
| 18 | pg 0038 `my_visits`: the 4 appended columns' values (served, staff_cancelled, day_closed; `is_current_day` false for the stale visit; `refunded`); read by `visit_id` in every status. `ledger_history.visit_token_no` for CA/PA rows and refund rows. Matrix cells in 0030 | A | PR |
| 19 | pg 0038 `tv_board`: exact result columns (`pg_get_function_result` = `token_no, kind, state, queued_at, state_changed_at`), states queued/preparing/served only, cancelled visits excluded, other days excluded, ≤ 200 (owner inserts 201 → 200), order `kind, queued_at`; unknown, malformed (`'BAD_'`, 10 KB string) and inactive slug → 0 rows; EXECUTE service_role only (0037). **A21a (I-1):** served rows only while `served_at > now() − tv_served_linger_s` (201 served shakes past linger + 1 queued shake → the queued shake and a served-within-linger shake returned, none past linger; linger 0 → no served row; boundary `linger` s ago out, `linger − 1` s in); open rows before served rows under the cap (201 served-within-linger shakes + 1 queued shake with the highest token → the queued shake is in the 200) | A | PR |
| 19a | **Polling contract.** vt queue.test: `DEFAULT_POLL_INTERVAL_MS`/`MIN`/`MAX`/`SETTINGS_REFRESH_MS` values; `normalizePollInterval` → 1000, 2000, 30000 kept; 999, 30001, 1500.5, NaN, `'2000'`, null, undefined → **2000**; `pollIsStale(last, now, i)` false at `now − last = 2i`, true at `2i + 1`. jx `useStaffQueue` (fake timers, AppState, focus and NetInfo doubles): reads every `staff_poll_interval_ms` from the settings double (e.g. 3000, not 5000); **paused** while unfocused, backgrounded or offline (0 reads across 10 intervals), one read on return; **one read in flight** (a held read → no second read however many ticks pass); stale after 2 × interval → status line "Couldn't update / Reconnecting…" and the list is not presented as current (ConnectionStatusLine). fn L `queue-visibility.test.ts`: the **CI visibility check** of AC-25 (two staff sessions; B polls `staff_queue` every 2000 ms on a real clock, one read in flight; A sends 10 `advance` calls at random offsets; per call (B first sees the new state − A got the answer) ≤ 3000 ms at p95 **and** max; the run prints every sample). **M**: staging stopwatch, tap on phone A → visible on phone B ≤ interval + 1 s | A, B | PR; L; M |
| 19b | **Platform settings.** pg 0039: one row with the fixed id and defaults 2000/2000/60; CHECK bounds (999, 30001, linger −1 / 601 → 23514; 1000, 30000, 0, 600 accepted as owner); a second INSERT, DELETE, TRUNCATE (owner too) and UPDATE of `id` → 42501 `platform_settings: single row, never deleted`; UPDATE sets `updated_at = now()`. `admin_set_platform_settings`: PA → ok, values stored, `updated_by` = actor, **1** `platform.settings_changed` audit row (`actor_role 'platform_admin'`, `object_id` = fixed id, `center_id` null, `before`/`after` key sets exactly the 3 values); identical values → `noop:true`, 0 audit, stored (replay identical); out-of-bounds or null → `invalid_value`, nothing written; CA, S, member, CA+PA-pending-PIN → `forbidden` / `pin_change_required`, nothing written; same key + other body → `idempotency_conflict`. fn `console-admin.test.ts` append: `platform.settings` as PA → 200; as CA → 403; out-of-bounds / non-integer → 400 `invalid_value` with no audit row. jx `usePollSettings`: read at start, on foreground and every 10 min (fake timers); a failed read or an out-of-bounds value → 2000; a new value applies to the next poll without restart | A, B | PR; fn N |
| 20 | pg 0030 matrix (12 personas × every spec cell incl. SC, the `platform_settings` rows and the extra cells) + own coverage guard; pg 0037: `table_privs_are` × anon/authenticated/service_role on `staff_queue`, `staff_unserved_visits`, `my_visits`; `platform_settings` column privileges (authenticated SELECT on exactly the 3 value columns, no `id`/`updated_by`/`updated_at`, no write; service_role SELECT only); EXECUTE service_role only for the 5 public queue functions, `tv_board` and `admin_set_platform_settings`; none for trigger/private close functions and `platform_settings_guard`; private authenticated EXECUTE set = 04 set + exactly 2; 0 new sequences; type USAGE | A | PR |
| 21 | pg 0035/0036/0039: audit `after` key sets exact per action (`order.advanced`, `visit.cancelled` with/without refund, `credit.refunded`, `visit.day_closed`, `platform.settings_changed`); noop/refusal → 0 audit; D-23 checks green; no label text from the visit's orders in `before`/`after` (substring check); `balance_after` only on refund rows | A | PR |
| 22 | fn `queue-action.test.ts` L: after its cases, `/tmp/functions.log` holds none of its pool phones (every format), names or the unique reason marker (`E2E reason <runId>`); `zz-functions-log` unchanged | A | L |
| 23 | pw console-token (UX-AC-21): after a pool member's check-in, the history header list = the §2 recorded list with "Token" inserted after "Type"; the debit row shows `formatToken(tokenNo)`, grant rows show an empty cell; after a refund (fn helper as staff) the refund row shows the same token | A | PR; N |
| 24 | pg 0033: the two spec wait queries (tea and shake `served_at − queued_at`) run on `orders` alone and return the expected intervals for owner-built visits (`EXPLAIN` shows no `audit_events`) | A | PR |
| 25 | sh volume-timing (§7: T10, T11, T12, **T14**, reconciliation); CI visibility check under 19a | A | N dev; L |
| 26, 35 | the whole 01–04 suite + §9 changes | A, B | all |
| 27 | jx `useStaffCenter`: 1 center → no chooser, nothing stored; 2 centers → chooser; stored id valid → direct; stale id → chooser + info line; the stored value never appears in an action body (spy on invoke) | B | PR |
| 28 | jx `useStaffQueue`: interval from the settings (19a); also after every definite answer, on pull-to-refresh and on return to the foreground; the query names **explicit columns** (no `select=*`, the list equals the columns the screen uses) plus exactly `center_id=eq.<c>&visit_status=eq.active`; uses the timed client | B | PR |
| 29 | jx `useQueueAction`: key made on the tap; no answer (network, 10 s, 5xx) → Try again resends the same key and body; 2xx/4xx → next tap uses a new key; invoke has `region:'ap-south-1'`; per-card disable (other cards stay enabled) | B | PR |
| 30 | jx CancelSheet: exactly one invoke per submit (`cancel` + `refund` boolean + reason; Not served → `refund`); Refund row absent for `is_own` / `refunded` | B | PR |
| 31 | jx NotServedScreen: query exactly as specified, `offset` paging, no timer reads | B | PR |
| 32 | jx `visits` + VisitStatusScreen: first read `status=eq.active&center_id`, later reads `visit_id=eq.` only (10 s, unchanged); Done with tea only at tea `served`, calls `tea_done`; completed/cancelled/refunded renders; `is_current_day=false` → wallet treats it as ended (MemberWallet append) | B | PR |
| 33 | mo + sh tap count (§5) | B | PR (mo L) |
| 34 | sh `mobile-native-unchanged` (unchanged, against `mobile-native-04.json`) | B | PR |

| UX-AC | Tests | Where |
|---|---|---|
| 1 | jx StaffCenterChooser + HomeScreen (changed, §9 #9); mo staff-center-chooser (two-center fixture staff; restart keeps the choice) | PR; mo L |
| 2 | jx QueueScreen with a `staff_queue` double (FIFO by `tea_queued_at`, one primary per card, exact labels; screen text has no `90000`/`+91` and no balance); mo staff-queue | PR; mo L |
| 3 | mo staff-queue + sh maestro-taps (§5) | mo L |
| 4, 5, 6 | jx QueueOrderCard + `useQueueAction` (held double: busy label, disabled, overflow disabled, other cards enabled, double tap → 1 request, 800 ms beat ignores presses, `Vibration.vibrate` ×1; timeout → same key/body; refresh shows target → error cleared, no vibration; `state_changed` → info line, focus, no vibration; `completed` → "Already done…" then collapse) | PR |
| 7, 8 | mo staff-counter-switch (scroll position: tea list scrolled, switch, back, the same first visible token); jx CounterTabBar badges (Shake badge excludes waiting); jx WaitingForTeaCard (button only at tea `served`) | PR; mo L |
| 9 | jx VisitStatusScreen append (button, Saving…, success incl. `noop:true`, announcement once, offline disabled + reason); mo member-done-tea | PR; mo L |
| 10 | jx VisitStatusScreen append (`completed` → "Enjoy your shake!", polling stops; cancelled ± refunded copy; the reason never rendered) | PR |
| 11, 13 | jx CancelSheet (unchecked refund, no-reason → nothing sent + error, Other < 3 chars, refund label switch, own/refunded lines, each refusal code → its copy or the §2g screen) | PR |
| 12, 14 | mo staff-cancel-refund (pool member: cancel + refund → toast, wallet balance back, history "Refund · Token" above "Shake · Token"; second visit cancelled without refund → Not served row → refund → "✓ Refunded", no second offer) | mo L |
| 15, 16, 18 | jx QueueScreen (fake timers: polling at the **platform staff interval** from the settings double, pause rules and stale rule as 19a, announcements, status line, offline greying + disabled + reason, resume without a tap, no auto-send; empty and first-load-error copy) | PR |
| 17 | jx QueueScreen (`forbidden` → access screen, no sign-out spy call; `center_inactive` → turned-off screen; `unauthorized` → 02 path) | PR |
| 19 | vt errorCopy (every 05 code × `queue`/`checkin`, exact copy); jx one render per place | PR |
| 20 | jx LedgerList append (refund row: "Refund", "Token 012", "+1", a11y label) | PR |
| 21 | pw console-token (AC-23) | PR; N |
| 22–26 ♿ | jx: accessible-element order, roles, `selected`/`checked`, focus calls, ≥ 56/64/48 dp, overflow gap ≥ 24 dp, 320 dp × 200 % render, `maxFontSizeMultiplier`; vt theme-contrast append (every new colour pair ≥ 4.5:1). **M**: TalkBack order, one-handed reach on a 6.5" phone | PR; M |
| 27 | jx routing append: `/queue?centerId=<other>&token=012` → nothing from the params rendered, the device-preference center (or the chooser), 0 invokes | PR |
| Smoke | pw smoke append, all token-less: anon REST `staff_queue`, `staff_unserved_visits`, `platform_settings` → 401/42501 and no rows; anon `rpc/tv_board` and `rpc/admin_set_platform_settings` → refused; POST `queue-action` without a bearer → 401 (refused at the bearer-shape check before any DB call, as `member-checkin`) [Likely smoke-safe; owner confirms] | S |

### 2. Characterization first (green on the 04 HEAD, before step A2)
- pg `0032_characterization_05` (green now; stays green after M1–M3):
  - `ledger_history` full column list in attnum order (05: no change);
  - `my_memberships` and `member_roster` column lists;
  - `member_check_in` ok body keys and audit `after` keys for an accept with **no** earlier visit;
  - the refusal order matrix of 0026 for a member with no stale visit;
  - `credit_ledger_reserved_types` refuses a raw refund on an **active** visit (22023, unchanged after M1);
  - `debit` rules (D-45) at a glance.

  Deliberately **not** characterized: "an active visit from an earlier day → `active_visit_exists`". That is the 04 behaviour 05 changes, so it lives in 0036 as a red case. On 04 code its red reason is that `active_visit_exists` is returned and V1 is never closed.
- Already covered and unedited: 0026 (accept, refusals, replays), 0027 (tokens), 0025 (debit backstop), `member-checkin.test.ts` and the 04 races in `admin-sql-concurrency` [Certain: read].
- jx (green now): VisitStatusScreen "This visit has ended…" when a later read returns null (pin the 04 copy before C-1 replaces the read); LedgerList renders a `refund` row today as "Refund", "+1", with no token line.
- pw `console-token.spec.ts` part 1 (green now): record the exact member-detail history header list (e.g. Date, Type, Change, …) from the 04 console, so AC-23 can assert "the same plus Token" and nothing else.
- fn `console-admin.test.ts` (existing, green): the current action set still answers as before; the 05 append adds `platform.settings` only.
- sh `mobile-native-unchanged` green at the 05 plan HEAD; `domain-sync` green.

### 3. Concurrency and races
How it runs: fn `admin-sql-concurrency.test.ts` append, ephemeral stack only (`SUPABASE_DB_URL` must be local). Each RPC runs on its own PostgREST connection; **forced** cases use the 04 held-T1 pattern (`jsr:@db/postgres` direct connection, `pg_blocking_pids` wait). Sampled cases run 20 iterations (L); `queue-action.test.ts` runs 3 iterations over HTTP (N). Each iteration uses a fresh pool member at the file's throwaway center and asserts exact outcome sets and row deltas. The AC-2 reconciliation plus the refund reconciliation (§7) run after every iteration. pgTAP has a single session, so it cannot race; it holds only the deterministic backstops.

| Race | Determinism | Expected |
|---|---|---|
| Two staff, different keys, same `(orderId, expectedState)` | sampled 20 + forced (T1 holds the advance) | 1 transition, 1 audit; the other `noop:true` |
| Two staff, stale vs current expected: (i) strictly stale (tea `served`; A sends `served`, B sends `queued`) · (ii) B's target reached (tea `preparing`; A sends `preparing`, B sends `queued`) | sampled 20 each | (i) A ok, B `state_changed` in every order, nothing written for B. (ii) A ok; B `noop:true` if B locks first (its target `preparing` is current, AC-4), else `state_changed` (`served`); outcome set {noop, state_changed}; 1 transition per visit, nothing written for B |
| Two staff, consecutive edges (`queued` and `preparing` on a queued order) | forced both orders | A first → both ok (2 transitions, 2 audits); B first → B `state_changed`, A ok. **Never** a skipped edge; audit rows = transitions (AC-5 as revised) |
| Same key, same body × 5 concurrent | sampled | identical bodies, 1 transition |
| Member `tea_done` ∥ staff `served→completed` | sampled 20 + forced both ways | 1 write, the other `noop:true`; shake `queued` once with one `queued_at`; 1 audit |
| Advance ∥ cancel | forced both ways + sampled | advance first → cancel cancels the remaining open orders; cancel first → advance `visit_not_active`. Never a cancelled visit with an open order, never a completed visit with an unserved shake (deferred check + query) |
| Refund double submit: same key × 5; different keys and actors × 20 | sampled | 1 refund, identical bodies / the others `already_refunded`; balance +1 exactly |
| Cancel(`refund:true`) ∥ `refund` | forced both ways | cancel first → refund `already_refunded`; refund first → `not_refundable` (visit active). 1 refund at most |
| Two staff cancel one visit | sampled | 1 cancel, the other `visit_not_active`; 1 audit |
| Lazy close (check-in) ∥ staff cancel of the stale visit | forced: T1 = check-in held after the close / T1 = cancel held | check-in first → cancel `visit_not_active`, 1 `day_closed` row, 0 `visit.cancelled`; cancel first → check-in accepts, 0 `day_closed` rows |
| `close_stale_visits` ∥ staff action on the stale visit | forced: T1 holds the advance (membership locked) | the direct `close_stale_visits()` call returns 0 and is **not** in `pg_blocking_pids` (SKIP LOCKED), visit untouched; after commit the next call returns 1. Reverse (T1 = call uncommitted) → advance blocks, then `visit_not_active` |
| `close_stale_visits` ∥ lazy close | forced | exactly one `visit.day_closed` row |
| Cancel ∥ center deactivate (04 D5 analogue) | forced | `center_inactive` stored, 0 writes |
| Two PAs `platform.settings` with different values | sampled 20 | both ok, final row = the later commit, audit rows = non-noop calls; never a lost `before` (each audit `before` equals the row the call locked) |
| Any 05 writer ∥ `admin_set_center_active` and check-in | sampled 20 | no deadlock (40P01) in any iteration (lock-order check) |

Stale visits in fn: the timezone trick (§8). **pg_cron:** per the architect's M3 note, every CI job switches the `wp-*` jobs off with one psql step right after `supabase start`, so no job fires during tests; tests call `private.close_stale_visits()` directly and never toggle jobs. `regression-wiring.test.sh` asserts that step is present in every stack-starting job (incl. `android-e2e.yml`) and targets only the local stack.

### 4. A1 platform probe (first 05-A step; expected **green**: it checks the platform, not our code)
- pg `0031_platform_probe_05` part 1 (CI stack, in a rolled-back transaction):
  - `pg_available_extensions` lists `pg_cron`;
  - `shared_preload_libraries` contains `pg_cron`;
  - `create extension if not exists pg_cron with schema pg_catalog` and `cron.schedule` / `cron.alter_job(active := false)` / `cron.unschedule` as `postgres` succeed.
- Hosted dev: the owner (or Claude, if the owner OKs a read-only query) runs `select name, installed_version from pg_available_extensions where name = 'pg_cron'` and `show shared_preload_libraries` on dev. The result goes into the handoff.
- **If red:** the step stops and goes to the architect. M3 is dropped, so 0031 part 2 and the AC-15 job catalog cases are removed by the architect's ruling (not by the tester). Lazy close (AC-14), the direct `close_stale_visits` tests (if the function is kept) and the day-filtered reads stay; metric 6 becomes "no stale visit blocks a check-in" (0036).

### 5. Tap counting (Maestro, intent metrics 1 and 8)
- `scripts/queue.js` (localhost guard as `checkin.js`) checks in a pool member at E2E Center and returns `output.token`. Flows address cards only by the UX §2d testIDs: `queue-action-<kind>-${output.token}`, `queue-tab-*`, `waiting-action-<token>`.
- **staff-queue.yaml:** between the comments `# taps:start` and `# taps:end` there are exactly these taps: Start preparing, Mark served, Tea done (tea tab), `queue-tab-shake`, Start preparing, Mark served. After each tap, `extendedWaitUntil` waits for the new pill text (server-confirmed, after the 800 ms beat) before the next tap, so a tap can never double-advance. It ends with both cards absent and the member's status (`scripts/queue.js` reads `my_visits` as the member) = completed. The flow prints `taps per visit: 5 staff + 1 switch`.
- **member-done-tea.yaml:** the member's "Done with tea" goes through `scripts/queue.js tea_done` with the member's own session, so it takes 0 staff taps. The staff block then has 4 state taps + 1 switch. The staff screen picks up the member's change by polling: `extendedWaitUntil` ≤ interval + 1 s + margin (timeout 6 s at the default 2 s).
- **sh `maestro-taps.test.sh`:** parses both flows and fails unless the counts between the markers are exactly 6 / 5 `tapOn`, each state change is one `tapOn` followed by a wait, and no `tapOn` repeats a testID without a wait in between. This makes the ≤ 2-taps rule a static, regression-safe check.
- **M:** a stopwatch and tap count on staging on a real phone (intent metric 1).

### 6. Isolation, TV read, platform settings and privacy
- **0030 matrix:** the 04 personas + **SC** (staff@C inactive), over `isolation_prelude_05.psql`; every cell in the spec table, the extra cells (`queue_member_name` of a B membership as S → null; T, a dead session (deleted `auth.sessions` row, D-34) and SC → null/false), and "SM's own B member visit never in S's `staff_queue`". INSERT/UPDATE/DELETE/TRUNCATE on every 04/05 table and view (incl. `platform_settings`) → 42501 for 12 + service_role. A coverage guard like 0023 (d) requires every view over `visits`/`orders`/`menu_items` here or elsewhere, and `platform_settings` in the required list.
- **`platform_settings` cells:** anon → 42501; M, MAB, M2, T, MC → 0 rows; S, SM, CA, CB, PA → exactly 1 row with exactly the 3 granted values; SC (staff only at an inactive center) → 0 rows; a dead session → 0 rows; `select id`/`updated_by`/`updated_at` → 42501 for every client persona; writes → 42501 for everyone incl. service_role; DELETE/TRUNCATE also refused for the owner (0039).
- **TV column list:** `tv_board` result columns exactly `token_no, kind, state, queued_at, state_changed_at` (`pg_get_function_result` string equality); no id, label, name, phone or balance.
- **Privacy:**
  - pg 0038: `staff_queue` and `staff_unserved_visits` column lists contain no phone, balance or profile column, and every value of `member_name` equals the membership display name (not `profiles.display_name`; a prelude membership has a different name from its profile).
  - fn: response key sets per action are exact, so no `balance` ever reaches staff.
  - Audit: exact `after` key sets (AC-21), and the D-23 checks.
  - Logs: AC-22.
  - Reason text never appears in `staff_queue`, `my_visits` or `ledger_history` (pg substring check over row_to_json).

### 7. Nightly additions (`scripts/tests/volume-timing.test.sh`, dev only, after `assert-dev-db-url.sh`)
- **T10:** `staff_queue` DB p95 ≤ 50 ms, as the spec says (members 0032–0181; probe admin `+91 90000 29990` is center_admin at vol-a and vol-b [Certain: `seed-volume.ts` l.9]).
- **T11:** `queue_advance_order` DB p95 ≤ 50 ms, members **0182–0211** (as the spec now names them).
- **T12:** `queue-action` HTTP p95 ≤ 1.5 s, all 404 and `x-sb-edge-region` = ap-south-1; median printed.
- **T14:** 20 × `GET staff_queue?select=<the app's explicit column list>&center_id=eq.<vol-a>&visit_status=eq.active` as the probe admin; every reply 200 and a JSON array; **p95 ≤ 1 s**, median printed. The column list is read from one shared place the app also uses, so the nightly cannot drift from the app (else `--self-test` fails).
- **Catalog:** the `wp-*` job (`wp-close-stale-visits`) exists with `active = true` on hosted dev (read-only).
- `--self-test` gains the 50.0/50.1, 1500/1501 and 1000/1001 verdicts.
- **Reconciliation extension** (read-only, all of dev):
  - per center count(debit) = count(visits);
  - every refund has a `cancelled` visit with a `cancelled` shake, the same membership, exactly one −1 debit, one notes row (reason, staff|center_admin) and one audit row (`credit.refunded` or `visit.cancelled` with `refund_entry_id`);
  - ≤ 1 refund per visit;
  - every `completed` visit has tea `completed` and shake `served`;
  - 0 `active` visits with `service_day` < the center's current day, counted only once 20 min have passed since center-local midnight.
- T8 note [Certain]: after 05, T8's member 0001 makes one real check-in per night (lazy close), and its wallet (2,730 credits) lasts for years.
- **The nightly is currently red** for unrelated hosted timeouts (owner deferred). So **05-A acceptance needs one manual `volume-timing --full` run on dev with the owner's OK**, recorded in the handoff; until the nightly is fixed, T10–T12 and T14 give no automatic signal. The CI visibility check (19a) is not nightly; it runs on every PR.

### 8. Test data hygiene (docs/test-data.md; the builder adds the 05 lines)
- **Fixture wallets** (…0001, …0002) are never checked in, cancelled or refunded. Fixture staff at E2E Center may act in mo (ephemeral) on **pool** members' visits only.
- **Personas that get a membership or write audit rows come from the never-deleted pool `+91 90000 6xxxx–9xxxx`.** Pool staff (for `is_own`/SM cases) and pool members both come from there. `5xxxx` stays deletable and gets no membership.
- **Hosted N, prefer reuse (do not add to the throwaway-center growth suspected in the nightly failures):**
  - `queue-action.test.ts` uses **one** reusable center per environment, `e2e-queue-n`: looked up by slug, created once if missing, reactivated at the start and deactivated in `finally`; never a new center per run or per case.
  - It reuses a fixed small pool ("E2E Queue Pool 1–4", "E2E Queue Staff 1–2", "E2E Queue CA") found by display name and created once.
  - Each run grants its members only what it debits, and **ends every visit it starts** (serve or cancel).
  - Leftover guard: an active visit found at the start (a crashed run) is cancelled without refund and logged; it is never read as a result.
  - The 03 pool-count alarm stays.
  - [Likely; the owner approves the reusable center and pool, §10 Q2]
- **Platform settings are shared state.** Hosted N tests never change `platform_settings` (the `console-admin` append for `platform.settings` runs in L only, or sends identical values → `noop:true`). L tests that change it restore the defaults in `finally`, so the visibility check always runs at 2000 ms.
- **Ephemeral L/mo:** a throwaway center per file is fine (the DB is discarded). The stale-visit **timezone trick** applies only to throwaway centers:
  - check in at `Pacific/Pago_Pago` (UTC−11);
  - then, as owner, set the center timezone to `Pacific/Kiritimati` (UTC+14), which is allowed (the centers trigger validates the timezone; mutable [Certain: migration 20261201000001 l.28]);
  - the visit's day is now before the center's current day, using only real functions and no hand-made ledger rows. The CI cron switch-off (§3) keeps the job from closing it mid-case.
- **Visibility check:** two pool staff sessions at its own throwaway center, pool members checked in there; all visits ended at the end.
- pgTAP personas `+91 90000 030xx`, in-transaction, rolled back.

### 9. Changes to existing tests (each needs owner approval; checked against the files)
| # | Test | Change | Verdict |
|---|---|---|---|
| 1 | `0008` `iso_covered_elsewhere` | + `staff_queue`, `staff_unserved_visits`, `platform_settings` → 0030 | contract change, same strictness (0030's guard covers them) |
| 2 | `0009` l.84–89 | private authenticated set + `queue_member_name`, `visit_refunded` | contract change (D-24 extended); still an exact set, not weakened |
| 3 | `0028` l.166–173 guard | same two names | as #2 |
| 4 | `0023` S/SM/CA/CB/PA cells for `visits`/`orders`/`menu_items`, CA/CB/PA `ledger_history.visit_token_no` **and** `0029` l.193–196 (menu as CA/PA) and l.246–272 (`with_token=0`) | 0/null → the 05 matrix values | contract change (D-49 superseded); the cells assert exact row sets, not weaker |
| 5 | `0029` (18) l.158–167 `my_visits` 13 columns | + 4 names/types appended in order | contract change; exact equality kept |
| 6 | `0024` l.134–136 (completed visit insert) and l.157–170 (`visits_end_time` messages): add the matching `end_reason` to the inserts so the same constraint is tested (otherwise `visits_end_reason`, alphabetically first, fires); l.417–420 owner UPDATE to `completed` gains `end_reason = 'served'`. No case asserts "only status and ended_at" or the `orders_queued_time` text (code-only checks) [Certain: read] | contract change; each case keeps its property |
| 7 | `migrations/04_down.test.sh` l.138 `migration up` (applies 05 too) | apply only the two 04 files with `psql` + `migration repair --status applied`, so 04_down never depends on 05 downs; `03_down.test.sh` **needs no change** (already `db reset --version LAST03`, #26) [Certain] | contract change, not weakening |
| 8 | `volume-timing.test.sh` | + T10–T12, T14, job catalog, reconciliation (5 parts), self-test verdicts | stricter |
| 9 | `HomeScreen.test.tsx` l.19–30 ("Queues arrive soon"), l.164 (Member view card), copy "Manage staff on the web console." → UX "Manage staff and members on the web console." (in More); mo `staff-multi-center`, `staff-member-view`, `staff-checkin-member-view`, `access-changed` (staff home → queue/chooser; Member view via More) | contract change; wider than a placeholder swap (Member view moves into More, hint copy changes); the designer confirms |
| 10 | `visits.test.ts` l.99–168, `VisitStatusScreen.test.tsx` later-read cases | later reads `visit_id=eq.`; first read unchanged; `MY_VISITS_COLUMNS` + 4 | contract change (C-1) |
| 11 | `test-utils/isolation_prelude_04.psql` l.174–176: `update visits set status='completed', ended_at` with tea `queued`, shake `locked` | must walk the edges (tea → completed, shake unlock → served) and set `end_reason='served'`; otherwise M1's `visits_end_reason` CHECK aborts **0023, 0024 and 0029** at load. 0029 l.180–183 MAB@B row then reads `completed`/`served` | contract change; the prelude stays a valid visit |
| 12 | `0020_isolation_03` guard (d) | `my_visits` now reads `credit_ledger` (`refunded`), so add it to `iso_covered_elsewhere` → 0030 | same strictness |
| 13 | `0023` guard (d) | `staff_queue`, `staff_unserved_visits` read `visits`/`orders` → covered elsewhere 0030 | same strictness |
| 14 | `member-detail-debit.spec.ts` l.80–83 asserts **no** token, no "token" word, no Token column | flip to the AC-23 positive assertions | contract change (R-4 closed); the replacement asserts more |
| 15 | `orderLabels.test.ts` l.44–54: `cancelled` → UNKNOWN | `cancelled` rows get the designer's copy (FR-9) | contract change |
| 16 | `errorCopy.test.ts` (`API_CODES`/`APPLICABLE` exact, + `invalid_value` for the console surface if it gets copy), web `lib/error-copy.test.ts` (every code has a row), `domain-sync.test.sh` l.5 (+ `queue.ts`, import-free check), `regression-wiring.test.sh` (+ 05 Deno files, the cron switch-off step), `console-admin.test.ts` (append `platform.settings`) | additions | stricter |

None of the 16 weakens a test, provided #6 and #11 keep their property as described. The architect has adopted #1–#16 as the authoritative list.

| # | Test | Change | Verdict |
|---|---|---|---|
| 22 (A21b, 10 Dec; follows from owner decision N-5; orchestrator confirms with the owner before the A21b `test:` commit) | `scripts/tests/regression-wiring.test.sh` case 12 (`cron_job_check`: "exactly one step … switches off cron jobs") | for ci.yml job `db` only: the first switch-off step is still the step right after `supabase start`, **and** every step that runs `supabase/tests/migrations/*.test.sh` is immediately followed by a switch-off step, **and** there is no other switch-off step (count = 1 + number of migration-test steps = 5); every switch-off step passes all existing per-step checks (one psql, 127.0.0.1:54322 only, no secret, guard + `alter_job` text, no `if:`/loose exit). Every other job (ci.yml `functions`, `web-e2e`; android-e2e.yml `maestro`) keeps "exactly one" | contract change, stricter for `db` (more steps, each checked), unchanged elsewhere |
| 23 (owner 10 Dec) | `supabase/tests/migrations/05_down.test.sh` case 35 (visit-state check after the 05 functions run) | the "visit is on today's service day" comparison changes from `v.service_day = current_date` to `v.service_day = private.service_day(c.timezone, now())`, with `public.centers c` joined on `c.id = v.center_id`; every other expected value unchanged. Reason: `current_date` is the UTC date on the CI stack, so between 00:00 and 05:30 IST (18:30–24:00 UTC) the center-local service day written by `member_check_in` differed from it and the case failed for a time-of-day reason, not a defect. Note: `04_down.test.sh` l.205 inserts a visit with `service_day = current_date` but never compares it to a service day, so it is not affected and is left as is | contract change, equal strength (same assertion, compared against the server's own service-day function instead of the UTC date); fixes the UTC/IST day boundary |

### 10. Questions and routing
Settled by the architect since the first draft: AC-5 wording (old Q1), T11 range 0182–0211 (old Q3), CI cron switch-off (old Q4), 20-min grace (old Q5). Still open:
- **Q1 (architect):** the M3 note (CI determinism) still says tests call `private.tv_heartbeat()` directly. The heartbeat was withdrawn with Realtime, so that mention should go. Tests reference no heartbeat.
- **Q2 (owner):** the reusable hosted center `e2e-queue-n` and its fixed pool (§8) instead of per-run throwaway centers.
- **Q3 (architect/designer):** AC-19b "a failed read falls back to 2000". When a refresh fails after a good read, does the client drop to 2000 or keep the last good value? Tests assume: first read failed → 2000; later failure → keep the last good value. Confirm one.
- **Q4 (architect):** `normalizePollInterval` maps out-of-range values to the default (2000), not to the nearest bound, despite its name. Tests follow the spec text (999 → 2000). Confirm, or rename.
- **Q5 (architect):** the CI visibility check measures from "A received the answer", which is after commit, so it slightly favours the target. Accepted as a CI mechanics check; the staging stopwatch measures the real chain. Confirm.
- **Q6 (designer):** UX-AC-9's optional member vibration (Q-2) is tested only if the owner approves.

### 11. Fast-lane batches (proposal; CLAUDE.md never-batched list applies)
- **Never batched (single loop each):**
  - A1 probe (platform + CI-relevant);
  - M1 state machine and triggers;
  - M1 refund ledger rules;
  - M1 RLS, views and helpers;
  - M1/M2 `platform_settings` + `admin_set_platform_settings` + `console-admin` `platform.settings` (grants, policy, audited platform-admin write, auth);
  - M2 advance + `tea_done`;
  - M2 cancel/refund (ledger write);
  - M2 `member_check_in` lazy close (the only debit writer);
  - M3 pg_cron job;
  - `queue-action` Edge Function (auth);
  - the CI cron switch-off step and the `regression.yml`/`deploy.yml` wiring (CI);
  - `volume-timing` T10–T12, T14 (receives `DEV_DB_URL`);
  - the CI visibility check (new real-clock fn test in the functions job);
  - 05-A and 05-B merge checkpoints.
- **Trivial (one role + verifier):** §2 characterization (test-only, green).
- **Batch A-x:** domain `queue.ts` (incl. poll helpers) + errorCopy + `orderStateLabel`/`staffOrderStateLabel` + console token column (vt + pw; no DB write path).
- **Batch B-1:** `useStaffCenter` + chooser + HomeScreen/routing.
- **Batch B-2:** QueueScreen, cards, tabs, `useStaffQueue`, `usePollSettings`, `useQueueAction`, status line.
- **Batch B-3:** member Done with tea + VisitStatusScreen by id + LedgerList refund line.
- **Single:** B cancel/refund sheet + Not served (it sends ledger-writing requests; conservative).
- **Single, last:** B Maestro flows + `maestro-taps`.

## Proposed architecture changes (05 holds the lock after PR #74; applied after the spec gate)
1. **Stack → Backend:**
   - Add `queue-action` (staff + member actions; `verify_jwt:false`, verifies the JWT itself, 120 calls/60 s per actor, no CORS, body ≤ 4 KB, called with region ap-south-1).
   - "Realtime (queue and TV)" → "**Polling only in R1** (D-57): the staff queue polls `staff_queue` and the TV polls `tv_board` at platform-configurable intervals (`platform_settings`, default 2 s, 1–30 s, platform admin only, audited); target commit → visible ≤ interval + 1 s; polling pauses when the screen is hidden; member status 10 s. No Realtime in R1."
   - pg_cron job `wp-close-stale-visits` (15 min).
   - CI: every CI stack disables the `wp-*` cron jobs after start (tests call the job functions directly).
2. **Stack → apps/mobile:** "From 05 staff pick an active center stored as `wp_staff_center:<userId>` (SecureStore, UI preference, never authZ); one center opens the queue directly." D-29 is updated.
3. **Core entities:** Visit gains `end_reason` (served / staff_cancelled / day_closed). Order gains per-state timestamps (`preparing_at`, `served_at`, `completed_at`, `cancelled_at`).
4. **Cross-cutting → Credits:**
   - Remove "`refund` stays reserved for 05". Add: "**Refund (D-55):** +1 `refund`, written only by `queue_cancel_visit` (with `refund:true`) and `queue_refund_visit`, at most one per visit (unique index), only for a `cancelled` visit whose shake is cancelled and which has its −1 debit, at an active center, with a reason (`credit_ledger_notes`), by staff/center_admin of the center, never on one's own membership (D-41); a deferred trigger requires the notes row and the audit row."
   - Lock order adds "05: idempotency key → membership → center FOR SHARE → visit → orders (tea, shake)".
5. **Cross-cutting → Order states:**
   - Replace "`cancelled` exists … for 05; 04 writes only …" with the edge table, "tea completed unlocks the shake (queued_at = unlock time); shake served completes the visit; cancel moves open orders to cancelled (served/completed tea kept); compare-and-set on the expected state, a noop on an already reached target".
   - "An active visit from an earlier service day is closed (`day_closed`) by the next check-in or the 15-min job; queues and TV show the current service day only" (D-54).
   - "`visits_one_active` handler: still unreachable after 05 (05 writers only leave `active`)."
6. **Cross-cutting → UI rule:** "a queue action is disabled until the server confirms the previous one" → "… **for that order**".
7. **Database grants:** the D-24 helper set adds `queue_member_name()` and `visit_refunded()`. The sentence "In 04 visit-family reads are member-only (D-49)" → "From 05 staff/center_admin read their centers' visits, orders and menu items, and platform admins all; names only through `queue_member_name`."
8. **Release policy 2(b):**
   - Add T10 `staff_queue` DB p95 ≤ 50 ms, T11 `queue_advance_order` DB p95 ≤ 50 ms, and T12 `queue-action` HTTP p95 ≤ 1.5 s pinned (median reported).
   - Extend the reconciliation (NFR).
   - Add T14: `staff_queue` HTTP read p95 ≤ 1 s (the read half of "interval + 1 s").
   - "RLS on Realtime … from 06" → **not applicable in R1** (Realtime unused); "Vercel protection from 06" stays.
   - Egress note: polling counts against Supabase egress (free 5 GB/month dev/staging, Pro 250 GB prod); clients pause when hidden.
9. **Decision log:**
   - **D-54** Visit end: lazy `day_closed` inside `member_check_in` + pg_cron every 15 min; `cancelled` + `end_reason`; no auto refund.
   - **D-55** Refund rules (item 4).
   - **D-56** Staff read model: RLS + `security_invoker` views + 2 D-24 helpers (no definer view, no authenticated RPC).
   - **D-57** Live updates in R1 = polling only (owner 9 Dec 08:33, superseding 08:23): staff queue and TV poll at platform intervals (`platform_settings`, default 2 s, 1–30 s, platform admin only, audited); target p95 commit → visible ≤ interval + 1 s; pause when hidden; stale after 2 × interval, never shown as current. Realtime later, if needed.
   - **D-59** Platform settings: one audited single-row table; staff/admin read via RLS + column grant, TV via service role; write only by `admin_set_platform_settings`; per-center override later (08).
   - **D-58** Order transitions: per-state timestamps on `orders` (no events table); the audit row carries the actor.
   - **D-49** is superseded.

   Header: `Updated: <merge date> (05: …)`.
10. **Flag for the orchestrator (roadmap, main only):** row 05 "Arch change? no" → yes (intent already says so; PR #74).

## Risks & areas of concern (ranked)
1. **The second ledger writer (refund) and a change to the only debit writer.** A bug gives or keeps credits wrongly. Mitigation:
   - DB rules: the CHECK shape, the trigger state rule, the unique refund per visit, and the deferred notes + audit requirement;
   - the `member_check_in` change is a 6-line block, and all 04 tests run unedited;
   - concurrency cases and the nightly reconciliation;
   - never batched (D-44). [Likely]
2. **State machine races.** CAS under membership → visit → orders locks, plus deferred invariants. Mitigation: AC-5 race tests (pg 20 iterations + HTTP 3). [Likely]
3. **pg_cron availability** [Uncertain]: on the CI ephemeral stack (`supabase start` image) and hosted free tier, `create extension pg_cron with schema pg_catalog` and `cron.schedule` as the migration role. **Step A1 probe** (tester/builder, before M3): a throwaway branch run creating the extension on the CI stack, plus the owner's hosted dev check. If it fails, M3 is dropped (the architect records the reason). The lazy close (c) and the day-filtered reads remain; intent metric 6 is then measured as "no stale visit blocks a check-in", and no-show refunds wait for the member's next check-in. `cron.job_run_details` grows by 96 rows/day (negligible; cleanup is a later maintenance item).
4. **Staff can refund without an admin (matrix).** The abuse surface is accepted by the owner (O-2). Controls: reason, actor and audit row (DB-enforced), D-41, one per visit; 07's audit view makes it visible.
5. **Lazy close on a refused check-in** writes a system close with a stored refusal (AC-14). This is truthful housekeeping, not a credit change (R-8).
6. **Not served window (7 service days)** is the de facto refund window in the app; SQL has none (R-3).
7. **Helper cost per row** in `staff_queue` (2 definer calls × ≤ 150 rows). T10 gates it. Fallback if T10 fails: one set-returning helper joined laterally, decided by the architect (no builder call). ~~[Likely fine]~~ **Materialised 10 Dec:** T10 p95 299.0 ms on dev (run 48471332193; issue #82); the "[Likely fine]" estimate was wrong (definer SQL helpers are never inlined and re-run the `my_center_ids` → `session_live` chain per call). **Fallback taken** (owner O1, locks lent from 06): migration 05-M4 `20261211000001_staff_queue_extras` adds `private.queue_visit_extras(boolean)` and the views join it **once per query with a constant argument** (not `lateral` with per-row arguments, which would again be one call per row); columns and semantics unchanged. Design, exact SQL, tests (contract changes #24–#27) and the dev probe: `t10-fix.md`.
8. **T8 drift:** with visits now ending, the nightly T8 member 0001 makes one real check-in per night on dev (closed later by the job). This is harmless (volume wallet) but changes T8's path mix. The nightly fix is owner-deferred maintenance (intent Out of scope).
9. **Nightly currently red** for unrelated hosted timeouts (owner deferred), so T10–T12, T14 and the reconciliation give no signal until that is fixed. 05-A acceptance uses the CI pgTAP/Deno suites plus one manual `--full` run on dev, with the owner's OK.
10. **Day-7 tripwire.** Checkpoint: **day 4 of 05-A, M1 + M2 pgTAP green in CI** (0030+ and `05_down`). If it is not green, the planner triggers the tripwire review early. If 05-A is not merged by day 7, 05-B becomes roadmap row 05b (a roadmap change, proposed to the orchestrator). If 05-B is too large, the cancel/refund UI and Not served split off as 05-C. [Likely]
11. **Sixteen contract changes to existing tests (Test strategy §9 #1–#16)** need owner approval at the spec gate. #11 (the 04 isolation prelude) blocks 0023, 0024 and 0029 at load if it is not made, so it must land in the same `test:` commit as M1's first red run.
12. **Taps per visit = 5** (O-7 kept). The staging stopwatch decides whether to propose skip-preparing later.
13. **Polling egress and request load** [Likely]. ≈ 9 MB/h per open staff phone at 2 s (≈ 3 MB gzipped), ≈ 5 MB/h per TV. Prod Pro (250 GB) is comfortable; dev/staging free (5 GB/month) can be exhausted by devices left polling. Mitigations: pause when hidden or backgrounded (AC-19a), explicit small column lists, the platform interval (owner can raise it), and a dashboard check of egress at the staging gate. If needed later: a tiny "queue stamp" read (count + max `state_changed_at`) with full reads only on change, which needs no schema change beyond a view.
14. **A TV or phone that silently stops refreshing** (Wi-Fi drop, sleeping tab, throttled background timers, captive portal). Control: staleness by the age of the last good read (> 2 × interval → "Reconnecting…", data not shown as current) and an immediate read on becoming visible. For the TV this is a 06 UX-AC. [Likely]
15. **TV hardware and browser timers.** Some smart-TV browsers throttle timers or sleep. 06 must name a supported device (owner) and run its stopwatch on it. Polling needs only `fetch`, which every TV browser has. [Likely]
16. **Interval too low at scale.** 1 s × many devices × many centers multiplies DB reads (T10 ≤ 50 ms each). The 1000 ms floor and platform-only control bound it; revisit before multi-center rollout. [Likely]
17. **TV board row set (A21a, reviewer I-1, fixed).** The first `tv_board` kept every served row of the day; served shakes stay served, so after ≈ 200 visits new open orders fell past the 200-row cap and the TV missed them. Fixed in M2 before any push: server-side linger by `served_at`, open rows first. Residual: > 200 **open** orders at one center would still be cut (beyond pilot volume; the staff queue, not the TV, is the source of truth for staff). The `tv_board` read scans the center's orders of the day through `visits_token_per_day` → `orders_one_per_kind` (≈ 2 × visits/day rows) with no `served_at` index; fine at pilot volume, 06 adds a T-row for its HTTP path if it needs one. [Likely]
18. **Role read after an unlocked authZ (reviewer N-3, accepted 10 Dec, no change).** In `queue_cancel_visit`/`queue_refund_visit` the role is re-read after the locks; if the actor's role is revoked between step (3) and that read, `v_role` is null and the `audit_events.actor_role` / `credit_ledger_notes.actor_role` NOT NULL raises 23502 → 500, nothing written (whole transaction rolled back, idempotency claim included). Accepted: it fails closed with no partial write, a revoke landing inside a ≈ ms window is rare, and the client's retry with the same key gets the authZ answer (`forbidden`) on the next call. [Certain: fails closed; Likely: rare]

## Out of scope
Per intent: the TV board UI, its access model, its poll client and staleness display (06; 05 delivers `tv_board` and the platform settings) · Realtime of any kind in R1 (D-57; owner 08:33) · the platform settings edit UI (08, R-10) and per-center overrides (08) · nightly fixes, including T8 · queue reorder, priority or skip (strict FIFO by `queued_at`) · a "Ready" state · admin override, guest visit, audit view, refunds of served shakes and refunds older than the Not served window (07) · queue monitor, daily counts, counters config (08) · console refund screen (O-3 (a)) · push notifications · offline actions · iOS · keep-awake (no native change) · member-initiated cancel.

## Open questions for owner
**Owner ruling 9 Dec 2026 08:46: approved with every recommendation** — R-1 yes (pg_cron close + lazy close), R-3 7 service days, R-4, R-5, R-6 one call, R-7 yes, R-8 accept, R-10 (a) edit form in 08 (defaults until then; changes via the audited `console-admin` action, Claude on dev only); designer Q-1 bottom tabs, Q-2 vibration yes (staff + member), Q-3 accept, Q-4 show, Q-5 the four chips, Q-6 7 days, Q-7 no keep-awake (10-min screen timeout on the staging checklist); tester: the 16 existing-test contract changes (§9 #1–#16) approved, reusable hosted center `e2e-queue-n` + fixed pool approved. R-2/R-9: polling only, interval + 1 s (owner 08:33).

- **R-1 Scheduled close (O-1 (b)) in addition to the lazy close.** pg_cron runs every 15 min and closes yesterday's unfinished visits as "Ended, not served". **Recommend yes.** It gives tidy data (metric 6), lets staff refund no-shows the next morning, and is the safety net if the app shows a stale visit. If the probe fails, fall back to lazy-only (Risks 3).
- **R-2 Live updates — decided by the owner (9 Dec 08:33):** polling only for the TV and staff, target interval + 1 s, intervals configurable at platform level (D-57). No question left; recorded for traceability.
- **R-3 Not served list = last 7 service days** (also designer Q-6). SQL has no refund time limit; older cases go to 07. **Recommend accept.**
- **R-4 Platform admin.** Reads all visits and orders (console tokens). No queue actions or refunds unless they hold a staff/center_admin role at that center (matrix "—"). **Recommend as stated.**
- **R-5 Staff on their own visit.** They may advance and cancel their own orders. Refunding their own visit is refused (D-41). **Recommend as stated.**
- **R-6 Cancel + refund = one call, one audit row** (`visit.cancelled` carrying `refund_entry_id`), so a refund's audit row is either `credit.refunded` or that cancel row. The alternative (two calls) risks a half-done sheet. **Recommend one call** (designer prefers it too).
- **R-7 Cancel keeps a tea already `served` or `completed`** (only open orders become `cancelled`), so history stays true. **Recommend yes.**
- **R-8 A check-in refused after a lazy close keeps the close** (system audit row, no credit change). **Recommend accept.**
- **R-9 (closed by the owner ruling 08:33):** staff queue polls at `staff_poll_interval_ms`; no Realtime.
- **R-10 Where the platform settings are edited.** The table, the read path and `admin_set_platform_settings` with its `console-admin` action land in **05-A**, because 05-B staff polling reads them. Options for the edit UI:
  - (a) **08 ops-config** builds the platform-admin form (08 is in R1, D-09); until then the defaults (2 s / 2 s / 60 s) apply and any change is made by Claude on dev only, or by you on staging/prod, calling the `console-admin` action (audited).
  - (b) a minimal platform-admin "Platform settings" form in the 05-A console (three number fields, one dialog; ≈ 1 day, against the day-7 tripwire).
  - (c) a guarded service-key script (rejected: a new service-key holder for three values).

  **Recommend (a).**
