# 05 T10 fix: `staff_queue` extras (05-M4) · issue #82
Branch `fix/05-staff-queue-t10` from main `accc352` · Author: architect, 10 Dec 2026 · Status: in build. Contract changes #24–#27 approved by the owner (#24/#25 10 Dec; #26/#27 10 Dec 11:44 IST); T0, T1, T2 done.
Separate file on purpose: the feat branch `feat/05-staff-queue` keeps editing plan.md (05-B); this file avoids a merge conflict. When the feat branch merges main (B9) this file comes with it unchanged.

## 1. Context
- A21(g) post-merge run on dev (regression.yml 48471332193, job 148896016925): **T10 `staff_queue` DB p95 299.0 ms (limit 50)**; every other timing (T1–T5, T7, T8, T11, T12, T14), the 5 reconciliation parts and the job catalog check passed. Diagnosis: feat-branch plan.md "architect · T10 diagnosis · 2026-12-10" (a22abed).
- Cause [Likely, by elimination; the probe in §9 makes it Certain or sends us back]: the two SECURITY DEFINER helpers in the select list of `staff_queue` / `staff_unserved_visits` (`private.queue_member_name(v.membership_id)`, `private.visit_refunded(v.id)`) run once per row. A definer SQL function with `set search_path` is never inlined, and each call runs `private.my_center_ids` → `user_center_ids` + `session_live` (an `auth.sessions` probe and a JWT parse) again. 150 rows × 2 calls ≈ 300 nested executions ≈ 1 ms each. A second contributor is possible: each un-inlined call is costed at 100, so 300 calls add ≈ 30,000 to the plan cost, and together with a poor row estimate on T10's fresh, uncommitted rows that might cross `jit_above_cost` (100,000). The probe reports JIT time separately. The fix removes both, because it adds one function call per query instead of 300.
- Spec Risk 7 predicted this cost and estimated "[Likely] < 10 ms". The estimate was wrong. This PR takes the Risk 7 fallback.

