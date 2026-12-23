# Spec: Queue workflow — Ready, Collect!!, Post-serve queue, token pick-up
Status: **approved (owner, 21 Dec 2026 18:59 IST, all recommendations: decisions 1–12 (a), designer Q1–Q8 (a): Post-serve = third bottom tab; existing-test changes E-1..E-17 approved as intended; tester §9 C-1..C-8 to architect/designer rulings; C-9 hosted cleanup approved by owner 22 Dec 12:18)** · Intent: `intent.md` (approved, owner 21 Dec 18:45 IST) · Release: R1.1 · Locks: none held. Schema lock order 09 → 10 → 12 → **11**; architecture lock 09 → 12 → **11**. Until 11 holds both locks this file is docs only: no migration file, no architecture.md edit (the changes are listed under "Proposed architecture changes").
Facts re-read on `feat/11-queue-workflow` at bbe3ca4 (= main 950c1da + intent). Line references are to that tree; 10 (shake ice) and 12 (platform admins) merge first and may move them. Every place that must be re-based on 10's or 12's text is marked **[rebase]**.

## User stories & acceptance criteria
Stories (from the intent): as counter staff I pick the oldest new token with one tap and nobody else works on it; I mark it Ready, then Served when the member collects it; I see my tokens and the new ones, and can look at everyone's and take over a stuck token. As a member I see "Ready, Collect!!" and collect my drink; I still tap Done with tea. As the TV I show Waiting / Preparing / Ready, Collect!! and drop a token once it is served.
ACs are Given/When/Then; [A] = 11-A, [B] = 11-B. UX-ACs (copy, layout, TalkBack, tap counts on screen) belong to the designer (ux.md); the ACs below fix behaviour and contracts.

