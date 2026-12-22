# Spec: Second platform admin (add, remove, reset PIN of platform admins)
Intent: ./intent.md (approved, owner 22 Dec 2026 12:18 IST; O-1..O-9 binding) · Status: **draft** (architect technical sections, 22 Dec 2026) · Release: R1.1 (batch R1.1-B, after 10)
Roles: architect wrote every section except "UX flows & screens" (designer, `ux.md`) and "Test strategy" (tester). Exact strings on screens are the designer's; this spec fixes the SQL, the API, codes, grants, locks and the list of existing tests.
Locks: docs only now. The migration and the architecture.md edit wait until 12 holds the schema lock (order 09 → 10 → 12 → 11) and the architecture lock (09 → 12 → 11). The migration file name must sort after 10's last migration (`20261222000002`); if 10's final names change, the architect re-confirms the name before the builder starts.

## Summary of the design
- **DB (one migration, schema lock):** three new service-role definers `admin_add_platform_admin`, `admin_remove_platform_admin`, `admin_reset_platform_admin_pin`, one read-only pre-check `admin_check_platform_admin_add`, and one private helper `private.platform_admin_actor_live`. The 02 functions (`admin_check_assign`, `admin_create_or_attach`, `admin_remove_role`, `admin_reset_pin`, `reset_pin_decision`) are **not touched**, so 02 AC-8 and its tests stay green unedited.
- **Serialisation:** every platform-admin write takes one global transaction advisory lock, **class 12**, `pg_advisory_xact_lock(12, 0)`, then re-checks the actor and counts the active platform admins under it. This is what makes "never zero" and "at most 3" hold under concurrency (row locks cannot: see Data model → Why an advisory lock).
- **Audit:** four new action names in category `role` (`role.platform_admin_added`, `account.platform_admin_created`, `role.platform_admin_removed`, `account.platform_admin_pin_reset`), all with `center_id` null (Platform scope, D-64), all added to `audit_reason_required` (owner decision 3).
- **`console-admin`:** three actions `platform_admin.add` (reuses the 02 create-or-attach path: GoTrue user + compensation, unchanged code), `platform_admin.remove`, `platform_admin.reset_pin`; four new codes `already_platform_admin`, `platform_admin_cap`, `last_platform_admin`, `cannot_reset_self`.
- **Web:** page `/console/platform-admins` (platform admins only, no active center needed), three server actions, a list read over existing RLS (no new read path, no view, no grant), nav entry "Platform admins".
- **No mobile, TV, ledger, visit, membership, RLS policy, view or client-grant change.**

## User stories & acceptance criteria (technical; UX-ACs are the designer's, in ux.md)
Stories: (S1) as a platform admin I add a second (or third) platform admin, either an existing account (keeps its PIN) or a new phone (temporary PIN, forced change); (S2) as a platform admin I remove another platform admin, never myself and never the last one; (S3) as a platform admin I give a locked-out or forgetful platform admin a new temporary PIN; (S4) as the owner every such change is in the audit log with a reason, and the system can never end with zero platform admins.

Fixtures used below: PA (fixture platform admin, `+91 90000 00004`), PA2 (second fixture platform admin, pgTAP `ra:PA2`), CA (center admin at A), S (staff at A), M (member-only account), N (a phone with no account), all test-created people from `+91 90000 5xxxx`.

**Catalog and grants**
- **AC-1 (catalog).** Given the migration, then `public.admin_check_platform_admin_add(uuid)`, `public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)`, `public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)`, `public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)` and `private.platform_admin_actor_live(uuid)` exist, one overload each, `SECURITY DEFINER`, `proconfig = {search_path=""}`; EXECUTE for `service_role` only (none for PUBLIC, `anon`, `authenticated`). 0009's anon definer set (`tv_board`, `tv_center`, `tv_settings`) is unchanged. No table, column, index, policy, view, sequence or client grant changes; the only other catalog change is the `audit_reason_required` text.
- **AC-2 (reason constraint).** Given the migration, an owner insert into `audit_events` with action `role.platform_admin_added`, `account.platform_admin_created`, `role.platform_admin_removed` or `account.platform_admin_pin_reset` and a null reason → 23514 `audit_reason_required`; the 11 earlier actions still need a reason (0007, 0022, 0034, 0043 unchanged).

**Add (`admin_add_platform_admin`)**
- **AC-3 (new phone).** Given PA is signed in and 1 or 2 platform admins are active, when PA adds N with a valid name, temporary PIN and reason, then N gets a profile, `auth_pins` with the temporary hash and `must_change_pin = true`, one `role_assignments` row (`platform_admin`, `center_id` null, `created_by` = PA), exactly one audit row `account.platform_admin_created` (actor PA, `actor_role` `platform_admin`, `object_type` `account`, `object_id` N, `center_id` null, the reason, `after` = `{user_id, role:'platform_admin', center_id:null, must_change_pin:true}`), and the reply is `{ok:true, userId, assignmentId, existingAccount:false}`. N's `pin-login` with the temporary PIN gives `pin_change_required`; after the change N passes console admission as a platform admin.
- **AC-4 (existing account keeps its PIN).** Given M (or S, or CA) exists, when PA adds M's phone, then no profile or `auth_pins` change (name, hash, flag, counters unchanged; the typed name is ignored), one `platform_admin` row, one audit row `role.platform_admin_added` (`object_type` `role_assignment`, `object_id` the new row, `center_id` null, reason, `after` = `{user_id, role:'platform_admin', center_id:null, existing_account:true}`), reply `existingAccount:true`. M's other roles and memberships are unchanged.
- **AC-5 (already a platform admin).** Adding PA2's phone (or one's own) → 409 `already_platform_admin`, stored, nothing else written.
- **AC-6 (cap 3).** Given 3 active platform admins (pending-PIN ones included), any add → 409 `platform_admin_cap`: from the pre-check before any GoTrue user is created (not stored), or, if the third was added after the pre-check, under the lock (stored, and the GoTrue user of this request is compensated). Never 4 active rows through these functions, also with 2 concurrent adds when 2 are active (exactly one succeeds).
- **AC-7 (input codes, before the claim, not stored).** null actor/key, malformed hash → `invalid_request`; reason null or trimmed length outside 3–200 → `reason_required`; phone not `^\+91[6-9][0-9]{9}$` → `invalid_phone`; after the claim and under the phone lock (stored, 02 pattern): new phone with a name outside 2–80 → `invalid_name`; new phone without `p_new_user_id` or with a malformed hash → `invalid_request`.
- **AC-8 (who may add).** CA, S, M → `forbidden`; an actor with a pending PIN change → `pin_change_required`; neither writes anything nor creates a GoTrue user (pre-check). A platform admin who also holds center roles acts as platform admin.

