# Spec: Tenancy and center-scoped roles
Intent: ./intent.md · Status: approved (owner, 30 Nov 21:17 IST; defaults: D-20..D-25, D-27..D-29, bootstrap script, 8 intentional test changes), revision 2 (owner decisions R1–R4 applied) · Holds: **schema lock + architecture lock**
Sections: architect (technical) · designer (UX) · tester (test strategy) · planner (AC check).
Tags: [Certain] verified in code/docs · [Likely] standard behaviour, not yet proven here · [Uncertain] proven by a test in the step that builds it.

## User stories & acceptance criteria
Architect ACs below; the designer's UX-AC-* are in UX §8. **A** = migrations + routing; **B** = functions + screens (no migrations). Codes: API → Error codes. Reasons are 3–200 characters after trimming.

**Centers**
- **AC-1 Create [B].** A platform admin creates a center (name, slug, optional location, timezone default `Asia/Kolkata`). It is active and listed, and exactly one `center.created` audit row exists (reason null). Errors: `slug_taken`, `name_taken` (case-insensitive, trimmed), `invalid_slug` (format or reserved), `invalid_name`, `invalid_timezone`. No error writes anything.
- **AC-2 Deactivate / reactivate [B] (owner R2).** Deactivating an active center with a reason sets `is_active=false` and `deactivated_at`, and writes one `center.deactivated` row with the reason. Reactivating an inactive center with a reason sets `is_active=true` and `deactivated_at=null`, and writes one `center.reactivated` row. A missing or short reason gives `reason_required`; the center already in the requested state gives `no_change`. Neither writes.
- **AC-3 No delete, fixed slug [A].** No role, `service_role` included, can DELETE or TRUNCATE `centers`. Changing `id`, `slug` or `created_at` raises, even for the owner. A slug is never reused, because rows are never deleted and `slug` is unique.
- **AC-4 Inactive center [A].** While A is inactive: (a) its assignments are kept but grant nothing; (b) a center admin whose only admin center is A fails console admission; (c) staff whose only center is A get member mode; (d) creating accounts or assigning roles at A gives `center_inactive`; (e) the platform admin still sees A, marked inactive. Reactivation restores (a)–(c) without re-assigning anyone. Roles removed in the meantime stay removed.
- **AC-5 Center permissions [B].** Anyone other than a platform admin who calls `center.create`, `center.deactivate` or `center.reactivate` gets 403 `forbidden`. Nothing is written, including audit rows.

**Accounts and roles**
- **AC-6 Create staff [B].** A center admin at active center A adds staff (name, new phone, temporary PIN passing `isValidPin`). Result: an auth user, `profiles`, `auth_pins` (bcrypt, `must_change_pin=true`) and an active `staff` assignment at A. Exactly one `account.created` row is written (`actor_role='center_admin'`, center A), with no PIN, hash, phone or name.
- **AC-7 Existing phone [B].** If the phone already has an account, the role is attached to it. PIN, name and `must_change_pin` stay unchanged and the temporary PIN is ignored. The response has `existingAccount:true`, and one `role.assigned` row is written.
- **AC-8 Assign matrix [B].** A center admin may assign `staff` only, at their own active admin centers. `center_admin` anywhere, or any role at another center, gives `forbidden`. A platform admin may assign `staff` or `center_admin` at any active center. Staff and members get `forbidden`. No function assigns or removes `platform_admin`: assigning it gives `invalid_role`; removing a `platform_admin` row gives `forbidden` (target-based, A-16). **Center admins never add, remove or reset other center admins**; only platform admins do. (12, D-69: no **02** function assigns or removes `platform_admin`; the dedicated 12 functions do.)
- **AC-9 One role per person per center [A+B].** A second active role at the same center gives 409 `already_assigned` with `currentRole`, and nothing is written. A partial unique index enforces it.
- **AC-10 Remove [B].** A center admin removes `staff` at their own center with a reason. The row gets `revoked_at` and `revoked_by` and is kept, and one `role.removed` row is written. A center admin removing a `center_admin`, or any role at another center, gets `forbidden`. A platform admin may remove `staff`/`center_admin` anywhere. Removing your own assignment gives `cannot_remove_self` for every actor, including a platform admin removing their own center role. Removing a revoked row gives `already_removed`.
- **AC-11 Immediate effect [A+B].** Once the revoke commits, the removed user's next query returns nothing for that center, because helpers read assignments live and the JWT has no role claims. Their next console request signs the session out (`scope:'local'`) and redirects to `/login`, which shows the info line "Your access changed. Please sign in again." Mobile switches to member mode at the next launch or foreground.
- **AC-12 Idempotency [B].** The same `idempotencyKey` with the same request returns the first response with no second write or audit row. The same key with a different request gives 409 `idempotency_conflict`. Two concurrent identical calls produce one effect.

**PIN**
- **AC-13 Temporary PIN at sign-in [B].** With `must_change_pin=true`, a correct PIN on `pin-login` returns 403 `pin_change_required`, no tokens, and resets the counters. Wrong PIN, unknown phone and lockout behave as in 01.
- **AC-14 PIN change [B].** `pin-change` with a correct temporary PIN and a valid new PIN stores the new hash, sets `must_change_pin=false`, clears the counters, writes one `account.pin_changed` row (`actor_role='self'`) and returns a session. Afterwards the old PIN gives 401 and the new one signs in.
- **AC-15 PIN-change errors [B].** A new PIN failing `isValidPin` gives 400 `weak_pin`. A new PIN equal to the submitted current PIN gives 400 `same_as_temporary`. Both are checked before any lookup and are not counted. A wrong current PIN gives 401 `invalid` and counts toward the **same** 5-attempt lockout as `pin-login`. A locked account gives 423 `locked` with `retryAfterMin`. No pending change, after a correct PIN, gives 409 `not_required`. An unknown phone returns the same 401 body as a wrong PIN.
- **AC-16 Gate [A+B].** With `must_change_pin=true`, the account reads 0 rows from every table and view, even with a JWT issued before a reset, and its `console-admin` calls get 403 `pin_change_required`.
- **AC-17 Reset [B].** Allowed: a center admin at A, for a target with active `staff` at A and no `center_admin`/`platform_admin` role anywhere. Also allowed: a platform admin, for a target with an active center role at the given center and no `platform_admin` role. Effect: a new temporary hash, `must_change_pin=true`, the lockout cleared, refresh sessions revoked [Uncertain, Risks], and one `account.pin_reset` row with reason and center. Resetting your own PIN gives `forbidden`. A call that is not allowed writes nothing. Temporary PINs never expire (owner R4).

**Audit**
- **AC-18 Append-only [A].** UPDATE, DELETE and TRUNCATE on `audit_events` fail for anon, authenticated and service_role (no grant), and a trigger also blocks the owner. Client roles cannot SELECT or INSERT.
- **AC-19 No PIN or personal data [A].** The DB rejects `before`/`after` values that have a top-level key in {`pin`, `pin_hash`, `temp_pin`, `new_pin`, `current_pin`, `phone`, `phone_e164`, `display_name`}, contain a `+91` mobile number, or contain a bcrypt hash.
- **AC-20 One row per change [A].** Every successful mutating SQL call writes exactly one audit row in the same transaction (`actor_id`, `actor_role`, `action`, `object_type`, `object_id`, `center_id`, `reason`, `request_id`). Failed or forbidden calls write none, and a rollback leaves none. `(actor_id, request_id)` is unique.

**Isolation (DB)**
- **AC-21 Matrix [A].** The pgTAP matrix below holds: A-scoped roles read 0 rows of center B, and cross-center writes succeed 0 times. 03–08 extend it.
- **AC-22 Profiles [A].** A center admin at A reads their own profile plus the profiles (name, phone) of users with an **active** role at A. They cannot read members without a role, staff only at B, or removed staff. Staff and members read only their own profile. A platform admin reads their own profile plus every user with any active role. This widens 01 AC-8 on purpose (intent).
- **AC-23 Grants [A].** No client role can write to `centers`, `role_assignments`, `audit_events`, `idempotency_keys`, `profiles` or `auth_pins`. The only client read of `auth_pins` is the column grant in AC-35. Every SECURITY DEFINER function in `public` is EXECUTE for `service_role` only. In `private`, only the caller-scoped helpers are EXECUTE for `authenticated`. D-14 holds (0004 stays green).

**Web console**
- **AC-24 Admission [A].** Admitted: an active `platform_admin`, or an active `center_admin` at an active center. Everyone else (staff, member, admin of inactive centers only, temporary PIN) sees "This console is for center admins." and receives **no cookie**. The role is checked before any cookie is written, and the throwaway session is signed out with `scope:'local'`. A signed-in user who loses admission (role removed, center deactivated, PIN reset) is sent to `/login?notice=access_changed`, which shows "Your access changed. Please sign in again." (the query value is a fixed token, never personal data).
- **AC-25 Active center [A].** The header shows the active center. A picker appears when there is more than one eligible center: active admin centers for a center admin, all active centers for a platform admin. The choice is stored in cookie `wp_active_center`. A tampered or stale value falls back to the first eligible center and grants nothing. A platform admin with no active center sees only Centers.
- **AC-26 Screens [B].** Platform admin, **Centers**: list (active and inactive), create, deactivate, reactivate, add a center admin. Center admin and platform admin, **Staff** at the active center: list (name, masked phone, role, since, "! Must set PIN" flag), person detail `/console/people/<assignmentId>`, add (create or attach), remove with reason, reset PIN with reason. A center admin opening `/console/centers` is redirected to `/console`.
- **AC-27 Web forced change [B].** A correct temporary PIN at `/login` leads to the set-new-PIN step, then `pin-change`, then admission, and only then the cookie. The temporary PIN never appears in a URL, cookie or log. A user who is not admitted still keeps their new PIN.

**Mobile**
- **AC-28 Mode [A] (owner R3).** An active `staff`/`center_admin` role at an active center gives staff home, which **lists the names** of all such centers (fixture staff: "E2E Center"). There is no chooser and no stored active center in 02. Everyone else, including a platform admin with no center role, gets the 01 member home. Member + staff gives staff mode.
- **AC-29 Mobile forced change [B].** A correct temporary PIN leads to set-new-PIN (new + confirm), then a session, then home. Errors follow AC-15, and the user cannot submit twice.

**Migration and fixtures**
- **AC-30 `app_role` migration [A].** Each `platform_admin` profile gets a `platform_admin` assignment and one audit row (`actor_role='system'`). The migration **aborts** if a `staff`/`admin` profile has a phone outside `^\+9190000[0-9]{5}$`. Fixture staff/admin lose `app_role` and the seed re-assigns them. The column and type are dropped. The down script restores them.
- **AC-31 Seed [A].** Running `seed-fixtures.ts` twice gives the same users and centers: `E2E Center`/`e2e-center` and `E2E Center B`/`e2e-center-b`, both active. Assignments: …0001 member (none), …0002 staff@E2E Center, …0003 center_admin@E2E Center, …0004 platform_admin, …0005 staff@E2E Center B. Every other active assignment of a fixture user is revoked. PINs and counters are reset, with `must_change_pin=false`.
- **AC-32 No regression [A].** Every 01 AC passes, with only the test changes listed under Existing code. `/tv/demo` still does no DB lookup, and `demo` is reserved.

**Added in revision 2**
- **AC-33 Shown once [B] (owner R4).** No API response, client-readable table, idempotency record, audit row or log holds a temporary PIN. The console shows it only from the creator's own form state (API → Temporary PIN).
- **AC-34 Phone display [B] (owner R1).** Console list pages (Staff, center admins) mask phones server-side with `maskPhoneIN`, so their HTML/RSC payload holds no full number. Only the person detail view renders the full number. Which users' phones can be read at all is still decided by RLS (AC-22).
- **AC-35 Pending-PIN flag [A].** `authenticated` can read `auth_pins(user_id, must_change_pin)` only for rows in `visible_profile_ids()`. `pin_hash`, `failed_attempts`, `locked_until` and `updated_at` cannot be selected by any client role (42501).

### Isolation matrix (AC-21; pgTAP, users created in-test)
Personas: anon · M member (no role) · S staff@A · CA center_admin@A · PA platform_admin · T staff@A with `must_change_pin` · CA* center_admin@A after A is deactivated. Centers: A and B (active, each with staff), C (inactive).

| Object / op | anon | M | S | CA | PA | T | CA* |
|---|---|---|---|---|---|---|---|
| `centers` SELECT | 42501 | 0 | A | A | A, B, C | 0 | 0 |
| `role_assignments` SELECT | 42501 | own (none) | own | own + all at A | all | 0 | own |
| `profiles` SELECT | 42501 | own | own | own + active-role users at A | own + all active-role users | 0 | own |
| `auth_pins (user_id, must_change_pin)` SELECT | 42501 | 0 | 0 | active-role users at A | all active-role users | 0 | 0 |
| `auth_pins` other columns SELECT | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 |
| `my_role_assignments` SELECT | 42501 | 0 | staff@A | center_admin@A | platform_admin row | 0 | 0 |
| `audit_events`, `idempotency_keys` any op | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 |
| INSERT/UPDATE/DELETE/TRUNCATE on any 02 table or `auth_pins` | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 | 42501 |
| EXECUTE `public.admin_*`, `complete_pin_change`, `idempotent_response` | no | no | no | no | no | no | no |

## Functional requirements
- FR-1 Centers: id, slug (public QR/TV id, immutable, never reused), name, location, timezone, active flag. Platform admins create, list, deactivate and reactivate centers. Centers are never deleted. *(A schema, B screens)*
- FR-2 Role assignments (`staff`/`center_admin` per center, `platform_admin` global) replace `profiles.app_role`. Removal is a soft revoke that keeps history. *(A)*
- FR-3 RLS helpers in schema `private` read assignments live. Later tables use the template under Data model. *(A)*
- FR-4 Privileged writes go through Edge Function `console-admin`, which verifies the JWT and calls one service-role SQL function. That function does authZ, the mutation, the audit row and idempotency in **one transaction**. *(A SQL, B function)*
- FR-5 Temporary PINs use `auth_pins.must_change_pin`. `pin-login` refuses a session; `pin-change` sets the new PIN and mints the session under the same lockout. There is no expiry. *(A column + gate, B functions)*
- FR-6 Audit rows are append-only, one per change, with no personal or PIN data. *(A)*
- FR-7 Web: admission and active center *(A)*; Centers, Staff and person detail screens *(B)*. Mobile: staff/member mode with center names *(A)*; PIN-change step *(B)*.
- FR-8 Fixtures: 2 centers, 5 users *(A)*. Bootstrap script for the first platform admin per environment *(B; owner decision 2)*.
- FR-9 Domain (`packages/domain`, all pure, synced to `_shared`): `staffRoles`, `isValidCenterSlug(s): boolean`, `RESERVED_SLUGS`, `slugify(name): string`, `mobileMode(assignments): 'member'|'staff'`, `consoleAccess(assignments, activeCenters)`, `maskPhoneIN(e164: string): string` (`+91 •••••• 1234`; non-E.164 input → `'•••'`), `suggestPin(randomInt?: (max: number) => number): string` (always passes `isValidPin`). It also adds `errorCopy.ts`: `ERROR_CODES` (the API error-code list as a `const` union) and `errorCopy(code, ctx: {surface, center?, name?, currentRole?, requestedRole?}): string`. This pure function is the **only** source of the UX §10 copy; web and mobile both import it, so UX-AC-25 is unit-tested for every code. `isValidPin` (01) is unchanged. The DB mirrors the slug rule.

