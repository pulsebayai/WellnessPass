# Spec addendum 07-B: Guest visit
Intent: ./intent.md (approved 12 Dec 2026 11:05 IST; O-3 (a), O-4 (a), O-5 (a), O-7 (b), O-10 ruling) · Parent spec: ./spec.md (approved 12 Dec 11:32; A-6 (a), A-7 (a), D-65 decided in principle; its "07-B" and "[07-B addendum]" items are superseded by this file where they differ, see "Changes from the spec.md 07-B outline") · Status: **approved (owner, 15 Dec 2026, 14:56 IST)**; B-1..B-7 decided, cuts C-1 (no T18) and C-2 (no `errorCopy` `visitKind` variant), UX Q-B1..Q-B5 (a), T-B1..T-B11 as recorded · Date: 2026-12-15
Drafted by sdlc-architect (technical sections). UX: `spec-07b-ux.draft.md` (designer, 15 Dec), merged by the orchestrator. Test strategy: tester, after the merge.
Locks: 07 holds the schema lock and the architecture lock (roadmap.md l.2). architecture.md is **not** edited by this draft; its changes are listed under "Proposed architecture changes" and are applied after the spec gate.
Evidence tags: [Certain] (file:line) · [Likely] · [Uncertain]. Migration short names as spec.md: "M 0610" = `20261206000001_visits_orders.sql`, "M 1001" = `20261210000001_queue_states.sql`, "M 1002" = `20261210000002_queue_functions.sql`, "M 1003" = `20261210000003_close_stale_visits_job.sql`, "M 1101" = `20261211000001_staff_queue_extras.sql`, "M 1202" = `20261212000002_credit_adjustment.sql`, "M 1203" = `20261212000003_audit_read.sql`. "qa" = `supabase/functions/queue-action/index.ts`.

## User stories & acceptance criteria (07-B)
Personas as spec.md (S@A staff at active A, CA@A, PA without a center role, M member@A, SC staff at inactive C). "Nothing written" = no new row in `visits`, `orders`, `credit_ledger`, `credit_ledger_notes`, `audit_events`; for codes returned after the claim only the idempotency row is written (02 A-11 pattern). UX-AC-B* are the designer's (`spec-07b-ux.draft.md` §B9).

- **AC-B1 Create.** Given S@A (or CA@A through their center role), when they POST `queue-action` `{action:'guest', idempotencyKey, centerId:A, teaFlavorId|null, surprise, temperatureId, shakeId}` with a valid selection of active A menu items, then one transaction writes:
  - one `visits` row: `kind='guest'`, `membership_id` and `user_id` null, `center_id`=A, `status='active'`, `service_day` = A's center-local day, `token_no` = the next token of A's day from the **same** D-46 sequence as member check-ins, `request_id` = the key, `scan_to_submit_ms` null;
  - tea `queued` and shake `locked` orders with `user_id` null and the menu labels snapshotted ("Surprise me" resolved by the server, as 04);
  - **no** `credit_ledger` and no `credit_ledger_notes` row;
  - exactly one `audit_events` row: `actor_id`=caller, `actor_role` = the caller's active role at A (`staff` | `center_admin`), `action='visit.guest_created'`, `object_type='visit'`, `object_id`=the visit, `center_id`=A, `reason` null, `before` null, `after` exactly `{kind:'guest', token_no, service_day, tea_code, temperature_code, shake_code, surprise}` (no person, D-23), `request_id`=the key.

  Response 200 `{ok:true, visitId, centerId, tokenNo, serviceDay, acceptedAt, tea:{orderId, state:'queued', flavorId, label, temperatureLabel, surprise}, shake:{orderId, state:'locked', shakeId, label}}` (the 04 check-in body minus `centerName` and `balance`; UX §B11 item 3). All labels are the server-resolved snapshots written to the orders: with `surprise:true`, `tea.flavorId`/`tea.label` are the flavour the server actually picked [Certain: the copied `member_check_in` block, M 1002 l.832–835], and the app shows only these values (D-51).
- **AC-B2 Token sequence shared.** At one center on one service day, member check-in, guest, member check-in get tokens n, n+1, n+2; 20 concurrent guest creations and member check-ins at one center give distinct, gapless tokens (D-46 unchanged).
- **AC-B3 Refusals (each writes nothing unless marked stored).**

  | Case | Response | Stored |
  |---|---|---|
  | missing/malformed/expired/signed-out bearer | 401 `unauthorized` | — |
  | body not a JSON object ≤ 4 KB, missing/extra key, `centerId`/`idempotencyKey` not a UUID, a menu id neither null nor a UUID, `surprise` not boolean | 400 `invalid_request` | no |
  | `shakeId` null | 400 `shake_required` | no |
  | `temperatureId` null, or `surprise` = (`teaFlavorId` not null) | 400 `invalid_order` | no |
  | pending PIN change | 403 `pin_change_required` | no |
  | member, PA without a center role, CA/S of another center, SC (inactive center), unknown `centerId` | 403 `forbidden` | no |
  | center deactivated between authZ and the lock | 409 `center_inactive` | yes |
  | a chosen item inactive, of the wrong kind or of another center; or "Surprise me" with no active flavor | 409 `menu_item_unavailable` | yes |
  | same key, different body | 409 `idempotency_conflict` | — |
  | > 120 calls / 60 s per actor | 429 `rate_limited` | — |
  | token 10,000 of the day (D-46 cap) | 500 `error` (23514 raised, rolled back; UX Q-B1 (a)) | no |
- **AC-B4 Idempotent.** Same key + same body × 5 (sequential and concurrent): one visit, two orders, one audit row, identical bodies.
- **AC-B5 Queue, TV, audit read.** Guest orders move through every 05 edge via `advance` (staff complete the tea; `tea_done` by anyone → `not_found`). `staff_queue` rows of a guest visit have `visit_kind='guest'`, `member_name` null, `is_own` false, `refunded` false. `staff_unserved_visits` never lists a guest visit. `tv_board` shows guest tokens with no change to the function (same `pg_get_function_result`, same rows rule). `console_audit_events.visit_kind` = `'guest'` for the guest's visit/order rows (`subject_name` null, `token_no` set).
- **AC-B6 No refund, ever.** `cancel` of a guest visit with `refund:false` works as 05 (visit `cancelled`/`staff_cancelled`, open orders cancelled, one `visit.cancelled` row with `refund_entry_id` null). `cancel` with `refund:true`, and `refund`, on a guest visit → 409 `not_refundable` `{visitKind:'guest'}`, **not stored** (the kind is immutable), nothing written. `ledger.adjust` naming a guest visit → 400 `invalid_visit` (07-A, unchanged). DB backstop (as owner): any `credit_ledger` row naming a guest visit is refused — `debit`/`refund`/`adjustment` 22023 (`credit_ledger_reserved_types`, before the FK); the other types 23514 (`credit_ledger_shape`, `visit_id` must be null); with the trigger disabled 23503 (`credit_ledger_visit_fk`).
- **AC-B7 Visit end (D-54).** `private.close_stale_visits()` closes an active guest visit of an earlier center-local day (`cancelled`/`day_closed`, open orders cancelled, one system `visit.day_closed` row), locking the **visit** `FOR UPDATE SKIP LOCKED`; a guest visit locked by another transaction is skipped, never waited on. No lazy close for guests (no membership, no next check-in).
- **AC-B8 Shape backstop (DB, as owner).** Refused at insert or commit: a `guest` visit with a membership or user (23514 `visits_kind_shape`); a `member` visit without one (23514); a visit whose `center_id` is not a center (23503 `visits_center_fk`); an order on a guest visit with a non-null `user_id`, or on a member visit with another or a null `user_id` (23514 `orders: user does not match the visit`); an order whose `center_id` differs from its visit's (23503 `orders_visit_center_fk`); a guest visit without exactly one tea and one shake, with any ledger row, or without its `visit.guest_created` audit row (23514 at commit, `visits_complete`); an UPDATE of `visits.kind` (42501). Member visits keep the 04 rule and message verbatim (`visits: a visit needs one tea, one shake and one debit`).
- **AC-B9 Isolation.** M, MAB, T, anon: 0 guest rows in `visits`, `orders`, `my_visits`, `ledger_history` (anon 42501). S/CA@A: A's guest rows in `visits`, `orders`, `staff_queue`; CB: none of A's. PA: all. anon `tv_board(A)` shows the guest's token rows only (no id). EXECUTE on `queue_create_guest_visit`: service_role only.
- **AC-B10 Member visits unchanged.** Every 04/05/07-A invariant still holds for `kind='member'`; every existing pgTAP/Deno/Vitest/jest-expo/Playwright/Maestro test is green except the rows in "Existing tests that change". T7, T10, T11, T16 stay within their gates.
- **AC-B11 Nightly.** Reconciliation part 1 (member visits) and part 7 (guest visits) report 0 mismatches on dev.
- **AC-B12 Downs.** The 07-B down test (B-3) shows M5.down → M4.down restore the 07-A catalog on a stack with **no** guest visit, that M4.down refuses (and changes nothing) when a guest visit exists, and that M4 + M5 re-apply cleanly.
- **AC-B13 Android.** `mobile-native-unchanged` green (no native dependency, no `app.json` change); the 07-B labelled `mobile-e2e` run builds the E2E APK once (fingerprint changed, expected) and runs the guest flows.

## Functional requirements
- **FR-B1** `visits.kind` (`member` | `guest`); guest visits have no membership and no user; DB shape, FKs and the deferred completeness check per kind (M4).
- **FR-B2** One writer, `public.queue_create_guest_visit`, behind `queue-action` action `guest` (D-22: authZ, mutation, exactly one audit row, idempotency, one transaction).
- **FR-B3** Guest-aware writers: `queue_cancel_visit`, `queue_refund_visit` (refusal), `close_stale_visits` (lock path). `queue_advance_order`, `member_complete_tea`, `member_check_in`, `admin_adjust_credits`, `close_visit`, `day_close_visit` unchanged (B-6).
- **FR-B4** Reads: `staff_queue`/`staff_unserved_visits` + `visit_kind` (unserved: members only), `console_audit_events` + `visit_kind`. `tv_board`, `my_visits`, `ledger_history`, RLS policies unchanged.
- **FR-B5** `@wp/domain`: `QUEUE_ACTIONS` + `guest`, `QueueRequest` guest variant + exact key set, `STAFF_QUEUE_COLUMNS` + `visit_kind`, `LEDGER_ENTRY_TYPES` + `adjustment`, `ADJUSTMENT_MAX`, `isValidAdjustment`, ledger labels for `adjustment` (console "Adjustment", Android "Correction") (B-2).
- **FR-B6** Mobile: guest entry point and sheet, "Guest" tag, guest cancel mode, "Correction" + token on adjustment rows (designer §B1–§B7). Web: audit log guest rows (§B8.1).
- **FR-B7** Nightly: the reconciliation split (O-10; B-4). No new timing gate (C-1).

## Non-functional requirements
- **Performance.**
  - **No T18 (cut C-1, owner 15 Dec 14:56).** No new nightly timing gate for guest creation: T7 already times the same statements (`member_check_in`: menu resolution, token lock, visit + two orders) and T12 the `queue-action` HTTP path; the D-62 gate list is unchanged.
  - **T10/T11/T14/T16 unchanged** in query and limit. `staff_queue` gains one column read from the already-joined visit row; `staff_unserved_visits` gains one equality filter. `tv_board` is untouched.
  - **Insert cost.** One more unique index on `visits` (`visits_center_ident (id, center_id)`), two FK checks per visit/order insert (PK probes), one PK probe in `orders_before_insert`, one `audit_events_object` probe at commit for guest visits only [Certain: index `audit_events_object (object_type, object_id)` M 0102 l.30].
- **Reconciliation (nightly, read-only, all of dev; O-10 ruling + B-4).**
  - **Part 1 (AC-2), member visits only** (O-10): per center count(debit) = count(`kind='member'` visits); every member visit exactly one −1 debit at its own membership and center; no debit without its visit; no debit naming a guest visit.
  - **Part 7 (new, guest), one gate per sub-part, counts only:** (7a) guest visits with ≥ 1 `credit_ledger` row naming them = 0; (7b) guest visits without exactly one tea and one shake order, or with an order whose `user_id` is not null or whose `center_id` differs = 0; (7c) guest visits without exactly one `visit.guest_created` audit row (`object_type='visit'`, `object_id`=visit, `after->>'token_no'` = its token), plus `visit.guest_created` rows naming no guest visit = 0. Prints `r7a|<mismatches>|<guest visits>` etc.
  - **B-4 (a), stricter:** part 3 counts refunds against cancelled **member** visits; 6d counts credit-backs against **member** visits. Parts 2, 4, 5, 6a–6c unchanged (part 4 and 5 already cover guests: order-state shapes and stale active visits).
- **Concurrency (binding lock orders; supersedes spec.md NFR "07-B, guest writers" where they differ).**

  | Path | Lock order |
  |---|---|
  | `queue_create_guest_visit` (new) | idempotency key → center `FOR SHARE` → `pg_advisory_xact_lock(4, hashtext(center_id::text \|\| service_day::text))` (the D-46 key) → inserts (FK `FOR KEY SHARE` on the held center row, on its own new visit row, on menu rows) |
  | `queue_advance_order`, `queue_cancel_visit` on a guest visit | idempotency key → (membership lock on a null id: locks nothing [Certain: M 1002 l.179–180, l.440]) → center `FOR SHARE` → visit `FOR UPDATE` → orders `FOR UPDATE` (tea, shake). **The visit row is the guest visit's serialisation point.** |
  | `queue_refund_visit`, `cancel(refund:true)`, `tea_done` on a guest visit | refused before the claim; no lock |
  | `close_stale_visits` guest branch | visit `FOR UPDATE SKIP LOCKED` → (inside `close_visit`) visit again (held) → orders `FOR UPDATE`; never a center, never an advisory lock |
  | unchanged | `member_check_in`: key → membership → center `FOR SHARE` → (own stale visit → orders) → advisory; 05 queue actions on member visits: key → membership → center → visit → orders; `close_stale_visits` member branch: membership `SKIP LOCKED` → visit → orders; `admin_adjust_credits`: key → membership → center `FOR SHARE`; `admin_set_center_active`: center `FOR UPDATE` only [Certain: `20261201000003_admin_functions.sql` l.44, l.55] |

  **Deadlock-freedom argument.** Every blocking acquisition respects one global partial order: membership < center < advisory(4) < rows inserted in the same transaction, and membership < visit < orders, center < visit. Check:
  1. Nothing locks a center after a visit, an order or the advisory lock (the close job never locks a center [Certain: M 1003, 0036 l.683–689 catalog], `day_close_visit` only inserts an audit row).
  2. Nothing locks a membership after a center, a visit or the advisory lock (guest paths take no membership; member paths take it first).
  3. The only advisory-lock holders are `member_check_in` and `queue_create_guest_visit`; after it they only insert new rows (whose FK `KEY SHARE` targets are a center row they already hold in `SHARE`, their own uncommitted visit, and menu rows). `KEY SHARE` conflicts only with `FOR UPDATE`; the only `FOR UPDATE` on a center is `admin_set_center_active`, which holds nothing else and cannot hold it while either caller holds `SHARE`; no menu writer holds a menu row while waiting on anything (`ops_upsert_menu_item` is one statement).
  4. Orders are locked only by holders of their visit's lock (every writer: visit, then orders), so the job's blocking `FOR UPDATE` on orders inside `close_visit` waits only on a transaction that waits on nothing the job holds.
  5. `SKIP LOCKED` never waits. The job's later blocking visit lock (member branch) is on a visit whose membership it holds, which nobody else can hold without that membership.
  6. Guest and member paths share only the center row (`SHARE`, compatible) and the advisory key (one holder, which then waits on nothing held by the other).

  The new FKs add no wait: `visits_center_fk` takes `KEY SHARE` on a center already held in `SHARE` by both visit inserters; `orders_visit_center_fk` targets the inserter's own new visit. Visit/order UPDATEs change no key column (identity trigger), so no RI lock is taken on update. `visits_one_active` (membership_id, nulls distinct) never conflicts for a guest, so `member_check_in`'s `unique_violation` handler stays unreachable [Certain by construction; architecture.md "07 re-checks it when it adds visit writers" → closed].
  The forced/sampled races the tester derives: guest ∥ guest, guest ∥ member check-in (same center, same day: tokens), guest ∥ `admin_set_center_active(false)` (both orders: `center_inactive` stored, or created before), guest advance/cancel ∥ `close_stale_visits` (job skips a held visit; job first → `visit_not_active`), guest cancel ∥ guest advance (compare-and-set as 05). No 40P01 in any iteration.
- **Security.** `queue-action` unchanged in auth (`verify_jwt:false`, Bearer shape check before `getUser` [Certain: qa l.152–157], 120/60 s per actor, ≤ 4 KB, no CORS). `queue_create_guest_visit`: SECURITY DEFINER, `search_path ''`, EXECUTE service_role only (no anon/authenticated; D-60 anon set unchanged). AuthZ in SQL only (`user_center_ids(p_actor, '{staff,center_admin}')`: active role, active center, no pending PIN [Certain: `20261201000001_centers_roles.sql` l.127–137]). `centerId` is input, never authZ (A-6).
- **Privacy.** A guest has no identifier (O-4 (a)): no name, phone or free text in the request, the rows or the audit row. Audit `after` holds codes and the token only (D-23 checks unchanged). Function logs: fixed text, codes, statuses (D-32).
- **Reliability (D-48).** Same key + same body only after no answer (network error, the 10 s `QUEUE_ACTION_TIMEOUT_MS` [Certain: `packages/domain/src/queue.ts` l.34], 5xx); a new key after any definite answer, "Change drinks", or closing the sheet (UX Q-B2 (a)). No offline queue. A duplicate guest visit is possible when the sheet is closed (or "Change drinks" pressed) after no answer although the first call had committed: the next press uses a new key. The Queue notice tells staff to check the Tea queue first; a duplicate is cancelled by staff with no ledger effect, and the audit log (`visit.guest_created`, actor and token) is the control (Risk 5).
- **Accessibility.** The designer's (§B9). Status by text + glyph, never colour; ≥ 48 dp.

## Data model changes
Postgres 17. **Two migrations**, names fixed; the builder may only bump the date so they sort after `20261212000003`. Each has `supabase/migrations/down/<name>.down.sql` (required by `02_app_role.test.sh` [Certain: l.143–144]). **No sequence** (A-37: nothing to revoke). **No new advisory-lock class.** **No new private helper and no new trigger function** (0009/0028/0037 exact sets stay as they are; see "Existing tests that change" → pins kept). Comments inside function bodies must not contain the words `for share`, `key share` or `insert into public.visits` (pgTAP 0036 scans `prosrc`; see "Plan-choice pins").

### M4 `20261215000001_guest_visits.sql`
Part order: type → columns → constraints → trigger functions. M4 alone leaves the system working: no writer creates a guest until M5.
```sql
-- 07-M4 guest visits (07-B spec addendum "Data model"; D-65). A visit is a member visit (membership + user, the
-- 04 model) or a guest visit (no membership, no user, no ledger row). Existing rows become 'member' by the default
-- (no rewrite: constant default). No sequence (A-37), no grant change on tables.

create type public.visit_kind as enum ('member', 'guest');
grant usage on type public.visit_kind to authenticated, service_role;

alter table public.visits add column kind public.visit_kind not null default 'member';
alter table public.visits alter column membership_id drop not null, alter column user_id drop not null;
alter table public.orders alter column user_id drop not null;

-- member ⇔ membership + user; guest ⇔ neither (the 04 membership FK is MATCH SIMPLE, so it is skipped for guests).
alter table public.visits add constraint visits_kind_shape check (
  (kind = 'member') = (membership_id is not null) and (membership_id is null) = (user_id is null));
-- The center was enforced only through the membership FK (M 0610 l.41–42); a guest visit needs its own.
alter table public.visits add constraint visits_center_fk foreign key (center_id)
  references public.centers (id) on delete restrict;
alter table public.visits add constraint visits_center_ident unique (id, center_id);
-- The 04 order FK (visit_id, user_id, center_id) is skipped for a null user_id; this one ties every order to its
-- visit and center.
alter table public.orders add constraint orders_visit_center_fk foreign key (visit_id, center_id)
  references public.visits (id, center_id) on delete restrict;
```
**Trigger functions** (`create or replace`; triggers unchanged; ACL restated, stricter than 04 by adding service_role as the 05 I-6 pattern):
- `private.visits_before_update()`: the 05 body verbatim [Certain: M 1001 l.143–166] with `new.kind`/`old.kind` appended to both row constructors of the identity check (same message, 42501).
- `private.orders_before_insert()`: the 05 body verbatim [Certain: M 1001 l.65–97] with this block inserted after the `orders: initial state` check and before the timestamp assignments (so every 04/05 message keeps its precedence; an unknown `visit_id` still reaches the FK, 23503):
  ```sql
  -- 07-B: an order carries its visit's user (null for a guest visit).
  if exists (select 1 from public.visits v where v.id = new.visit_id and v.user_id is distinct from new.user_id) then
    raise exception 'orders: user does not match the visit' using errcode = '23514';
  end if;
  ```