**Remove (`admin_remove_platform_admin`)**
- **AC-9 (remove another).** Given PA and PA2 active, when PA removes PA2's assignment with a reason, then that row gets `revoked_at`, `revoked_by` = PA; one audit row `role.platform_admin_removed` (`object_type` `role_assignment`, `center_id` null, reason, `before` = `{user_id, role:'platform_admin', center_id:null, revoked:false}`, `after` = `{revoked:true}`); reply `{ok:true, assignmentId, userId}`. On PA2's next request `is_platform_admin()` is false (D-20); PA2's sessions, PIN and center roles are unchanged.
- **AC-10 (refusals, after the claim under class 12, stored).** Own assignment → 403 `cannot_remove_self`; an id that is not a `platform_admin` row (a staff/center_admin row, unknown id) → 404 `not_found`; an already revoked platform row → 409 `already_removed`; removal that would leave 0 active → 409 `last_platform_admin` (backstop; unreachable through this function because the actor is re-checked active under the lock and is never the target). Before the claim: null id → `invalid_request`, bad reason → `reason_required`, non-platform actor → `forbidden`/`pin_change_required`.
- **AC-11 (never zero under concurrency).** Given exactly PA and PA2 active, when PA removes PA2 and PA2 removes PA in two concurrent transactions, then exactly one succeeds and the other answers `forbidden` (its actor is no longer active under the lock, stored); afterwards exactly 1 platform admin is active. Same with 3 active and three concurrent cross-removals: ≥ 1 remains. (Testable only with two connections: Deno `admin-sql-concurrency.test.ts` pattern.)
- **AC-12 (02 path unchanged).** `admin_remove_role` on a `platform_admin` row still answers `forbidden` and writes nothing (0010 l.995); `admin_check_assign` / `admin_create_or_attach` with `platform_admin` still answer `invalid_role` (0010 l.651; `console-admin.test.ts` l.693).

