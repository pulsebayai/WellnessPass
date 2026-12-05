# Spec: Members and per-center credit wallet
Intent: ./intent.md · Status: approved (owner, 3 Dec 2026) · Date: 2026-12-03
Drafted by sdlc-architect (technical sections), sdlc-designer (UX flows & screens), sdlc-tester (Test strategy); merged by orchestrator.
Locks: 03 holds the schema and architecture locks (roadmap PR #32 merged 3 Dec). architecture.md edits below are applied by the architect after the spec gate.
Tags: [Certain] verified in code/docs · [Likely] standard behaviour, not yet proven here · [Uncertain] proven by a test in the step that builds it.
Patterns reused from 02 and not restated: function order (0)–(7) and A-11 stored/not-stored codes (02 spec M3), `idem_claim`/`idem_complete`/`idempotent_response`/`actor_gate`, `console-admin` envelope (auth pre-check, 120/min per actor, `request_hash` without `tempPin`, GoTrue create + compensation A-38..A-40), D-14/A-37 grant rules, D-30 explicit center, D-34 session gate, D-27 masking, 02 isolation-matrix harness (`isolation_prelude.psql`, coverage guard).

## User stories & acceptance criteria
**A** = migrations + console + `console-admin` (mergeable alone, holds every migration). **B** = Android wallet (no migration). Reasons: 3–200 chars after trim (02). UX-AC-* are the designer's.

**Memberships**
- **AC-1 Create member [A].** Given a center admin at active center A (or a platform admin, A active), when they submit name (2–80), a new phone, a temporary PIN passing `isValidPin` and consent = true, then one auth user, `profiles` (that name), `auth_pins` (`must_change_pin=true`) and one `center_memberships` row (status `active`, display name = the name, consent time/actor/role/notice version set) exist, and exactly one `member.created` audit row (no name, phone or PIN) whose `after` records the consent (`consent_confirmed:true`, `notice_version`) (O-7). Response `{ok, userId, membershipId, existingAccount:false}`.
- **AC-2 Attach existing account [A] (O-1).** Given the phone already has a profile (member elsewhere, staff, admin), when added at A, then a membership is created whose `display_name` is the typed name; `profiles.display_name`, PIN, `must_change_pin` and lockout are unchanged; the temporary PIN is discarded; response `existingAccount:true` and nothing about other centers; one `member.attached` row whose `after` records the consent (`consent_confirmed:true`, `notice_version`) (O-7).
- **AC-3 Consent [A] (O-7).** Given consent ≠ true, then `consent_required` and nothing is written (no GoTrue user, no row, no audit). The table cannot hold a membership without consent time, actor and notice version (NOT NULL; pgTAP).
- **AC-4 One membership per person per center [A].** A second add at the same center → 409 `already_member` with `membershipId`; nothing written. Unique `(user_id, center_id)`.
- **AC-5 Member create authZ [A].** Center admin: only at centers where they hold `center_admin` (active center), else `forbidden`. Platform admin: any center; inactive → `center_inactive`; unknown → `not_found`. Staff, members → `forbidden`. A forbidden call never creates a GoTrue user (pre-check `admin_check_member`).
- **AC-6 Edit name [A].** Allowed actors as AC-5 for the membership's center. Updates only `center_memberships.display_name` (no reason); same trimmed value → `no_change`; invalid → `invalid_name`. One `member.renamed` row whose before/after hold no name.
- **AC-7 Pause / resume [A] (O-5, D-17).** With a reason: `active→paused` / `paused→active`, `status_changed_at` set, one `membership_status_changes` row (with reason) and one `member.paused`/`member.resumed` audit row with reason. Already in that state → `no_change`. Missing reason → `reason_required` (both directions). Nothing else changes; credits untouched.
- **AC-8 Never deleted [A] (owner 3 Dec, D-38).** No role, `service_role` included, may DELETE, TRUNCATE or (except AC-6/AC-7 columns via definer functions) UPDATE memberships. Every FK into a membership or wallet row is `ON DELETE RESTRICT`, so deleting the auth account (or `profiles` row) of a person with any membership fails (23503) and nothing is removed; a direct DELETE on any of the five tables raises 42501 even for the owner.

**Ledger**
- **AC-9 Append-only [A].** UPDATE/DELETE/TRUNCATE on `credit_ledger`, `credit_ledger_notes`, `membership_status_changes` fail for anon, authenticated, service_role (no grant) and, by trigger, for the owner; no FK cascade reaches them (D-38). No client role and not `service_role` can INSERT any ledger row: writes happen only inside definer functions.
- **AC-10 Grant [A] (D-05, O-3).** Credits integer 1–100 and an order ID (trimmed, 1–64 chars, no control characters) on a membership (active **or paused**, O-5) → one `subscriptions` row + one `grant` entry (+notes) + one `credit.granted` row; response `{ok, entryId, subscriptionId, balance}`. Out-of-range/non-integer → `invalid_quantity`; bad order ID → `invalid_order_id`.
- **AC-11 Order ID uniqueness [A] (O-3).** Same order ID (case-insensitive, trimmed) at the same center among non-voided grants → 409 `order_id_taken` (+`orderId`), nothing written. Same ID at another center → ok. After the grant is voided, the ID can be recorded again.
- **AC-12 Opening balance [A] (O-4, O-5).** 1–200 credits with a reason on a membership (active **or paused**, O-5) → one `opening_balance` entry + `credit.opening_balance` row. A live (non-voided) opening balance already exists → 409 `opening_balance_exists`. After it is voided, a new one is allowed.
- **AC-13 Void [A] (O-4).** Voiding a live `grant`/`opening_balance` with a reason writes one `grant_void`/`opening_balance_void` entry of exactly −quantity referencing it (the original row is untouched; a voided grant's subscription gets `voided_at`), and one `credit.voided` row. Second void → `already_voided`; other types → `not_voidable`; balance would go below 0 → 409 `would_go_negative` (+`balance`); no partial voids. In 03 no API path can make a void go negative (only positive entries and whole voids exist), so `would_go_negative` is proven at SQL level only: pgTAP, as owner inside a rolled-back test, disables `credit_ledger_reserved_types`, inserts a `debit`, then calls `admin_void_entry` (owner cut: no UI pre-check).
- **AC-14 Non-negative under concurrency [A].** For any interleaving of concurrent grants/voids/opening balances on one membership, the final SUM equals the sum of committed entries and is never < 0 at any commit; two concurrent voids of one entry → one succeeds, one `already_voided` (Deno concurrency test + pgTAP trigger test).
- **AC-15 DB backstop [A] (trimmed, owner 3 Dec).** A direct owner INSERT that would make the balance negative, insert `debit`/`refund` (reserved for 04/05), void anything other than one whole live entry of the matching type and membership exactly once, or add a second live opening balance is rejected by trigger or unique index (pgTAP). Grant↔subscription match and notes presence are enforced by the functions only (not needed for balance correctness).
- **AC-16 Idempotent writes [A].** Same key + same request 5× (sequential and concurrent) → 1 entry, ≤1 subscription, 1 audit row, identical responses; same key + different request → `idempotency_conflict` (02 AC-12 extended to every 03 action).
- **AC-17 Audit [A].** Every successful 03 write produces exactly one audit row in its transaction; every ledger row written through the functions has exactly one audit row with `object_id = entry id` (pgTAP/Deno and fixture seed; the volume seed writes audit rows itself, so AC-17 on volume data proves nothing and is not checked there); no audit row holds a name, phone, PIN or hash (D-23 checks unchanged).
- **AC-18 Self-target [A] (owner 3 Dec, D-41).** An admin calling any membership-addressed write (grant, opening balance, void, pause, resume, rename) on their **own** membership → `forbidden`, nothing written. Self-attach is allowed (owner 4 Dec): adding one's own phone as a member at A is not refused; D-41 covers writes to an existing membership only, so another admin must still grant credits.
- **AC-19 Inactive center [A].** Any 03 write at an inactive center: platform admin → `center_inactive`; center admin → `forbidden` (their role grants nothing, 02 AC-4). Reads by admins follow 02 (platform admin sees, center admin does not).

**Reads and isolation**
- **AC-20 Matrix [A].** The isolation matrix below holds; the 0008 coverage guard lists every new table with `center_id`.
- **AC-21 Member-safe reads [A].** A member reads only their own memberships at **active** centers, their balance and their ledger at those centers through `my_memberships` and `ledger_history`; they can read no `reason`, no actor id/role, no subscriptions, no status-change rows, no notes (0 rows or 42501). A membership at an inactive center is invisible to its member until reactivation; nothing is lost (D-40).
- **AC-22 O-1 isolation [A].** A center admin at B reads none of: `profiles` of a member who holds no role at B, memberships/ledger/subscriptions at A, the person's name at A. Attaching reveals only `existingAccount:true`.
- **AC-23 Grants [A].** D-14 + A-37 on every new object; new definer functions EXECUTE service_role only; `private` EXECUTE for `authenticated` is exactly 02's five helpers + `my_member_center_ids`, `can_reset_pin` (intentional 0009 change).
- **AC-24 Roster [A].** `member_roster` returns, for the viewer's centers only, display name, phone (masked by the page), status, pending-PIN flag (via `auth_pins` policy), balance = SUM, live-opening-balance flag, added date. Search: name contains (≥ 2 chars) or phone **suffix** (≥ 4 digits); 50 rows per page; server-side under RLS; no unmasked phone in the list payload.
- **AC-25 Balance = SUM [A+B].** For every fixture membership and every membership written in tests, `member_roster.balance` = `my_memberships.balance` = SUM(`credit_ledger.quantity`) = the sum of the write responses' deltas (pgTAP, Deno). Not re-checked on volume (same views, same SQL).

**PIN reset (O-2)**
- **AC-26 Member reset [A].** A center admin at A may reset the PIN of a person who has a membership (active or paused; owner 3 Dec) at A and **no active `staff`/`center_admin`/`platform_admin` role anywhere**. A person with an active role is governed by 02 AC-17 unchanged. A platform admin may reset anyone with a membership or active center role at the given center except a platform admin. Effect and audit as 02 AC-17. `can_reset_pin(user, center)` returns exactly what `admin_reset_pin` would allow, for the caller.

**Mobile [B]**
- **AC-27 Wallet.** A member with memberships at A and B sees the selected center's name, balance, status and first 20 history rows; switching shows B's values only (PRD §13.5); the choice persists per user on the device (`wp_member_center:<userId>`, SecureStore) and is never sent to the server. A stale stored id falls back to the first membership by name.
- **AC-28 Member view.** Staff/center admins with ≥ 1 readable membership get a "Member view"; staff mode stays the default on every launch (02 Q2). **03-B ships by EAS Update only:** `expo.version` in `app.json` is unchanged (runtime policy `appVersion` [Certain], so existing APKs accept the update) and the Expo native fingerprint (`npx expo-updates fingerprint:generate --platform android`) equals the one recorded at the 02 release. The tester's snapshot check (native dependencies + `app.json` plugins = `__fixtures__/mobile-native-02.json`) is an acceptable fallback if the fingerprint CLI is unavailable in CI; the fingerprint is preferred because it also covers config fields, autolinked transitive native modules and patches [Likely].

**Seeds and regression**
- **AC-29 Fixtures [A].** Seed twice → same state, and the second run writes no ledger row: …0001 E2E Member (read-only two-center fixture): membership @E2E Center (opening balance 10) and @E2E Center B (grant 5, order `E2E-FIX-B-0001`); …0002 E2E Staff gains a membership @E2E Center (opening balance 3) for Member view (intentional change). Written through the real SQL functions (audit rows exist). **Tests never write to fixture wallets** (all writes use throwaway members). Drift detection is a pure function `planFixtureWallet(entries, target): {action:'write'} | {action:'none'} | {action:'drift', membershipId}` in `scripts/fixture-wallets.ts`; it compares only **live** entries (neither a void nor voided; a void pair is ignored): no live entries → `write` (a voided target is re-entered by the seed); live entries exactly equal to the target → `none`; anything else → `drift`. The order ID is compared exactly (case-sensitive) with the stored `order_ref` (stored as typed; uniqueness is case-insensitive, AC-11), so a case-variant live grant counts as drift (the safer outcome; erratum, 4 Dec). The seed exits 4 on `drift` with the membership id only; repair = a compensating void through the real functions, then re-seed (erratum, owner 3 Dec). Testable without touching a fixture wallet: unit tests feed in-memory entries (empty → write, voided target alone (no live entries) → write, live = target → none, target + a void pair → none, any other live set → drift); `seed-fixtures.test.ts` only reads (balances 10/5/3, no new rows after a re-run).
- **AC-30 Volume + timing [A].** Nightly (b) on dev: ≥ 50k ledger rows, ≥ 2k members, 2 centers; DB execution p95 ≤ 50 ms for T1–T5 (gate), HTTP round trips reported, `console-admin` `ledger.grant` p95 ≤ 1.5 s (gate); result in `test-results/timing.txt`. `DEV_DB_URL` passes `scripts/assert-dev-db-url.sh` before any connection (NFR → Security); any other target → exit 3, nothing sent.
- **AC-32 Onboarding stopwatch [A] (manual, intent metric 7).** On staging, in the R1 manual checklist: an admin creates a member and records a grant in ≤ 2 min (stopwatch), then the member signs in on a real Android phone, sets a PIN and sees the right balance at the right center. Evidence in `sdlc/releases/R1/`.
- **AC-31 No regression [A+B].** All 01/02 tests pass except the intentional changes listed under Existing code.

### Isolation matrix (AC-20; pgTAP, users created in-test)
Personas: anon · M member@A · MAB member@A+B · M2 other member@A · S staff@A · SM staff@A + member@A · CA center_admin@A · CB center_admin@B · PA · T member@A with pending PIN · MC member@C (C inactive).

| Object / op | anon | M | MAB | M2 | S | SM | CA | CB | PA | T | MC |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `center_memberships` SELECT | 42501 | own@A | own@A,B | own | 0 | own@A | all@A | all@B | all | 0 | 0 |
| `credit_ledger`, `ledger_history` SELECT | 42501 | own@A | own@A,B | own | 0 | own@A | all@A | all@B | all | 0 | 0 |
| `my_memberships` SELECT (filters `user_id = auth.uid()`) | 42501 | own@A | own@A,B | own | 0 | own@A | 0 | 0 | 0 | 0 | 0 |
| `subscriptions`, `credit_ledger_notes`, `membership_status_changes` SELECT | 42501 | 0 | 0 | 0 | 0 | 0 | all@A | all@B | all | 0 | 0 |
| `member_roster` SELECT | 42501 | own row | own rows | own row | 0 | own row | all@A | all@B | all | 0 | 0 |
| `centers` SELECT (02 + member branch) | 42501 | A | A, B | A | A | A | A | B | A, B, C | 0 | 0 |
| `profiles` of M | 42501 | own | — | 0 | 0 | 0 | **0** (O-1) | 0 | **0** | — | — |
| `auth_pins (user_id, must_change_pin)` of M | 42501 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 0 |
| INSERT/UPDATE/DELETE/TRUNCATE any 03 table | 42501 for every persona incl. service_role (writes only in definer functions) |
| EXECUTE new `public.admin_*`, `private.reset_pin_decision` | no for every client persona |

`member_roster` rows for members are their own membership row (harmless columns: no reason; consent actor is a bare uuid, see D-36). Platform admin reads no member `profiles` (they read names from memberships), keeping one rule for every admin [Likely acceptable; PA could read profiles of role holders only, as in 02].

## Functional requirements
- FR-1 Center memberships: person × center, status `active|paused`, per-membership display name, phone copy, consent record. Create/attach, rename, pause/resume via `console-admin` (A).
- FR-2 Append-only ledger per membership with entry types `grant`, `grant_void`, `opening_balance`, `opening_balance_void` written in 03 and `debit`, `refund` reserved (04/05). Balance = SUM; no stored balance (A).
- FR-3 External subscription record (order ID, credits, source `external`) with one grant entry; void by compensating entry (A).
- FR-4 Admin-only context: ledger reasons/actors in `credit_ledger_notes`, pause/resume reasons in `membership_status_changes` (A).
- FR-5 Console: Members nav, roster with search, member detail with history, dialogs per UX §4–§8 (A).
- FR-6 Member PIN reset per O-2; `can_reset_pin` helper for the console (A).
- FR-7 Android wallet, center switcher, Member view (B).
- FR-8 Fixture seed extension (A); volume seed + nightly timing check (A).
- FR-9 Domain (`packages/domain`, pure): `credits.ts` (`GRANT_MAX=100`, `OPENING_BALANCE_MAX=200`, `isValidQuantity(n, kind:'grant'|'opening_balance')`, `normalizeOrderId(s): string|null` (trim; 1–64; no `[\u0000-\u001f\u007f]`; rejects `\+91[6-9]\d{9}` and `\$2[aby]\$`), `LEDGER_ENTRY_TYPES`, `balanceOf(entries: {quantity:number}[])`); `members.ts` (`PRIVACY_NOTICE_VERSION = 'r1-draft'`, `memberSearch(q): {kind:'all'} | {kind:'name', q} | {kind:'phone', digits} | {kind:'short'}`: trim; empty → `{kind:'all'}` (list all). If q contains only digits, spaces and `+`: remove spaces and `+`; 12 digits starting `91` → drop the `91`; 11 digits starting `0` → drop the `0`; then 4–10 digits → `{kind:'phone', digits}`, fewer than 4 → `{kind:'short'}`, more than 10 → `{kind:'phone', digits}` (no match; the no-results card shows). Otherwise ≥ 2 characters → `{kind:'name', q}`, else `{kind:'short'}` (erratum, owner 3 Dec)); `ledgerCopy.ts` (`ledgerEntryLabel(type, audience)`, `formatCreditChange(n)`, `shakesLeftText(n)`, copy from UX §0); `errorCopy.ts` gains the 03 codes (UX §11). `scripts/sync-domain.sh` also copies `credits.ts` and `members.ts` to `_shared` (both dependency-free).

## Non-functional requirements
- **Performance (confirms intent #5 with one revision).** Volume: ≥ 50k ledger rows, ≥ 2k members, 2 centers, one heavy wallet (300 entries). Targets on hosted dev:
  - T1 member: `my_memberships` + first 20 `ledger_history` rows of the heavy wallet; T2 roster default page (50, by name); T3 roster name search; T4 roster phone-suffix search; T5 member detail (`member_roster` by id + 50 history rows + notes for them).
  - **Gate = DB execution time p95 ≤ 50 ms per query** (EXPLAIN ANALYZE as `authenticated` with a real session's claims). Revision: the intent's "≤ 300 ms server time" cannot be isolated from the GitHub runner (US) → Mumbai network; 50 ms DB time keeps > 200 ms headroom for PostgREST + Vercel inside the 300 ms budget [Likely]. HTTP round trips are reported, not gated.
  - T6 `console-admin` `ledger.grant`: p95 ≤ 1.5 s measured at the runner with the function pinned to ap-south-1 (`x-region`) (D-43 amended; 20 calls; no bcrypt in this path).
  - Expected plans: SUM per membership by `credit_ledger_membership_time` (index-only on `(membership_id) include (quantity)`); roster read in order from `center_memberships_center_name`, so the per-row subqueries run only for the rows the LIMIT returns. **Corrected by T2 (dev regression 47495417676, db p95 60.0 ms > 50):** the M1 `has_live_opening_balance` `EXISTS` did not run per row on the default page. With about 1,400 estimated rows the planner hashed it: a seq scan of every `credit_ledger` row the caller can read (RLS per row) plus an anti-join of all voids, once per query whatever the LIMIT, growing with the total ledger [Certain; local repro 11–17 ms]. M3 `20261205000001_member_roster_page_bound` replaces it with a scalar `LIMIT 1` probe, which is never hashed: 51 per-row index probes, local p95 2.3–3.5 ms (plan.md "Fix after A merge: AC-30 timing"). The balance SUM was already per row (51 loops), as a bitmap heap scan because of the RLS filter, not index-only [Certain]. The intent's fallback "add A-24's `role_assignments (center_id)` index" is moot: `role_assignments_center_active` already exists [Certain].
  - Wallet write cost: one `FOR UPDATE` on the membership + one SUM (~25 rows typical) per ledger insert.
- **Concurrency.** Every ledger writer locks the membership row `FOR UPDATE` before reading the balance; the insert trigger takes the same lock (no-op when already held), so even a writer that forgets it is serialised. Lock order everywhere: idempotency key → membership → subscription (void of a grant). 04's debit must use the same order (D-35).
- **Security.** All writes via `console-admin` → one definer function (D-22); no table write grant to any client role or `service_role`. Members read through RLS + security-invoker views; reasons/actors are in tables members cannot read. Every own-row policy carries `not (select private.pin_change_pending())` (D-34). New definer helpers `search_path=''`, qualified names. **`DEV_DB_URL` guard:** `scripts/assert-dev-db-url.sh <url>` (new; builder) accepts only `postgres[ql]://postgres.<ref>:…@<region>.pooler.supabase.com:5432/postgres` (session pooler; ref from the user name), `postgres[ql]://postgres:…@db.<ref>.supabase.co:5432/postgres` (ref from the host) or a local stack (`127.0.0.1`/`localhost`); host suffix anchored; exactly one host, no query string; the parsed 20-char ref must equal the dev ref hard-coded in `assert-dev-db-url.sh` itself (it does not inherit `SAFE_REFS` or any other allow-list), so anything but dev or local exits 3 before a connection is opened. `SUPABASE_URL` (used for the GoTrue admin API) is checked with `scripts/assert-dev-ref.sh`, and its ref must equal the DB URL's ref (local: both local), else exit 3. It never prints the URL (it holds the password). `seed-volume.ts` and `volume-timing.test.sh` call it first.
- **Privacy.** Member phone readable by: the member (own profile), center admins of a center where they are a member (from `center_memberships.phone_e164`), platform admins. Lists mask (D-27); full number only on member detail. Center admins never read member profiles (O-1). Audit rows hold no name or phone; the only free text they gain is the order ID, checked against the A-13 pattern. Order IDs are not personal data [Likely].
- **Accessibility hooks.** API returns raw integers and entry types; domain `ledgerCopy` gives text + sign; `balance` always present in write responses so dialogs can announce "Balance after". Status is text + icon (designer).
- **Reliability.** GoTrue create + SQL as 02 (compensation unchanged, shared code path).

## Data model changes
Postgres 17 [Certain]. Two migrations, both Milestone A (03 holds the schema lock since PR #32 merged). File names fixed; the builder may only bump the date prefix so they sort after `20261203000001`:
- **M1 `20261204000001_memberships_ledger.sql`** – types, tables, triggers, indexes, RLS, policies, views, grants, helper functions, audit constraint.
- **M2 `20261204000002_member_functions.sql`** – SQL functions (7 new `admin_*` + `admin_reset_pin` replacement).
Each with `supabase/migrations/down/<name>.down.sql`. **No sequences are created** (uuid keys), so A-37 has nothing to revoke; pgTAP 0013's generic check still runs.

### M1 tables
```sql
create type public.membership_status as enum ('active', 'paused');
create type public.ledger_entry_type as enum
  ('grant', 'grant_void', 'opening_balance', 'opening_balance_void', 'debit', 'refund');  -- debit/refund: 04/05
grant usage on type public.membership_status, public.ledger_entry_type to authenticated, service_role;

-- O-1: the membership carries its own name and a copy of the phone, kept in step by the composite FK.
alter table public.profiles add constraint profiles_id_phone_key unique (id, phone_e164);

create table public.center_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  center_id uuid not null references public.centers (id) on delete restrict,
  phone_e164 text not null,
  display_name text not null check (char_length(btrim(display_name)) between 2 and 80 and display_name = btrim(display_name)),
  status public.membership_status not null default 'active',
  status_changed_at timestamptz,
  consent_confirmed_at timestamptz not null,
  consent_confirmed_by uuid not null,                 -- actor; no FK (history outlives accounts, as audit)
  consent_actor_role text not null check (consent_actor_role in ('platform_admin','center_admin','system')),
  consent_notice_version text not null check (consent_notice_version ~ '^[a-z0-9][a-z0-9.-]{0,31}$'),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint center_memberships_one_per_center unique (user_id, center_id),
  constraint center_memberships_ident unique (id, user_id, center_id),
  constraint center_memberships_profile_fk foreign key (user_id, phone_e164)
    references public.profiles (id, phone_e164) on delete restrict on update cascade,
  constraint center_memberships_status_time check (status = 'active' or status_changed_at is not null)
);
create index center_memberships_center_name on public.center_memberships (center_id, display_name, id);
create index center_memberships_user on public.center_memberships (user_id);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  source text not null default 'external' check (source = 'external'),
  order_ref text not null check (char_length(order_ref) between 1 and 64 and order_ref = btrim(order_ref)
                                 and order_ref !~ '[[:cntrl:]]'),
  order_ref_key text generated always as (lower(order_ref)) stored,
  credits integer not null check (credits between 1 and 100),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  voided_at timestamptz, voided_by uuid,
  constraint subscriptions_void_pair check ((voided_at is null) = (voided_by is null)),
  constraint subscriptions_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict
);
create unique index subscriptions_order_live on public.subscriptions (center_id, order_ref_key) where voided_at is null;
create index subscriptions_membership on public.subscriptions (membership_id);
create index subscriptions_center on public.subscriptions (center_id);

create table public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  entry_type public.ledger_entry_type not null,
  quantity integer not null check (quantity <> 0),
  subscription_id uuid references public.subscriptions (id) on delete restrict,
  voids_entry_id uuid references public.credit_ledger (id) on delete restrict,
  order_ref text,                                       -- copy of the subscription's order ID on grant rows only
  created_at timestamptz not null default now(),
  constraint credit_ledger_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict,
  constraint credit_ledger_ident unique (id, user_id, center_id),
  constraint credit_ledger_shape check (case entry_type
    when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null
    when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null
    when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null
    when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null
    when 'debit' then quantity < 0
    when 'refund' then quantity > 0 end)
);
create unique index credit_ledger_void_once on public.credit_ledger (voids_entry_id) where voids_entry_id is not null;
create unique index credit_ledger_one_grant_per_subscription on public.credit_ledger (subscription_id) where entry_type = 'grant';
create index credit_ledger_membership_time on public.credit_ledger (membership_id, created_at desc, id desc) include (quantity);
create index credit_ledger_center_time on public.credit_ledger (center_id, created_at desc);
create index credit_ledger_user on public.credit_ledger (user_id);

-- Admin-only context of each entry (D-36): members read the ledger, never this.
create table public.credit_ledger_notes (
  entry_id uuid primary key,
  user_id uuid not null, center_id uuid not null,
  reason text check (reason is null or char_length(btrim(reason)) between 3 and 200),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('platform_admin','center_admin','staff','system')),
  request_id uuid,
  constraint credit_ledger_notes_entry_fk foreign key (entry_id, user_id, center_id)
    references public.credit_ledger (id, user_id, center_id) on delete restrict
);
create index credit_ledger_notes_center on public.credit_ledger_notes (center_id);

create table public.membership_status_changes (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  status public.membership_status not null,
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('platform_admin','center_admin')),
  created_at timestamptz not null default now(),
  request_id uuid,
  constraint membership_status_changes_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict
);
create index membership_status_changes_membership on public.membership_status_changes (membership_id, created_at desc);
create index membership_status_changes_center on public.membership_status_changes (center_id);
```
Never deleted (D-38): every FK above is `on delete restrict`; `profiles.id → auth.users` stays `on delete cascade` (01), so deleting the auth user of anyone with a membership fails at the membership FK and the whole delete rolls back [Likely; pgTAP 0018 proves]. `center_memberships.phone_e164` keeps `on update cascade` (D-37).
Why no stored balance (decision, D-35): SUM over ~25 rows per membership (300 worst case) on a covering index is sub-millisecond; a stored balance would need its own trigger, a second source of truth and a reconciliation check, and buys nothing at R1 volume. Revisit only if T1–T5 fail on volume.

### M1 triggers (all `language plpgsql security invoker set search_path = ''`, EXECUTE revoked from public, anon, authenticated)
| Function | Trigger | Rule |
|---|---|---|
| `private.history_immutable()` | `BEFORE DELETE FOR EACH ROW` and `BEFORE TRUNCATE FOR EACH STATEMENT` on all five tables; `BEFORE UPDATE FOR EACH ROW` on `credit_ledger`, `credit_ledger_notes`, `membership_status_changes` | always raise `'<tg_table_name> is append-only'` (42501). No exception: no FK cascade reaches these tables (D-38). |
| `private.center_memberships_before_update()` | `BEFORE UPDATE FOR EACH ROW` | `(id, user_id, center_id, created_at, created_by, consent_*)` changed → 42501 `'center_memberships: only name, status and phone (cascade) may change'`; `phone_e164` may change only to the value now in `profiles` for `user_id` (the cascade); sets `updated_at = now()`. |
| `private.subscriptions_before_update()` | `BEFORE UPDATE FOR EACH ROW` | only `voided_at`/`voided_by` may change, only from null to non-null; else 42501. |
| `private.credit_ledger_reserved_types()` | trigger `credit_ledger_reserved_types` `BEFORE INSERT FOR EACH ROW` on `credit_ledger` | `entry_type in ('debit','refund')` → raise `'credit_ledger: entry type reserved'` (22023). Separate trigger so 04/05 drop it (and pgTAP may disable it inside a rolled-back test, AC-13) without touching the balance rules. |
| `private.credit_ledger_before_insert()` | trigger `credit_ledger_before_insert` `BEFORE INSERT FOR EACH ROW` on `credit_ledger` | (1) `select … from center_memberships where id = new.membership_id for update`. (2) void types: the referenced entry exists with the same `membership_id`, type `grant` for `grant_void` / `opening_balance` for `opening_balance_void`, and `new.quantity = -ref.quantity`; else 23514 `'credit_ledger: invalid void'` (once: unique index `credit_ledger_void_once`). (3) `opening_balance`: a live one exists (an `opening_balance` row with no row voiding it) → 23505 `'credit_ledger: opening_balance_exists'`. (4) `coalesce(sum(quantity),0) + new.quantity < 0` over the membership → 23514 `'credit_ledger: would_go_negative'`. (5) `new.created_at := now()`. Owner cut: no grant↔subscription match and no deferred notes trigger; both are written by the same function in one statement sequence, and neither affects the balance. |

Trigger names (N2, pinned): `<table>_append_only` (row-level `history_immutable`: BEFORE DELETE on all five tables, BEFORE UPDATE OR DELETE on `credit_ledger`, `credit_ledger_notes`, `membership_status_changes`), `<table>_no_truncate` (statement-level BEFORE TRUNCATE, all five), `<table>_before_update` (`center_memberships`, `subscriptions`), plus `credit_ledger_reserved_types` and `credit_ledger_before_insert` above.

### M1 RLS, helpers, policies, views
RLS enabled on all five tables before any grant (A-1 pattern). New helpers (`language sql stable security definer set search_path = ''`, owner postgres; D-24 exception extended):
| Function | Returns | Semantics | EXECUTE |
|---|---|---|---|
| `private.my_member_center_ids()` | setof uuid | `center_id` of the caller's memberships whose center `is_active`, only when `(select private.session_live())` and `not private.user_pin_pending(auth.uid())` | authenticated, service_role |
| `private.reset_pin_decision(p_actor uuid, p_user uuid, p_center uuid)` (plpgsql) | text `ok`\|`forbidden`\|`not_found` | O-2 rule, below; reads tables directly (not the `user_*` helpers) | service_role |
| `private.can_reset_pin(p_user uuid, p_center uuid)` | boolean | `session_live()` and not pending and `coalesce(reset_pin_decision(auth.uid(), p_user, p_center) = 'ok', false)` (null decision → false) | authenticated, service_role |

`reset_pin_decision`: actor gate (`private.actor_gate(p_actor)`) not `platform_admin`/`center_admin` → `forbidden`; center admin and `p_center` null or not in `user_center_ids(p_actor,'{center_admin}')` → `forbidden` (fail-closed); `p_user = p_actor` → `forbidden`; `v_role` = target has active non-platform role at `p_center`; `v_member` = target has a membership at `p_center` (any status); neither → `not_found`; target has active `platform_admin` → `forbidden`; actor center admin: `v_role` → `forbidden` if target holds active `center_admin` anywhere (02 rule); else (member only) → `forbidden` if target holds any active `staff`/`center_admin` role anywhere (O-2); → `ok`.

Policies (all `for select to authenticated`; no write policies):
| Table | Policy | USING |
|---|---|---|
| `center_memberships`, `credit_ledger` | `<t>_select` | `(user_id = (select auth.uid()) and not (select private.pin_change_pending()) and center_id in (select private.my_member_center_ids())) or (select private.is_platform_admin()) or center_id in (select private.my_center_ids('{center_admin}'))` |
| `subscriptions`, `credit_ledger_notes`, `membership_status_changes` | `<t>_select` | `(select private.is_platform_admin()) or center_id in (select private.my_center_ids('{center_admin}'))` |
| `centers` | new `centers_select_member` | `id in (select private.my_member_center_ids())` (helper avoids centers↔memberships policy recursion) |
| `auth_pins` | new `auth_pins_select_members` | `user_id in (select m.user_id from public.center_memberships m where (select private.is_platform_admin()) or m.center_id in (select private.my_center_ids('{center_admin}')))` |
`profiles` policies unchanged (O-1).

Views (`with (security_invoker = true)`; base RLS applies):
- `public.member_roster`: `m.id, m.center_id, m.user_id, m.display_name, m.phone_e164, m.status, m.status_changed_at, m.created_at, m.consent_confirmed_at, m.consent_confirmed_by, m.consent_actor_role, m.consent_notice_version, (select coalesce(sum(e.quantity),0) from credit_ledger e where e.membership_id = m.id)::int as balance, exists(select 1 from credit_ledger o where o.membership_id = m.id and o.entry_type = 'opening_balance' and not exists (select 1 from credit_ledger v where v.voids_entry_id = o.id)) as has_live_opening_balance` from `center_memberships m`.
- `public.my_memberships`: `m.id as membership_id, m.center_id, c.name as center_name, c.slug as center_slug, c.location as center_location, m.status, balance (as above)` from `center_memberships m join centers c on c.id = m.center_id` where `m.user_id = (select auth.uid())`.
- `public.ledger_history`: `e.id, e.membership_id, e.user_id, e.center_id, e.entry_type, e.quantity, e.order_ref, e.voids_entry_id, v.id as voided_by_entry_id, v.created_at as voided_at, e.created_at` from `credit_ledger e left join credit_ledger v on v.voids_entry_id = e.id`. **No reason, no actor** (members); the console adds notes by `entry_id`.
- `public.member_reset_permission`: `m.id as membership_id, private.can_reset_pin(m.user_id, m.center_id) as can_reset_pin` from `center_memberships m` (base RLS limits rows to the viewer's centers and own rows; for an own row the helper returns false because self-reset is forbidden). Query by id only (Risk 11).

### M1 grants (D-14: "revoke all" includes TRUNCATE, TRIGGER, REFERENCES)
| Object | anon | authenticated | service_role |
|---|---|---|---|
| the five tables | revoke all | revoke all; grant SELECT | revoke all; grant SELECT |
| `member_roster`, `my_memberships`, `ledger_history`, `member_reset_permission` | revoke all | revoke all; grant SELECT | revoke all; grant SELECT |
| types | — | USAGE | USAGE |
| trigger functions | revoke EXECUTE from public | — | — |
| helpers | per table above (revoke from public, anon, authenticated first) | | |
No INSERT/UPDATE grant to `service_role`: every write runs inside M2 definer functions (owner postgres). Seeds call those functions (fixtures) or run as the owner via psql (volume).

### M1 audit constraint
`alter table public.audit_events drop constraint audit_reason_required, add constraint audit_reason_required check (action not in ('center.deactivated','center.reactivated','role.removed','account.pin_reset','member.paused','member.resumed','credit.opening_balance','credit.voided') or reason is not null);` (existing rows satisfy it; no row is updated, so the append-only trigger is not involved) [Likely].

### M2 functions
Every function: `language plpgsql security definer set search_path = ''`, `revoke execute … from public, anon, authenticated; grant execute … to service_role`, 02 order (0)–(7), signature prefix `(p_actor uuid, p_request_id uuid, p_request_hash text, …)`, returns jsonb. `c_unsafe` = the A-13 pattern `'\+91[6-9][0-9]{9}|\$2[aby]\$'`.

**Membership-addressed writes (grant, opening balance, void, status, rename) share step (3):** null id → `invalid_request`; read the membership (for void: the entry, then its membership) **without lock** (center and user never change) → `not_found`; actor center admin and `center_id` not in `user_center_ids(p_actor,'{center_admin}')` → `forbidden`; platform admin and center inactive → `center_inactive`; `membership.user_id = p_actor` → `forbidden` (AC-18); then input validation. At (5): `select … from center_memberships where id = … for update`, re-read `centers.is_active` → inactive → `center_inactive` (stored).

| Function (extra params) | Before claim (not stored) | Claim action | Under lock (stored) | Writes | Audit (`actor_role` = gate) | Response |
|---|---|---|---|---|---|---|
| `admin_check_member(p_actor uuid, p_center_id uuid) returns text` | `invalid_request`, gate codes, `forbidden` (CA not admin at center; staff/member), PA: `not_found`, `center_inactive` | — | — | — | — | `ok` or code |
| `admin_create_or_attach_member(p_center_id uuid, p_phone_e164 text, p_display_name text, p_consent boolean, p_notice_version text, p_new_user_id uuid, p_temp_pin_hash text)` | `admin_check_member` codes; `invalid_phone` (`^\+91[6-9][0-9]{9}$`); `invalid_name` (null, `btrim` not 2–80, or `~ c_unsafe`); `consent_required` (`p_consent is not true`); `invalid_request` (version regex) | `member.create_or_attach` | `pg_advisory_xact_lock(hashtext(p_phone_e164))` (same key as 02); existing profile: membership at center → `already_member` + `membershipId`; new: `p_new_user_id` null or hash `!~ '^\$2[aby]\$[0-9]{2}\$.{53}$'` → `invalid_request`; unique violation → `already_member` | new: `profiles` (`display_name = btrim(p_display_name)`), `auth_pins(must_change_pin=true)`; always `center_memberships` (`display_name = btrim(p_display_name)`, phone from profile, consent `now()`/actor/gate/version, `created_by`) | new: `member.created`, `membership`/id, before null, after `{user_id, center_id, status:'active', new_account:true, must_change_pin:true, consent_confirmed:true, notice_version}`; existing: `member.attached`, before null, after `{user_id, center_id, status:'active', existing_account:true, consent_confirmed:true, notice_version}` | `{ok,userId,membershipId,existingAccount}` |
| `admin_update_member_name(p_membership_id uuid, p_display_name text)` | shared (3); `invalid_name` | `member.update_name` | same trimmed name → `no_change` | `display_name` | `member.renamed`, `membership`, after `{"changed":["display_name"]}` (no name, D-23) | `{ok,membershipId}` |
| `admin_set_membership_status(p_membership_id uuid, p_status public.membership_status, p_reason text)` | shared (3); null status → `invalid_request`; `reason_required` | `member.pause` / `member.resume` | same status → `no_change` | `status`, `status_changed_at=now()`; one `membership_status_changes` row | `member.paused`/`member.resumed`, before `{status}`, after `{status}`, reason | `{ok,membershipId,status}` |
| `admin_record_grant(p_membership_id uuid, p_credits integer, p_order_ref text)` | shared (3); `p_credits` null or not 1–100 → `invalid_quantity`; `btrim(p_order_ref)` null/empty, > 64, control chars or `~ c_unsafe` → `invalid_order_id` | `ledger.grant` | insert subscription: `unique_violation` on `subscriptions_order_live` → `order_id_taken` + `orderId` (trimmed input) | `subscriptions`, `credit_ledger` (`grant`, `order_ref` copy), `credit_ledger_notes` (reason null) | `credit.granted`, `ledger_entry`/entry id, center, before null, after `{membership_id, subscription_id, entry_type:'grant', quantity, order_ref, balance_after}` | `{ok,entryId,subscriptionId,balance}` |
| `admin_record_opening_balance(p_membership_id uuid, p_credits integer, p_reason text)` | shared (3); 1–200 → else `invalid_quantity`; `reason_required` | `ledger.opening_balance` | live opening balance → `opening_balance_exists` | `credit_ledger`, notes (reason) | `credit.opening_balance`, before null, after `{membership_id, entry_type, quantity, balance_after}`, reason | `{ok,entryId,balance}` |
| `admin_void_entry(p_entry_id uuid, p_reason text)` | shared (3) via the entry; type not `grant`/`opening_balance` → `not_voidable`; `reason_required` | `ledger.void` | then `for update` on the subscription (grant); already voided → `already_voided`; `balance - quantity < 0` → `would_go_negative` + `balance` | void entry (`-quantity`, `voids_entry_id`, grant: same `subscription_id`), notes (reason); grant: `subscriptions.voided_at/by` | `credit.voided`, `ledger_entry`/void id, before `{entry_id, entry_type, quantity}`, after `{void_entry_id, entry_type, quantity, balance_after}`, reason | `{ok,entryId,voidedEntryId,balance}` |
| `admin_reset_pin` (signature unchanged; `create or replace`) | 02 checks unchanged | `account.reset_pin` | step (5): lock target's active non-platform role at `p_center_id` **or** membership at `p_center_id` `for share`, then `private.reset_pin_decision(p_actor, p_user_id, p_center_id)`: `not_found` / `forbidden` stored as in 02; a null decision → `forbidden` (fail-closed, unreachable today) | 02 unchanged | 02 unchanged | 02 unchanged |

`request_id` in `credit_ledger_notes` and `membership_status_changes` = the call's `p_request_id` (the same id as its audit row).

Trigger errors are never expected (functions pre-check under the same lock); if one fires it raises → 500 (bug). Write responses carry `balance` computed by SUM under the lock after the insert.

### Down scripts (dev/staging only; destroy wallet data)
- `…02.down`: drop the 7 new `admin_*` functions; `create or replace public.admin_reset_pin` verbatim from `20261201000003_admin_functions.sql` (function starting l.531) with its revoke/grant.
- `…01.down`: drop views; drop policies `centers_select_member`, `auth_pins_select_members` and the five table policies; drop tables (`credit_ledger_notes`, `credit_ledger`, `membership_status_changes`, `subscriptions`, `center_memberships`) — the guards fire on DELETE/TRUNCATE, not on DROP; drop helpers and trigger functions; drop types; drop `profiles_id_phone_key`; restore the 02 `audit_reason_required` (4 actions; 03 audit rows still satisfy it).
Rollback: run downs in reverse + `supabase migration repair --status reverted`. Rollback test: `supabase/tests/migrations/03_down.test.sh` (shell script, `02_app_role.test.sh` pattern, local DB only; not pgTAP). Prod has no 03 data before release: rollback there = not promoting.

## Existing code affected
| File | Change | Current coverage [Certain: file list] | M. |
|---|---|---|---|
| `supabase/functions/console-admin/index.ts` | 7 actions (API); STATUS map + new codes; `account.create_or_attach` GoTrue/compensation path generalised so `member.create_or_attach` reuses it (pre-check `admin_check_member`) | `console-admin.test.ts`, `_shared/compensate.test.ts` | A |
| `supabase/functions/_shared/` | `credits.ts`, `members.ts` (synced) | domain tests | A |
| `scripts/sync-domain.sh` | add the two files | — | A |
| `apps/web/components/console/nav.ts` | Members link | `console-shell.spec.ts` | A |
| `apps/web/app/console/members/page.tsx`, `members/[membershipId]/page.tsx` (new) | roster + detail reads (API → Reads) | new | A |
| `apps/web/app/console/actions.ts` | 7 server actions; `resetPin` unchanged signature | `console-actions-*.test.ts` | A |
| `apps/web/lib/supabase-server.ts` | `ConsoleAction` union | `login-actions.test.ts` (indirect) | A |
| `apps/web/components/console/*` | per UX §10 (`AddPersonDialog` member variant, `PersonRowActions` reset copy prop, new tables/dialogs) | `people.spec.ts`, `staff.spec.ts` | A |
| `apps/web/app/console/staff/page.tsx`, `people/[assignmentId]/page.tsx` | no read change: the Reset PIN dialog always shows the generic sentence (owner cut); 02 reset rules unchanged for staff | `staff.spec.ts`, `people.spec.ts` | A |
| `packages/domain/src/*` | FR-9 | domain unit tests | A, B |
| `scripts/seed-fixtures.ts` + new `scripts/fixture-wallets.ts` | AC-29 via RPC (`admin_create_or_attach_member` as …0003 / …0004, then opening balance / grant only when `planFixtureWallet` says `write`; exit 4 on `drift`) | `functions/seed-fixtures.test.ts` | A |
| `scripts/seed-volume.ts` + `scripts/seed-volume.sql` + `scripts/assert-dev-db-url.sh` (new) | Test strategy → volume; URL guard (NFR → Security) | — | A |
| `apps/web/e2e/test-utils/admin-db.ts`, `global-teardown.ts`, `supabase/tests/functions/test-utils/personas.ts` (tester paths) | member pool `+91 90000 6xxxx–9xxxx`, never deleted (Backward compatibility → Test data) | — | A (tester) |
| `.github/workflows/ci.yml` | 2 Playwright shards if web-e2e passes the 10 min target (tester estimate +3–4 min) [Likely needed] | — | A |
| `.github/workflows/regression.yml` step (b) | replace the N/A echo: `TARGET == 'dev'` → seed-volume then `scripts/tests/volume-timing.test.sh`; staging/prod → "N/A (dev only)" | — | A |
| `apps/mobile/src/app/index.tsx` | load `my_memberships` alongside profile + roles; member mode → wallet; staff mode → Member view card | `routing.test.tsx` | B |
| `apps/mobile/src/components/HomeScreen.tsx`, `StaffHome.tsx`; new `MemberWallet`, `LedgerList`, `CenterSwitcher`, `lib/useMemberCenter.ts` | UX §9 | `HomeScreen.test.tsx` | B |
| `docs/test-data.md` | fixtures (…0001 read-only two-center wallet, …0002 Member view), `+91 90000 2xxxx` volume range, `+91 90000 6xxxx–9xxxx` member pool never deleted (D-38), "tests never write to fixture wallets", the 5xxxx deletable range never gets a membership | — | A |

**Existing tests whose expectations change (tester edits, owner approval; none weakened):**
| # | Test | Change | Why |
|---|---|---|---|
| 1 | `0009_grants_02` l.87–90 | authenticated EXECUTE set in `private` = 02's five + `my_member_center_ids`, `can_reset_pin` | D-24 extension |
| 2 | `0008_isolation_matrix` coverage-guard list | add the five 03 tables | guard requires it |
| 3 | `functions/seed-fixtures.test.ts` | fixture memberships/balances (AC-29), read-only | seed extended; …0002 gains a membership @E2E Center (Member view) |
| 4 | `HomeScreen.test.tsx`, `routing.test.tsx` | member branch "No center yet" → wallet for members with memberships (kept for 0 memberships) | intent |
| 5 | `.maestro/signin-member.yaml`, `access-changed.yaml` | …0001 now lands on the wallet (E2E Center, 10) | intent |
| 6 | `console-shell.spec.ts` (if it asserts "Members · soon") | Members is a link | intent |
| 7 | 02 Reset PIN dialog copy assertions (`people.spec.ts`/`staff.spec.ts`) | generic sentence always (UX §8, owner cut) | intent |
| 8 | `apps/web/e2e/global-teardown.ts` / `personas.ts` deletion helpers | users that hold a membership are never deleted; the helpers keep deleting 5xxxx users, which never get a membership | D-38 (owner 3 Dec) |
`0010` `admin_reset_pin` `not_found` cases stay valid (their targets have no membership) [Likely; tester confirms].

## Backward compatibility & data migration
- No data migration: no existing table changes shape except `profiles` (new unique constraint on `(id, phone_e164)`, trivially satisfied) and the audit constraint (widened set, existing rows satisfy it) [Certain by construction].
- Fixture …0001 gains memberships at E2E Center (10) and E2E Center B (5), read-only for tests; …0002 gains one at E2E Center (3; keeps staff mode by default; gains the Member view card; intentional change).
- **O-2 reset rule:** a center admin can now reset a member with no role; every 02 case keeps its 02 outcome (the decision function adds a branch only when the target has no active role at the center).
- **02 Reset PIN dialog text** changes (UX §8) to one generic sentence for every target (owner cut; no membership read).
- **Test data (D-38, owner 3 Dec): never delete.** Any user that ever receives a membership (including staff attached as members in tests) uses the **member pool `+91 90000 6xxxx–9xxxx`** (40,000 numbers), named "E2E Tmp Member <runId> <n>", picked at random with a service-role `profiles` pre-check (≤ 5 retries), and is **never deleted** on any stack. The 02 deletable range `+91 90000 5xxxx` keeps its teardown and never receives a membership; if a teardown delete fails with 23503, the run reports it (a rule break), it does not retry. pgTAP personas stay in-transaction (rolled back). Pool use on hosted dev/staging ≈ 30 members per nightly run [Likely] → years of headroom; usage is reported by the nightly (count of profiles in the pool).
- Old APKs (pre-B) keep working: they never read 03 objects; members see the 02 "No center yet" card until the EAS Update.
- Deploy order unchanged (`db push` → functions → seed → web → EAS update); between push and seed, fixture wallets are empty (dev only).

## API / interfaces
### Error codes (03 additions; 02 table stays the source for all others)
| Code | HTTP | Returned by | Extra |
|---|---|---|---|
| `consent_required` | 400 | `member.create_or_attach` | — |
| `invalid_quantity` | 400 | `ledger.grant`, `ledger.opening_balance` | — |
| `invalid_order_id` | 400 | `ledger.grant` | — |
| `already_member` | 409 | `member.create_or_attach` | `membershipId` (same center only) |
| `order_id_taken` | 409 | `ledger.grant` | `orderId` (trimmed input) |
| `opening_balance_exists` | 409 | `ledger.opening_balance` | — |
| `would_go_negative` | 409 | `ledger.void` (04 debit reuses it) | `balance` |
| `already_voided`, `not_voidable` | 409 | `ledger.void` | — |
| reused: `no_change` 409 (rename, pause, resume), `not_found` 404, `reason_required` 400, `invalid_name`, `invalid_phone`, `weak_pin`, `forbidden`, `center_inactive`, `pin_change_required`, `idempotency_conflict`, `account_conflict`, `rate_limited`, `invalid_request`, `error` | | | |
Body: `{ok:false, code, membershipId?, orderId?, balance?}`. `no_change` on `member.update_name` (e.g. a concurrent rename to the same value) is treated by the console as success: dialog closes, toast "Name updated." (N4). `weak_pin` stays as in 02: `tempPin` is validated on every `member.create_or_attach`, used or not (02 rule: the response must not be an account-existence oracle).

### `console-admin` actions (all POST `{action, idempotencyKey, …}`; idempotency action = action name)
| action | params | SQL |
|---|---|---|
| `member.create_or_attach` | `centerId, displayName, phone, tempPin, consent (literal true)` | `idempotent_response` → `admin_check_member` → `isValidPin(tempPin)` → new phone only: GoTrue create (02 sequence + compensation A-38..A-40, orphan → `account_conflict`) → bcrypt `BCRYPT_COST` → `admin_create_or_attach_member(…, p_notice_version = PRIVACY_NOTICE_VERSION)` |
| `member.update_name` | `membershipId, displayName` | `admin_update_member_name` |
| `member.pause` / `member.resume` | `membershipId, reason` | `admin_set_membership_status(…, 'paused'|'active', reason)` |
| `ledger.grant` | `membershipId, credits (integer), orderId` | `admin_record_grant` |
| `ledger.opening_balance` | `membershipId, credits, reason` | `admin_record_opening_balance` |
| `ledger.void` | `entryId, reason` | `admin_void_entry` |
| `account.reset_pin` | unchanged (`centerId` = the membership's center from member detail) | `admin_reset_pin` (replaced body) |
Synchronous checks before any SQL: ids UUID, `credits` a JSON integer (else `invalid_quantity`), `ledger.grant` `orderId` through domain `normalizeOrderId` (null → `invalid_order_id`; the normalised value is passed as `p_order_ref`; leaks nothing, it depends only on the caller's input; erratum, A8), strings typed. `request_hash` excludes `tempPin` (02).

### Web server actions (each `requireConsoleAccess()` first; D-30)
`addMember({idempotencyKey, centerId, displayName, phone, tempPin, consent})` — `centerId` = the dialog's center, unchanged, never the cookie. `renameMember({idempotencyKey, membershipId, displayName})`, `pauseMember`/`resumeMember({idempotencyKey, membershipId, reason})`, `recordGrant({idempotencyKey, membershipId, credits, orderId})`, `recordOpeningBalance({…, membershipId, credits, reason})`, `voidEntry({…, entryId, reason})` — object-addressed: SQL derives the center. `resetPin` unchanged. Idempotency key handling as 02 (one per dialog open, renewed when values change after a send). After a stored refusal (`would_go_negative`, `order_id_taken`, …) a resubmit with changed values renews the key.

### Reads (RLS through the viewer's session)
- **Roster:** `member_roster?center_id=eq.<active>&select=id,user_id,display_name,phone_e164,status,status_changed_at,created_at,balance&order=display_name.asc,id.asc&limit=50&offset=…` + search: name `display_name=ilike.*<q>*` (`%`, `_`, `*`, `\` escaped), phone `phone_e164=like.*<digits>` (**suffix rule**, domain `memberSearch`). Then `auth_pins?select=user_id,must_change_pin&user_id=in.(…)`. Server masks phones before render.
- **Member detail:** `member_roster?id=eq.<id>&center_id=eq.<active>` (0 rows → not visible); latest pause: `membership_status_changes?membership_id=eq.<id>&order=created_at.desc&limit=1`; `ledger_history?membership_id=eq.<id>&order=created_at.desc,id.desc&limit=50` (keyset for older); `credit_ledger_notes?entry_id=in.(…)` (reason, actor); actor names: `profiles?select=id,display_name&id=in.(actor ids, consent actor)` under RLS — a name appears only where 02 already lets the viewer read it (active-role holders at the center, or self); otherwise UI falls back on `actor_role` ("Platform admin" / "Center admin"). No name is stored in ledger or audit (D-23 untouched). Reset button: `member_reset_permission?membership_id=eq.<id>` (`private` is not exposed by the Data API, so the helper is reached only through this view).
- **Staff list / person detail:** unchanged (owner cut: the Reset PIN sentence is generic, no membership read).
- **Mobile:** `my_memberships?select=membership_id,center_id,center_name,center_location,status,balance&order=center_name`; `ledger_history?center_id=eq.<sel>&order=created_at.desc,id.desc&limit=20`, older pages by keyset `or=(created_at.lt.<t>,and(created_at.eq.<t>,id.lt.<id>))`. No reason or actor is selectable by members (D-36).

### Mobile
`useMemberCenter(userId, memberships)`: SecureStore key `wp_member_center:<userId>` (expo-secure-store is already a dependency [Certain: package.json], so EAS Update only); invalid → first by name. `memberViewAvailable(memberships.length > 0)`. Mobile never calls `console-admin`. No offline caching of wallet data (owner cut): values live in component state for the current screen only.


## UX flows & screens
(designer, 3 Dec 2026; revised after the architect settlement and owner answers Q1, Q2, Q4 and cuts. Binding inputs: intent O-1..O-7, D-36, D-40, D-41, ui-reference.md, 02 spec UX §0–§10. Rules already in 02 UX §0 (copy style, masked phones, reasons 3–200, one idempotency key per dialog open, busy labels, offline banner, temporary PIN) apply unchanged and are referenced, not repeated. Error copy for every code: §11. The **[ARCH]** markers name the read or code that now carries each item; all are settled (see Role reconciliation). Example data: read-only fixtures only for display (…0001 E2E Member: 10 at E2E Center, 5 at E2E Center B; …0002 E2E Staff: 3 at E2E Center). Every write example uses a throwaway test member, shown as "E2E Tmp Member" (§13).)

### 0. Cross-cutting rules (03 additions)
- **Words.** The unit is "credit" in the console and "shake" on Android ("12 shakes left"; tea is free, 1 shake = 1 credit, D-03). Never "wallet", "points" or "transfer" in UI copy. The center name sits next to every balance and every history list (ui-reference: "Active center name is shown wherever a balance appears").
- **No portability hints (PRD §13.3/13.4).** No total across centers, no "move/transfer credits", no other center's balance on the same screen. The Android switcher lists center names and status only.
- **Quantities.** Shown with an explicit sign and a true minus: `+30`, `−30`. Colour is never the only cue: the sign and the entry label carry the meaning; screen readers get "30 credits added" / "30 credits removed" (web: visually hidden text; Android: `accessibilityLabel` on the row).
- **Dates.** `3 Dec 2026, 10:15 am` (`en-IN`, the center's timezone, default Asia/Kolkata), newest first.
- **Ledger entry labels** (one shared function `ledgerEntryLabel(type, audience)` in `packages/domain`, §10):

  | Type | Console label | Android label | Reference column (console) | Android secondary line |
  |---|---|---|---|---|
  | `grant` | Subscription | Plan added | Order `E2E-ORDER-0001` | Order E2E-ORDER-0001 |
  | `grant_void` | Subscription voided | Plan removed (correction) | Voids order `E2E-ORDER-0001` · reason | — |
  | `opening_balance` | Opening balance | Carried over from your old card | reason | — |
  | `opening_balance_void` | Opening balance voided | Carry-over removed (correction) | reason | — |
  | `debit` (04) | Shake | Shake | token (04) | — |
  | `refund` (05) | Refund | Refund | reason | — |
  | unknown | Other entry | Other entry | — | — |

  Reasons and actors are console-only: a member never sees a void or pause reason or who made an entry (O-5 extended to voids; **[ARCH]** enforced by schema, D-36: `ledger_history` has no reason/actor column).
- **Membership status badge** (text + icon, shared `StatusBadge`, new value): `● Active` (green on mint) · `‖ Paused` (ink on line; icon "‖") · console also shows the 02 `! Must set PIN` badge next to it while the account is on a temporary PIN.
- **Display name (O-1).** The console shows the **per-membership display name** everywhere at that center (roster, detail, dialogs, toasts). Android greets with the person's own profile name (unchanged). A center never sees another center's name for the person.
- **Own membership (D-41, owner Q2).** An admin never writes to their own membership. Where the viewer's own membership is shown (roster row, member detail), the write controls are **hidden** (not disabled, so the reason is never hidden) and the reason is given as text (§3). The server answers `forbidden` if it is called anyway.
- **Every dialog** has the states: **Idle** (first field focused; destructive: Cancel focused) · **Client invalid** (nothing sent; error under the field with "!" icon, `aria-describedby`, summary "Fix N field(s) to continue." for multi-field forms, focus to the first invalid field) · **Submitting** (busy label, fields and both buttons disabled, in-flight ref + same idempotency key → a double click/Enter sends one request, UX-AC-14 of 02 extended) · **Success** (dialog closes, toast, page data refreshed from the server, focus back to the trigger, or to the page h1 if the trigger is gone) · **Server error** (§11 copy in the field or the dialog alert line, values and key kept) · **Offline** (banner, submit disabled, values kept; going offline mid-request → treated as `error` network copy, same key on retry so a replay is safe) · **Access lost** (`unauthorized`/`pin_change_required` → 02 R9 redirect).

### 1. Web: Console nav — A
`NAV_ITEMS` (single config array, `components/console/nav.ts`): the `soon` "Members" entry becomes `{ kind:'link', label:'Members', href:'/console/members', roles:['platform_admin','center_admin'], needsCenter:'Create a center first' }`, placed after Staff. "Credits", "Queue", "Settings · soon" stay (subscriptions are recorded from member detail; 07/08 own the other entries). `/console` landing for a center admin stays Staff (no behaviour change) [Likely; owner may prefer Members later].

### 2. Web: Members roster `/console/members` — A
| | |
|---|---|
| Purpose | Find a member at the active center, see balance and status, add a member. |
| Entry | Nav "Members"; back link from member detail; after Add → stays here (row appears). |
| Layout | Eyebrow = active center name ("E2E CENTER"), h1 "Members", primary "+ Add member" (right). Search form (`role="search"`): label "Search members", input `type="search"` placeholder "Name or phone", button "Search"; GET `?q=` so it works by keyboard and survives reload; "Clear search" text button when `q` is set. Result line under it (`role="status"`, polite): "12 members" / "2 members match “E2E Mem”". Table (`<table>` with caption "Members at E2E Center", visually hidden): **Name** (per-membership display name, link → §3) · **Phone** (`+91 •••••• 0001`, read "phone ending 0 0 0 1") · **Balance** (right-aligned, "10" + hidden "credits") · **Status** (`● Active` / `‖ Paused`, plus `! Must set PIN` when pending) · **Added** (date). The viewer's own membership row carries a "You" tag (02 pattern). Sorted by name; 50 rows, then "Show more members" (button, appends, focus moves to the first new row). **Paging cap (spec addition, owner 3 Dec):** one pure `showMoreState(rowCount, page)` → `more` \| `cap` \| `end`, where `page` = pages shown (50 rows each), `rows` = rows the read returned (it asks for one more than it shows), `MAX_PAGE = 19`: `cap` when `page === MAX_PAGE && rows > 50·page`; `more` when `page < MAX_PAGE && rows > 50·page`; else `end`. The button renders only on `more`; on `cap` the cap line (§12 `members.cap`, 950 = `MAX_PAGE × 50`, computed, never typed) renders exactly where the button would be (also under the stacked cards below 768 px) as a plain `<p>` with info styling, no live region, no `role="status"`; on `end` neither renders. At `cap` the result line claims no total: it is omitted, for search results too. |
| Search rules | Trimmed; name: ≥ 2 characters, case-insensitive contains; phone: input of only digits, spaces and `+` that has 4–10 digits after stripping spaces, `+` and a leading `91` (12 digits) or `0` (11 digits) matches the **last digits** of the phone (suffix; a full number also matches; more than 10 digits → no-results card) **[ARCH: domain `memberSearch`, server-side through RLS; nothing unmasked leaves the server]**. Shorter input → inline hint "Type at least 2 letters or 4 digits." and no request. Results are always masked (searching by full phone does not reveal it). |
| States | **Loading:** "Loading members…" (`aria-busy` on the table region), header/nav kept. **Empty (no members):** dashed card "No members at E2E Center yet. Add a member, then record their subscription." + "+ Add member". **No results:** dashed card "No members match “E2E Mem”. Check the spelling, or search by the last 4 digits of their phone." + "Clear search". **Error:** `role="alert"` card "! We couldn't load members." + "Try again" (focus not moved, 02 §2b). **No active center** (platform admin, 0 centers): nav item disabled "Create a center first"; URL opened directly → "Create a center first." + link to Centers. **No permission:** non-admitted users never reach the shell (02); a staff-only user is not admitted. **Inactive center:** the shell never makes an inactive center active (it falls back with the 02 stale notice). If a center is deactivated while the page is open, every dialog returns `center_inactive` (§11) and after "Reload" the shell falls back. **Offline:** banner; "+ Add member" and Search disabled; table stays. **Width:** < 768 px rows stack as cards: name + status on line 1, masked phone and "Balance 10" on line 2. |
| Success | After Add: toast "E2E Tmp Member added at E2E Center." (new account) or "E2E Tmp Member added at E2E Center. They keep their current PIN." (existing account), list refreshes, focus to the new row's name link. |

### 3. Web: Member detail `/console/members/<membershipId>` — A
| | |
|---|---|
| Purpose | One membership at the active center: profile, status, balance, full history, and all member actions. With person detail (02 §4c) the only full-phone surface (D-27). |
| Entry | Roster name link; Add panel "Open member" (§4). Requires the membership to be at the server-side active center, as 02 §4c (no cookie switching by URL). |
| Layout | Back link "Members". h1 display name + status badge(s). **Facts** (`<dl>`): Phone `+91 90000 00001` (full, `tel:` link) · Member at "E2E Center" · Member since `3 Dec 2026` · Privacy notice "Confirmed 3 Dec 2026 by E2E Admin" (O-7) · Status `● Active` or `‖ Paused since 3 Dec 2026` + "Reason: …" (admin only). **Balance card** (paper, radius 24): label "Balance at E2E Center", value "10 credits" (28 px), helper "Credits never expire. They can be used only at E2E Center." **Actions** (row of buttons, ≥ 48 px): "Record subscription" (primary) · "Add opening balance" (shown only when no live opening balance exists **[ARCH: `member_roster.has_live_opening_balance`]**) · "Edit name" · "Pause membership" / "Resume membership" · "Reset PIN" (shown only when O-2 allows, for active **and paused** memberships (owner Q4) **[ARCH: `member_reset_permission.can_reset_pin`]**; otherwise the neutral text "To reset this member's PIN, ask a platform admin." with no reason given (owner Q1: the one-bit O-2 leak is accepted; no center, role or name is shown)). **Own membership (D-41):** when the membership's `user_id` is the viewer, h1 carries the "You" tag, none of the action buttons above and no Void buttons are rendered, and an info line (`role="status"`, no icon) sits where the actions would be: "This is your own membership. Another admin must record your credits or change your status or name." The Reset PIN line is not shown either (`can_reset_pin` is false for self; a PIN reset of oneself is not offered anywhere in the console). **History** section h2 "History at E2E Center": table **Date** · **Entry** (label §0) · **Change** (`+30`) · **Reference** (order ID / reason; for a void "Voids order E2E-ORDER-0001 · Wrong amount") · **By** (actor display name where 02 RLS already lets the viewer read it, **[ARCH: `credit_ledger_notes` + `profiles`]**; otherwise the role fallback "Platform admin" / "Center admin") · **Action**: "Void" (danger outline, visually hidden "Void subscription E2E-ORDER-0001") on a live `grant`/`opening_balance` (not on the viewer's own membership, D-41); a voided original shows tag "Voided 3 Dec" (text, no button); void rows have no action. Newest first, 50 rows, "Show older entries" (button only on `showMoreState` = `more`; on `cap` the line §12 `member.history.cap` in its place, same rules as §2, including below 768 px). Limit accepted for R1: entries older than the newest 950 can't be reached in the console (fine at pilot volume; they still count in the balance); revisit when 04 debits make history grow. Footer line: "Balance = sum of all entries." |
| States | **Loading:** `aria-busy`, skeleton-free "Loading member…". **Not visible** (other center, guessed id, center switched): h1 "This member isn't on your member list." + back link; no phone rendered (same pattern as 02 §4c; read the membership first, then the profile). **Error:** "! We couldn't load this member." + "Try again". **History empty:** dashed "No credits recorded yet. Record their subscription or add an opening balance from the paper register." **History error only** (profile loaded): card in the History section "! We couldn't load the history." + "Try again"; balance shows "—" with "Balance unavailable" (never a stale or partial number). **Paused:** badge `‖ Paused`, info line under h1 "Paused: they can't order at E2E Center. You can still record subscriptions." All actions stay available, including Reset PIN where O-2 allows (owner Q4), except Pause (replaced by Resume). **Zero balance:** "0 credits" + helper "No credits left. Record their next subscription when they buy one." **Must set PIN:** badge + facts line "They haven't set their own PIN yet." **Offline:** banner, every action disabled. **< 768 px:** facts stack, actions full width, history rows become cards (date + entry, change right-aligned, reference below, Void button full width). |

### 4. Web: Add member dialog (`AddPersonDialog`, `role="member"`) — A
| | |
|---|---|
| Title | "Add member at E2E Center" |
| Fields | **Full name** (2–80; label stays "Full name"; helper "Shown at E2E Center.") · **Phone** (as 02 §4a) · **Temporary PIN** (as 02 §4a, prefilled with a valid `suggestPin()` PIN, editable; helper changed for members: "Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire."; the PIN is checked on every add, also when it ends up unused, so the answer never reveals whether the phone already has an account (02 rule)) · **Consent (O-7)**: required checkbox, unchecked by default, label "I gave this person the Wellness Pass privacy notice, and they agreed to be added." Below it a disclosure button "Read the privacy notice" (`aria-expanded`) showing the notice text in a scrollable box (max 160 px, `tabIndex=0`, labelled "Privacy notice"). Placeholder text until the owner supplies it: "[Privacy notice: wording to be supplied by the owner before R1. It will explain what Wellness Pass stores (name, phone, credits and visits at this center), why, and who to ask about it.]" |
| Buttons | "Add member" / "Cancel"; busy "Adding…". Submit is **enabled** while unchecked (disabled buttons hide the reason); submitting unchecked sends nothing and shows "! Confirm that you gave the privacy notice." under the checkbox, focus to the checkbox (UX-AC-4). |
| Success, new account | `OneTimePinPanel`: heading "E2E Tmp Member can now sign in." · masked phone · PIN · 02 hand-over text + extra line "They sign in on the Wellness Pass Android app." · buttons "Done" (primary, focus target of Esc too) and "Open member" (secondary; goes to §3 to record the subscription; PIN leaves the DOM on navigation). |
| Success, existing account (O-1) | Panel heading "Existing Wellness Pass account, they keep their current PIN." + line "E2E Tmp Member is now a member at E2E Center." No PIN, no other center, balance or profile name of theirs. The typed name becomes the display name here; the typed PIN is discarded. Buttons as above. |
| Already a member here | Code `already_member` (+ `membershipId`, same center only) → alert line "This phone already belongs to a member at E2E Center." + link "Open member" (needs `membershipId` in the error). If that membership is paused, same copy (the page shows the pause). Nothing is written. |
| Staff/admin at this center | Allowed (they become a member too; Android "Member view" §9c). Panel copy is the existing-account copy. An admin adding their own phone is allowed (attach; the consent rule still applies), but afterwards every write to that membership is another admin's job (D-41) [Likely: AC-18 covers membership-addressed writes only, not create/attach]. |
| Errors | §11: `invalid_name`, `invalid_phone`, `weak_pin` (checked on **every** add, new or existing account; the client validates with `isValidPin` first and prefills a valid suggestion, so it appears only if the admin typed a weak PIN; copy under Temporary PIN, field kept for editing), `consent_required`, `already_member`, `center_inactive`, `forbidden`, `account_conflict`, `rate_limited`, `idempotency_conflict`, `invalid_request`/`error`/network. |

### 5. Web: Record subscription dialog — A
| | |
|---|---|
| Title / consequence | "Record subscription for E2E Tmp Member" / "Adds credits at E2E Center for a plan bought outside Wellness Pass." |
| Fields | **Credits** (`inputMode="numeric"`, whole number, 1–100, no default, helper "1 credit = 1 shake. Up to 100 per subscription.") · **Order ID** (text, `maxLength=64`, trimmed, helper "From the purchase receipt. Each order ID can be recorded once at this center."). Live line under the fields (`aria-live="polite"`, only when Credits is valid): "Balance after: 42 credits at E2E Center." Paused member: info line (no icon, `role="status"`) "Their membership is paused. Credits are added, but they can't order until it is resumed." |
| Buttons | "Record subscription" / "Cancel"; busy "Recording…". |
| Success | Toast "30 credits added for E2E Tmp Member (order E2E-ORDER-0001)."; balance and history refresh; the new row is first. An idempotent replay returns the same success (same toast, no second row). |
| Errors | `invalid_quantity` → Credits; `invalid_order_id` → Order ID; `order_id_taken` → Order ID (case-insensitive match; re-usable after a void, O-3); `not_found` (membership gone) → alert + page refresh; plus the common set (§11). |

### 6. Web: Opening balance dialog — A
| | |
|---|---|
| Title / consequence | "Add opening balance for E2E Tmp Member" / "Carries over credits from the paper register. A member can have one opening balance at E2E Center." |
| Fields | **Credits** (1–200, helper "Credits left on their paper card, up to 200.") · **Reason** (02 rule, 3–200, helper "For example: paper register page 12."). "Balance after" line as §5. |
| Buttons | "Add opening balance" / "Cancel"; busy "Adding…". |
| Success | Toast "Opening balance of 12 credits added for E2E Tmp Member."; the "Add opening balance" button disappears; focus to the "Record subscription" button. |
| Errors | `invalid_quantity` (max 200 copy), `reason_required`, `opening_balance_exists` (alert; page refreshes so the button disappears), common set. |

### 7. Web: Void dialog (`ConfirmWithReasonDialog` + entry summary slot; no below-zero pre-check, owner cut) — A
| | |
|---|---|
| Title | "Void this subscription?" / "Void this opening balance?" |
| Summary (read-only `<dl>`) | Entry "Subscription · order E2E-ORDER-0001" · Change "+30 credits" · Date "3 Dec 2026, 10:15 am" · "Balance now: 42 → after void: 12 credits". |
| Consequence | "Removes all 30 credits from E2E Tmp Member's balance at E2E Center. The original entry stays in the history, marked as voided. This can't be undone." (Whole entry only; no amount field, O-4.) |
| Fields / buttons | Reason (required). "Void entry" (danger, `#f7e8df`) / "Cancel" (default focus); busy "Voiding…". |
| Success | Toast "Entry voided. 30 credits removed for E2E Tmp Member."; original row shows "Voided 3 Dec", a new "Subscription voided −30" row on top; focus to the history h2. |
| Errors | `would_go_negative` (server only; alert with §11 copy, Reason kept, confirm stays enabled; page data refreshes behind the dialog. Cannot occur end to end in 03, which has no debits; its copy is still specified for 04), `already_voided` (info toast, refresh, dialog closes), `not_voidable` (backstop; UI never offers it), `reason_required`, `not_found`, common set. |

### 8. Web: Pause / Resume / Edit name / Reset PIN — A
- **Pause** (`ConfirmWithReasonDialog`, tone danger): "Pause E2E Tmp Member's membership at E2E Center?" / "They can't order at E2E Center until you resume it. Their credits stay and never expire. In the app they see “Paused”, not your reason." Reason. "Pause membership" / "Cancel" (default focus); busy "Pausing…". Toast "E2E Tmp Member's membership is paused." Badge `‖ Paused`.
- **Resume** (tone primary, Reason focused, O-5 reason required): "Resume E2E Tmp Member's membership at E2E Center?" / "They can order at E2E Center again." "Resume membership"; busy "Resuming…". Toast "E2E Tmp Member's membership is active again."
- `no_change` → info toast "E2E Tmp Member's membership is already paused." / "… already active." and refresh.
- **Edit name**: "Edit name" / field "Name at E2E Center" (prefilled, 2–80), helper "Changes the name shown at E2E Center only. Their phone, PIN and other centers don't change." "Save" / "Cancel"; busy "Saving…". Unchanged value → dialog closes, no request. Toast "Name updated." h1 updates. No reason (confirmed by the architect: audited, not reasoned).
- **Own membership:** none of the dialogs above, nor Void, can be opened on the viewer's own membership (§3, D-41).
- **Reset PIN** (02 `ResetPinDialog`, copy change, intentional per intent):
  - From **member detail** (active or paused membership, when `can_reset_pin`; owner Q4): title "Reset PIN for E2E Tmp Member?" / "Their current PIN stops working and they are signed out. They use one PIN at all their centers, so the new temporary PIN works everywhere they sign in. They must change it at first sign-in." + Reason + Temporary PIN. Success panel "New temporary PIN for E2E Tmp Member" + "Any lockout is cleared."
  - From **Staff / person detail** (02 §4b/§4c): the 02 consequence + **always** the generic sentence "If they are also a member somewhere, this PIN is used there too." (owner cut: no membership read, no conditional copy; it reveals nothing about any membership, O-1). The intent's wording "This PIN is also used for their member account." is not used.
  - `forbidden` (O-2 changed between page load and submit) → §11 forbidden copy + Reload.

### 9. Android: Member wallet (member home) — B
Routing unchanged (`mobileMode`): no staff/center_admin role → member mode → **wallet**. Staff mode stays the default for staff (§9c).

**9a. Wallet screen** (`MemberWallet`, replaces the member branch of `HomeScreen`)
| | |
|---|---|
| Layout (top → bottom = TalkBack order) | Offline banner (when offline) · header: "WELLNESS PASS" + "Sign out" (≥ 48 dp); in member view also "Staff view" (§9c) · greeting "Hello, E2E Member" (header) · **center row**: eyebrow "YOUR CENTER", center name (20, semibold), location if set; when ≥ 2 memberships a "Change center" button (≥ 48 dp, `accessibilityLabel` "Change center, current E2E Center"); line "Credits are kept separately at each center." · **balance hero** (green, paper text, radius 24): eyebrow "SHAKES LEFT AT E2E CENTER", number "10" (40), unit "shakes left" ("1 shake left"), small "Tea is free. Each shake uses 1 credit." — one accessible element: "10 shakes left at E2E Center" · **status row**: `● Active`, or `‖ Paused at E2E Center` + "You can't order here until your center resumes your membership. Your credits are kept." (O-5: no reason, no date) · **History** header "History at E2E Center" · list rows: label (§0 Android), secondary (order ID for a plan), date, change `+10`/`−1` right-aligned; each row one accessible element, e.g. …0001 at E2E Center "Carried over from your old card, 3 December 2026, 10 credits added", at E2E Center B "Plan added, order E2E-FIX-B-0001, 3 December 2026, 5 credits added". First 20, then "Show more" (≥ 48 dp). Pull-to-refresh (`RefreshControl`, label "Refresh credits"). |
| Reads | Own memberships (`my_memberships`, active centers only, D-40) + balance + first history page (`ledger_history`, no reason/actor, D-36) for the selected center, under RLS. Nothing is cached on the device: values live in screen state only (owner cut). Re-read on start, foreground, center switch, reconnect, pull-to-refresh, "Try again" (as 02 AC-11). |
| States | **Loading (first load):** center name if known, hero replaced by `ActivityIndicator` labelled "Loading your credits". **Zero balance:** hero "0 shakes left" + line under it "Ask E2E Center to add credits when you buy your next plan." (text, no alarm colour). **Empty history:** dashed card "No credit history at E2E Center yet. It appears here when your center records your plan." **Error, nothing loaded:** `LoadingScreen`-style card "! We couldn't load your credits." + "Try again" + "Sign out" reachable. **Offline (first load or after a load):** banner "No connection"; the center row stays (name only); the hero and history are **replaced** by one card (no numbers, no history rows, owner cut: no offline caching) "You're offline. Your credits at E2E Center show again when you're back online." + "Try again" (≥ 48 dp); "Sign out" stays reachable; on reconnect the wallet re-reads automatically. **Error while online:** the same card layout with "! We couldn't load your credits." + "Try again" (no numbers shown from an earlier read). **History page error only:** "! We couldn't load more history." + "Try again" under the list; balance stays. **Paused:** as layout. **Session no longer works / temporary PIN:** 02 R9 behaviour, unchanged. **Center no longer readable** (its center was deactivated: the membership is hidden until reactivation, credits kept, D-40): on the next re-read the wallet falls to the first remaining membership by name with a polite, dismissible notice (`accessibilityLiveRegion="polite"`, info icon "i", not an error) "E2E Center B isn't available right now. Showing E2E Center." The notice needs the old center's name from the current screen state; after an app restart (stored id only, no name) the fallback is silent (§9b). When the center is reactivated it reappears in the switcher with no notice. If no membership is left → §9d. |

**9b. Center switcher** (only when ≥ 2 readable memberships)
"Change center" opens a full-screen modal "Choose a center": intro "Each center keeps its own credits. Switching shows that center's balance and history. Nothing moves between centers." Radio list (`accessibilityRole="radio"`, `accessibilityState.checked`, rows ≥ 56 dp): center name, location, status text + icon (`● Active` / `‖ Paused`). **No balances in the list** (avoids side-by-side totals). "Close" (≥ 48 dp, hardware back = Close). Choosing a center closes the modal, focus goes to the center name, polite announcement "Showing E2E Center B.", and the wallet reloads (loading state in the hero only). The choice is stored per user on the device as a UI preference (`wp_member_center:<userId>`, never sent as authZ); unknown/stale stored id → first membership by name, silently. 1 membership → no button, no stored choice.

**9c. "Member view" for staff who are members** (02 Q2)
Staff home (02 §6) gains, below "Your centers", only when the person has ≥ 1 readable membership: a card button "Member view" with body "See your credits as a member." (≥ 48 dp, label "Member view, see your credits as a member"). Tap → the wallet (§9a) with header pill "Member view" and a "Staff view" button (≥ 48 dp) that returns to Staff home. Staff mode is the default on every app start and after sign-in; member view is not remembered across launches [Likely]. If staff access ends while in member view, the wallet stays and the 02 "Your staff access has ended…" notice shows once (02 §6 unchanged). Staff with 0 memberships: no card.

**9d. Member with zero memberships**
Unchanged 01/02 card: "No center yet" / "Your center admin will add you to a center." (dashed). No switcher, no history. Pull-to-refresh and foreground re-read pick up a new membership. A member whose only center was deactivated also lands here (D-40: the app cannot tell, because the membership is invisible); if the §9a notice was shown in this run it stays above the card [Likely acceptable for the pilot; the copy does not claim their credits are gone].

### 10. New and changed shared components (parallel-overlap impact)
| Component | Where | New / changed | Used by | Overlap note |
|---|---|---|---|---|
| `NAV_ITEMS` Members link | `apps/web/components/console/nav.ts` | changed | 03; 07 ∥ 08 add more | One-line change; 07/08 rebase on it. |
| `StatusBadge` `paused` value | web `components/ui/`, mobile `components/` | changed | 03, 04 (refuse paused order), 07 | Low. Mobile badge also needs `paused`. |
| `AddPersonDialog` `role="member"` + `ConsentCheckbox` | `apps/web/components/console/` | changed | 03 | Member variant: title, helper, consent, `already_member`, "Open member". `OneTimePinPanel` gains an optional secondary action. |
| `ConfirmWithReasonDialog` `summary` slot | `apps/web/components/ui/` | changed | 03 void/pause/resume; **05 refund, 07 override** | Medium: one additive optional prop (read-only summary above the consequence). No disabled-confirm prop (void pre-check cut). |
| `ResetPinDialog` consequence prop | `apps/web/components/console/PersonRowActions.tsx` | changed | 02 staff, 03 member | Copy driven by a prop (`pinScope: 'staff' \| 'member'`): staff → 02 text + the fixed generic sentence (no membership read); member → member text. |
| Own-membership guard (`isOwnMembership(row, viewerId)`) | member detail page, `MembersTable` | new | 03; 07 overrides | Hides write controls and shows the D-41 info line; server `forbidden` is the backstop. |
| `MembersTable` (server, masks phones) | `apps/web/components/console/` | new | 03, 07 (guest lookup) | Search contract shared with 07. |
| `MemberDetail` page + `LedgerHistoryTable` | `apps/web/app/console/members/[membershipId]/`, `components/console/` | new | 03; 04 debits, 05 refunds, 07 overrides render here | **High for 05/07:** new entry types only add rows to `ledgerEntryLabel`. |
| `RecordSubscriptionDialog`, `OpeningBalanceDialog`, `EditMemberNameDialog` | `apps/web/components/console/` | new | 03 | — |
| `ledgerEntryLabel(type, audience)`, `formatCreditChange(n)`, `shakesLeftText(n)` | `packages/domain` | new | web + mobile, 04/05/07 | Architect owns names; copy is §0. |
| `errorCopy` new codes | `packages/domain/src/errorCopy.ts` | changed | all | §11 is the source. |
| `MemberWallet`, `LedgerList`, `CenterSwitcher`, `useMemberCenter` | `apps/mobile/src/components/`, `src/lib/` | new | 03; 04 check-in starts from the wallet | `useMemberCenter` (member pref, SecureStore `wp_member_center:<userId>`) stays separate from 04/05's staff `useActiveCenter` (D-29). No wallet cache: values in screen state only; offline replaces them with the offline card. |
| `HomeScreen` member branch, `StaffHome` "Member view" card | `apps/mobile/src/components/` | changed | 03 | Intentional change of the 01 member shell. |

### 11. Error code → copy (03 codes; 02 §10 copy applies to all reused codes)
Errors: "!" icon, under the field or in the dialog alert line. Info: `role="status"`, no icon. `{name}` = membership display name, `{center}` = dialog's center. Codes as settled in API → Error codes (all nine new names accepted).

| Code | Where | Copy |
|---|---|---|
| `consent_required` (new) | Consent checkbox | "Confirm that you gave the privacy notice." |
| `already_member` (new, + `membershipId`) | Add dialog alert | "This phone already belongs to a member at {center}." + link "Open member" |
| success `existingAccount:true` (member) | panel | "Existing Wellness Pass account, they keep their current PIN." + "{name} is now a member at {center}." |
| `invalid_quantity` (new) | Credits | subscription: "Enter a whole number from 1 to 100." · opening balance: "Enter a whole number from 1 to 200." |
| `invalid_order_id` (new) | Order ID | "Enter the order ID from the receipt (up to 64 characters)." |
| `order_id_taken` (new, intent) | Order ID | "Order ID {orderId} is already recorded at {center}. Check the receipt. If the earlier entry was wrong, void it first." |
| `opening_balance_exists` (new) | dialog alert, page refreshes | "{name} already has an opening balance at {center}. Void it first to enter a different amount." |
| `would_go_negative` (new, O-4; server only, no UI pre-check) | Void dialog alert | "You can't void this entry: it would take {name}'s balance at {center} below 0." |
| `weak_pin` (every add, PIN used or not) | Temporary PIN | "Choose a less obvious PIN." (02) |
| `already_voided` (new) | toast info, history refreshes | "This entry was already voided." |
| `not_voidable` (new) | Void dialog alert | "This entry can't be voided." (UI never offers it) |
| `reason_required` (+ void, opening balance, pause, resume) | Reason | "Enter a reason (at least 3 characters)." |
| `no_change` (pause/resume) | toast info | "{name}'s membership is already paused." / "{name}'s membership is already active." |
| `invalid_name` | Name / Name at center | "Enter their full name (up to 80 characters)." (02) |
| `not_found` (membership/entry) | dialog alert, page refreshes | "{name} is no longer on your member list at {center}. The page has been refreshed." |
| `forbidden` | dialog | 02 copy + "Reload" (also O-2 reset refusal and the D-41 own-membership backstop; the UI never offers those controls) |
| `center_inactive` | dialog | 02 copy with "adding people" → platform admin: "{center} is inactive. Reactivate it before changing members." · center admin: "{center} is inactive." |
| `rate_limited`, `idempotency_conflict`, `account_conflict`, `invalid_request`, `error`, network | dialog | 02 §10 copy unchanged |
| `unauthorized`, `pin_change_required` | any action | 02 R9: sign out → "Your access changed. Please sign in again." |

Not API codes (UI copy): roster/detail/wallet load errors, search hint, own-membership line (§3), Android offline card and inactive-center notice (§9a).

### 12. Copy deck (all new UI strings; fixture data in examples)
| Key | Surface | Copy |
|---|---|---|
| nav.members | console nav | Members |
| members.h1 / eyebrow | roster | Members / E2E CENTER |
| members.add | roster | + Add member |
| members.search.label / placeholder / button / clear | roster | Search members / Name or phone / Search / Clear search |
| members.search.short | roster | Type at least 2 letters or 4 digits. |
| members.count | roster | {n} members · {n} members match “{q}” |
| members.empty | roster | No members at {center} yet. Add a member, then record their subscription. |
| members.noResults | roster | No members match “{q}”. Check the spelling, or search by the last 4 digits of their phone. |
| members.loading / error | roster | Loading members… / We couldn't load members. + Try again |
| members.more | roster | Show more members |
| members.cap | roster (`cap`, §2) | Showing the first 950 members. Search by name or the last 4 digits of their phone to find others. (950 = `MAX_PAGE × 50`, computed) |
| members.columns | roster | Name · Phone · Balance · Status · Added |
| member.back | detail | Members |
| member.facts | detail | Phone · Member at · Member since · Privacy notice · Status |
| member.consent | detail | Confirmed {date} by {actor} |
| member.balance.label / helper | detail | Balance at {center} / Credits never expire. They can be used only at {center}. |
| member.balance.zero | detail | No credits left. Record their next subscription when they buy one. |
| member.balance.unavailable | detail | Balance unavailable |
| member.paused.line | detail | Paused: they can't order at {center}. You can still record subscriptions. |
| member.pinPending | detail | They haven't set their own PIN yet. |
| member.actions | detail | Record subscription · Add opening balance · Edit name · Pause membership · Resume membership · Reset PIN |
| member.reset.notAllowed | detail | To reset this member's PIN, ask a platform admin. (owner Q1; shown for active and paused memberships, never on one's own) |
| member.self | detail | This is your own membership. Another admin must record your credits or change your status or name. |
| member.youTag | roster, detail | You |
| member.history.h2 / columns | detail | History at {center} / Date · Entry · Change · Reference · By |
| member.history.empty | detail | No credits recorded yet. Record their subscription or add an opening balance from the paper register. |
| member.history.error / more / footer | detail | We couldn't load the history. + Try again / Show older entries / Balance = sum of all entries. |
| member.history.cap | detail (`cap`, §3) | Showing the newest 950 entries. Older entries are kept and counted in the balance. (950 = `MAX_PAGE × 50`, computed) |
| member.history.voidedTag | detail | Voided {date} |
| member.notVisible / error | detail | This member isn't on your member list. / We couldn't load this member. |
| add.pin.weak | Add dialog (Temporary PIN, every add) | Choose a less obvious PIN. (02 `weak_pin`) |
| add.title / name.help / pin.help | Add dialog | Add member at {center} / Shown at {center}. / Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire. |
| add.consent / notice.toggle / notice.placeholder | Add dialog | I gave this person the Wellness Pass privacy notice, and they agreed to be added. / Read the privacy notice / [Privacy notice: wording to be supplied by the owner before R1. …] |
| add.submit / busy | Add dialog | Add member / Adding… |
| add.panel.new / extra | panel | {name} can now sign in. / They sign in on the Wellness Pass Android app. |
| add.panel.existing | panel | Existing Wellness Pass account, they keep their current PIN. / {name} is now a member at {center}. |
| add.panel.open | panel | Open member |
| add.toast | roster | {name} added at {center}. · {name} added at {center}. They keep their current PIN. |
| sub.title / consequence | Subscription | Record subscription for {name} / Adds credits at {center} for a plan bought outside Wellness Pass. |
| sub.credits.help / orderId.help | Subscription | 1 credit = 1 shake. Up to 100 per subscription. / From the purchase receipt. Each order ID can be recorded once at this center. |
| sub.after / paused | Subscription | Balance after: {n} credits at {center}. / Their membership is paused. Credits are added, but they can't order until it is resumed. |
| sub.submit / busy / toast | Subscription | Record subscription / Recording… / {n} credits added for {name} (order {orderId}). |
| ob.title / consequence / help | Opening balance | Add opening balance for {name} / Carries over credits from the paper register. A member can have one opening balance at {center}. / Credits left on their paper card, up to 200. · For example: paper register page 12. |
| ob.submit / busy / toast | Opening balance | Add opening balance / Adding… / Opening balance of {n} credits added for {name}. |
| void.title | Void | Void this subscription? · Void this opening balance? |
| void.summary | Void | Entry · Change · Date · Balance now: {a} → after void: {b} credits |
| void.consequence | Void | Removes all {n} credits from {name}'s balance at {center}. The original entry stays in the history, marked as voided. This can't be undone. |
| void.submit / busy / toast | Void | Void entry / Voiding… / Entry voided. {n} credits removed for {name}. |
| pause.* | Pause | Pause {name}'s membership at {center}? / They can't order at {center} until you resume it. Their credits stay and never expire. In the app they see “Paused”, not your reason. / Pause membership / Pausing… / {name}'s membership is paused. |
| resume.* | Resume | Resume {name}'s membership at {center}? / They can order at {center} again. / Resume membership / Resuming… / {name}'s membership is active again. |
| name.* | Edit name | Edit name / Name at {center} / Changes the name shown at {center} only. Their phone, PIN and other centers don't change. / Save / Saving… / Name updated. |
| reset.member | Reset PIN | Their current PIN stops working and they are signed out. They use one PIN at all their centers, so the new temporary PIN works everywhere they sign in. They must change it at first sign-in. |
| reset.staff.generic | Reset PIN (Staff, person detail) | If they are also a member somewhere, this PIN is used there too. (always; owner cut) |
| badge.paused | both | ‖ Paused |
| ledger labels | both | §0 table |
| wallet.yourCenter / change / separate | Android | YOUR CENTER / Change center / Credits are kept separately at each center. |
| wallet.hero | Android | SHAKES LEFT AT {CENTER} / {n} shakes left · 1 shake left / Tea is free. Each shake uses 1 credit. |
| wallet.paused | Android | Paused at {center} / You can't order here until your center resumes your membership. Your credits are kept. |
| wallet.zero | Android | Ask {center} to add credits when you buy your next plan. |
| wallet.history / empty / more | Android | History at {center} / No credit history at {center} yet. It appears here when your center records your plan. / Show more |
| wallet.loading / error / historyError | Android | Loading your credits / We couldn't load your credits. + Try again / We couldn't load more history. + Try again |
| wallet.offline | Android | You're offline. Your credits at {center} show again when you're back online. + Try again |
| wallet.refresh | Android | Refresh credits (a11y label) |
| wallet.stale | Android | {old center} isn't available right now. Showing {center}. (D-40) + Dismiss |
| switcher.* | Android | Choose a center / Each center keeps its own credits. Switching shows that center's balance and history. Nothing moves between centers. / Close / Showing {center}. |
| mode.* | Android | Member view / See your credits as a member. / Staff view |
| wallet.none | Android | No center yet / Your center admin will add you to a center. (01, unchanged) |

### 13. UX acceptance criteria (one test each; [A] web/schema milestone, [B] Android; ♿ accessibility)
Fixtures (read-only; **tests never write to fixture wallets**, AC-29): …0001 E2E Member `+91 90000 00001`: 10 credits at E2E Center (opening balance), 5 at E2E Center B (grant, order `E2E-FIX-B-0001`) — the two-center member; …0002 E2E Staff: staff at E2E Center + a membership there with 3 credits (Member view). **Every write scenario uses a throwaway test member** from the member pool (spec → Backward compatibility → Test data; never deleted), called "a test member" below; order IDs and literals at E2E Center follow the tester's run-scoped pattern (Test strategy → Fixtures).
- **UX-AC-1 [A]** Given a center admin at E2E Center, when they open the console, then the nav shows "Members" as a link (not "soon"); given a platform admin with 0 centers, then "Members" is disabled with "Create a center first".
- **UX-AC-2 [A]** Given members at E2E Center and E2E Center B, when the E2E Center admin opens Members, then only E2E Center members are listed with masked phones `+91 •••••• NNNN`, balance and status; the page HTML/RSC payload holds no full phone and no E2E Center B member.
- **UX-AC-3 [A]** Given the roster, when the admin searches "E2E Mem", "0001" or "+91 90000 00001", then matching rows show masked; "E" or "123" shows "Type at least 2 letters or 4 digits." with no request; a query with no match shows the no-results card with "Clear search"; empty center shows the empty card.
- **UX-AC-4 [A] ♿** Given the Add member dialog with valid fields and the consent box unchecked, when the admin presses "Add member", then no request is sent, "! Confirm that you gave the privacy notice." is under the checkbox, linked by `aria-describedby`, and focus is on the checkbox; when checked and submitted, then one membership with consent timestamp + actor exists.
- **UX-AC-5 [A]** Given a new phone, when added as a member, then the one-time PIN panel shows the PIN, "They sign in on the Wellness Pass Android app." and "Open member"; after Done the PIN is not in the DOM.
- **UX-AC-6 [A]** Given a test account that already exists (a test staff account at E2E Center, or a test member at another center), when it is added as a member at E2E Center, then the panel reads exactly "Existing Wellness Pass account, they keep their current PIN." and "{typed name} is now a member at E2E Center.", no PIN is shown, no other center, balance or other name appears anywhere on the page, and the old PIN still signs in. Given the same add with the Temporary PIN edited to `123456`, then "Choose a less obvious PIN." shows under Temporary PIN and nothing is written (`weak_pin` is checked on every add).
- **UX-AC-7 [A]** Given …0001 E2E Member (already a member at E2E Center), when their phone is added at E2E Center again, then the alert reads "This phone already belongs to a member at E2E Center." with "Open member" leading to their detail, and nothing is written (no membership, ledger or audit row).
- **UX-AC-8 [A]** Given the E2E Center admin opens …0001 E2E Member's detail (read-only), then the full phone, consent line, status `● Active`, "Balance at E2E Center" = "10 credits" and the history row "Opening balance +10" show, and the balance equals the sum of the listed entries; given …0001's E2E Center B membership id, then "This member isn't on your member list." shows and no phone is rendered.
- **UX-AC-9 [A]** Given Record subscription for a test member, when Credits is 0, 101 or 2.5, then "Enter a whole number from 1 to 100." shows and nothing is sent; with 30 and a fresh order ID, then the toast reads "30 credits added for {test member} (order {orderId}).", the balance rises by 30 and the history's first row is "Subscription +30 · Order {orderId}".
- **UX-AC-10 [A]** Given an order ID recorded for a test member at a center, when the same ID in other letter case with a trailing space is entered again there, then the Order ID error is the `order_id_taken` copy and the balance is unchanged; after that grant is voided, the same order ID is accepted.
- **UX-AC-11 [A]** Given a double click or double Enter on Add member, Record subscription, Add opening balance, Void, Pause, Resume and Edit name, then exactly one mutation (and one ledger/audit row) results and the busy label shows meanwhile.
- **UX-AC-12 [A]** Given Add opening balance for a test member, when 201 is entered, then "Enter a whole number from 1 to 200." shows; after a valid one, the button disappears; a second attempt forced via a stale page gets the `opening_balance_exists` copy.
- **UX-AC-13 [A]** Given a live subscription row of a test member, when the admin presses "Void", then the dialog shows the entry summary, "Balance now → after void", the consequence, a Reason and Cancel focused, and no below-zero pre-check line; with a valid reason the original row shows "Voided {date}" and a "Subscription voided −30" row appears; a void row has no Void button.
- **UX-AC-14 [A] (copy only)** Given `errorCopy('would_go_negative', {surface, name, center})`, then it returns exactly the §11 copy. The Void dialog renders it through the shared alert line like every other code (no component test: web Vitest is node-only; orchestrator, applying the owner's copy-only cut). No end-to-end case: 03 has no debits (AC-13).
- **UX-AC-15 [A]** Given Pause or Resume of a test member with an empty or 2-character reason, then nothing is sent and the reason error shows; with a valid reason the badge becomes `‖ Paused` / `● Active` (text + icon) and the toast confirms; while paused, Record subscription stays available with the paused info line, and Reset PIN stays available (owner Q4).
- **UX-AC-16 [A]** Given a test member at two test centers, when one center's admin renames them "E2E Tmp Member Renamed", then that center's h1 and roster show it, and the other center's admin still sees the name they entered.
- **UX-AC-17 [A]** Given a test member with no role anywhere (active, and again paused), then member detail shows "Reset PIN" with the member consequence ("…one PIN at all their centers…"); given a test member who is also staff at another center, then no Reset PIN button shows and the text is exactly "To reset this member's PIN, ask a platform admin.", with no mention of the other center, role or name (owner Q1).
- **UX-AC-18 [A]** Given the Staff page or person detail Reset PIN dialog for any staff member (member somewhere or not), then the consequence includes exactly "If they are also a member somewhere, this PIN is used there too." and never "This PIN is also used for their member account."; no membership read is made for it (owner cut).
- **UX-AC-19 [A]** Given each 03 code in §11 (forced via doubles or fixtures), then its exact copy appears at the stated location ("!" for errors, none for info) and values are kept unless §11 says otherwise.
- **UX-AC-20 [A]** Given no network, then the banner shows and every 03 submit and "+ Add member"/Search is disabled; values typed in an open dialog are kept.
- **UX-AC-21 [A] ♿** Given keyboard only, when the admin goes Members → Search → a row → Record subscription / Opening balance / Void / Pause / Resume / Edit name / Add member, then each is reachable by Tab/Enter, focus order is fields → primary → Cancel, focus is trapped, Esc closes, focus starts on the first field (Cancel for Void and Pause), returns to the trigger on close (to the history h2 after a void), and every control shows the 2 px green focus ring.
- **UX-AC-22 [A] ♿** Given one axe pass per page (Members roster and member detail, each in its default loaded state; owner cut: not every state), then axe reports 0 serious/critical violations; on those pages text contrast ≥ 4.5:1, table headers are `<th scope>`, the search has a label, and status badges and quantities carry text (badge text; "30 credits added" hidden text), never colour alone. (Dialog labels and focus: UX-AC-4, UX-AC-21.)
- **UX-AC-23 [B]** Given …0001 E2E Member with E2E Center selected (read-only fixture), when they sign in on Android, then the wallet shows "E2E Center", "10 shakes left", `● Active` and "History at E2E Center" with "Carried over from your old card +10"; no reason or actor is shown.
- **UX-AC-24 [B]** Given …0001 E2E Member (E2E Center 10, E2E Center B 5), when they tap "Change center" and choose E2E Center B, then the hero shows "5 shakes left" with "E2E Center B" named in the hero and history header, and history shows "Plan added +5 · Order E2E-FIX-B-0001"; the chooser shows names and status but no balances; after an app restart E2E Center B is still selected. (Selecting writes only the device preference, never a wallet.)
- **UX-AC-25 [B]** Given …0002 E2E Staff in Member view (one membership, at E2E Center), then no "Change center" control exists.
- **UX-AC-26 [B]** Given a test member whose membership is paused at the selected center, then the wallet shows "‖ Paused at E2E Center" with the explanation line and the balance, and the pause reason appears nowhere.
- **UX-AC-27 [B]** Given a test member with 0 credits and no entries, then "0 shakes left", "Ask E2E Center to add credits when you buy your next plan." and the empty-history card show; given a test account with no membership, then "No center yet" shows.
- **UX-AC-28 [B]** Given …0001 with the wallet loaded, when the device goes offline, then the banner shows and the hero and history are replaced by "You're offline. Your credits at E2E Center show again when you're back online." with "Try again", no balance number or history row remains on screen (no cache, owner cut), and "Sign out" is reachable; when the connection returns, then "10 shakes left" shows again without a tap. Given offline on first load, then the same offline card shows.
- **UX-AC-29 [B]** Given …0002 E2E Staff (staff + member at E2E Center, read-only), when they sign in, then Staff home shows (default) with a "Member view" card; tapping it shows the wallet with a "Member view" pill, "E2E Center", "3 shakes left" and "Staff view"; after an app restart Staff home shows again. Given staff with no membership, then no "Member view" card.
- **UX-AC-30 [B] ♿** Given TalkBack on the wallet of …0001, then reading order is banner → header (brand, Staff view when present, Sign out) → greeting → center row ("Change center, current E2E Center") → hero as one item ("10 shakes left at E2E Center") → status (read as text) → history header → rows as one item each ("Carried over from your old card, 3 December 2026, 10 credits added") → Show more; every control has a label and role.
- **UX-AC-31 [B] ♿** Given the wallet, switcher and Member view controls, then every touch target is ≥ 48 dp (switcher rows ≥ 56 dp), switcher rows expose `radio` role and checked state, choosing a center announces "Showing E2E Center B." and moves accessibility focus to the center name, and status is text + icon.
- **UX-AC-32 [A+B] ♿** Given any screen with a balance (roster row, detail, wallet), then the center's name is visible on the same screen, and no screen shows a total across centers or the words "transfer"/"move credits".
- **UX-AC-33 [A]** Given an admin viewing their own membership (a test admin attached as a member by another admin), then the roster row and h1 show "You", the detail shows "This is your own membership. Another admin must record your credits or change your status or name.", and no Record subscription, Add opening balance, Void, Pause/Resume, Edit name or Reset PIN control is rendered; a forced call of any of those actions returns the `forbidden` copy and writes nothing (D-41, owner Q2).
- **UX-AC-34 [A] (spec addition, owner 3 Dec)** Given page = MAX_PAGE and 951 rows returned, then no Show-more control is rendered and the cap line shows its exact copy; given 950 rows, neither shows. Proof: Vitest on `showMoreState` plus exact-copy asserts for `members.cap` and `member.history.cap`; no e2e.


## Role reconciliation (designer ↔ architect)

1. **New error codes** (§11): `consent_required`, `already_member` (+ `membershipId`), `invalid_quantity`, `invalid_order_id`, `order_id_taken` (+ normalised `orderId`), `opening_balance_exists`, `would_go_negative`, `already_voided`, `not_voidable`; reuse `no_change`, `not_found`, `reason_required` for the new actions. Names are proposals.
2. **Roster read:** per-membership display name, masked-able phone, balance (SUM), status, pending-PIN flag, created_at; server-side search by name contains / phone digits (contains or suffix: decide), page size 50, p95 target from intent #5.
3. **Detail read:** consent timestamp + actor display name; pause date + reason; `has_live_opening_balance`; `canResetPin` (O-2 evaluated in SQL, without revealing why); history rows with type, quantity, created_at, order ID, reason, actor display name (or role fallback), `voided_by_entry_id`/`voids_entry_id` so the UI can tag voided rows and hide Void.
4. **Member (Android) read:** a view of own memberships (center name, location, status — no pause reason) and own ledger per center **without `reason` and `actor`**; decision on memberships at a **deactivated center** (show read-only vs hide; UX assumes hide + stale notice).
5. **Staff Reset PIN sentence:** a boolean "this person has a membership at this center" on the staff row/detail read.
6. **Edit name:** confirm no reason is required (intent lists it as audited only).
7. **Existing-account add:** confirm the typed name becomes the membership display name and the global profile name is untouched (O-1), and that `weak_pin` is not raised when the PIN is unused.


**Architect settlement:**

1. **Codes:** all nine accepted with the designer's names (`invalid_quantity`, `would_go_negative` instead of my drafts `invalid_credits`/`insufficient_balance`; 04 reuses `would_go_negative`). Extras: `already_member` +`membershipId`, `order_id_taken` +`orderId`, `would_go_negative` +`balance`. `not_voidable` is decided before the claim (not stored).
2. **Roster:** accepted as listed. **Phone search = last digits (suffix), ≥ 4 digits**; a full number also matches. Reason: matches the masked display and the "last 4 digits" hint; "contains" lets an admin probe arbitrary digit runs for no user benefit.
3. **Detail:** consent time + actor (name only where RLS already allows, else role fallback via `consent_actor_role`); pause date (`status_changed_at`) + reason (`membership_status_changes`, admin-only); `has_live_opening_balance` on `member_roster`; `can_reset_pin` via `member_reset_permission` (boolean only, no reason); history via `ledger_history` + `credit_ledger_notes`; actor names from `profiles` under 02 RLS, never stored → D-23 untouched; void links via `voids_entry_id` / `voided_by_entry_id`.
4. **Android read** without reason/actor: enforced by schema (D-36: reasons/actors live in admin-only tables). **Deactivated center: confirmed hidden** (D-40); the app's stale-center notice applies.
5. **Staff Reset sentence:** owner cut (3 Dec): the generic sentence always; no flag, no read.
6. Edit name: **no reason** (confirmed). Existing account: typed name becomes this center's display name only (confirmed). **`weak_pin`: changed** — validated on every add, used or not (02 oracle rule); the client always prefills a valid PIN, so users rarely see it.
7. **O-2 leak:** real but inherent to O-2 — any rule that depends on roles elsewhere leaks that bit through its outcome (hiding the button or a `forbidden` on submit). Size: one bit ("holds a staff/admin role somewhere or is a platform admin"), no center, no name. The only leak-free rules are worse: (a) center admins reset any member → a center admin could set the PIN of another center's admin and sign in as them (privilege escalation; reject); (b) only platform admins reset member PINs → no leak, but every forgotten PIN needs the platform admin. **Owner accepted (Q1, 3 Dec):** the bit stays; neutral copy "To reset this member's PIN, ask a platform admin."
8. **Owner cuts (3 Dec):** no UI below-zero pre-check in the Void dialog (`would_go_negative` proven at SQL level only, AC-13); no Android offline caching; generic staff Reset PIN sentence; one axe pass per page.


## Test strategy
(tester, 3 Dec; revised after the architect/designer revision and the owner's 3 Dec decisions: Q1/Q2/Q4 accepted, Q3 rejected (D-38, never delete), D-43 gate, cuts.) Suites: **pg** pgTAP `supabase/tests/` · **fn** Deno `supabase/tests/functions/` · **vt** Vitest (domain; web `lib/**`, node env) · **jx** jest-expo · **pw** Playwright `apps/web/e2e/` · **mo** Maestro · **sh** `scripts/tests/` (`*.test.sh` + node:test `*.test.ts`). Every test joins regression and is run red before its step's code. Where: **PR** = CI ephemeral stack (mo only with `mobile-e2e`, D-07) · **N** = also hosted-dev nightly (fn needs `console-admin-members.test.ts` in the regression file list, builder) · **L** = ephemeral only · **S** = `@smoke`, read-only · **M** = manual, R1 staging checklist. vt/jx/sh run locally; pg/fn/pw/mo go red → green in CI only (D-08).

### 1. AC → test map
New: pg `0016_memberships`, `0017_ledger`, `0018_history_guards`, `0019_member_functions`, `0020_isolation_03` (+ `test-utils/isolation_prelude_03.psql`), `0021_reset_pin_03`, `0022_grants_03` · fn `console-admin-members` · vt `packages/domain/src/{credits,members,ledgerCopy}.test.ts`, `apps/web/lib/{console-nav,console-actions-members,member-roster-query,staff-reset-reads}.test.ts` · jx `components/{MemberWallet,LedgerList,CenterSwitcher}.test.tsx`, `lib/useMemberCenter.test.ts` · pw `members`, `member-detail`, `members-own`, `members-reset`, `members-errors`, `members-a11y`, `characterization-03` · mo `member-wallet`, `member-wallet-states`, `staff-member-view`, `scripts/member-wallet.js` · sh `fixture-wallets.test.ts`, `assert-dev-db-url.test.sh`, `seed-volume-guard.test.ts`, `volume-timing.test.sh`, `mobile-native-unchanged.test.sh`, `supabase/tests/migrations/03_down.test.sh` (+ `__fixtures__/mobile-fingerprint-02.json`, `mobile-native-02.json`). **Appended** (existing cases untouched): fn `admin-sql-concurrency`, `seed-fixtures`, `zz-functions-log`; jx `HomeScreen`, `routing`; pw `smoke`, `console-shell`.

| AC | Tests (file: cases) | Where |
|---|---|---|
| 1, 2 | pg 0019: rows, consent fields, display name, `must_change_pin`; attach leaves profile name, PIN, lockout untouched; exactly 1 `member.created`/`member.attached` row whose `after` has `consent_confirmed:true`, `notice_version:'r1-draft'` and no name/phone/PIN. fn: GoTrue user, `BCRYPT_COST`; attach creates no GoTrue user; temp PIN absent from responses, `idempotency_keys`, audit; `weak_pin` on attach too; `after.notice_version` = `PRIVACY_NOTICE_VERSION` | PR; fn N |
| 3 | pg 0016 consent columns NOT NULL → 23502; 0019 `consent_required`, 0 rows/audit; fn consent false/missing → 400, 0 GoTrue users for that phone; pw UX-AC-4 | PR; N |
| 4 | pg 0016 unique `(user_id, center_id)`; 0019 `already_member` + `membershipId`; pw UX-AC-7 | PR; N |
| 5, 19 | pg 0019 actor × center per action (CA own/other/inactive, PA active/inactive/unknown, staff, member, pending-PIN actor); fn forbidden → 0 GoTrue users, `center_inactive` at a deactivated throwaway center; pg 0020 admin reads at inactive C | PR; fn N |
| 6, 7 | pg 0019 `no_change`, `invalid_name`, `reason_required` both ways, `status_changed_at`, 1 status-change row, audit before/after without name, balance untouched; pw UX-AC-15/16 | PR; N |
| 8, 9 | pg 0016/0017: INSERT/UPDATE/DELETE/TRUNCATE as anon, authenticated, service_role → 42501; owner UPDATE outside AC-6/7 columns → 42501. **pg 0018 (D-38):** `delete from auth.users` and `delete from public.profiles` of a user with a membership (and of one with ledger, notes, status-change and subscription rows) → 23503, then a snapshot of all five tables, `profiles` and `auth.users` is unchanged; owner DELETE and TRUNCATE on each table → 42501; catalog: every FK into the five tables has `confdeltype = 'r'`; a user with no membership still deletes (the 5xxxx teardown path). No cascade case | PR |
| 10, 11 | pg 0017/0019: 1–100; order ID trim/case/64/control chars/A-13 pattern; `order_id_taken` + `orderId`; same ID at another center ok; reusable after void; grant on a paused membership ok. fn `credits` 2.5 / `"30"` → `invalid_quantity`, no SQL call; pw UX-AC-9/10 | PR; N |
| 12 | pg 0019: 1–200 + reason; **while paused ok** (O-5); 2nd live → `opening_balance_exists`; after its void a new one ok; pw UX-AC-12 | PR; N |
| 13 | pg 0019: void = −quantity referencing the original, original row unchanged, `subscriptions.voided_at` set, 1 `credit.voided` row, `already_voided`, `not_voidable`. `would_go_negative` + `balance`: as owner inside the rolled-back test, `alter table credit_ledger disable trigger credit_ledger_reserved_types`, insert a `debit`, call `admin_void_entry` → code, 0 rows written. pw UX-AC-13 | PR; N |
| 14 | fn `admin-sql-concurrency` append, 20 iterations each: 2 voids of one entry → ok + `already_voided`; grant ∥ void ∥ OB on one wallet → SUM = committed entries, never < 0; 5 identical concurrent grants → 1 row. pg 0017: a raw owner insert without `FOR UPDATE` is still checked | L; PR |
| 15 | pg 0017, one case each (trimmed): balance < 0 → 23514; `debit`/`refund` → 22023; void of wrong type, wrong amount, other membership → 23514; 2nd void → 23505; 2nd live OB → 23505. Not tested (owner cut): grant↔subscription match, notes presence | PR |
| 16 | pg 0019 replay → identical body, `idempotency_conflict`, every action; fn 5× sequential + 5× concurrent per action → 1 entry, ≤ 1 subscription, 1 audit row, identical bodies | PR; fn N |
| 17 | pg 0019: 1 audit row per success, 0 on error/forbidden/rollback; each function-written ledger row has exactly 1 audit row, `object_id` = entry id; order ID `+919000012345` → `invalid_order_id`; fn seed-fixtures: each fixture ledger row has 1 audit row. **Not on volume:** the volume seed writes its own audit rows, so a check there proves nothing | PR; L |
| 18 | pg 0019: CA and PA, each with a membership at the center: grant, OB, void, pause, resume, rename on their own → `forbidden`, 0 rows, 0 audit; the same call by another admin → ok (guard). fn: same through `console-admin` → 403. pw UX-AC-33 | PR; N |
| 20–22 | pg 0020: every matrix cell, incl. the `my_memberships` row (own for M/MAB/M2/SM; 0 for S, CA, CB, PA, T, MC) and `member_roster`; writes; EXECUTE; its own guard (11 personas × every 03 table/view); MC hidden, visible after in-test reactivation; `profiles` of M = 0 for CA/CB/PA. fn member REST: `subscriptions`, `credit_ledger_notes`, `membership_status_changes` → []; `ledger_history` has no reason/actor column; `/rest/v1/rpc/can_reset_pin` → 404. pw UX-AC-6 | PR; N |
| 23 | pg 0022: `table_privs_are` × anon/authenticated/service_role on 5 tables + 4 views; type USAGE; new definer functions EXECUTE service_role only; trigger functions no EXECUTE for public/anon/authenticated; new `private` helper grants; 0 new sequences. §3 #1 | PR |
| 24 | pg 0020 roster columns, balance, `has_live_opening_balance`, pending flag; vt `members` (`memberSearch`) + member-roster-query (`ilike` escaping of `% _ * \`, phone suffix, 50/page, masked before render); pw UX-AC-2/3 | PR; N |
| 25 | pg 0017 roster = `my_memberships` = SUM after every write; fn SUM = sum of response deltas; fn seed-fixtures fixture balances = SUM (read-only). Not re-checked on volume | PR; L |
| 26 | **pg 0021 decision table** (Q2/Q4), actor CA@A / PA → expected: member only, active ok/ok · member only, paused ok/ok (Q4) · member + staff@A ok/ok (02) · member + staff elsewhere forbidden/ok (O-2) · member + revoked staff elsewhere ok/ok · member + CA elsewhere forbidden/ok · staff@A only ok/ok (02) · member + PA forbidden/forbidden · actor's own membership forbidden/forbidden (Q2) · membership only at B `not_found` · actor CA@B forbidden. Each row asserts the `admin_reset_pin` result **and** `can_reset_pin` (actor's session) **and** `member_reset_permission` = (result = ok). fn: CA resets a member → lockout cleared, sessions gone, `must_change_pin`. pw UX-AC-17/18 | PR; N |
| 27 | jx MemberWallet, CenterSwitcher, useMemberCenter (key `wp_member_center:<userId>`, stale id → first by name, never in a request); routing append; mo member-wallet | PR; mo L |
| 28 | jx HomeScreen/routing append (Member view card only with ≥ 1 membership; staff default on each launch); mo staff-member-view; **sh mobile-native-unchanged:** `expo.version` = the 02 value and runtime policy `appVersion`; `npx expo-updates fingerprint:generate --platform android` = `mobile-fingerprint-02.json` (recorded from the 02-B release commit); native deps + `app.json` plugins = `mobile-native-02.json` always; CLI missing → prints `FALLBACK`, snapshot only | PR; mo L |
| 29 | sh fixture-wallets (pure `planFixtureWallet`, live entries only: [] → write; voided target alone (no live entries) → write; live = target → none; live = target plus a void pair → none; extra live grant, other amount/order ID, extra live OB → drift + membership id only). fn seed-fixtures append, **read-only on wallets**: after seed + re-seed …0001 = 10 @ E2E Center (1 live OB) + 5 @ E2E Center B (1 live grant `E2E-FIX-B-0001`), …0002 = 3 @ E2E Center; re-seed adds 0 ledger and 0 audit rows; ids stable. No write-then-void case | PR; L |
| 30 | sh assert-dev-db-url (accepts dev pooler/direct and local; exit 3 for other refs, look-alike hosts, two hosts, query string, other port/db; never prints URL or password); sh seed-volume-guard (`seed-volume.ts`, `volume-timing.test.sh` call the guard before any connection: `no-network.mjs` preload + `psql` stub on PATH → 0 calls on a refused URL); sh volume-timing (below) | PR; N dev |
| 31 | whole 01/02 suite + §3 | all |
| 32 | Stopwatch: create + grant ≤ 2 min; member signs in on a real Android phone, sets PIN, sees the right balance at the right center; evidence `sdlc/releases/R1/` | M |
| UX-1 | vt console-nav (Members link for CA/PA; disabled "Create a center first"); pw console-shell append (CA link; PA 0 centers L only) | PR; N |
| UX-2, 3 | pw members (CA …0003 @ E2E Center: …0001 listed once with 10, never 5; a pool member at a throwaway center absent; HTML + RSC hold no `90000\s?\d{5}`; "E2E Mem", "0001", "+91 90000 00001"; short query → 0 requests; empty and no-results cards at a throwaway center) | N |
| UX-4–7 | pw members (consent unchecked → 0 requests, focus, `aria-describedby`; new panel, PIN gone after Done; existing account = pool staff and pool member of another throwaway center: exact panel copy, nothing of the other center, old PIN signs in (1 paced pin-login), `123456` → `weak_pin`, nothing written; …0001 → `already_member` + Open member, 0 rows) | N |
| UX-8 | pw member-detail, …0001 read-only: full phone, consent line, "Balance at E2E Center" 10 = row sum; its B membership id → not-visible copy, no phone | N |
| UX-9, 10, 12, 13, 15, 16 | pw member-detail on pool members at throwaway centers (UX-12 stale second tab; UX-13 no below-zero line; UX-15 Reset PIN stays while paused; UX-16 two throwaway centers as PA) | N |
| UX-11, 19, 20 | pw members-errors: double click/Enter per dialog → 1 audit row, busy label; reachable codes (`already_member`, `order_id_taken`, `opening_balance_exists`, `already_voided`, `no_change`, `reason_required`, client `invalid_quantity`/`invalid_order_id`, `center_inactive`/`forbidden` by deactivating/revoking at a throwaway center mid-dialog); offline. vt errorCopy: every §11 code × surface, incl. unreachable `would_go_negative`, `not_voidable` | PR; N |
| UX-14 | vt errorCopy only: `errorCopy('would_go_negative', {surface, name, center})` = §11 copy exactly. No owner-db Playwright route, no e2e | PR |
| UX-17 | pw members-reset: pool member, no role (active, then paused) → "Reset PIN" + member consequence; pool member who is staff at another throwaway center → no button, exactly "To reset this member's PIN, ask a platform admin.", no center/role/name; dialogs cancelled | N |
| UX-18 | pw members-reset: Staff page and person-detail Reset dialog for …0002 (member) and a 5xxxx staff (not a member) → contains the generic sentence, never "This PIN is also used for their member account."; vt staff-reset-reads (static: staff page, person detail, `PersonRowActions` reference no `center_memberships`/`member_roster`/`member_reset_permission`) | N; PR |
| UX-21, 22, 32 | pw members-a11y: keyboard path, trap, focus return (history h2 after void), 2 px ring; **one axe pass per page** (roster; detail of …0001; default loaded state) → 0 serious/critical; `<th scope>`, search label, hidden "credits added"; center name beside every balance; no "transfer"/"move credits"/total. jx same for wallet + chooser | PR; N |
| UX-23–27 | jx every state, labels via `ledgerCopy`, no reason/actor; mo member-wallet (…0001 read-only: "10 shakes left", "Carried over from your old card"; switch → "5 shakes left", "Plan added", "Order E2E-FIX-B-0001"; chooser names + status, no balances; restart keeps B); mo member-wallet-states (pool member: 0 memberships → "No center yet"; script attaches + grants → pull-to-refresh shows it; pause → "Paused at …", reason absent); UX-25 in staff-member-view | PR; mo L |
| UX-28 | jx MemberWallet: offline after a load → no balance number or history row in the tree, offline card, Try again, Sign out reachable; reconnect → re-read without a tap; first-load offline → same card. mo member-wallet-states (…0001, airplane mode) | PR; mo L |
| UX-29 | mo staff-member-view (…0002: Staff home → Member view pill, "3 shakes left" → Staff view → restart → Staff home; …0005: no card); jx | PR; mo L |
| UX-30, 31 | jx order, labels, roles, `radio` + checked, ≥ 48/56 dp, announcement + focus call; TalkBack | PR; M |
| UX-33 | pw members-own: pool admin (CA at a throwaway center, attached there as member by PA; 1 paced pin-login): "You" on row and h1, exact own-membership line, none of the six controls nor Void rendered. Forced call: AC-18 (pg, fn) + vt `forbidden` copy | N |
| Smoke | pw smoke append: signed-out `/console/members` → `/login`; anon REST on `member_roster`, `my_memberships`, `ledger_history` → 401/42501, no rows | S |

**Volume (AC-30, nightly b, dev only).** `seed-volume.ts` and `volume-timing.test.sh` run `scripts/assert-dev-db-url.sh "$DEV_DB_URL"` before any connection (else exit 3, nothing sent). Seed: centers `vol-a`/`vol-b`; 2,000 members `+91 90000 20000…21999` "E2E Vol 0001…2000"; probe admin `+91 90000 29990` (center_admin at both, `FIXTURE_PIN`); all volume users are created through the GoTrue admin API (as `seed-fixtures.ts`), never by psql inserts into `auth.users`; `seed-volume.sql` as owner, idempotent (stops at ≥ 50k vol rows): 2,200 memberships (1,200 A, 600 B, 200 both), ~23 entries each, member 0001 @ vol-a 300 entries. Timing: counts (≥ 50k ledger rows, ≥ 2k members, 2 centers) asserted first, so a short seed fails; 2 pin-login sign-ins (probe admin, member 0001); T1–T5: 3 warm-ups + 30 × `begin; set local role authenticated; set local request.jwt.claims …; explain (analyze, format json) …; rollback;` → p95 Execution Time ≤ 50 ms (gate), HTTP times reported; T6 20 × `ledger.grant` (member 1999, `VOL-T6-<runId>-<n>`) p95 ≤ 1.5 s; `test-results/timing.txt`. Modes (P-9, owner 3 Dec: warn and pass): with no arguments `volume-timing.test.sh` runs `--self-test` (p95 maths, no connection; the PR run); the nightly runs `--full`, which also runs `scripts/assert-dev-ref.sh "$SUPABASE_URL"` and requires its ref to equal the `DEV_DB_URL` ref before any pin-login or console-admin call (else exit 3). Only `--full` with an empty `DEV_DB_URL` prints `NOT RUN` and exits 0; a guard refusal (exit 3), a short seed or a p95 breach always fails. R1 release evidence must include one green `--full` run. No AC-17/AC-25 checks on volume.

### 2. Characterization first (green on current code, before step 1)
- vt `console-nav.test.ts`: `navFor` today, CA/PA × with/without center (Centers PA-only, Staff `needsCenter`, Members/Credits/Queue/Settings `soon`); the Members-link case is a separate red test. Gap: `nav.ts` has no unit test [Certain].
- pw `characterization-03.spec.ts`: Add staff / Add center admin dialogs (title, fields, helper copy, no consent box); Reset PIN consequence on person detail (only the Staff row is asserted today, `staff.spec` `RESET_BODY`) [Certain: grep].
- sh `mobile-native-unchanged.test.sh` with both `__fixtures__` recorded from the 02-B release commit, before any 03-B code.
- Already covered: `console-admin` account path (`console-admin.test.ts` attach l.632, compensation l.753/767, orphan l.795, A-40 l.816/834), `admin_reset_pin` (0010, 0011, 0014), seed (`seed-fixtures`, `seed-guard`), mobile branches (`HomeScreen`, `routing`), `ConfirmWithReasonDialog`/`OneTimePinPanel` (staff, people, console-a11y specs), sync (`domain-sync.test.sh`).

### 3. Changes to existing tests (owner approval; each checked against the file)
| # | Test | Exact change | Label |
|---|---|---|---|
| 1 | `0009_grants_02` l.83–88 | `authenticated` EXECUTE array gains `can_reset_pin`, `my_member_center_ids` (sorted; exact equality kept) and its description; service_role list l.89–97 untouched (new helpers in 0022) | same |
| 2 | `0008_isolation_matrix` | `iso_covered_elsewhere` gains the 5 tables → `0020_isolation_03.test.sql`; comment l.136 "(none in 02)" → "(03: 0020)"; `plan(278)` unchanged | same (0020's guard, written first, covers every cell) |
| 3 | `functions/seed-fixtures.test.ts` | append read-only AC-29 cases; the 5 existing cases unchanged ("seed writes no audit rows" measures a re-seed, which must still write 0) | stricter |
| 4 | `HomeScreen.test.tsx`, `routing.test.tsx` | no assertion change (the fake returns [] for `my_memberships`); if `HomeScreen` gains a required prop, the 3 render calls add `memberships={[]}` | same |
| 5 | `signin-member.yaml` l.21, `access-changed.yaml` l.36 | `assertVisible: "No center yet"` → `"E2E Center"` + `"10 shakes left"` (…0001) / `"E2E Center"` + `"3 shakes left"` (…0002 after revoke); other steps kept; "No center yet" keeps on-device coverage in `member-wallet-states` | same |
| 6 | `console-shell.spec.ts` | none: no "Members · soon" assertion [Certain] | — |
| 7 | Reset copy (`staff.spec` l.36/101 `toContainText(RESET_BODY)`, `console-a11y`, `people.spec`) | none: an added sentence keeps them green [Certain] | — |
| 8 | `functions/test-utils/personas.ts`, `e2e/global-teardown.ts`, `e2e/test-utils/admin-db.ts` | before any user delete, check `center_memberships`: a hit = failure "D-38 rule break", no delete, no retry (delete errors still fail, as now); add pool helpers (`+91 90000 6xxxx–9xxxx`, random, `profiles` pre-check ≤ 5 retries, "E2E Tmp Member <runId> <n>", never in the delete list or users ledger); 5xxxx create/delete and `trackUserByPhone` unchanged | stricter |
| 9 | `packages/domain/src/errorCopy.test.ts` | `API_CODES` + `APPLICABLE` gain the 9 codes (exact equality with `ERROR_CODES` kept) | stricter |
| 10 | `scripts/tests/domain-sync.test.sh` l.5 | `phone.ts pin.ts slug.ts` + `credits.ts members.ts` | stricter |
| 11 | `apps/web/lib/error-copy.test.ts` (UX-AC-25) | adds a `SECTION_11` table: §11 rows for the 9 new codes (10 rows; `invalid_quantity` ×2); the every-code check and exact-copy cases cover §10 + §11 | stricter (owner 3 Dec, during A2) |
| 12 | `supabase/tests/0009_grants_02.test.sql` l.150/153 | exact policy sets on `centers` and `auth_pins` gain `centers_select_member` and `auth_pins_select_members` (still exact match) | same (owner 4 Dec, during A4) |
No edit but wider: 0011/0015 `nonempty_reads` and 0001/0002/0004/0013 generic checks now include 03 relations. 0010 `not_found` targets hold no membership [Likely; proven when M2 lands]. 0007 l.119–122 keeps `audit_reason_required` by name. **Nothing weaker.**

### 4. Fixtures and pools (docs/test-data.md)
- **Seeded, read-only:** …0001 10 @ E2E Center (1 live OB) + 5 @ E2E Center B (1 live grant `E2E-FIX-B-0001`); …0002 3 @ E2E Center (1 live OB; Member view fixture); …0003–…0005 no membership. **No test writes to a fixture wallet**, seed-fixtures included.
- **Member pool `+91 90000 6xxxx–9xxxx`, never deleted:** every user who ever gets a membership (incl. staff/admins attached as members), random with a `profiles` pre-check. Memberships go to throwaway centers `e2e-tmp-<runId>-<n>` (deactivated after the run), not fixture centers (only stored refusals touch fixtures, UX-AC-7). fn console-admin-members logs the pool count each nightly and fails at ≥ 36,000 (90 %).
- **Deletable `+91 90000 5xxxx`:** never gets a membership; deleted as in 02; a membership hit or 23503 is reported as a rule break.
- pgTAP personas `+91 90000 030xx`, in-transaction, rolled back; the db job runs no seed.
- mo (L): `scripts/member-wallet.js` (localhost guard as `fixture-pin.js`) creates pool members "E2E Tmp Maestro Member <n>" and attaches/grants/pauses through the real SQL functions; **never deletes**. `fixture-pin.js` unchanged (its 5xxxx temps never get a membership).
- Volume `+91 90000 2xxxx` + `29990`, dev only, never deleted. Emails `@users.wellnesspass.invalid`/`.test`. Hosted runs serialised (N = 1); staging skips service-key tests (`hasServiceKey()`); prod `@smoke` only.

### 5. Manual and limits
- M (R1 staging): AC-32 stopwatch; UX-AC-30/31 TalkBack on a real phone; final privacy-notice text (tests pin `r1-draft` + placeholder).
- `would_go_negative` is unreachable end to end in 03: SQL-level only. UX-AC-14's Void-dialog clause was dropped (copy-only).
- AC-14 is sampled (20 iterations per race). AC-30 waits for the `DEV_DB_URL` secret. AC-28's baseline = the 02-B release commit (orchestrator confirms which).
- CI ≈ +1 min db, +1 min functions, +3–4 min web-e2e → probably 2 Playwright shards (`ci.yml`, builder).

## Proposed architecture changes (lock held; applied after the spec gate)
Edits to `sdlc/product/architecture.md`:
1. **Core entities:** replace "Member (global identity) 1─* CenterMembership … CreditLedger (member_id + center_id; append-only)" with: "Member (global identity, `profiles`) 1─* CenterMembership (per center: own display name, phone copy, status active/paused, consent record) *─1 Center · Subscription (per membership; source `external`, order ID unique per center among non-voided) · CreditLedger (per membership; append-only; types grant, grant_void, opening_balance, opening_balance_void, debit, refund) + CreditLedgerNotes (reason, actor; admin-only) · MembershipStatusChange (pause/resume reason; admin-only)".
2. **Auth & permissions, first bullet:** replace "The center admin creates the member after checking the phone in person; activation code + PIN set-up arrive in 03." with "The center admin (or platform admin) creates the member after checking the phone in person and hands over a temporary PIN; the member sets their own PIN at first sign-in (D-21, D-39). There is no activation code. An existing account is attached and keeps its PIN."
3. **Roles bullet, append:** "Member PIN reset (O-2, D-39): a center admin may reset a person who has a membership at their center and no staff/center_admin/platform_admin role anywhere; anyone else follows the role rule; platform admins may reset any non-platform-admin at the center. The console asks `can_reset_pin` (boolean only). Admins never write to their own membership (D-41)."
4. **Cross-cutting → Credits, append:** "Balance is derived (no stored balance). Every ledger write locks the membership row `FOR UPDATE` first (lock order: idempotency key → membership → subscription); a `BEFORE INSERT` trigger re-checks non-negative balance, void shape (whole entry, once) and one live opening balance; `debit`/`refund` are rejected by a separate trigger (`credit_ledger_reserved_types`) that 04/05 drop. Grants 1–100, opening balance 1–200 (one live per membership). Reasons and actors live in `credit_ledger_notes` (admin-only); members read `my_memberships` and `ledger_history` (no reason, no actor) (D-35, D-36)."
5. **Membership validity bullet, append:** "Pause and resume both need a reason; reasons are in admin-only `membership_status_changes`; members see only the status. Grants and opening balances are allowed while paused (O-5). Memberships at an inactive center are hidden from the member until reactivation (D-40)."
6. **Database grants, append:** "Ledger-family tables (`center_memberships`, `subscriptions`, `credit_ledger`, `credit_ledger_notes`, `membership_status_changes`): SELECT only for `authenticated` and `service_role`; writes only in definer functions. They are never deleted: every FK into them is `ON DELETE RESTRICT` and a trigger blocks DELETE/TRUNCATE, so a person with a membership cannot be deleted (D-38). D-24 helpers add `my_member_center_ids()` and `can_reset_pin()`. Member own-row template: `user_id = (select auth.uid()) and not (select private.pin_change_pending()) and center_id in (select private.my_member_center_ids())`."
7. **Release policy 2(b), replace:** "(b) query timing on the dev volume seed (`scripts/seed-volume.*`: 2 centers, 2,000 members, ≥ 50k ledger rows; `+91 90000 2xxxx`): DB execution p95 ≤ 50 ms for wallet, history, roster and search; `console-admin` grant p95 ≤ 1.5 s; dev only (`DEV_DB_URL`)."
8. **Test data line:** add "Volume members use `+91 90000 2xxxx` (dev only, guarded by `assert-dev-db-url.sh`). Tests never write to fixture wallets. Any test user that gets a membership comes from `+91 90000 6xxxx–9xxxx` and is never deleted; `5xxxx` stays the deletable range and never gets a membership."
9. **Stack → apps/mobile, append:** "Member mode shows the wallet of one center at a time; the member's chosen center is a device UI preference (`wp_member_center:<userId>`, SecureStore), never authZ; staff get a Member view, staff mode stays the default."
10. **Decision log rows (03):**
   - D-35 Wallet = append-only ledger per membership; balance = SUM, not stored; membership row lock + `BEFORE INSERT` trigger enforce non-negative, whole-entry single voids and one live opening balance; debit/refund reserved for 04/05 | No second source of truth; SUM is sub-ms at R1 volume; 04 inherits a proven lock | 03
   - D-36 Ledger reasons/actors in admin-only `credit_ledger_notes`; pause reasons in admin-only `membership_status_changes`; members read through `my_memberships`/`ledger_history` | O-5 (extended to voids by UX) enforced by the DB, not the app; column grants cannot differ by row | 03
   - D-37 Per-membership display name + phone copy (composite FK, on update cascade) on `center_memberships`; center admins never read member `profiles` | O-1: a center never sees another center's name for the person | 03
   - D-38 Memberships and wallet history are never deleted: all FKs into them `ON DELETE RESTRICT`, DELETE/TRUNCATE blocked by trigger for every role incl. the owner; deleting the account of anyone with a membership fails. Tests use a never-deleted member pool (`+91 90000 6xxxx–9xxxx`) | Owner 3 Dec (rejected a cascade on account deletion): credits change only through ledger entries, with no exception. Accepted: test members accumulate on dev/staging; a future erasure request needs its own design | 03
   - D-39 Member onboarding = 02 account path (temporary PIN, forced change, attach keeps PIN); no activation code; member PIN reset per O-2 | Owner 3 Dec; supersedes the 01 "activation code" note | 03
   - D-40 Memberships at an inactive center are invisible to the member until reactivation; credits kept | "Inactive centers grant nothing" applied to members; avoids a closed-center state in the app | 03
   - D-41 Admins never write to their own membership (ledger, status, name) | Separation of duties for credits (owner 3 Dec) | 03
   - D-42 Consent (O-7) stored on the membership (time, actor, actor role, notice version `PRIVACY_NOTICE_VERSION`) and in the create/attach audit row | Proves which notice was given; NOT NULL makes consent mandatory in the DB | 03
   - D-43 Nightly (b) timing gate = DB execution p95 ≤ 50 ms (EXPLAIN ANALYZE as `authenticated` with real session claims) on the dev volume seed; HTTP reported; `console-admin` grant p95 ≤ 1.5 s; `DEV_DB_URL` only after `assert-dev-db-url.sh` | Owner 3 Dec; runner→Mumbai network cannot be separated from server time | 03
11. Header: `Updated: <merge date> (03 A: memberships, ledger, wallet)`.

## Risks & areas of concern (ranked)
1. **Wallet locking is the contract 04 builds on.** A debit path that skips the membership lock or takes locks in another order can deadlock or (without the trigger) overdraw. Mitigation: trigger takes the lock itself; D-35 lock order; Deno concurrency test reused by 04. [Likely]
2. **Never-delete test data (D-38).** Test members accumulate in the 6xxxx–9xxxx pool on hosted dev/staging, and any helper that deletes a user who got a membership now fails (23503). Mitigation: separate deletable (5xxxx) and never-deleted (6–9xxxx) ranges, pool usage reported nightly, teardown reports 23503 as a rule break. Exhaustion is years away at ≈ 30/night [Likely]; a later fix needs an owner decision, not a quiet purge.
3. **Locks held (PR #32 merged).** architecture.md edits are applied after the spec gate; 04 must not start migrations before 03 A merges (schema lock).
4. **Size (O-6 tripwire day 7).** A carries 2 migrations, 7 SQL functions, 7 actions, 2 pages, 6 dialogs. Mitigation: designer reuses 02 dialogs; tester reuses 02 harnesses.
5. **Intentional test changes #1–#8** need owner approval at the spec gate.
6. **Volume seed on free-tier dev:** ~60 MB with indexes, audit and notes [Likely within 500 MB]; needs `DEV_DB_URL`; psql through the session pooler with `set local role authenticated` [Likely]. Fallback: run T1–T5 on the ephemeral CI stack with the same seed and record the hosted HTTP times only.
7. **O-2 one-bit leak** (accepted by the owner, Settlement 7).
8. **`created_at = now()` is transaction start:** two writers serialised on the lock can commit in the opposite order of `created_at`; history order is then by start time. Harmless (balance is order-independent); stated so tests do not assert commit order.
9. **Phone copy (D-37):** if phone change ever ships, the composite FK cascades; the membership trigger allows only that change [Likely].
10. **Order ID content:** free text is copied into audit `after`; A-13 pattern check rejects phone/hash look-alikes, but other personal data typed as an order ID cannot be detected (as 02 reasons). Accepted.
11. **`member_reset_permission` calls a definer helper per row:** used only with `id=eq.` on detail; never on lists (would cost one decision per row).
12. **`would_go_negative` is unreachable end to end in 03** (no debits yet); proven only by the SQL-level test (AC-13). 04 adds the end-to-end proof with its debit.
13. **Fixture drift stops the dev deploy.** `seed-fixtures` exit 4 (AC-29 `drift`) fails `deploy.yml` before the Web/EAS steps, so dev web and APK are not updated. Recovery: the void repair (compensating void through the real functions), then re-run; the seed re-enters a voided target. [Certain]
14. **Accepted exception to D-40 (N6, owner 3 Dec: "leave it").** A platform admin's own membership at an inactive center stays visible in their `my_memberships` (the security-invoker view inherits the platform-admin SELECT policy on `center_memberships`). Accepted; no fix in 03.

## Out of scope
Per intent: debits, check-in, orders (04) · refunds (05) · override, guest visit, audit view (07) · plan templates (08) · cross-center transfers or totals · phone change · deleting members, memberships or any wallet history, including by deleting the account (D-38) · bulk import · OTP · iOS · the six 02 carry-overs (separate maint PR) · staff read access to members (04/05 decide, under their lock) · actor names stored anywhere · owner cuts (3 Dec): Void dialog below-zero pre-check, Android offline caching of wallet data, conditional "member here" Reset PIN sentence, more than one axe pass per page.

## Open questions for the owner
None open. Resolved by the owner (3 Dec, chat): **Q1** accept the O-2 one-bit leak with neutral "ask a platform admin" copy · **Q2** admins never write to their own membership (D-41) · **Q3 rejected:** never delete memberships or wallet history, no cascade from `auth.users`/`profiles`; FKs `ON DELETE RESTRICT`; tests use a never-deleted member pool (D-38) · **Q4** O-2 "active membership" = active or paused · performance gate (D-43) · volume seed and timing stay in 03-A · cuts listed under Out of scope and AC-15.
Owner action (not a question): add the GitHub secret `DEV_DB_URL` (dev session-pooler URL) before AC-30 can pass.
