# Spec: Queue workflow — Ready, Collect!!, Post-serve queue, token pick-up
Status: **draft** (architect, 21 Dec 2026; technical sections only) · Intent: `intent.md` (approved, owner 21 Dec 18:45 IST) · Release: R1.1 · Locks: none held. Schema lock order 09 → 10 → 12 → **11**; architecture lock 09 → 12 → **11**. Until 11 holds both locks this file is docs only: no migration file, no architecture.md edit (the changes are listed under "Proposed architecture changes").
Facts re-read on `feat/11-queue-workflow` at bbe3ca4 (= main 950c1da + intent). Line references are to that tree; 10 (shake ice) and 12 (platform admins) merge first and may move them. Every place that must be re-based on 10's or 12's text is marked **[rebase]**.

## User stories & acceptance criteria
Stories (from the intent): as counter staff I pick the oldest new token with one tap and nobody else works on it; I mark it Ready, then Served when the member collects it; I see my tokens and the new ones, and can look at everyone's and take over a stuck token. As a member I see "Ready, Collect!!" and collect my drink; I still tap Done with tea. As the TV I show Waiting / Preparing / Ready, Collect!! and drop a token once it is served.
ACs are Given/When/Then; [A] = 11-A, [B] = 11-B. UX-ACs (copy, layout, TalkBack, tap counts on screen) belong to the designer (ux.md); the ACs below fix behaviour and contracts.

**States and transitions (database)**
- **AC-1 [A]** Given any order, when its state is updated, then only these edges succeed: tea `queued→preparing→ready→served→completed`, `queued|preparing|ready→cancelled`; shake `locked→queued→preparing→ready→served`, `locked|queued|preparing|ready→cancelled`; plus the takeover update (same state `preparing` or `ready`, owner changes from one person to another). Anything else, the same state without an owner change included, fails with 23514 `orders: invalid transition`.
- **AC-2 [A]** Given an order entering `ready`, then `ready_at` = the transaction time, set by the trigger only; a supplied value is overwritten; once set it never changes (D-58 pattern). `preparing_at`, `served_at`, `completed_at`, `cancelled_at`, `queued_at` keep their 05 rules.
- **AC-3 [A]** Given an order, then: `locked`/`queued` ⇒ no owner; `preparing`/`ready` ⇒ an owner and `owner_since`; the owner is set only by `queued→preparing` (start) or the takeover update; any other update that changes `owner_id` fails with 23514 `orders: owner changes only at start or takeover`; `owner_since` is set by the trigger (= transaction time) whenever the owner is set or changes and is otherwise kept. After `served`, `completed` or `cancelled` the last owner stays on the row as history and is no longer exposed as an owner (AC-17).
- **AC-4 [A]** Given person P owns an order in `preparing` or `ready` (any centre, any kind), when any write gives P a second such order, then it fails (unique partial index `orders_one_open_per_owner`, 23505); through `queue-action` it is 409 `open_token_exists {tokenNo, kind, orderId, centerId}` of the order P already holds (stored).
- **AC-5 [A]** Given a visit, then at commit (deferred `visit_state_check`): active ⇒ tea ∈ {queued, preparing, ready, served, completed}, shake `locked` until the tea is `completed`, then ∈ {queued, preparing, ready}; completed ⇒ tea completed, shake served; cancelled ⇒ tea ∈ {served, completed, cancelled}, shake cancelled.