## Non-functional requirements
- **Security.** Only the DB enforces isolation (RLS + helpers); the UI and cookies are never trusted. The JWT has no role claims. Every definer function sets `search_path = ''` and uses qualified names. `console-admin` itself sets no CORS headers, answers every non-POST (OPTIONS included) with 405, and is called only server-to-server by the web app (Next server actions; the access token stays in httpOnly cookies and never reaches browser JS). A gateway-added `Access-Control-Allow-Origin: *` without `Access-Control-Allow-Credentials` is accepted: it lets no other origin act as a user, because the bearer token is never ambient (A-36). `console-admin` runs with `verify_jwt:false` and owns authentication: every 401 is `{ok:false, code:'unauthorized'}` on every stack (A-35). The idempotency `request_hash` (SHA-256) **excludes PIN fields**, so a stored hash cannot be brute-forced into a 6-digit PIN. No response, idempotency row, audit row or log holds a PIN or hash.
- **Rate limits.** `pin-change`: `hit_rate_limit`/`IP_LIMIT` with key `pin-change:<ip>`; the per-phone lockout is shared through `pin_attempt()`. `console-admin`: 120/min per actor (`console-admin:<actor_id>`). `pin-login:<ip>` and `pin-change:<ip>` stay separate buckets, so one IP can make up to 2 × `IP_LIMIT` PIN guesses per minute across both; accepted pilot risk next to D-15/D-19 (A-45; owner accepted 3 Dec): the shared per-phone lockout is the primary control.
- **Reset races (A-45, D-33).** A PIN function acts only on the hash it verified: `pin-change` stores through a compare-and-swap on that hash, and both functions release a minted session only after a row-locked re-check (`pin_still_current`). Cost: one extra RPC (~10–30 ms) per successful sign-in or change.
- **Revoked sessions (A-46, D-34).** An access token works only while its `session_id` names a live `auth.sessions` row of the same user; reset, completed change and every sign-out delete that row, so older tokens read nothing at once (no 1 h tail). Cost: one primary-key probe on `auth.sessions` per helper per statement (initplan-cached).
- **Performance.** Helpers are `stable`. Policies wrap helpers and `auth.uid()` in `(select …)` so each runs once per statement. Targets on dev, server time: Staff list (≤ 200 rows) and Centers list p95 ≤ 300 ms; `console-admin` p95 ≤ 1.5 s, including bcrypt and GoTrue. The nightly timing check (b) covers these from 03.
- **Privacy.** Phone readers: the person themselves, center admins (for active-role users at their center) and platform admins (for any active-role user). Never staff, members, anon or the TV. The console masks phones on every list and shows the full number only on the person detail view (UI rule, owner R1). `scrubEvent` must redact every key containing `pin` (`tempPin`, `newPin`, `currentPin`); today it redacts only `pin`.
- **Reliability.** GoTrue + Postgres account creation is not atomic; API describes the compensation.
- **Accessibility and UX:** designer.

## Data model changes
Postgres 17 [Certain: `config.jsonc`]. Four migrations, all in Milestone A, each with a down script `supabase/migrations/down/<name>.down.sql` (dev/staging only). Milestone B adds M5 (A-45, owner 3 Dec: reset races fixed in 02).

### M1 `20261201000001_centers_roles.sql`
Order: schema `private` first (the trigger functions live there).
```sql
create schema private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create type public.staff_role as enum ('staff', 'center_admin', 'platform_admin');

create table public.centers (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (char_length(slug) between 3 and 40 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
           and slug not in ('demo','admin','api','console','login','tv','new')),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  location text check (location is null or char_length(location) <= 200),
  timezone text not null default 'Asia/Kolkata',
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  constraint centers_active_consistent check (is_active = (deactivated_at is null))
);
create unique index centers_name_lower_key on public.centers (lower(btrim(name)));

-- SECURITY INVOKER, search_path '':
--   INSERT/UPDATE: timezone not in pg_catalog.pg_timezone_names → raise 'invalid_timezone' (22023)
--   UPDATE: id, slug or created_at changed → raise 'centers: id, slug and created_at are immutable' (42501)
--   INSERT, or is_active changed: deactivated_at := case when is_active then null else coalesce(deactivated_at, now()) end
create function private.centers_before_write() returns trigger …
create trigger centers_before_write before insert or update on public.centers
  for each row execute function private.centers_before_write();

create table public.role_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.staff_role not null,
  center_id uuid references public.centers (id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  constraint role_assignments_scope check ((role = 'platform_admin') = (center_id is null)),
  constraint role_assignments_revoked_after check (revoked_at is null or revoked_at >= created_at),
  constraint role_assignments_revoked_pair check (revoked_by is null or revoked_at is not null)  -- A-33
);
create unique index role_assignments_one_active_per_center on public.role_assignments (user_id, center_id)
  where revoked_at is null and center_id is not null;
create unique index role_assignments_one_active_platform on public.role_assignments (user_id)
  where revoked_at is null and role = 'platform_admin';
create index role_assignments_center_active on public.role_assignments (center_id) where revoked_at is null;
create index role_assignments_user on public.role_assignments (user_id);

-- INVOKER. Step 0 (FK actions): if the only differences are created_by and/or revoked_by going from a value to null
--   (`on delete set null` when an actor's auth user is deleted) → return new, also for revoked rows.
--   Then: old.revoked_at not null → raise 'role_assignments: revoked rows are immutable' (42501);
--   (id, user_id, role, center_id, created_at, created_by) changed → raise 'role_assignments: only revocation may change' (42501)
create function private.role_assignments_before_update() returns trigger …
create trigger role_assignments_before_update before update on public.role_assignments
  for each row execute function private.role_assignments_before_update();

alter table public.auth_pins add column must_change_pin boolean not null default false;
alter table public.profiles add constraint profiles_display_name_len
  check (char_length(btrim(display_name)) between 1 and 80);
```

**Why the trigger lets actor columns go to null:** the alternative, `on delete restrict`, would mean no account that ever created or revoked a role could be deleted. That blocks test cleanup of throwaway admins and any later account deletion, so I chose the null exception. What is lost: the row no longer names who created or revoked it. `audit_events.actor_id` (no FK) keeps that history, so nothing is lost overall. Only `service_role` could set these to null by hand, and it is server-only. pgTAP `0006` asserts: deleting an actor's auth user nulls both columns, including on revoked rows; every other change still raises.

**RLS helpers** (all `language sql stable security definer set search_path = ''`, owner `postgres`; each starts with `revoke execute … from public, anon, authenticated`, then the grant shown):

| Function | Returns | Semantics | EXECUTE |
|---|---|---|---|
| `private.user_pin_pending(p_user uuid)` | boolean | `exists(auth_pins where user_id=p_user and must_change_pin)` | service_role |
| `private.user_center_ids(p_user uuid, p_roles public.staff_role[])` | setof uuid | `center_id` of `p_user`'s rows with `revoked_at is null`, `role = any(p_roles)`, center `is_active`, and `not user_pin_pending(p_user)` | service_role |
| `private.user_is_platform_admin(p_user uuid)` | boolean | active `platform_admin` row and `not user_pin_pending(p_user)` | service_role |
| `private.pin_change_pending()` | boolean | `user_pin_pending((select auth.uid()))` | authenticated, service_role |
| `private.my_center_ids(p_roles public.staff_role[] default '{staff,center_admin}')` | setof uuid | `user_center_ids((select auth.uid()), p_roles)` | authenticated, service_role |
| `private.is_platform_admin()` | boolean | `user_is_platform_admin((select auth.uid()))` | authenticated, service_role |
| `private.has_center_role(p_center uuid, p_roles public.staff_role[] default '{staff,center_admin}')` | boolean | `p_center in (select my_center_ids(p_roles))` (03+) | authenticated, service_role |
| `private.visible_profile_ids()` | setof uuid | `user_id` of rows with `revoked_at is null` and (`is_platform_admin()` or `center_id in (select my_center_ids('{center_admin}'))`) | authenticated, service_role |

`authenticated` needs EXECUTE because policies run with the caller's privileges. `private` is not exposed by the Data API (`api.schemas = ["public","graphql_public"]` [Certain]), so these cannot be called as RPCs (documented D-14 exception, D-24).

**Policies** (all `for select to authenticated`; no write policies):

| Table | Policy | USING |
|---|---|---|
| `centers` | `centers_select` | `(select private.is_platform_admin()) or id in (select private.my_center_ids())` |
| `role_assignments` | `role_assignments_select` | `(user_id = (select auth.uid()) and not (select private.pin_change_pending())) or (select private.is_platform_admin()) or center_id in (select private.my_center_ids('{center_admin}'))` |
| `profiles` | drop and recreate `profiles_select_own` | `id = (select auth.uid()) and not (select private.pin_change_pending())` |
| `profiles` | `profiles_select_managed` | `id in (select private.visible_profile_ids())` |
| `auth_pins` | `auth_pins_select_managed` (AC-35) | `user_id in (select private.visible_profile_ids())` |

**View** `public.my_role_assignments` `with (security_invoker = true)`: `id, role, center_id, center_name, center_slug, center_location, center_timezone` from `role_assignments ra left join centers c on c.id = ra.center_id` where `ra.user_id = (select auth.uid()) and ra.revoked_at is null and (ra.role = 'platform_admin' or c.is_active)`. Underlying RLS applies, so a pending-PIN user gets 0 rows.

**Template for 03–08** (goes to architecture.md): `center_id in (select private.my_center_ids('{…roles}'))`, plus `or (select private.is_platform_admin())` where platform admins may read. Every center-scoped table has a `center_id` index.

**Grants (M1).** "Revoke all" includes TRUNCATE, TRIGGER, REFERENCES (D-14).

| Object | anon | authenticated | service_role |
|---|---|---|---|
| `centers` | revoke all | revoke all; grant SELECT | grant SELECT, INSERT, UPDATE |
| `role_assignments` | revoke all | revoke all; grant SELECT | grant SELECT, INSERT, UPDATE (FK cascade from `profiles` still works) |
| `my_role_assignments` | revoke all | revoke all; grant SELECT | grant SELECT |
| `auth_pins` | unchanged (none) | `grant select (user_id, must_change_pin)` only | unchanged |
| type `staff_role` | — | grant USAGE | grant USAGE |
| `private.*_before_*` | revoke EXECUTE from public | — | — |

`profiles` grants are unchanged. Why a column grant rather than a view: `auth_pins.user_id` references `auth.users`, so it cannot be embedded from `profiles`. A security-invoker view would need the same grant, and a definer RPC in `public` would break AC-23. pgTAP asserts with `column_privs_are` that `authenticated` holds exactly these two columns.

### M2 `20261201000002_audit_idempotency.sql`
```sql
create table public.audit_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid,                -- no FK: history outlives accounts; null = system
  actor_role text not null check (actor_role in ('platform_admin','center_admin','staff','self','system')),
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  object_type text not null check (object_type ~ '^[a-z_]+$'),
  object_id uuid not null,
  center_id uuid,               -- no FK (same reason)
  reason text check (reason is null or char_length(btrim(reason)) between 3 and 200),
  before jsonb,
  after jsonb,
  request_id uuid,
  constraint audit_reason_required check (
    action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset') or reason is not null),
  constraint audit_no_secret_keys check (
    not (coalesce(before,'{}') ?| array['pin','pin_hash','temp_pin','new_pin','current_pin','phone','phone_e164','display_name'])
    and not (coalesce(after,'{}') ?| array['pin','pin_hash','temp_pin','new_pin','current_pin','phone','phone_e164','display_name'])),
  constraint audit_no_phone_or_hash check (
    coalesce(before::text,'') !~ '\+91[6-9][0-9]{9}' and coalesce(after::text,'') !~ '\+91[6-9][0-9]{9}'
    and coalesce(before::text,'') !~ '\$2[aby]\$' and coalesce(after::text,'') !~ '\$2[aby]\$')
);
create unique index audit_events_request_once on public.audit_events (actor_id, request_id) where request_id is not null;
create index audit_events_center_time on public.audit_events (center_id, occurred_at desc);
create index audit_events_object on public.audit_events (object_type, object_id);

create function private.audit_events_immutable() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'audit_events is append-only' using errcode = '42501'; end $$;
create trigger audit_events_no_update_delete before update or delete on public.audit_events
  for each row execute function private.audit_events_immutable();
create trigger audit_events_no_truncate before truncate on public.audit_events
  for each statement execute function private.audit_events_immutable();

create table public.idempotency_keys (
  actor_id uuid not null,
  key uuid not null,
  action text not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (actor_id, key)
);
```
RLS on both, **no policies**. `audit_events`: revoke all from anon/authenticated; service_role SELECT, INSERT only. `idempotency_keys`: revoke all from anon/authenticated; service_role SELECT, INSERT, UPDATE, DELETE. The identity insert needs no sequence grant [Likely; functions insert as owner].

### M3 `20261201000003_admin_functions.sql`
Every function is `language plpgsql security definer set search_path = ''`, with `revoke execute … from public, anon, authenticated; grant execute … to service_role` (`private.idem_*` and `private.actor_gate` too). Business errors **return** `{"ok":false,"code":…}` and write nothing except, for state-dependent codes, the idempotency claim (see order below; A-11); unexpected errors raise (rollback, Edge Function 500). Reasons are validated as `char_length(btrim(p_reason)) between 3 and 200`, else `reason_required`.

Private helpers:
- `private.idem_claim(p_actor uuid, p_key uuid, p_action text, p_hash text) returns jsonb`: `insert … on conflict do nothing`. Inserted → null (proceed). Else same action + hash → stored `response`, different → `{"ok":false,"code":"idempotency_conflict"}`. A claimed row whose response is null raises (only possible if a path skipped `idem_complete`; A-12). About 1% of calls prune rows older than 7 days.
- `private.idem_complete(p_actor uuid, p_key uuid, p_response jsonb)`: stores the final response. Called on **every** path after a successful claim, errors included.
- `private.actor_gate(p_actor uuid) returns text`: `'pin_change_required'` if pending, `'forbidden'` if no active role, else `'platform_admin'` or `'center_admin'` (becomes `actor_role`).

Order inside each `admin_*`: (0) `p_actor`, `p_request_id` or `p_request_hash` null, or the hash `!~ '^[0-9a-f]{64}$'` → `invalid_request` (not stored) → (1) `idempotent_response` replay → (2) `actor_gate` → (3) authZ + validation that depends only on the inputs and the actor (return code, no write, not stored) → (4) `idem_claim` → (5) lock the target, decide the **state-dependent codes** (return code, stored by `idem_complete`, replayed for the same key), mutate (`unique_violation` caught in a sub-block and mapped to a code, stored the same way) → (6) one `audit_events` insert with `request_id = p_request_id` → (7) `idem_complete` → return. Every `admin_*` takes `(p_actor uuid, p_request_id uuid, p_request_hash text, …)`.

**State-dependent codes (A-11), decided at (5) under the lock that serialises the write:** `admin_set_center_active`: `select … for update` on the center → `not_found`, `no_change`; `admin_create_center`: `slug_taken`, `name_taken` (unique violation); `admin_create_or_attach`: `pg_advisory_xact_lock(hashtext(p_phone_e164))` taken after (4) → `already_assigned`; `admin_remove_role`: `select … for update` on the assignment after (4) → `not_found`, `already_removed`, `cannot_remove_self`, target-based `forbidden`; `admin_reset_pin`: `select … for share` of the target's active assignment at `p_center_id` after (4) → `not_found`, target-based `forbidden`. Everything else (`invalid_*`, `reason_required`, `pin_change_required`, actor-based `forbidden`, `center_inactive` and center `not_found` in `admin_create_or_attach`) stays at (3). A null id parameter (`p_center_id`, `p_assignment_id`, `p_user_id`) or null `p_active` / `p_role` → `invalid_request` at (3). Lock order is always idempotency key (4) → target lock (5), never the reverse. A center-admin actor is authorised per center: `p_center_id` must be in `private.user_center_ids(p_actor, '{center_admin}')`, else actor-based `forbidden` at (3) (A-15).