**Reset PIN (`admin_reset_platform_admin_pin`)**
- **AC-13 (reset another).** Given PA2 active (locked out or not, pending or not), when PA resets PA2 with a valid temporary PIN and reason, then `auth_pins` of PA2 = new hash, `must_change_pin` true, `failed_attempts` 0, `locked_until` null; every `auth.sessions` row of PA2 is deleted (D-33/D-34: PA2's existing access tokens read nothing at once); one audit row `account.platform_admin_pin_reset` (`object_type` `account`, `object_id` PA2, `center_id` null, reason, `before` = `{must_change_pin, locked}`, `after` = `{must_change_pin:true, locked:false}`); reply `{ok:true, userId}`.
- **AC-14 (refusals).** Own user id → 403 `cannot_reset_self` (before the claim); a target with no active `platform_admin` row (staff, member, removed platform admin, unknown id) → 404 `not_found` (stored); non-platform actor → `forbidden`/`pin_change_required`; bad reason → `reason_required`; malformed hash → `invalid_request`.
- **AC-15 (02 reset unchanged).** `admin_reset_pin` / `reset_pin_decision` / `can_reset_pin` still refuse a platform-admin target (`forbidden`) and own PIN; the Staff page never offers a reset for a platform admin.
- **AC-16 (recovery beats a racing remove).** PA resets PA2's PIN while PA2 removes PA, concurrently: whichever takes class 12 first wins; if the reset commits first, PA2's remove answers `forbidden` (PA2 has a pending PIN change under the lock) and PA stays active.

**Idempotency, `console-admin`, web**
- **AC-17 (idempotency).** Each function: same key + same hash → the stored reply, no second write; same key + other hash → `idempotency_conflict`. `platform_admin.add` replays before any GoTrue call (02 A-5); `tempPin` is excluded from the request hash.
- **AC-18 (`console-admin` HTTP).** Status map: `already_platform_admin` 409, `platform_admin_cap` 409, `last_platform_admin` 409, `cannot_reset_self` 403 (others as today). A refused `platform_admin.add` (any code) leaves no GoTrue user, profile or audit row (02 AC compensation). No log line holds a PIN, phone, name or body (AC-33 log check covers the new actions). A token-less POST → 401 before any GoTrue or DB call (unchanged).
- **AC-19 (web, server side).** The page and the three server actions refuse non-platform-admin viewers before any read or call (page: redirect to `/console`; action: `forbidden`); no server action reads `wp_active_center` or sends a `centerId`; the browser never receives a full phone of another person (masked on the server, D-27) nor a temporary PIN after the one-time panel.
- **AC-20 (audit read).** The four new rows show in `/console/audit` Platform scope for platform admins (category `role`), never for center admins (RLS: `center_id` null); the details never show a phone, id or raw JSON.

## Functional requirements (technical)
- **FR-1** Migration `supabase/migrations/20261223000001_platform_admins.sql` and down file, exactly as in "Data model changes".
- **FR-2** `console-admin`: three actions and four STATUS entries per API §1; `createOrAttach` is reused unchanged (new `checkFn`/`mutateFn` names only).
- **FR-3** `apps/web/lib/supabase-server.ts`: `ConsoleAction` gains the three action names; `consoleAdmin` keeps the four new codes (web-local list, owner decision 4 (a)) instead of mapping them to `error`.
- **FR-4** `apps/web/app/console/actions.ts`: `addPlatformAdmin`, `removePlatformAdmin`, `resetPlatformAdminPin` per API §2; `call()` maps the four new codes to `error` for every non-`platform_admin.*` action (08-B pattern).
- **FR-5** `apps/web/lib/platform-admins.ts` (new, pure): `PLATFORM_ADMINS_MAX = 3`, `PLATFORM_ADMIN_LOCAL_CODES`, the copy for those codes (designer's strings), input validation shared by the dialogs and actions.
- **FR-6** `apps/web/lib/platform-admins-query.ts` (new): `loadPlatformAdmins` per API §3.
- **FR-7** Page `apps/web/app/console/platform-admins/page.tsx` + dialog variants (designer: `AddPersonDialog` and `ResetPinDialog` with no center; Remove through `ConfirmWithReasonDialog`); nav entry in `components/console/nav.ts`.
- **FR-8** architecture.md edits listed under "Proposed architecture changes" (12's `arch:` commit after the owner gate, once 12 holds the architecture lock).

## Non-functional requirements
- **Performance.** Each write: one advisory lock + a count over the partial unique index `role_assignments_one_active_platform` (≤ 3 rows) + 1–3 row writes: < 5 ms DB. The page read: three small RLS reads (≤ 3 assignments). No timing gate (the action is rare; `console-admin` T6 covers the HTTP path shape).
- **Concurrency.** All platform-admin writes are serialised by class 12 (global, held for one short transaction; contention is impossible at pilot scale). Every invariant (actor live, count, target state) is decided after the lock in a new statement snapshot (READ COMMITTED; the functions are VOLATILE).
- **Security.** Service-role only definers behind `console-admin` (D-22); the actor is always the JWT-verified user (`p_actor`), never a body field; SQL re-checks everything (the web and Edge checks only save round trips). The cap limits blast radius (O-4). The audit row never holds a PIN, hash, phone or name (D-23 checks apply). Accepted (O-9): a compromised platform admin can add an account it controls (up to the cap) or remove another platform admin; controls are the audit rows, the cap and recovery by another platform admin's PIN reset.
- **Privacy.** Phones masked in the list and dialogs (D-27); the add reply carries no name or phone (the stored idempotency reply holds ids only).
- **Availability.** If `console-admin` or the DB is down, nothing changes; the bootstrap path (D-31) and owner SQL stay the last-resort recovery.
- **Accessibility.** Per ux.md (48 px targets, text + icon status).

## UX flows & screens
(designer: see ux.md)

## Data model changes
Schema lock: 12 (third in the R1.1 order 09 → 10 → 12 → 11). One migration; no table, column, index, policy, view, sequence or client-grant change; no data change.

### Why an advisory lock (and why class 12)
- **Row locks are not enough.** Locking "all active platform_admin rows" `FOR UPDATE` serialises two removals, but not the cap: a concurrent add inserts a new row that the other transaction's locked set never contains (EvalPlanQual re-checks only rows it already found), so two adds at count 2 could both pass → 4. Locking a singleton row of an unrelated table (e.g. `platform_settings`) would work but couples unrelated writes and their tests.
- **SERIALIZABLE** would need retry logic in `console-admin` for 40001 (none exists) — rejected.
- **Advisory lock:** one global key `pg_advisory_xact_lock(12, 0)` (two-int form). Key spaces: the 02/03 phone lock is the one-bigint form (disjoint from every two-int key), class 4 = tokens, class 8 = menu; 12 is unused and matches the feature number (rule "later features take a new class number"). 11 proposed no new class (its option (b) "class 11" is not recommended); if 11 ever takes one it must not be 12.
- **Lock order (new, recorded in architecture.md):** add: idempotency key → phone lock `pg_advisory_xact_lock(hashtext(phone))` → class 12 → `role_assignments` insert (and `profiles`/`auth_pins` insert for a new account). Remove: idempotency key → class 12 → target `role_assignments` row `FOR UPDATE`. Reset: idempotency key → class 12 → target platform row `FOR SHARE` → `auth_pins` `FOR UPDATE` → `auth.sessions` delete. No 02–10 function takes class 12, and the only function that takes both the phone lock and class 12 takes the phone lock first, so no cycle. `pin_still_current` (`auth_pins FOR SHARE`) waits for an in-flight reset as with `admin_reset_pin` (D-33).
- **Enforced where:** in the definers (owner decision 2 (a)). A trigger on `role_assignments` was considered and rejected (option (b) in decision 2).

### `supabase/migrations/20261223000001_platform_admins.sql` (exact)
```sql
-- 12-M1 platform admins (feature 12-platform-admins, schema lock held by 12). Spec: Data model changes. D-69.
-- Adds dedicated service-role definers to add, remove and PIN-reset platform admins; the 02 functions keep refusing
-- platform_admin (02 AC-8). Every write takes the class-12 advisory lock pg_advisory_xact_lock(12, 0), then re-checks
-- the actor and counts active platform admins under it (never zero, at most 3; pending-PIN admins count).
-- Lock order: add: idempotency key -> phone lock (one-bigint hashtext(phone)) -> class 12 -> rows;
-- remove: idempotency key -> class 12 -> target row FOR UPDATE; reset: idempotency key -> class 12 -> target platform
-- row FOR SHARE -> auth_pins FOR UPDATE -> auth.sessions delete.
-- No table, column, index, policy, view or sequence change (A-37: nothing to revoke). EXECUTE: service_role only.
-- Step order inside each function follows 02 A-11: (0) invalid_request -> (1) replay -> (2) gate -> (3) input codes
-- (not stored) -> (4) claim -> (5) locks, state codes (stored), mutation -> (6) one audit row -> (7) complete.

-- Part 1: audit reason (07 list + the four 12 actions).
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted',
                 'role.platform_admin_added','account.platform_admin_created',
                 'role.platform_admin_removed','account.platform_admin_pin_reset') or reason is not null);

-- Part 2: private helper. True iff p_actor holds an active platform_admin row and has no pending PIN change.
-- Volatile on purpose: called after the class-12 lock, it must read a fresh snapshot.
create function private.platform_admin_actor_live(p_actor uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
  select exists (select 1 from public.role_assignments ra
                  where ra.user_id = p_actor and ra.role = 'platform_admin' and ra.revoked_at is null)
         and not private.user_pin_pending(p_actor)
$$;
revoke execute on function private.platform_admin_actor_live(uuid) from public, anon, authenticated;
grant execute on function private.platform_admin_actor_live(uuid) to service_role;

-- Part 3: read-only pre-check for platform_admin.add (console-admin calls it before creating a GoTrue user).
-- 'ok' | 'invalid_request' (null actor) | 'pin_change_required' | 'forbidden' (not a platform admin) |
-- 'platform_admin_cap' (3 or more active; advisory here, decided again under the lock in admin_add_platform_admin).
create function public.admin_check_platform_admin_add(p_actor uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_gate text;
begin
  if p_actor is null then
    return 'invalid_request';
  end if;
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return v_gate;
  end if;
  if v_gate <> 'platform_admin' then
    return 'forbidden';
  end if;
  if (select count(*) from public.role_assignments ra
       where ra.role = 'platform_admin' and ra.revoked_at is null) >= 3 then
    return 'platform_admin_cap';
  end if;
  return 'ok';
end;
$$;
revoke execute on function public.admin_check_platform_admin_add(uuid) from public, anon, authenticated;
grant execute on function public.admin_check_platform_admin_add(uuid) to service_role;

-- Part 4: platform_admin.add. Before the claim (not stored): invalid_request, pin_change_required, forbidden,
-- reason_required, invalid_phone. After the claim, under the phone lock and class 12 (stored): forbidden (actor no
-- longer a live platform admin), platform_admin_cap, already_platform_admin, invalid_name / invalid_request (new
-- phone only). Existing phone -> attach (name, hash and p_new_user_id ignored); new phone -> profile + auth_pins
-- (temporary hash, must_change_pin) + role. Name and phone never enter the audit row.
create function public.admin_add_platform_admin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                p_reason text, p_display_name text, p_phone_e164 text,
                                                p_new_user_id uuid, p_temp_pin_hash text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_code text;
  v_user uuid;
  v_existing boolean;
  v_assignment uuid;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate (the pre-check's cap answer is not decisive here: decided under the lock below)
  v_code := public.admin_check_platform_admin_add(p_actor);
  if v_code in ('invalid_request', 'pin_change_required', 'forbidden') then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;

  -- (3) input codes
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_phone_e164 is null or p_phone_e164 !~ '^\+91[6-9][0-9]{9}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_phone');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.add', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) locks, state-dependent codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_phone_e164));
  perform pg_catalog.pg_advisory_xact_lock(12, 0);

  select p.id into v_user from public.profiles p where p.phone_e164 = p_phone_e164;
  v_existing := found;

  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  elsif (select count(*) from public.role_assignments ra
          where ra.role = 'platform_admin' and ra.revoked_at is null) >= 3 then
    v_resp := jsonb_build_object('ok', false, 'code', 'platform_admin_cap');
  elsif v_existing then
    if exists (select 1 from public.role_assignments ra
                where ra.user_id = v_user and ra.role = 'platform_admin' and ra.revoked_at is null) then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_platform_admin');
    end if;
  elsif p_display_name is null or char_length(btrim(p_display_name)) not between 2 and 80 then
    v_resp := jsonb_build_object('ok', false, 'code', 'invalid_name');
  elsif p_new_user_id is null or p_temp_pin_hash is null
        or p_temp_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    v_resp := jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  if not v_existing then
    v_user := p_new_user_id;
    insert into public.profiles (id, display_name, phone_e164) values (v_user, p_display_name, p_phone_e164);
    insert into public.auth_pins (user_id, pin_hash, must_change_pin) values (v_user, p_temp_pin_hash, true);
  end if;

  -- role_assignments_one_active_platform is the backstop; under class 12 the check above already decided it, so a
  -- unique violation here is a bug and raises (rollback, 500).
  insert into public.role_assignments (user_id, role, center_id, created_by)
  values (v_user, 'platform_admin', null, p_actor)
  returning id into v_assignment;

  -- (6) audit
  if v_existing then
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'platform_admin', 'role.platform_admin_added', 'role_assignment', v_assignment, null,
            p_reason, null,
            jsonb_build_object('user_id', v_user, 'role', 'platform_admin', 'center_id', null,
                               'existing_account', true),
            p_request_id);
  else
    insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                     before, after, request_id)
    values (p_actor, 'platform_admin', 'account.platform_admin_created', 'account', v_user, null,
            p_reason, null,
            jsonb_build_object('user_id', v_user, 'role', 'platform_admin', 'center_id', null,
                               'must_change_pin', true),
            p_request_id);
  end if;

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', v_user, 'assignmentId', v_assignment,
                               'existingAccount', v_existing);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text)
  to service_role;

-- Part 5: platform_admin.remove. Before the claim (not stored): invalid_request, pin_change_required, forbidden,
-- reason_required. After the claim, under class 12 and the target row lock (stored): forbidden (actor no longer a
-- live platform admin), not_found (unknown id or not a platform_admin row), cannot_remove_self, already_removed,
-- last_platform_admin (backstop). The row is kept: revoked_at, revoked_by.
create function public.admin_remove_platform_admin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                   p_assignment_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_row public.role_assignments%rowtype;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) input codes
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_assignment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.remove', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) class 12, actor re-check, target lock, state codes, mutation
  perform pg_catalog.pg_advisory_xact_lock(12, 0);
  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  else
    select * into v_row from public.role_assignments ra where ra.id = p_assignment_id for update;
    if not found or v_row.role <> 'platform_admin' then
      v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
    elsif v_row.user_id = p_actor then
      v_resp := jsonb_build_object('ok', false, 'code', 'cannot_remove_self');
    elsif v_row.revoked_at is not null then
      v_resp := jsonb_build_object('ok', false, 'code', 'already_removed');
    elsif (select count(*) from public.role_assignments ra
            where ra.role = 'platform_admin' and ra.revoked_at is null) <= 1 then
      v_resp := jsonb_build_object('ok', false, 'code', 'last_platform_admin');
    end if;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  update public.role_assignments set revoked_at = pg_catalog.now(), revoked_by = p_actor where id = p_assignment_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, 'platform_admin', 'role.platform_admin_removed', 'role_assignment', p_assignment_id, null,
          p_reason,
          jsonb_build_object('user_id', v_row.user_id, 'role', 'platform_admin', 'center_id', null,
                             'revoked', false),
          '{"revoked": true}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'assignmentId', p_assignment_id, 'userId', v_row.user_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text) to service_role;

-- Part 6: platform_admin.reset_pin. Before the claim (not stored): invalid_request (null user, malformed hash),
-- pin_change_required, forbidden, cannot_reset_self, reason_required. After the claim, under class 12 (stored):
-- forbidden (actor no longer a live platform admin), not_found (target holds no active platform_admin row).
-- Effect as admin_reset_pin (D-33/D-34): temporary hash, must_change_pin, lockout cleared, sessions deleted.
create function public.admin_reset_platform_admin_pin(p_actor uuid, p_request_id uuid, p_request_hash text,
                                                      p_user_id uuid, p_temp_pin_hash text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_resp jsonb;
  v_gate text;
  v_must boolean;
  v_locked boolean;
begin
  if p_actor is null or p_request_id is null or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (1) replay
  v_resp := public.idempotent_response(p_actor, p_request_id, p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (2) gate, (3) input codes
  v_gate := private.actor_gate(p_actor);
  if v_gate = 'pin_change_required' then
    return jsonb_build_object('ok', false, 'code', v_gate);
  end if;
  if v_gate <> 'platform_admin' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_user_id = p_actor then
    return jsonb_build_object('ok', false, 'code', 'cannot_reset_self');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if p_temp_pin_hash is null or p_temp_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- (4) claim
  v_resp := private.idem_claim(p_actor, p_request_id, 'platform_admin.reset_pin', p_request_hash);
  if v_resp is not null then
    return v_resp;
  end if;

  -- (5) class 12, actor re-check, target lock, mutation
  perform pg_catalog.pg_advisory_xact_lock(12, 0);
  if not private.platform_admin_actor_live(p_actor) then
    v_resp := jsonb_build_object('ok', false, 'code', 'forbidden');
  else
    perform 1 from public.role_assignments ra
     where ra.user_id = p_user_id and ra.role = 'platform_admin' and ra.revoked_at is null
       for share;
    if not found then
      v_resp := jsonb_build_object('ok', false, 'code', 'not_found');
    end if;
  end if;
  if v_resp is not null then
    perform private.idem_complete(p_actor, p_request_id, v_resp);
    return v_resp;
  end if;

  select ap.must_change_pin, coalesce(ap.locked_until > pg_catalog.now(), false)
    into v_must, v_locked
    from public.auth_pins ap where ap.user_id = p_user_id for update;
  insert into public.auth_pins (user_id, pin_hash, must_change_pin, failed_attempts, locked_until, updated_at)
  values (p_user_id, p_temp_pin_hash, true, 0, null, pg_catalog.now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, must_change_pin = true, failed_attempts = 0, locked_until = null,
        updated_at = pg_catalog.now();
  delete from auth.sessions where user_id = p_user_id;

  -- (6) audit
  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_actor, 'platform_admin', 'account.platform_admin_pin_reset', 'account', p_user_id, null, p_reason,
          jsonb_build_object('must_change_pin', coalesce(v_must, false), 'locked', coalesce(v_locked, false)),
          '{"must_change_pin": true, "locked": false}'::jsonb, p_request_id);

  -- (7) complete
  v_resp := jsonb_build_object('ok', true, 'userId', p_user_id);
  perform private.idem_complete(p_actor, p_request_id, v_resp);
  return v_resp;
end;
$$;
revoke execute on function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text) to service_role;
```
Notes for the builder (no choices left): the `select … into v_user` and `v_existing := found` must stay directly after each other (as written); the count `>= 3` literal appears in two places (pre-check, add) and equals `PLATFORM_ADMINS_MAX` in the web; the migration validates the new CHECK against existing rows on `db push` (all existing rows pass: none uses the four new names).

### `supabase/migrations/down/20261223000001_platform_admins.down.sql` (exact)
```sql
-- Rollback for 12-M1 20261223000001_platform_admins (dev/staging only; never prod). Drops the five functions and
-- restores the 07 audit_reason_required text. Platform admins added through 12 stay active (rows are valid 02 rows)
-- and their audit rows stay (the restored, narrower CHECK does not list their actions, so they still pass). No
-- column is dropped, so this down is safe at any time (05 F1 does not apply).
drop function public.admin_reset_platform_admin_pin(uuid, uuid, text, uuid, text, text);
drop function public.admin_remove_platform_admin(uuid, uuid, text, uuid, text);
drop function public.admin_add_platform_admin(uuid, uuid, text, text, text, text, uuid, text);
drop function public.admin_check_platform_admin_add(uuid);
drop function private.platform_admin_actor_live(uuid);
alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (
  action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset',
                 'member.paused','member.resumed','credit.opening_balance','credit.voided',
                 'visit.cancelled','credit.refunded','credit.adjusted') or reason is not null);
```

### Down test (owner decision 6)
(a) **Recommended:** `supabase/tests/migrations/12_down.test.sh` (tester; 09/10 pattern): local-only guard first; `db reset --version <10's last version>`; fingerprint F10; up (`psql -1 -f`) + `migration repair --status applied`; catalog diff = exactly the five functions + the `audit_reason_required` text; one add through the function; down → catalog = F10, the added platform admin still active, its audit row intact; re-up; `repair --status reverted` + `db reset --version 20261223000001` → F12; final full reset checked **by name** (so 11 never edits it). CI: one step in `ci.yml` job `db` after `10_down`, then the cron re-disable pattern and its TAP→JUnit line (builder; CI change, single step, never batched). (b) No down test.

### Grants summary after 12-M1
| Function | PUBLIC | anon | authenticated | service_role |
|---|---|---|---|---|
| `public.admin_check_platform_admin_add(uuid)` | — | — | — | EXECUTE |
| `public.admin_add_platform_admin(…8)` | — | — | — | EXECUTE |
| `public.admin_remove_platform_admin(…5)` | — | — | — | EXECUTE |
| `public.admin_reset_platform_admin_pin(…6)` | — | — | — | EXECUTE |
| `private.platform_admin_actor_live(uuid)` | — | — | — | EXECUTE |
Tables, views, policies and column grants: unchanged. The page reads `role_assignments`, `profiles`, `auth_pins(user_id, must_change_pin)` under the existing 02 policies (platform admins read every row of `role_assignments` and the profiles/pin flags of every active role holder).

### Environments, nightly and prod smoke
- **Deploy order** per environment: `db push` → `console-admin` (deploy with `--no-verify-jwt`, as today) → web. Web before function: the three actions answer `invalid_request` (unknown action) → generic error copy; function before DB: SQL 404 (`PGRST202`) → `error`. No EAS step (no mobile change).
- **Nightly:** (a) the migration arrives by `db push`, no drift; (b) no new timing gate; reconciliation unchanged; hosted tests that add a platform admin must leave dev with only the fixture platform admin active (test people from `5xxxx` are deleted by `personas.cleanup()`, which cascades their role rows).
- **Prod smoke rows (proposed, owner decision 8):** anon `rpc/admin_check_platform_admin_add`, `rpc/admin_add_platform_admin`, `rpc/admin_remove_platform_admin`, `rpc/admin_reset_platform_admin_pin` → refused (4xx: 401/403/404, 42501 or PGRST202), nothing executed; token-less POST to `console-admin` with `action: platform_admin.add` → 401 `unauthorized` before any GoTrue or DB call.
- **Release checklist rows (R1.1):** read-only count of active platform admins on staging (≥ 2 after the checklist) and on prod at go-live (≥ 2, intent metric 1), recorded in `sdlc/releases/R1.1.md`; stopwatch: a second platform admin resets a locked-out platform admin and that admin is back in the console in ≤ 5 min (metric 4, manual, staging); the owner's real second admin on staging is **not** the fixture phone (see Risk R-4).

## API / interfaces
### 1. `console-admin` actions (body: `{action, idempotencyKey, …}`; actor = verified JWT user only; no `centerId`, D-30: no center is involved and the cookie is never read; objects addressed by id, SQL derives everything)
| Action | Params | Edge checks before SQL | SQL | 200 reply |
|---|---|---|---|---|
| `platform_admin.add` | `displayName` (string), `phone` (string), `tempPin` (string), `reason` (string) | non-string params → `invalid_request`; `reason` trimmed 3–200 else `reason_required` (before any GoTrue call); then the 02 `createOrAttach` sequence unchanged: replay → `admin_check_platform_admin_add(p_actor)` → `isValidPin` (`weak_pin`, also for an existing phone) → `normalizePhoneIN` (`invalid_phone`) → GoTrue create for a new phone → bcrypt → mutate → compensation | `admin_add_platform_admin` with `p_display_name`, `p_reason`, `p_phone_e164`, `p_new_user_id`, `p_temp_pin_hash` | `{ok, userId, assignmentId, existingAccount}` |
| `platform_admin.remove` | `assignmentId` (uuid), `reason` (string) | non-uuid / non-string → `invalid_request` | `admin_remove_platform_admin(p_assignment_id, p_reason)` | `{ok, assignmentId, userId}` |
| `platform_admin.reset_pin` | `userId` (uuid), `tempPin`, `reason` | non-uuid / non-string → `invalid_request`; `isValidPin` else `weak_pin`; bcrypt (`BCRYPT_COST`) | `admin_reset_platform_admin_pin(p_user_id, p_temp_pin_hash, p_reason)` | `{ok, userId}` |
Request hash: unchanged A-5 rule (`tempPin` and `idempotencyKey` excluded; `reason`, `displayName`, `phone` included). Extra body keys are hashed and ignored.
**Codes (final; designer's proposals adopted):** `already_platform_admin` 409, `platform_admin_cap` 409, `last_platform_admin` 409, `cannot_reset_self` 403 (new STATUS entries); reused: `invalid_request`, `reason_required`, `invalid_phone`, `invalid_name`, `weak_pin`, `forbidden`, `pin_change_required`, `cannot_remove_self`, `not_found`, `already_removed`, `idempotency_conflict`, `account_conflict`, `rate_limited`, `unauthorized`, `error`. Logging: fixed text + codes only (D-32).

### 2. Web server actions (`app/console/actions.ts`)
- `addPlatformAdmin({idempotencyKey, displayName, phone, tempPin, reason}) → ActionResult<{existingAccount: boolean; displayName: string}>`
- `removePlatformAdmin({idempotencyKey, assignmentId, reason}) → ActionResult`
- `resetPlatformAdminPin({idempotencyKey, userId, tempPin, reason}) → ActionResult`
Each: `admit()` first; `access.role !== 'platform_admin'` → `{ok:false, code:'forbidden'}` without a call; UUID/reason (`validReason`)/`isValidPin` shortcuts as the 02 actions; `call()` with the action; `unauthorized`/`pin_change_required` → access-changed redirect (unchanged). `addPlatformAdmin` on success reads `profiles.display_name` for `userId` under the viewer's RLS (visible now: the person holds an active role) for the success heading; on a read failure it returns the typed name. The reply never carries the phone or the PIN. Failure type: `ActionFailure` widened to `code: ErrorCode | PlatformAdminLocalCode` for these three actions only (separate type, 08-B `MenuActionFailure` pattern).

### 3. Page read (`lib/platform-admins-query.ts`, server only, as the viewer)
`loadPlatformAdmins(supabase, viewerId) → {ok:true, rows: PlatformAdminRow[]} | {ok:false}`; three reads: `role_assignments` (`id, user_id, created_at, created_by` where `role = 'platform_admin'` and `revoked_at is null`, order `created_at, id`); `profiles` (`id, display_name, phone_e164`) for the user ids ∪ non-null `created_by`; `auth_pins` (`user_id, must_change_pin`) for the user ids. Row: `{assignmentId, userId, name, maskedPhone (maskPhoneIN on the server), mustChangePin, since (created_at), addedBy: {kind:'initial'} (created_by null) | {kind:'name', name} | {kind:'former'} (name not readable), isSelf}`. Any read error → `{ok:false}` (designer's "couldn't load" card). No full phone leaves the server.

### 4. `apps/web/lib/platform-admins.ts` (pure)
`PLATFORM_ADMINS_MAX = 3`; `PLATFORM_ADMIN_LOCAL_CODES = ['already_platform_admin','platform_admin_cap','last_platform_admin','cannot_reset_self'] as const`; `type PlatformAdminLocalCode`; `platformAdminErrorCopy(code, ctx)` returning the designer's strings (ux.md §3d/§4) and delegating every other code to `@wp/domain` `errorCopy` unchanged.

### 5. Audit copy (`lib/audit-copy.ts`, additive)
`ACTION_LABELS` gains the four new actions with the designer's labels (ux.md §5); `auditSummary` gains cases reading only `after.existing_account`, `after.must_change_pin`, `before.locked` (allow-listed keys, as the existing cases). Category `role` comes from the view's `split_part` (`role.*`, `account.*`); no view or index change.

## Existing code affected
| File | Change |
|---|---|
| `supabase/migrations/20261223000001_platform_admins.sql`, `down/…down.sql` | new (above) |
| `supabase/functions/console-admin/index.ts` | 3 ACTIONS entries, 4 STATUS entries, header comment line; `createOrAttach` unchanged |
| `apps/web/lib/supabase-server.ts` | `ConsoleAction` + 3 names; accept `PLATFORM_ADMIN_LOCAL_CODES` in `consoleAdmin` |
| `apps/web/app/console/actions.ts` | 3 server actions; `call()` maps the 4 local codes to `error` for other actions |
| `apps/web/lib/platform-admins.ts`, `lib/platform-admins-query.ts` | new |
| `apps/web/app/console/platform-admins/page.tsx` (+ any page-local component the designer names) | new |
| `apps/web/components/console/AddPersonDialog.tsx`, `PersonRowActions.tsx` (`ResetPinDialog`) | a no-center platform variant (designer's prop); existing behaviour byte-identical when the prop is absent |
| `apps/web/components/console/nav.ts` | entry `{kind:'link', label:'Platform admins', href:'/console/platform-admins', roles:['platform_admin']}` after "Check-in poster" (owner decision 7) |
| `apps/web/lib/audit-copy.ts` | additive labels/summaries (API §5) |
| `.github/workflows/ci.yml` | `12_down` step (if decision 6 (a)) |
| `sdlc/product/architecture.md`, `sdlc/features/02-tenancy-roles/spec.md` (AC-8 note only) | 12 `arch:` commit after the gate |
Not changed: every 02/03 SQL function, `reset_pin_decision`, `can_reset_pin`, RLS policies, `console_audit_events`, `scripts/bootstrap-platform-admin.ts`, `scripts/seed-fixtures.ts`, `packages/domain` (owner decision 4 (a)), mobile, TV.

### Existing tests: stay green unedited (checked)
`0010_admin_functions.test.sql` l.651 (row 8 `invalid_role`) and l.995 (`rm907` `forbidden`); `functions/console-admin.test.ts` l.693 (`role "platform_admin"` → `invalid_role`) and l.164–170 (unknown action `center.delete`); `0007` l.122–127 and `0022` l.106–113 (reason list, errcode only); `0034`/`0043` reason guards; `03_down`/`07_down` constraint snapshots (versioned resets before 12); `0009` anon definer set; `0021` reset rules; `functions/bootstrap-platform-admin.test.ts` (no trigger, decision 2 (a)); `errorCopy.test.ts` / `errorCopy-unchanged.test.ts` (no domain change, decision 4 (a)); `audit-copy.test.ts` (additive only); `console-nav.test.ts` entries not listed below.

### Existing tests that need owner-approved edits (value additions, nothing weakened)
Nav placement after "Check-in poster" (decision 7 (a)); ux.md §1a says only the full-list constants change, but two adjacency assertions also break:
1. `apps/web/lib/console-nav.test.ts` l.129 `PA_LABELS`: add `'Platform admins'` after `'Check-in poster'`.
2. l.201 (platform_admin `want` list): same addition.
3. l.244 (`NAV_ITEMS`: Credits directly after Check-in poster): becomes "Platform admins directly after Check-in poster, Credits directly after Platform admins" (l.245 "Credits last" unchanged).
4. l.254 (role loop, `platform_admin` case of "Credits directly after Check-in poster"): same change for `platform_admin`; the `center_admin` case unchanged.
Test-util (tester-owned, not an assertion): `supabase/tests/functions/test-utils/personas.ts` `platformAdmin()` takes `.limit(1)` of active platform admins with no order; with ≥ 2 active it is non-deterministic and throws if it picks a pending one (R-4). The tester should pick the fixture platform admin by phone (`+91 90000 00004`) when present.

## Backward compatibility
- 02 behaviour is unchanged: the staff paths still refuse `platform_admin` (AC-12), the Staff page and center admins never see or touch platform admins, `admin_reset_pin` still refuses platform-admin targets.
- Bootstrap (D-31) unchanged: it still refuses once any active platform admin exists and writes `account.created` (system, with reason); its rows are unaffected by the new CHECK text.
- Old web against new function or vice versa: see deploy order (fails closed to generic error copy). No mobile or TV impact; no EAS update.
- Existing audit rows: unchanged; new rows use new action names, so the 07 audit page shows them as "Other change" until the web with API §5 is deployed (deploy order puts web last; at most minutes).
- `actor_gate` and the RLS helpers are unchanged, so an added platform admin gets console access through the existing admission check, and a removed one loses it on the next query (D-20).

## Proposed architecture changes (for architecture.md; applied in 12's `arch:` commit once 12 holds the architecture lock and the owner approves; not now)
1. **Permission matrix, new row:** "Manage platform admins: add (existing account or new phone with temporary PIN), remove, reset PIN (D-69) | — | — | — | ✓ (with reason, audited, never own, never the last, at most 3 active)".
2. **Auth & permissions:** after "Platform admins create and manage center admins": "Platform admins add, remove and PIN-reset other platform admins through `console-admin` `platform_admin.*` (D-69): at most 3 active, never zero, never one's own role or PIN; the 02 staff paths still refuse `platform_admin`." Member PIN reset sentence: "…platform admins may reset any non-platform-admin at the center; a platform admin's PIN only through `platform_admin.reset_pin` (D-69)".
3. **Edge Functions list:** `console-admin` gains `platform_admin.*` (12).
4. **Cross-cutting → lock order** (append): "12 platform-admin writes (D-69): add: idempotency key → phone lock → class 12 → rows; remove: idempotency key → class 12 → target row `FOR UPDATE`; reset: idempotency key → class 12 → target platform row `FOR SHARE` → `auth_pins` `FOR UPDATE`". **Advisory key spaces** (append): "12 platform-admin lock = class 12 `pg_advisory_xact_lock(12, 0)` (one global key), taken only by the three 12 functions".
5. **Database grants:** no change (service-role-only definers follow the rule).
6. **Decision log, new D-69** (D-68 is 10's; 11 renumbers its provisional D-68): "Platform admins (12): dedicated service-role definers `admin_add_platform_admin` (02 create-or-attach path; existing account keeps its PIN, new phone gets a temporary PIN), `admin_remove_platform_admin`, `admin_reset_platform_admin_pin` behind `console-admin` `platform_admin.add/remove/reset_pin` (D-22); one global advisory lock class 12, actor re-checked live under it; at most 3 active (pending-PIN included), never zero, never own role or PIN; reason 3–200 on all three, required by `audit_reason_required`; audit actions `role.platform_admin_added`, `account.platform_admin_created`, `role.platform_admin_removed`, `account.platform_admin_pin_reset` (`center_id` null, Platform scope); page `/console/platform-admins` reads existing RLS; no notification; 02 functions unchanged (02 AC-8 holds for them)" · Reason: intent O-1..O-9 (owner 22 Dec) · Rejected: widening `admin_check_assign`/`admin_remove_role`/`reset_pin_decision` (edits pinned 02 tests and mixes center and network scope), row locks (cannot bound inserts), a `role_assignments` trigger (breaks the bootstrap test and fixture tooling, decision 2), SERIALIZABLE (needs retries) · Accepted risks: O-9 (a compromised platform admin can add an account it controls up to the cap or remove another; two-person approval Later), direct service-role writes bypass the cap and never-zero rule (owner-only path, as D-23's caveat) · Feature 12.
7. **Amendments:** D-16 "**Amended (12, D-69):** platform admins manage platform admins (matrix row)"; D-25 "**Amended (12, D-69):** no self-removal applies to `platform_admin`, and the last active platform admin can never be removed"; D-31 "**Amended (12, D-69):** further platform admins come from the console; the bootstrap stays the first-admin path and still refuses once one is active; owner SQL remains the recovery only if no platform admin can sign in".
8. **02 spec AC-8 (text only, tests unchanged):** append "(12, D-69: no **02** function assigns or removes `platform_admin`; the dedicated 12 functions do.)"
9. **Release policy → prod smoke rows** (API → Environments) and **release checklist rows** (metric 1 count, metric 4 stopwatch).
10. **Header:** dated entry for 12 (lock holder, D-69, D-16/D-25/D-31 amended).

## Risks
- **R-1 Direct service-role writes bypass the rules.** Bootstrap, `seed-fixtures`, test helpers and owner SQL can insert or revoke `platform_admin` rows without class 12, the cap or never-zero. Accepted as tooling (production-gate hook; owner-only on staging/prod). A DB trigger would close it but breaks the bootstrap test (decision 2).
- **R-2 A pending-PIN admin counts as active.** With PA + a pending PA2 whose temporary PIN was lost, PA is the only usable admin; PA can reset PA2 again. If PA itself is then lost, recovery is owner SQL (bootstrap refuses). Accepted (intent O-2 note).
- **R-3 Cap counted network-wide including pending admins** may block an add until someone is removed; intended (O-4).
- **R-4 Test helpers assume one platform admin.** `personas.platformAdmin()` (`.limit(1)`, no order) and its comment "only one active platform_admin may exist" go stale; on staging (owner's real second admin, metric 1) the regression could act as the owner's admin or throw on a pending one. Mitigation: tester selects the fixture phone; hosted tests delete their `5xxxx` admins.
- **R-5 "Added by" edge.** `created_by` becomes null if the adder's auth user is ever deleted (FK `on delete set null`), and the row then reads "Initial setup". No R1 path deletes such users (D-38, A-34 tests only). Accepted.
- **R-6 11 rebases on the CHECK.** If 11 changes `audit_reason_required`, it must start from 12's text (12 merges first in the schema-lock order). Flag for 11's spec.
- **R-7 Nav test edits** (4 lines) beyond what ux.md §1a states; listed above for owner OK.
- **R-8 Session revocation scope.** Remove does not sign the person out (D-20: data access ends on the next query; they may still be staff or a member). Reset signs them out everywhere (D-33/D-34), as for staff.

## Out of scope
Role hierarchy among platform admins · two-person approval · notification · changing one's own phone · deleting accounts · a platform-admin detail page or full phone display · raising the cap without a migration (the literal 3 is in SQL and the web constant; a change is a new migration + web change) · mobile changes · any change to the bootstrap script.

## Owner decisions needed (spec gate; recommendation first)
1. **Serialisation:** (a) global advisory class 12 [rec] · (b) `FOR UPDATE` on the `platform_settings` singleton row as the mutex · (c) SERIALIZABLE + retries.
2. **Where the rules live:** (a) in the three definers only [rec] · (b) also a `role_assignments` trigger for never-zero (edits `bootstrap-platform-admin.test.ts`, which revokes every platform row, and constrains fixture tooling).
3. **Audit action names:** (a) four new names, category `role`, simple CHECK list, distinct labels [rec] · (b) reuse `role.assigned`/`account.created`/`role.removed`/`account.pin_reset` with `center_id` null (no new labels, but the CHECK needs a JSON condition on `after.role` and the PIN-reset row cannot show "Platform admin").
4. **Error codes and copy:** (a) web-local `PLATFORM_ADMIN_LOCAL_CODES` + copy in `apps/web/lib/platform-admins.ts` (08-B pattern; no `packages/domain` change, no pinned test edit, no Android APK cache rebuild) [rec] · (b) add the four codes and a `platform_admin` surface to `@wp/domain` `ERROR_CODES`/`errorCopy` as ux.md proposes (edits `errorCopy.test.ts` `API_CODES` + `APPLICABLE`, owner OK).
5. **Pending-PIN admins count** toward the cap and never-zero: yes [rec] · no.
6. **Down test:** (a) `12_down.test.sh` [rec] · (b) none.
7. **Nav placement:** (a) after "Check-in poster" (designer) with the 4 test edits listed [rec] · (b) first, before "Centers" (only l.129/l.201 change, but unusual order).
8. **Prod smoke rows** for the four definers and the `console-admin` action: yes [rec].
9. **"Added by"** from `role_assignments.created_by` (no new read path; R-5 edge) [rec] · read it from the audit row instead (works for deleted adders, but needs an audit read on the page).

## Test strategy
(tester, after merge)