**Start = pick-up, strict FIFO (decisions 2, 3, 5)**
- **AC-6 [A]** Given staff S (staff or centre admin of the order's active centre, P-1) with no open order, and order X is the FIFO-first `queued` order of its centre and kind for the centre's current service day (order: `queued_at`, then token, then order id), when S sends `start` for X, then X → `preparing`, owner S, `owner_since` = `preparing_at`; exactly one `order.advanced` audit row (`after.owner_id` = S); 200 with the advance shape + `ownerId`.
- **AC-7 [A]** Given an older `queued` order Y of the same centre, kind and service day, when S starts X, then 409 `not_next {tokenNo: Y's token}` (stored), nothing changes, no audit row. Orders of another kind, another centre, or an earlier service day (not yet day-closed) never block; member and guest orders share one queue (P-4).
- **AC-8 [A]** Given S already owns an open order, when S starts X, then 409 `open_token_exists` (AC-4), nothing changes.
- **AC-9 [A]** Given two staff start the same X concurrently, then exactly one gets 200; the other gets 409 `state_changed {currentState:'preparing', tokenNo, visitStatus}`; one audit row; one owner.
- **AC-10 [A]** Given one person starts two different FIFO-first orders (tea and shake) from two phones concurrently, then exactly one succeeds and the other gets `open_token_exists`; never two open orders for that person.
- **AC-11 [A]** Given X is already `preparing` and owned by S, when S re-sends `start` with a new key, then 200 `noop:true`, no audit row. If owned by someone else: 409 `state_changed {currentState:'preparing'}`.

**Ready and Served (owner only), staff Tea done (anyone), member Done with tea**
- **AC-12 [A]** Given X `preparing` (or `ready`) owned by S, when S sends `step` with `expectedState` `preparing` (or `ready`), then X → `ready` (or `served`); one `order.advanced` row; a served shake completes the visit (`end_reason` served) as in 05; a served tea leaves the shake `locked` (Post-serve). When another staff member sends the same `step`, then 409 `not_owner {tokenNo}` (stored), nothing changes.
- **AC-13 [A]** Given a tea in `served` on an active visit, when any staff or centre admin of the centre sends `step` with `expectedState` `served`, then tea → `completed` and the shake → `queued` (`queued_at` = unlock time), one `order.advanced` row (`shake_unlocked` true); no owner rule applies. `step` on a shake with `expectedState` `served` → 400 `invalid_transition` (SQL; not stored).
- **AC-14 [A]** `step` with `expectedState` `queued` → 400 `invalid_transition` before any SQL call (domain validation); a direct SQL call → `invalid_transition` (not stored). The only way out of `queued` is `start`.
- **AC-15 [A]** Member Done with tea (`tea_done`, `member_complete_tea`) is unchanged: from `served` only (O-6 (a)); from `ready` → 409 `state_changed {currentState:'ready'}`.

**Takeover (decision 4, O-2 (a))**
- **AC-16 [A]** Given X in `preparing` or `ready` owned by O, and caller C (staff/centre admin of the centre) with no open order, when C sends `takeover {orderId, expectedOwnerId: O}`, then owner → C, `owner_since` = now, state and `state_changed_at` unchanged, exactly one `order.taken_over` audit row (before `{owner_id: O, state}`, after `{owner_id: C, state, kind, visit_id, token_no}`; ids only, no names, no reason); 200 `{ok, noop:false, orderId, kind, state, visitId, tokenNo, ownerId: C}`. Refusals: owner is no longer O → 409 `owner_changed {tokenNo, currentState}`; X not in `preparing`/`ready` → 409 `state_changed`; C already owns X → 200 `noop:true`; C owns another open order → 409 `open_token_exists`; plus `forbidden`, `not_found`, `visit_not_active`, `center_inactive` as 05. All stored after the claim except shape/authZ/not_found.
- **AC-17 [A]** Given a takeover races the owner's Ready, then the visit row lock serialises them: either (i) takeover first → the owner's `step` gets `not_owner`, or (ii) Ready first → the takeover succeeds on the `ready` order (owner still O). Never two owners, never an owner lost.

**Cancel, refund, day close (O-4 (a))**
- **AC-18 [A]** Given an active visit with an order in `ready` (or owned `preparing`), when any staff/centre admin of the centre cancels it (with or without refund), or the day close runs (lazy or job), then every open order (`locked`, `queued`, `preparing`, `ready`) → `cancelled`, a `served`/`completed` tea is kept, the owner is freed (the index no longer counts it), and refund rules are D-55/D-63/D-65 unchanged (a cancelled ready shake of a member visit is refundable). Served orders stay non-cancellable.

**Reads**
- **AC-19 [A]** `staff_queue` keeps its 24 columns (plus any 10 appends **[rebase]**) in order and appends 12: `tea_ready_at, tea_served_at, tea_owner_id, tea_owner_name, tea_is_mine, tea_owner_since, shake_ready_at, shake_served_at, shake_owner_id, shake_owner_name, shake_is_mine, shake_owner_since`. `*_owner_id`, `*_owner_since`, `*_owner_name` are non-null only while that order is `preparing`/`ready`; `*_is_mine` = open and owner = caller (never null). `*_owner_name` = the owner's profile display name if the owner holds an active staff/centre_admin role at one of the caller's staff centres, else null (the app shows a neutral label). Isolation unchanged: staff of centre B read no row of A; members, platform admins without a centre role, dead sessions and pending-PIN users read 0 rows; anon 401/42501.
- **AC-20 [A]** `private.queue_staff_names()` returns only `(user_id, display_name)` of people with an active (unrevoked) staff/centre_admin role at a caller's active staff centre; a member, a dead session or a pending PIN gets 0 rows; it never returns phone or member data.
- **AC-21 [A]** `tv_board(slug)`: same signature, columns and anon grant (D-60); rows = orders of the current service day of an active centre on non-cancelled visits with state `queued`, `preparing` or `ready` only; **no `served` row ever** (linger retired, O-1 (a)); `ready` rows first, then kind, `queued_at`, token; ≤ 200; unknown/inactive slug → 0 rows; changing `platform_settings.tv_served_linger_s` changes nothing.

**API**
- **AC-22 [A]** `queue-action` accepts exactly `start {idempotencyKey, orderId}`, `step {idempotencyKey, orderId, expectedState}`, `takeover {idempotencyKey, orderId, expectedOwnerId}`, `tea_done`, `cancel`, `refund`, `guest` (unchanged shapes). `advance` (a pre-11 client) → 400 `invalid_request` before any SQL call (P-5: old clients fail closed). New codes map: `not_next`, `open_token_exists`, `not_owner`, `owner_changed` → 409. Auth, 120/60 s, 4 KB, hashing, no CORS and log rules unchanged.
- **AC-23 [A]** Idempotency: a replay with the same key and body returns the stored response; the same key with another body → 409 `idempotency_conflict`; refusals before the claim are not stored (as 05).

**Data migration, downs, grants, reconciliation, timing**
- **AC-24 [A]** Given an environment with orders in `preparing` (dev/staging), when M2 runs, then each gets `owner_id` = the actor of its latest `order.advanced` audit row with `after.state = 'preparing'` and `owner_since` = its `preparing_at`; if any `preparing` order has no such row, or one person would own two, M2 aborts with 55000 and a fixed message and changes nothing (fail closed, never guessed). Afterwards every trigger on `orders` is enabled.
- **AC-25 [A]** M2.down refuses (55000) once any order has `ready_at` or `owner_id` set by an 11 write (fix forward); on a fresh stack it restores the 05/07-B bodies verbatim. M1.down is a documented no-op (enum values cannot be dropped).
- **AC-26 [A]** Grants: `queue_start_order`, `queue_take_over_order` EXECUTE service_role only; `queue_advance_order` keeps its grants; `queue_staff_names()` EXECUTE authenticated + service_role (D-24); the anon EXECUTE set stays exactly `{tv_board, tv_settings}`; no new sequence, table, policy or column grant.
- **AC-27 [A]** Nightly reconciliation part 8 (dev, read-only) reports 0 for 8a–8e (see Data model → Reconciliation); part 3 accepts `ready`.
- **AC-28 [A]** Nightly T10, T11 (retargeted to `queue_start_order`), T12, T14, T16 within their 05/06 limits on the volume seed (NFR).
- **AC-29 [A]** Prod smoke: anon `rpc/queue_start_order` and `rpc/queue_take_over_order` → refused (4xx: 401/403/404, 42501 or PGRST202), nothing executed.

**Clients**
- **AC-30 [A compat, B full]** TV: `ready` → "Ready, Collect!!" (owner text, verbatim) for both kinds; Waiting / Preparing unchanged; a Ready row appears and a Served row disappears within poll interval + 1 s (p95, 06 method).
- **AC-31 [A compat, B full]** Android staff: the app sends `start` for `queued`, `step` otherwise, never `advance`; renders `ready`. [B] Start shows only on the FIFO-first New token of the tab and only when the user owns no open token in the read (else "Finish token 012 first"); filters My queue (New + mine; default) and All (also others' open tokens with owner name, state and Take over); Post-serve list (served teas, shake locked, unowned, "Tea done") shown under both filters and never in the preparation lists; takeover = 2 taps with confirm; the previous owner's phone drops the token at its next poll with one notice line. ≤ 2 taps per state change (Maestro).
- **AC-32 [A compat, B full]** Member status: `ready` shows the Ready label; Done with tea appears only once the tea is `served`.
- **AC-33 [A compat, B full]** Console Queue monitor and daily counts accept `ready` (monitor lists and counts it as open; today any unknown state fails the parse closed). [B] Daily counts report collection wait (ready→served) beside the 08 wait (`served_at − queued_at`, kept, O-7 (a)) and prep wait (`ready_at − queued_at`); the Settings form no longer shows the TV served-linger field.
- **AC-34 [A, B]** `mobile-native-unchanged` green; no native dependency or app.json change; JS ships by EAS Update; the `@wp/domain` change costs one cold E2E APK build.

## Functional requirements
- **FR-1 States.** New enum value `order_state.ready` (after `preparing`). Edge table, timestamps and consistency per AC-1, AC-2, AC-5. D-04 holds: staff mark Served; Completed by the member (Done with tea) or staff (Tea done, from Post-serve).
- **FR-2 Ownership.** `orders.owner_id` (no FK, like `audit_events.actor_id`/`platform_settings.updated_by`, so account teardown in tests is never blocked; D-38 unaffected), `orders.owner_since`. One open (`preparing`/`ready`) order per owner, across centres and kinds, by unique partial index. Owner set only by start or takeover (trigger).
- **FR-3 Start.** New definer `queue_start_order` = the only `queued→preparing` writer; FIFO and one-open checked in SQL (the database, not the app).
- **FR-4 Step.** `queue_advance_order` (same name and signature, new body) = the only writer of `preparing→ready`, `ready→served` (owner only) and staff tea `served→completed` (any staff/centre admin). `queued` is refused.
- **FR-5 Takeover.** New definer `queue_take_over_order`: compare-and-set on the expected owner, caller must hold no open order, audited, no reason.
- **FR-6 Post-serve** is a read, not a state: `staff_queue` rows of active visits with `tea_state = 'served'` (shake `locked`). No new view.
- **FR-7 TV.** `tv_board` returns open orders incl. `ready`, no served rows; `tv_served_linger_s` stays in `platform_settings` (unused; the console stops showing it, the `platform.settings` body keeps it).
- **FR-8 Close.** `close_visit` cancels `ready` too; staff cancel, refund and day close otherwise unchanged.
- **FR-9 Domain.** `@wp/domain` and its `_shared` copies: `ready` in every state list, new `STAFF_NEXT_STATE`, `QUEUE_ACTIONS`, request shapes, `STAFF_QUEUE_COLUMNS`, helpers `isOpenOrderState`, `queueActionFor`, `fifoFirst` (API section).
- **FR-10 Reconciliation part 8** and the nightly changes in NFR.
- **FR-11 11-B clients** per AC-30..AC-33 with the designer's ux.md.

## Non-functional requirements
- **Timing (D-43, D-62; no limit changes, no new T-number):**
  - **T10** `staff_queue` DB p95 ≤ 50 ms. The view gains one CTE over `private.queue_staff_names()` (runs once per query: array-form centre filter, InitPlan) joined twice, and 12 columns. Fixture change (owner ruling, Existing tests #T-3): the 150-visit queue cannot be built with 50 `preparing` teas by one actor any more; it is built by direct owner-role updates inside the rolled-back transaction: 30 teas `preparing` and 20 `ready`, each with its own synthetic `owner_id` (`gen_random_uuid()`, no FK), 25 teas `completed` (shakes queued); the line becomes `t10|150|30|20|25`.
  - **T11** retargeted from `queue_advance_order(<tea>,'queued')` (now `invalid_transition`) to `queue_start_order(<FIFO-first queued order at vol-a today>)` by the probe admin, 30 × `begin … set constraints all immediate … rollback`, members 0182–0211; every call `ok`; p95 ≤ 50 ms. It times the FIFO read and the one-open probe (both indexed: `orders_center_queue`, `orders_one_open_per_owner`). Confirm-on-breach unchanged.
  - **T12** body becomes `{action:'step', …, expectedState:'preparing'}` with a random `orderId` → 404 `not_found` (an `advance` body is now a 400 before SQL and would not time the SQL path). Limit 1.5 s, single-shot.
  - **T14** unchanged procedure; the select list is `STAFF_QUEUE_COLUMNS` (36 names), so the payload grows ≈ 40 %; limit 1 s. Risk 6.
  - **T16** same 150-visit fixture as T10 (now with 20 `ready` rows); `t16|150`; ≤ 50 ms as anon.
  - **T15** unchanged (tv_board request identical).
  - No T18: takeover has the same lock and write shape as `step` (C-1 precedent).
- **Concurrency:** every new path takes the 05 lock order (Data model → Lock order); no new advisory-lock class; the FIFO read takes no lock; the one-open rule is the unique index (a concurrent second open order waits on the first transaction's index entry, then 23505 → `open_token_exists`). No path waits on a centre row after a membership lock beyond 05's `FOR SHARE`.
- **Live updates (D-57):** unchanged polling; target commit → visible ≤ interval + 1 s for Ready appearing and Served disappearing on the TV and for ownership changes on staff phones.
- **Taps (product metric):** Start, Ready, Served, Tea done = 1 tap each; takeover 2 (with confirm). Staff taps per visit: 6 with member Done with tea, 7 with staff Tea done (owner accepted).
- **Privacy:** TV unchanged (token, kind, state; no names). Staff see colleagues' display names only through the D-24 helper (O-5 (a)). Audit rows carry owner ids, never names (D-23). Edge logs: codes only (D-32).
- **Egress:** `staff_queue` rows ≈ +40 % bytes per poll (dev/staging free 5 GB/month); the owner's egress check at the staging gate covers it.
- **Availability during deploy:** see Backward compatibility (fail closed).

## Data model changes
Two migration files, timestamps = the first free ones after 12's last migration, assigned when 11 takes the schema lock (shown as `<ts1>`, `<ts2>`; `<ts1>` < `<ts2>`). Both are never `db push`ed to a persistent database before merge (05 N-6 / 07-B P-B1 rule).

### M1 `<ts1>_order_ready_state.sql` (own file: an enum value added by `ALTER TYPE … ADD VALUE` cannot be used in the same transaction; D-63 precedent)
```sql
alter type public.order_state add value if not exists 'ready' after 'preparing';
```
No grant change (USAGE on the type exists). No sequence (A-37).

### M2 `<ts2>_queue_workflow.sql` (parts in this order; each named in a header comment)
**Part 1 — columns (orders):**
```sql
alter table public.orders add column ready_at timestamptz,
                          add column owner_id uuid,          -- no FK (as audit_events.actor_id); staff/centre_admin user
                          add column owner_since timestamptz;
```
No column grant (authenticated SELECT on `orders` is table-level under RLS today: members can read the owner id of their own orders; accepted, Risk 9). Columns are null for every existing row.

**Part 2 — pre-check and backfill (fail closed, AC-24):**
```sql
do $$ begin
  if exists (select 1 from public.orders o where o.state = 'preparing'
               and not exists (select 1 from public.audit_events a
                                where a.object_type = 'order' and a.object_id = o.id
                                  and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                                  and a.actor_id is not null)) then
    raise exception 'M2 refused: a preparing order has no start audit row (drain the queue first)' using errcode = '55000';
  end if;
  if exists (select 1 from (select (select a.actor_id from public.audit_events a
                                     where a.object_type = 'order' and a.object_id = o.id
                                       and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                                     order by a.occurred_at desc, a.id desc limit 1) as actor
                              from public.orders o where o.state = 'preparing') s
              group by s.actor having count(*) > 1) then
    raise exception 'M2 refused: a person holds more than one preparing order (drain the queue first)' using errcode = '55000';
  end if;
end $$;
alter table public.orders disable trigger orders_before_update;   -- same-state update; re-enabled below in this transaction
update public.orders o
   set owner_id = (select a.actor_id from public.audit_events a
                    where a.object_type = 'order' and a.object_id = o.id
                      and a.action = 'order.advanced' and a.after->>'state' = 'preparing'
                    order by a.occurred_at desc, a.id desc limit 1),
       owner_since = o.preparing_at
 where o.state = 'preparing';
alter table public.orders enable trigger orders_before_update;
```
The audit lookup uses `audit_events_object (object_type, object_id)`. The deferred `orders_state_consistent` fires on these rows and passes (states unchanged). Prod holds no orders (smoke only), so the backfill is empty there.

**Part 3 — constraints and index:**
- `orders_shape` dropped and re-added from **10's text [rebase]** with `'ready'` added to both state lists (tea: `queued, preparing, ready, served, completed, cancelled`; shake: `locked, queued, preparing, ready, served, cancelled`); everything else in 10's text verbatim.
- `orders_preparing_time` → `check (state not in ('preparing', 'ready', 'served', 'completed') or preparing_at is not null)`.
- new `orders_ready_time check (state <> 'ready' or ready_at is not null)` (served/completed rows of R1 have no `ready_at`; the "post-11 served ⇒ ready_at" rule is reconciliation 8d, not a CHECK).
- new `orders_owner_shape check (coalesce(case when state in ('locked', 'queued') then owner_id is null and owner_since is null when state in ('preparing', 'ready') then owner_id is not null and owner_since is not null else (owner_id is null) = (owner_since is null) end, false))`.
- `create unique index orders_one_open_per_owner on public.orders (owner_id) where state in ('preparing', 'ready');` (the M1 value is committed).
No other index: the FIFO read uses `orders_center_queue (center_id, kind, state, queued_at)`.

**Part 4 — trigger functions (create or replace; same names, triggers unchanged, EXECUTE revoked from public, anon, authenticated, service_role restated; no new trigger function, so the 0037 "exactly 6" pin holds):**
- `private.orders_before_insert()` — **10's body [rebase]** verbatim plus `new.ready_at := null; new.owner_id := null; new.owner_since := null;` beside the other timestamp nulls.
- `private.orders_before_update()` — the 05 body with: (1) identity list unchanged (`ready_at`, `owner_id`, `owner_since` are free columns; message unchanged); (2) edge table:
  ```sql
  if new.state = old.state then
    if not (old.state in ('preparing', 'ready') and old.owner_id is not null and new.owner_id is not null
            and new.owner_id <> old.owner_id) then
      raise exception 'orders: invalid transition' using errcode = '23514';
    end if;
  elsif not coalesce((old.kind::text, old.state::text, new.state::text) in (
       ('tea','queued','preparing'), ('tea','preparing','ready'), ('tea','ready','served'), ('tea','served','completed'),
       ('tea','queued','cancelled'), ('tea','preparing','cancelled'), ('tea','ready','cancelled'),
       ('shake','locked','queued'), ('shake','queued','preparing'), ('shake','preparing','ready'), ('shake','ready','served'),
       ('shake','locked','cancelled'), ('shake','queued','cancelled'), ('shake','preparing','cancelled'),
       ('shake','ready','cancelled')), false) then
    raise exception 'orders: invalid transition' using errcode = '23514';
  end if;
  ```
  (3) owner: on `queued→preparing` `new.owner_id` must be non-null (else 23514 `orders: owner required`); on any other state change `new.owner_id` must equal `old.owner_id` (else 23514 `orders: owner changes only at start or takeover`); `new.owner_since := case when new.owner_id is distinct from old.owner_id then now() else old.owner_since end`; (4) timestamps: all kept from `old` (incl. `ready_at`), then the 05 `case new.state` with `when 'ready' then new.ready_at := now()` added; on a same-state takeover no timestamp changes; (5) `new.state_changed_at := case when new.state <> old.state then now() else old.state_changed_at end`.
- `private.visit_state_check()` — the 05 body with the active branch `v_tea in ('queued','preparing','ready','served','completed') and (v_tea <> 'completed' or v_shake in ('queued','preparing','ready')) and (v_tea = 'completed' or v_shake = 'locked')`; completed and cancelled branches unchanged (a `ready` tea is cancelled by `close_visit`, so cancelled still means tea ∈ {served, completed, cancelled}).

**Part 5 — functions (definer, `search_path ''`):**
- `private.close_visit(uuid, visit_end_reason)` — 05 body, cancel set `state in ('locked','queued','preparing','ready')`. Grants restated (none). Callers (`queue_cancel_visit`, `day_close_visit`, `close_stale_visits`, `member_check_in` lazy close) are unchanged.
- `public.queue_advance_order(p_actor, p_request_id, p_request_hash, p_order_id, p_expected_state)` — same signature, attributes, idempotency action `order.advance`, grants (service_role only). Changes to the 05 body: step (3) `v_to` = tea `preparing→ready`, `ready→served`, `served→completed`; shake `preparing→ready`, `ready→served`; anything else (incl. `queued`) → `invalid_transition` (not stored). Step (5) after the 05 locks and `state_changed` check: if `v_state = p_expected_state` and `p_expected_state in ('preparing','ready')` and the order's `owner_id <> p_actor` → `{ok:false, code:'not_owner', tokenNo}` (stored). A noop (state already `v_to`) needs no owner. Mutation as 05 (tea completed unlocks the shake; shake served completes the visit). Audit `order.advanced` after gains `owner_id` (the order's owner at the time; for tea `served→completed` the historical owner, may be null for R1 rows). Response gains `ownerId` (current, open states only, else null).
- **new** `public.queue_start_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid) returns jsonb`, idempotency action `order.start`:
  (0) shape → `invalid_request`; (1) replay; (2) `pin_change_required`; (3) order (no lock) → `not_found`; centre ∉ `user_center_ids(p_actor,'{staff,center_admin}')` → `forbidden` (not stored); (4) claim; (5) locks: membership `FOR UPDATE` (member visit; a guest visit has none) → centre `FOR SHARE` → visit `FOR UPDATE` → orders of the visit `FOR UPDATE` (tea, shake); re-read X's state and owner. Stored codes in this order: `center_inactive`; `visit_not_active {visitStatus, endReason}`; X `preparing` and owner = p_actor → `ok, noop:true`; X ≠ `queued` → `state_changed {currentState, tokenNo, visitStatus}`; caller's open order (`select … where owner_id = p_actor and state in ('preparing','ready') limit 1`) → `open_token_exists {tokenNo, kind, orderId, centerId}`; FIFO-first ≠ X → `not_next {tokenNo}` where FIFO-first =
  ```sql
  select o.id, v.token_no from public.orders o join public.visits v on v.id = o.visit_id
   where o.center_id = X.center_id and o.kind = X.kind and o.state = 'queued'
     and v.service_day = private.service_day(<centre timezone>, now())
   order by o.queued_at, v.token_no, o.id limit 1
  ```
  then `update orders set state = 'preparing', owner_id = p_actor where id = X` inside `begin … exception when unique_violation` → re-read the caller's open order → `open_token_exists` (tokenNo/kind/orderId/centerId null if not yet visible) (stored). (6) audit `order.advanced` (actor role at the centre; before `{state:'queued'}`, after `{state:'preparing', kind, visit_id, token_no, owner_id, shake_unlocked:false, visit_completed:false}`). (7) `{ok:true, noop:false, orderId, kind, state:'preparing', visitId, visitStatus, tokenNo, teaState, shakeState, ownerId}`. Revoke EXECUTE from public, anon, authenticated; grant service_role.
- **new** `public.queue_take_over_order(p_actor uuid, p_request_id uuid, p_request_hash text, p_order_id uuid, p_expected_owner uuid) returns jsonb`, idempotency action `order.takeover`: steps (0)–(4) as start (`p_expected_owner` null → `invalid_request`); (5) same locks; stored codes in order: `center_inactive`; `visit_not_active`; X ∉ {`preparing`,`ready`} → `state_changed`; owner = p_actor → `ok, noop:true`; owner ≠ `p_expected_owner` → `owner_changed {tokenNo, currentState}`; caller's other open order → `open_token_exists`; then `update orders set owner_id = p_actor where id = X` (unique_violation → `open_token_exists`). (6) audit `order.taken_over` (object_type `order`, object_id X, actor role at the centre, reason null; before `{owner_id, state}`, after `{owner_id, state, kind, visit_id, token_no}`). (7) `{ok:true, noop:false, orderId, kind, state, visitId, tokenNo, ownerId}`. Grants as start.
- `public.tv_board(text)` — create or replace, same signature and return columns; body:
  ```sql
  select v.token_no, o.kind, o.state, o.queued_at, o.state_changed_at
    from public.centers c join public.visits v on v.center_id = c.id join public.orders o on o.visit_id = v.id
   where c.slug = p_center_slug and c.is_active
     and v.service_day = private.service_day(c.timezone, pg_catalog.now())
     and v.status <> 'cancelled'
     and o.state in ('queued', 'preparing', 'ready')
   order by (o.state <> 'ready'), o.kind, o.queued_at, v.token_no
   limit 200
  ```
  ACL restated exactly as 06 M1 (`revoke … from public, authenticated; grant … to anon, service_role`). It no longer reads `platform_settings`.
- **new D-24 helper** `private.queue_staff_names() returns table (user_id uuid, display_name text)`, `language sql stable security definer set search_path = '' rows 20`:
  ```sql
  select p.id, p.display_name from public.profiles p
   where p.id in (select ra.user_id from public.role_assignments ra
                   where ra.revoked_at is null and ra.role in ('staff', 'center_admin')
                     and ra.center_id = any (array(select private.my_center_ids('{staff,center_admin}'))))
  ```
  Revoke EXECUTE from public, anon, authenticated; grant authenticated, service_role (runs as the caller inside the security_invoker view; answers only for the caller's staff centres; `my_center_ids` carries `session_live` and the pending-PIN gate, D-34).
- `private.queue_visit_extras`, `queue_cancel_visit`, `queue_refund_visit`, `member_complete_tea`, `member_check_in`, `queue_create_guest_visit`, `day_close_visit`, `close_stale_visits`, `credit_ledger_*` triggers: **unchanged**.

**Part 6 — view `staff_queue`** (create or replace with `security_invoker = true` restated; 07-B text + **10's appended columns [rebase]**, then the 12 appended):
```sql
create or replace view public.staff_queue with (security_invoker = true) as
with n as (select * from private.queue_staff_names())
select <07-B's 24 columns and 10's, unchanged and in order>,
       t.ready_at as tea_ready_at, t.served_at as tea_served_at,
       case when t.state in ('preparing','ready') then t.owner_id end as tea_owner_id,
       case when t.state in ('preparing','ready') then tn.display_name end as tea_owner_name,
       coalesce(t.state in ('preparing','ready') and t.owner_id = (select auth.uid()), false) as tea_is_mine,
       case when t.state in ('preparing','ready') then t.owner_since end as tea_owner_since,
       s.ready_at as shake_ready_at, s.served_at as shake_served_at,
       case when s.state in ('preparing','ready') then s.owner_id end as shake_owner_id,
       case when s.state in ('preparing','ready') then sn.display_name end as shake_owner_name,
       coalesce(s.state in ('preparing','ready') and s.owner_id = (select auth.uid()), false) as shake_is_mine,
       case when s.state in ('preparing','ready') then s.owner_since end as shake_owner_since
  from <07-B from-list unchanged>
  left join n tn on tn.user_id = t.owner_id
  left join n sn on sn.user_id = s.owner_id
 where <07-B where-clause unchanged>;
```
Grants restated (revoke all from anon, authenticated, service_role; grant select to authenticated, service_role). `staff_unserved_visits`, `my_visits`, `console_audit_events`: unchanged (their state columns carry `ready` as a value).

### Lock order (11; added to architecture.md Credits lock-order list)
`start`, `step` (`queue_advance_order`), `takeover`: idempotency key → membership `FOR UPDATE` (member visit only) → centre `FOR SHARE` → visit `FOR UPDATE` → orders `FOR UPDATE` (tea, shake) → [unique-index wait only against a concurrent transaction of the **same** actor]. The FIFO and open-order reads take no lock. No new advisory class (D-5 below).

### Reconciliation part 8 (`reconcile11`, nightly, dev, read-only, after part 7; one gate line per sub-part)
- **8a** owners with > 1 order in `preparing`/`ready` = 0.
- **8b** orders in `preparing`/`ready` without owner = 0 (CHECK backstop).
- **8c FIFO:** for every order o started by 11 (its `order.advanced` row with `after.state = 'preparing'` has key `owner_id`), count orders p of the same centre, kind and visit service day with `(p.queued_at, p_token) < (o.queued_at, o_token)`, `p.queued_at <= o.preparing_at - interval '2 seconds'` (an enqueue still committing is not yet in the queue; Risk 3) and p still `queued` at `o.preparing_at` (`coalesce(p.preparing_at, p.cancelled_at, 'infinity') > o.preparing_at`) = 0.
- **8d** every `order.advanced` row with `after.state = 'served'` and key `owner_id` names an order with `preparing_at <= ready_at <= served_at`.
- **8e** every `order.taken_over` row: `before.owner_id`, `after.owner_id` non-null and different, `after.state ∈ {preparing, ready}`.
- **Part 3 change:** the consistent-shape check accepts `ready` exactly as `visit_state_check` (AC-5).

### Grants summary (11)
New: `queue_start_order`, `queue_take_over_order` (service_role); `private.queue_staff_names()` (authenticated, service_role). Changed bodies keep ACLs (restated). No table, policy, sequence or column-grant change; anon set unchanged.

### Down scripts (dev/staging only; one-way once an environment holds 11 data, 05 F1)
- **M2.down** `down/<ts2>_queue_workflow.down.sql`: guard — `if exists (select 1 from orders where ready_at is not null) or exists (select 1 from audit_events where action in ('order.taken_over') or (action = 'order.advanced' and after ? 'owner_id'))` → 55000 `M2 down refused: 11 data exists (one-way; fix forward)`. Then: drop `queue_start_order`, `queue_take_over_order`, `private.queue_staff_names`; `staff_queue` → 07-B/10 text **[rebase]**; `tv_board` → 05 body + 06 ACL; `queue_advance_order`, `close_visit`, `visit_state_check`, `orders_before_update` → 05 bodies; `orders_before_insert` → 10 body **[rebase]**; drop index `orders_one_open_per_owner`, constraints `orders_owner_shape`, `orders_ready_time`; `orders_preparing_time`, `orders_shape` → previous text; drop the three columns. Never deletes a row.
- **M1.down**: `select 1;` with the D-63 comment (the value stays unused; the restored `orders_shape` refuses it, fail closed).
- Emergency stop on an environment with data (no down): a migration revoking EXECUTE on `queue_start_order` from service_role stops all new work while cancel and day close still drain the queue.

## Existing code affected
**11-A (database, functions, domain, nightly, compat clients):**
- `supabase/migrations/<ts1>_…`, `<ts2>_…` + two downs (new).
- `supabase/functions/queue-action/index.ts` — actions `start`/`step`/`takeover` → `queue_start_order` / `queue_advance_order` / `queue_take_over_order`; `advance` removed; STATUS map + `not_next`, `open_token_exists`, `not_owner`, `owner_changed` (409); header comment.
- `packages/domain/src/queue.ts` (+ `supabase/functions/_shared/queue.ts` via `scripts/sync-domain.sh`), `packages/domain/src/checkin.ts` (`ORDER_STATES` + `ready`), `packages/domain/src/orderLabels.ts` (member and staff labels for `ready`; designer copy), `packages/domain/src/index.ts` exports.
- `scripts/seed-volume.*` only if the T10 fixture needs seed support (expected: no).
- Compat clients (keep main and the nightly green between 11-A and 11-B, D-1 below): `apps/mobile/src/lib/useQueueAction.ts`, `apps/mobile/src/lib/queue.ts`, `apps/mobile/src/lib/useStaffQueue.ts` (new columns), `apps/mobile/src/components/queue/QueueOrderCard.tsx` (Mark ready / Mark served), `QueueScreen.tsx` (tea tab states incl. `ready`), `apps/mobile/src/components/VisitStatusScreen.tsx` / `src/lib/visits.ts` (ready label); `apps/web/lib/tv-labels.ts` (`ready` label), `apps/web/lib/tv-board-logic.ts` (no served rows; ready first), `apps/web/lib/queue-monitor-query.ts`, `queue-monitor-logic.ts`, the live route (`ready` counted as open), `apps/web/lib/audit-copy.ts` (`order.advanced` → ready, `order.taken_over`).
**11-B (UX, no migration):** `apps/mobile/src/components/queue/*` (filters My queue/All, FIFO gating + "Finish token 012 first", Post-serve list replacing `WaitingForTeaCard`'s served-tea role, Take over sheet, taken-over notice), `apps/mobile/src/lib/useStaffQueue.ts`/`queue.ts` (derived lists via `fifoFirst`, `isOpenOrderState`), member status polish, `apps/web/lib/daily-counts-query.ts` + page (prep and collection waits, O-7 (a)), `apps/web/lib/platform-settings.ts`, settings form + `apps/web/app/console/actions.ts` (form drops the linger field; the action sends the stored value), TV header rebase with 09, `docs/test-data.md`.
**Unchanged on purpose:** `member-checkin`, `console-admin` (the `platform.settings` body keeps `tvServedLingerS`), `staff_unserved_visits`, `my_visits`, every ledger function and trigger.

### Existing tests expected to change (owner rules once at the spec gate; the tester's sweep is authoritative and may add rows; none is weakened)
| # | Test | Why | Kind |
|---|---|---|---|
| T-1 | `supabase/tests/0033_queue_states.test.sql` (edge table, timestamps, owner-free updates) | new edges incl. `ready`; same-state takeover update allowed; owner rules | exact table extended |
| T-2 | `0024_visits_orders.test.sql` (`orders_shape` states, constraint set) | `ready` in shape; 2 new CHECKs, 1 index | exact set +n |
| T-3 | `scripts/tests/volume-timing.test.sh` + `scripts/tests/seed-volume-guard.test.ts` (T10/T16 fixture `t10|150|50|25`, T11 target, T12 body, reconcile05 part 3, new `reconcile11` step and stubs) | one-open rule makes the 05 fixture impossible; `advance` gone | ruled (NFR) |
| T-4 | `0035_queue_functions.test.sql`, `supabase/tests/functions/queue-action.test.ts`, `functions/test-utils/queue.ts`, `functions/admin-sql-concurrency.test.ts` (advance edges, `advance` body, races) | `queued→preparing` moves to `start`; preparing→served becomes preparing→ready→served; owner rule | intended behaviour change |
| T-5 | `0036_visit_end.test.sql`, `0049_guest_functions.test.sql`, `0050_characterization_07b.test.sql`, `0032_characterization_05.test.sql`, `0042_characterization_07.test.sql` (paths that advance orders via `queue_advance_order`; audit action literal set) | fixtures advance through the new path; `order.taken_over` added to the audit action set | fixture/literal |
| T-6 | `0038_reads_05.test.sql` (staff_queue exactly 24 columns), `functions/queue-visibility.test.ts` | 36 columns | exact list +12 |
| T-7 | `0040_tv_anon_06.test.sql`, `0039_platform_settings.test.sql` (served linger cases) | no served rows; linger has no effect | intended (O-1 (a)) |
| T-8 | `0009_grants_02`, `0028_grants_04`, `0037_grants_05` (private EXECUTE set for authenticated; definer list; signatures) | + `queue_staff_names`, + 2 definers | exact set +n |
| T-9 | `supabase/tests/migrations/05_down.test.sh`, `06_down`, `07_down`, `07b_down` (+ `regression-wiring.test.sh` step/cron counts) | 11 downs run first; + `11_down` step | additive/stricter |
| T-10 | `packages/domain/src/queue.test.ts` (`STAFF_NEXT_STATE`, `QUEUE_ACTIONS`, `STAFF_QUEUE_COLUMNS`, validation), `checkin.test.ts` (`ORDER_STATES`), `orderLabels.test.ts` | new values | exact lists changed |
| T-11 | `apps/web/lib/tv-labels.test.ts`, `tv-board-logic.test.ts`, `e2e/tv-board.spec.ts`, `e2e/tv-real.spec.ts`, `e2e/tv-visibility.spec.ts` | `ready` label; no served rows / linger | intended |
| T-12 | `apps/web/lib/queue-monitor-logic.test.ts`, `queue-monitor-query.test.ts`, `queue-live-route.test.ts`, `e2e/queue-monitor*.spec.ts`, `daily-counts.test.ts`, `e2e/daily-counts.spec.ts` | `ready` accepted (counts shape gains `ready`) | intended |
| T-13 | `apps/web/lib/audit-copy.test.ts` (+ its actions fixture), `e2e/audit-log.spec.ts` | `order.taken_over`, ready label | additive |
| T-14 | [B] `settings-form.test.ts`, `platform-settings.test.ts`, `console-actions-settings.test.ts`, `e2e/console-settings.spec.ts` | linger field hidden | intended |
| T-15 | `apps/mobile/src/components/queue/QueueOrderCard.test.tsx`, `QueueScreen.test.tsx`, `WaitingForTeaCard.test.tsx`, `src/lib/queue.test.ts`, `useQueueAction.test.ts`, `useStaffQueue.test.ts`, `VisitStatusScreen.test.tsx`, `visits.test.ts` | actions, states, lists | intended |
| T-16 | Maestro `staff-queue.yaml`, `staff-counter-switch.yaml`, `staff-cancel-refund.yaml`, `staff-guest.yaml`, `staff-guest-cancel.yaml`, `member-done-tea.yaml` | extra Ready step; filters | intended |
**Pins that must stay green by design:** trigger functions on visits/orders stay exactly 6 (no new trigger function); anon definer set `{tv_board, tv_settings}`; no sequence; `staff_unserved_visits` columns; `close_stale_visits` `prosrc` (unchanged); `credit_ledger` triggers; `queue_cancel_visit`/`queue_refund_visit` signatures; `errorCopy-unchanged.test.ts` (new contexts only).

## Backward compatibility & data migration
- **Old app JS (pre-11, before its EAS Update):** `advance` → 400 `invalid_request` → the existing "couldn't confirm" card; it cannot bypass FIFO or ownership (P-5). Its `staff_queue` select names columns explicitly, so the appended columns do not break it; it does not render `ready` rows correctly (they drop out of its lists). Member status of an old app shows its unknown-state fallback for `ready`. Cancel/refund/guest keep working.
- **Window between `db push` and the function deploy:** the old `queue-action` still sends `queue_advance_order(…,'queued')` → `invalid_transition` (fail closed); an old `advance` from `preparing` would move an owned order to `ready` (owner only) — accepted (minutes; dev/staging fixtures; prod has no data).
- **Deploy order per environment (one `deploy.yml` run):** `db push` (M1, M2) → `queue-action` (`--no-verify-jwt`) → web (TV, console) → EAS Update (staff + member JS). Before `db push` on dev/staging: no order in `preparing` without a start audit row and no person with two (normally true; else drain: serve/cancel, or wait for the day close) — AC-24.
- **TVs already open:** keep their old JS until reloaded and show `ready` as "Ask at the counter"; the release checklist reloads the TV after the web deploy.
- **Data:** dev/staging hold fixtures only; R1-era `served_at` meant "made", so R1 rows are not comparable for waits (O-7). Prod holds no orders: backfill empty. No real member data anywhere (owner).
- **Rollback:** downs only on an environment without 11 data; otherwise fix forward or the emergency stop above.

## API / interfaces
### `queue-action` (POST; auth, rate limit, body limit, hashing unchanged)
| action | body (exact keys) | SQL | stored codes after the claim |
|---|---|---|---|
| `start` | `idempotencyKey, orderId` | `queue_start_order` | ok, noop, center_inactive, visit_not_active, state_changed, open_token_exists, not_next |
| `step` | `idempotencyKey, orderId, expectedState` ∈ `preparing`\|`ready`\|`served` | `queue_advance_order` | ok, noop, center_inactive, visit_not_active, state_changed, not_owner |
| `takeover` | `idempotencyKey, orderId, expectedOwnerId` (uuid) | `queue_take_over_order` | ok, noop, center_inactive, visit_not_active, state_changed, owner_changed, open_token_exists |
| `tea_done`, `cancel`, `refund`, `guest` | unchanged | unchanged | unchanged |
`advance` → 400 `invalid_request`. `step` with `queued`/`locked`/`completed`/`cancelled` → 400 `invalid_transition` (domain); shake `served` → `invalid_transition` from SQL (not stored).
**New error codes (409):** `not_next {tokenNo}` · `open_token_exists {tokenNo, kind, orderId, centerId}` · `not_owner {tokenNo}` · `owner_changed {tokenNo, currentState}`. Success bodies gain `ownerId` (start/step/takeover).

### `@wp/domain` (`queue.ts` is import-free and copied verbatim to `_shared`)
- `QueueOrderState` / `ORDER_STATE_VALUES` / `checkin.ts ORDER_STATES`: `['locked','queued','preparing','ready','served','completed','cancelled']`.
- `STAFF_NEXT_STATE = { tea: { queued:'preparing', preparing:'ready', ready:'served', served:'completed' }, shake: { queued:'preparing', preparing:'ready', ready:'served' } }`.
- `QUEUE_ACTIONS = ['start','step','takeover','tea_done','cancel','refund','guest']`; `QueueRequest` variants per the table; `QueueRequestError` unchanged.
- `OPEN_ORDER_STATES = ['preparing','ready']`, `isOpenOrderState(s)`; `queueActionFor(state)` → `'start'` for `queued`, `'step'` for `preparing|ready|served`, else null; `fifoFirst(rows)` → the row with the smallest `(queuedAt, tokenNo)` among `queued` rows (client hint only; SQL decides).
- `STAFF_QUEUE_COLUMNS` + the 12 names (AC-19) after 10's **[rebase]**.
- `SERVED_LINGER_DEFAULT_S` kept (the console still validates the stored value), comment "unused by the TV from 11".
### Console
- Live route `/console/queue/live` body: open lists accept `state: 'queued'|'preparing'|'ready'`; counts `{queued, preparing, ready}` per kind (route and client change in one deploy). Daily counts: `orders` select adds `ready_at`.
- Audit copy: `order.advanced` with `after.state = 'ready'` → designer copy; `order.taken_over` → designer copy (category `visit`, existing `order` mapping).
### TV
`tv_board` contract unchanged except values: `state ∈ {queued, preparing, ready}`; client maps `ready` → "Ready, Collect!!".

## UX flows & screens
(designer: see ux.md)

## Test strategy
(tester, after merge)

## Proposed architecture changes (applied only when 11 holds the architecture lock, after the spec gate)
- **Core entities → Order:** "state + per-state timestamps `preparing_at`, `ready_at` (11), `served_at`, `completed_at`, `cancelled_at`, D-58; owner `owner_id`/`owner_since` while preparing or ready (11, D-68)".
- **Permission matrix:** row "Queue actions at their center" unchanged; footnote: "pick-up (Start), Ready and Served by the token's owner; takeover and staff Tea done by any staff/centre admin of the centre; one open token per person (D-68)".
- **Cross-cutting → Order states (replace the first sentences):** "Order states: tea `queued → preparing → ready → served → completed`; shake `locked → queued → preparing → ready → served` (11). Served = handed over. Completed is set by the member (Done with tea, from served only) or by staff (Tea done, from the Post-serve list). The shake unlocks only when tea is completed. Visit completes when the shake is served. Edges (enforced by trigger; anything else, the same state included, is refused, except the takeover update): tea `queued→preparing→ready→served→completed`, `queued|preparing|ready→cancelled`; shake `locked→queued→preparing→ready→served`, `locked|queued|preparing|ready→cancelled`." Add: "**Ownership (D-68):** Start preparing is the pick-up: only `queue_start_order` moves `queued→preparing`, only for the FIFO-first queued order of its centre and kind on the current service day (`queued_at`, token), and sets the owner; one open (`preparing`/`ready`) order per person across centres and kinds (unique index `orders_one_open_per_owner`); Ready and Served by the owner only; takeover by any staff/centre admin of the centre with no open order (compare-and-set on the owner, `order.taken_over` audit row); cancel and day close free the owner; the last owner stays on the row as history." Visit end: "open orders (locked/queued/preparing/ready) cancelled".
- **Credits → lock order:** add "11 start/step/takeover: idempotency key → membership (member visit) → center `FOR SHARE` → visit → orders (tea, shake); FIFO and open-order reads take no lock; no new advisory class".
- **TV rule (replace):** "rows = open orders (queued/preparing/ready) of the current service day, ready first, ≤ 200; served rows never (11, O-1 (a)); `platform_settings.tv_served_linger_s` is kept but unused."
- **Database grants:** D-24 helpers add (11) `queue_staff_names()` (set-returning; staff names of people with an active staff/centre_admin role at the caller's staff centres; `staff_queue` joins it once per query).
- **Release policy 2 (b):** T10/T16 fixture (30 preparing + 20 ready with synthetic owners, 25 completed), T11 = `queue_start_order`, T12 body `step`; reconciliation part 8 (8a–8e) and part 3 with `ready`.
- **Release policy 3:** (c) from 11: real-phone check of Start / Ready / Served / Tea done / takeover tap counts; TV reload after the web deploy; real-TV check of "Ready, Collect!!" and served rows leaving; tripwire (O-3 (a)): median Ready→Served > 60 s at peak on staging → owner rules again; peak-wait split prep/collection (O-7 (a)). Prod smoke: + anon `rpc/queue_start_order`, `rpc/queue_take_over_order` → refused (4xx), nothing executed.
- **Decision log (new):** **D-68** (number provisional: 09 and 12 may take D-68/D-69 first; renumber on application) Queue workflow (11): `ready` state; owner per order (no FK), one open order per person by unique partial index; FIFO start in `queue_start_order`; owner-only Ready/Served in `queue_advance_order`; audited takeover in `queue_take_over_order`; Post-serve = served teas read from `staff_queue`; owner names via D-24 `queue_staff_names()`; `queue-action` `start`/`step`/`takeover`, `advance` removed so old clients fail closed; TV without served rows. Reason: owner demo feedback 4–6 (21 Dec) and intent decisions. Rejected: FIFO and ownership in the app only (bypassable; principle 3/4); an `order_owners` table (a second write per transition, still needs the index); an advisory FIFO lock in the check-in debit path (D-5 (b)).
- **Amendments:** **D-04** "… staff mark Served (= handed over, after Ready, 11); staff complete the tea from the Post-serve list". **D-56** "`staff_queue` gains ready/served times and owner id, name (via `queue_staff_names`), is-mine and since per order (11)". **D-57** "ownership changes reach other phones by the same polling; the previous owner sees the takeover at its next poll". **D-58** "+ `ready_at` (11); the owner and `owner_since` are set only at start or takeover, `owner_since` by trigger". **D-59** "`tv_served_linger_s` unused from 11 (column kept; the Settings form no longer shows it; the action body keeps it)". **D-60** "`tv_board` returns queued/preparing/ready, no served rows (11)".

## Risks
1. **Ready rows block the board and the staff member (O-1, O-3).** Forgotten Ready rows fill the TV's 6 rows per column and keep their owner from starting the next token. Controls: ready-first order + overflow count, All view shows Ready age, cancel frees, staging tripwire (median Ready→Served > 60 s). Owner accepted "staff must tap Served".
2. **Migration on data (AC-24).** M2 aborts if dev/staging hold an unattributed or doubled `preparing` order; the deploy is retried after draining. Prod: empty.
3. **FIFO and in-flight enqueues.** A check-in, guest create or tea completion that started before a Start but commits after it can carry an earlier `queued_at`; the order was not yet visible, so no one skipped it, but a naive audit would flag it. Reconciliation 8c tolerates 2 s; a longer transaction (not expected; T7 ≈ ms) would show as a false positive to investigate, not a product failure.
4. **Stuck owner.** An owner whose role is revoked or whose centre is deactivated keeps an open order and so cannot start elsewhere; a colleague takes over (active centre) or cancel/day close frees it. An inactive centre's open orders are freed only by the 15-min day close of the next service day.
5. **Old clients during rollout** fail closed ("couldn't confirm") until their EAS Update applies; the TV shows "Ask at the counter" for ready rows until reloaded.
6. **Polling cost.** `staff_queue` payload +≈ 40 %; T14 (1 s, single-shot) already failed twice on hosted latency (1077, 1012 ms) before 11; a wider row raises that risk. Mitigation if T14 breaches: drop `*_owner_since`/`*_served_at` from the app's select list (the view keeps them).
7. **Test churn.** ≈ 16 groups of existing tests change (table above); each is an intended behaviour change, ruled once by the owner. A missed pin shows as a red CI, not a silent pass.
8. **Rebase on 10 and 12.** `orders_shape`, `orders_before_insert` and `staff_queue` must start from 10's text; 12 adds no overlap expected (roles/console). Mis-rebasing would drop ice data: the builder copies 10's bodies verbatim and the pgTAP exact-text pins catch a drift.
9. **Owner id visible to the member** of the order (table-level SELECT under the own-row policy). A staff UUID only; no name. Accepted unless the owner prefers a column revoke (more grant churn).
10. **Size.** 11-A touches 5 SQL bodies, 2 new definers, a helper, a view, `tv_board`, the edge function, domain, the nightly and ≈ 16 test groups; migrations are never batched (CLAUDE.md), so 11-A is ≈ 6 single loops.

## Out of scope
Queue priority/reorder/skip beyond strict FIFO; un-pick (`preparing→queued`) or Ready → Preparing undo; any staff Serving someone else's Ready token without takeover; counters configuration; Realtime, push or sound on Ready; per-staff performance reports; offline actions; console serve/takeover (D-56: actions stay on Android); an automatic Ready timeout; per-centre linger; iOS.

## Milestones (proposed)
- **11-A (database + functions + domain + nightly + compat clients), ≈ 5 working days (range 4–6):** M1, M2 (parts 1–6 in ≥ 3 single loops: columns/backfill/constraints/triggers; functions; view/tv_board/helper), downs + down test, `queue-action`, domain + sync, nightly (T10/T11/T12/T16, reconcile11), ruled test edits T-1..T-13, T-15/T-16 compat edits, compat client changes so that main, dev and the nightly stay green with the new states (Start/Mark ready/Mark served on the existing card, TV `ready`, console parse). One cold E2E APK build.
- **11-B (UX, no migration), ≈ 4 working days (range 3–5):** My queue / All filters, FIFO gating and "Finish token 012 first", Post-serve list, takeover sheet and notice, member Ready label polish, TV ready-first order and 09 header rebase, console waits split and Settings linger removal, Maestro tap counts, staging checklist rows. Starts when 11-A is on main.

## Owner decisions for the spec gate (recommendation first)
1. **D-1 Milestone split.** (a) 11-A carries minimal compat client changes so main and the nightly stay green [rec]; (b) pure layer split, accepting red Android/TV e2e on main until 11-B (~4 days); (c) one PR (> 1 week, one big review).
2. **D-2 `queue-action` contract.** (a) new `start`/`step`/`takeover`, `advance` removed (old apps fail closed) [rec]; (b) keep `advance` with a new required key.
3. **D-3 SQL shape.** (a) keep `queue_advance_order` (name, signature, grants) as the step function + 2 new definers [rec: fewer grant/signature pins move]; (b) 3 new functions and drop `queue_advance_order`.
4. **D-4 Owner storage.** (a) `owner_id` (no FK) + `owner_since` on `orders`, kept as history after Served, exposed only while open [rec]; (b) a separate `order_owners` table.
5. **D-5 FIFO serialisation.** (a) no new lock; FIFO read under the 05 row locks; reconciliation 2 s tolerance [rec]; (b) advisory class 11 per (centre, kind) in start and every enqueue writer (check-in, guest, tea completion): exact, but adds a lock to the debit path.
6. **D-6 Migration with open orders (dev/staging).** (a) backfill owners from the start audit row, fail closed otherwise, drain if needed [rec]; (b) require zero `preparing` orders at `db push`.
7. **D-7 Owner name source (O-5 (a)).** (a) profile display name via new D-24 helper `queue_staff_names()` (moves the "no new private helper" pins, T-8) [rec]; (b) extend `queue_visit_extras` (return-type change forces view drops).
8. **D-8 Timing gates.** (a) T11 → `queue_start_order`, T10/T16 fixture 30 preparing + 20 ready with synthetic owners + 25 completed, T12 body `step`, no new T-number [rec]; (b) also add T18 for takeover.
9. **D-9 Linger retirement.** (a) Settings form hides the field; `platform.settings` body unchanged (form sends the stored value) [rec]; (b) remove it from the action body too (edge + more tests).
10. **D-10 Cross-centre open token in the app.** (a) the app knows its open token from the active centre's read; one at another centre surfaces only as the server's `open_token_exists` with its token [rec]; (b) an extra read of the user's open token across centres each poll.
11. **D-11 Owner id visible to the member's own order row.** (a) accept (UUID only) [rec]; (b) column-level revoke on `orders.owner_id` for authenticated (grant churn on a ledger-family table).
12. **D-12 Existing tests.** Approve the T-1..T-16 groups as intended changes (the tester's sweep finalises the rows; none weakened).

## Handoff
Architect, 21 Dec 2026. Read: CLAUDE.md, product.md, architecture.md, roadmap (+ `roadmap/r1-1-plan`), intent.md, migrations 0606/1001/1002/1003/1101/1102/1202/1501/1502, `queue-action`, `@wp/domain` queue, console monitor/counts, TV labels/logic, nightly timing header. Produced: this spec (technical sections, draft). State: no plan.md for 11 yet (planner); no lock held; designer writes ux.md, tester writes Test strategy after the spec gate. Assumptions: 10 changes `orders_shape`/`orders_before_insert`/`staff_queue` only by appending [Likely]; Supabase CLI applies each migration file in its own transaction, so M1's value is committed before M2 [Likely; D-63 relied on it]; prod holds no orders [Certain per owner]; dev/staging hold few or no `preparing` orders at deploy [Likely]. Next: owner spec gate on D-1..D-12; designer ux.md; planner plan.md after the gate.