## 2. Owner decisions (10 Dec, relayed by the orchestrator)
- **O1:** a 05 fix PR now, from main, branch `fix/05-staff-queue-t10`. Schema lock and architecture lock are **lent from 06 to this PR until it merges**, then they return to 06. The lend of both locks is recorded here and in the PR body only; roadmap.md on this branch equals main ("Architecture lock: 06 · Schema lock: 06"), so no roadmap revert is needed at T5.
- Contract changes **#24** (`0009`) and **#25** (`0028`) approved.
- One read-only, rolled-back probe on dev approved to confirm the cause before building (§9). This session cannot reach the dev DB (there is no `DEV_DB_URL` here, and the Supabase connector cannot see the account), so **the owner runs it**.
- **Approved by the owner 10 Dec 11:44 IST (found while designing; not in the diagnosis):**
  - **#26** `supabase/tests/0037_grants_05.test.sql` l.199–206. This file holds the same exact-set assertion as 0009/0028 ("the 04 set + exactly queue_member_name, visit_refunded"). It must gain `queue_visit_extras` like #24/#25. No fix that adds a helper avoids this.
  - **#27** `supabase/tests/migrations/05_down.test.sh`. Its last check (l.499–503) requires the catalog after a full `supabase db reset` to equal the fingerprint taken after M1–M3 only. Any later migration that touches `public`/`private` breaks it, including this one and every 06 migration. Under #27 it must also treat M4 as a 05 migration (§8 T1a). Alternative B (§4) does not avoid #27 either: the fingerprint includes function bodies (md5).
  - Both keep or raise strictness (table in §7). (Had the owner declined #26 or #27, the only paths would have been O2 (06 carries a fix) or O3 (T10 waiver).)

## 3. Design
- **One set-returning helper per query, not per row.** `private.queue_visit_extras(p_unserved boolean)` returns `(visit_id, member_name, refunded)` for the visits the view can show:
  - `false`: the caller's staff centers, current service day.
  - `true`: cancelled visits in the last 7 service days.

  Each view left-joins it **once**: `left join private.queue_visit_extras(false) x on x.visit_id = v.id`. The argument is a constant, so there is no `lateral` and no reference to `v`. The function is a definer with `proconfig`, so Postgres cannot inline it. It runs as one Function Scan whose result goes into a tuplestore. If the planner puts it on the inner side of a loop, a rescan only rewinds the tuplestore (the parameters do not change). Inside it, `my_center_ids` runs once per read as an InitPlan (`= any (array(select …))`), so the per-read cost is fixed plus a light per-row join (membership by PK, refund via the partial index `credit_ledger_one_refund_per_visit`).
- **Center filter in array form (added after T0, §10).** The views' own filter and the function's filter are written `v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))`, not `in (select …)`. A top-level `in (select …)` becomes a semi-join, and with T10's fresh rows (row estimate 1) the planner rescans the `my_center_ids` side once per row (`loops=150`), which is a second per-row definer chain. `array(select …)` is an InitPlan, executed once. The RLS policies on `visits`/`orders` keep `in (select …)`: inside their `or` it stays a hashed SubPlan, run once (loops=1 in the plan). The result is the same, because `my_center_ids` returns no nulls and an empty array means false, like an empty `in`.
- **Same semantics [Certain from the schema]:**
  - The visits FK `(membership_id, user_id, center_id) → center_memberships (id, user_id, center_id)` means `m.center_id = v.center_id`. So "name only for the caller's staff centers" (old `queue_member_name`) equals "visit in the caller's staff centers" (new).
  - The refund condition is the old `visit_refunded` body.
  - The day and window filters are the views' own expressions. `now()` is fixed for the transaction, so view and function agree on the service day.
  - Visible view rows ⊆ the function's rows (same `my_center_ids` set on the same visit; `= any(array)` ≡ `in`). So `member_name` is non-null exactly where it was, and `refunded` gets `coalesce(…, false)`, which is non-null as before.
  - A platform admin without a center role, a pending PIN, a dead session or an inactive-only staff gets 0 rows from both, as now.
- **Columns unchanged:** 23 columns, same names, order and types (text, boolean), as `create or replace view` requires. `STAFF_QUEUE_COLUMNS`, the mobile app, `queue-action` and the console need no change.
- **The two M1 helpers stay.** They are a tested D-24 API (0030 calls them 21 times, 0037 8 times, 0038 directly), and in this design they become the **test oracle** (§8 T1b (c)). Dropping them would be a further contract change for no runtime gain.
- **Alternative B (not chosen):** keep the per-row helpers and rewrite them in `plpgsql` (plans cached per session). It needs no new helper and no #24–#26, but #27 is still needed and the calls stay at 300 per read. Whether that reaches ≤ 50 ms is [Uncertain]. Rejected, because a gate fix should remove the cause, not shave it.
- **Rejected:** a definer view or an authenticated RPC (D-56 reasons unchanged); raising or shrinking T10 (weakens a gate); `alter role authenticated set jit = off` (global, and hides the cause). It goes back to the architect only if the probe shows JIT dominating (§9).

## 4. Data model changes: migration 05-M4 (exact; the builder adds nothing)
### `supabase/migrations/20261211000001_staff_queue_extras.sql`
```sql
-- 05-M4 staff_queue extras (05 T10 fix, issue #82; schema + architecture locks lent from 06, owner 10 Dec).
-- Spec: sdlc/features/05-staff-queue/t10-fix.md §4 (Risk 7 fallback). staff_queue and staff_unserved_visits read
-- member names and refund flags through ONE call of private.queue_visit_extras per query instead of two definer
-- calls per row (T10 p95 299 ms on dev, run 48471332193). Columns, order, types, reloptions and grants unchanged.
-- No table, no sequence (A-37: nothing to revoke), no data change. private.queue_member_name / visit_refunded stay.
-- Center filter written `= any (array(select private.my_center_ids(...)))` (T0 re-assessment): an InitPlan run once
-- per query. The M1 form `in (select ...)` is turned into a semi-join whose my_center_ids side the planner may rescan
-- per row (≈ 0.5 ms each on dev); same result, my_center_ids never returns null.

-- Helper (D-24 category: runs as the caller inside security_invoker views, so authenticated needs EXECUTE). Answers
-- only for the caller's staff centers: my_center_ids requires session_live() and no pending PIN (D-34).
-- p_unserved = false: current service day (staff_queue); true: cancelled visits of the last 7 service days
-- (staff_unserved_visits; 7 = NOT_SERVED_WINDOW_DAYS). null behaves as false.
create function private.queue_visit_extras(p_unserved boolean)
returns table (visit_id uuid, member_name text, refunded boolean)
language sql stable security definer set search_path = '' rows 200 as $$
  select v.id, m.display_name,
         exists (select 1 from public.credit_ledger e where e.visit_id = v.id and e.entry_type = 'refund')
    from public.visits v
    join public.centers c on c.id = v.center_id
    join public.center_memberships m on m.id = v.membership_id
   where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
     and case when p_unserved
              then v.status = 'cancelled' and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7
              else v.service_day = (pg_catalog.now() at time zone c.timezone)::date end
$$;
revoke execute on function private.queue_visit_extras(boolean) from public, anon, authenticated;
grant execute on function private.queue_visit_extras(boolean) to authenticated, service_role;

-- Views (create or replace: same 23 columns in the same order and types; security_invoker restated, I-7).
create or replace view public.staff_queue with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(false) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

create or replace view public.staff_unserved_visits with (security_invoker = true) as
select v.id as visit_id, v.center_id, v.service_day, v.token_no, v.status as visit_status, v.end_reason,
       v.accepted_at, v.ended_at,
       x.member_name as member_name,
       (v.user_id = (select auth.uid())) as is_own,
       t.id as tea_order_id, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise,
       t.queued_at as tea_queued_at, t.state_changed_at as tea_state_changed_at,
       s.id as shake_order_id, s.state as shake_state, s.item_label as shake_label,
       s.queued_at as shake_queued_at, s.state_changed_at as shake_state_changed_at,
       coalesce(x.refunded, false) as refunded
  from public.visits v
  join public.centers c on c.id = v.center_id
  join public.orders t on t.visit_id = v.id and t.kind = 'tea'
  join public.orders s on s.visit_id = v.id and s.kind = 'shake'
  left join private.queue_visit_extras(true) x on x.visit_id = v.id
 where v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))
   and v.status = 'cancelled'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

-- View grants restated (D-14; same as M1): revoke all (incl. TRUNCATE, TRIGGER, REFERENCES), then SELECT only.
revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;
```

### `supabase/migrations/down/20261211000001_staff_queue_extras.down.sql`
```sql
-- Rollback for 05-M4 20261211000001_staff_queue_extras (dev/staging only; never prod). Run before
-- 20261210000003.down. Spec: sdlc/features/05-staff-queue/t10-fix.md §4. Restores the M1 view text verbatim (from
-- 20261210000001, part 3), restates security_invoker and the grants, then drops the helper. No data involved, so this
-- down is safe at any time (05 F1's one-way rule concerns downs that drop columns holding data; M4 holds none).
create or replace view public.staff_queue with (security_invoker = true) as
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
   and v.service_day = (pg_catalog.now() at time zone c.timezone)::date;

create or replace view public.staff_unserved_visits with (security_invoker = true) as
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
   and v.status = 'cancelled'
   and v.service_day > (pg_catalog.now() at time zone c.timezone)::date - 7;

revoke all on public.staff_queue from anon, authenticated, service_role;
grant select on public.staff_queue to authenticated, service_role;
revoke all on public.staff_unserved_visits from anon, authenticated, service_role;
grant select on public.staff_unserved_visits to authenticated, service_role;

drop function private.queue_visit_extras(boolean);
```
- The builder copies both blocks byte for byte. The view bodies in the down equal M1 l.333–367. The 05_down M4-down check (§8 T1a) compares the whole catalog, `pg_get_viewdef` included, against the state after M3, so any drift fails.
- Version `20261211000001` sorts after `20261210000003` and before any 06 migration (06 has none yet; 06 takes later versions).

## 5. API / interfaces
- No public API change. `staff_queue` and `staff_unserved_visits` keep their 23 columns. PostgREST reloads its schema cache on DDL. `queue-action`, `tv_board`, `my_visits` and `ledger_history` are untouched.
- New database interface: `private.queue_visit_extras(p_unserved boolean) returns table (visit_id uuid, member_name text, refunded boolean)`, `language sql stable security definer set search_path = '' rows 200`. It lives in schema `private`, which the Data API does not expose. Its only callers are the two views.

## 6. Grants, security, lock order
- **Grants (decided):**
  - EXECUTE to `authenticated` and `service_role`, revoked from `public` and `anon`. This is the **D-24 pattern**, and it is required, not optional: the views are `security_invoker`, so the function runs with the reader's privileges. Without `authenticated` EXECUTE every staff read fails with 42501.
  - `service_role` SELECTs both views (M1 grant), so it needs EXECUTE too. It gets 0 rows: no `auth.uid()`, so `my_center_ids` is empty.
  - `anon` holds nothing on the views, so it needs nothing.
  - The private authenticated EXECUTE set grows by one: `queue_visit_extras` (#24–#26).
- **No cross-center leak:**
  - The function's only filter is `v.center_id = any (array(select private.my_center_ids('{staff,center_admin}')))`, the same set test as `in (select …)`, which is the exact rule of the old helpers and of the views. `my_center_ids` requires `private.session_live()` and no pending PIN (D-34), so a dead session, a pending PIN, a revoked role or an inactive center (`user_center_ids` grants nothing at inactive centers) gets 0 rows.
  - Called directly (only possible from SQL, not through the Data API), it returns no more than `staff_queue` and `staff_unserved_visits` already return to the same caller: visit id, display name and refund flag. It never returns phone, consent or balance.
  - The membership join is by `v.membership_id`, so a name never comes from another center's membership (composite FK).
- **Rows still decided by RLS:** the views keep `security_invoker` and their own `my_center_ids` filter. The left join can only add columns to rows the base-table RLS already allows. It cannot add rows.
- **Lock order:** none. A read-only function and views take only AccessShare. There is no `FOR UPDATE` and no advisory lock, so the 05 lock order (idempotency key → membership → center → visit → orders) is untouched.
- **Ledger immutability:** unaffected (reads `credit_ledger` only).

## 7. Changes to existing tests (each needs owner approval)
| # | Test | Change | Verdict |
|---|---|---|---|
| 24 (owner OK 10 Dec) | `0009_grants_02.test.sql` l.84–89 | expected array gains `'queue_visit_extras'` (between `queue_member_name` and `visible_profile_ids`); description text "+ 05 {queue_member_name, visit_refunded, queue_visit_extras} (contract changes #2, #24)" | still an exact set; D-24 extended by one |
| 25 (owner OK 10 Dec) | `0028_grants_04.test.sql` l.166–173 guard | same array change; label "… + 05 three" | as #24 |
| 26 (owner OK 10 Dec 11:44 IST) | `0037_grants_05.test.sql` l.199–206 | same array change; label "the 04 set + exactly queue_member_name, visit_refunded, queue_visit_extras" | as #24 (the third copy of the same exact set; missed by the diagnosis) |
| 27 (owner OK 10 Dec 11:44 IST) | `migrations/05_down.test.sh` | §8 T1a: M4 becomes part of the 05 up/down set; 3 new M4 cases; the re-up compares at `--version 20261211000001`, then a full reset with an object check | stricter (adds M4 down = exact M1–M3 catalog, M4 re-up = exact) and no longer broken by later (06) migrations; every existing assertion kept |

Everything else is an **append** (new cases in 0030, 0037, 0038; no existing case edited). `02_app_role.test.sh` needs **no** edit: it already runs, newest first, the down script of every migration newer than its M4 (l.140–147), so it runs this down too and re-applies with `migration up`. That is an extra, automatic proof of the down.

## 8. Steps (fast lane, D-44; every step single: migration + D-24 grant, never batched)
- [x] **T0. Probe (owner, dev, read-only; §9).** Done 10 Dec 11:44 IST; verdict in §10: proceed, with the array-form filter. The owner pastes §9 into the dev SQL editor and sends back the one `WP-T10-PROBE …` line. Architect verdict:
  - confirmed → T1;
  - JIT dominant or helpers cheap → back to the architect before T1.

  Also owner OK of **#26 and #27**. Size: owner 5 min.
- [x] **T1. Tester: tests first.** Two `test:` commits, so each red is visible: the `db` job stops at the first failing step, so a pgTAP red would hide the migration-test red.
  - **T1a** `test: 05 T10 fix 05_down covers 05-M4 (#27, red)`, file `supabase/tests/migrations/05_down.test.sh` only:
    1. `LAST05=20261211000001`; `VERSIONS_05_UP=(20261210000001 20261210000002 20261210000003 20261211000001)`; `VERSIONS_05_DOWN=(20261211000001 20261210000003 20261210000002 20261210000001)`.
    2. Step 2:
       - apply the first three files as now, then `fingerprint > fp05m3`;
       - apply M4 with `psql -1 -f`;
       - extend the existing object check with `to_regprocedure('private.queue_visit_extras(boolean)') is not null`;
       - rename the case to "05 up applies M1–M4", then `fingerprint > fp05`.
    3. New cases, in this order:
       - (i) "M4 changes the catalog": fp05 ≠ fp05m3.
       - (ii) "M4 down restores the M1–M3 catalog exactly": `psql -1 -f down/20261211000001_*.down.sql` → fingerprint = fp05m3 (diff on failure, as l.501).
       - (iii) "M4 re-applies over its own down": `psql -1 -f` M4 → fingerprint = fp05.

       Then `migration repair --status applied` with all four versions.
    4. Step 5 "every 05 object is gone" adds `to_regprocedure('private.queue_visit_extras(boolean)') is null`.
    5. Step 7:
       - repair reverted for all four;
       - `supabase db reset --local --version "$LAST05"`, then the existing objects/job check plus `queue_visit_extras` present; then the existing "catalog after the re-up = 05-up fingerprint" against fp05;
       - then a plain `supabase db reset --local`, with new case "final full reset (all migrations)" checking that `public.staff_queue` and `private.queue_visit_extras(boolean)` exist.

    Nothing else changes; the cases 1–35 and the 04-fingerprint comparison are kept.

    **Expected RED** (CI `db`, step "Migration test 05 downs"; pgTAP and the older migration tests green): `not ok … 05 up applies M1–M4` with `no supabase/migrations/20261211000001_*.sql`.
  - **T1b** `test: 05 T10 fix grants + view shape + isolation for queue_visit_extras (#24 #25 #26, red)`:
    - `0009` (#24), `0028` (#25), `0037` (#26): array change as §7. **RED:** the three exact-set cases (`queue_visit_extras` missing).
    - `0037` **append, part 9 (05-M4).** It also checks that `prosrc` of `private.queue_visit_extras(boolean)` contains `center_id = any (array(select private.my_center_ids('{staff,center_admin}')))` and not `in (select private.my_center_ids` (§10). Header comment line, `plan` +N:
      - `private.queue_visit_extras(boolean)` exists, and `authenticated` and `service_role` have EXECUTE;
      - no EXECUTE for `anon` or PUBLIC (`pg_temp.public_execute`);
      - attributes: `pg_get_function_result` = `TABLE(visit_id uuid, member_name text, refunded boolean)`, language sql, STABLE, SECURITY DEFINER, search_path `''`, `prorows = 200`;
      - exactly one overload of `private.queue_visit_extras`;
      - `staff_queue` and `staff_unserved_visits` reloptions still contain `security_invoker=true` (guard).

      **RED:** `to_regprocedure` null.
    - `0038` **append** (no existing case edited; `plan` +N):
      - (a) `pg_get_viewdef('public.staff_queue')` contains `queue_visit_extras(false)` and `staff_unserved_visits` contains `queue_visit_extras(true)`; neither contains `queue_member_name(` or `visit_refunded(`. **RED:** M1 text.
      - (b) As S (same `pg_temp` persona switch as the file), `explain (verbose, format json)` of the T10 shape `select * from public.staff_queue where center_id = <A> and visit_status = 'active'`, and of `select * from public.staff_unserved_visits where center_id = <A>`, each has exactly 1 plan node with `"Function Name" = "queue_visit_extras"`, and the plan text contains neither `queue_member_name` nor `visit_refunded`. **RED:** 0 function scans, helper names present.
      - (d) **No per-row `my_center_ids` (added after T0, §10).**
        - `pg_get_viewdef` of both views matches `= ANY \(ARRAY\(\s*SELECT private\.my_center_ids\(` (case-insensitive) and does not match `IN \(\s*SELECT .*my_center_ids`.
        - As S, `explain (analyze, verbose, format json)` of the two (b) queries (the fixture gives S ≥ 2 rows at A in staff_queue): every plan node whose `Output` text contains `my_center_ids` has `Actual Loops` ≤ 1.

        **RED:** the viewdef match on M1. The loops part may already be green on M1 if the fixture's statistics give a hash semi-join; it is the deterministic proof after M4.
      - (c) **Same outputs (oracle).** As S, SM, CA, CB and PA, for every row `q` of each view joined to `public.visits v on v.id = q.visit_id`: `q.member_name is not distinct from private.queue_member_name(v.membership_id)` and `q.refunded = private.visit_refunded(v.id)`. 0 mismatches, and there are non-vacuity guards: CA's staff_queue has ≥ 1 row with `refunded` true and ≥ 1 non-null `member_name`, and CA's staff_unserved_visits has ≥ 1 row. **GREEN on arrival** (equal by construction on M1); it is the semantics proof after M4.
    - `0030` **append** (isolation; `plan` +N; personas as the file):
      - direct `select visit_id from private.queue_visit_extras(false)` and `(true)`, as S, SM, CA → only center-A visits (the exact expected ids from the prelude for today / the 7-day cancelled window), and as CB → only B;
      - as PA (no center role), T (pending PIN), SC (inactive center), `dead:S` (deleted session) and M (member only) → 0 rows; anon → 42501.

      **RED:** 42883 `function private.queue_visit_extras(boolean) does not exist`.

    **Expected RED** (CI `db`, pgTAP step): the #24/#25/#26 cases, 0037 part 9, 0038 (a)(b) and (d) viewdef, 0030 append. 0038 (c) green. The migration tests are skipped after the pgTAP failure. 05_down's red is already recorded from T1a.

    Tester records both run ids, the failing test names and one-line reasons (D-44). Size 0.5.
- [x] **T2. Builder** `build: 05 T10 fix 05-M4 staff_queue extras (#82)`: create exactly the two files of §4, byte for byte. No other file. Proof: CI full green (all jobs; `db` = pgTAP + 4 migration tests incl. 02_app_role running the new down). Max 3 attempts, then `Blocked - needs architect`. Size 0.25.
- [x] **T3. Verifier** (once, on green):
  - read both red runs `--log-failed` (reasons as T1 states, not setup errors);
  - full green run on the last commit;
  - diff scope ⊆ Files that change;
  - the builder diff touches no test path;
  - test diffs = §7 rows + appends only (no assertion removed or loosened; arrays only gain one name);
  - the migration text equals §4 (`diff` against this file's blocks);
  - commit prefixes per role.
- [ ] **T4. Reviewer + PR.**
  - Reviewer reads §4–§6 against D-24/D-34/D-56.
  - PR "05 T10 fix: staff_queue extras (05-M4), #82" into main with the AC table: AC-25 T10 (post-merge), AC-20 grants (0009/0028/0037), isolation (0030 append), view equivalence (0038 c), down/re-up (05_down, 02_app_role).
  - Owner OK → merge.
- [ ] **T5. Post-merge (dev).**
  - `deploy.yml`: `db push` applies `20261211000001`. Check `supabase migration list` on dev shows it. No function or web deploy change.
  - Then `regression.yml` `workflow_dispatch` on dev (owner OK as A21(g)). Read the timing lines of step (b) individually:
    - **T10 `staff_queue` db p95 ≤ 50 ms PASS** (expected ≈ 8–12 ms [Likely], §10);
    - T14 ≤ 1 s, T11, T12 still PASS;
    - reconciliation 1–5 0 mismatches; catalog PASS.

    The known hosted web-e2e timeouts (#81 family) are not read as 05 results.
  - Close #82 with the run id.
  - Locks return to 06 on merge (lend ended). No roadmap commit: roadmap.md never changed on this branch (the lend is recorded here and in the PR body).
  - B9 (05-B merge) unblocked.
  - Staging/prod: M4 travels with the R1 release push, in order after M3. Nothing manual.

## Files that change
| File | New/mod | Role | Step |
|---|---|---|---|
| `supabase/migrations/20261211000001_staff_queue_extras.sql` | new | builder | T2 |
| `supabase/migrations/down/20261211000001_staff_queue_extras.down.sql` | new | builder | T2 |
| `supabase/tests/migrations/05_down.test.sh` | mod (#27) | tester | T1a |
| `supabase/tests/0009_grants_02.test.sql` | mod (#24) | tester | T1b |
| `supabase/tests/0028_grants_04.test.sql` | mod (#25) | tester | T1b |
| `supabase/tests/0037_grants_05.test.sql` | mod (#26) + append | tester | T1b |
| `supabase/tests/0038_reads_05.test.sql` | append | tester | T1b |
| `supabase/tests/0030_isolation_05.test.sql` | append | tester | T1b |
| `supabase/tests/functions/admin-sql-concurrency.test.ts` | mod (#76 harness fix: counting-fetch guard + send each forced call once; owner option A, 20c07f7) | tester | #76 |
| `sdlc/features/05-staff-queue/t10-fix.md` | new | architect (+ handoffs of every role) | all |
| `sdlc/features/05-staff-queue/spec.md` | mod (Risk 7, NFR T10) | architect | design |
| `sdlc/product/architecture.md` | mod (Grants line, D-56 amendment, header) | architect (lock lent) | design |

Not changed: app code (`apps/**`), `packages/domain` (`STAFF_QUEUE_COLUMNS`), Edge Functions, `.github/workflows/**`, `scripts/**` (volume-timing T10 unchanged: same query, same gate).

## Proof of done
| Check | Where | Result |
|---|---|---|
| Probe confirms per-row helper cost | owner, dev SQL editor (§9) | 10 Dec 11:44 IST: C1 0.60 ms/call, C3 0.50 ms/call, JIT off → §10 (proceed, with the array-form filter) |
| Red T1a (05_down: M4 missing) | CI `db` run id | 48486493754 (job 148946666748, commit 26994f0): `not ok 16 - 05 up applies M1–M4`, FAIL: no supabase/migrations/20261211000001_*.sql |
| Red T1b (exact sets, 0037 part 9, 0038 a/b, 0030 append) | CI `db` run id | 48487748258 (job 148952756993, commit 0082468): 0009 #35, 0028 #50, 0030 #458–476, 0037 #33 + #68–74, 0038 #61–68; all for 05-M4 missing |
| Full green on last commit (all jobs) | CI run id | 48507017605, 48508179913, 48508197241 on 2275643 (last code commit); PR runs 48507030192 (2275643) and 48510623230 (head 2745296): all 11 jobs, functions 463/0 |
| 02_app_role runs the M4 down + re-up | same run, `junit-db-migrations.xml` | 48488748304: 02_app_role 1..29 green, its NEWER_VERSIONS loop applies the M4 down (ok 19 = re-apply after the downs) |
| T10 p95 ≤ 50 ms on dev after deploy | regression.yml dispatch run id, timing line | |
| T14 ≤ 1 s, T11/T12 PASS, reconciliation 0, catalog PASS | same run | |
| Locks back to 06 | PR merge (roadmap.md unchanged on this branch) | |

## 9. Probe (T0): owner runs once on **dev** (`ywubiirafqprhipoihak`) in the dashboard SQL editor
Why this shape:
- Read only, and always rolled back. The block's first action is `set_config('transaction_read_only', 'on', true)` (allowed mid-transaction; only the move back to read-write is refused), so any write would fail. The block ends with `raise exception`, which rolls back the whole implicit transaction and is also the only output the SQL editor reliably shows. An explicit `begin read only; … rollback;` wrapper is not used because an error inside an explicit transaction in the editor can leave the pooled connection in an aborted state. In `psql` the owner may still wrap it in `begin read only;` … `rollback;`.
- Who: the volume **probe admin** `+91 90000 29990` (a fixture number, center_admin at vol-a/vol-b), looked up inside the block. Its newest `auth.sessions` row gives a live `session_id` (the nightly's pin-login creates one). The ids are used only to build the claims and **are never printed**. The output holds only counts, settings and timings.
- What: dev holds no 150-visit queue today (T10 builds one and rolls it back; writing is not allowed here). So the probe measures:
  - E1/E2: the real views on whatever dev holds now, with JIT time shown separately;
  - E3/E4: the view's select over **all** vol-a visits, with and without the two helper columns (direct attribution, 5 runs each, median);
  - C1–C3: 5 × 150 calls of each helper and of `my_center_ids` alone, i.e. the per-call cost at T10's row count.

```sql
-- WP 05 T10 probe (#82). DEV ONLY. Read-only and always rolled back. Output: one ERROR line "WP-T10-PROBE ...".
do $probe$
declare
  v_uid uuid; v_sid uuid; v_center uuid; v_mid uuid; v_vid uuid;
  v_j json; v_t0 timestamptz; v_out text := 'WP-T10-PROBE';
  v_a numeric[]; v_b numeric[]; v_r text; i int;
  v_q text := 'select v.id, %s as member_name, %s as refunded, t.state, s.state
                 from public.visits v
                 join public.orders t on t.visit_id = v.id and t.kind = ''tea''
                 join public.orders s on s.visit_id = v.id and s.kind = ''shake''
                where v.center_id = %L and v.center_id in (select private.my_center_ids(''{staff,center_admin}''))';
begin
  perform set_config('transaction_read_only', 'on', true);   -- nothing below can write

  -- ids (as postgres); never printed
  select p.id into v_uid from public.profiles p where p.phone_e164 = '+919000029990';
  select c.id into v_center from public.centers c where c.slug = 'vol-a';
  if v_uid is null or v_center is null then
    raise exception 'WP-T10-PROBE ABORT: volume seed missing (probe admin or vol-a)';
  end if;
  select s.id into v_sid from auth.sessions s where s.user_id = v_uid order by s.created_at desc limit 1;
  if v_sid is null then
    raise exception 'WP-T10-PROBE ABORT: probe admin has no auth session on dev (run the regression.yml dispatch once, then re-run)';
  end if;
  select m.id into v_mid from public.center_memberships m where m.center_id = v_center order by m.created_at, m.id limit 1;
  select v.id into v_vid from public.visits v where v.center_id = v_center order by v.accepted_at desc limit 1;
  v_vid := coalesce(v_vid, gen_random_uuid());

  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated', 'aud', 'authenticated',
                                                              'session_id', v_sid)::text, true);
  execute 'set local role authenticated';

  v_out := v_out || format(' | ctx pg=%s jit=%s jit_above_cost=%s my_centers=%s vol_a_visits=%s',
    current_setting('server_version_num'), current_setting('jit'), current_setting('jit_above_cost'),
    (select count(*) from private.my_center_ids('{staff,center_admin}')),
    (select count(*) from public.visits where center_id = v_center));

  -- E1/E2: the real views, production filter (rows = today / last 7 days on dev now)
  execute format('explain (analyze, buffers, format json) select * from public.staff_queue where center_id = %L and visit_status = %L',
                 v_center, 'active') into v_j;
  v_out := v_out || format(' | E1 staff_queue rows=%s exec_ms=%s jit_ms=%s', v_j->0->'Plan'->>'Actual Rows',
    v_j->0->>'Execution Time', coalesce(v_j->0->'JIT'->'Timing'->>'Total', '0'));
  execute format('explain (analyze, buffers, format json) select * from public.staff_unserved_visits where center_id = %L', v_center)
    into v_j;
  v_out := v_out || format(' | E2 unserved rows=%s exec_ms=%s jit_ms=%s', v_j->0->'Plan'->>'Actual Rows',
    v_j->0->>'Execution Time', coalesce(v_j->0->'JIT'->'Timing'->>'Total', '0'));

  -- E3/E4: the view's select over ALL vol-a visits, with vs without the two per-row helpers (5 runs each, median)
  v_a := '{}'; v_b := '{}';
  for i in 1..5 loop
    execute format('explain (analyze, format json) ' || v_q,
                   'private.queue_member_name(v.membership_id)', 'private.visit_refunded(v.id)', v_center) into v_j;
    v_a := v_a || (v_j->0->>'Execution Time')::numeric; v_r := v_j->0->'Plan'->>'Actual Rows';
    execute format('explain (analyze, format json) ' || v_q, 'null::text', 'false', v_center) into v_j;
    v_b := v_b || (v_j->0->>'Execution Time')::numeric;
  end loop;
  v_out := v_out || format(' | E3 all-days rows=%s with_helpers_ms=%s E4 without_helpers_ms=%s jit_ms_e4=%s', v_r,
    (select x from unnest(v_a) x order by x offset 2 limit 1), (select x from unnest(v_b) x order by x offset 2 limit 1),
    coalesce(v_j->0->'JIT'->'Timing'->>'Total', '0'));

  -- C1-C3: 150 calls (T10's row count), 5 runs each, median ms per 150 calls
  v_a := '{}';
  for i in 1..5 loop
    v_t0 := clock_timestamp();
    perform count(private.queue_member_name(v_mid)) from generate_series(1, 150);
    v_a := v_a || (extract(epoch from clock_timestamp() - v_t0) * 1000)::numeric(10,2);
  end loop;
  v_out := v_out || format(' | C1 150x queue_member_name ms=%s', (select x from unnest(v_a) x order by x offset 2 limit 1));
  v_a := '{}';
  for i in 1..5 loop
    v_t0 := clock_timestamp();
    perform count(private.visit_refunded(v_vid)) from generate_series(1, 150);
    v_a := v_a || (extract(epoch from clock_timestamp() - v_t0) * 1000)::numeric(10,2);
  end loop;
  v_out := v_out || format(' | C2 150x visit_refunded ms=%s', (select x from unnest(v_a) x order by x offset 2 limit 1));
  v_a := '{}';
  for i in 1..5 loop
    v_t0 := clock_timestamp();
    perform count((select count(*) from private.my_center_ids(case when g > 0 then '{staff,center_admin}'::public.staff_role[] end)))
      from generate_series(1, 150) g;   -- argument depends on g, so the function really runs 150 times
    v_a := v_a || (extract(epoch from clock_timestamp() - v_t0) * 1000)::numeric(10,2);
  end loop;
  v_out := v_out || format(' | C3 150x my_center_ids ms=%s', (select x from unnest(v_a) x order by x offset 2 limit 1));

  raise exception '%', v_out;   -- deliberate: shows the result and rolls everything back
end
$probe$;
```

**Reading the result** (the owner sends back the single `WP-T10-PROBE …` line):
- **Cause confirmed (go to T1)** if both hold:
  - C1 + C2 ≥ ≈ 150 ms, i.e. ≥ ≈ 0.5 ms per helper call, so 150 rows × 2 calls reproduce at least half of T10's 299 ms;
  - JIT is negligible (`jit_ms` ≈ 0 in E1–E3, or `jit=off`).

  E3 − E4 ≈ rows × (C1 + C2) / 150 corroborates it when vol-a holds visits. C3 ≈ C1 also shows that the `my_center_ids` chain is the per-call cost, which the fix pays once per query.
- **Not the helpers (stop; back to the architect before T1)** if C1 + C2 ≤ ≈ 30 ms (≤ 0.1 ms per call), so 300 calls cannot explain 299 ms. Next suspects: plan on T10's uncommitted rows (no statistics), or JIT.
- **JIT contributes** if any `jit_ms` is tens of ms or more. M4 still lowers the plan cost by ≈ 100 × 2 × rows and is still right, but the architect re-checks whether T10 would pass, and whether a JIT setting (role or database level) is also needed, before T1. That is an owner decision.

## 10. T0 result and re-assessment (architect, 10 Dec)
Probe line (owner, dev, 11:44 IST), verbatim:
`WP-T10-PROBE | ctx pg=170012 jit=off jit_above_cost=100000 my_centers=2 vol_a_visits=2 | E1 staff_queue rows=1 exec_ms=33.985 jit_ms=0 | E2 unserved rows=1 exec_ms=9.915 jit_ms=0 | E3 all-days rows=2 with_helpers_ms=5.084 E4 without_helpers_ms=3.212 jit_ms_e4=0 | C1 150x queue_member_name ms=90.29 | C2 150x visit_refunded ms=3.11 | C3 150x my_center_ids ms=74.33`

**What it shows**
1. [Certain] JIT is off on dev. It plays no part.
2. [Certain] The `my_center_ids` → `user_center_ids` + `session_live` chain costs ≈ 0.50 ms per call on dev (C3). `queue_member_name` ≈ 0.60 ms (C1 ≈ C3 + its own lookup), so the name helper's cost is the chain.
3. **C2 is cheap: [Likely, from the M1 text and the plans below]** `visit_refunded`'s `v.center_id in (select private.my_center_ids(…))` is a hashed SubPlan, which Postgres builds lazily the first time a row reaches it. The probe's visit has no refund row, so the join is empty and `my_center_ids` never runs (0.02 ms per call). T10 has no refunds either, so in T10 `visit_refunded` is nearly free. **The helpers explain only ≈ 150 × 0.6 ≈ 90 ms of the 299 ms.**
4. **The rest is a second per-row chain in the view's own filter [Likely, reproduced locally].**
   - The M1 views filter with a top-level `v.center_id in (select private.my_center_ids(…))`. The planner turns that into a **semi-join**. With T10's 150 fresh, uncommitted visits the row estimate is 1, so it picks a nested loop that **rescans the `my_center_ids` side once per visit** (`Nested Loop Semi Join … ProjectSet … loops=150`).
   - That is 150 more chain calls ≈ 75 ms on dev, plus per-call overhead.
   - The RLS policies on `visits`/`orders` are not the problem: their `in (select …)` sits inside an `or`, stays a hashed SubPlan and runs once (loops=1). Their `(select …)` initplans run once too.
5. [Likely] E1's 34 ms for one row is first-statement warm-up: the SQL editor opens a fresh connection, and E1 is its first statement, so it pays catalog and function-cache loading. EXPLAIN's `Execution Time` excludes planning. E2, run second, costs 10 ms for one row ≈ a fixed ≈ 5 chain calls (view filter, three RLS policies, helpers) × 0.5 ms. T10 discards 3 warm-ups, so this does not reach its p95.

**Local reproduction** (scratch PostgreSQL 16 in this workspace; mock with the **real** 02/03 helper chain `my_center_ids` → `user_center_ids` → `user_pin_pending` + `session_live`, the real 05 visits/orders policies, indexes and M1 view text, a dev-like history of 153 analysed visits, then T10's shape: 150 active vol-a visits + 300 orders inserted uncommitted in the same transaction, 3 warm-ups + 10 timed `explain analyze` as `authenticated` with session claims). The chain costs ≈ 0.13–0.2 ms per call here vs 0.5 ms on dev, so dev ≈ 2.5–3.5 × these numbers:

| Variant | Mock exec p50 / max (ms) | Per-row `my_center_ids` | Dev estimate |
|---|---|---|---|
| M1 (today) | 112 / 163 | name helper + semi-join rescan (loops=150) | ≈ 300 ms (matches T10 299 ms) |
| M4 as first designed (`in (select …)`) | 22.3 / 24.0 | semi-join rescan still loops=150 (≈ 20 of the 22 ms) | ≈ 55–80 ms: **likely still FAIL** |
| **M4 with `= any (array(select …))`** (view filters + function) | **3.1 / 3.4** | none (InitPlan, once) | **≈ 8–12 ms** |

With the array form, the oracle check on the mock (300 visits over 3 centers, 30 % cancelled, half refunded) gives 0 mismatches for `member_name` and `refunded` in both views. Other centers are excluded.

**Verdict: proceed to T1 with a design change.** M4 alone, as first written, is not enough.
- Change: the three `center_id in (select private.my_center_ids('{staff,center_admin}'))` filters in the M4 **up** script (function body and both views) become `center_id = any (array(select private.my_center_ids('{staff,center_admin}')))`. §4 is updated.
- Unchanged: the down (M1 text verbatim), the columns, the grants and the RLS policies. The policies do not need changing: their subplans run once.
- Tests:
  - **No new contract change.** #24–#27 are unchanged in scope.
  - Two **append-only** additions to already planned appends: 0038 (d) (array-form viewdef + no `my_center_ids` node with loops > 1) and a `prosrc` check in 0037 part 9.
  - The 05_down cases compare whole fingerprints, so they cover the new text automatically.
- Residual risk:
  - The post-merge dev T10 run stays the proof (gate unchanged).
  - If it is still > 50 ms, the next suspect is the fixed ≈ 5 chain calls per read (≈ 2.5 ms), which cannot reach 50 ms. Anything larger means a plan problem, and goes back to the architect with `explain (analyze, buffers)` from the T10 transaction (owner-OK'd write-and-rollback, as the nightly does).

## Session log
#### architect · design · 2026-12-10
- Read: CLAUDE.md, architecture.md, roadmap.md (main `accc352`); feat-branch diagnosis a22abed; M1 `20261210000001_queue_states.sql` (policies, helpers, views l.290–375) and its down; `20261206000001` visits FK; `20261203000001` (`session_live`, `my_center_ids`); tests 0009 l.84–89, 0028 l.166–173, 0037 l.165–206, 0038 header + l.88–190, 0030 dead-session cells l.501–508, `migrations/05_down.test.sh` (fingerprint, steps 2/4/5/7), `02_app_role.test.sh` l.140–154; ci.yml `db` job; spec NFR T10, Risk 7, §9 contract table; `volume-timing.test.sh` T10 claims; `seed-volume.ts` (probe admin, vol-a).
- Produced: this file (05-M4 exact SQL + down, grants, security, steps T0–T5, contract changes #24–#27, probe); architecture.md (header, Grants line, D-56 amendment); spec.md (NFR T10 note, Risk 7); roadmap.md lock line (lent to #82, owner 10 Dec).
- Local smoke check (scratch PostgreSQL 16 in this workspace, mock schema with the real M1 helper/view text, the real `my_center_ids`/`session_live` shape and RLS; not the Supabase stack, so it proves syntax and shape only, not timings): M4 applies; with M4, `staff_queue`/`staff_unserved_visits` match the M1 helper oracle with 0 mismatches (13/15 rows, 3 refunded); the direct call returns only the caller's center; `explain (verbose)` shows one `Function Scan on private.queue_visit_extras` with `Function Call: private.queue_visit_extras(false)` and no per-row helper; the down restores the M1 `pg_get_viewdef` byte for byte (md5 equal) and drops the function; re-up applies; the §9 probe runs end to end on both the M1 and M4 views and prints its line.
- State: design ready. T1 waits on the owner for (1) the probe line (T0) and (2) **#26 and #27**, which the diagnosis did not list: 0037 repeats the exact set, and 05_down's re-up fingerprint breaks on any later migration.
- Assumptions:
  - [Certain] semantics equal the M1 helpers (composite FK, same filters, transaction-stable `now()`); the grants are required by `security_invoker`; 02_app_role runs the new down without edit; the `db` job stops at the first failing step, hence two red commits.
  - [Likely] cause = per-row definer calls (probe decides); T10 ≈ 5–20 ms after M4; tuplestore rewind on rescan (constant argument).
  - [Uncertain] JIT share in the 299 ms (probe reports it).
- Next: owner → probe line + #26/#27 → tester T1a, T1b → builder T2 → verifier T3 → reviewer/PR T4 → owner merge → T5.

#### owner · contract changes #26, #27 · 2026-12-10 11:44 IST
- Owner approved #26 (0037 private-EXECUTE list + `queue_visit_extras`) and #27 (05_down.test.sh: M4 down/re-up cases, compare at `--version 20261211000001`). With #24/#25 (approved earlier) the T1 test changes are all approved. Probe T0: owner running it on dev now.

#### architect · T0 re-assessment · 2026-12-10
- Read: owner probe line (11:44 IST); M1 view and policy text; `user_center_ids`/`user_pin_pending`/`my_member_center_ids`/`user_is_platform_admin` (02/03); 04 visit/order indexes.
- Produced: §10 (result, analysis, local reproduction, verdict); §4 up script: three filters in array form; §3 design bullet; §8 T0 ticked, T1b 0038 (d) + 0037 `prosrc` check added (appends); Proof of done T0 row.
- State: proceed to T1 with the array-form change. #24–#27 scope unchanged; no further contract change.
- Assumptions:
  - [Certain] JIT off on dev; chain ≈ 0.5 ms per call on dev.
  - [Likely] the semi-join rescan reproduced on the mock happens in dev T10 (same text, same fresh-row estimate); E1 34 ms is warm-up; dev T10 ≈ 8–12 ms after M4 (mock × 2.5–3.5).
  - [Uncertain] the exact dev plan, which no read-only probe can show; the post-merge T10 run decides.
- Next: tester T1a, T1b (the T1b list includes 0038 (d) and the 0037 `prosrc` check) → builder T2 (§4 text as now) → verifier → reviewer/PR → T5.

#### tester · T1a/T1b · 2026-12-10
- Read: CLAUDE.md (D-44), architecture.md (Test paths), this file in full (§4, §7 #24–#27, §8 T1a/T1b, §10); `05_down.test.sh`; 0009 l.84–89; 0028 l.165–173; 0037 (parts 1–9); 0038 (parts 1–4); 0030 (parts 1–6); test-utils preludes 03/04/05; ci.yml `db` job step order.
- Produced (worktree /home/claude/wp-t10, branch fix/05-staff-queue-t10; test paths only):
  - 26994f0 `test: 05 T10 T1a 05_down covers M4 (#27) (red)`: `supabase/tests/migrations/05_down.test.sh` as §8 T1a. LAST05, 4-version up/down arrays; step 2 applies M1–M3, `fp05m3`, then M4, object check + `queue_visit_extras`, case renamed "05 up applies M1–M4", `fp05`; new cases "M4 changes the catalog", "M4 down restores the M1–M3 catalog exactly", "M4 re-applies over its own down", then repair applied with all four versions (own case "migration repair marks the 05 versions applied"); step 5 adds the case "every 05 object gone: private.queue_visit_extras(boolean) (05-M4)"; step 7 repair reverted for all four, `db reset --version $LAST05` + the existing object/job check with `queue_visit_extras` (the label "final supabase db reset re-applies 05" was kept unchanged) + the existing fp05 comparison, then a plain `db reset` with the new case "final full reset (all migrations)". The existing cases are all kept.
  - e1b9a8c `test: 05 T10 T1b grants, view shape, equivalence, isolation (#24–#26) (red)`: the array edits #24/#25/#26 (+ `queue_visit_extras`, labels as §7); 0037 **part 10** (plan 67→76), 0038 **part 5** (61)–(80) (plan 60→80), 0030 **part 7** (plan +21). All appended.
  - 0082468 `test: 05 T10 T1b 0030 part 7 reads expected sets as owner (red)`: fixes my own new cells. In run 48487279715, part 7 called `set05()` after the persona switch, and `pg_temp.iso5_set` is not granted to client roles, so the file aborted with 42501. That was a wrong-reason red and is **not the red of record**. No assertion changed.
- **Red T1a**: run 48486493754, `db` job 148946666748. pgTAP and the migration tests 02/03/04 are green. Step "Migration test 05 downs": ok 1–15, then `not ok 16 - 05 up applies M1–M4`, `FAIL: no supabase/migrations/20261211000001_*.sql`. The reason is as stated.
- **Red T1b**: run 48487748258, `db` job 148952756993. The pgTAP step fails and the four migration-test steps are skipped, so 05_down's red is the T1a one. Failing tests, one line each:
  - 0009 #35, 0028 #50, 0037 #33: private EXECUTE set: have 9 names, want 10 (`queue_visit_extras` missing).
  - 0037 #68–71: `queue_visit_extras` EXECUTE for authenticated/service_role, none for anon/PUBLIC: `to_regprocedure` is null.
  - 0037 #72, #73: attributes / body: have NULL. #74: overloads have 0, want 1.
  - 0038 #61, #62 (a): `extras=false member_name_helper=true refunded_helper=true`. This is the M1 text.
  - 0038 #63, #64 (b): `extras_scans=0 helpers_in_plan=true`.
  - 0038 #65, #66 (d): `array_form=false in_select=true`.
  - 0038 #67, #68 (d): `rows=2 mci_nodes_present=true loops_gt1=2`. This is red on M1 too: the fixture reproduces the per-row `my_center_ids` rescan from §10.
  - 0030 #458: guard, the function is missing. #459–466 (S/SM/CA/CB): `failed (42883: function private.queue_visit_extras(boolean) does not exist)`. #467–476 (PA/T/SC/dead:S/M): `have: 42883 … does not exist, want 0`.
  - Green as planned: 0038 #69–80 (oracle + non-vacuity), 0037 #75–76 (security_invoker guards), 0030 #477–478 (anon → 42501; anon has no USAGE on `private` either way). The 0030 file no longer aborts (no "Dubious").
- Deviations from §8 (none changes an assertion's intent):
  - The 0037 append is named **part 10**, because part 9 (A13, close_stale_visits) already exists.
  - 0038 (d) viewdef regex is `= ANY \(+\s*ARRAY\(\s*SELECT private\.my_center_ids\(`, not `= ANY \(ARRAY\(`. `pg_get_viewdef` prints `= ANY ((ARRAY( SELECT …`, with two parentheses (checked on a scratch PG 16 with a generic view, not M4). With the §8 pattern this case could never go green.
  - 0037 attributes check `proconfig` exactly (`search_path=""`), not with `@>`.
  - 0038 (c) asserts `mismatch=0` per persona × view, without exact row counts. The non-vacuity is the two CA guards, as §8.
- Assumptions:
  - [Certain] Every T1a/T1b red above failed because 05-M4 is missing, not because of a syntax or setup error. The new plpgsql helpers were syntax-checked on a scratch PG 16 (no implementation code written).
  - [Likely] On M4 the 05_down cases (i)–(iii) and the step 5/7 additions pass. They have never executed: the T1a run stops at case 16. The builder's green run is their first execution.
  - [Likely] 0038 #67/#68 go green on M4: the architect's mock had no `my_center_ids` node with loops > 1, and the RLS hashed subplans ran with loops = 1.
- Next: builder T2 (create exactly the two §4 files, byte for byte), then a full green CI run → verifier T3 reads both reds (`gh run view 48486493754 --log-failed`, `gh run view 48487748258 --log-failed`). Run 48487279715 is superseded (my wrong-reason red, fixed in 0082468).

#### builder · T2 · 2026-12-10
- Read: CLAUDE.md, architecture.md (Grants, D-24, D-56 amendment), roadmap.md lock line, this file (§4, §6, §8, §10, tester handoff).
- Produced: f01957a `build: 05 T10 M4 staff_queue extras (once-per-query helper, array-form center filter) #82`. It adds `supabase/migrations/20261211000001_staff_queue_extras.sql` and `supabase/migrations/down/20261211000001_staff_queue_extras.down.sql`, both extracted from §4 by line range, so they are byte for byte the same (`diff` against §4 is empty). No other file, and no test path.
- Check: the down's view text equals M1 l.333–367 apart from M1's `-- Not served …` comment line and `create view` → `create or replace view`. A comment is not part of `pg_get_viewdef`, and 05_down #18 confirms it.
- **Green run: 48488748304** (ci.yml workflow_dispatch, head f01957a). All 11 jobs succeeded, including evidence summary. db job 148955861634:
  - pgTAP Files=38, Tests=4342, PASS. This covers the #24–#26 exact sets, 0037 part 10, 0038 part 5 and 0030 part 7.
  - 05_down: ok 16 "05 up applies M1–M4", ok 17–19 for the M4 cases, ok 47 for "queue_visit_extras gone", ok 73 "final full reset (all migrations)".
  - 02_app_role ran `down/20261211000001_staff_queue_extras.down.sql` (ok 41) and re-applied it.
  - All 5 cron re-disable steps ran. The functions job was green with no #76 race failures.
- Deviations from plan: none.
- State: T2 done. The box is left for the verifier to tick.
- Assumptions: [Certain] the migration text equals §4, and CI is green on the head. [Likely] dev T10 ≤ 50 ms after deploy, which T5 will decide.
- Next: verifier T3. It reads reds 48486493754 (T1a) and 48487748258 (T1b), and the green run 48488748304.

#### architect · reviewer nits (docs only) · 2026-12-10
- Read: this file (§2, §7, §8, §10, Files, Proof), spec NFR T10, architecture.md Grants line + D-56 amendment, `git diff origin/main -- sdlc/product/roadmap.md`.
- Produced: roadmap.md reverted to main (diff empty; the lend of both locks is recorded in §2 and the PR body, so T5 needs no roadmap revert; Files/Proof rows updated); architecture.md Grants line gains the array-form rule for top-level center filters in views and set-returning helpers (RLS policies with the check inside an `or` keep `in (select …)`), D-56 amendment names the array-form filter and the semi-join rescan; status line and §2/§7 show #26/#27 approved 10 Dec 11:44 IST; spec NFR T10 and §8 T5 estimate ≈ 8–12 ms per §10.
- State: docs only; no code, test or migration change. Earlier session-log lines (e.g. "≈ 5–20 ms") are kept as history.
- Assumptions: [Certain] roadmap.md equals main; [Likely] dev T10 ≈ 8–12 ms (T5 decides).
- Next: verifier T3 (unchanged).

#### verifier · T3 · 2026-12-10
- State: PASS. Red T1a 48486493754 (only 05_down ok 1–15 then `not ok 16 - 05 up applies M1–M4`, M4 file missing); red T1b 48487748258 (only 0009 #35, 0028 #50, 0030 #458–476, 0037 #33 + #68–74, 0038 #61–68, each for the stated reason); 48487279715 superseded (tester's own 42501 in new 0030 cells, fixed in 0082468 without changing an assertion). Green 48488748304 on f01957a: all 11 jobs; pgTAP 38 files / 4342; 05_down 1..73 incl. ok 16–20, 41, 47, 73; 02_app_role 1..29 green — it applies every newer down incl. M4's without a TAP line, so its ok 19 is the proof (the builder handoff's "ok 41" is 05_down's). Existing-test edits = exactly #24–#27, rest append-only; regex `= ANY \(+\s*ARRAY\(` justified by `pg_get_viewdef` output. f01957a `build:` = the 2 migration files, `diff` vs §4 empty; grants per D-24; filter only `my_center_ids` (session_live / pending PIN gates hold); 23 columns unchanged; down restores M1 views.

#### reviewer · T4 · 2026-12-10
- State: 0 Important, 6 Nits. Security: no cross-center leak (member, pending PIN, dead session, revoked role/inactive center, PA without center role, service_role all get 0 rows; composite FK pins names to the visit's center; `private` not exposed via the Data API; `p_unserved` opens nothing). Array form ≡ `in (select …)` incl. empty/NULL. Views unchanged for callers; down correct, no F1 data concern.
- Nits resolved: lock wording, array-form rule in architecture.md, approval status, estimate alignment (architect 41cb36d); verifier/proof rows (this entry). Remaining: full green run on the PR head (PR CI).
- For feat/05-staff-queue when it merges main: no code/test change; update its plan.md (a22abed sketch superseded by §4/§10; A21(g) → "fixed by #82, post-merge T10 run <id>"); B9 only after the T5 dev T10 ≤ 50 ms.

#### architect · PR #83 `functions` red diagnosis (run 48490866713) · 2026-12-10
- Read: CLAUDE.md, architecture.md (05 lock order, Release policy), this file; spec l.36/l.73; M2 `queue_advance_order` / `queue_cancel_visit` (l.118–194, l.384–450), `private.user_center_ids`, `idem_claim` (02); `admin-sql-concurrency.test.ts` (`waitBlockedOn04` l.445, `waitBlocked05` l.1175, `forced16` l.1205, `deactivateRace` l.1908, `viaRpc` l.1271, `checkIn` l.486); postgrest-js 2.119.2 `PostgrestBuilder.then` (dist/index.mjs l.393–463); full `functions` logs of jobs 148961186801, 148964577170 (PR #83), 148564304140 (feat 48376941478), 148913287679 (feat 48476435451); production `.rpc(` call sites in `supabase/functions/**`.
- What was answered: every failure has HTTP data `{ok:false, code:'forbidden'}` (diff `- forbidden / + center_inactive`) — attempt 1 cancel (b) it.1; attempt 2 advance (a) it.4, cancel (a) it.1, refund (a) it.1 — with stored xmin = waiter xid, deltas 0. Pre-M4 feat runs show the same: 48476435451 advance (a) it.4 `forbidden`, xmin = waiter xid; 48376941478 advance (b) it.4 `forbidden`, xmin = waiter xid, and cancel (a) it.3 `forbidden` with **stored xmin none**.
- Findings:
  - [Certain] `forbidden` is returned only at step (3), before the claim; no post-claim path returns it (02 `idem_claim` either claims or returns the stored body; step (5) stores `center_inactive`). The waiter matched by A16h holds the claim, so it passed step (3) while the center was active and stored `center_inactive` (it committed: its row exists, xmin = its xid). The HTTP answer therefore came from a **second execution of the same key** that ran step (1) before the waiter committed and step (3) after T1's commit. This is mechanism (i) of the 9 Dec ruling, not (ii); the A16h tester's [Likely] "(ii) wrong backend" is withdrawn.
  - [Certain] **Root cause: the harness sends each forced call twice.** `viaRpc` and `checkIn` return the supabase-js builder cast to `Promise` (`a16.rpc(...) as unknown as Promise<Rpc>`). `PostgrestBuilder` is a lazy thenable: every `.then()` call runs `executeWithRetry()`, i.e. a new HTTP POST. `waitBlocked05` / `waitBlockedOn04` call `pending.then(...)` (request 1 = the blocked waiter E1), and `forced16` / A10 D1, D2, D3(b), D4(b), D5 then `await pending` after T1 commits (request 2 = E2, same key). E2 normally either replays E1's stored row or blocks on E1's claim and returns it, so it passes unseen; when E1 has not committed before E2's step (1), E2 answers from step (3): `forbidden` for queue calls, unstored `center_inactive` for check-in (the #76 "refusal is stored / 0 idempotency rows" signature). "stored xmin none" = the poll ran before E1 committed. Only deactivation races flip a step-(3) outcome, which is why only they fail. `pause03` / `void03` are `async` (real Promises) and are not affected; `pin-race.test.ts` passes real Promises.
  - [Certain] Not a product bug. Production awaits each builder once (`queue-action` l.182, `member-checkin` l.178, `console-admin` l.390/l.448); spec l.36/l.73 allow `forbidden` (before the claim) or stored `center_inactive`; no SQL or spec change; no migration.
  - [Certain] M4 is not involved: PR #83 changes only M4 + its down and pgTAP/05_down tests; no change to M2, `user_center_ids`, the queue functions or any `supabase/tests/functions` file. The same signature occurs on feat commits without M4 (497f89e, 156f619).
  - [Uncertain] Rate. Hits: 48376941478 (2), 48476435451 (1), 48490866713 (1 + 3); green on the same harness: 48363982291, 48365385437, 48365481556, 48477789223, 48485915004, 48488748304. It is a runner-timing race (E1 wake-up vs. E2's HTTP round trip), so a higher count on one run is load, not M4; too few runs to call a trend.
  - [Certain] Consequence for earlier evidence: in every forced A10/A16 case the asserted body has been E2's, not the waiter's. The stored-row assertions stay valid; the A16h "response comes from the blocked execution" proof was weaker than it read (it proved the stored row, not the answer). No product conclusion changes.
- Verdict: **test fault (harness), deterministic cause**; not product, not platform. Closes the #76 mechanism question (A10 D1/D5 + A16 deactivate family).
- Fix (tester, test path only, `supabase/tests/functions/admin-sql-concurrency.test.ts`; never batched — race harness shared by ledger cases; no expected value changes):
  1. Make each call a real Promise sent once: `viaRpc = (c) => Promise.resolve(a16.rpc(c.fn, c.rpc)) as Promise<Rpc>` and the same for `checkIn` (`Promise.resolve` calls `.then` exactly once).
  2. Guard so it cannot come back: give the `a16` and `a10` clients a counting `global.fetch` that records POSTs to `/rest/v1/rpc/*` by `p_request_id` from the body; `forced16` and A10 D1–D5 assert exactly 1 POST for the waiter's key after the call settles (label `HTTP sends for key = 1`). This adds a check; none is removed or loosened.
  3. Red/green: commit the guard first (red, deterministic: every forced case reports 2 sends — `functions` job), then item 1 (green). Record both run ids and the 130 proofs.
- PR #83: **may not merge on run 48490866713** (no full green run on its last commit; the #76 re-run is used). Options for the owner:
  - **A (recommended):** the tester loop above on `fix/05-staff-queue-t10` (one `test:` commit pair, one test file); then a full green run on the new head, verifier, merge. Cost ≈ 1 h; widens #83 by one test file (outside "Files that change" — owner OK needed for the scope).
  - B: the same fix as its own PR to main first; #83 then merges main and re-runs. Cleaner scope, one more PR cycle (≈ +1 h).
  - C: owner waiver to merge #83 on this diagnosis (failures proven unrelated to M4). Not recommended: breaks the "full green run on the last commit" rule, and every later PR keeps hitting the race until the fix lands.
- Produced: this entry only (no spec, architecture, code or test change).
- Next: orchestrator → owner choice A/B/C; then tester (fix above) → verifier (red = 2 sends per forced key, green = 1; no expectation changed) → full green run on #83's head → merge → T5. Add this entry's link to #76 (root cause found; close it when the fix has 3 green runs).

#### owner · #76 harness fix scope · 2026-12-10
- Owner chose option A: the #76 harness fix (tester only, `supabase/tests/functions/admin-sql-concurrency.test.ts`: send each forced call once + a counting-fetch guard asserting exactly 1 POST per waiter key; red guard commit first, then the fix) lands on this branch and joins PR #83's scope. No expected value changes. #83 merges only after a full green run on its last commit and a verifier pass. Owner OK'd a #76 comment with the root cause and closing #76 after 3 green CI runs with the fix.

#### tester · #76 harness fix · 2026-12-10
- Read: CLAUDE.md, architecture.md (Test paths), this file (architect diagnosis 19fc418, owner option A 20c07f7); `admin-sql-concurrency.test.ts` (`client`, `checkIn` l.486, `waitBlockedOn04` l.445, A10 D1–D5, `waitBlocked05` l.1175, `forced16` l.1205, `viaRpc` l.1271, `rpc03`/`pause03`/`void03`, A16 end tally); postgrest-js 2.119.2 `dist/index.mjs` `then` l.393–463 and `fetchWithRetry` (Deno npm cache); supabase-js 2.119.2 `fetchWithAuth` (passes `global.fetch` through).
- Mechanism verified [Certain]: `PostgrestBuilder.then` starts `executeWithRetry()` (a new `fetch`) on every call; POST is never retried (`RETRYABLE_METHODS`), so 2 `.then()` = exactly 2 POSTs. Throwaway local probe (Deno + real supabase-js 2.119.2 against a local stub server, deleted afterwards): bare builder `.then` + `await` → sends 2, server hits 2, guard message `HTTP sends for key = 2 (want 1, #76)`; `Promise.resolve(builder)` → 1 / 1. Not affected: `pause03`/`void03`/`rpc03` (async), every `Promise.all([...])` call site (one `.then` per element).
- Produced (file `supabase/tests/functions/admin-sql-concurrency.test.ts` only):
  - 338a3d1 `test: #76 guard — exactly one POST per forced call (red)`: `countingFetch` (global `fetch` wrapper, counts POST `/rest/v1/rpc/*` by body `p_request_id`, delegates unchanged) + `countingClient()`; `p04`/`p05` (hence `a10`/`a16`) built with it; `assertSentOnce(key, label)` asserts `HTTP sends for key = n` equals 1 (0 also fails). Called right after the waiter's call settles, before `waiterProof` and before any replay of the same key: in `forced16` (every A16 forced case) and A10 D1, D2, D3 (a)+(b), D4 (a)+(b), D5. No assertion, expected value, iteration count or outcome set removed or changed.
  - 2275643 `test: #76 send each forced call once` — before/after:
    - `checkIn`: `a10.rpc('member_check_in', a) as unknown as Promise<Rpc>` → `Promise.resolve(a10.rpc('member_check_in', a)) as Promise<Rpc>`
    - `viaRpc`: `a16.rpc(c.fn, c.rpc) as unknown as Promise<Rpc>` → `Promise.resolve(a16.rpc(c.fn, c.rpc)) as Promise<Rpc>`
    - No other helper returns a builder to `waitBlocked05`/`waitBlockedOn04`; nothing else changed.
- **Red: run 48505846971** (ci.yml workflow_dispatch, head 338a3d1), `functions` job 149011501451: 17 failures, all in `admin-sql-concurrency.test.ts`; 16 are the guard `HTTP sends for key = 2 (want 1, #76)` at the first forced iteration of each case: A10 D1, D2, D3 (b), D4 (b), D5 (it.0); A16 AC-5 same edge, consecutive edges (A first), tea_done vs staff (member first), advance vs cancel (advance first), AC-11 cancel+refund vs refund (cancel first) (it.20); advance/cancel/refund ∥ center deactivate (a) (it.0); AC-14 lazy close vs staff cancel (check-in first) (it.0); AC-15 close_stale_visits vs staff action (it.5, the first one through `forced16`) and vs lazy close (job first) (it.0). The 17th, "A16 end … A16 centers 5..9: refunds 61 ≠ 60", is a consequence: the AC-11 forced case aborted at the guard after T1's committed cancel+refund, before its `q.refunds++` tally (l.1908). D3 (a)/D4 (a) (real Promises) passed the guard, as expected. Every other suite 0 failures. Reason: the guard, as stated; no syntax or setup error.
- **Green (head 2275643), 3 full runs, all 11 jobs success:** 48507017605 (functions job 149015457658), 48508179913 (job 149019462942), 48508197241 (job 149022954575); each functions job 463 tests, 0 failures, 130 `A16h waiter proof` lines. (PR-triggered run 48507030192 on the same head is also green.)
- State: #76 harness fix done; PR #83's last commit has full green runs. The answers asserted in every forced case are now the blocked waiter's own (the A16h proof is as strong as it reads).
- Assumptions: [Certain] red failed for the guard reason only (17th failure derived from it); [Certain] mechanism as the architect stated; [Likely] the #76 `forbidden`/unstored `center_inactive` flake is gone (it needs a second execution of the key, which can no longer happen; 3 green runs are evidence, not proof of a timing race's absence).
- Next: verifier (red 48505846971 `--log-failed`, green 48507017605 / 48508179913 / 48508197241, diff = this one test file, no assertion weakened) → orchestrator: #76 comment with root cause + 3 green runs, close #76 (owner OK'd) → PR #83 merge (owner) → T5.

#### verifier · #76 harness fix · 2026-12-10
- State: PASS. 338a3d1 + 2275643 `test:`, only `admin-sql-concurrency.test.ts` (+42/−4): counting fetch on the a10/a16 clients + `assertSentOnce` (0 sends fails) in forced16 and A10 D1–D5; fix = `Promise.resolve(...)` in `checkIn` and `viaRpc`; nothing removed or loosened. Red 48505846971: 16 × "HTTP sends for key = 2" + "refunds 61 ≠ 60", the latter because the guard stopped AC-11 before `q.refunds++` (l.1908), not a ledger fault. Green: 48507017605, 48508179913, 48508197241 (+ PR 48507030192, 48510623230), all 11 jobs, functions 463/0, 130 waiter proofs. PR #83 scope = Files that change + this owner-approved file. #76 closed with the root cause and these runs.