- `private.visits_check_complete()` (behind the unchanged deferred trigger `visits_complete`):
  ```sql
  create or replace function private.visits_check_complete() returns trigger
  language plpgsql security invoker set search_path = '' as $$
  begin
    -- 07-B guest visit: one tea, one shake, no ledger row and its creation audit row (D-65).
    if new.kind = 'guest' then
      if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
         or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
         or exists (select 1 from public.credit_ledger e where e.visit_id = new.id)
         or not exists (select 1 from public.audit_events a
                         where a.object_type = 'visit' and a.object_id = new.id
                           and a.action = 'visit.guest_created') then
        raise exception 'visits: a guest visit needs one tea, one shake, no ledger row and its audit row'
          using errcode = '23514';
      end if;
      return null;
    end if;
    -- member visit: the 04 rule verbatim (M 0610 l.253–260)
    if (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'tea') <> 1
       or (select count(*) from public.orders o where o.visit_id = new.id and o.kind = 'shake') <> 1
       or (select count(*) from public.credit_ledger e
            where e.visit_id = new.id and e.entry_type = 'debit' and e.quantity = -1
              and e.membership_id = new.membership_id) <> 1 then
      raise exception 'visits: a visit needs one tea, one shake and one debit' using errcode = '23514';
    end if;
    return null;
  end;
  $$;
  ```
- Restated for all three: `revoke execute on function <f>() from public, anon, authenticated, service_role;`.

Notes [Certain unless tagged]:
- `visits_one_active` is **unchanged** (partial unique on `membership_id`, nulls distinct): guests have no one-active rule. Duplicates are stopped by the idempotency key and the disabled-until-answered button (UX §B2.4).
- `credit_ledger_visit_fk (visit_id, membership_id) → visits (id, membership_id)` [M 0610 l.204–205] with `credit_ledger.membership_id NOT NULL` [`20261204000001_memberships_ledger.sql` l.63] can never match a guest visit: the ledger side of "no ledger row for a guest" is structural; the `visits_complete` guest branch is the commit-time backstop.
- RLS is unchanged: the member branches compare `user_id = auth.uid()` (null for guests → no member read) [M 1001 l.291–303].
- Validation of the new CHECK and FKs scans `visits`/`orders` once (dev: thousands of rows, < 1 s [Likely]); each statement takes a short `ACCESS EXCLUSIVE`/`SHARE ROW EXCLUSIVE` lock. Run `db push` outside counter hours on staging/prod.

### M5 `20261215000002_guest_functions.sql`
Part order: 1 `queue_create_guest_visit` → 2 `queue_cancel_visit` → 3 `queue_refund_visit` → 4 `close_stale_visits` → 5 `staff_queue`, `staff_unserved_visits` → 6 `console_audit_events`.

**Part 1 `public.queue_create_guest_visit`** (`plpgsql`, SECURITY DEFINER, `search_path ''`; revoke EXECUTE from public, anon, authenticated; grant service_role). Signature `(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_id uuid, p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid) returns jsonb`. Steps (05 order; **bold** = stored):
0. `p_actor`, `p_request_id`, `p_request_hash` (`^[0-9a-f]{64}$`) or `p_center_id` null → `invalid_request`.
1. `public.idempotent_response(p_actor, p_request_id, p_request_hash)` → replay.
2. `private.user_pin_pending(p_actor)` → `pin_change_required`.
3. Not stored, in order: `not (p_center_id = any (array(select private.user_center_ids(p_actor, '{staff,center_admin}'))))` → `forbidden`; `p_shake_id` null → `shake_required`; `p_surprise` null or `p_temperature_id` null or `p_surprise = (p_tea_flavor_id is not null)` → `invalid_order` (the `member_check_in` rule [Certain: M 1002 l.786–791]).
4. `private.idem_claim(p_actor, p_request_id, 'visit.guest', p_request_hash)`.
5. `select * into v_center from public.centers c where c.id = p_center_id for share;` not active → **`center_inactive`**. Menu resolution: the `member_check_in` block verbatim with `v_center.id` [Certain: M 1002 l.831–848] → **`menu_item_unavailable`**. Token: verbatim [Certain: M 1002 l.850–854] (`private.service_day(v_center.timezone, v_now)`, the class-4 advisory lock, `max(token_no) + 1` over **all** visits of the center and day). Then:
   ```sql
   insert into public.visits (kind, membership_id, user_id, center_id, service_day, token_no, status, accepted_at,
                              scan_to_submit_ms, request_id)
   values ('guest', null, null, v_center.id, v_day, v_token, 'active', v_now, null, p_request_id)
   returning id into v_visit;
   ```
   Orders: the two `member_check_in` order inserts verbatim [M 1002 l.877–884] with `user_id` null. **No ledger insert.** No `unique_violation` handler (the token is serialised by the advisory lock; any violation is a bug → raise → 500, as 04).
6. `v_role` := the actor's active `staff`/`center_admin` role at the center (the 05 `select ra.role::text … revoked_at is null` [Certain: M 1002 l.456–458]); one audit row as AC-B1.
7. Response as AC-B1 → `private.idem_complete` → return.

A role revoked between step 3 and step 6 leaves `v_role` null; the audit insert then fails NOT NULL and the call rolls back (500, no answer; the retry gets `forbidden`) — the same window as every 05 writer [Likely; accepted].

**Part 2 `public.queue_cancel_visit`** (`create or replace`, same signature, attributes, grants): the 05 body verbatim [Certain: M 1002 l.384–508] plus, in step (3) right after the `forbidden` check:
```sql
  if p_refund and v_visit.kind = 'guest' then
    return jsonb_build_object('ok', false, 'code', 'not_refundable', 'visitKind', 'guest');
  end if;
```
Without a refund the guest cancel runs the 05 path unchanged (the membership lock on a null id locks nothing; `close_visit` locks visit → orders).

**Part 3 `public.queue_refund_visit`** (`create or replace`): the 07-A body verbatim [Certain: M 1202 l.278–391] plus the same block (without `p_refund and`) right after its `forbidden` check (before the D-41 check at M 1202 l.318). Without it a guest refund would reach the ledger insert with a null membership → 23502 → 500.

**Part 4 `private.close_stale_visits()`** (`create or replace`; grants restated: revoke from public, anon, authenticated, service_role). The 05 body verbatim [Certain: M 1003 l.14–48] with the lock line [l.29] replaced by:
```sql
    if r.membership_id is null then
      perform 1 from public.visits v where v.id = r.id for update skip locked;          -- guest visit (07-B)
    else
      perform 1 from public.center_memberships m where m.id = r.membership_id for update skip locked;
    end if;
```
The re-read and `day_close_visit(r.id, 'schedule')` are unchanged. The cron job (`wp-close-stale-visits`) is not re-scheduled (M5 does not call `cron.schedule`), so CI's cron switch-off is unaffected.

**Part 5 views** (`create or replace`; `security_invoker = true` restated; grants restated: revoke all from anon, authenticated, service_role; SELECT to authenticated, service_role). Both: the 05-M4 text verbatim [Certain: M 1101 l.31–68] with two edits — `is_own` becomes `coalesce(v.user_id = (select auth.uid()), false) as is_own`, and `v.kind as visit_kind` is appended **after** `refunded` (24th column). `staff_unserved_visits` also gets `and v.kind = 'member'` in its `where`. `queue_visit_extras` is unchanged: it inner-joins `center_memberships` [Certain: M 1101 l.21], so a guest row gets `member_name` null and `refunded` false through the left join.

**Part 6 `public.console_audit_events`** (`create or replace`, `security_invoker = true`, grants restated as M 1203 l.56–57): the 07-A text verbatim [Certain: M 1203 l.28–54] with `, vi.kind as visit_kind` appended as the last column.

### Grants summary (07-B)
| Object | anon | authenticated | service_role |
|---|---|---|---|
| type `visit_kind` | (PUBLIC default, as the 04 types) | USAGE | USAGE |
| `visits`, `orders` | unchanged (nothing) | unchanged (SELECT under RLS) | unchanged (SELECT) |
| `queue_create_guest_visit` | no | no | EXECUTE |
| `queue_cancel_visit`, `queue_refund_visit` (restated) | no | no | EXECUTE |
| `private.close_stale_visits`, `visits_check_complete`, `orders_before_insert`, `visits_before_update` | no | no | no |
| `staff_queue`, `staff_unserved_visits`, `console_audit_events` (restated) | nothing | SELECT | SELECT |

### Down scripts (dev/staging only; **one-way once an environment holds a guest visit**, 05 F1)
- **`…02.down` (M5):** drop `queue_create_guest_visit`; restore `queue_cancel_visit` (M 1002 l.384–511), `queue_refund_visit` (M 1202 l.278–391), `close_stale_visits` (M 1003 l.14–49, without `cron.schedule`) verbatim with grants; drop and recreate `staff_queue` and `staff_unserved_visits` from M 1101 and `console_audit_events` from M 1203 with grants (a view column cannot be removed by `create or replace`; nothing depends on the three views [Likely; the tester checks `pg_depend`]).
- **`…01.down` (M4):** first a guard, then the restores (order matters):
  ```sql
  do $$ begin
    if exists (select 1 from public.visits where kind = 'guest') then
      raise exception 'M4 down refused: guest visits exist (one-way; fix forward)' using errcode = '55000';
    end if;
  end $$;
  ```
  then restore `visits_before_update` and `orders_before_insert` (M 1001 bodies) and `visits_check_complete` (M 0610 l.250–262) verbatim with revokes; drop constraints `orders_visit_center_fk`, `visits_center_ident`, `visits_center_fk`, `visits_kind_shape`; `alter … set not null` on `visits.membership_id`, `visits.user_id`, `orders.user_id`; drop column `visits.kind`; drop type `visit_kind`. Never deletes a row (D-38).
- **Emergency stop without a down:** a fix-forward migration `revoke execute on function public.queue_create_guest_visit(…) from service_role;` — `queue-action` `guest` then answers 500 (no answer; staff see "We couldn't confirm the guest visit") and every other path keeps working. Re-grant to restore.
- **Rollback test:** B-3.

## Existing code affected
Every 04/05/07-A writer and reader that touches `visits`/`orders` or assumes a membership:

| Object (file) | Assumes a membership? | 07-B change |
|---|---|---|
| `member_check_in` (M 1002 l.723–911) | yes (own) | **none**: inserts without `kind` → `member`; its token `max+1` already counts guest tokens [Certain: l.853–854]; lazy close only its own membership's visit [l.807–813] |
| `queue_advance_order` (M 1002 l.118–234) | locks `v.membership_id` | **none** (B-6): null id locks nothing [l.179–180] |
| `member_complete_tea` (M 1002 l.243–331) | `v.user_id = p_actor` | **none**: guests → `not_found` [l.274] |
| `queue_cancel_visit` (M 1002 l.384–508) | refund insert uses membership | **guest + refund → `not_refundable`** before the claim |
| `queue_refund_visit` (M 1202 l.278–391) | yes | **guest → `not_refundable`** before the claim |
| `close_visit`, `day_close_visit` (M 1002 l.348–380, l.691–712) | no | none |
| `close_stale_visits` (M 1003) | locks membership; a null id **skips guests forever** [Certain: l.29–32] | **guest lock branch** |
| `admin_adjust_credits` (M 1202) | yes | none: guest visit → `invalid_visit` [l.197] |
| `credit_ledger_reserved_types`, `…_refund_complete`, `…_adjustment_complete` | yes | none (guest visits never match `v.membership_id = new.membership_id`) |
| `visits_check_complete`, `orders_before_insert`, `visits_before_update` | 04 rule per visit | **guest branch / user match / `kind` immutable** |
| `orders_before_update`, `visit_state_check` | no | none |
| RLS `visits_select`, `orders_select` (M 1001 l.290–303) | member branch by user | none |
| `queue_visit_extras`, `queue_member_name`, `visit_refunded` | inner join / by id | none (null / false for guests) |
| `staff_queue`, `staff_unserved_visits` (M 1101) | `is_own` null for guests | **+ `visit_kind`, coalesced `is_own`, unserved members only** |
| `my_visits`, `ledger_history` | by user / by ledger | none |
| `tv_board` (M 1002 l.660–680), `tv_settings` | no | none |
| `console_audit_events` (M 1203) | left joins | **+ `visit_kind`** |
| qa `index.ts` | — | `STATUS` + `shake_required: 400`, `invalid_order: 400`, `menu_item_unavailable: 409`; `callAction` case `guest` → `queue_create_guest_visit` (`p_center_id`, `p_tea_flavor_id`, `p_surprise`, `p_temperature_id`, `p_shake_id`); after `validateQueueRequest`, a `guest` body also passes `validateOrderSelection` from `_shared/checkin.ts` (codes `shake_required`/`invalid_order`, 400, before any SQL) |
| `packages/domain/src/queue.ts` ⇄ `_shared/queue.ts` | — | `QUEUE_ACTIONS` + `'guest'`; `QueueRequest` + `{action:'guest'; idempotencyKey; centerId; teaFlavorId: string\|null; surprise: boolean; temperatureId: string\|null; shakeId: string\|null}`; `KEYS.guest` = the 7 keys; guest branch: `centerId` UUID, the three ids UUID or null, `surprise` boolean, else `invalid_request`; `STAFF_QUEUE_COLUMNS` + `'visit_kind'` (last). **Stays import-free** [Certain: `domain-sync.test.sh` l.19–21], so the selection rules are not copied into it |
| `packages/domain/src/credits.ts` ⇄ `_shared/credits.ts`, `ledgerCopy.ts` | — | B-2 |
| `apps/web/lib/adjustment.ts` | — | keeps its exports; `ADJUSTMENT_MAX`/`isValidAdjustment` re-exported from `@wp/domain`; `consoleLedgerLabel` may delegate to `ledgerEntryLabel` (B-2 (a)) |
| `apps/web/lib/audit-copy.ts`, `audit-query.ts`, `components/console/AuditLogTable.tsx` | — | `visit.guest_created` label/summary, `visit_kind` in the select, "Guest · token" (UX §B8.1); `AuditRow.visit_kind` optional |
| `apps/mobile/src/lib/supabase.ts` (`StaffQueueRow` l.116–141) | — | `visit_kind?: 'member' \| 'guest'` (**optional**, undefined = member, 05 P-18 rule; keeps every existing row fixture type-valid) |
| `apps/mobile/src/lib/queue.ts` | — | none required: `fetchStaffQueue` selects `STAFF_QUEUE_COLUMNS` [l.17–26], `fetchUnservedVisits` `*` [l.29–39], `invokeQueueAction` is action-agnostic |
| `apps/mobile/src/lib/menu.ts` | — | reused: `fetchMenu` filters `is_active` [Certain: l.9–18], which matters because staff RLS returns inactive items too [M 1001 l.304–309] |
| `apps/mobile` components | — | new `GuestVisitSheet`, `GuestTag`; `QueueScreen`, `QueueOrderCard`, `WaitingForTeaCard`, `CancelSheet`, `LedgerList` (designer §B12) |
| `scripts/tests/volume-timing.test.sh` (tester) | — | part 1 member-only, part 7, B-4 (no T18, C-1) |
| `.github/workflows/ci.yml` | — | B-3 (a): `db` job step "Migration test 07-B downs" + cron re-disable (never batched) |
| `docs/test-data.md` | — | guest visits only at throwaway `e2e-tmp-*` centers or the new reusable hosted center `e2e-guest-n` (T-B10; never at `e2e-queue-n`, whose closing `reconcile05` counts every visit of its center); never left active (served or cancelled in the test) |