**States and transitions (database)**
- **AC-1 [A]** Given any order, when its state is updated, then only these edges succeed: tea `queued→preparing→ready→served→completed`, `queued|preparing|ready→cancelled`; shake `locked→queued→preparing→ready→served`, `locked|queued|preparing|ready→cancelled`; plus the takeover update (same state `preparing` or `ready`, owner changes from one person to another). Anything else, the same state without an owner change included, fails with 23514 `orders: invalid transition`.
- **AC-2 [A]** Given an order entering `ready`, then `ready_at` = the transaction time, set by the trigger only; a supplied value is overwritten; once set it never changes (D-58 pattern). `preparing_at`, `served_at`, `completed_at`, `cancelled_at`, `queued_at` keep their 05 rules.
- **AC-3 [A]** Given an order, then: `locked`/`queued` ⇒ no owner; `preparing`/`ready` ⇒ an owner and `owner_since`; the owner is set only by `queued→preparing` (start) or the takeover update; any other update that changes `owner_id` fails with 23514 `orders: owner changes only at start or takeover`; `owner_since` is set by the trigger (= transaction time) whenever the owner is set or changes and is otherwise kept. After `served`, `completed` or `cancelled` the last owner stays on the row as history and is no longer exposed as an owner (AC-17).
- **AC-4 [A]** Given person P owns an order in `preparing` or `ready` (any centre, any kind), when any write gives P a second such order, then it fails (unique partial index `orders_one_open_per_owner`, 23505); through `queue-action` it is 409 `open_token_exists {tokenNo, kind, orderId, centerId, centerName}` of the order P already holds (stored; `centerName` = `centers.name` of that order, the caller's own token, so no oracle; the five keys are null only on the race path where the other open order is not yet visible).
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
- **AC-13 [A]** Given a tea in `served` on an active visit, when any staff or centre admin of the centre sends `step` with `expectedState` `served`, then tea → `completed` and the shake → `queued` (`queued_at` = unlock time), one `order.advanced` row (`shake_unlocked` true); no owner rule applies; staff Tea done always uses `step`, `tea_done` stays member-only (C-5). `step` on a shake with `expectedState` `served` → 400 `invalid_transition` (SQL; not stored).
- **AC-14 [A]** `step` with `expectedState` `queued` → 400 `invalid_transition` before any SQL call (domain validation); a direct SQL call → `invalid_transition` (not stored). The only way out of `queued` is `start`.
- **AC-15 [A]** Member Done with tea (`tea_done`, `member_complete_tea`) is unchanged: from `served` only (O-6 (a)); from `ready` → 409 `state_changed {currentState:'ready'}`.

**Takeover (decision 4, O-2 (a))**
- **AC-16 [A]** Given X in `preparing` or `ready` owned by O, and caller C (staff/centre admin of the centre) with no open order, when C sends `takeover {orderId, expectedOwnerId: O}`, then owner → C, `owner_since` = now, state and `state_changed_at` unchanged, exactly one `order.taken_over` audit row (before `{owner_id: O, state}`, after `{owner_id: C, state, kind, visit_id, token_no}`; ids only, no names, no reason); 200 `{ok, noop:false, orderId, kind, state, visitId, tokenNo, ownerId: C}`. Refusals: owner is no longer O → 409 `owner_changed {tokenNo, currentState}`; X not in `preparing`/`ready` → 409 `state_changed`; C already owns X → 200 `noop:true`; C owns another open order → 409 `open_token_exists`; plus `forbidden`, `not_found`, `visit_not_active`, `center_inactive` as 05. All stored after the claim except shape/authZ/not_found.
- **AC-17 [A]** Given a takeover races the owner's Ready, then the visit row lock serialises them: either (i) takeover first → the owner's `step` gets `not_owner`, or (ii) Ready first → the takeover succeeds on the `ready` order (owner still O). Never two owners, never an owner lost.

**Cancel, refund, day close (O-4 (a))**
- **AC-18 [A]** Given an active visit with an order in `ready` (or owned `preparing`), when any staff/centre admin of the centre cancels it (with or without refund), or the day close runs (lazy or job), then every open order (`locked`, `queued`, `preparing`, `ready`) → `cancelled`, a `served`/`completed` tea is kept, the owner is freed (the index no longer counts it), and refund rules are D-55/D-63/D-65 unchanged (a cancelled ready shake of a member visit is refundable). Served orders stay non-cancellable.

**Reads**
- **AC-19 [A]** `staff_queue` keeps its 24 columns (plus any 10 appends **[rebase]**) in order and appends 14: `tea_preparing_at, tea_ready_at, tea_served_at, tea_owner_id, tea_owner_name, tea_is_mine, tea_owner_since, shake_preparing_at, shake_ready_at, shake_served_at, shake_owner_id, shake_owner_name, shake_is_mine, shake_owner_since` (`*_preparing_at` = start time, unchanged by a takeover; it orders "Being made", C-2). `*_owner_id`, `*_owner_since`, `*_owner_name` are non-null only while that order is `preparing`/`ready`; `*_is_mine` = open and owner = caller (never null). `*_owner_name` = the owner's profile display name if the owner holds an active staff/centre_admin role at one of the caller's staff centres, else null (the app shows a neutral label). Isolation unchanged: staff of centre B read no row of A; members, platform admins without a centre role, dead sessions and pending-PIN users read 0 rows; anon 401/42501.
- **AC-20 [A]** `private.queue_staff_names()` returns only `(user_id, display_name)` of people with an active (unrevoked) staff/centre_admin role at a caller's active staff centre; a member, a dead session or a pending PIN gets 0 rows; it never returns phone or member data.
- **AC-21 [A]** `tv_board(slug)`: same signature, columns and anon grant (D-60); rows = orders of the current service day of an active centre on non-cancelled visits with state `queued`, `preparing` or `ready` only; **no `served` row ever** (linger retired, O-1 (a)); `ready` rows first, then kind, `queued_at`, token; ≤ 200; unknown/inactive slug → 0 rows; changing `platform_settings.tv_served_linger_s` changes nothing.

**API**
- **AC-22 [A]** `queue-action` accepts exactly `start {idempotencyKey, orderId}`, `step {idempotencyKey, orderId, expectedState}`, `takeover {idempotencyKey, orderId, expectedOwnerId}`, `tea_done`, `cancel`, `refund`, `guest` (unchanged shapes). `advance` (a pre-11 client) → 400 `invalid_request` before any SQL call (P-5: old clients fail closed). New codes map: `not_next`, `open_token_exists`, `not_owner`, `owner_changed` → 409. Auth, 120/60 s, 4 KB, hashing, no CORS and log rules unchanged.
- **AC-23 [A]** Idempotency: a replay with the same key and body returns the stored response; the same key with another body → 409 `idempotency_conflict`; refusals before the claim are not stored (as 05).

**Data migration, downs, grants, reconciliation, timing**
- **AC-24 [A]** Given an environment with orders in `preparing` (dev/staging), when M2 runs, then each gets `owner_id` = the actor of its latest `order.advanced` audit row with `after.state = 'preparing'` and `owner_since` = its `preparing_at`; if any `preparing` order has no such row, or one person would own two, M2 aborts with 55000 and a fixed message and changes nothing (fail closed, never guessed). Afterwards every trigger on `orders` is enabled.
- **AC-25 [A]** M2.down refuses (55000) once any order has `ready_at` or `owner_id` set by an 11 write (fix forward); on a fresh stack it restores the 05/07-B bodies verbatim. M1.down is a documented no-op (enum values cannot be dropped).
- **AC-26 [A]** Grants: `queue_start_order`, `queue_take_over_order` EXECUTE service_role only; `queue_advance_order` keeps its grants; `queue_staff_names()` EXECUTE authenticated + service_role (D-24); the anon EXECUTE set stays exactly `{tv_board, tv_center, tv_settings}` (09); no new sequence, table, policy or column grant.
- **AC-27 [A]** Nightly reconciliation part 8 (dev, read-only) reports 0 for 8a–8e (see Data model → Reconciliation); part 3 accepts `ready`.
- **AC-28 [A]** Nightly T10, T11 (retargeted to `queue_start_order`), T12, T14, T16 within their 05/06 limits on the volume seed (NFR).
- **AC-29 [A]** Prod smoke: anon `rpc/queue_start_order` and `rpc/queue_take_over_order` → refused (4xx: 401/403/404, 42501 or PGRST202), nothing executed.

**Clients**
- **AC-30 [A compat, B full]** TV: `ready` → "Ready, Collect!!" (owner text, verbatim) for both kinds; Waiting / Preparing unchanged; [B] overflow (6 rows per column, per kind): "+{r} more ready" counts hidden `ready` rows and "+{w} more waiting" counts hidden `queued` **and** `preparing` rows (C-6; 11-A keeps the 06 rule, which counts hidden queued + preparing and has no ready part); a Ready row appears and a Served row disappears within poll interval + 1 s (p95, 06 method).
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
  - **T14** unchanged procedure; the select list is `STAFF_QUEUE_COLUMNS` (36 names: 22 after 10 + 14; view 39 columns), so the payload grows ≈ 45 %; limit 1 s. Risk 6.
  - **T16** same 150-visit fixture as T10 (now with 20 `ready` rows); `t16|150`; ≤ 50 ms as anon.
  - **T15** unchanged (tv_board request identical).
  - No T18: takeover has the same lock and write shape as `step` (C-1 precedent).
- **Concurrency:** every new path takes the 05 lock order (Data model → Lock order); no new advisory-lock class; the FIFO read takes no lock; the one-open rule is the unique index (a concurrent second open order waits on the first transaction's index entry, then 23505 → `open_token_exists`). No path waits on a centre row after a membership lock beyond 05's `FOR SHARE`.
- **Live updates (D-57):** unchanged polling; target commit → visible ≤ interval + 1 s for Ready appearing and Served disappearing on the TV and for ownership changes on staff phones.
- **Taps (product metric):** Start, Ready, Served, Tea done = 1 tap each; takeover 2 (with confirm). Staff taps per visit: 6 with member Done with tea, 7 with staff Tea done (owner accepted).
- **Privacy:** TV unchanged (token, kind, state; no names). Staff see colleagues' display names only through the D-24 helper (O-5 (a)). Audit rows carry owner ids, never names (D-23). Edge logs: codes only (D-32).
- **Egress:** `staff_queue` rows ≈ +45 % bytes per poll (dev/staging free 5 GB/month); the owner's egress check at the staging gate covers it.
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
set constraints public.orders_state_consistent immediate;        -- fire the queued checks now (55006 rule, below)
set constraints public.orders_state_consistent deferred;         -- back to the declared mode for the rest of the file
alter table public.orders enable trigger orders_before_update;
```
The audit lookup uses `audit_events_object (object_type, object_id)`. Prod holds no orders (smoke only), so the backfill is empty there.

**Pending trigger events (architect ruling A3, 23 Dec):** the UPDATE queues one deferred `orders_state_consistent` event per backfilled row (05 M1: `after update … deferrable initially deferred`, `private.visit_state_check()`). Postgres refuses every `ALTER TABLE` and `CREATE INDEX` on a table with pending trigger events in the same transaction (55006 `cannot ALTER TABLE "orders" because it has pending trigger events`), so without the two `set constraints` lines the `enable trigger` and every Part 3 statement on `orders` (drop/add constraint, `orders_one_open_per_owner`) would abort `db push` on any environment holding a `preparing` order (dev/staging), while fresh stacks (0 rows updated) pass. Setting the constraint `immediate` runs the queued checks at that point (they pass: states are unchanged and each visit passed the same check when its last change committed; a failure is 23514 `visits: state mismatch` and aborts the whole file, fail closed); `deferred` then restores the declared mode (SET CONSTRAINTS is transaction-scoped, nothing persists). The two lines sit directly after the UPDATE and before the first later DDL on `orders`; no later part of M2 writes rows of `orders` or `visits`, so no other pending event can arise in M2 (the other deferred constraint triggers, `visits_complete`, `credit_ledger_refund_complete`, `credit_ledger_adjustment_complete`, fire on INSERT only; M2.down writes no rows before its DDL). Rejected: (b1) re-enabling `orders_before_update` before the UPDATE (the 05/10 trigger refuses the same-state update, 23514); (b2) also disabling `orders_state_consistent` during the backfill (a disabled trigger queues nothing, but it drops a free consistency check and adds a second disable/enable pair to get right); (b3) moving Part 3 before Part 2 (`orders_owner_shape`, landed at A5, refuses a `preparing` row without an owner, so it must follow the backfill, and the `enable trigger` itself still follows the UPDATE); `set constraints all` (would also touch unrelated deferred triggers; the named form is exact).

**Part 3 — constraints and index:**
- `orders_shape` dropped and re-added from **10's text [rebase]** with `'ready'` added to both state lists (tea: `queued, preparing, ready, served, completed, cancelled`; shake: `locked, queued, preparing, ready, served, cancelled`); everything else in 10's text verbatim.
- `orders_preparing_time` → `check (state not in ('preparing', 'ready', 'served', 'completed') or preparing_at is not null)`.
- new `orders_ready_time check (state <> 'ready' or ready_at is not null)` (served/completed rows of R1 have no `ready_at`; the "post-11 served ⇒ ready_at" rule is reconciliation 8d, not a CHECK).
- new `orders_owner_shape check (coalesce(case when state in ('locked', 'queued') then owner_id is null and owner_since is null when state in ('preparing', 'ready') then owner_id is not null and owner_since is not null else (owner_id is null) = (owner_since is null) end, false))`.
- `create unique index orders_one_open_per_owner on public.orders (owner_id) where state in ('preparing', 'ready');` (the M1 value is committed).
No other index: the FIFO read uses `orders_center_queue (center_id, kind, state, queued_at)`.

**Part 4 — trigger functions (create or replace; same names, triggers unchanged, EXECUTE revoked from public, anon, authenticated, service_role restated; no new trigger function, so the 0037 "exactly 6" pin holds):**
- `private.orders_before_insert()` — **10's body [rebase]** verbatim plus `new.ready_at := null; new.owner_id := null; new.owner_since := null;` beside the other timestamp nulls.
- `private.orders_before_update()` — **10's** body (05 body + ice identity tuples; AR-7 F-3) with: (1) identity list unchanged (`ready_at`, `owner_id`, `owner_since` are free columns; message unchanged); (2) edge table:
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
  (0) shape → `invalid_request`; (1) replay; (2) `pin_change_required`; (3) order (no lock) → `not_found`; centre ∉ `user_center_ids(p_actor,'{staff,center_admin}')` → `forbidden` (not stored); (4) claim; (5) locks: membership `FOR UPDATE` (member visit; a guest visit has none) → centre `FOR SHARE` → visit `FOR UPDATE` → orders of the visit `FOR UPDATE` (tea, shake); re-read X's state and owner. Stored codes in this order: `center_inactive`; `visit_not_active {visitStatus, endReason}`; X `preparing` and owner = p_actor → `ok, noop:true`; X ≠ `queued` → `state_changed {currentState, tokenNo, visitStatus}`; caller's open order (`select … where owner_id = p_actor and state in ('preparing','ready') limit 1`) → `open_token_exists {tokenNo, kind, orderId, centerId, centerName}` (centre name joined from `centers`); FIFO-first ≠ X → `not_next {tokenNo}` where FIFO-first =
  ```sql
  select o.id, v.token_no from public.orders o join public.visits v on v.id = o.visit_id
   where o.center_id = X.center_id and o.kind = X.kind and o.state = 'queued'
     and v.service_day = private.service_day(<centre timezone>, now())
   order by o.queued_at, v.token_no, o.id limit 1
  ```
  then `update orders set state = 'preparing', owner_id = p_actor where id = X` inside `begin … exception when unique_violation` → re-read the caller's open order → `open_token_exists` (the five keys null if not yet visible) (stored). (6) audit `order.advanced` (actor role at the centre; before `{state:'queued'}`, after `{state:'preparing', kind, visit_id, token_no, owner_id, shake_unlocked:false, visit_completed:false}`). (7) `{ok:true, noop:false, orderId, kind, state:'preparing', visitId, visitStatus, tokenNo, teaState, shakeState, ownerId}`. Revoke EXECUTE from public, anon, authenticated; grant service_role.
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

**Part 6 — view `staff_queue`** (create or replace with `security_invoker = true` restated; 07-B text + **10's appended columns [rebase]**, then the 14 appended):
```sql
create or replace view public.staff_queue with (security_invoker = true) as
with n as (select * from private.queue_staff_names())
select <07-B's 24 columns and 10's, unchanged and in order>,
       t.preparing_at as tea_preparing_at, t.ready_at as tea_ready_at, t.served_at as tea_served_at,
       case when t.state in ('preparing','ready') then t.owner_id end as tea_owner_id,
       case when t.state in ('preparing','ready') then tn.display_name end as tea_owner_name,
       coalesce(t.state in ('preparing','ready') and t.owner_id = (select auth.uid()), false) as tea_is_mine,
       case when t.state in ('preparing','ready') then t.owner_since end as tea_owner_since,
       s.preparing_at as shake_preparing_at, s.ready_at as shake_ready_at, s.served_at as shake_served_at,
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
New: `queue_start_order`, `queue_take_over_order` (service_role); `private.queue_staff_names()` (authenticated, service_role). Changed bodies keep ACLs (restated). No table, policy, sequence or column-grant change; anon set unchanged (`{tv_board, tv_center, tv_settings}`).

### Down scripts (dev/staging only; one-way once an environment holds 11 data, 05 F1)
- **M2.down** `down/<ts2>_queue_workflow.down.sql`: guard — `if exists (select 1 from orders where ready_at is not null) or exists (select 1 from audit_events where action in ('order.taken_over') or (action = 'order.advanced' and after ? 'owner_id'))` → 55000 `M2 down refused: 11 data exists (one-way; fix forward)`. Then: drop `queue_start_order`, `queue_take_over_order`, `private.queue_staff_names`; `staff_queue` → 07-B/10 text **[rebase]**; `tv_board` → 05 body + 06 ACL; `queue_advance_order`, `close_visit`, `visit_state_check` → 05 bodies; `orders_before_update` → **10's** body (AR-7 F-3); `orders_before_insert` → 10 body **[rebase]**; drop index `orders_one_open_per_owner`, constraints `orders_owner_shape`, `orders_ready_time`; `orders_preparing_time`, `orders_shape` → previous text; drop the three columns. Never deletes a row.
- **M1.down**: `select 1;` with the D-63 comment (the value stays unused; the restored `orders_shape` refuses it, fail closed).
- Emergency stop on an environment with data (no down): a migration revoking EXECUTE on `queue_start_order` from service_role stops all new work while cancel and day close still drain the queue.

## Existing code affected
**11-A (database, functions, domain, nightly, compat clients):**
- `supabase/migrations/<ts1>_…`, `<ts2>_…` + two downs (new).
- `supabase/functions/queue-action/index.ts` — actions `start`/`step`/`takeover` → `queue_start_order` / `queue_advance_order` / `queue_take_over_order`; `advance` removed; STATUS map + `not_next`, `open_token_exists`, `not_owner`, `owner_changed` (409); header comment.
- `packages/domain/src/queue.ts` (+ `supabase/functions/_shared/queue.ts` via `scripts/sync-domain.sh`), `packages/domain/src/checkin.ts` (`ORDER_STATES` + `ready`), `packages/domain/src/orderLabels.ts` (member and staff labels for `ready`; designer copy), `packages/domain/src/index.ts` exports.
- `scripts/seed-volume.*` only if the T10 fixture needs seed support (expected: no).
- Compat clients (keep main and the nightly green between 11-A and 11-B, D-1 below): `apps/mobile/src/lib/useQueueAction.ts`, `apps/mobile/src/lib/queue.ts`, `apps/mobile/src/lib/useStaffQueue.ts` (new columns), `apps/mobile/src/components/queue/QueueOrderCard.tsx` (Mark ready / Mark served), `QueueScreen.tsx` (tea tab states incl. `ready`), `apps/mobile/src/components/VisitStatusScreen.tsx` / `src/lib/visits.ts` (ready label); `apps/web/lib/tv-labels.ts` (`ready` label), `apps/web/lib/tv-board-logic.ts` (no served rows; ready first), `apps/web/lib/queue-monitor-query.ts`, `queue-monitor-logic.ts`, the live route (`ready` counted as open), `apps/web/lib/audit-copy.ts` (`order.advanced` → ready, `order.taken_over`).
Also in 11-A (C-8): `packages/domain/src/errorCopy.ts` (the four new codes, the C-3 strings), `apps/mobile/src/components/ActiveVisitRow.tsx` only if its state text needs `ready` (its test regex gains "Ready, Collect!!").
**11-B (UX, no migration):** `apps/mobile/src/components/queue/*` (incl. `CounterTabBar.tsx` 3 tabs, `CancelSheet.tsx` ready consequence, new `PostServeCard.tsx` replacing `WaitingForTeaCard.tsx`) (filters My queue/All, FIFO gating + "Finish token 012 first", Post-serve list replacing `WaitingForTeaCard`'s served-tea role, Take over sheet, taken-over notice), `apps/mobile/src/lib/useStaffQueue.ts`/`queue.ts` (derived lists via `fifoFirst`, `isOpenOrderState`), member status polish, `apps/web/lib/daily-counts-query.ts` + page (prep and collection waits, O-7 (a)), `apps/web/lib/platform-settings.ts`, settings form + `apps/web/app/console/actions.ts` (form drops the linger field; the action sends the stored value), TV header rebase with 09, `docs/test-data.md`.
**Unchanged on purpose:** `member-checkin`, `console-admin` (the `platform.settings` body keeps `tvServedLingerS`), `staff_unserved_visits`, `my_visits`, every ledger function and trigger.

### Existing tests expected to change (owner rules once at the spec gate; none is weakened)
**Superseded by Test strategy §6 E-1..E-17 (authoritative, owner-approved 21 Dec 18:59).** It adds to the table below (C-8): `0055_grants_08b` l.75 (private EXECUTE set), `0034_refund_backstop`, `0043_adjustment_backstop`, `0044_admin_adjust_credits`, `0045_credit_back_07`, `0030_isolation_05` (walks), `CounterTabBar.test.tsx`, `CancelSheet.test.tsx`, `ActiveVisitRow.test.tsx`, `apps/web/lib/ops-pages.test.ts`, `apps/web/e2e/test-utils/ops.ts`, `scripts/tests/maestro-taps.test.sh`, `scripts/tests/regression-wiring.test.sh`, `0049` AC-B5, `08b_down`. Per C-3, E-11/E-12/E-13/E-16 edit each string once: the 11-A strings above in 11-A, the rest in 11-B.
| # | Test | Why | Kind |
|---|---|---|---|
| T-1 | `supabase/tests/0033_queue_states.test.sql` (edge table, timestamps, owner-free updates) | new edges incl. `ready`; same-state takeover update allowed; owner rules | exact table extended |
| T-2 | `0024_visits_orders.test.sql` (`orders_shape` states, constraint set) | `ready` in shape; 2 new CHECKs, 1 index | exact set +n |
| T-3 | `scripts/tests/volume-timing.test.sh` + `scripts/tests/seed-volume-guard.test.ts` (T10/T16 fixture `t10|150|50|25`, T11 target, T12 body, reconcile05 part 3, new `reconcile11` step and stubs) | one-open rule makes the 05 fixture impossible; `advance` gone | ruled (NFR) |
| T-4 | `0035_queue_functions.test.sql`, `supabase/tests/functions/queue-action.test.ts`, `functions/test-utils/queue.ts`, `functions/admin-sql-concurrency.test.ts` (advance edges, `advance` body, races) | `queued→preparing` moves to `start`; preparing→served becomes preparing→ready→served; owner rule | intended behaviour change |
| T-5 | `0036_visit_end.test.sql`, `0049_guest_functions.test.sql`, `0050_characterization_07b.test.sql`, `0032_characterization_05.test.sql`, `0042_characterization_07.test.sql` (paths that advance orders via `queue_advance_order`; audit action literal set) | fixtures advance through the new path; `order.taken_over` added to the audit action set | fixture/literal |
| T-6 | `0038_reads_05.test.sql` (staff_queue exactly 24 columns), `functions/queue-visibility.test.ts` | 38 columns | exact list +14 |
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
**Pins that must stay green by design:** trigger functions on visits/orders stay exactly 6 (no new trigger function); anon definer set `{tv_board, tv_center, tv_settings}`; no sequence; `staff_unserved_visits` columns; `close_stale_visits` `prosrc` (unchanged); `credit_ledger` triggers; `queue_cancel_visit`/`queue_refund_visit` signatures; `errorCopy-unchanged.test.ts` (new contexts only).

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
**New error codes (409):** `not_next {tokenNo}` · `open_token_exists {tokenNo, kind, orderId, centerId, centerName}` · `not_owner {tokenNo}` · `owner_changed {tokenNo, currentState}`. Success bodies gain `ownerId` (start/step/takeover).

### `@wp/domain` (`queue.ts` is import-free and copied verbatim to `_shared`)
- `QueueOrderState` / `ORDER_STATE_VALUES` / `checkin.ts ORDER_STATES`: `['locked','queued','preparing','ready','served','completed','cancelled']`.
- `STAFF_NEXT_STATE = { tea: { queued:'preparing', preparing:'ready', ready:'served', served:'completed' }, shake: { queued:'preparing', preparing:'ready', ready:'served' } }`.
- `QUEUE_ACTIONS = ['start','step','takeover','tea_done','cancel','refund','guest']`; `QueueRequest` variants per the table; `QueueRequestError` unchanged.
- `OPEN_ORDER_STATES = ['preparing','ready']`, `isOpenOrderState(s)`; `queueActionFor(state)` → `'start'` for `queued`, `'step'` for `preparing|ready|served`, else null; `fifoFirst(rows)` → the row with the smallest `(queuedAt, tokenNo)` among `queued` rows (client hint only; SQL decides).
- `STAFF_QUEUE_COLUMNS` + the 14 names (AC-19) after 10's **[rebase]**.
- `SERVED_LINGER_DEFAULT_S` kept (the console still validates the stored value), comment "unused by the TV from 11".
### Console
- Live route `/console/queue/live` body: open lists accept `state: 'queued'|'preparing'|'ready'`; counts `{queued, preparing, ready}` per kind (route and client change in one deploy). Daily counts: `orders` select adds `ready_at`.
- Audit copy: `order.advanced` with `after.state = 'ready'` → designer copy; `order.taken_over` → designer copy (category `visit`, existing `order` mapping).
### 11-A compatibility strings (C-3; exact; the tests pin these once)
Rule: a string 11-A must show for something **new** (the `ready` state, the new refusal codes) takes its **final** ux.md wording in 11-A; every existing string stays as it is until 11-B. 11-A gating: a card shows Start only on `queued`, Mark ready / Mark served only when `*_is_mine` (others' open tokens show no primary; no filters, no Post-serve tab, no takeover UI until 11-B).
| Where | 11-A string(s) | Stays until 11-B |
|---|---|---|
| staff pill + glyph, `preparing` | Preparing · ◐ (unchanged) | — |
| staff primary on own `preparing` | Mark ready / Marking ready… / ✓ Ready | — |
| staff pill + glyph, `ready` | Ready · ● | — |
| staff primary on own `ready` | Mark served / Marking served… / ✓ Served (existing strings, new state) | — |
| staff pill `queued`, served-tea pill and glyph, tab/heading labels, Waiting-for-tea card | — | "In queue", "Served, drinking" with ●, "orders", Waiting for tea (05/07-B text) |
| refusal `not_next` | Token {oldest} is older. Start it first. | — |
| refusal `open_token_exists`, same centre | Finish token {mine} first. | — |
| refusal `open_token_exists`, other centre (`centerName` present) | Finish your token at {center} first. | — |
| refusal `open_token_exists`, keys null (race) | Finish your open token first. (new fallback, C-4) | — |
| refusal `not_owner` | Token {token} was taken over by {name}. / … by another staff member. (name from the re-read) | — |
| `state_changed` on Start, owner ≠ me | Already started by {name}. (name from the re-read; else the 05 "Already updated on another phone. Now: {pill}.") | — |
| member `ready` | Ready, Collect!! · ● · "Collect your tea at the tea counter." / "Collect your shake at the shake counter."; a11y "Ready, collect" | tea `served` label ("Enjoy your tea" is 11-B) |
| TV `ready` | Ready, Collect!! (both kinds; the `tv-served` style renamed `ready`) | ready-first in the tea column comes from the server order; overflow split is 11-B |
| console monitor (must show `ready` in 11-A, so final now) | State "● Ready"; count line "{n} open · {q} new · {p} preparing · {r} ready" / "0 open"; announcement "Updated. Tea counter {n} open, shake counter {m} open."; "○ New" for queued | daily counts "Made and collected" (11-B) |
| console audit (mechanical, from the 05 pattern) | `order.advanced` to ready → action "Marked ready", detail "{Tea\|Shake} · token {t} · Preparing → Ready" (state pills, 05 pattern); `order.taken_over` → action "Took over", detail "{Tea\|Shake} · token {t} · {state}" | — |

### TV
`tv_board` contract unchanged except values: `state ∈ {queued, preparing, ready}`; client maps `ready` → "Ready, Collect!!".

## UX flows & screens
(designer: see ux.md)

## Test strategy
Tester, 21 Dec 2026 (draft for the spec gate; written before any test file exists). The rules for every 11 test:
- Data per `docs/test-data.md`: fixtures `+91 90000 0xxxx` are read only; every check-in uses a pool member (`+91 90000 6xxxx–9xxxx`, never deleted). Second and third staff are pool staff ("E2E Tmp … Staff n", same range). Writes go to throwaway centres `e2e-tmp-<runId>-<n>`; hosted reusable centres only where 05 already uses one (`e2e-queue-n`). No real names or phones.
- Smoke tests stay read-only. Nothing in this list writes to prod; every write case is local or hosted dev only.
- DB, functions and e2e run in CI (D-08). Vitest and jest-expo run locally before each push.
- File numbers `00NN` are the first free pgTAP numbers after 09/10/12 **[rebase]**. Assigned (AR-2, fast track): 0063 `order_owner`, 0064 `queue_start_takeover`, 0065 `grants_11`, 0066 `isolation_11` (after 12's 0061–0062).
- Milestone: A = 11-A, B = 11-B. "Smoke" = prod-smoke-safe (read-only, anon or token-less, nothing executed).

### 1. AC → test map
| AC | Type → file | Ms | Smoke |
|---|---|---|---|
| AC-1 edges + takeover same-state update; 23514 otherwise | pgTAP `0033_queue_states` (edge table over 7 states × both kinds; existing-test row E-1) + new `0056_order_owner.test.sql` (same-state with/without owner change, owner→null, null→owner on a non-start edge) | A | no |
| AC-2 `ready_at` by trigger, supplied value overwritten, never changes | pgTAP 0063 (D-58 pattern copied from 0033 l.288–342) | A | no |
| AC-3 owner shape, set only at start/takeover, `owner_since` by trigger, kept as history | pgTAP 0063 (`orders_owner_shape` every state; `owner required`; `owner changes only at start or takeover`; history after served/cancelled) | A | no |
| AC-4 one open per owner (index, 23505; `open_token_exists` body) | pgTAP 0063 (index definition and partial predicate; second open order 23505, also across centres and kinds) + 0064 (function body) + Deno `queue-workflow.test.ts` (409 body over HTTP) | A | no |
| AC-5 `visit_state_check` with `ready` | pgTAP 0033 (extended consistency matrix: E-1) | A | no |
| AC-6 start = FIFO-first, owner, one audit row, response shape | pgTAP new `0057_queue_start_takeover.test.sql` + Deno `queue-workflow.test.ts` | A | no |
| AC-7 `not_next` (stored); other kind, other centre and an earlier service day do not block; guests share the queue | pgTAP 0064 (earlier service day: timezone trick on a throwaway centre, as 05 AC-14) + Deno (stored replay) | A | no |
| AC-8 open token → `open_token_exists` | pgTAP 0064 + Deno | A | no |
| AC-9 two staff start one token at once | Deno local race (§2 R-1) | A | no |
| AC-10 one person, two phones, tea and shake at once | Deno local race (§2 R-2) | A | no |
| AC-11 start noop for the owner; `state_changed` for another person | pgTAP 0064 + Deno | A | no |
| AC-12 owner-only Ready/Served; served shake completes the visit; served tea leaves the shake locked; `not_owner` stored | pgTAP 0064 + `0035_queue_functions` (E-4) + Deno | A | no |
| AC-13 staff Tea done by anyone (even with an open token); shake `served` → `invalid_transition` not stored | pgTAP 0035/0064 + Deno | A | no |
| AC-14 `step queued` → 400 before SQL; direct SQL → `invalid_transition` | Vitest `packages/domain/src/queue.test.ts` (validation) + Deno (no idempotency row, no SQL call) + pgTAP 0064 | A | no |
| AC-15 member `tea_done` from `ready` → `state_changed {ready}`; from `served` unchanged | pgTAP 0064 + Deno `queue-action.test.ts` (AC-8 case extended) | A | no |
| AC-16 takeover success, audit shape, every refusal, stored or not | pgTAP 0064 + Deno `queue-workflow.test.ts` | A | no |
| AC-17 takeover ∥ owner's Ready | Deno local race (§2 R-3) | A | no |
| AC-18 cancel/refund/day close cover `ready` and free the owner; ready shake refundable; served stays non-cancellable; guest unchanged | pgTAP `0036_visit_end` (E-5) + 0064 (owner freed: the same person can start again) + `0049_guest_functions` (guest ready → cancelled) | A | no |
| AC-19 `staff_queue` 24(+10) + 14 columns, null rules, `is_mine`, names, isolation | pgTAP `0038_reads_05` (E-6) + new `0059_isolation_11.test.sql` (centre B staff, member, platform admin without a centre role, dead session, pending PIN → 0 rows; owner name null when the owner's role is revoked or at another centre) + Deno `queue-visibility.test.ts` (38 names over PostgREST) | A | partly: anon REST `staff_queue` → 401/42501 is already a smoke row (unchanged) |
| AC-20 `queue_staff_names()` scope | pgTAP 0066 (active role only; revoked → absent; another centre → absent; member/dead session/pending PIN → 0 rows; result type exactly `(user_id uuid, display_name text)`) | A | no |
| AC-21 `tv_board` open rows only, ready first, linger has no effect, ≤ 200, unknown slug → 0 | pgTAP `0038` part 3 + `0040_tv_anon_06` (E-7) + 0064 (linger set to 600 and to 0 → same rows) | A | `@smoke` unknown slug → `[]` (existing, unchanged) |
| AC-22 `queue-action` action set, `advance` → 400 before SQL, new 409 codes | Deno `queue-workflow.test.ts` + `queue-action.test.ts` (E-4) + Vitest domain | A | `@smoke` token-less POST → 401 (existing, unchanged) |
| AC-23 idempotency replay / conflict / unstored refusals for start, step, takeover | Deno `queue-workflow.test.ts` (same key ×5 concurrently → identical bodies, one audit row) | A | no |
| AC-24 M2 backfill; refuse cases; triggers enabled after | migration test `supabase/tests/migrations/11_down.test.sh` (§3) | A | no |
| AC-25 M2.down guard; fresh-stack restore; M1.down no-op | `11_down.test.sh` (§3) | A | no |
| AC-26 grants | new pgTAP `0058_grants_11.test.sql` + exact-set lines E-8 | A | no |
| AC-27 reconciliation part 8, part 3 with `ready` | `scripts/tests/volume-timing.test.sh` (static wiring) + Deno local proof of the SQL (§4) | A | no (dev only) |
| AC-28 T10/T11/T12/T14/T16 | nightly; `volume-timing.test.sh` + `seed-volume-guard.test.ts` pin the new fixtures and bodies (§4) | A | no (dev only) |
| AC-29 anon `rpc/queue_start_order`, `rpc/queue_take_over_order` refused, nothing executed | Playwright `apps/web/e2e/smoke.spec.ts` `@smoke` (07-B T-B9 pattern; refused 401/403/404, 42501 or PGRST202) | A | **yes** |
| AC-30 TV `ready` label; Served row disappears | Vitest `tv-labels.test.ts`, `tv-board-logic.test.ts`; Playwright `tv-board.spec.ts` (mocked rows); timing p95 = staging stopwatch (06 method, manual) | A compat (label) / B (ready-first per column, overflow) | `@smoke` `/tv/<slug>` read-only (existing) |
| AC-31 Android staff | jest-expo `QueueScreen`, `QueueOrderCard`, new `QueueFilter`, `TakeOverSheet`, `PostServeCard`, `ElsewhereLine` tests; `useQueueAction.test.ts` (sends `start`/`step`/`takeover`, never `advance`); Maestro (§5) | A compat / B | no |
| AC-32 member Ready label; Done with tea only when served | jest-expo `VisitStatusScreen.test.tsx`, `visits.test.ts`; Vitest `orderLabels.test.ts`; Maestro `member-done-tea.yaml` | A compat / B | no |
| AC-33 console accepts `ready`; waits split; linger field gone | Vitest `queue-monitor-logic`, `queue-monitor-query`, `queue-live-route`, `daily-counts`, `ops-pages`, `settings-form`, `platform-settings`, `console-actions-settings`; Playwright `queue-monitor*.spec.ts`, `daily-counts.spec.ts`, `console-settings.spec.ts` | A compat (parse) / B | no |
| AC-34 no native change; one cold E2E APK | CI `mobile-native-unchanged` (existing) + the android-e2e job log line `E2E APK: built` once, then `cache hit` | A, B | no |

| UX-AC | Type → file | Ms |
|---|---|---|
| UX-AC-1, -2 | jest-expo `QueueScreen.test.tsx` (doubles) + Maestro `staff-fifo.yaml` (new) | B |
| UX-AC-3 arming (fake timers; a press inside 800 ms sends nothing) | jest-expo `QueueScreen.test.tsx` | B |
| UX-AC-4 6 staff state taps, member Done with tea | Maestro `member-done-tea.yaml` (E-16) + `scripts/tests/maestro-taps.test.sh` (static count) | B |
| UX-AC-5 7 staff state taps, staff Tea done from Post-serve | Maestro `staff-queue.yaml` (E-16) + `maestro-taps.test.sh` | B |
| UX-AC-6 elsewhere line, Go to Shake | jest-expo + Maestro `staff-queue.yaml` (holds the shake while it looks at Tea) | B |
| UX-AC-7, -8 colleague card, takeover sheet, 2 taps | jest-expo `TakeOverSheet.test.tsx`, `QueueScreen.test.tsx` + Maestro `staff-takeover.yaml` (new; colleague by script, §5) | B |
| UX-AC-9 takeover disabled; refusal copy | jest-expo | B |
| UX-AC-10 taken-over notice (sticky until the next tap); stale Mark served → line | jest-expo (two reads) + Maestro `staff-takeover.yaml` (script takes over the UI user's token) | B |
| UX-AC-11 two phones start together → "Already started by {name}." | jest-expo (double answers `state_changed`, re-read names the owner) + Maestro `staff-fifo.yaml` (script starts first; true simultaneity is carried by Deno R-1) | B |
| UX-AC-12 FIFO refusal copy + re-read | jest-expo | B |
| UX-AC-13 Post-serve tab, guest hint, empty copy, Tea done while holding a token | jest-expo `PostServeCard.test.tsx`, `QueueScreen.test.tsx` + Maestro `staff-queue.yaml`, `staff-guest.yaml` | B |
| UX-AC-14 cancel from every card; ready consequence; colleague's notice | jest-expo `CancelSheet.test.tsx` (additive), `QueueScreen.test.tsx` + Maestro `staff-cancel-refund.yaml` | B |
| UX-AC-15 member labels | jest-expo `VisitStatusScreen.test.tsx` + Vitest `orderLabels.test.ts` | B (labels A compat) |
| UX-AC-16, -17 TV | Vitest `tv-board-logic.test.ts`, `tv-labels.test.ts` + Playwright `tv-board.spec.ts` (mocked) | B |
| UX-AC-18 console | Playwright `queue-monitor-states.spec.ts` (mocked live route), `daily-counts.spec.ts` (real ready order at a throwaway centre) | B |
| UX-AC-19 offline | jest-expo `QueueScreen.test.tsx` + Maestro `offline.yaml` (unchanged flow, still green) | B |
| UX-AC-20 ♿ order, radiogroup, "Ready, collect" | jest-expo (walk `props.children` of the rendered element; `includeHiddenElements: true` for glyphs) + manual TalkBack on staging | B |
| UX-AC-21 ♿ sizes, contrast | jest-expo (style props) + `apps/mobile/src/lib/theme-contrast.test.ts` (new pairs, additive) | B |
| UX-AC-22 ♿ focus vs announce; sheet focus trap and back | jest-expo (AccessibilityInfo mocks; `jest.clearAllMocks()` in `beforeEach`) + manual TalkBack | B |
| UX-AC-23 ♿ 320 dp / 200 % font | jest-expo (no `numberOfLines` on the new texts; wraps) + manual on a real phone (release checklist) | B |
| UX-AC-24 D-51 params | jest-expo `QueueScreen.test.tsx` (params ignored; nothing sent) | B |

Every route test mocks `./lib/useOnline` and `@react-native-community/netinfo`. Every RNTL `unmount()` and `act(async …)` is awaited. Trees are serialised with a cycle-safe replacer.

### 2. Races (Deno, local stack only, `supabase/tests/functions/queue-workflow-concurrency.test.ts`, new)
This file reuses the A10/A16 harness from `admin-sql-concurrency.test.ts`: two direct Postgres sessions, forced interleavings proven by `pg_locks`/`wait_event`, a throwaway centre per scenario, and reconciliation at the end. Each forced case runs 5 times. The "at once" cases run 20 times.
- **R-1 Two staff start the same FIFO-first token.** (a) At once: exactly one 200 and one stored 409 `state_changed {currentState:'preparing'}`, one owner, one `order.advanced` row, 2 idempotency rows. (b) Forced: T1 = start uncommitted (holds the visit/orders lock) and T2 blocks, then T1 commits → T2 `state_changed`.
- **R-2 One person starts tea and shake at once from two sessions** (two visits; tea of V1, shake of V2, both FIFO-first). Exactly one ok and one `open_token_exists` naming the winner. Forced: T1 = start uncommitted, so T2's open-order read sees nothing and T2 waits on the `orders_one_open_per_owner` entry. After T1 commits, T2 gets 23505 → stored `open_token_exists` (tokenNo/kind/orderId/centerId may be null, as the spec allows). Never two open orders.
- **R-2b Across two centres.** The same person is staff at A and B and starts at A and B at once. Same result. Proves P-2.
- **R-3 Takeover ∥ the owner's Ready**, forced both ways. (i) T1 = takeover uncommitted, the owner's `step preparing` blocks, then gets `not_owner`, and the order stays `preparing` owned by the taker. (ii) T1 = Ready uncommitted, takeover blocks, then succeeds on `ready` (owner was O, audit before `{owner_id:O, state:'ready'}`). Each iteration checks that the order has exactly one owner afterwards.
- **R-4 Two staff take over the same token at once.** One ok, one `owner_changed`.
- **R-5 Start ∥ a check-in commit (Risk 3).** T1 = an uncommitted `member_check_in` at the centre, so its tea `queued_at` = t0. Meanwhile a tea completion unlocks a shake with a later `queued_at` (committed). Then start of that shake (or a tea checked in after t0) → succeeds **without waiting** on T1 (`lock_timeout` 2 s, no `wait_event` on T1). After T1 commits within 2 s, reconciliation 8c = 0. A variant holds T1 for 3 s → 8c reports exactly 1, which proves the 8c tolerance and that the check is not vacuous.
- **R-6 Start ∥ staff cancel of the same visit**, forced both ways. Either `visit_not_active` or the order is cancelled and the owner freed (the same staff can start the next token at once).
- **R-7 Start ∥ centre deactivate** (05 A16 pattern) → stored `center_inactive`, 0 writes.
- **R-8 Lock order smoke.** start, step, takeover, tea_done, cancel, a check-in, a guest create and `admin_set_center_active(false)` at one centre at once, 20 iterations → no 40P01.
- **R-9 Same key ×5** for start and for takeover → five identical bodies, one transition, one audit row.

### 3. Migration tests (`supabase/tests/migrations/11_down.test.sh`, new; `db` job; local only)
Uses the 07-B/08-B pattern: `psql -1 -f`, `migration repair`, and catalog fingerprints before and after.
1. **Fresh stack.** Fingerprint F11 (functions, `staff_queue`, `tv_board`, constraints, index, columns). M2.down → catalog equals the F10 fingerprint (`db reset --version 20261222000002`): the 05/07-B/10 bodies verbatim, no `ready_at`/`owner_id`/`owner_since`, no `orders_one_open_per_owner`. M1.down → `select 1`, and the enum still holds `ready`. A direct update to `ready` is then refused by the restored `orders_shape`.
2. **Backfill.** At the post-down catalog: 2 preparing orders started by two different staff through the 05 `queue_advance_order` (real `order.advanced` rows) → re-up M2. Each order gets `owner_id` = the actor of its latest start row and `owner_since` = `preparing_at`. Every trigger on `orders` is enabled (`pg_trigger.tgenabled = 'O'`). Catalog = F11. The re-up must use the deploy apply path (Supabase CLI `migration up`, the whole file in one transaction), never statement-by-statement autocommit `psql`, so this case proves the 55006 pending-events rule (Part 2 ruling): without the `set constraints` lines it fails 55006. The case asserts the re-up exits 0 and its output holds no `55006`/`pending trigger events`.
3. **Refuse, no audit row.** A preparing order whose start row is missing (the order is moved as owner with `orders_before_update` disabled, inside the test only) → re-up fails 55000 with the exact message `M2 refused: a preparing order has no start audit row (drain the queue first)`. Nothing changes: the columns are absent and `migration list` is unchanged.
4. **Refuse, one person holds two.** One staff started two preparing orders (05 allowed it) → 55000 `M2 refused: a person holds more than one preparing order (drain the queue first)`. Nothing changes.
5. **Guard.** After an 11 write (start, or a row with `ready_at`), M2.down → 55000 `M2 down refused: 11 data exists (one-way; fix forward)`, and no row changes (counts and an `orders` checksum match).
6. **Old down tests.** `05_down`, `06_down`, `07_down`, `07b_down` and `08b_down` reset to their own version (their headers say "compared at the last 05 version, so later features' migrations do not break it"). Expected: no edit. If the first red run shows they need 11's downs first, the edit is additive (run `11_down` first) and goes to the owner as E-9.
7. `scripts/tests/regression-wiring.test.sh` gains one additive check: the `db` job runs `11_down.test.sh` and re-disables `wp-*` cron after it (05 A21b).

### 4. Nightly (dev volume; `scripts/tests/volume-timing.test.sh` and `seed-volume-guard.test.ts` pin the script text; the gates themselves run only in the nightly)
- **T10/T16 fixture.** `t10|150|30|20|25`: 30 teas `preparing` and 20 `ready`, each with its own synthetic `owner_id` (`gen_random_uuid()`), plus 25 teas `completed` (shakes queued). All of it is written by direct owner-role updates inside the timed, rolled-back transaction. T16 prints `t16|150`, and its 150-visit build contains ≥ 1 `ready` row. Static checks: the line text, `rollback`, no `commit`, and no write outside the transaction.
- **T11** → `queue_start_order(<FIFO-first queued order at vol-a today>)` by the probe admin. 30 × `begin … set constraints all immediate … rollback`, members 0182–0211. Every call `ok`. Confirm-on-breach unchanged.
- **T12** body `{action:'step', …, expectedState:'preparing'}` with a random `orderId` → 404 `not_found`. The static check also refuses `'advance'` anywhere in the T12 body. T14: the select list = the 36 names of `STAFF_QUEUE_COLUMNS` (read from the domain file, not copied). T15: unchanged.
- **Reconciliation.** Part 3 accepts `ready` (the same states as AC-5). New `reconcile11` step, after part 7, runs 8a–8e with one gate line each, dev only, after `assert-dev-db-url.sh`. Static checks: read-only (no `insert|update|delete|alter|create` outside `pg_temp`), one gate line per sub-part, and the 2 s tolerance literal in 8c.
- **Functional proof of the part 8 SQL** (Deno local, in `queue-workflow-concurrency.test.ts`). The 8a–8e text is copied verbatim (PART56_SQL pattern) and scoped to one throwaway centre. On good data it returns 0 for every sub-part. It returns exactly 1 for each seeded violation:
  - 8c: R-5's 3 s hold, plus an owner-role insert of a fake start row, rolled back.
  - 8d: a served order with `ready_at` null, owner-role with triggers disabled, rolled back.
  - 8e: an `order.taken_over` row with the same `before`/`after` owner.
  - 8a/8b cannot be violated while the index or CHECK holds. They are proven by pgTAP 0063 (the index and CHECK exist) plus 0 on good data.
- The **prod smoke** list gains the AC-29 rows only. Reconciliation and timing never run on staging or prod data writes.

### 5. Maestro (ephemeral CI stack only; `mobile-e2e` label + nightly)
**One emulator = one UI user.** The emulator signs in one staff member (fixture `…00002` E2E Staff). Every "colleague" acts through `scripts/queue.js` over HTTP on localhost as a pool staff member ("E2E Tmp Maestro Staff n", created by `checkin.js create_pool`, staff role at E2E Center by service role). New `queue.js` actions: `staff_create`, `start_as`, `step_as`, `takeover_as`, `drain`. Each new action sits after the localhost guard, with no `console.log` and no response body in thrown messages (maestro-taps cases 5 and 9 extended, additive).
- Signing out and back in on one emulator would work, but it costs ≈ 40 s per switch and never shows two live screens. It is not used.
- True simultaneity (R-1…R-4) is carried by the Deno and pgTAP layers. The UI copy for each refusal is carried by jest-expo doubles.
- **The UX fixture names do not exist at one centre:** fixture "E2E Staff B" (`…00005`) is at E2E Center B. See contradiction C-1.

FIFO and one-open hygiene: every staff flow runs `queue.js drain` in `onFlowStart` and `onFlowComplete`. `drain` cancels, with `refund:false`, every active visit of today at E2E Center (pool members and guests only) and every open order owned by `…00002` or a pool staff member. Without it, a queued order left by an earlier flow makes the flow's own token not FIFO-first. After every Start, flows wait for `enabled: true` on the next primary (arming delay, §0 5) before tapping it.

| Flow | Change | What it proves |
|---|---|---|
| `staff-queue.yaml` (E-16) | 9 taps: tea Start/Ready/Served, Post-serve tab, Tea done, Shake tab, shake Start/Ready/Served; `evalScript` "taps per visit: 7 staff + 2 switch" | UX-AC-5, UX-AC-6 |
| `member-done-tea.yaml` (E-16) | 7 taps: tea ×3, (member `tea_done` by script), Shake tab, shake ×3; "6 staff + 1 switch"; member Ready label read through `queue.js expect_visit` (`TEA: ready`) | UX-AC-4, AC-32 |
| `staff-counter-switch.yaml`, `staff-cancel-refund.yaml`, `staff-guest.yaml`, `staff-guest-cancel.yaml` (E-16) | Mark served → Mark ready + Mark served; `waiting-card-*` → `postserve-card-*`; guest Tea done on Post-serve; cancel taps unchanged (5) | regression + UX-AC-13/-14 |
| `staff-fifo.yaml` (new) | 3 pool check-ins; only the first card has Start; the script starts the first one as Staff n → it leaves My queue; the UI starts the second; the third shows "Finish token … first" | UX-AC-1/-2/-11 (sequential form) |
| `staff-takeover.yaml` (new) | the script's staff starts a token; UI → All → colleague card "With E2E Tmp Maestro Staff n" → Take over → confirm (2 taps) → Mark served; reverse: the UI starts a token, the script takes it over, and the UI shows the sticky notice | UX-AC-7/-8/-10 |
| `checkin.yaml`, `checkin-recovery.yaml` | no edit (member "In queue" unchanged) | — |

`maestro-taps.test.sh` cases 1–3 are E-17 (counts 6→9, 5→7, cancel 5 unchanged). New cases 10–11 pin `staff-fifo` and `staff-takeover` (every tap followed by `extendedWaitUntil`; takeover = exactly 2 taps between its markers).

### 6. Existing tests to change (final list; merges spec T-1..T-16 and ux.md §11; the owner rules once; none is weakened)
Kinds: **V** = value-swap (fixture walk or literal changes, assertion strength unchanged). **B** = behaviour change ruled by an owner decision. **+** = additive (new lines; exact sets grow by exactly the new names).

| # | File (lines as of b7e53f6) | Change | Kind | Ms |
|---|---|---|---|---|
| E-1 | `supabase/tests/0033_queue_states.test.sql`: `t33_allowed`/`t33_path`, the edge loop l.186–198 (states array of 6 → 7; 60 cases → 2 × paths × 7), consistency matrix, `st33` path walks | `ready` edges; `queued→preparing` in the base path sets `owner_id`; plan count recomputed | B (AC-1/AC-5) | A |
| E-2 | `0024_visits_orders.test.sql` l.399–447 (`orders_shape` states, constraint set, direct `preparing` update) | `ready` in shape; +`orders_ready_time`, +`orders_owner_shape`, +index `orders_one_open_per_owner`; the l.443 `preparing` update adds `owner_id` | + / V | A |
| E-3 | `0034_refund_backstop.test.sql` l.124, `0043_adjustment_backstop.test.sql` l.117 (`st` walks through `preparing→served`) | walk `preparing→ready→served`, owner set at start | V | A |
| E-4 | `0035_queue_functions.test.sql` (`queue_advance_order(…,'queued')` cases; l.612–613 direct walk); `supabase/tests/functions/queue-action.test.ts` l.209–369, 440–534, 562–651, 815–855 (`advanceBody`, `{action:'advance'}` transport/shape cases, AC-5 race l.829 "one noop:false + one noop:true"); `functions/test-utils/queue.ts` l.72–73, 242–249 (`advanceBody`, setup walk); `functions/admin-sql-concurrency.test.ts` A16 l.1534–2255 (advance edges and races) | `queued→preparing` → `start`; `preparing→served` → `ready→served`; `{action:'advance'}` shape/transport cases → `step`/`start` bodies (the same refusal under test); the l.829 race: the loser now gets 409 `state_changed` (AC-9, P-5/decision 2); setup walks start in FIFO order with one staff per open order | B (D-2) + V | A |
| E-5 | `0036_visit_end.test.sql` l.138–143, 531–536; `0049_guest_functions.test.sql` (advance walks + AC-B5 l.980–994 "served shake … within the linger"); `0050_characterization_07b.test.sql`; `0032_characterization_05.test.sql`; `0042_characterization_07.test.sql`; `0044_admin_adjust_credits.test.sql`, `0045_credit_back_07.test.sql`, `0030_isolation_05.test.sql` (advance setup calls); audit action literal sets | walks via start/ready/served; `order.taken_over` added to the audit action set; 0049 AC-B5: no served row on the board | V / B (O-1 (a)) / + | A |
| E-6 | `0038_reads_05.test.sql` (staff_queue exactly 24 columns; l.470–479, 669–672 direct walks; part 3 tv_board served-linger rows l.37, 397+); `functions/queue-visibility.test.ts` (column list) | 38 columns (+10's **[rebase]**); walks via `ready`; tv_board: no served row | + / V / B (O-1) | A |
| E-7 | `0040_tv_anon_06.test.sql`, `0039_platform_settings.test.sql` (linger effect cases only; the column, grant and `platform.settings` body stay) | linger has no effect on `tv_board` | B (O-1 (a), D-9 (a)) | A |
| E-8 | private EXECUTE exact set: `0009_grants_02` l.99, `0028_grants_04` l.174, `0037_grants_05` l.216, **`0055_grants_08b` l.75** (missing from spec T-8); definer lists/signatures in 0037 | + `queue_staff_names`; + `queue_start_order`, `queue_take_over_order` (service_role only); anon set stays `{tv_board, tv_center, tv_settings}`; trigger functions stay exactly 6 (0037 l.130) | + | A |
| E-9 | `supabase/tests/migrations/05_down`, `06_down`, `07_down`, `07b_down`, `08b_down` | expected none (version-pinned); additive only if the red run says so | + (conditional) | A |
| E-10 | `scripts/tests/volume-timing.test.sh` (T10/T16 `t10|150|50|25`, T11 target, T12 body, reconcile05 part 3, new reconcile11), `scripts/tests/seed-volume-guard.test.ts` (advance usages), `scripts/tests/regression-wiring.test.sh` (+ `11_down` step; + hosted Deno file `queue-workflow.test.ts`) | §4 | B (D-8 (a)) / + | A |
| E-11 | `packages/domain/src/queue.test.ts` (`STAFF_NEXT_STATE`, `QUEUE_ACTIONS`, `STAFF_QUEUE_COLUMNS`, request validation incl. `advance`), `checkin.test.ts` (`ORDER_STATES`), `orderLabels.test.ts` (tea `served` → "Enjoy your tea", + ready rows, staff pill "In queue" → "New", "Served, drinking" glyph "●" → "✓"), `errorCopy.test.ts` (+ new codes) | new values | B / + | A (lists, codes) · B (labels) |
| E-12 | `apps/web/lib/tv-labels.test.ts`, `tv-board-logic.test.ts` (served labels, tea-only served sort, overflow copy), `e2e/tv-board.spec.ts` (l.465 "UX-AC-11 served linger row" → ready row), `e2e/tv-real.spec.ts`, `e2e/tv-visibility.spec.ts` | `ready` label; no served rows; ready first in both columns; overflow "+r more ready · +w more waiting" | B | A (label) · B |
| E-13 | `apps/web/lib/queue-monitor-logic.test.ts`, `queue-monitor-query.test.ts`, `queue-live-route.test.ts`, `ops-pages.test.ts`, `daily-counts.test.ts`, `e2e/queue-monitor.spec.ts`, `e2e/queue-monitor-states.spec.ts` l.157 ("3 waiting · 2 in queue · 1 preparing"), `e2e/ops-a11y.spec.ts`, `e2e/daily-counts.spec.ts`, `e2e/test-utils/ops.ts` l.427–439 (`advance` helper) | `ready` parsed/counted; count line "{n} open · {q} new · {p} preparing · {r} ready"; announcement "open"; "Made and collected"; the helper uses start/step with one throwaway staff per open order | B / V | A (parse) · B (copy) |
| E-14 | `apps/web/lib/audit-copy.test.ts` (+ actions fixture), `e2e/audit-log.spec.ts` | + `order.taken_over`, ready copy | + | A |
| E-15 | `settings-form.test.ts`, `platform-settings.test.ts`, `console-actions-settings.test.ts`, `ops-pages.test.ts` (settings part, l.918), `e2e/console-settings.spec.ts` | linger field hidden; the action still sends the stored value | B (D-9 (a)) | B |
| E-16 | jest-expo: `QueueOrderCard.test.tsx`, `QueueScreen.test.tsx`, `CounterTabBar.test.tsx` (2 → 3 tabs, "orders" → "tokens"), `WaitingForTeaCard.test.tsx` (→ `PostServeCard`; guest cases move with it; the file is retired only after its cases exist one-for-one in `PostServeCard.test.tsx`, so this is a rename rather than a deletion), `CancelSheet.test.tsx` (+ ready consequence), `src/lib/queue.test.ts`, `useQueueAction.test.ts`, `useStaffQueue.test.ts`, `VisitStatusScreen.test.tsx`, `visits.test.ts`, `ActiveVisitRow.test.tsx` l.53 (regex gains "Ready, Collect!!"; still asserts no label); Maestro `staff-queue`, `staff-counter-switch`, `staff-cancel-refund`, `staff-guest`, `staff-guest-cancel`, `member-done-tea` | §5; states, actions, lists | B / V | A compat · B |
| E-17 | `scripts/tests/maestro-taps.test.sh` cases 1–3 | 6 → 9, 5 → 7 taps; tap targets per §5 | B (decision 6: 3 taps per drink) | B |

**Stay green by design (no edit):** trigger-function count 6 (0037 l.130); anon definer set (0009 l.83, 0055 l.83); no sequence (0013); `staff_unserved_visits` columns; `close_stale_visits` `prosrc`; `credit_ledger` triggers; `queue_cancel_visit`/`queue_refund_visit` signatures; `errorCopy-unchanged.test.ts`; `zz-functions-log.test.ts` (it covers the new codes automatically); `checkin.yaml`/`checkin-recovery.yaml`; prod smoke rows 05–08.

### 7. testIDs the builder adds (tester's list; each on the element whose own text a `{id, text}` selector matches)
| ID | Element | Screen |
|---|---|---|
| `queue-filter-mine`, `queue-filter-all` | segment (radio) Pressable whose label is the segment text | Queue |
| `queue-tab-postserve` | third tab (as `queue-tab-tea`/`-shake`) | Queue |
| `queue-takeover-<kind>-<token>` | "Take over" button on a colleague's card | Queue (All) |
| `takeover-confirm`, `takeover-keep` | sheet primary / secondary buttons | Take over sheet |
| `takeover-title` | sheet title Text | Take over sheet |
| `postserve-card-<token>`, `postserve-action-<token>` | card container / "Tea done" button | Post-serve |
| `queue-owner-<kind>-<token>` | Text "You started this" / "With {name}" / "You took this over" | Queue cards |
| `queue-card-line-<kind>-<token>` | the refusal/info line Text | Queue cards |
| `queue-notice` | notice-slot Text (taken over / no longer in the queue) | Queue |
| `queue-goto-mine` | "Go to Shake/Tea" button | Queue (elsewhere line) |
| `queue-header-clock` | eyebrow Text with date and time | Queue header |
Existing IDs kept: `queue-action-<kind>-<token>`, `queue-card-<kind>-<token>`, `queue-tab-tea`, `queue-tab-shake`, `queue-add-guest`. `waiting-card-<token>` goes with `WaitingForTeaCard`.

### 8. Not testable automatically / manual (release checklist, staging, real phone/TV)
AC-30 timing p95 on the real TV and the TV reload after deploy; intent metric 1 stopwatch; O-3 tripwire (median Ready→Served > 60 s at peak); UX-AC-20/-22/-23 TalkBack and 320 dp/200 % on a real phone; "Ready, Collect!!" fits one line at viewing distance; vibration on Ready (member; jest checks the call only). Old-client fail-closed (P-5) is covered by Deno (`advance` → 400) and needs no device.

### 9. Contradictions and gaps for the spec gate (spec ↔ ux)
- **C-1 Fixture names.** ux UX-AC-7/-8/-10 use "E2E Staff A/B" at one centre, but fixture "E2E Staff B" (`…00005`) is at E2E Center B. Proposal: jest-expo uses any double names; Maestro uses `…00002` plus a pool staff member "E2E Tmp Maestro Staff n". The ux copy examples are unaffected.
- **C-2 "Being made" order by `preparing_at`** (ux §2d). `staff_queue` exposes no `*_preparing_at`, and `owner_since` resets on takeover. Either append `tea_preparing_at`/`shake_preparing_at` (38 columns) or let ux order by `owner_since`. Architect/designer to choose before the tests pin the order.
- **C-3 11-A compat copy is undefined.** AC-30–33 say "[A compat]", but the exact strings that the 11-A tests pin are not fixed: the card pill for `queued` ("In queue" or "New"), the `ready` pill and button labels, the monitor count line before the B copy, and the TV label. Proposal: 11-A uses the final ux strings for anything new ("Mark ready", "Mark served", "Ready", "Ready, Collect!!", "● Ready") and keeps every existing string until B. Otherwise E-11/E-13/E-16 get edited twice.
- **C-4 "Finish your token at {center} first."** (ux §2i) needs a centre name. `open_token_exists` returns `centerId` only, and the app can name only centres where the user still holds a role (Risk 4: a revoked or inactive centre has no name). Fallback copy needed, e.g. "Finish your open token first."
- **C-5 Tea done path.** ux §2f says "`tea_done` / advance served→completed as today". Spec AC-13 says staff use `step` with `served` (`tea_done` is member-only). Tests follow the spec; ux text to align.
- **C-6 Overflow "+w more waiting"** (ux §5): does a hidden `preparing` row count as "waiting"? Tests need a rule. Proposal: w = queued + preparing.
- **C-7 `not_owner` vs a cancelled token.** ux §2i maps "Mark ready/served refused" to "was taken over by {name}". A cancelled visit returns `visit_not_active`, not `not_owner`, so it is consistent. No action, listed so the copy is not cross-wired.
- **C-8 Spec T-8 omits `0055_grants_08b` l.75**, and T-5/T-15 omit `0034`, `0043`, `0044`, `0045`, `0030`, `CounterTabBar`, `CancelSheet`, `ActiveVisitRow`, `ops-pages`, `e2e/test-utils/ops.ts`, `maestro-taps.test.sh` and `regression-wiring.test.sh`. All are added above (E-3, E-5, E-8, E-10, E-13, E-16, E-17).
- **C-9 Hosted test hygiene, new risk.** On hosted dev the reusable `e2e-queue-n` and the pool staff persist across nightly runs. A crashed run leaves a queued order (`not_next` for every later run) or an open owned order (`open_token_exists` for that pool staff at every centre, cleared only by the next day close). Each hosted 11 Deno file therefore starts with a service-role `drain` (cancel, `refund:false`, of active visits at that centre and of any visit holding an open order of its pool staff). This needs an owner OK, because it cancels leftover test visits on dev. **Approved by the owner 22 Dec 12:18 (dev only, never staging/prod; Risk 10).**

**Rulings on §9 (architect, 22 Dec; C-9 owner 22 Dec 12:18):** C-1 Maestro's "colleague" is a pool staff member at E2E Center driven through `scripts/queue.js`; jest-expo doubles may use any fixture name; ux wording aligned. C-2 `staff_queue` appends `tea_preparing_at`/`shake_preparing_at` (38 columns); "Being made" orders by `*_preparing_at` (stable through a takeover). C-3 the 11-A strings are fixed in API → "11-A compatibility strings"; nothing else changes copy before 11-B. C-4 `open_token_exists` carries `centerName` from SQL; fallback "Finish your open token first." when the keys are null. C-5 staff Tea done = `step` with `served` (AC-13); ux §2f fixed. C-6 "+w more waiting" = hidden queued + preparing, "+r more ready" = hidden ready (AC-30, ux §5). C-7 no action. C-8 folded into Existing code affected. C-9 approved by the owner (Risk 10): hosted 11 Deno files first cancel their own leftover e2e test visits at the dev test centre, `refund:false`, dev only.

## Proposed architecture changes (applied only when 11 holds the architecture lock, after the spec gate)
- **Core entities → Order:** "state + per-state timestamps `preparing_at`, `ready_at` (11), `served_at`, `completed_at`, `cancelled_at`, D-58; owner `owner_id`/`owner_since` while preparing or ready (11, D-70)".
- **Permission matrix:** row "Queue actions at their center" unchanged; footnote: "pick-up (Start), Ready and Served by the token's owner; takeover and staff Tea done by any staff/centre admin of the centre; one open token per person (D-70)".
- **Cross-cutting → Order states (replace the first sentences):** "Order states: tea `queued → preparing → ready → served → completed`; shake `locked → queued → preparing → ready → served` (11). Served = handed over. Completed is set by the member (Done with tea, from served only) or by staff (Tea done, from the Post-serve list). The shake unlocks only when tea is completed. Visit completes when the shake is served. Edges (enforced by trigger; anything else, the same state included, is refused, except the takeover update): tea `queued→preparing→ready→served→completed`, `queued|preparing|ready→cancelled`; shake `locked→queued→preparing→ready→served`, `locked|queued|preparing|ready→cancelled`." Add: "**Ownership (D-70):** Start preparing is the pick-up: only `queue_start_order` moves `queued→preparing`, only for the FIFO-first queued order of its centre and kind on the current service day (`queued_at`, token), and sets the owner; one open (`preparing`/`ready`) order per person across centres and kinds (unique index `orders_one_open_per_owner`); Ready and Served by the owner only; takeover by any staff/centre admin of the centre with no open order (compare-and-set on the owner, `order.taken_over` audit row); cancel and day close free the owner; the last owner stays on the row as history." Visit end: "open orders (locked/queued/preparing/ready) cancelled".
- **Credits → lock order:** add "11 start/step/takeover: idempotency key → membership (member visit) → center `FOR SHARE` → visit → orders (tea, shake); FIFO and open-order reads take no lock; no new advisory class".
- **TV rule (replace):** "rows = open orders (queued/preparing/ready) of the current service day, ready first, ≤ 200; served rows never (11, O-1 (a)); `platform_settings.tv_served_linger_s` is kept but unused."
- **Database grants:** D-24 helpers add (11) `queue_staff_names()` (set-returning; staff names of people with an active staff/centre_admin role at the caller's staff centres; `staff_queue` joins it once per query).
- **Release policy 2 (b):** T10/T16 fixture (30 preparing + 20 ready with synthetic owners, 25 completed), T11 = `queue_start_order`, T12 body `step`; reconciliation part 8 (8a–8e) and part 3 with `ready`.
- **Release policy 3:** (c) from 11: real-phone check of Start / Ready / Served / Tea done / takeover tap counts; TV reload after the web deploy; real-TV check of "Ready, Collect!!" and served rows leaving; tripwire (O-3 (a)): median Ready→Served > 60 s at peak on staging → owner rules again; peak-wait split prep/collection (O-7 (a)). Prod smoke: + anon `rpc/queue_start_order`, `rpc/queue_take_over_order` → refused (4xx), nothing executed.
- **Decision log (new):** **D-70** (fast-track numbering: 10 = D-68, 12 = D-69; applied in architecture.md at A1) Queue workflow (11): `ready` state; owner per order (no FK), one open order per person by unique partial index; FIFO start in `queue_start_order`; owner-only Ready/Served in `queue_advance_order`; audited takeover in `queue_take_over_order`; Post-serve = served teas read from `staff_queue`; owner names via D-24 `queue_staff_names()`; `queue-action` `start`/`step`/`takeover`, `advance` removed so old clients fail closed; TV without served rows. Reason: owner demo feedback 4–6 (21 Dec) and intent decisions. Rejected: FIFO and ownership in the app only (bypassable; principle 3/4); an `order_owners` table (a second write per transition, still needs the index); an advisory FIFO lock in the check-in debit path (D-5 (b)).
- **Amendments:** **D-04** "… staff mark Served (= handed over, after Ready, 11); staff complete the tea from the Post-serve list". **D-56** "`staff_queue` gains preparing/ready/served times and owner id, name (via `queue_staff_names`), is-mine and since per order (11)". **D-57** "ownership changes reach other phones by the same polling; the previous owner sees the takeover at its next poll". **D-58** "+ `ready_at` (11); the owner and `owner_since` are set only at start or takeover, `owner_since` by trigger". **D-59** "`tv_served_linger_s` unused from 11 (column kept; the Settings form no longer shows it; the action body keeps it)". **D-60** "`tv_board` returns queued/preparing/ready, no served rows (11)".

## Risks
1. **Ready rows block the board and the staff member (O-1, O-3).** Forgotten Ready rows fill the TV's 6 rows per column and keep their owner from starting the next token. Controls: ready-first order + overflow count, All view shows Ready age, cancel frees, staging tripwire (median Ready→Served > 60 s). Owner accepted "staff must tap Served".
2. **Migration on data (AC-24).** M2 aborts if dev/staging hold an unattributed or doubled `preparing` order; the deploy is retried after draining. Prod: empty.
3. **FIFO and in-flight enqueues.** A check-in, guest create or tea completion that started before a Start but commits after it can carry an earlier `queued_at`; the order was not yet visible, so no one skipped it, but a naive audit would flag it. Reconciliation 8c tolerates 2 s; a longer transaction (not expected; T7 ≈ ms) would show as a false positive to investigate, not a product failure.
4. **Stuck owner.** An owner whose role is revoked or whose centre is deactivated keeps an open order and so cannot start elsewhere; a colleague takes over (active centre) or cancel/day close frees it. An inactive centre's open orders are freed only by the 15-min day close of the next service day.
5. **Old clients during rollout** fail closed ("couldn't confirm") until their EAS Update applies; the TV shows "Ask at the counter" for ready rows until reloaded.
6. **Polling cost.** `staff_queue` payload +≈ 45 %; T14 (1 s, single-shot) already failed twice on hosted latency (1077, 1012 ms) before 11; a wider row raises that risk. Mitigation if T14 breaches: drop `*_owner_since`/`*_served_at` from the app's select list (the view keeps them; `*_preparing_at` stays, it orders Being made).
7. **Test churn.** ≈ 16 groups of existing tests change (table above); each is an intended behaviour change, ruled once by the owner. A missed pin shows as a red CI, not a silent pass.
8. **Rebase on 10 and 12.** `orders_shape`, `orders_before_insert` and `staff_queue` must start from 10's text; 12 adds no overlap expected (roles/console). Mis-rebasing would drop ice data: the builder copies 10's bodies verbatim and the pgTAP exact-text pins catch a drift.
9. **Owner id visible to the member** of the order (table-level SELECT under the own-row policy). A staff UUID only; no name. Accepted unless the owner prefers a column revoke (more grant churn).
10. **Hosted test hygiene (C-9, approved by owner 22 Dec 12:18).** On hosted dev the reusable test centre `e2e-queue-n` and the pool staff persist across nightly runs; a crashed run would leave a queued order (`not_next` for every later run) or an open owned order (`open_token_exists` for that pool staff until the next day close). Control: each hosted 11 Deno file first cancels its own leftover e2e test visits at the dev test centre (service-role call of `queue_cancel_visit` as the file's own pool staff, `refund:false`: active visits at that centre and any visit holding an open order of its pool staff). Dev only, never staging or prod; the cancels are audited like any cancel and write no ledger row.
11. **Size.** 11-A touches 5 SQL bodies, 2 new definers, a helper, a view, `tv_board`, the edge function, domain, the nightly and ≈ 16 test groups; migrations are never batched (CLAUDE.md), so 11-A is ≈ 6 single loops.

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