| Function (extra params) | AuthZ | Codes | Writes | Audit row | Response |
|---|---|---|---|---|---|
| `public.idempotent_response(p_actor, p_request_id, p_request_hash) returns jsonb` | — | `idempotency_conflict` (compares the hash only; the hash covers `action`, A-5/A-14) | — | — | stored response or null |
| `admin_create_center(p_name, p_slug, p_location, p_timezone)` | platform admin | `invalid_name` (also when the name matches `\+91[6-9][0-9]{9}` or `\$2[aby]\$`, the M2 audit check, A-13), `invalid_slug`, `invalid_timezone` (pre-check `pg_timezone_names`; null → `Asia/Kolkata` here, the only default, A-12), `invalid_request` (location > 200 or matching the same patterns), `slug_taken`, `name_taken` | `centers` insert | `center.created`, `center`/id, center_id=id, reason null, after `{slug,name,location,timezone,is_active}` | `{ok,centerId,slug}` |
| `admin_set_center_active(p_center_id uuid, p_active boolean, p_reason text)` (both directions, owner R2) | platform admin | `invalid_request` (null `p_center_id` or `p_active`), `reason_required`, `not_found`, `no_change` | `centers.is_active` (trigger sets/clears `deactivated_at`); assignments untouched | `center.deactivated` or `center.reactivated`, before/after `{is_active}`, reason | `{ok,centerId,isActive}` |
| `admin_check_assign(p_actor, p_center_id, p_role) returns text` (read-only pre-check, so a forbidden call never creates a GoTrue user) | as below | `ok` or a code | — | — | text |
| `admin_create_or_attach(p_center_id, p_role, p_phone_e164, p_display_name, p_new_user_id uuid, p_temp_pin_hash)` | platform admin: staff or center_admin; center admin at `p_center_id`: staff only; else `forbidden`; `platform_admin` → `invalid_role` | `not_found`, `center_inactive`, `invalid_phone`; `pg_advisory_xact_lock(hashtext(p_phone_e164))`; existing phone → attach (name, hash, `p_new_user_id` ignored); new → `p_display_name` null or `char_length(btrim(p_display_name)) not between 2 and 80` → `invalid_name` (A-17); `p_new_user_id` and hash `^\$2[aby]\$[0-9]{2}\$.{53}$` required (any cost, so D-26's cost 8 fits) (`invalid_request`); these new-phone checks are state-dependent (decided after the advisory lock, stored); `already_assigned` + `currentRole` | new: `profiles`, `auth_pins(must_change_pin=true)`; always `role_assignments(created_by=p_actor)` | new: `account.created`, `account`/user_id, after `{user_id,role,center_id,must_change_pin:true}`; existing: `role.assigned`, `role_assignment`/id, after `{user_id,role,center_id,existing_account:true}` | `{ok,userId,assignmentId,existingAccount}` |
| `admin_remove_role(p_assignment_id, p_reason)` | `select … for update`; target `user_id = p_actor` → `cannot_remove_self`; platform admin: role ≠ platform_admin; center admin: role = staff and center in `user_center_ids(p_actor,'{center_admin}')`; else `forbidden` (target-based, stored; a `platform_admin` row is always `forbidden`, never `invalid_role`, A-16) | `not_found`, `already_removed`, `reason_required` | `revoked_at=now(), revoked_by=p_actor` | `role.removed`, `role_assignment`, center_id, before `{user_id,role,center_id,revoked:false}`, after `{revoked:true}`, reason | `{ok,assignmentId}` |
| `admin_reset_pin(p_center_id, p_user_id, p_temp_pin_hash, p_reason)` | platform admin or center admin at `p_center_id`, else `forbidden`; `p_user_id = p_actor` → `forbidden`; target without an active non-platform role at `p_center_id` → `not_found`; target platform admin → `forbidden`; center-admin actor and target holds any active `center_admin` → `forbidden` | `reason_required`, `invalid_request` (hash, same regex) | `auth_pins` upsert: `pin_hash`, `must_change_pin=true`, `failed_attempts=0`, `locked_until=null`, `updated_at=now()`; `delete from auth.sessions where user_id=p_user_id` [Uncertain] | `account.pin_reset`, `account`/user, center_id, before `{must_change_pin,locked}`, after `{must_change_pin:true,locked:false}`, reason | `{ok,userId}` |
| `complete_pin_change(p_user_id uuid, p_new_pin_hash text) returns boolean` (only `pin-change`, after a correct PIN; **no longer called after M5, A-45; option A drops it**) | — | hash format | `update auth_pins set pin_hash, must_change_pin=false, failed_attempts=0, locked_until=null, updated_at=now() where user_id=p_user_id and must_change_pin`; false if 0 rows | `account.pin_changed`, actor=user, `actor_role='self'`, `account`, center null, before `{must_change_pin:true}`, after `{must_change_pin:false}` | boolean |

All functions in the table are in `public`.

### M4 `20261201000004_drop_app_role.sql`
```sql
do $$ begin
  if exists (select 1 from public.profiles
             where app_role in ('staff','admin') and phone_e164 !~ '^\+9190000[0-9]{5}$') then
    raise exception '02: non-fixture staff/admin profiles exist; assign their roles manually before this migration';
  end if;
end $$;
with ins as (
  insert into public.role_assignments (user_id, role, center_id)
  select id, 'platform_admin', null from public.profiles where app_role = 'platform_admin'
  on conflict do nothing returning id, user_id)
insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason, after)
select null, 'system', 'role.assigned', 'role_assignment', id, null, 'migration 02: app_role → role_assignments',
       jsonb_build_object('user_id', user_id, 'role', 'platform_admin')
from ins;
alter table public.profiles drop column app_role;
drop type public.app_role;
```

### M5 `20261203000001_pin_race.sql` (B, A-45)
Header comment: "02 A-45 / D-33 (PIN reset races) and A-46 / D-34 (revoked sessions). Two service-role functions, one private helper, three caller-scoped helpers redefined with unchanged signatures and grants; no table, column, policy, index or sequence change, so there is no table or sequence grant to restate (A-37/D-14 apply to nothing new)."
```sql
-- pin-change's compare-and-swap: store the new PIN only if the stored hash is still the one the caller verified.
create function public.complete_pin_change_checked(p_user_id uuid, p_expected_hash text, p_new_pin_hash text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_must boolean;
begin
  if p_user_id is null or p_expected_hash is null or p_new_pin_hash is null
     or p_new_pin_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' then
    raise exception 'complete_pin_change_checked: invalid request' using errcode = '22023';
  end if;

  update public.auth_pins
     set pin_hash = p_new_pin_hash, must_change_pin = false, failed_attempts = 0, locked_until = null,
         updated_at = pg_catalog.now()
   where user_id = p_user_id and must_change_pin and pin_hash = p_expected_hash;
  if not found then
    select ap.must_change_pin into v_must from public.auth_pins ap where ap.user_id = p_user_id;
    if coalesce(v_must, false) then
      return 'stale';         -- pending, but a reset replaced the hash the caller verified
    end if;
    return 'not_required';    -- no row, or no change pending (a concurrent change won)
  end if;

  delete from auth.sessions where user_id = p_user_id;   -- sessions minted while pending (A-44 (a))

  insert into public.audit_events (actor_id, actor_role, action, object_type, object_id, center_id, reason,
                                   before, after, request_id)
  values (p_user_id, 'self', 'account.pin_changed', 'account', p_user_id, null, null,
          '{"must_change_pin": true}'::jsonb, '{"must_change_pin": false}'::jsonb, null);
  return 'ok';
end;
$$;
revoke execute on function public.complete_pin_change_checked(uuid, text, text) from public, anon, authenticated;
grant execute on function public.complete_pin_change_checked(uuid, text, text) to service_role;

-- Post-mint re-check: true only if no change is pending and the stored hash is one the caller verified or wrote.
-- FOR SHARE waits for an uncommitted admin_reset_pin (which holds FOR UPDATE on the row), so the answer reflects it.
-- Volatile (row lock); called by pin-login and pin-change after mintSession.
create function public.pin_still_current(p_user_id uuid, p_hashes text[])
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_hash text;
  v_must boolean;
begin
  if p_user_id is null or p_hashes is null or pg_catalog.cardinality(p_hashes) = 0 then
    return false;
  end if;
  select ap.pin_hash, ap.must_change_pin into v_hash, v_must
    from public.auth_pins ap where ap.user_id = p_user_id
     for share;
  if not found then
    return false;
  end if;
  return not v_must and v_hash = any (p_hashes);
end;
$$;
revoke execute on function public.pin_still_current(uuid, text[]) from public, anon, authenticated;
grant execute on function public.pin_still_current(uuid, text[]) to service_role;

-- A-46 / D-34: an access token is honoured only while its Auth session exists. Called only from the definer
-- helpers below (which run as postgres), so authenticated gets no EXECUTE (D-24 set unchanged).
create function private.session_live() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions s
     where s.user_id = (select auth.uid())
       and s.id = (select case when (auth.jwt() ->> 'session_id')
                                    ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               then (auth.jwt() ->> 'session_id')::uuid end))
$$;
revoke execute on function private.session_live() from public, anon, authenticated;
grant execute on function private.session_live() to service_role;

-- true = the caller's own-row reads are gated: PIN change pending, or the token's session is gone.
create or replace function private.pin_change_pending() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_pin_pending((select auth.uid())) or not (select private.session_live())
$$;

create or replace function private.my_center_ids(p_roles public.staff_role[] default '{staff,center_admin}')
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id
    from private.user_center_ids((select auth.uid()), p_roles) as c(id)
   where (select private.session_live())
$$;

create or replace function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.user_is_platform_admin((select auth.uid())) and (select private.session_live())
$$;
-- Grants of the three redefined helpers are kept by create or replace; restated for clarity (D-24):
revoke execute on function private.pin_change_pending() from public, anon;
revoke execute on function private.my_center_ids(public.staff_role[]) from public, anon;
revoke execute on function private.is_platform_admin() from public, anon;
grant execute on function private.pin_change_pending() to authenticated, service_role;
grant execute on function private.my_center_ids(public.staff_role[]) to authenticated, service_role;
grant execute on function private.is_platform_admin() to authenticated, service_role;

-- Option A (owner 3 Dec): the unchecked M3 function goes.
drop function public.complete_pin_change(uuid, text);
```
`p_expected_hash` gets no format check (equality only; a non-bcrypt value never matches a stored hash). Return values are exactly `'ok' | 'stale' | 'not_required'`. `has_center_role`, `visible_profile_ids`, every 02 policy and `my_role_assignments` reach the session check through the three redefined helpers; no policy is recreated. 03+ policies that use `auth.uid()` directly must add `and not (select private.pin_change_pending())`.

### Down scripts (reverse order; dev/staging only)
- `…04.down`: recreate `public.app_role` enum (`member, staff, admin, platform_admin`), add `app_role … not null default 'member'`, backfill (platform_admin if an active platform_admin row exists, else `admin` for an active center_admin, else `staff` for an active staff row, else `member` — 01's column default; amended at step 16, A-28), `grant usage on type public.app_role to service_role`.
- `…05.down` (`down/20261203000001_pin_race.down.sql`): `drop function public.pin_still_current(uuid, text[]); drop function public.complete_pin_change_checked(uuid, text, text);` re-create `public.complete_pin_change(uuid, text)` verbatim from M3 (l.625–652 of `20261201000003`) with its `revoke … from public, anon, authenticated` / `grant … to service_role`; `create or replace` `private.pin_change_pending()`, `private.my_center_ids(public.staff_role[])`, `private.is_platform_admin()` verbatim from M1 (l.150–170 of `20261201000001`) with their grants; then `drop function private.session_live();`. Rollback reopens the races and the old-token tail; dev/staging only.
- `…03.down`: drop every M3 function.
- `…02.down`: drop `idempotency_keys`, `audit_events` (**destroys audit history**; header says dev/staging only), `private.audit_events_immutable`.
- `…01.down`: drop the view; drop policies `centers_select`, `role_assignments_select`, `profiles_select_managed`, `auth_pins_select_managed`; `revoke select (user_id) on auth_pins from authenticated`; recreate 01 `profiles_select_own` (`id = (select auth.uid())`); drop `profiles_display_name_len`; drop `auth_pins.must_change_pin`; drop `role_assignments`, `centers`, all `private` functions, schema `private`, type `staff_role`.

**Rollback:** dev/staging run the downs in reverse, then `supabase migration repair --status reverted` for the 4 versions. Prod has no 02 data before release, so rollback there means not promoting.

## Existing code affected
**Readers of `app_role` today** [Certain, grep]:

| File | Change | M. |
|---|---|---|
| `apps/web/app/login/actions.ts` `signIn` | probe `my_role_assignments` (+ `centers` for a platform admin) via `consoleAccess()`; check before cookie as today; then set `wp_active_center`; B: `pin_change_required` handling + new `changePin` | A, B |
| `apps/web/app/console/page.tsx` | `requireConsoleAccess()`. **`/console` renders the landing content itself, with no redirect:** Staff content for the active center, or Centers content for a platform admin with no active center. `login.spec` and `cookie-flags` keep asserting `/console$` | A |
| `apps/mobile/src/app/index.tsx` `loadProfile` | `profiles.display_name` + `my_role_assignments` in parallel; `mobileMode()`; reload on AppState `active` | A |
| `apps/mobile/src/components/HomeScreen.tsx` | props `{ displayName, mode: 'member'\|'staff', centers: {name, location}[] }`; staff home lists centers | A |
| `apps/mobile/src/lib/supabase.ts` | `Profile` = `{ display_name }`; new `RoleAssignment` type | A |
| `scripts/seed-fixtures.ts` | 5 users, 2 centers, assignments, revoke extras, `must_change_pin=false` (AC-31) | A |
| `supabase/migrations/…0002` | none (historic) | — |

**Other source:**
- **A:** new `apps/web/lib/access.ts` (`requireConsoleAccess`, `getConsoleAccess`); new `apps/web/lib/active-center.ts` (cookie `wp_active_center`: httpOnly, SameSite=Lax, Secure in production, path `/console`, 30 days, written only after admission); new `apps/web/app/console/layout.tsx`; `packages/domain/src/roles.ts`, `slug.ts`, `phone.ts` (`maskPhoneIN`), `pin.ts` (`suggestPin`), `errorCopy.ts` (A: codes + copy from UX §10), `index.ts`; `docs/test-data.md`.
- **B:** `supabase/functions/pin-login/index.ts`: select `must_change_pin`; after `result === 'ok'`, if pending → `json(403,{code:'pin_change_required'})`; move minting to `_shared/session.ts` `mintSession(admin, url, anonKey, userId)`; **`clientIp()` untouched**. New `pin-change/index.ts`, `console-admin/index.ts`, `_shared/http.ts` (`json`), and `_shared/client-ip.ts` (a **pure move** of post-#5 `clientIp()`, done only after #5 merges and 02 rebases). `supabase/config.jsonc`: `"pin-change": {"verify_jwt": false}`, `"console-admin": {"verify_jwt": false}` (A-35). `deploy.yml`: deploy both with `--no-verify-jwt`. `regression.yml`: add `pin-change.test.ts`, `console-admin.test.ts` to the hosted list. `apps/web/lib/supabase-server.ts`: `pin_change_required` in `PinLoginResult`; `pinChange()` (same forward headers as `pinLogin`); `consoleAdmin(action, body)` with the session access token. `login-form.tsx`: PIN-change step. New `apps/web/app/console/centers/**`, `console/staff/**` (list), `console/people/[assignmentId]/**` (detail, full phone). `apps/mobile/src/lib/auth.ts`: `pin_change_required`; `changePinAndSignIn`. `SignInScreen.tsx`: new-PIN step. `packages/domain/src/scrub.ts`: redact keys containing `pin`. New `scripts/bootstrap-platform-admin.ts`.
- **Test wiring (builder; non-test paths the tester needs):**
  - **A:** add Vitest to `apps/web` (`vitest.config.ts`, a `test` script, and inclusion in root `pnpm test`).
  - **A:** add a `db`-job step in `ci.yml` that runs `supabase/tests/migrations/02_app_role.test.sh`.
  - **A:** nightly drift check diffs `--schema public,private` (today `public` only, so D-24 drift would go unseen).
  - **B:** `regression.yml` waits 60 s between the hosted pin-login-heavy steps (functions → Playwright).
  - **A:** Playwright env gets `SUPABASE_SERVICE_ROLE_KEY` for the cleanup helper and `globalTeardown`. It is set only for the PR ephemeral stack (local key) and for hosted **dev**; `regression.yml` never sets it for staging or prod. `admin-db.ts` refuses to run unless the URL is local or the dev ref `ywubiirafqprhipoihak`.
- `apps/web/proxy.ts` changes per plan P-4 ruling, narrowed by A-29 (cookies expired only for a definitively dead session, `lib/auth-errors.ts` `isDeadSession`). `apps/web/lib/access.ts` returns a three-way result (admitted / not admitted / `ACCESS_ERROR`) per A-30.
- **B (A-45, step 33b):** `_shared/session.ts` adds `confirmMinted(admin, userId, hashes): Promise<'ok'|'stale'|'error'>` and `revokeMinted(admin, session, fn, userId): Promise<void>` (sign-out `scope: local`, log fixed text + UUID + status only, never throws); `pin-login/index.ts` and `pin-change/index.ts` per plan A-45 "Builder". No web, mobile, `console-admin`, `pin_attempt` or `admin_reset_pin` change.
- No other change: `android-e2e.yml`, `scripts/sync-domain.sh`. The functions job already serves every function and runs all of `supabase/tests/functions` [Certain].

**Existing tests whose expectations change** (tester edits, owner approval; none weakened):

| # | Test | Now | New | Why |
|---|---|---|---|---|
| 1 | `0001_rls.test.sql` l.11 | inserts `app_role` | no `app_role` | M4 drops the column |
| 2 | `0001_rls.test.sql` l.34 | `update profiles set app_role='admin'` → 42501 | `set display_name='x'` → 42501 | column gone (would be 42703); same intent |
| 3 | `functions/pin-login.test.ts` `makeUser` l.30 | inserts `app_role` | no `app_role` | column dropped |
| 4 | `pin-login.test.ts` l.59–61 | selects `id, app_role` | selects `id` = `[{id}]`, **and** `my_role_assignments` = `[]` for the member (tester's condition, accepted) | column dropped; own-row and no-role checks kept |
| 5 | `functions/seed-fixtures.test.ts` | 3 phones, `[phone, app_role]` | 5 phones; assignments per AC-31; both centers active; stable ids; counters reset, `must_change_pin=false` | roles move to assignments |
| 6 | `HomeScreen.test.tsx` (5 cases) | `profile.app_role` | `displayName`, `mode`, `centers`; staff expects "E2E Center", not "No center assigned" | intentional (intent) |
| 7 | `.maestro/signin-staff.yaml` | "No center assigned" | "E2E Center" | intentional |
| 8 | `e2e/login.spec.ts` "admin signs in…" | "Console" + "Nothing here yet" | designer's landing content; URL `/console$` kept | console shell |

Unchanged: `0001` l.32/43 (`select * from auth_pins` still 42501, because `pin_hash` is not granted [Likely; proven in A]), `0002`, `0004`, `auth-settings`, `smoke`, `tv`, `a11y`, `cookie-flags`, `SignInScreen`, `LoadingScreen`, the other Maestro flows, and existing domain tests.

## Backward compatibility & data migration
- **Hosted dev** holds fixture users and possibly leftover `+91 90000 5xxxx` test users [Likely]. M4 does not rely on this: it aborts on any non-fixture staff/admin. Staging does not exist yet and prod has no users [Certain], so M4 is a no-op there.
- **Deploy order** [Certain, `deploy.yml`]: `db push` → functions → seed → web → EAS update. For about 1 min between push and seed, dev fixture staff/admin have no role. Accepted on dev.
- **Old dev APKs** read `profiles.app_role` and show the error state with Sign out until the EAS Update in the same deploy lands. Only fixture users are affected.
- **Fixtures:** …0001 E2E Member (no role), …0002 E2E Staff (staff@E2E Center), …0003 E2E Admin (center_admin@E2E Center; name kept), new …0004 E2E Platform Admin, new …0005 E2E Staff B (staff@E2E Center B). Centers are Asia/Kolkata and active. The seed writes as service role and **writes no audit rows** (non-prod tooling).
- 01 accounts: `pin-login` responses are unchanged (`must_change_pin` defaults false).

## API / interfaces
### Error codes (single source of truth; copy for every code lives in domain `errorCopy()`, FR-9)
| Code | HTTP | Returned by | Meaning / UX alias |
|---|---|---|---|
| `invalid_request` | 400 | all | malformed body, bad id or hash format |
| `weak_pin` | 400 | pin-change (`newPin`), console-admin (`tempPin`) | fails `isValidPin` |
| `same_as_temporary` | 400 | pin-change | `newPin = currentPin` (string compare, before lookup) |
| `invalid_name`, `invalid_slug`, `invalid_timezone`, `invalid_phone`, `invalid_role` | 400 | console-admin | validation |
| `reason_required` | 400 | deactivate, reactivate, remove, reset | reason missing or not 3–200 chars |
| `invalid` | 401 | pin-login, pin-change | wrong PIN or unknown phone (same body) |
| `unauthorized` | 401 | console-admin | missing/invalid JWT |
| `pin_change_required` | 403 | pin-login, console-admin | temporary PIN pending |
| `forbidden` | 403 | console-admin | not permitted (incl. own PIN reset) |
| `cannot_remove_self` | 403 | `role.remove` | target assignment is the caller's |
| `not_found` | 404 | console-admin | center, assignment or target not visible |
| `method_not_allowed` | 405 | all | non-POST (01) |
| `not_required` | 409 | pin-change | no pending change |
| `slug_taken`, `name_taken` | 409 | `center.create` | duplicate |
| `already_assigned` (+`currentRole`) | 409 | `account.create_or_attach` | active role at this center. UX `role_conflict` = this code with `currentRole` ≠ requested role |
| `already_removed`, `no_change` | 409 | remove / deactivate, reactivate | state already reached |
| `center_inactive` | 409 | `account.create_or_attach` | center inactive |
| `idempotency_conflict` | 409 | console-admin | key reused with a different request |
| `account_conflict` | 409 | `account.create_or_attach` | orphan GoTrue user (see below) |
| `locked` (+`retryAfterMin`) | 423 | pin-login, pin-change | lockout |
| `rate_limited` | 429 | all | IP or actor limit |
| `error` | 500 | all | unexpected |
Success variant: `existingAccount:true` (UX `existing_account`). Bodies: `{ok:true,…}` or `{ok:false, code, currentRole?, retryAfterMin?}` (pin-login/pin-change keep 01's `{code}` shape).
**Client-only result `network` (not an API code; step 34):** the web `pinChange()` (`lib/supabase-server.ts`) and mobile `changePinAndSignIn()` return `{ok:false, code:'network'}` when the outcome of a PIN change is unknown, because `pin-change` may already have saved the new PIN: request rejected, aborted or timed out (15 s), body not JSON, a 200 without tokens; on mobile also any 5xx and a failed `setSession` after a 200. UX: §1/§5 network copy (back to the sign-in step, "Sign in with your new PIN; if that fails, use your temporary PIN."). Any other non-2xx without a known code → `error`.

### `pin-login` (modified, B)
Only change: after `pin_attempt` returns `ok`, if `must_change_pin` → 403 `pin_change_required`, no tokens. **Order with D-26 (issue #11, merges first):** single-flight lock → bcrypt compare → `pin_attempt` ok → **02 pending check (return 403; skip rehash, because `pin-change` writes a fresh hash)** → D-26 rehash to cost 8 → `mintSession`. `pin-change` uses the same per-user single-flight helper and `BCRYPT_COST` from `_shared` (D-26); `console-admin` hashes with `BCRYPT_COST` too. `clientIp()` and rate-limit lines are untouched (issue #5 merges first).
**A-45 addition:** the flight records the accepted hashes (the verified hash, plus the D-26 rehash when one was computed). After `mintSession`: `confirmMinted` → `pin_still_current(userId, accepted)`; true → 200; false → `revokeMinted` (sign-out `scope: local`) + 401 `invalid`; RPC error → `revokeMinted` + 500 `error`.

### `pin-change` (new, B, `verify_jwt:false`)
`POST {phone, currentPin, newPin}`. The client keeps phone and temporary PIN in memory only (owner R7); there is no change token.
1. Per-IP limit `pin-change:<ip>` → 429.
2. Phone normalises and `currentPin` is `^\d{6}$`, else `invalid_request`. `newPin` fails `isValidPin` → `weak_pin`; equals `currentPin` → `same_as_temporary`. Nothing is looked up or counted.
3. Unknown phone → dummy bcrypt, 401 `invalid`.
4. Lock pre-check → 423.
5. bcrypt-compare, then `pin_attempt` (shared counter); not ok → 401/423.
6. `must_change_pin=false` → 409 `not_required`.
7. bcrypt(newPin, `BCRYPT_COST`) → `complete_pin_change_checked(user, expected = the hash compared in 5, new)` (A-45): `ok` → 8; `not_required` (a concurrent change won) → 409 `not_required`; `stale` (a reset replaced the temporary PIN meanwhile) → 401 `invalid`, not counted; error or other → 500.
8. `mintSession` → 9. `pin_still_current(user, [new hash])`: true → 200 `{access_token, refresh_token, expires_at}`; false → sign-out of the minted session + 401 `invalid`; error → sign-out + 500 `error` (A-45).
No idempotency key (unauthenticated). A double submit gets 401 on the second call, which counts once, so clients block double submit. After a network loss the user signs in with the new PIN.

### `console-admin` (new, B, `verify_jwt:false` (A-35), no CORS from the function)
`POST {action, idempotencyKey (uuid), ...params}` with `Authorization: Bearer <access token>` and `apikey`. Non-POST → 405. Cheap pre-check before any network call: header must match `Bearer <three base64url segments>` and the token be ≤ 4096 chars, else 401 `unauthorized` with no GoTrue call. Then `admin.auth.getUser(token)` gives `actorId`, else 401 `unauthorized` (Auth status 0 or ≥ 500 → 500 `error`). No DB call (rate limit included) happens before the actor is known. Limit 120/min per actor. `request_hash = sha256(canonical JSON {action, params without tempPin})`.

| action | params | SQL |
|---|---|---|
| `center.create` | `name, slug, location?, timezone?` (`isValidCenterSlug` first) | `admin_create_center` |
| `center.deactivate` | `centerId, reason` | `admin_set_center_active(…, false, reason)` |
| `center.reactivate` | `centerId, reason` (owner R2) | `admin_set_center_active(…, true, reason)` |
| `account.create_or_attach` | `centerId, role ('staff'\|'center_admin'), displayName, phone, tempPin` | see below |
| `role.remove` | `assignmentId, reason` | `admin_remove_role` |
| `account.reset_pin` | `centerId, userId, tempPin, reason` (`isValidPin`, bcrypt `BCRYPT_COST`) | `admin_reset_pin` |

`account.create_or_attach`: `idempotent_response` → `admin_check_assign` → `tempPin` must pass `isValidPin` (even for an existing phone, so the response is no oracle) → for a new phone only, GoTrue `createUser({phone, phone_confirm:true})` then `updateUserById(id,{email:'u-<id>@users.wellnesspass.invalid', email_confirm:true})` (01 sequence [Certain]) → bcrypt → `admin_create_or_attach`. **Compensation (A-38, A-39):** one `finally` covering everything from `createUser` to the mapped RPC result; if this request created a GoTrue user and did not get `ok` with `userId` = that user (SQL error, not-ok, `existingAccount:true`, another user, or any throw), `compensateCreated` (`_shared/compensate.ts`) reads `profiles` by that id first: present → keep (SQL committed; a retry replays the stored `ok`); absent → `deleteUser(id)`; read failed → no delete, log line `compensation skipped` + user id. A throw returns 500 `error`. **Orphan (A-40):** GoTrue `phone_exists` → re-read `profiles` by phone up to 5 times, 200 ms apart; a profile → attach path; still none → orphan: 409 `account_conflict`, a `console.error` line (no phone, name or PIN; Edge Functions have no Sentry in R1, A-41), and the runbook in `docs/test-data.md`.

Audit rows are written inside the SQL transaction with their change [Certain by design]. GoTrue is the only step outside it, and it is compensated.

### Temporary PIN (owner R4): generated client-side, shown once, no expiry
**Choice: `suggestPin()` in `packages/domain`, called in the browser.** It draws digits with `crypto.getRandomValues` (rejection sampling, never `Math.random`) and repeats until `isValidPin`. The random source can be injected for tests. The Add and Reset dialogs prefill it when they open and on "New suggestion", and the admin may edit it. Reasons: (1) the PIN is editable, so a server suggestion adds no guarantee; strength is enforced anyway by `isValidPin` in `console-admin`. (2) A server suggestion would need an endpoint or response that carries a PIN, which adds a place PINs live (responses, idempotency replay, logs). (3) There is no extra round-trip. **Shown once:** the PIN exists only in the dialog's client state and the server-action POST body. No response, idempotency row (hash excludes it), audit row or table holds it, so it can never be read back; a lost PIN means a reset. The panel renders it from client state and clears it on Done. Server actions must not log form data. **No expiry** in R1.

**PIN rules:** `isValidPin` (01: 6 digits, not all the same digit, not an ascending or descending run including wrap-around, so 123456, 654321 and 901234 are rejected) is the **single rule** for new, temporary and reset PINs on client and server. 02 adds no banned list; any later list goes into `pin.ts` so every caller agrees. "Same as temporary" is rejected server-side (`same_as_temporary`).

### Reads (RLS through the user's session; no functions)
- **Admission and picker:** `my_role_assignments`; for a platform admin, `centers` (`is_active`, by name).
- **Centers list / detail (platform admin):** `centers` (all); center admins of a center via the Staff query filtered `role=center_admin`.
- **Staff list:** `role_assignments?center_id=eq.<active>&revoked_at=is.null&select=id,role,created_at,user_id,profiles(display_name,phone_e164)`, then `auth_pins?select=user_id,must_change_pin&user_id=in.(…)` for the "! Must set PIN" badge (AC-35; no embed, because the FK goes to `auth.users`). I chose an RLS read over a `console-admin` list action because reads stay on the RLS path like every other list, and `console-admin` stays write-only. The server component masks phones with `maskPhoneIN` before rendering (AC-34).
- **Person detail (owner R1):** `/console/people/<assignmentId>`: `role_assignments?id=eq.<assignmentId>&revoked_at=is.null&select=id,role,center_id,created_at,user_id,profiles(display_name,phone_e164)`, then `auth_pins?select=must_change_pin&user_id=eq.<user_id>`. RLS limits it to center admins of that assignment's center (own active admin centers) and platform admins; the page also requires `center_id` = the server-side active center. 0 rows, a revoked row or another center → not found. The full phone is rendered only here. It is the same RLS path as the list (`profiles_select_managed`), with no new column or view: masking is a UI rule, and RLS decides who may read the number at all.
- **Mobile:** `profiles` (own `display_name`) and `my_role_assignments` (`role`, `center_name`, `center_location`).

### Web server actions
`signIn` (A, B; shows the `access_changed` notice), `changePin` (B), `switchCenter(centerId)` (A: validate against `getConsoleAccess`, then set the cookie), `createCenter`, `deactivateCenter`, `reactivateCenter`, `addPerson`, `removeRole`, `resetPin` (B). Each calls `requireConsoleAccess()` first; the DB (console-admin SQL) is the only authZ for writes. Active center: cookie `wp_active_center`, a UI preference only (owner R5), **never** a write target (A-43, D-30).

| Action | Input (all ids UUID-validated before any console-admin call, else `invalid_request`) | Center sent to console-admin |
|---|---|---|
| `createCenter` | `idempotencyKey, name, slug, location?, timezone?` | — (new center) |
| `deactivateCenter` / `reactivateCenter` | `idempotencyKey, centerId, reason` | `centerId` as given |
| `addPerson` | `idempotencyKey, role ('staff'\|'center_admin'), centerId` (**required, both roles**: the center the dialog was opened for), `displayName, phone, tempPin`. `role:'center_admin'` by a non-platform admin → `forbidden` before any call; other role → `invalid_role` | `centerId` unchanged; **never** replaced by the active center or the first eligible center. A stale dialog gets SQL's `forbidden` (CA lost the role / center inactive for a CA) or `center_inactive` (PA) with §10 copy, and nothing is written anywhere |
| `removeRole` | `idempotencyKey, assignmentId, reason` | none: SQL derives the center from the assignment |
| `resetPin` | `idempotencyKey, userId, centerId` (**required, every viewer role**: the row's center), `tempPin, reason` | `centerId` unchanged, same rule as `addPerson` |
| `changePin` | phone, temporary PIN, new PIN (React state only) | — (calls `pin-change`; result may be client-only `network`, see Error codes) |

Server actions never log form data and never return a PIN. **Idempotency key:** created in the dialog's client state when it opens and passed as an action argument (not a hidden input); reused on retry of the same values and renewed when the submitted values change after a send (a stored definitive answer for the old values would otherwise return `idempotency_conflict`); a non-UUID key → `invalid_request`.

### Mobile (owner R3)
`signInWithPin` maps 403 `pin_change_required` to `{ok:false, code:'pin_change_required'}`. `changePinAndSignIn(phone, currentPin, newPin)` calls `pin-change`, then `setSession`; an unknown outcome (incl. 5xx, timeout, failed `setSession`) returns the client-only `network` result (Error codes). Mobile never calls `console-admin`. **No 02 API, view or table takes a mobile active center**: staff home lists every active assignment's center name, and nothing is stored on the device. The chooser and `useActiveCenter` come with 04/05 and need no schema change (they read `my_role_assignments`).

## UX flows & screens
(designer; revised 30 Nov for owner decisions R1–R6, R9. Rules already stated in ACs/API are referenced, not repeated. All error copy: §10.)

### 0. Cross-cutting rules
- **Copy:** plain English, sentence case; "temporary PIN", never "OTP"/"credential".
- **Phones (R1, AC-34):** masked `+91 •••••• 1234` everywhere (screen readers: "phone ending 1 2 3 4"), except the person detail view (§4c) and the add-form input.
- **Status:** text + icon, never colour alone: `● Active` (green on mint), `○ Inactive` (muted on line), `! Must set PIN` (ink on lime). Roles as text ("Staff", "Center admin").
- **Reasons:** required for deactivate, reactivate, remove and reset PIN; 3–200 characters trimmed, `maxLength=200`. No reason on create/add.
- **Submits:** one idempotency key per dialog open, reused on retry; busy label ("Creating…", "Saving…", "Removing…") and no second submit; lists refresh only after server confirmation.
- **Offline:** the lime "No connection" banner (shared component) on web and Android; every submit disabled.
- **Temporary PIN (R4):** prefilled by `suggestPin()`, editable, shown once, no expiry (API → Temporary PIN).

### 1. Web: Set new PIN (forced change) — B
| | |
|---|---|
| Entry | `/login` submit → `pin_change_required`. Same card, no URL change; phone and temporary PIN stay in React state only (R7). |
| Layout | `/login` card. Title "Set a new PIN", body "Welcome, this is your first sign-in. Choose a 6-digit PIN only you know." Rules: "6 digits. No repeated or sequential digits (like 111111 or 123456). Not your temporary PIN." Fields "New PIN", "Confirm new PIN" (`type=password`, `inputMode=numeric`, `autoComplete=new-password`, `maxLength=6`). Primary "Save PIN and sign in"; text button "Back to sign in". New component `NewPinFields`. |
| States | **Idle:** primary disabled until both have 6 digits. **Mismatch:** "PINs don't match." under Confirm, Confirm cleared and focused. **Weak / same as temporary** (client `isValidPin` + equality check, and server `weak_pin` / `same_as_temporary`): §10 copy under New PIN, both cleared, New PIN focused. **Saving:** "Saving…", fields disabled. **`invalid` / `locked` / `not_required`:** back to the sign-in step with §10 copy. **`rate_limited` / `error` / `invalid_request`:** §10, values kept. **Network lost or timeout while saving:** back to the sign-in step with "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN." **Offline:** banner, disabled. **Success:** admission before any cookie (AC-27); not admitted → sign-in step with "Your new PIN is saved. This console is for center admins. Use the Wellness Pass app."; **admission check errors** (§2 "Access check error"; the PIN is already saved, the temporary PIN no longer works) → sign-in step, phone kept, PIN fields empty, alert line (`role="alert"`, "!" icon) "Your new PIN is saved, but something went wrong signing you in. Sign in with your new PIN.", focus on the PIN field. **Back to sign in:** clears all PINs from memory. |

### 2. Web: Console shell — A
| | |
|---|---|
| Layout | `apps/web/app/console/layout.tsx`. **Header** (prototype `dashhead`): "Wellness Pass" + role tag ("CENTER ADMIN"/"PLATFORM ADMIN"), active center pill "Center: E2E Center", picker, display name, "Sign out". **Nav** (`dashside`): platform admin **Centers**, **Staff**; center admin **Staff**; then the disabled 01 placeholders (Members, Credits, Queue, Settings · soon). |
| Picker | Native `<select>` labelled "Active center", only when > 1 eligible center (AC-25), else static text. Change → `switchCenter`. |
| States | **Loading:** `loading.tsx` "Loading…" (`aria-busy`), header and nav kept. **Platform admin, 0 centers:** label "No centers yet", Staff nav disabled with "Create a center first", `/console` → Centers empty state. **Center admin:** `/console` → Staff. **Not admitted:** never reaches the shell (AC-24 message, no cookie). **Active center no longer eligible, other access remains:** falls back (AC-25) with info banner (`role="status"`, no icon, not focused). **Naming rule (milestone-A review, supersedes the step-13 "if RLS can read it" rule):** the old center is named only when it was eligible for the viewer's console role, decided without any extra read: **viewer role = `platform_admin`** (from `Admitted.role`, already known) **and** the existing by-id `centers` lookup of the cookie value returns a row → "E2E Center is no longer available to you. Showing Other Center." Why this is exact: a platform admin's eligible set is every active center and they read every center, so a readable row is a center that was eligible and has since been deactivated (or a tampered id of a center they can see on Centers anyway). **Viewer role = `center_admin` → always** "The center you were viewing is no longer available to you. Showing Other Center.", and the layout does **not** look the center up at all: what a center admin can read (any active center where they hold *staff* or *center_admin*) is not their eligible set, and whether a center was once an admin center is not knowable without reading revoked assignments, which they cannot. Example: a CA at A who is only staff at "E2E Center B" with a cookie for B sees the no-name copy, never "E2E Center B". Accepted loss: a CA whose admin role at B was replaced by a staff role also gets the no-name copy. Lookup error or non-uuid cookie → no-name copy (never an error state for this). Never a raw id. Shown only when a cookie named a no-longer-eligible center (copy §10). **Session no longer works (R9):** admission lost, PIN reset, or `console-admin` `unauthorized`/`pin_change_required` → local sign-out, cookies cleared → `/login?notice=access_changed` with info (`role="status"`) "Your access changed. Please sign in again." (AC-24). Only a **definite** answer counts as access lost: own profile 0 rows (AC-16 gate, account gone), no admitting row in `my_role_assignments`, or no user from Auth (token rejected). **Access check error (milestone-A review):** any read in the admission check fails without a definite answer (network, timeout, 5xx, PostgREST/DB error, Auth unreachable) → **not** access lost: no sign-out, no redirect, every cookie (`sb-…`, `wp_active_center`) kept. (a) **Layout** (role and centers unknown, so no shell): a minimal page with the brand bar only ("Wellness Pass", no role tag, nav or picker), h1 "Something went wrong", text "We couldn't load the console. Your access hasn't changed. Try again.", primary "Try again" (re-requests the same URL, busy label "Trying again…", disabled while pending) and text button "Sign out" (normal local sign-out). The h1 + text sit in one `role="alert"` region ("!" icon), announced once; on render focus moves to "Try again" (48 px target, 2 px focus ring). Offline → also the "No connection" banner, "Try again" stays enabled. (b) **Page inside the shell** (admission fine, the page's own read fails: lists, center detail, person detail): shell, header and nav kept; the page body shows the page's error copy ("We couldn't load staff." / "We couldn't load centers." / "We couldn't load this center." / "We couldn't load this person.") + "Try again" in a `role="alert"` card with "!" icon; focus is **not** moved on first render (the user did not act), and after a "Try again" that succeeds focus goes to the page h1. (c) **Server actions** (`switchCenter`, B dialogs) whose `requireConsoleAccess()` check errors → §10 `error` copy in the picker/dialog alert line, values and idempotency key kept, no sign-out. (d) **Sign-in** (`/login`) when `probeAccess` errors after a correct PIN: the throwaway session is signed out (`scope:'local'`) and no cookie is written, as for not admitted, but the message is §10 `error` "Something went wrong. Try again." in the form alert line (`role="alert"`, "!" icon), **not** "This console is for center admins."; phone and PIN kept (same as 01's `error` handling), focus on the primary button. Reason for reusing the §10 copy: the user's only action is the same (resubmit), and one string keeps `errorCopy` the single source. **Offline:** banner below header. **Width:** designed ≥ 1024 px, usable at 768 px; < 768 px nav becomes a "Menu" disclosure and tables become stacked rows. |

### 3. Web: Centers (platform admin) — B (route shell in A)
**3a. List `/console/centers`.** Eyebrow "NETWORK", h1 "Centers", primary "+ New center". Table: Name · Identifier · Location · Status · "Open". Inactive rows last, `○ Inactive`.
States: **Empty:** dashed card "No centers yet. Create the first center, then add its center admin." + "New center". **Loading:** "Loading centers…". **Error:** "We couldn't load centers." + "Try again". **Center admin by URL:** redirect to `/console` (AC-26). **Success:** toast "E2E Center created." / "… deactivated." / "… reactivated."

**3b. New center (dialog, 420 px).** Fields: **Name** (2–80) · **Location** (optional, ≤ 200, e.g. "Pondicherry, Lawspet") · **Identifier** (suggested by `slugify(name)` while typing, editable; helper "Used in the center QR and TV link. Can't be changed later.") · **Timezone** (select, default "Asia/Kolkata (India)"). "Create center" / "Cancel".
States: client validation (`isValidCenterSlug`, `RESERVED_SLUGS`) then server codes (§10); focus to the first invalid field, summary alert "Fix 1 field to continue." **Creating…**. **Success:** dialog closes, toast, list refreshes, focus to the new row's "Open". **Offline/error:** message in the dialog, values kept.

**3c. Detail `/console/centers/<slug>`.** Back link "All centers"; h1 name + badge; facts: identifier, location, timezone, created. "Center admins" table (Name → §4c · masked phone · Added · "Reset PIN", "Remove") + "+ Add center admin"; danger zone "Deactivate center".
- **Inactive center:** `○ Inactive`, text "This center is inactive. Its staff and admins can't use it.", admin table read-only, "Reactivate center" replaces the danger zone.
- **Empty admins:** dashed "No center admin yet. Add one so they can set up staff." **Not found:** "Center not found." + back link. Loading/error as 3a.
- **Deactivate dialog** (`center.deactivate`): "Deactivate E2E Center?" / "Its center admins and staff lose access at once. Nothing is deleted. Members' data stays." + Reason. "Deactivate center" (danger on `#f7e8df`) / "Cancel" (default focus).
- **Reactivate dialog** (`center.reactivate`, R2): "Reactivate E2E Center?" / "Its existing center admins and staff get access again at once. No one is re-added." + Reason (focused). "Reactivate center" (primary) / "Cancel". Success: toast, badge `● Active`, actions return.

### 4. Web: People — B
**4a. Add dialog (`AddPersonDialog`, role prop).** "Add center admin" (center detail) or "Add staff at E2E Center" (Staff page). Fields: **Full name** (2–80) · **Phone** (fixed "+91", `normalizePhoneIN`) · **Temporary PIN** (plain monospace text so it can be read aloud, prefilled, "New suggestion" link; helper "Hand this over in person. They must change it at first sign-in. It doesn't expire."). "Add" / "Cancel". Client errors: §10 (`invalid_name`, `invalid_phone`, `weak_pin`).
- **New account →** one-time PIN panel: "E2E Staff can now sign in." · masked phone · PIN `4 8 2 9 1 7` (28 px, spaced) · "Hand over this temporary PIN in person. It won't be shown again. They must change it at first sign-in." · "Done".
- **`existingAccount:true` →** panel "Existing Wellness Pass account, they keep their current PIN." No PIN; typed name and PIN discarded.
- **Errors:** inline, §10 copy, values kept, same key on retry. **Close:** Done/Esc; focus to the new row; PIN gone from the DOM (AC-33).

**4b. Staff `/console/staff`** (active center). Eyebrow = center name, h1 "Staff", "+ Add staff". Table: Name → §4c · Role · Phone (masked) · Status (`! Must set PIN` while on a temporary PIN, AC-35; else `● Active`) · Added · "Reset PIN", "Remove". For a center-admin viewer, center-admin rows read "Managed by platform admin" (AC-8). Own row: "You" tag, no actions.
- **Empty:** dashed "No staff yet. Add the people who serve at the counter; they sign in on the Android app." **No active center** (platform admin): "Create a center first." + link. Loading/error as 3a.
- **Remove dialog:** "Remove E2E Staff from E2E Center?" / "They lose access here at once. Their account and other centers are not affected." + Reason. "Remove" (danger) / "Cancel" (default focus).
- **Reset PIN dialog:** "Reset PIN for E2E Staff?" / "Their current PIN stops working and they are signed out. They sign in with a new temporary PIN and must change it." (from 03 add "This PIN is also used for their member account.") + Reason + Temporary PIN (as 4a). Success → panel "New temporary PIN for E2E Staff" + "Any lockout is cleared."; row shows `! Must set PIN`.

**4c. Person detail `/console/people/<assignmentId>` (R1).** The only full-phone surface. Back link "Staff". h1 name; facts **Phone** `+91 90000 00002` (full, `tel:` link) · **Role** "Staff at E2E Center" · **Status** badge · **Added**; actions as in the row (4b dialogs). From center detail (§3c), the link first sets that center active (`switchCenter`), because the page requires the active center (API → Reads).
States: **Loading** (`aria-busy`). **Not visible** (other center, removed, guessed id): "This person isn't on your staff list." + back link, no phone rendered. **Error:** "We couldn't load this person." + "Try again". **After Remove:** back to Staff, toast "E2E Staff removed from E2E Center." **< 768 px:** facts stack, actions full width.

### 5. Android: Set new PIN — B
SignInScreen submit → `pin_change_required` → new screen state (no route params carry a PIN; hardware back = "Back to sign in"). Layout as SignInScreen: "Set a new PIN", body and rules as web §1, "New PIN" / "Confirm new PIN" (`number-pad`, `secureTextEntry`, height 52), "Save PIN and continue" (52), "Back to sign in" (≥ 48 dp). Single fields, not 6 boxes (C9). States as web §1 with §10 copy; in-flight ref blocks double submit; 15 s timeout = network lost. Success: session stored as in 01 → Loading → §6.

### 6. Android: Staff home — A (owner R3)
- **Routing:** AC-28. Loading/error reuse `LoadingScreen` (Try again + Sign out always reachable).
- **Layout** (prototype `stafftop`): brand + "Sign out" (≥ 48 dp); eyebrow "Staff"; title "Hello, E2E Staff"; section "Your centers": one card per active assignment, sorted by name: center name, location if set, role ("Staff"/"Center admin") + `● Active`. Cards are not tappable. Dashed card "Queues arrive soon. You'll manage tea and shake orders here."; center admins also see "Manage staff on the web console." The center chooser, stored choice and `useActiveCenter` move to 04/05.
- **Access changes:** re-read on start, foreground and "Try again" (AC-11). A removed/deactivated center's card disappears silently. No staff access left → Member home + one-time dismissible notice "Your staff access has ended. Ask your center admin if this is wrong." (only if staff mode was shown earlier in this run).
- **Session no longer works (R9) [Likely, cheap]:** own-profile read returns 0 rows (AC-16) or token refresh fails (AC-17) → local sign-out, stored session cleared, SignInScreen with polite info "Your access changed. Please sign in again."; a temporary PIN then leads to §5. Fallback if costly: the existing LoadingScreen error ("We couldn't load your account." + Try again + Sign out).
- **Offline:** banner; last loaded centers with "Offline: showing last known centers" [Likely].

### 7. Android: Member home — unchanged
01 copy. Fixture staff `…0002` now lands on Staff home showing "E2E Center" (intentional).

### 8. UX acceptance criteria (one test each; A/B = milestone; ♿ = accessibility)
- **UX-AC-1 (A)** Given fixture staff `…0002` at "E2E Center", when they sign in on Android, then Staff home shows "E2E Center" in "Your centers" with role "Staff" and text + icon status.
- **UX-AC-2** withdrawn (R3; replaced by UX-AC-23).
- **UX-AC-3 (A)** Given staff whose only assignment is removed (or center deactivated) while signed in, when the app returns to the foreground, then Member home shows "Your staff access has ended…" and no staff screen remains.
- **UX-AC-4 (A)** Given a center admin at 1 center, then every console page shows "Center: <name>" as static text. Given 2 centers, then an "Active center" select is shown, and changing it updates the label and the Staff list after server confirmation.
- **UX-AC-5 (A)** Given a platform admin and 0 centers, when they open `/console`, then they land on Centers with "No centers yet…" and the Staff nav item is disabled with "Create a center first".
- **UX-AC-6 (A)** Given a center admin whose role is removed, or whose PIN is reset, while signed in, when they open any console page, then they are on `/login` with the info "Your access changed. Please sign in again." and no session or `wp_active_center` cookie remains.
- **UX-AC-7 (B)** Given an account with a temporary PIN, when they sign in on web or Android, then "Set a new PIN" shows with the rules; differing PINs → "PINs don't match."; 123456 → "Choose a less obvious PIN."; the temporary PIN → "Choose a PIN different from your temporary PIN." (the same copy for server `weak_pin` / `same_as_temporary` when the client check is bypassed); no session exists until a valid PIN is saved.
- **UX-AC-8 (B)** Given staff with a temporary PIN on web, when they save a valid PIN, then they see "Your new PIN is saved. This console is for center admins…" and no cookie is written.
- **UX-AC-9 (B)** Given a platform admin typing the name "E2E Center Two", then the identifier suggests `e2e-center-two`; a taken one shows "This identifier is already used. Try another."; on success the row shows "● Active".
- **UX-AC-10 (B)** Given the add dialog with a new phone, then the one-time PIN panel shows the PIN and hand-over text; after "Done" the PIN is nowhere in the DOM, and nothing shows it again.
- **UX-AC-11 (B)** Given a phone that already has an account, when it is added as staff, then the panel reads "Existing Wellness Pass account, they keep their current PIN.", no PIN is shown, and their existing PIN still signs in.
- **UX-AC-12 (B)** Given deactivate, reactivate, remove or reset PIN, when the reason is empty or under 3 characters, then nothing is submitted and "Enter a reason (at least 3 characters)." shows; the field accepts at most 200 characters. With a valid reason the action completes and a toast confirms it.
- **UX-AC-13 (B)** Given any console list, toast or panel with people, then phones show as `+91 •••••• NNNN` and the page HTML holds no full number; the full number appears only on person detail and in the add-form input.
- **UX-AC-14 (B)** Given a double click or double Enter on any create/add/deactivate/reactivate/remove/reset submit, then exactly one mutation and one audit row result, and the busy label shows meanwhile.
- **UX-AC-15 (B) ♿** Given keyboard only, when the admin tabs through New center, Add staff, Deactivate, Reactivate, Remove and Reset PIN, then focus order is fields → primary → Cancel, focus is trapped, Esc closes, focus starts on the first field (Cancel for destructive dialogs) and returns to the trigger on close; every control shows a 2 px green focus ring.
- **UX-AC-16 (B) ♿** Given a form submitted with errors (web and Android), then each error is text under its field with the "!" icon, linked by `aria-describedby` (web) or accessibility hint (Android), one alert summary is announced, and focus moves to the first invalid field.
- **UX-AC-17 (B) ♿** Given the one-time PIN panel opens, then a screen reader announces "Temporary PIN 4 8 2 9 1 7. Hand it over in person. It won't be shown again." (digit by digit) and focus is on the panel heading.
- **UX-AC-18 (A+B) ♿** Given every new web page and dialog, then axe reports 0 serious/critical violations, text contrast is ≥ 4.5:1, and status badges carry text + icon.
- **UX-AC-19 (A+B) ♿** Given TalkBack on Set new PIN and Staff home, then reading order is header → fields → primary → secondary, every control is labelled ("New PIN", "Confirm new PIN", "Save PIN and continue", "Sign out"), each center card reads as one item ("E2E Center, Staff, Active"), and touch targets are ≥ 48 dp. (Chooser part withdrawn, R3.)
- **UX-AC-20 (B)** Given no network (web or Android), then every 02 submit is disabled and the "No connection" banner with icon is shown and announced politely.
- **UX-AC-21 (B)** Given a platform admin on an inactive center's detail, then "Reactivate center" shows and add/reset/remove do not; after confirming with a reason the badge is "● Active", the toast reads "E2E Center reactivated.", and its existing center admin can use the console again without being re-added. A center admin never sees a reactivate control.
- **UX-AC-22 (B)** Given a center admin opening a staff member's name, then the detail view shows the full phone, role and center. Given an assignment id from another center or a removed person, then "This person isn't on your staff list." shows and no phone is rendered.
- **UX-AC-23 (A)** Given staff `…0005` with a second staff role at "E2E Center", when they sign in on Android, then Staff home lists "E2E Center" and "E2E Center B" by name, nothing tappable; after the E2E Center B role is removed and the app is foregrounded, only "E2E Center" remains.
- **UX-AC-24 (A+B)** Given staff signed in on Android whose PIN is then reset, when the app is foregrounded, then SignInScreen shows "Your access changed. Please sign in again." (polite), no home screen remains, and the new temporary PIN leads to "Set a new PIN". (Fallback per §6: LoadingScreen error with Sign out.)
- **UX-AC-25 (B)** Given each `pin-change` and `console-admin` code in §10 (forced via doubles or fixtures), then its exact §10 copy appears at the §10 location ("!" icon for errors, none for info), and values are kept except where §10 says to clear.
- **UX-AC-26 (B)** Given a staff member created or reset with a temporary PIN, then their Staff row and detail show "! Must set PIN" (text + icon); after they set a new PIN and the list reloads, the row shows "● Active".
- **UX-AC-27 (A; (c) B) ♿** Given a signed-in center admin, when a console request's admission read fails with a transient error (e.g. `my_role_assignments` or own-profile read returns 5xx/network error, forced in unit tests via the fake client), then (a) the page shows h1 "Something went wrong", "We couldn't load the console. Your access hasn't changed. Try again." inside one `role="alert"` region with the "!" icon, focus is on "Try again", "Sign out" is reachable by Tab, no header role tag/nav/picker is rendered, and the URL is not `/login`; and the `sb-…` and `wp_active_center` cookies are unchanged; when the read succeeds and they press "Try again", then the normal console page renders. Given a page-level read error inside the shell (Staff list), then header and nav stay, "We couldn't load staff." + "Try again" show in a `role="alert"` card, and focus is not moved. Given `/login` with a correct PIN for a center admin and an admission read that errors, then the form alert reads "Something went wrong. Try again." (not "This console is for center admins."), no `sb-`/`wp_active_center` cookie is written, phone and PIN stay filled, and focus is on the primary button. Given a definite answer instead (profile 0 rows or no admitting role), then UX-AC-6 behaviour applies, never this state.
- **UX-AC-28 (A)** Given a center admin at "E2E Center" who also holds a **staff** role at "E2E Center B" and whose `wp_active_center` cookie holds E2E Center B's id, when they open any console page, then the banner (`role="status"`, no icon) reads exactly "The center you were viewing is no longer available to you. Showing E2E Center.", the text "E2E Center B" appears nowhere on the page, and no `centers` lookup by the cookie id is made. Given a center admin whose admin role at a second center was revoked, then the same no-name copy shows. Given a platform admin whose cookie names a center that is then deactivated, then the banner reads "<that center's name> is no longer available to you. Showing <first active center>.". Given a non-uuid or unreadable cookie value, then the no-name copy shows (or no banner when there is no fallback center) and the raw value is never rendered.

### 9. New shared components (parallel-overlap impact)
| Component | Where | Used by | Overlap note |
|---|---|---|---|
| `ConsoleShell` (header, nav, active center) | `apps/web/app/console/layout.tsx`, `apps/web/components/console/` | every console page, 03, 07, 08 | **High:** 07 ∥ 08 both add nav items; keep the nav a single config array. |
| `CenterPicker` + `getActiveCenter()` | `apps/web/components/console/`, `apps/web/lib/active-center.ts` | 03–08 admin pages | Cookie `wp_active_center` (R5), never authZ. |
| `ConfirmWithReasonDialog` | `apps/web/components/ui/` | 02 deactivate/reactivate/remove/reset; 05 refund, 07 overrides | Reason rule 3–200 becomes shared. |
| `PersonDetail` | `apps/web/app/console/people/[assignmentId]/` | 02; 03 member detail | R1: the only full-phone surface. |
| `AddPersonDialog` + `OneTimePinPanel` | `apps/web/components/console/` | 02 add/reset; 03 member creation | 03 adds role `member`. |
| `NewPinFields` (web) / `SetPinScreen` (mobile) | `apps/web/app/login/`, `apps/mobile/src/components/` | 02; 03 activation | 03 reuses. |
| `StatusBadge` (text + icon) | web `components/ui/`, mobile `components/` | 04–06 order states | Low risk. |
| `OfflineBanner` (extracted) | web `components/ui/` (from LoginForm); mobile `components/OfflineBanner.tsx` | everywhere | Refactor of 01; keep the "No connection" text. |
| `StaffHome` (lists centers) | `apps/mobile/src/components/` | 05 | `CenterChooser`/`useActiveCenter` move to 04/05 (R3). |
| `maskPhoneIN`, `suggestPin`, `slugify` | `packages/domain` | web, mobile, 03 | Architect owns. |

### 10. Error code → copy (R6; every code in API → Error codes)
Errors: "!" icon, under the field or in the dialog alert line. Info: `role="status"`, no icon. `{center}`, `{name}` = center / person name.

| Code | Where | Copy |
|---|---|---|
| `pin_change_required` (pin-login) | web `/login`, Android | none: go to Set new PIN (§1, §5) |
| `pin_change_required`, `unauthorized` (console-admin) | any console action | local sign-out → `/login` info "Your access changed. Please sign in again." |
| `invalid` | sign-in step | "Phone or PIN is incorrect." (01; PIN cleared) |
| `locked` (+`retryAfterMin`) | sign-in step | existing 01 locked message with minutes |
| `rate_limited` (pin-login, pin-change) | sign-in / Set new PIN | existing 01 message; values kept |
| `rate_limited` (console-admin) | dialog | "Too many changes in a short time. Wait a minute and try again." |
| `weak_pin` | Set new PIN (New PIN; both cleared) / Temporary PIN field | "Choose a less obvious PIN." |
| `same_as_temporary` | Set new PIN (New PIN; both cleared) | "Choose a PIN different from your temporary PIN." |
| `not_required` | sign-in step, info | "Your PIN is already set. Sign in with it." |
| `invalid_request`, `method_not_allowed`, `error`, network | form alert line | "Something went wrong. Try again." (values kept, same idempotency key; Set new PIN network loss: §1) |
| `forbidden` | dialog | "You don't have permission to do this. Reload the page to see your current access." + "Reload" |
| `cannot_remove_self` | Remove dialog | "You can't remove your own access. Ask a platform admin." (UI hides Remove on own row; backstop) |
| `invalid_name` | Name field | center: "Enter a name of 2–80 characters." · person: "Enter their full name (up to 80 characters)." |
| `invalid_slug` | Identifier | reserved: "This identifier is reserved. Try another." · else "Use 3–40 lowercase letters, numbers or hyphens." |
| `invalid_timezone` | Timezone | "Choose a timezone from the list." |
| `invalid_phone` | Phone | "Enter a 10-digit Indian mobile number." |
| `invalid_role` | dialog | "This role can't be assigned here." (UI never offers it) |
| `slug_taken` | Identifier | "This identifier is already used. Try another." |
| `name_taken` | Name | "A center with this name already exists." |
| `reason_required` (`center.deactivate`, `center.reactivate`, `role.remove`, `account.reset_pin`) | Reason | "Enter a reason (at least 3 characters)." |
| `no_change` (`center.deactivate` / `center.reactivate`) | toast info, page refreshes | "{center} is already inactive." / "{center} is already active." |
| `not_found` | center: page · person/assignment: dialog, list refreshes | "Center not found." + "All centers" · "{name} no longer has a role here. The list has been refreshed." |
| `center_inactive` | dialog | platform admin: "{center} is inactive. Reactivate it before adding people." · center admin: "{center} is inactive." |
| `already_assigned` (+`currentRole`) | dialog | "This person is already {staff \| a center admin} at {center}." + if `currentRole` differs: " Remove that role first to change it." |
| `already_removed` | toast info, list refreshes | "{name} was already removed." |
| `idempotency_conflict` | dialog | "This form changed after it was sent. Close it and try again." (closing issues a new key) |
| `account_conflict` | dialog | "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict)." |
| success `existingAccount:true` | panel | "Existing Wellness Pass account, they keep their current PIN." |

Not an API code (rendered by `ConsoleShell`, not `errorCopy`): **stale active center** (§2), info banner below the header: platform admin and the cookie's center row is readable → "{center} is no longer available to you. Showing {active}." · otherwise (every center admin, lookup error, non-uuid cookie) → "The center you were viewing is no longer available to you. Showing {active}." (naming rule §2; UX-AC-28). **Access check error** (§2; UX-AC-27), also not an API code: console layout "Something went wrong" / "We couldn't load the console. Your access hasn't changed. Try again."; `/login` admission error reuses `errorCopy('error')` "Something went wrong. Try again."; Set new PIN admission error "Your new PIN is saved, but something went wrong signing you in. Sign in with your new PIN."

## Test strategy
(tester, 30 Nov.) Suites: **pg** = pgTAP `supabase/tests/` · **fn** = Deno `supabase/tests/functions/` · **vt** = Vitest · **jx** = jest-expo `apps/mobile/src/` · **pw** = Playwright `apps/web/e2e/` · **mo** = Maestro `apps/mobile/.maestro/`. "Smoke" = read-only and safe for prod. "Nightly" = also runs against hosted dev in `regression.yml`. Every test is written and run red before its step's code exists.

### 1. AC → test map
| AC | Tests (file) | M | Smoke | Nightly |
|---|---|---|---|---|
| 1, 2, 5 | pg `0010_admin_functions` (codes, no write on error, audit row); fn `console-admin` (403 for non-PA, nothing written); pw `centers.spec` | A sql / B | – | fn, pw |
| 3 | pg `0005_centers` (DELETE/TRUNCATE denied to every role incl. service_role; id/slug/created_at immutable as owner; slug check, reserved incl. `demo`) | A | – | – |
| 4 | pg `0012_inactive_center` (a, d, e; helpers return nothing; reactivation restores; a removal made meanwhile stays removed); pw `console-shell` (b); jx `routing` (c) | A | – | pw |
| 6, 7, 8 | pg `0010` (table-driven actor × role × center matrix); fn `console-admin` (GoTrue user, bcrypt, `must_change_pin`, audit row holds no PIN, phone or name; attach keeps PIN and name) | A sql / B | – | fn |
| 9 | pg `0006_role_assignments` (partial unique index, scope check, revoked rows immutable); pg `0010` (`already_assigned` + `currentRole`) | A | – | – |
| 10 | pg `0010`; fn `console-admin`; pw `staff.spec` | A sql / B | – | fn, pw |
| 11 | pg `0008` (revoke, then the user's next statement → 0 rows); fn `console-admin` (same access token, PostgREST read after remove → []); pw `console-shell` (UX-AC-6); jx `routing`; mo `access-changed` | A+B | – | fn, pw |
| 12 | pg `0010` (replay, `idempotency_conflict`); fn `console-admin` (2 concurrent identical calls → 1 row + 1 audit) | A sql / B | – | fn |
| 13 | fn `pin-login-pending` (403, no tokens, counters reset; wrong PIN counted; no rehash while pending); `pin-login` 01 cases unchanged | B | – | fn |
| 14, 15 | pg `0011_pin_gate` (`complete_pin_change`; option A: `complete_pin_change_checked`), pg `0014_pin_race` (CAS, `pin_still_current`); fn `pin-race` (local: S1, S2, R2b, R2a, R1, control); unit `_shared/session.test.ts`;; fn `pin-change` (incl. shared counter: 3 wrong on pin-change + 2 on pin-login → 423) | A sql / B | – | fn |
| 16 | pg `0011` (every table and view → 0 rows, with claims issued before the reset; after the change too, A-46); pg `0015_session_gate`; fn `console-admin` (403 `pin_change_required`) | A+B | – | fn |
| 17 | pg `0010` (allow/deny matrix, lockout cleared, `auth.sessions` deleted [Uncertain]); fn `console-admin` (old refresh token fails, local + hosted); fn `pin-change` A-45 case (session minted while pending dies on change, local + hosted) | A sql / B | – | fn |
| 8, 17 (A-43) | pw `center-pinning.spec` (Add staff / Reset PIN act at the dialog's center: PA + inactive X → `center_inactive`, CA role at X revoked → `forbidden`, nothing written elsewhere; guards at X); vt `apps/web/lib/console-actions-center.test.ts` (`centerId` forwarded unchanged; missing/non-uuid → `invalid_request`, no call) | B | – | pw |
| 18, 19 | pg `0007_audit_events` (each banned key, nested `+91` number, bcrypt string; UPDATE/DELETE/TRUNCATE as owner and service_role) | A | – | – |
| 20 | pg `0007` (unique `(actor_id, request_id)`); pg `0010` (exactly 1 row per success, 0 on error or forbidden, 0 after rollback) | A | – | – |
| 21, 22 | pg `0008_isolation_matrix` (§2) | A | – | – |
| 23, 35 | pg `0009_grants_02` (§3); pg `0008` (`auth_pins` rows) | A | – | – |
| 24 | pw `console-shell` (staff, member, inactive-only admin and temp-PIN user rejected with no `sb-`/`wp_active_center` cookie; `access_changed` notice); vt `apps/web/lib/access.test.ts` | A | notice render | pw |
| 25 | pw `console-shell` (picker; tampered cookie falls back); vt `active-center.test.ts` | A | – | pw |
| 26 | pw `centers.spec`, `staff.spec`, `people.spec` (CA → `/console/centers` redirects) | B | – | pw |
| 27 | pw `pin-change.spec` (cookie only after admission; PIN absent from URLs, cookies and request URLs) | B | – | pw |
| 28 | jx `HomeScreen`, `routing`; vt domain `roles.test` (`mobileMode`); mo `signin-staff` | A | – | mo |
| 29 | jx `SetPinScreen`, `SignInScreen` (+cases), `lib/auth.test` (incl. outcome unknown → `code:'network'`: fetch reject/abort, 200 without tokens, non-JSON); mo `pin-change` | B | – | mo |
| 30 | shell test `supabase/tests/migrations/02_app_role.test.sh`: reset to …03, insert profiles, apply M4 (backfill + 1 audit row; aborts on a non-fixture phone), then downs and ups again | A | – | – |
| 31 | fn `seed-fixtures` (changed, #5 below) | A | – | – |
| 32 | full 01 suite + pg `0005` (`demo` reserved) + `tv.spec` unchanged | A | existing smoke | all |
| 33 | fn `console-admin` (the PIN string is absent from responses, `idempotency_keys`, `audit_events` and the local functions log); pw `staff.spec` (PIN gone from the DOM after Done) | B | – | fn, pw |
| 34 | vt domain `phone.test` (`maskPhoneIN`); pw `staff.spec`/`people.spec` (raw HTML and RSC payload of lists contain no `90000\s?\d{5}`) | B | – | pw |
| UX-1 | mo `signin-staff`; jx `HomeScreen` | A | – | mo |
| UX-2 | **withdrawn** (R3) | – | – | – |
| UX-3, 24 | jx `routing` (AppState `active`; profile returns 0 rows → SignIn with notice; token refresh fails = unsolicited SIGNED_OUT → SignIn with notice, user Sign out → no notice); mo `access-changed` [Uncertain: data change mid-flow via `runScript` http to the local stack] | A/B | – | mo |
| UX-4, 6 | pw `console-shell` | A | – | pw |
| UX-5 | pw `console-shell`, **local only** (deactivates every active center, restores them in `finally`) | A | – | – |
| UX-7, 8 | pw `pin-change.spec`; jx `SetPinScreen`; server `weak_pin` copy via vt `error-copy` | B | – | pw |
| UX-9, 12, 21 | pw `centers.spec` | B | – | pw |
| UX-10, 11, 13, 14 | pw `staff.spec` (UX-14: double click → 1 audit row, checked with the service-role helper) | B | – | pw |
| UX-15–18 | pw `console-a11y.spec` (focus order and trap, Esc, 2 px focus ring computed style, live-region text, axe on every page and dialog); UX-16 web field errors ("!", `aria-describedby`, focus, one alert) also in pw `error-copy.spec` | A+B | axe on `/login?notice=…` | pw |
| UX-19 | jx (labels, reading order, `minHeight ≥ 48`) + **manual** TalkBack item on the release checklist | A+B | – | – |
| UX-20 | pw `offline.spec` (`context.setOffline`); jx `SetPinScreen` | B | – | pw |
| UX-22 | pw `people.spec` | B | – | pw |
| UX-23 | mo `staff-multi-center` (ephemeral only); jx `HomeScreen` (sort) | A | – | mo |
| UX-25 | vt `apps/web/lib/error-copy.test.ts` (every §10 code) + pw for reachable codes (`slug_taken`, `already_assigned`, `reason_required`, `weak_pin`, `center_inactive`) | B | – | pw |
| UX-27 (A-29/A-30) | vt `lib/auth-errors.test.ts` (`isDeadSession` table), `lib/proxy.test.ts` (transient → `/login`, no Set-Cookie; dead → notice + expiry), `lib/access.test.ts` (read errors / thrown / retryable Auth → `ACCESS_ERROR`; `requireConsoleAccess` throws `ConsoleUnavailableError`), `lib/access-changed-route.test.ts`, `lib/login-actions.test.ts` (`signIn` §10 `error` copy, no cookie; `switchCenter` `{ok:false}`). No pw (no fault injection on a PR or hosted stack); layout page (a) by reviewer read [Likely acceptable]; (b) in-shell page errors with B pages | A ((c) B) | – | – |
| UX-28 | vt `lib/stale-notice.test.ts` (CA: no-name copy, 0 `centers` reads; PA named / lookup error / non-uuid); pw `console-shell` (CA …0003 with a staff role at a throwaway center, cookie = it → exact no-name banner) | A | – | pw |
| A-33 | pg `0006_role_assignments` (`role_assignments_revoked_pair`: active row with `revoked_by` → 23514 on insert and update; revocation + actor delete guards) | A | – | – |
| FR-8 B (owner decision 2, step 33) | scripts `bootstrap-guard.test.ts` (node:test, no DB: missing `--phone`/`--name` → exit 1 + usage on stderr; non-local non-dev URL without a matching `--confirm-env=<ref>` → refused naming the ref and the flag; 0 network attempts, proven by the `__fixtures__/no-network.mjs` preload; no PIN-shaped output); `production-gate.test.sh` (+4: non-dev URL with or without `--confirm-env` → exit 2; local / dev → 0); fn `bootstrap-platform-admin` (**local only**: active PA …0004 → refused, nothing written; no active PA → GoTrue user, profile, `must_change_pin`, cost `BCRYPT_COST`, PA row, 1 `system` audit row without PIN/phone/name/hash, PIN on stdout exactly once; cleanup re-seeds …0004 and a final case checks it) | B | – | – |

### 2. Isolation matrix (AC-21) [Likely]
- **One table-driven file**, `0008_isolation_matrix.test.sql`. A prelude creates personas anon, M, S, CA, PA, T, CA\* and centers A, B (active, with staff) and C (inactive), all with `+91 90000 0xxxx` numbers. `pg_temp.as(persona)` sets the role and JWT claims. Each matrix row in §Isolation matrix is a `values` row `(object, op, persona, expected)` checked by `pg_temp.check_rows` (set equality) or `pg_temp.check_denied` (42501).
- **Coverage guard:** a catalog query fails if any `public` table with a `center_id` column lacks RLS or is missing from the matrix list. 03–08 cannot forget the matrix.
- **Template for 03–08:** add `0NNN_isolation_<feature>.test.sql` with the same prelude. For every new table, add SELECT per persona, INSERT/UPDATE/DELETE/TRUNCATE denied, and cross-center write = 0. The prelude lives in `supabase/tests/test-utils/isolation_prelude.sql`, loaded with `\ir` [Uncertain: `supabase test db` may run it as a test; proven in A]. **Fallback:** copy the prelude into each file, and `scripts/tests/isolation-prelude.test.sh` checks that the copies match.

### 3. Grants and EXECUTE (`0009_grants_02`, new; 0002/0004 untouched)
- `table_privs_are` for anon/authenticated/service_role on `centers`, `role_assignments`, `my_role_assignments`, `audit_events`, `idempotency_keys`, exactly per the M1/M2 tables.
- `column_privs_are` on `auth_pins` for authenticated: SELECT on `user_id` and `must_change_pin` only. `select pin_hash` → 42501.
- Every SECURITY DEFINER function in `public`: no EXECUTE for public, anon or authenticated, and service_role has EXECUTE.
- `private`: the functions executable by authenticated are **exactly** {`pin_change_pending`, `my_center_ids`, `is_platform_admin`, `has_center_role`, `visible_profile_ids`} (D-24). `user_*`, `idem_*` and `actor_gate` are service_role only. Trigger functions are not EXECUTE for public. anon has no USAGE on `private`.
- fn: `/rest/v1/rpc/my_center_ids` → 404 (schema not exposed).
- 0004 covers new public tables automatically [Certain: catalog query].

### 4. Existing tests whose expectations change: **owner approval at the spec gate**
| # | Test | Old → new | Weakening? |
|---|---|---|---|
| 1 | `0001_rls.test.sql` l.11 | inserts `app_role` → no `app_role` | No: the column is dropped |
| 2 | `0001` l.34 | `update … app_role` → 42501 becomes `update … display_name` → 42501 | No: same intent; the old form would give 42703 |
| 3 | `pin-login.test.ts` `makeUser` | inserts `app_role` → none (optional assignment) | No |
| 4 | `pin-login.test.ts` l.59–61 | `[{id, app_role:'member'}]` → `[{id}]`, **plus** `my_role_assignments` = [] | No, as long as the added assertion keeps the role check. Without it, the role check would be lost |
| 5 | `seed-fixtures.test.ts` | 3 users and roles → 5 users, 2 centers, AC-31 assignments, extras revoked, `must_change_pin=false` | No: stricter |
| 6 | `HomeScreen.test.tsx` (5 cases) | `profile.app_role` props → `displayName/mode/centers`; staff shows "E2E Center", not "No center assigned" | No: intended behaviour change |
| 7 | `signin-staff.yaml` | "No center assigned" → "E2E Center" | No: intended |
| 8 | `login.spec.ts` "admin signs in…" | "Console" + "Nothing here yet" → Staff landing content; `/console$` kept | No. **Risk:** §2 says `/console` → Staff. This must render at `/console` (no redirect), or `login.spec` and `cookie-flags.spec` (both `/console$`) would also need approval |
| 9 (A-45; **owner-approved 3 Dec**, `cfd0536`) | `0011_pin_gate.test.sql` l.2, 10, 46–47, 83–103, 113, 117, 122, 127, 143, 147, 175 | `complete_pin_change(uuid,text)` boolean → `complete_pin_change_checked(uuid,text,text)` text; helper passes the current hash as expected; `true`/`false` → `"ok"`/`"not_required"` | No: every case keeps its meaning; plan count 31 unchanged |
| 10 (A-46; owner OK requested, follows from decision 3) | `test-utils/isolation_prelude.psql` `as()`; `0001` l.30; `0011` l.177–181; `as()` after a reset in `0010`/`0012` | claims gain a live `session_id` (session row inserted once per persona; `as_new()` = new sign-in); `0011`: S's same claims read **nothing** after the change, a new session reads {A} | Not a weakening: the flip is the owner's decision 3 (stricter); other cases keep their meaning |

None is a weakening [Certain, read each]. `0001` l.32/43 (`select *` on `auth_pins` → 42501) stays as it is and is now **stronger** evidence for AC-35.

### 5. Fixtures and hygiene
- **Seeded (AC-31):** …0001–…0005, `E2E Center`/`e2e-center`, `E2E Center B`/`e2e-center-b`. Tests never remove fixture roles or reset fixture PINs. The only exceptions are local-only UX-5 and Maestro UX-23 (ephemeral stack, restored).
- **Per-test only, never seeded:** temporary-PIN users, deactivated-center admins, second roles. They use random `+91 90000 5xxxx` numbers (01 rule) and names `E2E Tmp <n>`. In A they are made by the service-role helper `apps/web/e2e/test-utils/admin-db.ts` (and the fn `test-utils/personas.ts`); in B, through the console where that is the behaviour under test.
- **Centers:** slug `e2e-tmp-<runId>-<n>`, name `E2E Tmp <runId> <n>`. They are deactivated at the end, never deleted, and no test asserts list counts. UX-9's literal "E2E Center Two" runs locally only; hosted uses the run-suffixed name, because names are unique forever.
- **Cleanup:** Deno deletes the users it created (01 pattern). A Playwright `globalTeardown` deletes `+91900005%` users from this run when a service key is present. `docs/test-data.md` (builder) adds …0004, …0005, both centers and the `e2e-tmp-` rule. No real names or phones; PINs are never logged (hosted traces stay off).

### 6. Hosted vs local
- **Local/PR only:** all pgTAP, the AC-30 shell test, `seed-fixtures`, UX-5, the mailpit and functions-log checks. **Hosted nightly** adds `pin-change.test.ts` and `console-admin.test.ts` to `regression.yml` (already in the spec). Its hosted run is the proof for `auth.sessions` deletion and for "no `Access-Control-Allow-Origin`" on hosted (A-36).
- **Per-IP budget (also on the PR stack: every call comes from one IP):** today `pin-login.test.ts` makes about 39 calls and Playwright about 6. 02 adds about 10 pin-login calls (fn) and about 15 (pw). Mitigations:
  - (a) `console-admin`/RLS tests get sessions from `supabase/tests/functions/test-utils/session.ts` (magic-link hash plus `verifyOtp`, the D-10 mechanism) with **0 pin-login calls**.
  - (b) A Playwright `auth.setup.ts` project signs in CA and PA once and reuses `storageState` (kept in `RUNNER_TEMP`, never uploaded). Only throwaway users sign in per test.
  - (c) A shared pacer `test-utils/ip-budget.ts` allows at most 40/min and bursts of at most 20 (under #11's 30). A 429 fails the test with the bucket name and is never retried into a pass.
  - (d) `regression.yml` waits 60 s between the fn and pw steps.

### 7. Characterization (before A/B changes)
| Code | Covered by | Gap → test written first |
|---|---|---|
| `pin-login` | `pin-login.test.ts` (ok, lock, burst, XFF, same 401, malformed) | none |
| web `signIn`/proxy | `login.spec` (admin, member, wrong PIN, redirect, sign-out), `cookie-flags` | staff rejected with no cookie; locked message → `login-characterization.spec.ts` |
| mobile `index.tsx` `loadProfile` | **none** | `routing.test.tsx` (outside `src/app`, because Expo Router treats `app/` files as routes): signed-out → SignIn, member → Member home, load error → LoadingScreen |
| mobile `auth.ts` | **none** | `lib/auth.test.ts`: 200/401/423/429 mapping |
| seed | `seed-fixtures`, `seed-guard` | none |
| `scrub.ts` | `scrub.test.ts` | new cases `tempPin`/`newPin`/`currentPin` |

### 8. Growth and CI time [Likely]
| Job | Added | Est. |
|---|---|---|
| unit (vt + jx) | 9 files | +20 s |
| db | 8 pg files + AC-30 shell | +1 min |
| functions | 3 new, 2 changed | +1.5 min (bcrypt, GoTrue, pacing) |
| web-e2e | 8 specs, about 45 tests | +3–4 min, the long pole |
| Maestro (labelled/nightly) | 3 flows | +4 min |
The jobs run in parallel, so PR wall time ≈ web-e2e. If it goes over 10 min, the proposal is 2 Playwright shards (a `ci.yml` change, which belongs to the architect). Shards are safe because mutating tests use throwaway data only.

**Needs another role:**
- **Builder/architect wiring (not test paths):** apps/web has no Vitest yet (add the `test` script and config); add a `db`-job step for `02_app_role.test.sh`; the `regression.yml` 60 s gap; nightly drift should diff `--schema public,private` (today `public` only, so D-24 drift would go unseen).
- **Architect:** the `role_assignments` before-update trigger rejects any change to `created_by` and to revoked rows. As a result, `on delete set null` for `created_by`/`revoked_by` raises when the actor's auth user is deleted, so throwaway-admin cleanup fails. pg `0006` will assert the decided behaviour.
- **Designer/architect:** UX-25 needs the §10 copy as one exported pure map (`errorCopy(code, ctx)`) so codes that cannot be reached end to end are testable. Copy is also missing for `same_as_temporary` and `cannot_remove_self`.

## Milestones
| Milestone | Contents | ACs | FRs |
|---|---|---|---|
| **A** (mergeable alone; all migrations) | M1–M4 + downs; `private` helpers, policies, view, grants (incl. the `auth_pins` column grant); audit + idempotency tables; admin SQL functions (pgTAP-testable); seed; web admission, active center, picker, console layout, `access_changed` notice; mobile mode (center names); domain `roles`/`slug`/`maskPhoneIN`/`suggestPin`; 01 test changes #1–#8 | 3, 4, 9, 11, 16 (DB), 18–25, 28, 30–32, 35; SQL-level proofs of 1, 2, 6–8, 10, 12, 17, 20 | 1 (schema), 2, 3, 4 (SQL), 5 (column, gate), 6, 7 (admission, mode), 8 (seed), 9 |
| **B** (no migrations) | `pin-login` change, `pin-change`, `console-admin`, `_shared/*`; Centers, Staff and person-detail screens; web + mobile PIN-change steps; `scrub.ts`; deploy/regression/config wiring; bootstrap script | 1, 2, 5–8, 10, 12–15, 17, 26, 27, 29, 33, 34 end-to-end; 11, 16 function/UI side | 1 (screens), 4 (function), 5 (functions), 7 (screens), 8 (bootstrap) |
Per intent: 03 does not start build until B merges; the schema lock stays with 02 until then.

## Proposed architecture changes
02 holds the architecture lock. **Not applied; needs approval.** Edits to `sdlc/product/architecture.md`:
1. **Core entities:** replace "Staff/RoleAssignment (center-scoped)" with "Center (slug = public QR/TV id, immutable, never reused; timezone; active; deactivate/reactivate, no delete) · RoleAssignment (user + `staff`\|`center_admin` + center, or `platform_admin` without center; soft-revoked; one active role per person per center) · AuditEvent (append-only; no PIN, phone or name) · IdempotencyKey (per actor)".
2. **Auth & permissions → Roles bullet:** "Roles (D-16) live in `role_assignments`, not the JWT. RLS helpers in schema `private` (`my_center_ids(roles)`, `is_platform_admin()`, `has_center_role()`, `visible_profile_ids()`) read them on every query, so a revoke or deactivation is immediate (D-20). Inactive centers grant nothing. Platform admins create and manage center admins; center admins (own center) and platform admins create and manage staff; center admins never manage center admins; nobody removes their own role. Accounts get a temporary PIN handed over in person."
3. **Auth & permissions, new bullet:** "Temporary PINs (D-21, D-28): `auth_pins.must_change_pin`. `pin-login` returns `pin_change_required` and no session; `pin-change` (same lockout) sets the PIN and mints the session. While a change is pending every RLS helper denies. Reset (by whoever may create the account) sets a new temporary PIN, clears the lockout, revokes refresh sessions. Temporary PINs are suggested client-side by `suggestPin()`, editable, validated by `isValidPin` server-side, shown once, never stored in clear, no expiry in R1."
4. **Cross-cutting → Database grants, append:** "Exceptions (D-24): RLS helpers in `private` (not exposed by the Data API) grant EXECUTE to `authenticated`; helpers taking an explicit user id are service_role only. `authenticated` may SELECT only `auth_pins(user_id, must_change_pin)`, under RLS. Policy template for center-scoped tables: `center_id in (select private.my_center_ids('{…}'))` [`or (select private.is_platform_admin())`], with an index on `center_id`."
5. **Cross-cutting, new bullet:** "Privileged writes: an Edge Function verifies the JWT and calls one service-role SQL function that does authZ, the mutation, exactly one audit row and idempotency in one transaction (D-22). Audit rows never hold PINs, hashes, phones or names; the DB enforces it (D-23). Console lists mask phones (`maskPhoneIN`); only the person detail view shows the full number (D-27, UI rule; RLS decides who may read it)."
6. **Stack → Backend:** "Edge Functions: `pin-login`, `pin-change` (public), `console-admin` (JWT)." **Stack → apps/web:** "Active center = `wp_active_center` cookie, a UI preference, never authZ." **Stack → apps/mobile:** "In 02 staff home lists assigned centers; an on-device active center arrives with 04/05 (D-29)."
7. **Environments & deploy table (correction):** the Supabase column currently says `wp-dev`/`wp-staging`/`wp-prod`, which are not project names. Replace with: dev `ywubiirafqprhipoihak` (free-tier account) · staging tbd (free-tier account) · prod tbd (Pulsebay Ai Pro org). Add under the table: "Sentry: one project per app, `wp-web` and `wp-mobile`, shared by all environments and split by the `environment` tag (`NEXT_PUBLIC_WP_ENV` / `EXPO_PUBLIC_WP_ENV`) [Certain: `apps/web/sentry.shared.ts`, `apps/mobile/src/lib/sentry.ts`]. `wp-*` names are Sentry projects, not Supabase projects."
8. **Decision log rows (02):**
   - D-20 Center-scoped role assignments read live by RLS helpers; no JWT role claims.
   - D-21 Forced PIN change via `pin-change`; no session for a temporary PIN.
   - D-22 Privileged writes = JWT-verifying Edge Function + service-role SQL function (authZ, mutation, audit, idempotency, one transaction).
   - D-23 Audit append-only by grants + trigger; no PIN or personal data (DB checks).
   - D-24 `private` RLS helpers and the `auth_pins(user_id, must_change_pin)` column grant: exceptions to the definer/grant rules.
   - D-25 Centers: deactivate/reactivate, no delete; slug immutable and never reused; deactivation suspends but does not revoke assignments; one active role per person per center; no self-removal.
   - D-27 Console phones masked in lists, full only on person detail (owner R1).
   - D-28 Temporary PIN: client-side `suggestPin()`, editable, shown once, no expiry (owner R4).
   - D-29 Android staff home lists center names; no mobile active center until 04/05 (owner R3).
   - **Not 02:** D-19 (pin-login per-IP limit) is recorded by the issue #5 PR and D-26 (single-flight + bcrypt cost 8 with rehash) by issue #11. If either number is taken differently at merge, 02 renumbers its own rows, not theirs.
9. Header: `Updated: <merge date> (02 merged)`.

## Risks & areas of concern
### Decisions for owner
1. ~~Center reactivation~~ **Resolved: yes** (Reconciliation R2; AC-2, `center.reactivate`).
2. **First platform admin on staging/prod (open, spec gate).** Default: `scripts/bootstrap-platform-admin.ts`, run once per environment by the owner with that environment's service key. It refuses if an active platform admin exists, creates the account with a temporary PIN (forced change) and writes one `actor_role='system'` audit row. **Resolved (spec gate default; built in step 33, D-31):** the owner runs it on staging/prod at release; the production-gate hook blocks Claude from running it against anything but local or dev (owner OK on the hook rule, 2 Dec); `--confirm-env=<ref>` is required for other targets and is not the owner's OK. It also refuses a phone that already has a profile (no attach). Rejected alternative: a dashboard SQL snippet (manual hash, no guard).
3. ~~Staff phone visibility~~ **Resolved:** masked in lists, full on the detail view (R1; AC-34; no schema change).
4. ~~Temporary PIN expiry~~ **Resolved: none in R1** (R4). Residual risk: an unused temporary PIN stays valid until used or reset.

### Reconciliation (orchestrator, 30 Nov; owner decisions 30 Nov ~21:00 IST)
| # | Topic | Designer | Architect | Resolution |
|---|---|---|---|---|
| R1 | Staff phone numbers in console | masked everywhere except add form | full for center admins | **Owner: masked in lists, full on the person's detail view.** DB read stays allowed (architect's RLS); masking is a UI rule (`maskPhoneIN`). |
| R2 | Center reactivation | no (not in intent) | yes | **Owner: yes**, platform admin only, reason required, audited `center.reactivated`. |
| R3 | Android multi-center staff | chooser + persisted choice | list names only | **Owner: list names only in 02**; chooser/`useActiveCenter` move to 04/05 when queue actions need an active center. |
| R4 | Temporary PIN | generated, editable, shown once | expiry: none | **Owner: generated (passes PIN rules), editable, shown once, no expiry in R1.** |
| R5 | Active-center cookie | `wp_center` | `wp_active_center`, path `/console`, never authZ | Architect's (interface owner). |
| R6 | Error codes | UX list (§10) | API list | API section is the source of truth; designer supplies copy for every API code (`already_assigned`, `center_inactive`, `weak_pin`, `not_required`, `account_conflict`, `reason_required`, …). |
| R7 | pin-change input | phone + temp PIN + new PIN | same | Agreed. |
| R8 | First platform admin per env; D-20..D-25 | — | bootstrap script; decisions | **Owner: default accepted at the spec gate** (`scripts/bootstrap-platform-admin.ts`, owner-run on staging/prod, hook-gated; D-31). |
| R9 | Old session after PIN reset | — | app reaches generic error + Sign out | Designer to specify a clearer "signed out, sign in again" state if cheap. |
| R10 | Platform admin opens a person from another center's detail page | auto `switchCenter` to that center first | active center is a UI preference (`wp_active_center`), never authZ | Orchestrator: designer's auto-switch is consistent with the architect's cookie semantics; no conflict. Architect may relax at plan review. |

**Applied in revision 2 (architect):** R1 → AC-34, API Reads; R2 → AC-2/4/5, M3, `center.deactivate`/`center.reactivate`; R3 → AC-28, API Mobile; R4 → AC-17/33, API Temporary PIN; R5 → AC-25; R6 → API Error codes; R7 → `pin-change`. **Open for the designer (UX §9/§10):** reason length is 3–200 in the DB and API (§9 says 3–500); add copy for `same_as_temporary` and `cannot_remove_self`; §10 says `center.set_active`, but the actions are now `center.deactivate`/`center.reactivate`.

### Technical risks
- **Reset vs in-flight sign-in / PIN change (A-45, supersedes A-44; fixed in 02, step 33b).** Closed by D-33: compare-and-swap on the verified hash in `complete_pin_change_checked` and a row-locked post-mint re-check (`pin_still_current`) in both functions; a completed change also deletes the user's sessions. Residuals: (1) cross-worker concurrent correct logins on a legacy cost-10 hash → one spurious 401 (retry works); (2) R-A45-3 closed by A-46/D-34 (tokens tied to live `auth.sessions` rows); new dependency: GoTrue's `session_id` claim and `auth.sessions` shape (fails closed if they change; hosted cases detect it); (3) two per-IP buckets → up to 2 × `IP_LIMIT` guesses/min per IP (accepted pilot risk, owner 3 Dec).
- **[Uncertain] `delete from auth.sessions`** from a `postgres`-owned definer function on hosted Supabase. Prove it in pgTAP and the hosted suite. Fallback (logged deviation): skip it; the AC-16 gate still denies old sessions all data.
- **GoTrue + SQL not atomic.** An orphan auth user makes the phone return `account_conflict`. Mitigation: compensating delete only when no `profiles` row committed (A-38/A-39), bounded re-read before declaring an orphan (A-40), error log line without personal data (A-41), runbook. Residual [Uncertain, accepted R1]: a connection dropped while the SQL still runs could let the probe precede the commit (A-39).
- **Issue #5 and #11 ordering.** Both merge before 02 B; 02 rebases and then (a) moves `clientIp()` into `_shared` as a pure move, (b) inserts the pending check after `pin_attempt` ok and before D-26's rehash, (c) reuses #11's single-flight helper and `BCRYPT_COST` in `pin-change` and `console-admin`. The hash regex accepts any cost. **If #5 or #11 needs a migration, it needs the schema lock, which 02 holds**: the owner sequences it into 02 A or releases the lock briefly [Likely none needed].
- **D-14/D-24 exceptions.** A later mis-grant could expose cross-user helpers or `pin_hash`. pgTAP asserts the exact EXECUTE set on `private`/definer functions and the exact column privileges on `auth_pins`.
- **`console-admin` without the platform `verify_jwt` gate (A-35).** Unauthenticated calls reach the function: a malformed token is refused by the pre-check without a network call; a well-formed junk token costs one GoTrue `/user` verification, which anyone can already call directly, so no amplification. Not rate limited before auth (no per-IP limit: callers share Vercel egress, D-19). Accepted.
- **No DELETE on centers:** test centers accumulate on dev. Tests use slug prefix `e2e-tmp-` and deactivate them; Playwright never asserts list counts.
- **Last center admin removed:** the center is managed by the platform admin only. Accepted.
- **Seed writes no audit rows; old dev APKs break after M4** until the EAS Update lands. Both are fixture-only and accepted.
- **Size:** A is large; the intent's day-6 checkpoint applies.

## Out of scope
Per intent: memberships, activation codes, member PIN set/reset, ledger (03) · QR and center confirmation, mobile active center/chooser (04/05) · TV data and Realtime, `anon` read of centers by slug (06) · audit read screen (07) · center config (08) · cross-center transfer · deleting accounts or centers · self-service PIN change while signed in · assigning `platform_admin` in the UI · editing center name, location or timezone · issues #5 and #11 · OTP · iOS.