## Backward compatibility & data migration
- **No data rewritten.** Existing visits get `kind='member'` by the constant default; every existing row satisfies the new CHECK and FKs (members have a membership, user and a valid center; orders carry their visit's user and center) [Certain: 04 FKs].
- **Old staff JS (05/06 bundle) with the new DB** (devices not yet updated): guest rows appear in the queue with no name line and no "Guest" tag [Certain: `WaitingForTeaCard.tsx` l.76 hides a null name]; advancing works; the old `CancelSheet` offers Refund on a guest — the server answers `not_refundable` (409) and nothing is written; old JS cannot create guests. Not served never lists guests (server filter). Acceptable for the hours between deploy and the EAS update [Likely].
- **New JS with the old function** (EAS update before `queue-action` deploys): `guest` → 400 `invalid_request`. The deploy order prevents it.
- **Old web with new DB:** the audit log shows "Other change" for `visit.guest_created` and "—" as About until the new web deploys.
- **Android 1.1.0 members:** unaffected until the update; then adjustments read "Correction" with the token (O-7 (b)).
- **Deploy order (07-B):** `db push` (M4 → M5) → functions (`queue-action`) → web → EAS Update `dev`/`staging`/`production` channels (JS only: no native dependency, no `app.json` change, runtime `appVersion` 1.1.0 unchanged, so no new APK for devices).
- **Downs one-way** once a guest visit exists (M4.down refuses).

## API / interfaces
### `queue-action` action `guest` (POST; unchanged auth, rate limit, body limit, hashing)
```json
{ "action": "guest", "idempotencyKey": "<uuid>", "centerId": "<uuid>", "teaFlavorId": "<uuid>|null",
  "surprise": false, "temperatureId": "<uuid>", "shakeId": "<uuid>" }
```
- Exactly these 7 keys (missing or extra → `invalid_request`). `teaFlavorId` is sent as `null` (never omitted) when `surprise` is true, so a retry hashes identically (D-48: the hash covers the body as sent).
- `request_hash` = SHA-256 of the canonical body without `idempotencyKey` [Certain: qa l.48–63].
- 200: AC-B1. Errors: AC-B3 (bodies verbatim from SQL `{ok:false, code, …}`; Edge-level codes `{ok:false, code}`).
- **`cancel`/`refund` on a guest:** 409 `{ok:false, code:'not_refundable', visitKind:'guest'}` (not stored). Existing 05 bodies unchanged.

### Error codes (07-B)
| Code | HTTP | Where | Stored |
|---|---|---|---|
| `shake_required`, `invalid_order` | 400 | `guest` (Edge, via `validateOrderSelection`; SQL repeats them, not stored) | no |
| `menu_item_unavailable` | 409 | `guest` | yes |
| `not_refundable` `{visitKind:'guest'}` | 409 | `cancel` (refund:true) / `refund` on a guest visit | no |
| reused | | `invalid_request`, `unauthorized`, `forbidden`, `pin_change_required`, `center_inactive`, `idempotency_conflict`, `rate_limited`, `error` | as 05 |

### Mobile client contract (staff app)
- **Center (A-6, D-29 amendment):** `centerId` = the center the Queue screen shows (the staff active-center preference, already checked against the user's own assignments by the screen; 05 §1). Never a route param (D-51): the sheet has no route and no params; `wellnesspass://queue?guest=…` opens nothing (UX-AC-B19). SQL decides `forbidden`/`center_inactive`.
- **Menu:** `fetchMenu(centerId)` (active items only, 10 s read limit, D-53).
- **Keys (D-48, aligned with UX Q-B2 (a)):** `uuid.v4()` from `expo` (no new dependency), made on the press. After no answer (network, abort, 10 s `QUEUE_ACTION_TIMEOUT_MS`, 5xx) the key is kept **only while the sheet stays open**: "Try again" re-sends the same key and the identical body. The key is dropped on any definite answer, on "Change drinks", and when the sheet is closed; a re-opened sheet always gets a new key, and after closing on no answer the Queue notice warns staff to check the Tea queue for a new guest token first (UX §B4). The key is never kept across re-opening (UX Q-B2 (c) rejected: a second real guest with the same drinks would replay the first guest's token). One request in flight; the button stays disabled until an answer. Duplicate-guest risk and control: Risk 5.
- **Refusal copy (cut C-2, owner 15 Dec 14:56):** `not_refundable` `{visitKind:'guest'}` (only a forged or stale-JS call can get it) shows the existing generic 05 `not_refundable` copy from `errorCopy` (`queue` surface); **no** `ErrorCopyContext.visitKind` and no `errorCopy` change. The body keeps `visitKind` (API contract, tests). No new error code: `not_refundable` is already in `ERROR_CODES` [Certain: `errorCopy.ts` l.58] and `API_CODES` [Certain: `errorCopy.test.ts` l.28].
- **Adjustment token (UX §B11 item 9):** confirmed [Certain]: `ledger_history.visit_token_no` is set for every row with a `visit_id`, adjustments included (M 0610 l.301, kept by M 1202 part 9), and Android already selects it (`apps/mobile/src/lib/wallet.ts` l.7–8). `LedgerList` only has to show it for `adjustment` as for `debit`/`refund` (l.53); no read or migration change.
- **Time limits (D-53):** `invokeQueueAction` (10 s own abort, region `ap-south-1`); the shared client's Functions backstop (20 s) stays behind it.
- **Display:** the token and drink labels come from the 200 body only; nothing is shown, vibrated or written from a param (D-51). The Queue re-reads once after the 200.
- **Validation before sending:** `validateOrderSelection` (`@wp/domain` `checkin.ts` l.47–54) — UX §B2.3.

## UX flows & screens
(designer, 15 Dec; merged by the orchestrator. Codes and names: the architect's API section wins.)
_Designer, 15 Dec 2026. Branch `feat/07-admin-override-guest-b`. The architect's `spec-07b.md` (API, codes, column names) wins on every name; names marked "proposed" are requests to the architect (§B11). This draft replaces spec.md UX §4 and refines UX-AC-23..28 (map in §B9). No code, test, data model or `spec-07b.md` edit._

**Binding inputs.**
- Intent gate (owner 12 Dec 11:05): O-3 (a) staff on mobile at the counter; O-4 (a) no guest identifier, token only; O-5 (a) "Guest" shown in the staff queue; O-7 (b) Android label for adjustments ships with 07-B.
- Spec gate (owner 12 Dec 11:32): UX Q-4 (a) "Add guest" in the Queue header; A-6 (a) the guest action carries the Queue's center; A-7 (a) `visits.kind`, guests have null membership and user.
- spec.md: AC-B1..B6, "07-B data model", API "Mobile (07-B) `queue-action` action `guest`", UX §2c/§2d (audit), §4a–§4h (my 12 Dec sketch).
- architecture.md: accessibility (text + icon, never colour alone; staff targets ≥ 48 dp, queue actions ≥ 56 dp), D-46, D-48, D-51, D-53, D-55, D-56, D-57, D-60.
- Code read: `QueueScreen`, `QueueOrderCard` (`useCardAction`, `QueuePrimary`, `StaffPill`, `MoreButton`), `WaitingForTeaCard`, `CancelSheet`, `NotServedScreen`, `QueueMoreSheet`, `StaffHome`, `BottomSheet`, `OrderScreen` + `ChoiceGroup`, `LedgerList`, `VisitStatusScreen` (refunded line), `lib/useQueueAction`, `lib/queue`, `lib/menu`; `@wp/domain` `queue.ts`, `orderLabels.ts`, `errorCopy.ts`, `ledgerCopy.ts`; web `lib/audit-copy.ts`; migrations `20261210000002` (`tv_board`) and `20261212000003` (`console_audit_events`); `ui-reference.md`; prototype v0.3 (it has no guest screen; grep for "guest", "walk-in" and "single visit" finds nothing) [Certain].

Example data: "E2E Center", token `015`, Ginger / Warm / Vanilla (menu labels from the fixture menu; tests use whatever the fixture menu holds).

---

## B0. Cross-cutting rules (07-B)
1. **Words.** The staff button reads **"Add guest"**. "Guest" means a walk-in with no account. Use **"guest visit"** as the noun and **"Guest token"** for the number to read out. Never use "anonymous", "walk-in customer", "non-member" or "visitor" in the UI. The Android member label for an adjustment is **"Correction"** (O-7). Payment is never shown in the app, only the single line "Guest pays in cash at the counter." (intent: cash outside the app) [Certain].
2. **The kind flag decides, never a null name.** Every guest rendering (tag, TalkBack word, no-refund cancel sheet, audit "Guest · token …") keys off `visit_kind = 'guest'` from the read. A member row whose name the helper did not return (`member_name` null, D-56) still renders as a member with no name line, exactly as today [Certain: `QueueOrderCard.tsx` l.418, `WaitingForTeaCard.tsx` l.76].
3. **No identifier, ever (O-4 (a), principle 5).** No name, phone, note or free-text field anywhere in the guest flow. The token is the only handle on the phone, the TV and in the audit view.
4. **Untrusted params (D-51).** The guest sheet is an in-place `BottomSheet` inside the Queue. It has no route and no params, so no link can open it, prefill it, show a token or write. The result panel shows only values from the server's 200 answer for this sheet's own request.
5. **Server confirms (principle 4, D-48).** The token is shown only after the 200. There is no optimistic card. The idempotency key is made on the press. The same key and body are re-sent only after no answer (network, the client's 10 s limit `QUEUE_ACTION_TIMEOUT_MS`, 5xx). Any definite answer, "Change drinks" or closing the sheet drops the key [Certain: `useQueueAction.ts`, `queue.ts` l.34].
6. **Focus rules (04/05 Android).** Focus moves or the screen announces, never both. Refusal lines get focus only and are not live regions. The sheet title gets focus on open (`BottomSheet`). The 05 beat and vibration rules apply unchanged.
7. **Copy lives in** `@wp/domain` (A-3 (a) moves the adjustment labels there in 07-B): `ledgerEntryLabel('adjustment', …)` and a `guestCopy` block (proposed). No `errorCopy` change: a guest `not_refundable` shows the generic 05 copy (cut C-2, owner 15 Dec 14:56). Web-only audit strings stay in `apps/web/lib/audit-copy.ts`.

---

## B1. Android Queue header: "Add guest" (entry point)
| | |
|---|---|
| Purpose | Start a guest visit at the counter in ≤ 3 taps plus the drink choices (intent metric 5). |
| Who sees it | Every user in staff mode on the Queue: staff and center admins (both act through `StaffHome`, `HomeCenter.role` `staff` \| `center_admin`) [Certain: `StaffHome.tsx` l.9]. A platform admin with no center role never reaches the Queue [Likely: staff mode is entered only with a center role]. It is not shown in Member view, on the center chooser, on Not served or on the Queue access screens (`forbidden` / `center_inactive`, which replace the workspace). |
| Placement | Queue header row, **after the center name block and before "Change"**: `[COUNTER / E2E Center] [Add guest] [Change] [More]`. With one center (no "Change"): `[… ] [Add guest] [More]`. Same `HeaderButton` style: green 16 semibold text, ≥ 48 × 48 dp, padding 12 [Certain: `QueueScreen.tsx` l.813–814]. |
| Label | Visible **"Add guest"**. `accessibilityLabel` **"Add guest visit"**: it contains the visible text (label-in-name), and testID `queue-add-guest`. |
| States | Always enabled while the workspace shows, including when the first read is loading, the queue read failed, the data is stale or the phone is offline. Creating a guest is a server write that does not depend on the queue read, and the sheet itself explains offline (§B2.6). On press: clears the notice slot (as Change/More do) and opens the sheet. |
| Narrow / large text | The header already wraps (`flexWrap`, center name `minWidth 120`) [Certain: l.809–810]. At 320 dp or 200 % font size the three buttons move to a second row, in the same order, left-aligned. No label is truncated or ellipsised. A real-phone check of this is a release-checklist line (§B10). |

---

## B2. Sheet "Add a guest" (new `GuestVisitSheet`, wraps `BottomSheet` + 04 `ChoiceGroup`)
Opened by "Add guest". Mounted to open and unmounted to close (the `CancelSheet` pattern), so each opening starts with empty choices and no key.

### B2.1 Layout and TalkBack order (choose phase)
1. Sheet title (h2, focused on open): **"Add a guest"** · "Close" (48 dp; `BottomSheet`).
2. Line (ink 16): **"For a walk-in without a membership. Collect cash first; no credit is used."**
3. `ChoiceGroup` **"Tea flavor"**: the menu flavors, then **"Surprise me"** with sub **"We pick a flavor for you"** and a11y label "Surprise me, we pick a tea flavor for you". These are 04 strings, reused [Certain: `OrderScreen.tsx` l.336].
4. `ChoiceGroup` **"Tea temperature"** (`layout="row"`).
5. `ChoiceGroup` **"Shake"** with heading **"Shake"**, not "Shake (uses 1 credit)": a guest uses no credit.
6. Summary card (paper, line border, radius 24):
   - complete: **"{Ginger} · {Warm} — tea"** / **"{Vanilla} — shake"** / divider / **"Guest pays in cash at the counter."**
   - incomplete: **"Choose a tea and a shake to see the order."** If only the temperature is missing: **"Choose a tea temperature to see the order."**
7. Alert slot (refusal or no answer; §B4).
8. Primary (≥ 56 dp, green, full width): **"Add guest visit"**, testID `guest-submit`.
9. Secondary **"Cancel"** (≥ 48 dp, green text), which closes the sheet.

Preselection: a group with exactly one option is preselected when the menu first loads, never after a re-read. This is 04's rule [Certain: `OrderScreen.tsx` l.99–101]. The tea flavor group always has ≥ 2 options (Surprise me), so it is never preselected.

### B2.2 Menu read (on open)
- One read of the Queue center's active menu (`fetchMenu(centerId)`, staff RLS on `menu_items`, D-56) [Likely: same columns as 04]. Time limit as every mobile read (D-53, 10 s).
- **Loading:** the three groups are replaced by the muted line **"Loading the menu…"**. The summary card and the primary are hidden; "Cancel" is shown.
- **Read error / time limit:** a card with **"! We couldn't load the menu."** ("!" hidden from TalkBack, focused once) and a **"Try again"** button (≥ 48 dp) that re-reads. "Cancel" stays.
- **Offline at open (no menu yet):** the `OfflineBanner` at the top of the sheet content, then **"Connect to the internet to add a guest."** (muted). The read runs when the connection returns (same `useOnline` signal as the Queue).
- **Empty or incomplete menu** (any of flavor, temperature or shake has no active item): a dashed card **"{E2E Center} hasn't set up its drink menu yet. Ask your center admin."**. Primary hidden.

### B2.3 Validation (nothing is sent)
On "Add guest visit" with a missing choice:
- tea flavor missing → **"Choose a tea flavor."**
- temperature missing → **"Choose a tea temperature."**
- shake missing → **"Choose a shake."**

Each error shows under its group. Focus moves to the first incomplete group (04 F1); the errors are not live regions. These are 04 strings [Certain: `OrderScreen.tsx` l.53–55].

### B2.4 Submitting
Body: `{action:'guest', idempotencyKey, centerId, teaFlavorId|null, surprise, temperatureId, shakeId}`. `centerId` is the Queue's `centerId` prop, which comes from the staff device preference checked against the user's own assignments and never from a param (A-6, D-29 amended). Every key is always sent (D-48 hash rule).
- Primary label **"Adding…"**: one accessible element; the spinner is hidden from TalkBack. `accessibilityState {disabled, busy}`.
- Choice tiles are locked (ui-reference "Disabled": line fill, ink text; the selected tile keeps mint + "✓"). "Cancel", "Close", hardware back and the scrim do nothing (`BottomSheet busy`).
- One request in flight. A second press does nothing.

### B2.5 Result (on 200): "the token to read out"
The sheet content is replaced in place, with no navigation:
1. The sheet title changes to **"Guest visit added"**.
2. Token block (mint fill, radius 24, centred), testID `guest-token`:
   - eyebrow **"GUEST TOKEN"** (12, bold, letter-spaced, ink);
   - token **`015`** (`formatToken(tokenNo)`, 64 sp bold, tabular, `maxFontSizeMultiplier` 1.5);
   - the whole block is one accessible element, label **"Guest token 0 1 5"**, and it gets focus once (no live region).
3. Line (ink 16): **"Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV."**
4. Order line (muted 14), built from the **server's** labels in the 200 (`tea.label`, `tea.temperatureLabel`, `shake.label`, `tea.surprise`). Example: **"Ginger · Warm · Vanilla"**; when surprise: **"Ginger (surprise) · Warm · Vanilla"**. The server resolves "Surprise me" at acceptance (D-46), so the staff member can tell the guest which flavor was picked.
5. Primary **"Done"** (≥ 56 dp), testID `guest-done`.

On acceptance: one vibration (40 ms), as for other confirmed staff actions [Certain: `CancelSheet.tsx` l.146].

**On acceptance, before anything is shown, the sheet calls `onCreated({visitId, tokenNo})` once** (designer ruling, 15 Dec, B9 gap). The Queue adds `visitId` to `ownGuests` at once. The Queue keeps polling behind the result screen, so a read can return the guest row while the token is still showing. Without this call the phone would mark that row as seen and announce "New tea order, token 0 1 5." over the result. Suppression therefore starts at the 200, not at "Done". `onCreated` does nothing visible: no toast, no read, no focus move.

**Done, "Close", hardware back and a scrim tap all do the same:**
- the sheet closes, and focus returns to the header "Add guest" (`returnFocusTo`);
- the Queue toast (existing slot, polite, 4 s): **"Guest token 015 added."**;
- the Queue reads once, at once, so the new tea card appears at the bottom of the Tea tab (FIFO by `tea_queued_at`);
- **This phone suppresses its own "New tea order, token 0 1 5." announcement** for this visit: add the `visitId` from the 200 to the "acted" set the announcement effect already skips [Certain: `QueueScreen.tsx` l.479]. Without it TalkBack would read the toast and the announcement for the same event. Other phones announce it as usual. The id is already in `ownGuests` from `onCreated` (above). `onAdded` adds it again, which does nothing because it is a Set; this keeps the Queue safe if `onCreated` is missing. `onAdded` fires on leaving the result (Done / Close / back / scrim) and still owns the toast, the one immediate read and the return of focus.
- **Residual window (accepted, [Likely]):** the server commits before its 200 reaches the phone. A poll that lands in that gap (typically < 1 s; poll interval 2 s) returns the row before the phone knows the `visitId`, so the phone can still announce it once. No client fix exists without suppressing guests created by other phones. This is the same event the "no answer" path relies on: there the visit may exist but the phone never learns its id, so an announcement is wanted.

The Tea tab stays where it was: the result does not switch tabs or scroll the list.

### B2.6 Offline while choosing
- The sheet shows `OfflineBanner` at the top of its content.
- The primary is disabled (line fill, ink text), with **"Connect to the internet to add a guest."** (muted) directly under it.
- The choices stay editable, and the primary re-enables when the connection returns.

---

## B3. Staff flow, step by step (tap budget, intent metric 5)
| # | Staff does | App shows | Counts as a tap |
|---|---|---|---|
| 0 | Takes cash from the walk-in (outside the app) | — | — |
| 1 | Taps **"Add guest"** in the Queue header | Sheet "Add a guest"; menu loads | **1** |
| 2 | Taps a tea flavor (or "Surprise me") | Tile selected, summary updates | drink choice |
| 3 | Taps a temperature (skipped if the center has one) | — | drink choice |
| 4 | Taps a shake (skipped if the center has one) | Summary complete: "Guest pays in cash at the counter." | drink choice |
| 5 | Taps **"Add guest visit"** | "Adding…" → "Guest visit added", token **015**, vibration | **2** |
| 6 | Reads "zero one five" out to the guest | — | — |
| 7 | Taps **"Done"** | Sheet closes; toast "Guest token 015 added."; tea card at the bottom of the Tea tab with "◇ Guest" | **3** |
| 8 | Serves as for any member: Start preparing → Mark served → **Tea done** (staff taps it; the guest has no app) → shake: Start preparing → Mark served | 05 cards, beat, vibration; TV shows 015 | ≤ 2 taps per state change (unchanged) |

Taps outside the drink choices: exactly 3. With the fixture menu (two temperatures, Hot and Cold, so nothing is preselected; `scripts/menu-default.ts`, T-B3) the full path is 6 taps: "Add guest", a flavor, a temperature, a shake, "Add guest visit", "Done".

---

## B4. Failures in the sheet (exact copy)
All refusal lines go in the alert slot above the primary. They show a "!" glyph hidden from TalkBack and danger text, and get focus once (not a live region). Codes are from spec API "Mobile (07-B) `queue-action` action `guest`".

| Case | Behaviour and copy |
|---|---|
| **No answer** (network error, 10 s limit, 5xx, abort) | Alert card (paper, line border): **"! We couldn't confirm the guest visit. Try again to check."**, focused, then **"Try again"** (primary style, ≥ 56 dp), which re-sends the **same key and body**, and **"Change drinks"** (secondary), which unlocks the choices and drops the key, so the next "Add guest visit" uses a new key. Choices stay locked until one of the two is pressed. The Queue keeps polling behind the sheet. Offline while in this state: "Try again" is disabled, with "Connect to the internet to add a guest." under it. |
| **Closed after no answer** ("Cancel", "Close", back or scrim while the no-answer alert shows; allowed, Q-B2) | The sheet closes and the key is dropped. The Queue's notice slot (polite, 8 s, existing) shows **"We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again."** Focus returns to "Add guest". |
| **Answer unreadable** (N-1, owner 16 Dec: a 200 whose body has no readable `visitId` or `tokenNo`) | The server may have created the visit, so the sheet offers no resend. Alert card (paper, line border, same "!" glyph hidden from TalkBack, danger text): **"! We couldn't read the answer. The guest may already be in the queue. Check the Tea queue before adding them again."**, which gets focus once (not a live region). The sheet title stays "Add a guest". **No "Try again", no "Change drinks", no "Add guest visit", no "Cancel"**: the choices stay locked and the footer shows no button. The only control is the sheet header **"Close"** (48 dp); hardware back and the scrim do the same. There is no footer "Close", so TalkBack never reads two "Close" buttons. Nothing is sent again, no vibration, no result screen, no toast, `onCreated` and `onAdded` are not called. Closing (any of the three) → `onClose({unconfirmed:true})`, the key is dropped, and the Queue shows the existing notice from the row above (**"We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again."**); focus returns to "Add guest". Offline does not change this state. |
| `menu_item_unavailable` | **"That choice isn't available now. Choose another."** (04). The menu is re-read; choices still on the menu stay selected and the others are cleared (04 `pickIn`). The key is dropped. |
| `shake_required` | **"Choose a shake."** under the Shake group; focus goes to the group. |
| `invalid_order` | **"Choose a tea and a shake."** in the alert; focus goes to the first incomplete group if there is one, else to the alert. |
| `rate_limited` | **"Too many changes in a short time. Wait a minute and try again."** (existing). Choices are unlocked; the next press uses a new key. |
| `forbidden` | The sheet closes. The Queue shows its existing access screen **"You no longer have access to the queue at {E2E Center}"** / **"Ask your center admin if this is a mistake."** and runs the existing `onAccessChanged('forbidden')` re-read [Certain: `QueueScreen.tsx` l.97–127]. |
| `center_inactive` | The sheet closes. Existing access screen **"{E2E Center} is turned off"** / **"Queue actions are paused while the center is turned off. Ask your center admin."** |
| `unauthorized` / `pin_change_required` | The sheet closes. The existing 02 R9 path: local sign-out, sign-in screen with **"Your access changed. Please sign in again."** |
| `invalid_request`, `idempotency_conflict`, any other or unknown code | **"We couldn't add the guest visit. Try again."** The key is dropped (a definite answer), so the next press uses a new key. |
| **Daily token cap reached** (9999 per center per day, D-46) | Today the copied token logic raises 23514, which the function returns as a 500, so the client sees **no answer** and the no-answer row above applies; "Try again" fails the same way [Likely: spec "Token and menu logic copied from `member_check_in`"; D-46 "overflow = 23514 → 500"]. At about 100 visits a day at the pilot this cannot happen. No definite code and no separate copy (Q-B1 (a), decided). |

Hardware back during "Adding…" is ignored. In every other phase it equals "Cancel" (choose / no-answer), "Close" (answer unreadable) or "Done" (result).

---

## B5. Guest rows in the staff queue
### B5.1 Tea card and Shake card (`QueueOrderCard`)
- Row 1 is unchanged: the token (36 sp) and the state pill (`StaffPill`).
- Row 2: where a member card shows the name, a guest card shows a **Guest tag**, a small outline chip: paper fill, 1 dp `green` border, radius 999, padding 10 × 4, glyph **"◇"** (`importantForAccessibility="no"`) + text **"Guest"** (ink 14 semibold).
  - **Why outline, not the `line` fill of my 12 Dec sketch:** the "Waiting for tea" state pill is ink on `line` with the glyph "‖" [Certain: `QueueOrderCard.tsx` l.462]. A second filled grey chip would read as another state. An outline chip reads as a label.
  - The glyph "◇" is not used by any state (○ ◐ ● ‖ ✓) [Certain: `orderLabels.ts`].
  - Contrast: ink on paper ≈ 11.6:1, green border on paper ≈ 7.6:1 (non-text ≥ 3:1) [Likely: computed from the ui-reference hex values].
- Row 3 is unchanged (drinks, e.g. "Ginger · Warm · surprise"), and so is the waiting line.
- **TalkBack summary** (the card's one accessible element): **"Token 0 1 5, guest, Ginger, warm, in queue, waiting 2 minutes."** The word "guest" takes the name's slot, so the existing `[token, name, drinks, state, waiting]` join is kept.
- **Tea `served` on a guest card:** the primary is "Tea done", unchanged. Under it a muted line (14): **"No app for guests: tap Tea done when they finish."** (Q-B3). It is a plain text element after the primary in reading order, not in the summary.
- Every forward action, beat, vibration, refusal line and "⋯" is unchanged; each state change is still ≤ 2 taps.

### B5.2 Waiting-for-tea card (Shake tab, `WaitingForTeaCard`)
- The guest tag replaces the name line.
- Summary: **"Token 0 1 5, guest, Vanilla, tea served."**
- "Tea done" is unchanged. The no-app hint shows when the tea is served, as on the tea card.

### B5.3 Lists and counts
Guest cards sit in the same FIFO lists as members (no separate section or filter) and count in the tab counts and headings ("Tea queue, 4 orders"). New-order announcements on other phones are unchanged: **"New tea order, token 0 1 5."**, with no "guest" word (a guest's token is all that is ever called).

### B5.4 Empty, loading, error, stale, offline, no-permission
All unchanged from 05: guests add no state. The Queue's empty copy "No tea orders right now. New check-ins appear here." stays as it is [Likely; Q-B4 offers a variant].

---

## B6. Cancel a guest visit
"⋯" → one-row sheet "Token 015" → **"Cancel visit…"**, unchanged. `CancelSheet` in cancel mode with a guest row (`visit_kind = 'guest'`):

| Element | Member (05, unchanged) | Guest (07-B) |
|---|---|---|
| Title | "Cancel token 015?" | **"Cancel token 015?"** |
| Line | "{name} · Ginger · Warm · Vanilla" | **"Guest · Ginger · Warm · Vanilla"** |
| Consequence | "Both drinks leave the queue. The credit stays used unless you refund it." | **"Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app."** |
| Reason chips | 05 `ReasonPicker` | unchanged (same chips, same "Choose a reason.") |
| Refund checkbox | offered unless own or already refunded | **never rendered**. This matters: a guest row has `is_own` false and `refunded` false [Certain: spec M5 `coalesce(…, false)`; `queue_visit_extras` inner join], so without the kind check the 05 sheet would offer "Refund 1 shake credit to " with an empty name [Certain: `CancelSheet.tsx` l.124–127, l.273] |
| Muted own/refunded line | when not offered | **none** |
| Primary | "Cancel visit" / "Cancel visit and refund 1 credit" | **"Cancel visit"** (danger style), busy **"Cancelling…"** |
| Secondary | "Keep visit" | **"Keep visit"** |
| Request | `{action:'cancel', visitId, reason, refund}` | `{action:'cancel', visitId, reason, refund:false}` |
| Toast on success | "Token 015 cancelled." | **"Guest token 015 cancelled."** |

- Beat "✓ Cancelled", collapse, focus and one read are as 05.
- Refusals are as 05: `visit_not_active` → "This visit has already ended. Nothing was changed."; access codes → §2g screens; no answer → "We couldn't confirm this change. Try again to check." + "Try again".
- **`not_refundable` with `visitKind:'guest'`** (only from a stale or forged request; the UI never asks for it): the existing generic 05 queue copy **"The shake was served, so this visit can't be refunded here."** is shown, unchanged [Certain: `errorCopy.ts` l.270–271]. ~~A guest-specific line and `ctx.visitKind`~~ were cut (C-2, owner 15 Dec 14:56).
- **Not served (refunds):** guest visits are **never listed**. `staff_unserved_visits` filters `v.kind = 'member'` (spec M5) [Certain from the spec]. The screen's intro line "…Refund only if the member should get the credit back." stays true and unchanged. No client filter is needed; the builder adds none (one source of truth).
- **Day close:** an unserved guest visit from an earlier day is closed by the 15-min job (`day_closed`, AC-B7). It leaves the queue like a member's and appears nowhere on the phone afterwards.

---

## B7. Member app: "Correction" for adjustments (O-7 (b))
- `ledgerEntryLabel('adjustment','android')` → **"Correction"**; `('adjustment','console')` → **"Adjustment"** (moved from `apps/web/lib/adjustment.ts` into `@wp/domain`, A-3 (a)).
- `LedgerList` history row:
  - label **"Correction"**;
  - when linked to a visit (`visit_token_no` set), secondary **"Token 012"**. This needs the token condition to include `adjustment` [Certain: today only `debit`/`refund`, `LedgerList.tsx` l.52–53];
  - date as today;
  - change **"+1"** / **"−2"** (U+2212, `formatCreditChange`).
- TalkBack:
  - linked: **"Correction, token 0 1 2, 9 December 2026, 1 credit added"**;
  - unlinked negative: **"Correction, 9 December 2026, 2 credits removed"**.
- No reason and no actor are shown (D-36). The balance needs no change (SUM).
- **Cancelled-visit status screen:** a visit given back by a linked adjustment already reads "1 shake credit was returned to your balance at {center}." (A-5 (a), `refunded` counts both) [Certain: `VisitStatusScreen.tsx` l.334–335]. That wording ("returned") does not conflict with "Correction"; no change.
- Members never see guest visits (`my_visits` is per user; guests have no user) [Certain: spec M5 "`my_visits` unchanged"].

---

## B8. Console and TV
### B8.1 Audit log (`/console/audit`): guest rows
Guests appear in the console **only** in the audit log. Guest visits write no ledger, membership or roster row, so member detail, the roster and history are unaffected [Certain: AC-B1 "no ledger row"]. Daily counts belong to 08 (OPS-01). Rows need `console_audit_events.visit_kind` (spec M5) [Certain from the spec].

| Action code | Action (shown) | Category | Who | About | Reason | Details |
|---|---|---|---|---|---|---|
| `visit.guest_created` | **Guest visit added** | Queue and visits (`visit.` prefix, existing category expression) [Certain: M3 l.30–31] | actor name + role line (**"Staff"** or **"Center admin"**, from `actor_role`) | **"Guest · token 015"** | **"—"** (no reason is asked) | **"Token 015 · guest · no credit used"** |
| `order.advanced` on a guest visit | as 07-A ("Started preparing" / "Marked served" / "Tea done") | Queue and visits | as 07-A | **"Guest · token 015"** | "—" | as 07-A, e.g. "Tea · token 015 · Served → Done · shake unlocked" |
| `visit.cancelled` on a guest visit | Visit cancelled | Queue and visits | as 07-A | **"Guest · token 015"** | the chosen reason (masked digits, A-8) | **"Token 015 · guest"**. Never "no refund", which implies a choice that did not exist |
| `visit.day_closed` on a guest visit | Visit ended at day close | Queue and visits | **"System"** / "Automatic" | **"Guest · token 015"** | "—" | **"Token 015 · guest · not served"** |

Rules for the builder (`audit-copy.ts`):
- `auditAbout` for `object_type` `visit`/`order`: when `visit_kind === 'guest'`, return `Guest · token {token}`. This replaces the "—" a null `subject_name` gives today [Certain: `audit-copy.ts` l.279–283].
- `auditSummary` adds the `guest` part only when `visit_kind === 'guest'`.
- The Details never use `after.tea_code` / `shake_code` / `temperature_code`. They are internal codes, not menu labels, and nothing on this page shows drinks.

### B8.2 TV board: no change [Certain]
`tv_board` joins `centers → visits → orders` only, filters by slug, service day and state, and returns `token_no, kind, state` (+ times) [Certain: M 20261210000002 l.660–678]. A guest's orders therefore appear in the Tea and Shake columns exactly like a member's: token, counter and state, with no "guest" word, mark or ordering difference (principle 5: the TV never shows who is who). Cancelled guest visits drop off the board like members'. No TV copy, CSS or client change.

---

## B9. Accessibility and behaviour ACs (Given/When/Then; ♿ = accessibility). Supersedes spec UX-AC-23..28 (B1 ⊇ part of 23; B4/B5 ⊇ 23; B2/B3/B6 ⊇ 24; B10/B11 ⊇ 25; B13/B14 ⊇ 26; B16 ⊇ 27; B19 ⊇ 28).
Fixtures: Maestro uses fixture staff `…0002` at E2E Center on the ephemeral stack only, with its fixture menu (two temperatures, Hot and Cold, so nothing is preselected; T-B3). Playwright and hosted Deno use pool staff at a throwaway `e2e-tmp-*` center or the reusable `e2e-guest-n` (T-B7, T-B10), never E2E Center on hosted dev and never `e2e-queue-n`. Guest visits need no member, so no pool member wallet and no fixture wallet is written. jest-expo uses doubles for menus and refusal codes.

- **UX-AC-B1 Entry (jest-expo).** Given the Queue at E2E Center as staff (one center), then the header reads, in order, the center name, "Add guest" and "More". With two centers it reads the center name, "Add guest", "Change" and "More". "Add guest" has role button, accessibility label "Add guest visit", testID `queue-add-guest`, and a hit area ≥ 48 × 48 dp. Given the `center_inactive` or `forbidden` access screen, or Member view, then no "Add guest" exists.
- **UX-AC-B2 Sheet content (jest-expo).** Given "Add guest" is pressed and the menu loads, then the sheet shows, in TalkBack order: header "Add a guest", "Close", "For a walk-in without a membership. Collect cash first; no credit is used.", groups "Tea flavor" (incl. "Surprise me" / "We pick a flavor for you"), "Tea temperature", "Shake" (the text "uses 1 credit" appears nowhere), the summary, "Add guest visit" and "Cancel". With a menu double that has one temperature, that temperature is preselected; with two temperatures (as the fixture menu, Hot and Cold) none is. No tea flavor is ever preselected. With all three chosen, the summary reads "{tea} · {temp} — tea", "{shake} — shake" and "Guest pays in cash at the counter.".
- **UX-AC-B3 Validation ♿ (jest-expo).** Given nothing chosen, when "Add guest visit" is pressed, then no request is sent, "Choose a tea flavor." and "Choose a shake." show under their groups (not live regions), and an accessibility focus event goes to the "Tea flavor" group.
- **UX-AC-B4 Create, tap budget (Maestro, intent metric 5).** Given the Queue at E2E Center, when the staff member taps "Add guest", a tea flavor, a temperature, a shake, "Add guest visit" and "Done" (6 taps with the fixture menu, T-B3), then:
  - `guest-token` shows a 3-digit token before "Done";
  - the taps outside the drink choices are exactly 3;
  - the toast "Guest token {token} added." shows;
  - the Tea tab lists a card `queue-card-tea-{token}` whose label reads "Token …, guest, …" and holds no member name.

  "At the bottom of the Tea tab" (FIFO by `tea_queued_at`) is proven in jest-expo (QueueScreen with a read double where the guest row has the latest `tea_queued_at`), not in Maestro (T-B4).
- **UX-AC-B5 Result ♿ (jest-expo).** Given a 200 with `tokenNo` 15 and labels Ginger / Warm / Vanilla / `surprise:true`, then:
  - the title reads "Guest visit added";
  - the token element has label "Guest token 0 1 5" and gets exactly one accessibility focus event;
  - no live region announces it;
  - the lines "Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV." and "Ginger (surprise) · Warm · Vanilla" show;
  - the phone vibrates once (40 ms).

  When "Done" is pressed (and separately: hardware back, Close, scrim), then the sheet closes, focus returns to "Add guest", the toast "Guest token 015 added." shows, the Queue reads once, and **no** "New tea order, token 0 1 5." announcement is made on this phone for that visit.

  Given the 200 has arrived and the result is still showing, when a Queue poll returns the new guest row (together with another new visit), then **no** "New tea order, token 0 1 5." announcement is made on this phone. Only the other visit is announced. The visit is never announced on the creating phone from the 200 on, before or after "Done". `onCreated` is called exactly once at the 200, and `onAdded` only on leaving.
- **UX-AC-B6 Single request and busy (jest-expo).** Given a complete choice, when "Add guest visit" is pressed twice quickly, then exactly one `queue-action` call is made with body keys exactly `action, idempotencyKey, centerId, teaFlavorId, surprise, temperatureId, shakeId`, `action:'guest'`, and `centerId` = the Queue's `centerId` prop. While it is out, the primary reads "Adding…" with `accessibilityState.busy` true, the tiles are locked, and "Cancel", "Close", hardware back and the scrim do nothing.
- **UX-AC-B7 No answer and retry (jest-expo).** Given the call times out (no answer), then the alert "We couldn't confirm the guest visit. Try again to check." gets focus, and "Try again" and "Change drinks" show.
  - When "Try again" is pressed, then the **same** idempotency key and body are sent.
  - When instead "Change drinks" is pressed and "Add guest visit" again, then a **new** key is sent.
  - When instead the sheet is closed, then the Queue notice reads "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again." and no request is sent.
  - **Answer unreadable (N-1, owner 16 Dec).** Given the call returns 200 with a body that has no readable `visitId` or `tokenNo`, then the alert "We couldn't read the answer. The guest may already be in the queue. Check the Tea queue before adding them again." gets focus; no "Try again", "Change drinks", "Add guest visit" or "Cancel" button is shown; the choices stay disabled; no result (`guest-token`) shows and `onCreated`/`onAdded` are not called. When the sheet is then closed by the header "Close", hardware back or the scrim, then `onClose({unconfirmed:true})` is called once, exactly one request was sent in total, and the Queue notice reads "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again."
- **UX-AC-B8 Refusals (jest-expo).**
  - `menu_item_unavailable` → "That choice isn't available now. Choose another." gets focus and the menu is re-read once.
  - `shake_required` → "Choose a shake." and focus on Shake.
  - `invalid_order` → "Choose a tea and a shake.".
  - `rate_limited` → "Too many changes in a short time. Wait a minute and try again.".
  - `invalid_request` / unknown → "We couldn't add the guest visit. Try again.", and the next press sends a new key.
  - `forbidden` → the sheet closes and the Queue shows "You no longer have access to the queue at E2E Center".
  - `center_inactive` → the sheet closes and the Queue shows "E2E Center is turned off".
  - `unauthorized` / `pin_change_required` → `onAccessChanged` is called with that code and nothing else shows.
- **UX-AC-B9 Menu and offline states (jest-expo).**
  - Given the menu read is pending → "Loading the menu…" and no "Add guest visit".
  - Given it fails → "We couldn't load the menu." (focused) + "Try again", which re-reads.
  - Given a menu with no shake → "E2E Center hasn't set up its drink menu yet. Ask your center admin." and no "Add guest visit".
  - Given offline with the menu loaded → "Add guest visit" is disabled (`accessibilityState.disabled`, line fill, ink text) with "Connect to the internet to add a guest." under it, and pressing it sends nothing.
- **UX-AC-B10 Guest card ♿ (jest-expo).** Given a `staff_queue` row with `visit_kind:'guest'`, `member_name:null`, tea `queued`, then:
  - the card shows "◇" (not focusable, `importantForAccessibility="no"`) and "Guest";
  - the summary label is "Token 0 1 5, guest, {tea}, {temp}, in queue, waiting …";
  - no name line exists.

  Given the same row with tea `served`, then "Tea done" and "No app for guests: tap Tea done when they finish." show. Given a **member** row with `member_name:null` and `visit_kind:'member'`, then no "Guest" text and no hint exist (the kind decides, not the null name).
- **UX-AC-B11 Waiting card ♿ (jest-expo).** Given a guest visit with shake `locked`, tea `served`, then the Shake tab's Waiting-for-tea card shows "Guest", its summary reads "Token 0 1 5, guest, {shake}, tea served.", and "Tea done" sends `advance` for the tea as for members (≤ 2 taps: one press).
- **UX-AC-B12 Guest card through to served (Maestro).** Given the guest visit from B4, when staff tap Start preparing, Mark served, Tea done (Shake tab), Start preparing and Mark served, then each tap moves the order with the 05 beat. The visit leaves both tabs after the shake is served, and no member app step is needed.
- **UX-AC-B13 Guest cancel (jest-expo).** Given a guest row, when "⋯" → "Cancel visit…", then:
  - the sheet shows "Cancel token 015?", "Guest · {tea} · {temp} · {shake}" and "Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app.";
  - no checkbox role element and no text containing "Refund" exist;
  - after a reason and "Cancel visit", the request is `{action:'cancel', visitId, reason, refund:false}` and the toast reads "Guest token 015 cancelled.".

  Given a refusal `not_refundable` with `{visitKind:'guest'}`, then the generic 05 copy "The shake was served, so this visit can't be refunded here." shows (cut C-2: no guest-specific line).
- **UX-AC-B14 Not served (pgTAP only, T-B6: the screen has no client filter by design).** Given a cancelled guest visit and a cancelled member visit with a cancelled shake today, then Not served lists only the member visit.
- **UX-AC-B15 TalkBack path ♿ (manual on staging, real phone; plus jest-expo order check).** Given TalkBack on, then swiping from "Add guest" reaches, in order: sheet title → Close → intro line → Tea flavor tiles → Tea temperature tiles → Shake tiles → summary → "Add guest visit" → "Cancel". Every control is announced with its role, and selected tiles as selected. After acceptance focus is on "Guest token 0 1 5"; after Done focus is on "Add guest visit".
- **UX-AC-B16 "Correction" ♿ (jest-expo).** Given a member history with an `adjustment` +1 linked to token 12 and an unlinked `adjustment` −2, then:
  - the rows read "Correction" / "Token 012" / "+1" and "Correction" / "−2" (U+2212);
  - their labels are "Correction, token 0 1 2, {date}, 1 credit added" and "Correction, {date}, 2 credits removed";
  - no reason or actor text appears;
  - `ledgerEntryLabel('adjustment','console')` is "Adjustment".
- **UX-AC-B17 Audit rows (Playwright).** Given a guest visit created by a pool staff member at a throwaway center X (not the fixture staff, not E2E Center; T-B7) and then cancelled with reason "Guest left", when X's center admin opens Audit log with "Queue and visits", then:
  - one row reads Action "Guest visit added", Who "{staff name}" / "Staff", About "Guest · token {token}", Reason "—", Details "Token {token} · guest · no credit used";
  - one row reads "Visit cancelled", About "Guest · token {token}", Reason "Guest left", Details "Token {token} · guest";
  - no `tea_code`/`shake_code` value appears in the page.
- **UX-AC-B18 TV unchanged (Playwright, existing TV fixture).** Given a guest visit with tea `queued`, then `/tv/<slug>` shows `tv-row-tea-{token}` "Waiting" (the 06 TV wording for queued; erratum, owner 15 Dec — was "In queue", the phone wording) exactly as for a member token, and the page text contains no "Guest".
- **UX-AC-B19 No link opens it (D-51, jest-expo routing).** Given `wellnesspass://queue?guest=1&token=015` or `wellnesspass://?addGuest=1` (any params), then no guest sheet opens, no token is shown, no vibration fires and no `queue-action` call is made.
- **UX-AC-B20 Narrow and large text ♿ (jest-expo style check + manual real-phone check; T-B8: RN jest has no layout engine).** jest-expo checks the styles that make the following true: header row `flexWrap: 'wrap'`, no `numberOfLines` on the three header labels, hit areas ≥ 48, sheet content in a ScrollView, token `maxFontSizeMultiplier` 1.5, tag row wraps. The manual release-checklist line checks the real fit. Given a 320 dp width and font scale 2.0:
  - the header shows "Add guest", "Change" and "More" with no truncation (on a second row when needed), each ≥ 48 × 48 dp;
  - the sheet scrolls to "Cancel";
  - the result token is fully visible (`maxFontSizeMultiplier` 1.5 caps it at 96 sp);
  - the "Guest" tag wraps under the token row instead of overlapping "⋯".
- **UX-AC-B21 Targets ♿ (jest-expo style check).** "Add guest visit", "Try again" (no answer), "Done" and the guest card primaries are ≥ 56 dp high. "Add guest", "Close", "Cancel", "Change drinks" and "Try again" (menu) are ≥ 48 dp. Each choice tile is ≥ 48 dp (04 `ChoiceTile`, unchanged).

testIDs for the tester's list (the builder adds only those the tester lists): `queue-add-guest`, `guest-sheet`, `guest-submit`, `guest-token`, `guest-done`, `guest-change-drinks`, `guest-tag-{token}` (proposed; existing card testIDs unchanged).

---

## B10. Screens × states summary
| Surface | Empty | Loading | Error / no answer | Success | No-permission | Center inactive | Offline | Narrow / 200 % |
|---|---|---|---|---|---|---|---|---|
| Queue header "Add guest" | n/a (always shown) | shown | shown | — | Queue access screen replaces it | access screen | shown, opens the sheet | wraps to row 2 |
| Guest sheet: choose | menu empty → dashed card | "Loading the menu…" | menu error card + Try again; submit refusals in the alert slot | → result | `forbidden` → closes + access screen | `center_inactive` → closes + access screen | banner + disabled primary + reason | scrolls; tiles wrap |
| Guest sheet: submitting | — | "Adding…" busy | no answer → alert, Try again / Change drinks | → result | — | — | in-flight request decides | — |
| Guest sheet: result | — | — | — | token 64 sp, focused; Done | — | — | Done still works (no network needed) | token ≤ 96 sp |
| Guest cards (Tea, Waiting, Shake) | n/a | 05 | 05 card lines | 05 beat | 05 | 05 | 05 (actions disabled + reason) | tag wraps |
| Cancel sheet (guest) | — | "Cancelling…" | 05 | toast "Guest token 015 cancelled." | 05 | 05 | 05 | 05 |
| Not served | guests never listed | 05 | 05 | 05 | 05 | 05 | 05 | 05 |
| Member history | — | 03 | 03 | "Correction" rows | — | 03 (D-40) | 03 | 03 |
| Audit log | — | 07-A | 07-A | guest rows per §B8.1 | 07-A | 07-A | 07-A | cards per 07-A |
| TV | unchanged | unchanged | unchanged | guest tokens like members | — | unchanged | unchanged | unchanged |

Release checklist lines (proposed for `sdlc/releases/R1.md`, manual on staging):
- (1) real Android phone: the header at the smallest supported width with 200 % font, TalkBack path B15, and a guest token read aloud from 1 m;
- (2) the stopwatch for intent metric 5 (cash taken → "Done") on 5 guests;
- (3) the owner's paper guest count (spec Risk 9).

---

## B11. Data the architect's model must provide (reconciliation)
1. **`staff_queue.visit_kind`** (`'member' | 'guest'`) for every row. For guests: `member_name` null, `is_own` false, `refunded` false (spec M5) [Certain from the spec]. The mobile `StaffQueueRow` type and `STAFF_QUEUE_COLUMNS` gain `visit_kind`. The columns list lives in `@wp/domain` and is copied to `_shared` by `sync-domain.sh` [Certain: `queue.ts` l.2–3], so the architect owns that change.
2. **`staff_unserved_visits` excludes guests** (`v.kind = 'member'`), so the client has no filter.
3. **Guest 200 body** carries `tokenNo` and the server-resolved `tea.label`, `tea.temperatureLabel`, `tea.surprise`, `shake.label` (spec API) for the result line, and `visitId` for the announcement suppression.
4. **`not_refundable` body `{visitKind:'guest'}`** for cancel-with-refund / refund on a guest visit. ~~A new `ErrorCopyContext.visitKind`~~ was cut (C-2): the client shows the generic 05 copy.
5. **`console_audit_events.visit_kind`**, appended (spec M5). The audit page renders "Guest · token …" from it.
6. **`visit.guest_created` `actor_role`** = the actor's role at the center (`staff` or `center_admin`), so Who shows the right role line [Likely; the architect confirms].
7. **`QueueRequest` gains the `guest` variant** with its exact key set (spec API: `centerId`, `teaFlavorId|null`, `surprise`, `temperatureId`, `shakeId`), so `useQueueAction`'s same-request comparison works unchanged.
8. **Token cap:** the current 5xx, no new code (Q-B1 (a), decided).
9. **`ledger_history.visit_token_no` for linked adjustments** (already there through `visit_id` since 07-A) [Likely: the 07-A console uses it for "Adjustment · Token 012"].

---

## B12. New and changed shared components (parallel-overlap impact; 08 is parked, so no live overlap)
| Component | Where | New / changed | Notes |
|---|---|---|---|
| `GuestVisitSheet` | `apps/mobile/src/components/queue/` | **new** | Wraps `BottomSheet` + `ChoiceGroup`; owns its own key (one `useQueueAction` instance, cardKey `guest`); props `centerId`, `centerName`, `online`, `onCreated?({visitId, tokenNo})` (at the 200, once, before the result shows; registers suppression, nothing visible; §B2.5), `onAdded({visitId, tokenNo})` (on leaving the result), `onClose({unconfirmed})`, `onAccess(code)`. |
| `GuestTag` | same folder (or inside `QueueOrderCard.tsx`, exported like `StaffPill`) | **new** | Outline chip "◇ Guest"; used by both card types. |
| `QueueScreen` | existing | changed | Header button, sheet host, toast/notice, announcement suppression. |
| `QueueOrderCard`, `WaitingForTeaCard` | existing | changed | Tag, summary word, served hint; optional behaviour only by `row.visit_kind` (05 P-18 rule). |
| `CancelSheet` | existing | changed | Guest branch by `row.visit_kind`. |
| `LedgerList` | existing | changed | Token for `adjustment`. |
| `ledgerCopy.ts`, `queue.ts` (`STAFF_QUEUE_COLUMNS`, `QueueRequest`); `errorCopy.ts` unchanged (C-2) | `packages/domain` | changed | Android fingerprint changes (expected: the one cold build O-7 planned). |
| `audit-copy.ts` | `apps/web/lib/` | changed | Guest action label, About and Details. |
| `ChoiceGroup`, `BottomSheet`, `ReasonPicker`, `StaffPill`, TV board | existing | **unchanged** | — |

---

## B13. UX questions (all **Decided (owner 15 Dec 14:56): (a)**)
- **Q-B1 Daily token cap for guests.**
  - (a) **Keep the current 5xx**: the client shows "We couldn't confirm the guest visit…" and retries fail the same way. No new code. It cannot be reached at pilot volume (≈ 100 visits/day against 9999).
  - (b) The guest function returns a definite code (e.g. `token_limit_reached`, 409) with the copy in §B4.

  **Recommend (a)** for R1 (no extra SQL branch in a copied block). Revisit with multi-center rollout. **Decided (owner 15 Dec 14:56): (a).**
- **Q-B2 Closing the sheet after no answer.**
  - (a) **Allow it**, drop the key, and show the Queue notice "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again."
  - (b) Block closing until a definite answer (staff can be stuck on a dead connection at peak).
  - (c) Keep the frozen key across re-opening for identical drinks. This is unsafe: a second real guest with the same drinks would replay the first guest's token.

  **Recommend (a).** **Decided (owner 15 Dec 14:56): (a).**
- **Q-B3 Hint "No app for guests: tap Tea done when they finish." on served guest teas.**
  - (a) **Show it** (muted, one line, only in tea `served`): staff otherwise wait for a "Done with tea" that never comes, which blocks the guest's shake.
  - (b) Omit it (cleaner card; rely on training).

  **Recommend (a)**; drop it after the pilot if staff find it noisy. **Decided (owner 15 Dec 14:56): (a).**
- **Q-B4 Tea queue empty copy.**
  - (a) **Keep** "No tea orders right now. New check-ins appear here."
  - (b) "No tea orders right now. New check-ins and guests appear here."

  **Recommend (a)**: the "Add guest" button is next to it, and staff create guests themselves. **Decided (owner 15 Dec 14:56): (a).**
- **Q-B5 "Surprise me" for guests.**
  - (a) **Offer it**: same menu and server logic as members, and the result shows the picked flavor.
  - (b) Hide it: one less tile, but a second tea list to maintain.

  **Recommend (a).** **Decided (owner 15 Dec 14:56): (a).**

---

## Handoff

## Test strategy
(tester, 15 Dec 2026; **post-gate 15 Dec**: owner approved the spec 15 Dec 14:56 IST with all recommendations; cut C-1 (no T18) and C-2 (no `errorCopy` `visitKind` variant) applied below; T-B1..T-B11 decided as recorded in §11. **Change note, post-approval wording correction (tester, 15 Dec, architect plan review I-2):** §8 first bullet now says the first main run after the merge builds the E2E APK cold (the PR-ref cache does not carry over) and the cache hit is expected from the next run on the same ref; no AC, ruling or test scope changed. Written from AC-B1..B13, M4/M5, the `guest` API and Q-B2 key rule, NFR (reconciliation part 1/7, B-4, lock orders), the designer's UX-AC-B1..B21, intent O-1..O-10 and the 07-A lessons in plan.md. The architect's names and API win over UX text. Every file:line below was read on `feat/07-admin-override-guest-b` at the spec-merge HEAD.) Suites and places as spec.md Test strategy: **pg** pgTAP `supabase/tests/` · **fn** Deno `supabase/tests/functions/` · **vt** Vitest (`packages/domain`, `apps/web/lib`) · **jx** jest-expo + RNTL · **pw** Playwright `apps/web/e2e/` · **mo** Maestro `apps/mobile/.maestro/` · **sh** `scripts/tests/`, `supabase/tests/migrations/` · **M** manual. Where: **PR** = CI ephemeral stack (mo only with the `mobile-e2e` label, D-07) · **L** = ephemeral only (direct SQL, races, held transactions, timezone trick, rate limit) · **N** = also the hosted-dev nightly · **S** = `@smoke` (prod-safe, read-only, token-less) · **M** = manual (R1 staging checklist). Every new test goes red before its step's code (D-44: the tester's handoff records run id, failing test names, reason); vt/jx/sh run locally first; pg/fn/pw/mo go red → green in CI only (D-08). Pitfalls from CLAUDE.md apply to every new jx/mo file (`await` unmount/act, `jest.clearAllMocks()`, `props.children` walks, `includeHiddenElements`, `useOnline` + netinfo mocks in route tests, cycle-safe `toJSON`, no `${…}` with a regex `{n}` on one Maestro line, `Promise.resolve(builder)`).

### 1. Files
New (all under test paths):
- pg **`0048_guest_visits`** (M4 as owner: `visits_kind_shape`, `visits_center_fk`, `visits_center_ident`, `orders_visit_center_fk`, the `orders_before_insert` user match, the `visits_complete` guest branch, `kind` immutability, nullability, enum, ledger rows naming a guest visit; AC-B6 DB part, AC-B8). Own labelled fixtures on `isolation_prelude_04.psql` (centers A, B; owner-built guest visits inside a rolled-back subtransaction per case, the 0024 `try24`/`do24` pattern, H-4).
- pg **`0049_guest_functions`** (M5: `queue_create_guest_visit` AC-B1..B4 at SQL level; AC-B5 edges and reads; AC-B6 function part; AC-B7). Fixtures `checkin_prelude_04.psql` personas (S, CA, PA, M, SC, T) + a fresh center per case group; real functions only (`member_check_in`, `queue_*`, `private.close_stale_visits`).
- pg **`0050_characterization_07b`** (§2; green on the 07-A HEAD before M4).
- pg **`0051_isolation_07b`** (AC-B9; loads `isolation_prelude_07.psql`, adds one active guest visit at A and one at B through `queue_create_guest_visit`, plus a cancelled and a day-closed guest visit at A).
- pg **`0052_grants_07b`** (grants summary 07-B; one overload; attributes; restated ACLs; `visit_kind` USAGE).
- sh **`supabase/tests/migrations/07b_down.test.sh`** (AC-B12, §6; if the owner rules B-3 (a)).
- fn **new `queue-action-guest.test.ts`** (L + N) — **not** an append to `queue-action.test.ts`: that file closes with `reconcile05` over its centers (l.920–921), which counts **every** visit of the center against debits (`test-utils/queue.ts` l.338–415); one guest visit at `e2e-queue-n` would make it fail on hosted dev for ever (visits are never deleted, D-38) [Certain]. Own pool and own center (§10). Plus `admin-sql-concurrency.test.ts` append, describe `07-B races` (L, §4), and a `zz-functions-log.test.ts` append (guest suite: no PIN, phone or marker in the functions log; L).
- vt `packages/domain/src/queue.test.ts` (guest variant of `validateQueueRequest`), `credits.test.ts`, `ledgerCopy.test.ts` appends (no `errorCopy.test.ts` change, C-2); `apps/web/lib/audit-copy.test.ts`, `audit-query.test.ts` appends.
- jx (all `*.test.tsx`, excluded from the E2E fingerprint [Certain: `scripts/ci/android-e2e-fingerprint.sh` EXCLUDES]): **new** `components/queue/GuestVisitSheet.test.tsx`; appends to `QueueScreen.test.tsx`, `QueueOrderCard.test.tsx`, `WaitingForTeaCard.test.tsx`, `CancelSheet.test.tsx`, `LedgerList.test.tsx` (replaces the 07-A characterization, §9 #8), `src/queue-routes.test.tsx` (D-51 links).
- pw `audit-log.spec.ts` append (UX-AC-B17), `tv-real.spec.ts` append (UX-AC-B18), `smoke.spec.ts` append (T-B9, approved); helper `e2e/test-utils` `createGuestVisit` (service-role `rpc/queue_create_guest_visit` with a pool staff actor at a throwaway center).
- mo **new** `staff-guest.yaml`, `staff-guest-cancel.yaml`; `scripts/queue.js` gains `last_guest`, `expect_guest`, `end_guests` actions (§8).
- sh appends: `maestro-taps.test.sh` (guest tap counts + settle order), `regression-wiring.test.sh` (07b downs step, cron switch-off, `queue-action-guest.test.ts` in the hosted Deno list), `seed-volume-guard.test.ts` + `volume-timing.test.sh` (part 1 member-only, part 7, B-4; no T18, C-1; two sessions, §7).

### 2. Characterization first (green on the 07-A HEAD, before M4; a trivial test-only step)
pg `0050_characterization_07b`, test names `char-07b: …`:
1. **Every 04/05/07-A writer × member visit** (Risk 1): `member_check_in` (body keys and values, token n+1, debit −1), `queue_advance_order` over every tea/shake edge, `member_complete_tea` (own visit ok; a staff actor → `not_found`), `queue_cancel_visit` with and without refund (bodies, rows, one `visit.cancelled` row with `refund_entry_id`), `queue_refund_visit` (`ok`, `already_refunded`, `not_refundable`), `admin_adjust_credits` linked +1 on a served visit, `private.close_stale_visits()` on a stale member visit (timezone trick, count from this file's own stale set, 0036 l.606 pattern). Pins response key sets and row effects, never jsonb key order or `staff_queue` row order.
2. **B-6 byte-identity:** `md5(prosrc)` + attributes + EXECUTE of `queue_advance_order`, `member_complete_tea`, `member_check_in`, `admin_adjust_credits`, `close_visit`, `day_close_visit`, `tv_board`, `tv_settings` recorded at the 07-A HEAD and pinned (literal md5s in the file). Stays green through M4/M5 only if those functions are not recreated (B-6 (a)); if the owner rules B-6 (b), the `queue_advance_order` md5 row is replaced by a behaviour pin in the same step (listed in §9 as #B6-b).
3. `staff_queue` / `staff_unserved_visits` values of the 23 existing columns for a member row (incl. `is_own` true/false, `refunded`), so M5's view rewrite cannot change them.
4. `visits`/`orders` columns, nullability and constraint names as of 07-A (printed with `diag`, asserted as the 07-A set ⊆ current; M4 adds, never removes).

### 3. AC → test map
| AC | Tests (file: cases) | Where | Plan step type |
|---|---|---|---|
| B1 | pg 0049: S@A and CA@A (through the center role): one `visits` row exact (`kind`, null membership/user, `center_id`, `active`, `service_day` = center-local day of a Pacific/Kiritimati center (04 trick), `token_no`, `request_id`, `scan_to_submit_ms` null); tea `queued` + shake `locked`, `user_id` null, labels = the menu rows; 0 `credit_ledger`/`credit_ledger_notes` rows; exactly one audit row with every AC-B1 column and `after` key set = exactly `{kind, token_no, service_day, tea_code, temperature_code, shake_code, surprise}`, `actor_role` `staff` resp. `center_admin`; body key set = AC-B1 (nested `tea`, `shake` key sets) and values = the rows; `surprise:true` → `tea.flavorId`/`label` = the order row's item and one of the center's active flavors (no pin on which, §plan-choice). fn queue-action-guest: the same 200 over HTTP as staff and CA (L + N) | PR; N | migration + function (single) |
| B2 | pg 0049: member check-in, guest, member check-in at one fresh center → tokens n, n+1, n+2 (n read from the first body); a guest after 3 member visits of the day continues the sequence; a guest at another center starts at its own n. fn §4 (a)/(b): 20 concurrent mixed creations → distinct, gapless | PR; L | as B1 |
| B3 | fn (HTTP, before SQL): no/malformed/expired (L)/signed-out bearer → 401; body not an object, > 4 KB, missing/extra key, non-UUID `centerId`/`idempotencyKey`, menu id `''`/`'x'`/`1`, `surprise` `"true"`/null → 400 `invalid_request`; `shakeId` null → 400 `shake_required`; `temperatureId` null, `surprise:true` with a flavor, `surprise:false` with null flavor → 400 `invalid_order`; pending PIN (throwaway 5xxxx) → 403; member, PA without a center role, CB, SC, unknown `centerId` → 403 `forbidden`; 121st call → 429 (L, own throwaway staff). pg 0049 (SQL, each with "no idempotency row" or "idempotency row only" asserted): `invalid_request` for null actor/key/hash/center and a hash not `^[0-9a-f]{64}$`; the step-3 order (e.g. `forbidden` + null shake → `forbidden`); `menu_item_unavailable` stored for an inactive item, a wrong kind, another center's item, "Surprise me" with no active flavor (replay identical); `idempotency_conflict`; token cap: an owner-built guest visit with token 9999 today (with its orders and `visit.guest_created` row) → the next call raises **23514** (SQLSTATE pinned, message not), nothing written; fn L: the same → 500 `{ok:false, code:'error'}`. `center_inactive` stored: §4 (e) forced | PR; N (all but expired, 429, cap); L | auth/function (single) |
| B4 | pg 0049: same key + body × 5 sequential → identical jsonb, 1 visit, 2 orders, 1 audit row, 1 idempotency row. fn: × 5 concurrent → identical bodies (L + N); §4 (c), (d) | PR; N; L | as B1 |
| B5 | pg 0049: every 05 edge on a guest visit via `queue_advance_order` (tea queued→preparing→served→completed unlocks the shake, shake →served completes the visit `completed`/`served`); `member_complete_tea` on a guest visit by S, CA, M → `not_found`; `staff_queue` as S: guest row `visit_kind='guest'`, `member_name` null, `is_own` false, `refunded` false, member rows `visit_kind='member'`; `staff_unserved_visits`: a cancelled guest visit with a cancelled shake absent, the member twin present; `tv_board(A)` returns the guest's rows (token, kind, state) and `pg_get_function_result` unchanged (0040/0038 pins kept + 0050 md5); `console_audit_events.visit_kind = 'guest'` and `token_no` set for the guest's `visit.guest_created`, `order.advanced`, `visit.cancelled`, `visit.day_closed` rows, `subject_name` null. fn: `advance` and `tea_done` (→ 404 `not_found`) over HTTP (N) | PR; N | migration (single) |
| B6 | pg 0049: `cancel` `refund:false` → 05 result (visit `cancelled`/`staff_cancelled`, open orders cancelled, one `visit.cancelled` row, `refund_entry_id` null); `cancel` `refund:true` and `refund` → `{ok:false, code:'not_refundable', visitKind:'guest'}` exact, **no idempotency row**, nothing written, and a later `cancel` `refund:false` with the **same key** succeeds (proves not stored); `admin_adjust_credits` naming a guest visit → `invalid_visit`. pg 0048 (as owner, AC-B6 DB part): ledger row naming a guest visit → `debit`/`refund`/`adjustment` 22023, `grant` (and the other non-visit types) 23514 `credit_ledger_shape`, with `credit_ledger_reserved_types` disabled in the case → 23503 `credit_ledger_visit_fk`. fn: both refusals → 409 over HTTP (N) | PR; N | ledger (single) |
| B7 | pg 0049: a stale guest visit (Pacific/Kiritimati center, built through the function, then the clock trick of 0036) → `close_stale_visits()` closes it (`cancelled`/`day_closed`, open orders cancelled, one system `visit.day_closed` row, still 0 ledger rows); count asserted over this file's own stale set; prosrc: still `for update skip locked`, no `for share` (0036 l.683–689 kept) and the guest branch locks `public.visits` (text check). SKIP LOCKED behaviour: §4 (f) only (two sessions) | PR; L | migration (single) |
| B8 | pg 0048, one case per clause, each making every other constraint pass (CHECK order is by name, Likely): guest + membership, guest + user, member without membership, member with membership but null user → 23514 `visits_kind_shape`; guest at a non-existent center → 23503 `visits_center_fk` (member-visit variant asserts 23503 only, no constraint name: two RI triggers can fire); order on a guest visit with a user, on a member visit with another or null user → 23514 `orders: user does not match the visit` (BEFORE trigger, before the FK); unknown `visit_id` → 23503; order `center_id` ≠ visit's (same user) → 23503 `orders_visit_center_fk`; at `set constraints … immediate`: guest without tea / without shake / two teas / without its audit row / with an audit row of another action → 23514 guest message verbatim (the "any ledger row" clause cannot be reached at commit, T-B11; proven at insert, row B6); complete guest → passes; member message verbatim (0024 l.494–515 unchanged); `update visits set kind` → 42501 | PR | migration (single) |
| B9 | pg 0051 matrix + pg 0052 EXECUTE (§5) | PR | RLS/grants (single) |
| B10 | the whole suite with only §9's rows changed; 0050 green before and after; nightly T7/T10/T11/T16 (post-merge, T-B5) | all; N | — |
| B11 | sh `volume-timing.test.sh` parts 1/7 (+B-4) §7 (no T18, C-1); hosted proof post-merge (T-B5) | N dev | script with DB URL (single) |
| B12 | sh `07b_down.test.sh` §6; `02_app_role.test.sh` unedited re-runs the new downs on its near-empty stack | PR (db job) | migration + CI step (single) |
| B13 | sh `mobile-native-unchanged` (unchanged) + fingerprint diff by the verifier + the labelled run logs (§8, T-B1) | PR (label) | — |

### 3a. UX-AC → test map
| UX-AC | Tests | Where |
|---|---|---|
| B1 | jx QueueScreen: header children order (walk `props.children`) one center: name, "Add guest", "More"; two centers: + "Change" after "Add guest"; role button, label "Add guest visit", testID `queue-add-guest`, `minHeight`/`minWidth` ≥ 48; absent on the `forbidden`/`center_inactive` access screens and in Member view; enabled while loading, after a failed read, stale and offline | PR |
| B2 | jx GuestVisitSheet: TalkBack order (children walk), the intro line, "Surprise me" + sub, heading "Shake", no text matching `/uses 1 credit/`; one-temperature menu double → temperature preselected, no flavor preselected; two-temperature double → none preselected; complete summary lines | PR |
| B3 | jx: nothing chosen → no `queue-action` call, "Choose a tea flavor." + "Choose a shake." under their groups, not live regions; one focus event on the "Tea flavor" group | PR |
| B4 | mo `staff-guest.yaml` + sh `maestro-taps.test.sh`: between `# taps:start/end` exactly 6 `tapOn` with the fixture menu (two temperatures, T-B3): `queue-add-guest`, a flavor, a temperature, a shake, `guest-submit`, `guest-done`; exactly 3 are not drink choices; `guest-token` asserted before `guest-done`; toast text; card `queue-card-tea-${token}` label "Token …, guest, …". "At the bottom" is proven in jx (FIFO by `tea_queued_at`), not in Maestro (T-B4) | mo L (label) |
| B5 | jx GuestVisitSheet + QueueScreen: title, token label "Guest token 0 1 5", exactly one focus event, no `accessibilityLiveRegion`, the two lines incl. "Ginger (surprise) · Warm · Vanilla", `Vibration.vibrate` once with 40; Done / back / Close / scrim each → closes, focus to `queue-add-guest`, toast, one queue read, and a poll returning the new `visitId` makes **no** `announceForAccessibility` "New tea order, token 0 1 5." while another phone's (a second new visit) is announced | PR |
| B6 | jx: double press → exactly one `invokeQueueAction`; body keys exactly the 7, `action:'guest'`, `centerId` = prop; while pending "Adding…", `busy:true`, tiles locked, Cancel/Close/back/scrim no-ops | PR |
| B7 | jx: timeout double → alert focused, "Try again" re-sends the same key and deep-equal body; "Change drinks" + submit → a new key; closing → Queue notice text, no request | PR |
| B8 | jx: one case per code (doubles), incl. `menu_item_unavailable` → exactly one `fetchMenu` re-read and `pickIn` behaviour; unknown code → new key on the next press; `forbidden`/`center_inactive` → access screens; `unauthorized`/`pin_change_required` → `onAccessChanged(code)` only | PR |
| B9 | jx: menu pending / failed + "Try again" re-read / no shake → dashed card, no primary / offline → disabled primary + reason, press sends nothing | PR |
| B10 | jx QueueOrderCard: guest row → "◇" hidden (`includeHiddenElements`), "Guest", summary label, no name line; tea `served` → "Tea done" + hint; member row with `member_name:null` → no "Guest", no hint | PR |
| B11 | jx WaitingForTeaCard: tag, summary, "Tea done" sends `advance` for the tea (one press) | PR |
| B12 | mo `staff-guest.yaml` second half: Start preparing, Mark served, (Shake tab) Tea done, Start preparing, Mark served, each followed by `extendedWaitUntil` of the next server state; then `queue.js expect_guest` → `completed` | mo L (label) |
| B13 | jx CancelSheet (guest row): copy, no `checkbox` role and no `/Refund/` text, request `{action:'cancel', visitId, reason, refund:false}`, toast; `not_refundable` + `visitKind:'guest'` → the generic 05 copy "The shake was served, so this visit can't be refunded here." unchanged (C-2: no guest line, no `visitKind` copy test). mo `staff-guest-cancel.yaml` (UI cancel, `expect_guest` → `cancelled`/`staff_cancelled`) | PR; mo L |
| B14 | pg 0049 (`staff_unserved_visits` excludes guests). No jx case: the screen has no client filter by design, so a jx "lists only the member" case would only echo its double (T-B6) | PR |
| B15 | jx order check (children walk of the sheet, then of the result) + **M** TalkBack on a real phone (release checklist §B10 (1)) | PR; M |
| B16 | jx LedgerList (replaces the 07-A case, §9 #8) + vt `ledgerCopy`: `('adjustment','android')` "Correction", `('adjustment','console')` "Adjustment" | PR |
| B17 | pw audit-log (pool staff at throwaway center X, not the fixture staff, T-B7): guest created by `createGuestVisit`, cancelled through the service-role `queue_cancel_visit` with reason "Guest left"; rows as stated; page HTML has no `tea_code`/`shake_code` value (the codes of the throwaway menu) | PR; N |
| B18 | pw tv-real (throwaway center, existing pattern): guest tea `queued` → `tv-row-tea-{token}` "Waiting" (erratum, owner 15 Dec), page text has no "Guest" | PR (and N if tv-real runs there today) |
| B19 | jx `queue-routes.test.tsx`: `wellnesspass://queue?guest=1&token=015` and `/?addGuest=1` → no `guest-sheet`, no "015", `Vibration.vibrate` not called, no `invokeQueueAction` | PR |
| B20 | jx style checks only (T-B8): header row `flexWrap: 'wrap'`, no `numberOfLines` on the three labels, hit areas ≥ 48; sheet content scrollable; token `maxFontSizeMultiplier` 1.5; tag row wraps. Real fit at 320 dp / 200 %: **M** | PR; M |
| B21 | jx style checks: `minHeight` ≥ 56 / ≥ 48 for the listed elements | PR |
| Smoke | pw `smoke.spec.ts` append (T-B9, **approved** owner 15 Dec 14:56): `@smoke` anon `rpc/queue_create_guest_visit` → refused (401/403/404, 42501 or PGRST202), nothing executed (token-less, read-only) | S |

### 4. Concurrency and races (fn `admin-sql-concurrency.test.ts` describe `07-B races`; L only, `SUPABASE_DB_URL` must be local)
One throwaway center per describe (never shared with the 05/07-A races, whose per-iteration checks count all visits of their center); each RPC on its own connection; forced cases use the held-T1 pattern (`pg_blocking_pids` wait) **and assert the waiter's `pg_locks` row** (relation or `advisory` class 4) so a case cannot pass on an accidental serialisation (07-A tester condition); sampled cases 20 iterations; after each iteration the **member-only part 1 SQL and the part 7 SQL verbatim** (the same text session B puts in `volume-timing.test.sh`) over this center return 0, and no 40P01 occurred. A green-on-arrival race proves nothing about a missing lock (07-A R-2 residual): the verifier's static lock-order check against the NFR table is the other half.
| Race | Determinism | Expected |
|---|---|---|
| (a) guest ∥ guest (different keys) | forced (T1 holds after its token; T2 waits on advisory class 4) + sampled 20 | distinct consecutive tokens; 2 visits |
| (b) guest ∥ `member_check_in` (same center, day) | forced both ways (waiter on advisory class 4) + sampled 20 (10 + 10 at once) | tokens distinct and gapless 1..20; 10 debits, 0 ledger rows on guests |
| (c) same key + same body × 5 | sampled | identical bodies; 1 visit |
| (d) same key, different body, concurrent | forced (waiter on `idempotency_keys`) | one 200, one `idempotency_conflict`; 1 visit |
| (e) guest ∥ `admin_set_center_active(false)` | forced both ways: deactivation first (T1 holds the center `FOR UPDATE`; guest passes authZ, claims, waits on `centers`) → stored `center_inactive`, 0 visits, replay identical; guest first (T1 holds `FOR SHARE`) → deactivation waits on `centers`, guest visit created | no 40P01 |
| (f) guest advance/cancel ∥ `close_stale_visits()` on a stale guest visit (timezone trick) | forced: T1 (advance) holds the visit → the job returns without it and is **not** in `pg_blocking_pids` (SKIP LOCKED); reverse: job uncommitted → advance waits on `visits`, then `visit_not_active` | never a wait by the job; ≤ 1 close |
| (g) guest cancel ∥ guest advance | forced both ways | the 05 compare-and-set loser code; one transition |
| (h) mixed: guest creates ∥ member check-ins ∥ guest/member advances ∥ `close_stale_visits()` ∥ member adjustments | sampled 20 | no 40P01; part 1 + part 7 = 0 |

### 5. Isolation (pg 0051) and privacy
- Personas of `isolation_prelude_07.psql` (anon, M, MAB, S, SM, CA, CB, PA, T, SC, CC) × `visits`, `orders`, `my_visits`, `ledger_history`, `staff_queue`, `staff_unserved_visits`, `console_audit_events`, `tv_board(A)`: guest rows visible exactly per AC-B9 (S/SM/CA@A: A's guests; CB: none of A's; PA: all in visits, orders, console_audit_events; 0 in staff_queue, staff_unserved_visits (D-56; architect ruling 15 Dec); M, MAB, T, SC, CC: 0; anon 42501 except `tv_board`, which shows token/kind/state rows of the guest and no id). Cell counts printed and pinned; seed guard (the guest rows exist as owner) so a 0-row cell cannot pass on an empty seed.
- Coverage guards stay as they are (no new view); 0023 (e) FK guard sees `orders_visit_center_fk` (orders → visits, already in its matrix) [Certain: 0023 l.268–283].
- Privacy: the guest audit row's `after` holds only the 7 keys (0049); `row_to_json` of every guest row in `visits`, `orders`, `staff_queue`, `console_audit_events` holds no phone pattern and no name of the prelude (0051); fn log scan (L) for the guest suite (`zz-functions-log` append).

### 6. Down test `supabase/tests/migrations/07b_down.test.sh` (B-3 (a); `db` job step "Migration test 07-B downs" + its cron switch-off)
TAP with a fixed plan count and one `ok` line per fact (07_down pattern; missing line = fail). Local stack guard first. Phones: staff `+91 90000 07092`, member `+91 90000 67092` (pool), both documented by the builder in `docs/test-data.md`.
1. `db reset --version 20261212000003`; fingerprint F07A: md5 + attributes + EXECUTE of `queue_cancel_visit`, `queue_refund_visit`, `close_stale_visits`, `visits_check_complete`, `orders_before_insert`, `visits_before_update`; `pg_get_viewdef` + grants + `reloptions` of the three views; constraints of `visits`/`orders`; nullability of `visits.membership_id`, `visits.user_id`, `orders.user_id`; no `visit_kind` type.
2. Up M4 then M5 with `psql -1 -f` each + `migration repair --status applied`; one member visit through `member_check_in`; `pg_depend`: no object depends on `staff_queue`, `staff_unserved_visits`, `console_audit_events` (the architect's [Likely]).
3. M5.down → `queue_create_guest_visit` gone; views have 23 / 18 columns again and their F07A definitions and grants; functions md5 = F07A. M4.down → catalog = F07A; the member visit is still there; no row deleted (counts).
4. **Refusal:** re-up M4 + M5, create one guest visit, M5.down, then M4.down → exit non-zero with SQLSTATE 55000 and the guard text, and the catalog after it = the post-M5.down catalog (column `kind`, constraints, guest row all present: "changes nothing").
5. `migration repair --status reverted` + `db reset --version <M5>` → objects back (clean re-up); final plain `db reset`.
- `07_down.test.sh` and the 02–06 down tests need **no** edit: each pins its reset versions and ends with a plain reset [Certain: 07_down l.205, l.526–531; 05_down l.180, l.529, l.543; 06_down l.159, l.261]; `02_app_role.test.sh` runs every down on a near-empty stack (the M4 guard passes: no guest there) [Likely].

### 7. Nightly (`scripts/tests/volume-timing.test.sh`, dev only, after `assert-dev-db-url.sh`; two tester sessions, author ≠ checker; **no T18, cut C-1**)
- **Part 1 (O-10, ruled):** the `reconcile` SQL counts `kind = 'member'` visits per center and per visit, and adds "debits naming a guest visit"; output contract `<m>|<visits>|<debits>` and the line text unchanged.
- **Part 7:** psql step **`reconcile_guest`** (read-only, all of dev): `r7a|<m>|<guest visits>`, `r7b|…`, `r7c|…`; lines `reconciliation-7a (guest visits: no ledger row; all of dev, read-only): <m> mismatches over <n> guest visits PASS|FAIL`, `-7b (one tea + one shake, null user, the visit's center)`, `-7c (one visit.guest_created row per guest visit, token matches; none orphaned)`; missing/garbled → `no usable result FAIL`; one gate each. The step name avoids `VOLUME_SHARD_RE` (`T1[0-4]|catalog|T17|reconcile07`): `reconcile07b` would match `reconcile07` and land in the heavier shard 1.
- **B-4 (a):** `reconcile05` part 3 and `reconcile07` 6d count against `kind = 'member'` visits (stricter; §9 #12).
- **Session A** (tester A, `test:`, red): `seed-volume-guard.test.ts` additive stub field (`reconcileGuest`; defaults pass, so every existing test stays green) and new tests, names holding `reconcile_guest` or `part 1 member` (shard 2; none matches `VOLUME_SHARD_RE`): part 1 SQL reads `kind` and names `'member'` and the guest-debit check; part 7 lines parsed, nonzero → FAIL, missing/garbled → FAIL; B-4 SQL text names `'member'` in parts 3 and 6d; "earlier gates unchanged with part 7 added" (curl counts 92, 40, 20, sign-ins 2, every earlier gate PASS, exactly one `reconciliation ` line); `--self-test` header `# self-test verdict (07-B, AC-B11): …`. Red in CI `scripts volume (2/2)`: no `reconciliation-7a` lines, no `kind` in the part 1 SQL. Shard 2 grows ≈ 1–2 min to ≈ 11 min [Likely]; a rebalance is an owner call (#106 precedent), not done by default.
- **Session B** (tester B, `test:`, green): `volume-timing.test.sh` only — part 7, the part 1/3/6d edits (ruled #11, #12), self-test verdicts. `seed-volume-guard.test.ts` untouched.
- **Not provable before merge:** dev has no M4/M5 until the deploy's `db push` (part 1 and part 7 fail 42703 on `visits.kind` by construction). Proof after merge: one `regression.yml` dispatch on main after the merge's `deploy` job, then the next nightly (07-A A13(h) pattern; T-B5).

### 8. Android plan
- **Cold build, once per fingerprint:** `packages/domain/src/{queue,credits,ledgerCopy}.ts` (`errorCopy.ts` unchanged, C-2) and `apps/mobile/src/**` non-test files change the E2E fingerprint [Certain: architecture.md Release policy 1]. `mobile-native-unchanged` stays green (no native dependency, no `app.json`). Evidence (AC-B13, T-B1): the verifier runs `scripts/ci/android-e2e-fingerprint.sh` on the merge base and the PR head; the changed tracked paths are ⊆ `packages/domain/src/*.ts` and `apps/mobile/src/**` (non-test); the first labelled run logs a cache miss and builds; the next labelled run on the same head (same PR ref) logs `E2E APK: cache hit`. After the merge, the first main run (nightly or dispatch) builds the APK cold (`E2E APK: built and stored (…)`, expected, not a failure), because the APK cache saved under the PR ref (`refs/pull/<n>/merge`) does not carry over to main; a cache hit is expected from the next run on the same ref (main). *(Post-approval wording correction, tester 15 Dec, architect plan review I-2; was "the next labelled run (or nightly) on the same head logs `E2E APK: cache hit`".)*
- **Flows** (ephemeral stack only; `queue.js` refuses non-localhost): fixture staff `…0002` at E2E Center (one center → Queue in place), E2E Center's fixture menu; no pool member and no wallet is touched (guests have no account). Both flows: `onFlowStart` `queue.js end_guests` (none expected), `---`, `clearState` → `runScript scripts/settle.js` → `launchApp` (D-52 #44 settle), sign-in, then:
  - `staff-guest.yaml` (UX-AC-B4, B12): `# taps:start` … the 6 add-guest taps … `queue.js last_guest` (output `gToken`, `gTokenSpoken`; read through the service role, ephemeral only) → `assertVisible {id: guest-token, text: "Guest token ${output.gTokenSpoken}"}` before `guest-done` → `guest-done` tap and its toast wait `# taps:end` → card `queue-card-tea-${output.gToken}` label "Token …, guest, …" → serve to the end (5 taps and the Shake-tab switch, after the markers, each followed by `extendedWaitUntil`); `expect_guest` → `completed`. *(Wording fix, tester 15 Dec, plan P-B15: `# taps:end` was after the serve, contradicting the AC-map row B4.)*
  - `staff-guest-cancel.yaml` (UX-AC-B13): create (as above, outside the tap markers) → `queue-more-tea-${output.gToken}` → "Cancel visit…" → reason → "Cancel visit"; `assertNotVisible` "Refund.*"; toast "Guest token … cancelled."; `expect_guest` → `cancelled`/`staff_cancelled`.
  - `onFlowComplete`: `queue.js end_guests CENTER` cancels any guest visit still active at the center (actor fixture staff, no refund possible), so later flows' `counts` stay right.
- `maestro-taps.test.sh` append (static, green on arrival once the flows exist): markers, tap lists, wait after every tap, settle order, `queue.js` guard/no `console.log`/no body in messages for the new actions. `android-e2e-flows.test.ts` S4 21 → 23 (§9 #17).
- **D-52 / #44:** no retry, no flow-side relaunch; a `#44 relaunch` in the summary is reported, a failing labelled run is reported with its per-flow diagnostics and never re-run into green without an orchestrator/owner decision (07-A lesson); a re-run never counts as first-attempt evidence.
- **Red for the flows (T-B2, approved owner 15 Dec 14:56):** the mobile steps' red is the jx red in `unit` (the same testIDs and copy); no flows-only labelled red run. The flows' first labelled run is the builder's green run (cold build); the merge-checkpoint labelled run is the cache-hit proof (AC-B13).

### 9. Existing tests that change — tester sweep (confirms and extends the architect's table below; **ruled at the spec gate, owner 15 Dec 14:56**, B-1)
Swept in addition to the architect's list: every `prosrc`/action-literal scan (0042, 0046), view/column pins (0032, 0038, 0046), FK/constraint guards (0023, 0024, 0025), type/USAGE checks (0022, 0028, 0037), `23502`/`23503` expectations, the reconcile helpers of every fn file (`checkin.ts`, `queue.ts`), web `audit-copy.test.ts`, domain `ledgerCopy.test.ts`/`MemberWallet.test.tsx`, mobile `QueueScreen.test.tsx` header cases, and `scripts/tests/*` flow/shard/wiring counts.
| # | Status after the sweep | Change | Kind | Ruling |
|---|---|---|---|---|
| 1–7, 9 | **confirmed** (lines checked) | as the architect's table | exact set/list +1 | **Ruled (owner 15 Dec 14:56)** |
| 8 | **confirmed** `LedgerList.test.tsx` l.172–207 | replaced by the UX-AC-B16 case | intended contract change (O-7 (b)) | **Ruled (owner 15 Dec 14:56)** |
| 10 | **corrected: no existing assertion changes.** Adding `visit.guest_created` to `audit-actions-07.json` would make `audit-copy.test.ts` l.410 `toHaveLength(23)` fail. Leave the fixture (a recorded 06 snapshot) and l.410 as they are; append a 07-B case "visit.guest_created has its label, About and Details" | additive | n |
| 11 | confirmed | part 1 member-only + guest-debit check | ruled (O-10) | **Ruled (O-10)** |
| 12 | confirmed (l.1234–1240, l.1687–1693) | parts 3/6d over member visits | stricter (B-4) | **Ruled (owner 15 Dec 14:56)** |
| 13 | **corrected:** no `VOLUME_SHARD_RE` change; new names avoid it (§7) | new steps and tests only | additive | n |
| 14 | confirmed (l.252–257) | 7 steps, 8 switch-offs | stricter (B-3 (a)) | **Ruled (owner 15 Dec 14:56)** |
| 15 | confirmed; **no `errorCopy.test.ts` change at all after C-2** (no `visitKind` case). Conditional: if the builder maps `shake_required`/`invalid_order`/`menu_item_unavailable` through `errorCopy` on the `queue` surface, `APPLICABLE` (l.77–79) gains `'queue'` and existing "not applicable → generic" expectations for `queue` change → that would need a ruling; the tests assume the sheet uses the designer's strings (or the existing `checkin` surface), so **no** change | none | n (y only in the conditional case) |
| **16** | **new:** `0046_audit_read.test.sql` l.53–63 `t46_actions` and the guard l.146–154 ("category case list = every audit action the current functions write") fail once M5 writes `visit.guest_created`; the seed guard l.107–108 pins `k=23` (one K row per listed action) | + `('visit.guest_created', 'visit')`; `k=24`, message "24 action rows at K" | exact list +1 | **Ruled (owner 15 Dec 14:56)** |
| **17** | **new:** `scripts/tests/android-e2e-flows.test.ts` l.79–84 "S4 the real flow set is 21 flows" | 23, + `FLOWS_07B = ['staff-guest', 'staff-guest-cancel']` named | exact count +2 | **Ruled (owner 15 Dec 14:56)** |
| **18** | **new, additive:** `regression-wiring.test.sh` case "hosted Deno list holds `queue-action-guest.test.ts`" (as cases 11/15/31) | new case | additive | n |
| B6-b | not needed: owner ruled B-6 (a), so the 0050 md5 pin of `queue_advance_order` stays | — | — | — |
Checked and **unchanged** (beyond the architect's pin list): 0023 (e) FK guard; 0024 l.282–286 (`23503|23514` already allowed), l.451–462 (`@>` set, new FKs RESTRICT); 0025 `credit_ledger_visit_fk` shape; 0028 l.47/0022 l.79 USAGE checks (new type adds, removes nothing); 0038 l.110–119 (20-name subset); `MemberWallet.test.tsx` l.295–312 and `ledgerCopy.test.ts` l.23–26 (unknown-type fallback keeps working); `QueueScreen.test.tsx` header (l.958–978 assert presence, not the full button set); `queue-action.test.ts` (its unknown action is `'serve'`, l.528) — and it stays guest-free by design (§1); `member-checkin.test.ts` / `queue-visibility.test.ts` reconcile their own centers only. **Data-hygiene finding:** the architect's `docs/test-data.md` line "or the reusable `e2e-queue-n`" must drop `e2e-queue-n` (T-B10).
**Totals:** 18 rows; existing assertions change in #1–#9, #12, #14, #16, #17 (13 rows, each exact or stricter; #11 already ruled); additive #10, #13, #18; #15 no change (C-2). No test is weakened, skipped or deleted.

### 10. Test data hygiene (the builder adds the 07-B lines to `docs/test-data.md`)
- Guests need no account: **no pool member and no fixture wallet** is used for a guest. Actors: fn — fixed pool "E2E Guest Staff 1–2", "E2E Guest CA" (`+91 90000 6xxxx–9xxxx`, never deleted), throwaway `5xxxx` users for pending-PIN and rate limit; pw — pool staff at throwaway centers; mo — fixture staff `…0002` at E2E Center on the **ephemeral** stack only.
- Centers: L/PR — throwaway `e2e-tmp-<runId>-<n>`; N (fn) — **one new reusable center `e2e-guest-n`** (looked up by slug, reactivated at the start, deactivated in `finally`; T-B10); never `e2e-queue-n` or `e2e-adjust-n` (their files reconcile all visits of the center), never E2E Center on hosted dev.
- Every guest visit a test creates ends in the test (served or cancelled), so part 5 never sees a stale one; hosted growth ≤ 5 guest visits + 10 orders + audit rows per nightly at `e2e-guest-n`; plus ≤ 2 guest visits + 4 orders per nightly at throwaway `e2e-tmp-*` centers from the B8b Playwright cases (owner 15 Dec: the 5 cap covers `e2e-guest-n` only) (Risk 7; owner 15 Dec 18:3x IST: 5, was 3, so the B4 refusal cases also run on hosted dev). pgTAP personas `+91 90000 030xx`, in-transaction, rolled back. Cancel reasons carry a run marker, never a phone or name.

### 11. Flags (T-B; decided at the spec gate, owner 15 Dec 14:56: T-B1..T-B11 as proposed, with the designer's UX fixes)
- **T-B1 (AC-B13) "builds once":** not observable inside one run. Fix: AC-B13 reads "the first labelled run on the new fingerprint builds; the next run on the same head logs `E2E APK: cache hit`; changed fingerprint paths ⊆ `packages/domain/src` + `apps/mobile/src` non-test" (§8). **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B2 (D-44 red for Maestro):** see §8 last bullet. **Approved (owner 15 Dec 14:56):** the jx red in `unit` stands in for a Maestro red run on the mobile step.
- **T-B3 (UX-AC-B4, §B3):** E2E Center's fixture menu has **two** temperatures (Hot, Cold) [Certain: `scripts/menu-default.ts` l.18–19, seeded at both fixture centers by `seed-fixtures.ts` l.67–78], so nothing is preselected and the Maestro path is 6 taps (3 outside the drink choices, unchanged). Fix: UX-AC-B4's tap list adds "a temperature"; §B3 "5 taps with the fixture menu" → 6. **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B4 (UX-AC-B4) "at the bottom":** Maestro cannot assert list position reliably; FIFO order is pinned in jx (QueueScreen) and by tokens in pg. Fix: none needed beyond this map; noted so the verifier does not read it as a gap. **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B5 (AC-B10 T-gates, AC-B11):** provable only on dev after the deploy (no M4/M5 on dev before). Proof = the post-merge dispatch + next nightly (07-A A13(h) pattern). **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B6 (UX-AC-B14 jx half):** vacuous (no client filter by design). Fix: UX-AC-B14 is "pgTAP only". **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B7 (UX-AC-B17) "created by the fixture staff":** on hosted dev that would put guests at E2E Center. Fix: pool staff at a throwaway center (07-A T-5 precedent). **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B8 (UX-AC-B20):** RN jest has no layout engine; "no truncation, second row" is a style check in jx (wrap, no `numberOfLines`, sizes) plus the manual real-phone line. **Decided (owner 15 Dec 14:56): as proposed.**
- **T-B9 (prod smoke):** the architect proposes no new smoke row. Proposal: one `@smoke` row, anon `rpc/queue_create_guest_visit` → refused, nothing executed (as 07-A's `rpc/admin_adjust_credits` row): the grant is the boundary. Owner decides. **Approved (owner 15 Dec 14:56):** `smoke.spec.ts` append (§3a Smoke row).
- **T-B10 (test data):** the architect's `docs/test-data.md` line allows guests at `e2e-queue-n`; that would break `queue-action.test.ts`'s closing `reconcile05` on hosted dev permanently (§1). Fix: guests at throwaway centers and a new reusable `e2e-guest-n` (owner approval, as 07-A T-a for `e2e-adjust-n`). **Approved (owner 15 Dec 14:56):** `e2e-guest-n`, never `e2e-queue-n`.
- **T-B11 (AC-B8) "a guest visit … with any ledger row":** a ledger row naming a guest visit is refused at insert by the reserved-types trigger (22023), the shape CHECK (23514) or the FK (23503, `credit_ledger.membership_id` NOT NULL can never match a guest), so the commit-time branch is unreachable with the triggers and FK in place. 0048 tests the other clauses at commit and the ledger clause at insert; the `visits_complete` ledger clause is checked only as text in `prosrc` (no case can reach it without disabling the FK, which owner tests do not do). Fix: AC-B8 notes the clause is defence in depth, proven at insert. **Decided (owner 15 Dec 14:56): as proposed.**

### 12. Fast-lane batches (proposal; CLAUDE.md never-batched list applies)
- **Trivial:** §2 characterization 0050 (test-only, green).
- **Never batched (single loop each):** M4 (0048); M5 `queue_create_guest_visit` + `queue-action` `guest` (0049 B1–B4, fn); M5 cancel/refund refusal + `close_stale_visits` branch (0049 B6/B7; ledger, visit end); M5 views + isolation + grants (0049 B5 reads, 0051, 0052; RLS/views); the §4 races; `07b_down` + `ci.yml` step + `regression-wiring` (CI); `volume-timing` part 1/7 + B-4 (DB URL, two sessions); the 07-B merge checkpoint.
- **Batch B-x (no write path):** `@wp/domain` moves and copy (vt), web `audit-copy`/`audit-query` (vt) + pw audit-log / tv-real appends.
- **Batch B-y (mobile UI):** GuestVisitSheet + QueueScreen header/toast/announcement (jx B1–B9, B15, B19–B21); **B-z:** cards, CancelSheet, LedgerList (jx B10–B13, B16). Both send no ledger write; the guest create writes visits only. The planner decides whether B-y stays single (it is the only new write UI).

### 13. Testability IDs (builder adds exactly these, no accessibility props; 07-B mobile steps)
| ID | Element | Screen |
|---|---|---|
| `queue-add-guest` | the "Add guest" header Pressable (label "Add guest visit") | Queue |
| `guest-sheet` | the sheet's root content View (present only while open) | Queue → GuestVisitSheet |
| `guest-submit` | the "Add guest visit" primary Pressable | GuestVisitSheet |
| `guest-token` | the one accessible token block whose label is "Guest token 0 1 5" | GuestVisitSheet result |
| `guest-done` | the "Done" Pressable | GuestVisitSheet result |
| `guest-change-drinks` | the "Change drinks" Pressable (no-answer state) | GuestVisitSheet |
The designer's proposed `guest-tag-{token}` is **not** needed (jx finds the tag within the card; Maestro reads the card's label) and is not added.

### Existing tests that change (owner rules once at the spec gate, B-1)
Swept: every `supabase/tests/*.sql` catalog/exact-set assertion (pg_trigger, pg_constraint, pg_proc/prosrc, pg_attribute, columns_are, policies, grants, sequences), `supabase/tests/migrations/*.sh`, `supabase/tests/functions/*.ts`, `packages/domain/src/*.test.ts`, `apps/web/lib/*.test.ts`, `apps/mobile/src/**/*.test.tsx`, `scripts/tests/*`.

| # | Test (file:line) | Change | Additive? |
|---|---|---|---|
| 1 | `supabase/tests/0036_visit_end.test.sql:471–479` (AC-16 catalog: only `member_check_in` inserts into `public.visits`) | expected `{public.member_check_in, public.queue_create_guest_visit}`; message names both | no (exact set +1, still exact) |
| 2 | `supabase/tests/0038_reads_05.test.sql:90–107` (`staff_queue`, `staff_unserved_visits`: exactly the 23 columns) | 24 columns: + `'visit_kind:visit_kind'` last; messages "24" | no (exact list +1) |
| 3 | `supabase/tests/0046_audit_read.test.sql:111–115` (`columns_are` `console_audit_events`) | + `'visit_kind'` | no (exact list +1) |
| 4 | `supabase/tests/0042_characterization_07.test.sql:244–251` (audit action literals = the 22 recorded, excluding `credit.adjusted`) | exclusion set `{credit.adjusted, visit.guest_created}`; message "∪ {credit.adjusted, visit.guest_created}" | no (allowed set +1 named value) |
| 5 | `packages/domain/src/queue.test.ts:140` (`QUEUE_ACTIONS` exact) | `['advance', 'tea_done', 'cancel', 'refund', 'guest']` | no |
| 6 | `packages/domain/src/queue.test.ts:154–176` (`STAFF_QUEUE_COLUMNS` exact) | + `'visit_kind'` last | no |
| 7 | `packages/domain/src/credits.test.ts:128–139` (`LEDGER_ENTRY_TYPES` = 6) | 7 values, `'adjustment'` last (enum order); title "= 7" | no (B-2) |
| 8 | `apps/mobile/src/components/LedgerList.test.tsx:172–207` (07-A characterization: `adjustment` → "Other entry", no token, l.207 bans "Correction") | replaced by the UX-AC-B16 case: "Correction", token line when linked (spec.md §9 #B-1, pre-listed) | no (intended, O-7 (b)) |
| 9 | `apps/web/lib/audit-query.test.ts:64–67, 463` (`SELECT_COLUMNS` exact) | + `'visit_kind'` | no |
| 10 | `apps/web/lib/__fixtures__/audit-actions-07.json` (read by `audit-copy.test.ts:57, 408–416`: every action has a plain label) | + `visit.guest_created` (or a new 07-B fixture appended to the same read); the builder adds its label | yes |
| 11 | `scripts/tests/volume-timing.test.sh` `reconcile` (part 1, l.895–934) | per-center and per-visit checks over `kind='member'` visits + "no debit names a guest visit" | ruled (O-10) |
| 12 | `volume-timing.test.sh` `reconcile05` part 3 (l.1234–1240) and `reconcile07` 6d (l.1687–1693) | count against **member** visits | no (stricter; B-4) |
| 13 | `volume-timing.test.sh` + `scripts/tests/seed-volume-guard.test.ts` (stub run; l.2033 lists the unchanged gates) | + part 7 (new psql step, stubs and self-test lines; no T18, C-1); `scripts/tests/run.sh` `VOLUME_SHARD_RE` may need the part-7 step for shard balance (pinned by `regression-wiring.test.sh` #21) | yes (new steps); shard regex no |
| 14 | `scripts/tests/regression-wiring.test.sh:252–257` (6 migration-test steps, 7 cron switch-offs) | 7 steps (+ `07b_down`), 8 switch-offs | no (stricter; only if B-3 (a)) |
| 15 | `packages/domain/src/errorCopy.test.ts` | **no change** after cut C-2 (no `visitKind` variant; `not_refundable` already listed). Appending `'queue'` to `APPLICABLE` for `shake_required`/`invalid_order`/`menu_item_unavailable` only if the planner routes the guest sheet's copy through `errorCopy` (more cases, none removed) | — (optional additive) |

**15 rows: 11 change an existing assertion (each stays exact or gets stricter; #11 already ruled by O-10), 2 additive (#10, #13 new step), #15 no change after C-2, plus #13's shard regex. The tester's Test strategy table (rows up to #18) is the authoritative list; the owner approved #1–#9, #12, #14, #16, #17 (B-1).** No row weakens a test.

**Pins that stay green only because of a design choice (the builder must not break them; verifier checklist):**
- `0037_grants_05.test.sql:121–130` — trigger functions on `visits`/`orders` are exactly the 6: **no new trigger function** (the guest checks live in `visits_check_complete` and `orders_before_insert`).
- `0009_grants_02.test.sql:94–100`, `0028_grants_04.test.sql:169–176`, `0037_grants_05.test.sql:211–218` — private EXECUTE set for authenticated: **no new private helper**.
- `0009_grants_02.test.sql:62–83` — anon definer set `{tv_board, tv_settings}`: the new definer revokes anon.
- `0028_grants_04.test.sql:82–87`, `0037_grants_05.test.sql:132–138` — no new sequence.
- `0036_visit_end.test.sql:683–689` — `close_stale_visits` `prosrc` matches `for update skip locked` and **not** `for (no key |key )?share`: the guest branch uses `skip locked`; no comment in the body may contain "for share"/"key share".
- `0024_visits_orders.test.sql:479–484, 494–515` — `visits_complete` trigger shape (only the function changes) and the member message verbatim.
- `0024_visits_orders.test.sql:451–462` — every FK into/out of visits/orders is `ON DELETE RESTRICT` (the two new FKs are).
- `0017_ledger.test.sql:115–149`, `0025_debit_backstop.test.sql:241–251`, `0034:264–269`, `0043:262–265` — `credit_ledger` triggers: unchanged.
- `0037_grants_05.test.sql:296–345, 430–447` — signatures and attributes of `queue_cancel_visit`, `queue_refund_visit`, `close_stale_visits` (create or replace keeps them).
- `0047_grants_07.test.sql:103–120` — authenticated column-grant sweep: no column grant.
- `0038_reads_05.test.sql:110–119` — its literal 20-name list ⊆ view columns: still true.
- `supabase/tests/functions/queue-visibility.test.ts:205–216` (row keys = `STAFF_QUEUE_COLUMNS`) and `seed-volume-guard.test.ts:1118–1135` (T14 select = `STAFF_QUEUE_COLUMNS` at run time): green because the view column and the constant change in the same PR.
- `0026_member_check_in.test.sql:332, 691`, `0032:261` — AC-2 inside their own transaction (no guest visit there).
- `supabase/tests/migrations/07_down.test.sh` — its F07 snapshots are taken at `--version 20261212000003`, before M4/M5 [Certain: l.205, l.526–531]; `02_app_role.test.sh` runs the new downs on a near-empty stack (the M4 guard passes) [Likely].
- `packages/domain/src/errorCopy-unchanged.test.ts` — no existing `errorCopy` output changes (new contexts only).
- `apps/web/lib/adjustment.test.ts` — green through re-exports (B-2 (a)).
- `apps/mobile` row fixtures — `visit_kind` optional, so no fixture edit for typecheck.

**Plan-choice pins any new pgTAP should avoid or state explicitly:**
- CHECK order: Postgres evaluates CHECK constraints by name [Likely; 0024 l.23–26 relies on it]. A `visits_kind_shape` case must make every other CHECK pass, or accept `23514` without a constraint name.
- Statement order for a ledger row naming a guest visit: BEFORE triggers (`credit_ledger_before_insert`, then `credit_ledger_reserved_types`) → CHECK → FK. Expect 22023 for `debit`/`refund`/`adjustment`, 23514 `credit_ledger_shape` for the others, 23503 only with the reserved-types trigger disabled. (spec.md Test strategy B3's "FK 23503" holds only with the trigger disabled.)
- An order with the wrong user on an existing visit: 23514 from `orders_before_insert` (BEFORE trigger) — not 23503. With an unknown `visit_id`: 23503 (the trigger lets it through). When both order FKs would fail, do not pin which one names itself.
- Deferred checks: force with `set constraints all immediate` (H-4); a guest visit built by hand needs its `visit.guest_created` audit row or it fails at commit.
- No EXPLAIN plan assertions for 07-B (there is no 07-B timing gate, C-1). If one is added, use the owner-ruled 0046 settings (ANALYZE + `enable_bitmapscan/hashjoin/mergejoin/sort` off locally).
- "Surprise me": pin only that the chosen flavor is one of the center's active flavors, or use a one-flavor center.
- `close_stale_visits` is global: a file that creates stale guest visits must count expectations from its own transaction's stale set (0036 l.606 pattern); SKIP LOCKED itself only in the Deno concurrency file (two sessions).
- `staff_queue` row order is not a contract (the app sorts); token values are.
- jsonb key order is not a contract; pin key sets.
- The `admin-sql-concurrency.test.ts` AC-2 helper (l.560–568: count(visits) = count(debits)) must not be reused at a center where the test created a guest visit; use the member-only form.

## Proposed architecture changes (07 holds the lock; applied after the spec gate)
- **Core entities:** Visit "per membership" → "per membership (`kind` member) or a guest visit (`kind` guest: no membership, no user, no ledger entry; D-65)".
- **Permission matrix:** new row "Guest visit (create; cancel without refund)": Member —, Staff ✓ (own center, Android), Center admin ✓ (through their center role, Android), Platform admin — (without a center role).
- **Cross-cutting → Credits:** lock-order line + "07-B guest create: idempotency key → center `FOR SHARE` → token advisory lock; queue actions on a guest visit: key → center `FOR SHARE` → visit → orders (the visit row serialises a guest visit); `close_stale_visits` guest branch: visit `FOR UPDATE SKIP LOCKED` → orders". Replace "07 re-checks it when it adds visit writers" by "still unreachable after 07-B (guest visits have no membership, so `visits_one_active` never applies to them)".
- **Cross-cutting → Order states / Visit end:** "a guest visit is closed only by the 15-min job".
- **Database grants:** views list unchanged in membership; `staff_queue`/`staff_unserved_visits`/`console_audit_events` gain `visit_kind`.
- **Release policy 2 (b):** no new timing gate (C-1); reconciliation: "AC-2 over member visits; part 7: guest visits have 0 ledger rows, one tea + one shake with null user, and one `visit.guest_created` row"; part 3/6d over member visits (B-4). D-62 DB-gate list unchanged.
- **Release policy 3 (c):** "from 07-B: the owner keeps a paper tally of walk-in guests on the pilot days and compares it in `sdlc/releases/R1.md` with `count(visits where kind='guest')` per center-local day (intent metric 3; B-7)"; real-phone check of the Queue header with "Add guest" at 320 dp / 200 % font. **Prod smoke (Release policy 3, T-B9, owner 15 Dec 14:56):** + anon `rpc/queue_create_guest_visit` → refused (4xx: 401/403/404, 42501 or PGRST202), nothing executed. The 05 token-less `queue-action` POST already covers the `guest` action (Bearer check before the body [Certain: qa l.154–157]).
- **Decision log:**

| Date | Decision | Reason | Feature |
|---|---|---|---|
| 2026-12-15 | D-65 Guest visit (07-B): `visits.kind` `member`\|`guest`; a guest visit has null `membership_id`/`user_id` (CHECK `visits_kind_shape`), its own center FK and an `(visit_id, center_id)` order FK; orders carry the visit's user (null); token from the D-46 sequence under the same class-4 lock; no ledger row ever (the ledger FK cannot match, `credit_ledger_reserved_types`, and the deferred `visits_complete` guest branch: one tea, one shake, no ledger row, one `visit.guest_created` audit row); no one-active rule; serialisation point = the visit row; created only by `queue_create_guest_visit` behind `queue-action` `guest` (staff or center admin of the center, explicit `centerId`, SQL authZ; D-22); refund and cancel-with-refund → `not_refundable`; closed only by the 15-min job (visit `SKIP LOCKED`); `staff_queue`/`console_audit_events` expose `visit_kind`, Not served lists members only | ADM-03; owner O-3 (a), O-4 (a), O-5 (a), A-6 (a), A-7 (a) (12 Dec) and the 07-B spec gate. Rejected: a `guest_visits` table (every reader, the token sequence and the order FK need a union, A-7 (b)); a placeholder "guest" membership per center (fake wallet, breaks D-35/D-45 reconciliation); lazy close of guests (no next check-in) | 07 |

- **Amendments:**
  - **D-29:** "… never sent with an action, **except** `queue-action` `guest`, which carries the center the Queue shows; SQL decides `forbidden`/`center_inactive` (07-B, A-6)."
  - **D-45:** "`visits_complete` requires one −1 debit for a member visit and no ledger row (plus its `visit.guest_created` audit row) for a guest visit (07-B, D-65)."
  - **D-46:** "guest visits take tokens from the same per-center per-day sequence under the same lock (07-B)."
  - **D-54:** "guest visits are closed only by `close_stale_visits`, which locks the visit `FOR UPDATE SKIP LOCKED` (07-B)."
  - **D-55:** "a guest visit is never refundable: `not_refundable {visitKind:'guest'}` before the claim; the DB refuses any ledger row naming it (07-B)."
  - **D-56:** "07-B (applied): the views gain `visit_kind`; guests' `member_name` is null and `is_own` false; `staff_unserved_visits` lists member visits only."
  - **D-63:** "labels and limits move to `@wp/domain` with the Android label 'Correction' (07-B, B-2)."
- **Android impact (O-3/O-7):** JS-only (`apps/mobile/src/**`, `packages/domain/src/**`): no native dependency, no `app.json` change, so `mobile-native-unchanged` stays green and devices get an **EAS Update** on runtime 1.1.0 (no sideload). The CI E2E APK fingerprint changes (its inputs include `apps/mobile` and workspace packages minus tests [Certain: architecture.md Release policy 1]), so the first labelled `mobile-e2e` run and the first nightly build the APK **once** (≈ 40 min, accepted O-3/O-7); later runs hit the cache. Concretely: `packages/domain/src/queue.ts` (`QueueRequest` guest variant, `QUEUE_ACTIONS`, `STAFF_QUEUE_COLUMNS` + `visit_kind`), `credits.ts`, `ledgerCopy.ts` and `errorCopy.ts` are non-test files under `packages/**`, so they alone change the fingerprint even before any `apps/mobile` edit.

## Risks & areas of concern (ranked)
1. **Visit model change under every 05 writer.** A missed path is a stuck row or a 500. Mitigation: the writer/reader table above (each object checked against its source line), a characterization file green on the 07-A HEAD before M4 (every writer × member visit), then every writer × guest visit, plus the races in NFR.
2. **`close_stale_visits` silently skipping guests** if the branch is missed [Certain today: M 1003 l.29–32]. Detected by reconciliation part 5 (stale active visits) and AC-B7.
3. **Mixed fleet after deploy:** old staff JS offers Refund on a guest (server refuses, nothing written) and shows no "Guest" tag until the EAS update lands. Short window; deploy order DB → function → web → EAS.
4. **Downs one-way** once a guest exists (M4.down refuses by design). Emergency = revoke EXECUTE (fix forward).
5. **Duplicate guest visits** (UX Q-B2 (a)): after no answer, closing the sheet or "Change drinks" drops the key, so if the first call had committed the next press creates a second guest visit with a new token. Mitigations: the Queue notice "Check the Tea queue for a new guest token before adding it again", the queue keeps polling behind the sheet, staff cancel a duplicate (no ledger effect). Control: every guest visit has exactly one `visit.guest_created` audit row (DB-enforced at commit) with actor, role and token, visible to the center admin in the audit log (D-64). Accepted: principle 4 holds per key; keeping the key across re-opening (Q-B2 (c)) would be worse.
6. **Unaccounted free drinks:** a guest visit costs no credit, so it is a way to serve without payment. Controls: actor-attributed `visit.guest_created` audit row visible to the center admin (D-64), 120/60 s rate limit, 08 daily counts. Accepted by O-3 (owner: cash outside the app).
7. **Dev growth** from hosted guest tests: each nightly `queue-action` guest case adds up to 5 visits + 10 orders + audit rows (owner 15 Dec: raised from 3 for the B4 hosted refusal cases); Playwright B8b adds ≤ 2 more per nightly at throwaway `e2e-tmp-*` centers (owner 15 Dec) at the reusable hosted center `e2e-guest-n` (T-B10); each must end served or cancelled (no active visit left; part 5 would flag a stale one after 20 min).
8. **Pilot metric 3 unmeasured** without a paper tally (B-7).
9. **No timing gate for guest creation (C-1):** a regression specific to the guest function would show only through T7/T12 (same statements / same HTTP path) and the counter stopwatch. Accepted by the owner.
10. **Token cap** (9999/day) now shared with guests; unreachable at pilot volume (≈ 100/day); surfaces as 500 (UX Q-B1 (a)).
11. **Token exhaustion by one staff account (B14 review N-2) — accepted for pilot, owner 16 Dec.** Guest creation (`queue_create_guest_visit` via `queue-action` `guest`, 120 calls/60 s per actor) has no per-visit cost and no one-active limit, unlike a member check-in, so one staff account (compromised or a stuck client) could use up the center's shared daily token sequence 1–9999 in ≈ 84 min; after that every check-in and guest create at that center answers 500 for the rest of that service day (D-46 cap). Controls: every guest visit has an actor-attributed `visit.guest_created` audit row; emergency stop = a migration revoking EXECUTE on `queue_create_guest_visit` from service_role (R-7, schema lock lent back after B16 with owner OK); staff role removal is immediate (D-20). Per-center daily guest cap = later item (not in 07-B). Recorded in D-65 accepted risks.

## Out of scope
Guest name, phone or any identifier (O-4); payment, price or receipt; guest accounts or conversion to a member; guest creation in the console (O-3 (a)); guest counts or a dashboard (08 OPS-01); a per-center switch to disable guests; a definite token-cap code (UX Q-B1 (a)); lazy close of guest visits; refunds of any kind for guests; iOS.

## Changes from the spec.md 07-B outline (architect, this addendum)
1. **B-6:** `queue_advance_order` is **not** recreated (the outline proposed an explicit membership-lock branch "for clarity"); `member_complete_tea` unchanged as outlined. Less 05 code touched; behaviour identical [Certain: M 1002 l.179–180].
2. The guest visit's `visit.guest_created` audit row is required by the DB at commit (the `visits_complete` guest branch), not only by the function.
3. The order/visit user match is enforced in `orders_before_insert` only when the visit exists (an unknown visit keeps the FK's 23503).
4. The 200 body adds `centerId`, `tea.flavorId`, `shake.shakeId` (parity with the check-in body; UX §B11 item 3 satisfied).
5. Test map B3: the DB refusal of a ledger row naming a guest is 22023/23514 first; 23503 only with the trigger disabled.
6. UX §B11 reconciled: item 1 ✓ (M5 part 5; `STAFF_QUEUE_COLUMNS` in `@wp/domain`, synced to `_shared`); 2 ✓ (`v.kind = 'member'`); 3 ✓ (AC-B1, a superset: also `centerId`, `tea.flavorId`, `shake.shakeId`; "Surprise me" returns the picked flavour); 4 ✓ for the body `not_refundable {visitKind:'guest'}`; the `ErrorCopyContext.visitKind` copy is **cut (C-2)**, the generic copy stands; 5 ✓ (M5 part 6); 6 ✓ [Certain by design: M5 part 1 step 6 reads the actor's active `staff`/`center_admin` role at the center]; 7 ✓ (`QueueRequest` guest variant, 7 exact keys); 8 = Q-B1 (a); 9 ✓ [Certain: no change needed].

### Spec conflicts (UX text vs technical sections; UX text left unedited, technical names win)
1. UX §B4 intro cites codes from "spec API 'Mobile (07-B) `queue-action` action `guest`'" (spec.md heading); in this addendum the source is "API / interfaces → `queue-action` action `guest`" and "Error codes (07-B)". Same codes.
2. UX §B4 "Daily token cap" row keeps an "if the architect adds a definite code" branch: not built (Q-B1 (a) recommended); the no-answer row applies.
3. UX §B11 item 6 is tagged [Likely]: now [Certain] by M5 part 1 step 6.
4. UX §B2.2 "same columns as 04 [Likely]": the guest sheet reuses `fetchMenu` (`id,kind,code,label`, active only) [Certain: `apps/mobile/src/lib/menu.ts` l.6–18].
6. UX §B6 / UX-AC-B13 guest-specific `not_refundable` copy ("Guests pay in cash, so there's no credit to refund…") and §B11 item 4 `ErrorCopyContext.visitKind`: cut by the owner (C-2); the generic 05 `not_refundable` copy is shown (designer applies).
7. Any UX/test reference to T18: cut (C-1).
5. UX §B11 item 3 lists a subset of the 200 body; the extra keys (`centerId`, `tea.flavorId`, `shake.shakeId`) are harmless for the client.

## Owner decisions (B-n; recommendation first) — gate passed, owner 15 Dec 2026 14:56 IST: "i approve 07-B spec"
- **Cuts:** **C-1** no T18 nightly gate (T7 times the statements, T12 the HTTP path). **C-2** no `errorCopy` `visitKind` variant (generic `not_refundable` copy). **T-B2** jest-expo red stands in for a Maestro red run for the mobile step; **T-B9** prod smoke row (anon `rpc/queue_create_guest_visit` refused); **T-B10** reusable hosted center `e2e-guest-n`; T-B1, T-B3..T-B8, T-B11 as the tester proposed; accepted: no single end-to-end create → queue → TV → served test (Maestro + Playwright UX-AC-B18 together cover it).
- **B-1 Existing test changes (one ruling).** **Decided (owner 15 Dec 14:56): approve rows #1–#9, #12, #14, #16, #17 (13 rows; #11 already O-10).** Approve rows #1–#9, #12–#14 of "Existing tests that change" (#10 additive, #11 already ruled by O-10). **Recommend: approve all**; each stays exact or gets stricter.
- **B-2 Scope of the `@wp/domain` move (A-3).** **Decided (owner 15 Dec 14:56): (a).** (a) **Move `ADJUSTMENT_MAX`, `isValidAdjustment`, `'adjustment'` in `LEDGER_ENTRY_TYPES` and the labels (console "Adjustment", Android "Correction") into `@wp/domain`; keep `adjustErrorCopy` in `apps/web/lib/adjustment.ts`** (console-only copy; `apps/web` keeps its exports as re-exports, so `adjustment.test.ts` and `errorCopy-unchanged.test.ts` stay untouched) — recommended. (b) Also move the dialog copy into `errorCopy` as `ledgerAction:'adjust'`, as spec.md API said: touches `errorCopy` and its unchanged-output pins for no Android benefit.
- **B-3 Down test for M4/M5.** **Decided (owner 15 Dec 14:56): (a).** (a) **New `supabase/tests/migrations/07b_down.test.sh` + `ci.yml` step + cron re-disable** (one file per milestone; 07_down stays untouched; `regression-wiring` 6→7 steps, row #14) — recommended. (b) Append to `07_down.test.sh` (no CI change, but an existing test's plan count and reset version change).
- **B-4 Reconciliation beyond O-10.** **Decided (owner 15 Dec 14:56): (a).** (a) **Part 1 member-only (O-10), new part 7 (7a 0 ledger rows, 7b one tea + one shake with null user and the visit's center, 7c exactly one `visit.guest_created` row), and parts 3 and 6d counted against member visits** (stricter) — recommended. (b) O-10 minimum only (part 1 + 7a + one tea/one shake); parts 3/6d stay over all visits (guests loosen them).
- **B-5 Guest call time limit.** **Closed (owner 15 Dec 14:56), no ruling needed:** the designer's draft already uses the 10 s `QUEUE_ACTION_TIMEOUT_MS` (§B0 5), which this spec adopts; spec.md UX §4d's "15 s" is superseded.
- **B-6 05 writers.** **Decided (owner 15 Dec 14:56): (a).** (a) **Change only `queue_cancel_visit` and `queue_refund_visit` (guest refusal) and `close_stale_visits`; leave `queue_advance_order` and `member_complete_tea` byte-identical** — recommended. (b) As the spec.md outline: also recreate `queue_advance_order` with an explicit `if kind = 'member'` around the membership lock (clarity only, more 05 code under review).
- **B-7 Paper guest count (intent metric 3, Risk 9).** **Decided (owner 15 Dec 14:56): (a).** (a) **The owner (or center staff) keeps a paper tally of walk-in guests for the same pilot days; `R1.md` compares it per center-local day with `count(visits where kind='guest')`** — recommended. (b) Report the app count only and drop the ≥ 80 % comparison from the R1 gate.
- **UX Q-B1 (token cap):** **Decided (owner 15 Dec 14:56): (a).** Architect recommended (a): keep today's 5xx (the copied D-46 token block raises 23514 → rolled back → `queue-action` 500 → the client's no-answer path). No new code, no change to the copied block; unreachable at pilot volume. Revisit at multi-center rollout.
- **UX Q-B2 (key after no answer):** **Decided (owner 15 Dec 14:56): (a)** (Q-B3..Q-B5 (a) too); the API client contract above follows it (same key only while the sheet stays open; new key on re-open). Q-B3..Q-B5: no technical impact (Q-B5 (a) uses the existing server "Surprise me" path).

## Handoff
#### architect · spec 07-B · 2026-12-15
- **Read:** CLAUDE.md; architecture.md (D-29, D-45, D-46, D-48, D-51, D-53–D-56, D-60, D-62–D-64, lock orders, Database grants, Release policy); roadmap.md (07 holds both locks); 07 intent.md (gate O-1..O-10); spec.md (all 07-B items, A-6, A-7, D-65, Risk 9, Test strategy §9); plan.md (07-A lessons: unlisted exact-set guards 0017/0037, planner flakes 0045/0046); `spec-07b-ux.draft.md` (§B0, §B4, §B11–§B13); migrations M 0610, `20261206000002`, M 1001, M 1002, M 1003, M 1101, `20261211000002`, M 1202, M 1203, `20261201000001/3` (helpers, deactivation), `20261204000001` (ledger columns); `queue-action/index.ts`, `member-checkin/index.ts`, `_shared/queue.ts`; `packages/domain` `queue.ts`, `checkin.ts`, `credits.ts`, `ledgerCopy.ts` and tests; mobile `lib/queue.ts`, `lib/menu.ts`, `lib/supabase.ts`; web `adjustment.ts`, `audit-query.test.ts`, `audit-copy.test.ts`; pgTAP 0009, 0017, 0023–0026, 0028, 0032, 0034, 0036–0038, 0042, 0043, 0046, 0047; `migrations/02_app_role.test.sh`, `07_down.test.sh`; `volume-timing.test.sh` reconcile/reconcile05/reconcile07; `seed-volume-guard.test.ts`; `regression-wiring.test.sh`; `domain-sync.test.sh`.
- **Produced:** this file (Status: draft): AC-B1..B13, FR-B1..B7, NFR (T18, reconciliation part 1/part 7, lock orders + deadlock argument), exact M4/M5 SQL and downs, writer/reader inventory, backward compatibility, API (`guest` action, codes, mobile contract), "Existing tests that change" (15 rows) + kept pins + plan-choice pins, architecture changes (D-65 final, D-29/45/46/54/55/56/63 amendments, permission row, Android impact), Risks, Out of scope, B-1..B-7. No code, test, architecture.md or roadmap edit; no commit.
- **State:** ready for the orchestrator to merge the UX draft and route B-1..B-7 (B-5 closed) and UX Q-B1..Q-B5 to the owner; then the tester writes the 07-B Test strategy.
- **Assumptions:**
  - [Certain] `close_stale_visits` skips guest visits today (M 1003 l.29–32); `queue_refund_visit` would 500 on a guest (null membership → 23502); `credit_ledger.membership_id` is NOT NULL, so no ledger row can name a guest visit through the FK.
  - [Certain] 14 existing-test rows found by sweep; the kept pins hold only with no new trigger function, no new private helper and no "for share" text in `close_stale_visits`.
  - [Likely] Postgres evaluates CHECKs by name; `02_app_role.test.sh` re-runs the M4/M5 downs cleanly on its near-empty stack; T18 p95 ≈ T7.
  - [Likely] old staff JS behaves safely with guest rows (server refuses refunds).
  - [Uncertain] whether `scripts/tests/run.sh` needs a shard change for T18/part 7 (tester measures).
- **Next:** orchestrator: merge UX, spec gate (B-1..B-7, Q-B1..Q-B5). Tester: Test strategy (characterization file first, green on the 07-A HEAD). Planner: 07-B plan (never batched: M4, M5 parts, `queue-action` guest, CI downs step, `volume-timing` T18/part 7, the merge checkpoint). Architect after the gate: architecture.md edits listed above.

#### designer · spec 07-B UX · 2026-12-15
- **Read:**
  - CLAUDE.md, architecture.md, roadmap.md;
  - 07 `intent.md` (O-3/O-4/O-5/O-7 gate) and `spec.md` (AC-B1..B6, 07-B data model, API guest action, UX §2c/§2d/§4, A-6/A-7, spec conflicts) and `plan.md` (A14 close-out);
  - `ui-reference.md` and prototype v0.3 (no guest screen);
  - mobile `QueueScreen`, `QueueOrderCard`, `WaitingForTeaCard`, `CancelSheet`, `NotServedScreen`, `QueueMoreSheet`, `StaffHome`, `BottomSheet`, `OrderScreen`, `LedgerList`, `VisitStatusScreen`, `useQueueAction`, `lib/queue`, `lib/menu`;
  - domain `queue.ts`, `orderLabels.ts`, `errorCopy.ts`, `ledgerCopy.ts`;
  - web `audit-copy.ts`;
  - migrations `tv_board` (M 1002 l.660–678) and `console_audit_events` (M 1203).
- **Produced:** `sdlc/features/07-admin-override-guest/spec-07b-ux.draft.md`:
  - §B0–§B13: the flow, the sheet in every state, exact copy, guest cards, guest cancel, Not served, "Correction", audit rows, TV unchanged;
  - UX-AC-B1..B21 (they supersede UX-AC-23..28) and a testID list;
  - data needs §B11 and Q-B1..Q-B5.

  No `spec-07b.md`, code, test or data-model edit; no commit.
- **State:** draft complete; ready for the orchestrator to merge beside the architect's 07-B addendum.
- **Assumptions:**
  - [Certain] `tv_board` needs no change; the 05 `CancelSheet` would offer an empty-name refund for a guest without a kind branch; `staff_unserved_visits` excludes guests per the spec.
  - [Likely] staff RLS reads the menu with 04 columns; a platform admin without a center role never reaches the Queue; `visit.guest_created.actor_role` is the center role; the token cap surfaces as a 5xx; the contrast values are as computed from the ui-reference hex values.
  - [Uncertain] the real-phone header fit at 320 dp/200 % (release checklist).
- **Post-gate (15 Dec, owner 14:56):** UX section only. Q-B1..Q-B5 are marked Decided (a). C-2: the guest `not_refundable` line and `ctx.visitKind` are struck (§B0.7, §B6, UX-AC-B13, §B11.4, §B12); the generic 05 copy stands. The Q-B1 (b) token-cap copy is struck. T-B3: two fixture temperatures, so the path is 6 taps (§B3, UX-AC-B2, UX-AC-B4, §B9 fixtures). T-B4: "at the bottom" is proven in jest-expo. T-B6: UX-AC-B14 is pgTAP only. T-B7: UX-AC-B17 uses pool staff at a throwaway center. T-B8: UX-AC-B20 is a jest-expo style check plus a manual check. T-B10: fixtures name `e2e-guest-n`, never `e2e-queue-n`. §B6 day close now cites AC-B7. No T18 mention remains in the UX section.
- **Next:**
  - Architect: confirm §B11 items 1–9 and Q-B1.
  - Orchestrator: route Q-B1..Q-B5 to the owner and merge this draft into spec.md, striking the old §4 and UX-AC-23..28.
  - Tester: derive tests from UX-AC-B1..B21.
  - Planner: 07-B plan steps (mobile changes after the M4/M5 migrations).

#### architect · spec 07-B reconcile designer B11 · 2026-12-15
- **Read:** the merged UX section (§B0–§B13, esp. §B4, §B11, §B13); `packages/domain/src/errorCopy.ts` l.6–62, `errorCopy.test.ts` l.14–111, l.452–468; `apps/mobile/src/lib/wallet.ts`, `LedgerList.tsx` l.53, `lib/menu.ts`.
- **Produced (technical sections only; no UX text edited):** AC-B1 server-resolved labels ("Surprise me" → picked flavour); mobile client contract aligned to Q-B2 (a) (same key only while the sheet stays open), `not_refundable {visitKind:'guest'}` copy via additive `ErrorCopyContext.visitKind` (no pinned list change; Existing tests #15, additive); B11 item 9 confirmed (no change); Android fingerprint stated for `packages/domain`; Risk 5 (duplicate guest, audit log as control); Q-B1 (a) / Q-B2 (a) recommendations; B11 reconciliation list; "Spec conflicts" (5, none blocking).
- **State:** self-consistent draft for the spec gate (B-1..B-7, Q-B1..Q-B5).
- **Assumptions:** [Certain] `not_refundable` already in `ERROR_CODES`/`API_CODES`; `visit_token_no` already read by Android. [Likely] the designer's guest `not_refundable` copy fits the `queue` surface.
- **Next:** orchestrator: spec gate.

#### tester · spec 07-B test strategy · 2026-12-15
- **Read:** CLAUDE.md; architecture.md (test paths, D-07, D-44, D-52, D-62, fixtures/pool rules); spec-07b.md (all); intent.md (O-1..O-10, esp. O-10); spec.md Test strategy (07-A model, §9 rulings); plan.md 07-A lessons (exact-set sweeps, planner flakes + ruled treatment, bigint ids, two-session rule, no re-runs into green). Swept: `supabase/tests/*.sql` (catalog/prosrc/action-literal/view/FK/type pins, 23502/23503), `supabase/tests/migrations/*.sh`, `supabase/tests/functions/*.ts` + `test-utils/{checkin,queue}.ts` reconcile helpers, `packages/domain/src/*.test.ts`, `apps/web/lib/*.test.ts` + `__fixtures__`, `apps/mobile/src/**/*.test.tsx`, `apps/mobile/.maestro/**`, `scripts/tests/*`, `scripts/menu-default.ts`, `scripts/seed-fixtures.ts`.
- **Produced:** the "## Test strategy" section only (§1–§13, above the architect's existing-tests table, which is kept unedited): files, characterization 0050, AC-B1..B13 and UX-AC-B1..B21 maps (level, file, where, step type), races (a)–(h), isolation 0051, 07b_down plan, T18 + part 1/7 + B-4 with the two-session split, Android plan, existing-test sweep (18 rows), hygiene, T-B1..T-B11, batch proposal, testIDs. No test file, no other spec section.
- **State:** ready for the spec gate (B-1 now covers rows #1–#9, #12, #14, #16, #17; T-B2, T-B9, T-B10 need owner decisions).
- **Assumptions:**
  - [Certain] guests at `e2e-queue-n` would break `queue-action.test.ts`'s closing `reconcile05` on hosted dev (it counts all visits of its center; visits are never deleted) → own center `e2e-guest-n`.
  - [Certain] two unlisted exact pins break: `0046` `t46_actions`/guard/`k=23` and `android-e2e-flows.test.ts` S4 "21 flows"; architect row #10 can be made additive (do not touch the 06 fixture or `toHaveLength(23)`).
  - [Certain] E2E Center's fixture menu has two temperatures, so the guest Maestro path is 6 taps (T-B3).
  - [Likely] CHECK constraints fire by name and RI triggers in an unpinned order, so 0048 makes every other constraint pass and pins only SQLSTATE where two FKs could fire.
  - [Likely] shard 2 of `scripts volume` grows to ≈ 12 min with T18/part-7 tests (names kept out of `VOLUME_SHARD_RE`).
  - [Uncertain] whether a guest's `visits_complete` ledger clause can be reached at all (T-B11); tested at insert instead.
- **Next:** orchestrator → owner spec gate (B-1..B-7 incl. #16/#17, T-B1..T-B11, Q-B1..Q-B5); planner → 07-B plan using §12; tester → 0050 characterization first (green on the 07-A HEAD).

#### architect · post-gate 07-B · 2026-12-15
- **Read:** owner gate decisions (15 Dec 14:56: B-1..B-7, C-1, C-2, T-B2, T-B9, T-B10, Q-B1..Q-B5).
- **Produced:** spec-07b.md technical sections: Status approved; B-n and Q-B1/Q-B2 marked Decided; C-1 (T18 removed from AC-B11, FR-B7, NFR, release policy, Risk 9) and C-2 (no `ErrorCopyContext.visitKind`; generic copy; Existing tests #15 no change); `e2e-guest-n` (T-B10) in the test-data row and Risk 7; prod smoke row (T-B9); spec conflicts 6–7. `sdlc/product/architecture.md` (07 holds the lock): header, Core entities, permission row "Guest visit", Credits lock orders + `visits_one_active` note, order states/visit end, Database grants views, nightly reconciliation (part 1 member-only, part 7, B-4), prod smoke, release checklist (B-7 paper tally, header check), D-65 row, D-29/D-45/D-46/D-54/D-55/D-56/D-63 amendments. D-62 gate list unchanged (C-1).
- **State:** ready for the designer and tester to apply their sections, then the planner (07-B plan).
- **Next:** designer: strike the guest `not_refundable` copy (C-2) and any T18 mention; tester: remove T18 from Test strategy, apply T-B wording.
- **Post-gate (15 Dec, owner 14:56):** Test strategy updated: 13 rows Ruled (owner 15 Dec 14:56), #11 Ruled (O-10); C-1 removed T18 everywhere (part 1/7 + B-4 stay, two sessions); C-2 removed the `errorCopy` `visitKind` test (guest `not_refundable` shows the generic 05 copy); T-B2 (jx red for the mobile step), T-B9 (`smoke.spec.ts` row) and T-B10 (`e2e-guest-n`) approved; T-B1, T-B3..T-B8, T-B11 as proposed. Committed with the designer's post-gate UX edits.
