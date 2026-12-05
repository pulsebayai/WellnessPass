# Spec: Check-in and combined tea + shake order
Intent: ./intent.md (approved, owner 6 Dec 2026; O-1..O-10 binding) · Status: approved (owner, 6 Dec 2026, 00:46 IST) · Date: 2026-12-06
Drafted by sdlc-architect (technical sections), sdlc-designer (UX flows & screens, UX-AC-*), sdlc-tester (Test strategy); AC coverage checked by sdlc-planner; merged by the orchestrator.
Locks: 04 holds the schema and architecture locks (roadmap PR `roadmap/start-04`, pending push/merge by the owner).
Milestones: **04-A** migrations + `member-checkin` + seeds + QR script + `/c/<slug>` landing (mergeable alone, holds every migration) · **04-B** Android app (no migrations, one new APK).

## User stories & acceptance criteria
**A** = Milestone 04-A: migrations + `member-checkin` + seeds + QR script + `/c/<slug>` landing (mergeable alone, holds every migration). **B** = Milestone 04-B: Android app (no migration, one new APK). UX-AC-* are the designer's. "Nothing written" = no row in `visits`, `orders`, `credit_ledger`, `audit_events`; for codes after the claim only the idempotency row (A-11).

**Check-in (server)**
- **AC-1 Accepted check-in [A].** Given member M with an active membership at active center A (balance ≥ 1, no active visit) and A's active menu, when M calls `member-checkin` with A's slug, a tea flavor (or `surprise:true`), a temperature and a shake, then in one transaction: one `visits` row (`active`, `service_day` = A-local date, next token), one tea order (`queued`) and one shake order (`locked`) with snapshotted labels, exactly one `debit` of −1 referencing the visit, one `visit.checked_in` audit row; response 200 `{ok:true, visitId, centerId, centerName, tokenNo, serviceDay, acceptedAt, balance, tea, shake}` with `balance` = SUM after the debit.
- **AC-2 Credit accuracy [A] (D-03, intent metric 1).** After any mix of check-ins: per center, count(`debit`) = count(visits); every debit has a `visit_id`, every visit exactly one debit of −1 at the same membership (unique index + deferred constraint, pgTAP on fixture and volume data); `my_memberships.balance` = `member_roster.balance` = SUM(ledger) = previous balance − 1.
- **AC-3 Idempotent [A].** The same key + same request 5× (sequential and concurrent) → 1 visit, 2 orders, 1 debit, 1 audit row, identical responses (same `tokenNo`, same Surprise flavor). `scanToSubmitMs` differing between retries does not change the hash. Same key + different selection → 409 `idempotency_conflict`, nothing written.
- **AC-4 One active visit per member per center [A] (CHK-01).** With an active visit at A, a new key → 409 `active_visit_exists` `{visitId, tokenNo, centerName}`, nothing written, balance unchanged. Two different keys concurrently → exactly one visit; the other gets `active_visit_exists` (Deno). An active visit at B does not block A. O-5: nothing in 04 ends a visit.
- **AC-5 Refusals [A] (PRD §11).** Each returns its code and writes nothing: malformed/unknown/reserved slug → 404 `center_not_found`; inactive center → 409 `center_inactive` (incl. a platform admin's own membership there, D-40); no membership → 403 `not_member` `{centerName}`; paused (D-17) → 409 `membership_paused` `{centerName}`; balance 0 → 409 `no_credits` `{centerName, balance:0}`. Check order under the lock: `center_inactive` → `membership_paused` → `active_visit_exists` → `no_credits` → `menu_item_unavailable` (so a member at balance 0 who rescans during their visit gets their token, not "no credits").
- **AC-6 Order shape [A] (CHK-02, PRD "tea-only rejected").** No shake → 400 `shake_required`; no temperature, no tea choice, both a flavor and `surprise:true`, or a non-boolean `surprise` → 400 `invalid_order`; any id that is not an active item of the right kind at that center → 409 `menu_item_unavailable`. Nothing written. DB backstop (pgTAP, owner inserts): a visit committed without exactly one tea and one shake order, or without its debit, fails at commit (23514); a third order for a visit → 23505.
- **AC-7 Surprise me [A] (Q7 proposed).** `surprise:true` → the server picks one active tea flavor of that center at acceptance; the tea order stores that flavor (id + label) and `surprise=true`; replays return the same flavor.
- **AC-8 Tokens [A] (O-3, QUE-01).** Per center per center-local service day: 1, 2, 3 … with no gaps on the success path, unique `(center_id, service_day, token_no)`; two centers can both have token 1 that day; the first check-in after local midnight (centers.timezone) gets 1; a refused or rolled-back check-in consumes no number (pgTAP with `private.service_day()` at fixed instants: `2026-12-06 18:29:59+00` → 2026-12-06, `18:30:00+00` → 2026-12-07 for Asia/Kolkata). Queue order = `orders.queued_at` within center + kind.
- **AC-9 Per-center wallets [A] (PRD §13.5).** Member at A (balance 3) and B (balance 2) checks in at A → A = 2, B = 2; no row at B.
- **AC-10 Ledger backstop [A] (D-35 extended).** As owner: a `debit` whose `visit_id` is null, whose visit was not inserted in the same transaction, belongs to another membership, has quantity ≠ −1, or whose membership is paused or center inactive → 22023 `credit_ledger: entry type reserved` (message kept, so 0017 stays green) or 23503 (FK); a second debit for one visit → 23505; `refund` still → 22023 (reserved for 05); grant/void/opening-balance rows with a `visit_id` → 23514 (shape). The 03 rules (lock, non-negative, voids) still fire first.
- **AC-11 Never deleted / append-only [A] (D-38 extended).** DELETE/TRUNCATE on `visits`, `orders`, `menu_items` → 42501 for every role incl. the owner; UPDATE of identity columns (ids, center, user, membership, kind, token, service day, item/labels, code) → 42501; no client role and not `service_role` may INSERT/UPDATE them directly.
- **AC-12 Caller [A].** No/malformed/expired bearer, or a token whose Auth session was signed out or deleted (reset, PIN change) → 401 `unauthorized` (D-34 parity, Deno [Uncertain: relies on GoTrue `getUser` refusing a missing session]); PIN change pending → 403 `pin_change_required`; > 30 calls/min per actor → 429 `rate_limited`; non-POST → 405. Staff/center/platform admins checking in on their **own** membership are accepted (O-9); D-41 unaffected (no admin path writes a debit).
- **AC-13 Audit [A].** Exactly one `visit.checked_in` row per accepted visit: `actor_role='self'`, `object_type='visit'`, `object_id` = visit id, `center_id`, `after {membership_id, entry_id, token_no, service_day, tea_code, temperature_code, shake_code, surprise, balance_after}`; no name, phone, label or PIN (D-23 checks unchanged). Refusals write no audit row.
- **AC-14 Isolation + grants [A].** The matrix below holds; the 0008 coverage guard lists `menu_items`, `visits`, `orders`; D-14/A-37 on every new object; new functions EXECUTE service_role only; the `private` authenticated EXECUTE set is unchanged (0009 stays green).
- **AC-15 Member reads [A].** `my_visits` returns only the caller's visits at active member centers with token, status, both order states and labels; `menu_items` returns active items of the caller's member centers; `ledger_history` gains `visit_id`, `visit_token_no` (own rows: token visible; console: CA@A sees tokens of A).
- **AC-16 Check-in metric [A] (intent 6a).** `scanToSubmitMs` (integer 0–3,600,000) is stored on the visit as `scan_to_submit_ms`; absent or out of range → null, never a refusal; median per center/day is one SQL query (NFR → Performance).
- **AC-17 Logs [A] (D-32).** `member-checkin` logs only fixed text, codes, statuses, UUIDs; the `zz-functions-log` check covers it (the request holds no phone, name or PIN, and the function reads none).

**QR, seeds, timing [A]**
- **AC-18 QR script (O-1, O-6).** `node scripts/center-qr.ts --slug e2e-center --name "E2E Center"` writes `<slug>.svg`, `<slug>.png` (1024 px, ECC M, 4-module quiet zone) and `<slug>.html` (printable A5 poster: center name, QR, "Scan with the Wellness Pass app", URL text) encoding exactly `centerQrUrl(slug)` = `<QR_BASE_URL>/c/<slug>`; invalid slug → exit 2, nothing written; while `QR_BASE_URL_FINAL` is false every output is named `-DRAFT` and the poster carries "DRAFT – do not print". No network, no keys. `parseCenterQr(centerQrUrl(s)) === s` for valid slugs; any other host, scheme, path, query or fragment → null (unit).
- **AC-19 Landing page.** `GET /c/<valid slug>` renders a static page (no DB read, no session, same for unknown slugs: no existence oracle); invalid format → 404; not behind `/console` auth.
- **AC-20 Fixture + volume menus.** Seed twice → same menus at `e2e-center`, `e2e-center-b`, `vol-a`, `vol-b` (placeholder content, Q11), written through `ops_upsert_menu_item`; the seed writes no ledger, visit or audit row; fixture wallets untouched (tests check in only with pool members that get their own grant).
- **AC-21 Performance (NFR).** Nightly (b) on dev volume: T7 `member_check_in` DB time p95 ≤ 50 ms (30 calls, each in `begin … rollback`), T8 `member-checkin` HTTP p95 ≤ 1.5 s pinned to ap-south-1, T9 member reads (`my_visits` active + `menu_items`) DB p95 ≤ 50 ms.
- **AC-22 No regression [A].** All 01–03 tests pass except the intentional changes under Existing code.

**Android [B]** (functional only; screens and copy are UX-AC)
- **AC-23 Scan → confirm.** A scanned or injected string goes through `parseCenterQr`; null → not-a-center state (no server call); a slug is matched against `my_memberships.center_slug`: found → confirm shows that center's name, balance, status and its menu (`menu_items`); not found → not-your-center state (no server call, no center name); ordering makes the scanned center the selected wallet center (`wp_member_center:<userId>`).
- **AC-24 Submit once (O-4, Q6 proposed).** One idempotency key per order attempt, created when the review is first submitted; button disabled until an answer; **no answer** (network error, timeout 15 s, 5xx) → same key on "Try again" (replay gives the same token); **any definite answer** (2xx/4xx) → the next submit uses a new key. Function invoked with `region: ap-south-1`.
- **AC-25 Status + resume.** Accepted → status screen from the response, then `my_visits?status=eq.active` every 10 s while focused and foregrounded (Q10 proposed) plus pull-to-refresh; app start/resume with an active visit at the selected center opens the status screen; `active_visit_exists` opens it for that visit.
- **AC-26 Code mapping.** Every check-in code above maps through `errorCopy(code, {surface:'checkin', center, token})` (designer copy); `unauthorized`/`pin_change_required` → 02 access-changed path.
- **AC-27 Camera denied (O-7).** Explain + "Open settings" only; no center picker fallback.
- **AC-28 Test entry (O-8).** The scanned-URL injection route works only in the `e2e` EAS profile (`EXPO_PUBLIC_WP_SCAN_HOOK=1`); dev/staging/production profiles do not set it and the route redirects home (unit + eas.json check).
- **AC-29 New APK.** Adds exactly `expo-camera` (+ its config plugin, CAMERA permission) and `expo.version` 1.0.0 → 1.1.0 (runtime `appVersion`, so 1.0.x APKs stop receiving JS updates); no other native change (native snapshot `mobile-native-04.json`).
- **AC-30 Wallet.** After check-in the 03 history at that center shows the debit row ("Shake", token line from `visit_token_no`) and the balance is 1 lower.
- **AC-31 Stopwatch (manual, intent 6b).** Staging, real Android phone, first-time order: scan → token on screen ≤ 60 s; evidence in `sdlc/releases/R1/`.
- **AC-32 No regression [B].** 01–03 mobile tests pass except intentional changes.

### Isolation matrix (AC-14; pgTAP `0023_isolation_04`, personas as 03: anon · M member@A · MAB member@A+B · M2 other member@A · S staff@A · SM staff@A + member@A · CA · CB · PA · T member@A pending PIN · MC member@C inactive)
| Object / op | anon | M | MAB | M2 | S | SM | CA | CB | PA | T | MC |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `menu_items` SELECT | 42501 | active@A | active@A,B | active@A | all@A | all@A | all@A | all@B | all | 0 | 0 |
| `visits`, `orders` SELECT | 42501 | own@A | own@A,B | own | all@A | all@A | all@A | all@B | all | 0 | 0 |
| `my_visits` SELECT | 42501 | own@A | own@A,B | own | 0 | own@A | 0 | 0 | 0 | 0 | 0 |
| `ledger_history.visit_token_no` | 42501 | own | own | own | 0 rows | own | A | B | all | 0 | 0 |
| INSERT/UPDATE/DELETE/TRUNCATE any 04 table | 42501 for every persona incl. service_role |
| EXECUTE `member_check_in`, `ops_upsert_menu_item`, `private.service_day` | no for every client persona |
Staff read visits/orders at their center now (needed by 05/06; rows hold ids, token, state, labels, no name or phone) [proposed, D-49].

## Functional requirements
- FR-1 Seeded per-center menu: tea flavors, tea temperatures, shakes; deactivate, never delete; 08 adds editing (A).
- FR-2 Visit + two orders per check-in; tea `queued`, shake `locked`; queue order by `queued_at` within center + kind (A).
- FR-3 Token per center per center-local service day, sequential, gapless on success (A).
- FR-4 One server call (`member-checkin` → `member_check_in`) doing every guard, the debit, audit and idempotency in one transaction (A).
- FR-5 First `debit` path: −1 per accepted visit, only inside the check-in transaction; `refund` stays reserved (A).
- FR-6 Member reads: `my_visits`, `menu_items`, `ledger_history` token (A).
- FR-7 Center QR link + printable output by script; web `/c/<slug>` static landing (A).
- FR-8 Fixture/volume menus, nightly T7–T9 (A).
- FR-9 Domain (`packages/domain`, pure): new `checkin.ts` — `ORDER_KINDS`, `ORDER_STATES` (`locked|queued|preparing|served|completed|cancelled`), `VISIT_STATUSES` (`active|completed|cancelled`), `MENU_ITEM_KINDS`, `INITIAL_ORDER_STATE = {tea:'queued', shake:'locked'}`, `formatToken(n)` (1–999 → 3 digits zero-padded `012`; 1000–9999 → as is; else throws), `validateOrderSelection({teaFlavorId, surprise, temperatureId, shakeId}): null|'shake_required'|'invalid_order'` (same rules as SQL step 3), `SCAN_TO_SUBMIT_MAX_MS = 3_600_000`, `normalizeScanToSubmitMs(n): number|null`, `CHECKIN_REFRESH_MS = 10_000`, `CHECKIN_TIMEOUT_MS = 15_000`; new `qr.ts` — `QR_BASE_URL` (placeholder `https://wellnesspass-dev.vercel.app` until the owner fixes the domain), `QR_BASE_URL_FINAL = false`, `QR_HOSTS` (accepted hosts), `centerQrUrl(slug)`, `parseCenterQr(text): string|null` (exact `https://<host in QR_HOSTS>/c/<slug>` with optional trailing `/`, `isValidCenterSlug`); `errorCopy.ts` gains the 04 codes and surface `'checkin'` with ctx `token?: string` (copy = designer). `scripts/sync-domain.sh` also copies `checkin.ts` (dependency-free) (A); mobile screens (B).

## Non-functional requirements
- **Performance.** Volume: the 03 dev volume seed + menus at vol-a/vol-b (no historic visits: every check-in statement is an index probe, so visit-table size does not move the plan [Likely]).
  - T7 `member_check_in` DB time: 30 calls as owner via psql on 30 volume members, each `begin; select public.member_check_in(...); rollback;` (timed with `clock_timestamp()` deltas), **p95 ≤ 50 ms**. Cost: 1 slug probe, 1 membership probe + `FOR UPDATE`, 1 partial-index probe (active visit), SUM over ~25 ledger rows (index `credit_ledger_membership_time`), advisory lock + `max(token_no)` index probe, menu probes, 4 inserts + triggers, deferred check.
  - T8 `member-checkin` HTTP: 20 calls as volume member 0001 with fresh keys, `x-region: ap-south-1`, every reply's `x-sb-edge-region` must be ap-south-1 (D-43 amended pattern), **p95 ≤ 1.5 s**. The first call creates a real visit (once ever on dev until 05 ends visits, O-5); the rest take the `active_visit_exists` path (auth + rate limit + claim + lock + reads). Write cost is covered by T7, so T8 measures the function hop overhead without accumulating visits [Likely acceptable; owner confirms].
  - T9 member reads as `authenticated` with real session claims: `my_visits` (active, one center) + `menu_items` (one center), **p95 ≤ 50 ms**.
  - Intent metric 6a: `select center_id, service_day, percentile_cont(0.5) within group (order by scan_to_submit_ms) from visits group by 1,2` + the measured round trip (T8) ≈ scan → token. Not personal data [Likely].
- **Concurrency.** Lock order: idempotency key → membership `FOR UPDATE` → token lock `pg_advisory_xact_lock(4, hashtext(center_id::text || service_day::text))` (two-int key space, disjoint from the 02 one-bigint phone lock). Check-ins at one center serialise only for the token step (ms). Same member, two keys → serialised on the membership; the second sees the active visit.
- **Security.** Writes only via `member-checkin` → one definer function (D-22); no table write grant to any client role or `service_role`; debit allowed by trigger only inside the transaction that inserts its visit (D-45). Function `verify_jwt:false`, Bearer shape check then `getUser` (A-35); actor = verified user id, never a body field; rate limit `member-checkin:<actor>` 30 per 60 s; no CORS (native app only); body ≤ 4 KB. The QR carries only the public slug (PRD §13.5); a photographed QR allows a remote order, deterred by the debit (accepted in intent). `/c/<slug>` reads nothing.
- **Privacy.** No new personal data. Orders hold menu labels; audit holds menu codes (regex-limited) and ids. Staff read visit rows with user/membership ids but no names (no new name read path). 06 must read only token, kind (counter), state (TV rule) through its own view.
- **Accessibility.** API returns raw codes/states; domain gives `formatToken` and labels; text + icon for states (designer, UX-AC).
- **Reliability.** No offline queue (out of scope). Key rule AC-24. A lost response is recovered by replay (same key) or by reading `my_visits` on resume.

## Data model changes
Postgres 17 [Certain]. Two migrations, Milestone A; names fixed (builder may only bump the date so they sort after `20261205000001`): **M1 `20261206000001_visits_orders.sql`** (types, tables, ledger changes, triggers, RLS, policies, views, grants) and **M2 `20261206000002_checkin_functions.sql`** (`private.service_day`, `public.member_check_in`, `public.ops_upsert_menu_item`), each with `supabase/migrations/down/<name>.down.sql`. **No sequences** (uuid keys; tokens are computed, not a sequence), so A-37 has nothing to revoke; 0013 still runs. `centers.timezone` exists, NOT NULL, default `Asia/Kolkata`, validated against `pg_timezone_names` by `centers_before_write` [Certain] (Q3).

### M1 types and tables
```sql
create type public.menu_item_kind as enum ('tea_flavor', 'tea_temperature', 'shake');
create type public.order_kind as enum ('tea', 'shake');
create type public.order_state as enum ('locked', 'queued', 'preparing', 'served', 'completed', 'cancelled'); -- 04 writes queued/locked only
create type public.visit_status as enum ('active', 'completed', 'cancelled');                                  -- 04 writes active only
grant usage on type public.menu_item_kind, public.order_kind, public.order_state, public.visit_status to authenticated, service_role;

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete restrict,
  kind public.menu_item_kind not null,
  code text not null check (char_length(code) between 1 and 40 and code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  label text not null check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'
                             and label !~ '\+91[6-9][0-9]{9}|\$2[aby]\$'),
  sort_order smallint not null default 0 check (sort_order between 0 and 999),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint menu_items_code_per_center unique (center_id, kind, code),
  constraint menu_items_ident unique (id, center_id)
);
create index menu_items_center_kind on public.menu_items (center_id, kind, sort_order);

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null, user_id uuid not null, center_id uuid not null,
  service_day date not null,                                   -- center-local date at acceptance
  token_no integer not null check (token_no between 1 and 9999),
  status public.visit_status not null default 'active',
  accepted_at timestamptz not null default now(),
  ended_at timestamptz,
  scan_to_submit_ms integer check (scan_to_submit_ms between 0 and 3600000),
  request_id uuid not null,                                    -- the check-in's idempotency key (= audit request_id)
  constraint visits_membership_fk foreign key (membership_id, user_id, center_id)
    references public.center_memberships (id, user_id, center_id) on delete restrict,
  constraint visits_ident unique (id, user_id, center_id),
  constraint visits_membership_ident unique (id, membership_id),
  constraint visits_token_per_day unique (center_id, service_day, token_no),
  constraint visits_end_time check ((status = 'active') = (ended_at is null))
);
create unique index visits_one_active on public.visits (membership_id) where status = 'active';  -- CHK-01
create index visits_user_time on public.visits (user_id, accepted_at desc);
create index visits_center_time on public.visits (center_id, accepted_at desc);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null, user_id uuid not null, center_id uuid not null,
  kind public.order_kind not null,
  state public.order_state not null,
  item_id uuid not null,                  -- tea flavor or shake
  item_code text not null, item_label text not null,
  temperature_id uuid, temperature_code text, temperature_label text,
  surprise boolean not null default false,
  queued_at timestamptz,                  -- tea: acceptance; shake: set when unlocked (05)
  state_changed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint orders_visit_fk foreign key (visit_id, user_id, center_id)
    references public.visits (id, user_id, center_id) on delete restrict,
  constraint orders_item_fk foreign key (item_id, center_id) references public.menu_items (id, center_id) on delete restrict,
  constraint orders_temperature_fk foreign key (temperature_id, center_id) references public.menu_items (id, center_id) on delete restrict,
  constraint orders_one_per_kind unique (visit_id, kind),
  constraint orders_shape check (case kind
    when 'tea' then temperature_id is not null and temperature_code is not null and temperature_label is not null
                    and state in ('queued','preparing','served','completed','cancelled')
    when 'shake' then temperature_id is null and temperature_code is null and temperature_label is null and not surprise
                    and state in ('locked','queued','preparing','served','cancelled') end),
  constraint orders_queued_time check (state = 'locked' or queued_at is not null)
);
create index orders_center_queue on public.orders (center_id, kind, state, queued_at);
create index orders_user on public.orders (user_id);
```
Counters (Q2 proposed): one tea and one shake counter per center in R1 = `orders.kind`; no counters table; 08 may add one.

### M1 ledger changes (03 table, no row updated)
```sql
alter table public.credit_ledger add column visit_id uuid;
alter table public.credit_ledger add constraint credit_ledger_visit_fk
  foreign key (visit_id, membership_id) references public.visits (id, membership_id) on delete restrict;
create unique index credit_ledger_one_debit_per_visit on public.credit_ledger (visit_id) where entry_type = 'debit';
alter table public.credit_ledger drop constraint credit_ledger_shape, add constraint credit_ledger_shape check (case entry_type
  when 'grant' then quantity between 1 and 100 and subscription_id is not null and voids_entry_id is null and order_ref is not null and visit_id is null
  when 'grant_void' then quantity between -100 and -1 and subscription_id is not null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'opening_balance' then quantity between 1 and 200 and subscription_id is null and voids_entry_id is null and order_ref is null and visit_id is null
  when 'opening_balance_void' then quantity between -200 and -1 and subscription_id is null and voids_entry_id is not null and order_ref is null and visit_id is null
  when 'debit' then quantity < 0          -- unchanged: the debit rule lives in the trigger (Option B below)
  when 'refund' then quantity > 0 end);   -- 05 defines refund
```
Existing rows all have `visit_id` null and satisfy the new check [Certain by construction]. **Option B (chosen): the debit rule is in `credit_ledger_reserved_types`, not the CHECK.** Option A (CHECK `debit → quantity = -1 and visit_id not null`) is stronger against an owner who disables triggers, but breaks three 03 tests that insert raw `debit −3` with that trigger disabled (0017 l.199/203, 0019 l.1181) and would need owner-approved test edits; the D-23 caveat (owner can disable triggers) is already accepted.

### M1 triggers (`language plpgsql security invoker set search_path = ''`, EXECUTE revoked from public, anon, authenticated)
| Function | Trigger | Rule |
|---|---|---|
| `private.history_immutable()` (03, reused) | `<t>_append_only` BEFORE DELETE row and `<t>_no_truncate` BEFORE TRUNCATE statement on `menu_items`, `visits`, `orders` | 42501 `'<table> is append-only'` |
| `private.menu_items_before_update()` | `menu_items_before_update` BEFORE UPDATE | `(id, center_id, kind, code, created_at)` changed → 42501; sets `updated_at = now()` |
| `private.visits_before_update()` | `visits_before_update` BEFORE UPDATE | only `status`, `ended_at` may change (05 defines transitions) else 42501 |
| `private.orders_before_insert()` | `orders_before_insert` BEFORE INSERT | item kind = `tea_flavor` for tea / `shake` for shake, temperature kind = `tea_temperature`, else 23514 `'orders: item kind'`; `state` must be `queued` (tea) / `locked` (shake) else 23514; sets `created_at = state_changed_at = now()`, tea `queued_at = now()`, shake `queued_at = null` |
| `private.orders_before_update()` | `orders_before_update` BEFORE UPDATE | only `state`, `state_changed_at`, `queued_at` may change (05) else 42501 |
| `private.visits_check_complete()` | **constraint trigger** `visits_complete` AFTER INSERT, `deferrable initially deferred`, for each row | at commit: exactly one tea and one shake order for `new.id`, and exactly one `debit` with `visit_id = new.id`, `quantity = -1`, `membership_id = new.membership_id`; else 23514 `'visits: a visit needs one tea, one shake and one debit'` (07 guest visits will amend) |
| `private.credit_ledger_reserved_types()` (**create or replace**, trigger unchanged, still fires after `credit_ledger_before_insert` by name, N1) | `credit_ledger_reserved_types` | `refund` → 22023 `'credit_ledger: entry type reserved'` (05). `debit` → allowed only if `new.visit_id` is not null, `new.quantity = -1`, a visit with that id and `membership_id = new.membership_id`, `status = 'active'` and `accepted_at = pg_catalog.now()` exists (inserted in this transaction: `now()` is the transaction start), its membership `status = 'active'` and its center `is_active`; else 22023 `'credit_ledger: entry type reserved'` (same text, so 0017 l.160 stays valid) |

### M1 RLS, policies, views
RLS enabled on `menu_items`, `visits`, `orders` before any grant (A-1). No new `private` helper for `authenticated` (D-24 set unchanged). Policies, all `for select to authenticated`, no write policies:
| Table | Policy | USING |
|---|---|---|
| `menu_items` | `menu_items_select` | `(is_active and center_id in (select private.my_member_center_ids())) or center_id in (select private.my_center_ids('{staff,center_admin}')) or (select private.is_platform_admin())` |
| `visits`, `orders` | `<t>_select` | `(user_id = (select auth.uid()) and not (select private.pin_change_pending()) and center_id in (select private.my_member_center_ids())) or center_id in (select private.my_center_ids('{staff,center_admin}')) or (select private.is_platform_admin())` |
Views (`with (security_invoker = true)`):
- `public.my_visits`: `v.id as visit_id, v.center_id, c.name as center_name, v.token_no, v.service_day, v.status, v.accepted_at, t.state as tea_state, t.item_label as tea_label, t.temperature_label, t.surprise, s.state as shake_state, s.item_label as shake_label` from `visits v join centers c on c.id = v.center_id join orders t on t.visit_id = v.id and t.kind = 'tea' join orders s on s.visit_id = v.id and s.kind = 'shake'` where `v.user_id = (select auth.uid())`.
- `public.ledger_history`: `create or replace view` with the 03 columns unchanged and two appended: `e.visit_id, vi.token_no as visit_token_no` via `left join public.visits vi on vi.id = e.visit_id` (visits RLS applies; an unreadable visit gives null).

### M1 grants (D-14: "revoke all" includes TRUNCATE, TRIGGER, REFERENCES)
| Object | anon | authenticated | service_role |
|---|---|---|---|
| `menu_items`, `visits`, `orders` | revoke all | revoke all; SELECT | revoke all; SELECT |
| `my_visits`, `ledger_history` (re-stated) | revoke all | revoke all; SELECT | revoke all; SELECT |
| types | — | USAGE | USAGE |
| trigger functions | revoke EXECUTE from public, anon, authenticated | | |

### M2 functions (`language plpgsql security definer set search_path = ''`, qualified names; `revoke execute … from public, anon, authenticated; grant execute … to service_role`)
- `private.service_day(p_timezone text, p_at timestamptz) returns date` (`language sql stable`): `(p_at at time zone p_timezone)::date`. service_role only.
- `public.ops_upsert_menu_item(p_center_id uuid, p_kind public.menu_item_kind, p_code text, p_label text, p_sort_order integer, p_is_active boolean) returns uuid`: `insert … on conflict (center_id, kind, code) do update set label, sort_order, is_active`; check violations raise (tooling only: seeds; 08 adds audited admin functions). No audit row (menu config, not credit/override/role).
- `public.member_check_in(p_actor uuid, p_request_id uuid, p_request_hash text, p_center_slug text, p_tea_flavor_id uuid, p_surprise boolean, p_temperature_id uuid, p_shake_id uuid, p_scan_to_submit_ms integer) returns jsonb`:

| Step | Rule | Code (stored?) |
|---|---|---|
| (0) | null actor/request id/hash, hash `!~ '^[0-9a-f]{64}$'` | `invalid_request` (no) |
| (1) | `idempotent_response(p_actor, p_request_id, p_request_hash)` not null → return it | replay |
| (2) | `private.user_pin_pending(p_actor)` | `pin_change_required` (no) |
| (3) | slug null or not `^[a-z0-9]+(-[a-z0-9]+)*$` 3–40 → `center_not_found`; `select id, name, timezone, is_active from centers where slug = p_center_slug` none → `center_not_found`; `not is_active` → `center_inactive`; membership `(user_id = p_actor, center_id)` none → `not_member` + `centerName`; `p_shake_id` null → `shake_required`; `p_surprise` null, `p_temperature_id` null, or `(p_surprise) = (p_tea_flavor_id is not null)` → `invalid_order` | all (no) |
| (4) | `private.idem_claim(p_actor, p_request_id, 'visit.check_in', p_request_hash)` not null → return it | |
| (5) | `select … from center_memberships where id = v_membership for update`; re-read center: inactive → `center_inactive`; membership `paused` → `membership_paused` + `centerName`; active visit for the membership → `active_visit_exists` + `visitId`, `tokenNo`, `centerName`; `coalesce(sum(quantity),0) < 1` → `no_credits` + `centerName`, `balance`; tea flavor (or, if surprise, `order by random() limit 1` among active `tea_flavor` of the center; none → `menu_item_unavailable`), temperature and shake each active, right kind, same center → else `menu_item_unavailable`. Then `v_day := private.service_day(timezone, now())`; `pg_advisory_xact_lock(4, hashtext(center_id::text || v_day::text))`; `v_token := coalesce(max(token_no),0)+1` for `(center_id, v_day)`; insert visit (`scan_to_submit_ms` = value if 0–3,600,000 else null; `request_id = p_request_id`), tea order (`queued`), shake order (`locked`), debit (`membership_id`, `user_id`, `center_id`, `'debit'`, `-1`, `visit_id`). `unique_violation` on `visits_one_active` (backstop) → `active_visit_exists` | each refusal stored via `idem_complete` |
| (6) | one audit row (AC-13), `request_id = p_request_id` | |
| (7) | `idem_complete` with the ok response; `balance` = SUM under the lock after the insert | |

Ok response: `{ok:true, visitId, centerId, centerName, tokenNo, serviceDay, acceptedAt, balance, tea:{orderId, state:'queued', flavorId, label, temperatureLabel, surprise}, shake:{orderId, state:'locked', shakeId, label}}`. No credit_ledger_notes row for a debit (member-initiated; actor = visit's user; notes stay admin context, D-36).

### Down scripts (dev/staging only)
- `…02.down`: drop `member_check_in`, `ops_upsert_menu_item`, `private.service_day`.
- `…01.down`: `create or replace private.credit_ledger_reserved_types` verbatim from `20261204000001` (+ revoke); drop view `my_visits`; drop view `ledger_history` and recreate the 03 definition verbatim with its grants; drop index `credit_ledger_one_debit_per_visit`, constraint `credit_ledger_visit_fk`; restore the 03 `credit_ledger_shape`; drop column `credit_ledger.visit_id`; drop `orders`, `visits`, `menu_items` (guards fire on DELETE/TRUNCATE, not DROP), their trigger functions, the four types. **Debit rows stay in the ledger** (append-only; valid under the 03 shape; balances unchanged). Rollback test `supabase/tests/migrations/04_down.test.sh` (03 pattern). Prod has no 04 data before release: rollback there = not promoting.

## Existing code affected
| File | Change | Current coverage [Certain: file list] | M. |
|---|---|---|---|
| `supabase/migrations/` (+ `down/`) | M1, M2 | 0001–0022 pgTAP | A |
| `supabase/functions/member-checkin/index.ts` (new) | API below | new `member-checkin.test.ts` | A |
| `supabase/functions/_shared/checkin.ts` (synced), `scripts/sync-domain.sh` | add `checkin.ts` | `domain-sync.test.sh` | A |
| `supabase/config.jsonc` | `"member-checkin": { "verify_jwt": false }` | — | A |
| `.github/workflows/deploy.yml` | deploy `member-checkin --no-verify-jwt` | — | A |
| `.github/workflows/regression.yml` | add 04 Deno files; step (b) T7–T9 | `regression-wiring.test.sh` | A |
| `packages/domain/src/checkin.ts`, `qr.ts` (new), `errorCopy.ts`, `index.ts` | FR-9 | `errorCopy.test.ts`, new tests | A |
| `scripts/seed-fixtures.ts` + `scripts/menu-default.ts` (new) | fixture menus via `ops_upsert_menu_item` after centers | `functions/seed-fixtures.test.ts` | A |
| `scripts/seed-volume.ts` | vol-a/vol-b menus | `seed-volume-guard.test.ts` | A |
| `scripts/center-qr.ts` (new) + root devDependency `qrcode` (exact version) | AC-18 | new | A |
| `apps/web/app/c/[slug]/page.tsx` (new) | AC-19 (outside `proxy.ts` matcher `/console/:path*` [Certain]) | new e2e | A |
| `apps/web/app/console/members/[membershipId]/page.tsx`, `components/console/LedgerHistoryTable.tsx` | select `visit_token_no`; debit reference "Token 012" | `member-detail.spec.ts` | A |
| `apps/mobile/app.json`, `package.json`, `eas.json` | `expo-camera` + plugin/permission, version 1.1.0, `e2e` profile | `mobile-native-unchanged.test.sh` | B |
| `apps/mobile/src/app/index.tsx`, new `app/scan.tsx`, `app/checkin/[slug].tsx`, `app/visit.tsx`, `app/e2e-scan.tsx` | B flows (designer names screens) | `routing.test.tsx` | B |
| `apps/mobile/src/components/MemberWallet.tsx`, `LedgerList.tsx` | Check in action; debit token line | `MemberWallet.test.tsx`, `LedgerList.test.tsx` | B |
| `apps/mobile/src/lib/supabase.ts`, `wallet.ts`, new `checkin.ts`, `visits.ts`, `menu.ts` | types, `visit_token_no`, invoke with region, reads | `wallet.test.ts` | B |
| `docs/test-data.md` | fixture menus; check-in tests use pool members with own grants; O-5 one visit per pool member until 05 | — | A |

**Existing tests whose expectations change (tester edits, owner approval; none weakened):**
| # | Test | Change | Why |
|---|---|---|---|
| 1 | `0008_isolation_matrix` `iso_covered_elsewhere` | add `menu_items`, `visits`, `orders` → `0023_isolation_04.test.sql` | coverage guard |
| 2 | `0020_isolation_03` l.314 `columns_are ledger_history` | + `visit_id`, `visit_token_no` (the `hasnt_column` reason/actor checks stay) | AC-15 |
| 3 | `supabase/tests/migrations/03_down.test.sh` | `supabase migration up` now also applies 04: run the 04 downs before the 03 downs (or stop at 03) | 04 objects depend on 03 tables |
| 4 | `scripts/tests/mobile-native-unchanged.test.sh` + fixture | compare with `mobile-native-04.json` (expo-camera only) | AC-29 (B) |
| 5 | `HomeScreen.test.tsx`, `MemberWallet.test.tsx`, Maestro `member-wallet*.yaml` | Check in action present | intent (B) |
| 6 | `scripts/tests/volume-timing.test.sh` | + T7–T9 | AC-21 |
Unchanged by design [Likely; tester confirms]: 0017 (debit message kept; raw debits with the trigger disabled still pass the unchanged debit CHECK), 0019 l.1181, 0009 private EXECUTE set, 0013.

## Backward compatibility & data migration
- No data migration. `credit_ledger` gains a nullable column; the shape check gains `visit_id is null` for the four 03 types (all rows satisfy it); `ledger_history` gains two trailing columns (clients select explicit columns [Certain: `wallet.ts`, member detail]).
- **Old APKs (1.0.x):** wallet keeps working; debit rows already label as "Shake" (`ledgerEntryLabel` has `debit` [Certain]); they cannot check in. Runtime policy `appVersion` + version 1.1.0 → 04-B JS ships only to the new APK; 1.0.x keeps the last 03 update. Every member/staff/test device must sideload 1.1.0 (O-1).
- 04-A alone: no client calls `member-checkin`; menus appear for fixture/volume centers only; centers without a menu cannot take orders (app shows an empty-menu state; real menus come from 08 before R1, D-09).
- Deploy order: `db push` → functions (`member-checkin`) → seed (menus) → web → EAS (B: new **build**, not update).
- Test data: every check-in test uses a pool member (6xxxx–9xxxx) with its own grant; each pool member can check in once per center until 05 ends visits (O-5). Fixture wallets are never debited.

## API / interfaces
### Error codes (04 additions; 02/03 tables stay the source for the rest)
| Code | HTTP | Extra | Stored |
|---|---|---|---|
| `center_not_found` | 404 | — | no |
| `not_member` | 403 | `centerName` | no |
| `membership_paused` | 409 | `centerName` | yes |
| `no_credits` | 409 | `centerName`, `balance` | yes |
| `active_visit_exists` | 409 | `visitId`, `tokenNo`, `centerName` | yes |
| `shake_required` | 400 | — | no |
| `invalid_order` | 400 | — | no |
| `menu_item_unavailable` | 409 | — | yes |
| reused: `center_inactive` 409 (no or yes by step), `invalid_request` 400, `unauthorized` 401, `pin_change_required` 403, `idempotency_conflict` 409, `rate_limited` 429, `method_not_allowed` 405, `error` 500 | | | |
Body `{ok:false, code, centerName?, balance?, visitId?, tokenNo?}`. All added to `ERROR_CODES` with surface `'checkin'`.

### Edge Function `member-checkin` (POST; `verify_jwt:false`)
Request `{idempotencyKey: uuid, centerSlug: string, teaFlavorId: uuid|null, surprise: boolean, temperatureId: uuid, shakeId: uuid, scanToSubmitMs?: integer}`. Sequence: method → Bearer shape → `getUser` (401/500 as console-admin) → `hit_rate_limit('member-checkin:<actor>', 60)` > 30 → 429 → JSON object ≤ 4 KB else `invalid_request` → key UUID else `invalid_request` → `isValidCenterSlug` else `center_not_found` → ids UUID or null and `surprise` boolean, else `invalid_request` → `validateOrderSelection` code → `normalizeScanToSubmitMs` → `request_hash` = SHA-256 of canonical body **without `idempotencyKey` and `scanToSubmitMs`** → `rpc('member_check_in', …)` → map like `sqlResponse` (ok 200; known code → status; else 500). No CORS headers. Clients call it with `supabase.functions.invoke('member-checkin', {body, region: 'ap-south-1'})` [Likely: supabase-js 2.119 `FunctionRegion`].

### Reads (RLS, member session)
- Confirm: `my_memberships?select=membership_id,center_id,center_name,center_slug,status,balance` (03; `center_slug` exists [Certain]); menu: `menu_items?select=id,kind,code,label&center_id=eq.<id>&is_active=eq.true&order=kind,sort_order`.
- Status/resume: `my_visits?select=*&status=eq.active&center_id=eq.<id>` (0 or 1 row).
- History: 03 `ledger_history` query + `visit_token_no`.

### Scripts
`scripts/center-qr.ts --slug <slug> --name <center name> [--out <dir>]` (AC-18; base URL only from `@wp/domain` `QR_BASE_URL`, never an argument, so a wrong domain cannot be printed by typo).

## UX flows & screens
(designer, 6 Dec 2026; draft for the spec gate, before architect reconciliation. Binding inputs: intent O-1..O-10, architecture (order states, D-03, D-22, D-40), ui-reference.md, 03 UX §0 and §9 (wallet, switcher, Member view, offline rules), prototype v0.3 member journey ("Scan center QR · Check in" → "Choose tea + shake together" → token and status). Rules already in 02/03 UX §0 (copy style, busy labels, offline banner, "!" errors, text + icon status, center name next to every balance, no cross-center totals) apply unchanged and are referenced, not repeated. **[ARCH]** marks every read, field or code this section assumes; all are listed in Role reconciliation. Milestone 04-A has one UX surface (the QR poster and `/c/<slug>` landing, §10); everything else is **04-B** (Android). Example data: read-only fixtures for display only (…0001 E2E Member: 10 at E2E Center, 5 at E2E Center B). Every write example uses a never-deleted pool member from `+91 90000 6xxxx–9xxxx`, shown as "E2E Tmp Member"; menu items are seed placeholders ("Ginger", "Vanilla") until the owner supplies Q11.)

### 0. Cross-cutting rules (04 additions)
- **Words.** "Check in" (verb, button), "check-in" (noun). "Token" for the visit number, always 3 digits as formatted by `@wp/domain` (`012`), read by TalkBack digit by digit ("token 0 1 2"). The cost is always "1 shake credit" and is named with the center ("1 shake credit from E2E Center"). Tea is "free" (never "complimentary"). Never "points", "wallet", "transfer" (03 rule).
- **Flow (one full-screen stack over the member home):** Wallet "Check in" → [Camera permission §2, only when not granted] → Scanner §3 → Confirm center §4 → Order §5 → (Submitting §6) → Visit status §8. Blocked outcomes go to the Blocked screen §7 from Confirm or Order. Hardware back and the header "Close"/"Back" go one step back; from Scanner, Confirm or Blocked they return to the wallet; from Order to Confirm; **from Status always to the wallet** (never back into the order). While Submitting, back is ignored (the request cannot be cancelled; §6). [Likely: implemented as expo-router stack routes or one `CheckInFlow` state machine rendered by `HomeScreen`; architect/builder choose. The flow is reachable only in member mode or Member view.]
- **Order state copy** (one shared function `orderStateLabel(kind, state)` in `@wp/domain`, next to the state machine; text + glyph, glyph hidden from TalkBack):

  | Kind · state | Label (status screen + wallet card) | Glyph | Helper line on status screen |
  |---|---|---|---|
  | tea `queued` | In queue | ○ | "Wait for token 012 at the tea counter." |
  | tea `preparing` | Being prepared | ◐ | "Your tea is being made." |
  | tea `served` | Ready at the tea counter | ● | "Collect your tea at the tea counter." |
  | tea `completed` | Done | ✓ | — |
  | shake `locked` | Waiting for tea | ‖ | "Your shake is ordered. It joins the shake queue when your tea is done." |
  | shake `queued` | In queue | ○ | "Wait for token 012 at the shake counter." |
  | shake `preparing` | Being prepared | ◐ | "Your shake is being made." |
  | shake `served` | Served | ✓ | — |
  | unknown/other (e.g. 05 cancel) | Ask at the counter | i | "Please ask the staff at the counter." |

  State badges use `StatusBadge`-style pills: ink text on mint (`● ◐ ○ ✓`, 9.96:1) or ink on line for "Waiting for tea" (9.87:1). **Not** muted on line: that pair is 4.35:1 and fails 4.5:1 at 14 sp (the existing 02 `○ Inactive` badge has the same defect; flagged for the builder, out of 04 scope) [Certain: computed].
- **Idempotency (intent; 02 §0 "one key per dialog open" adapted):** the Order screen creates one key when Place order is first pressed and freezes the payload with it. "Try again" after a network failure resends the **same key and payload**. Changing the order after a failure ("Change order", §6) discards the key; the next press makes a new one. A lost first request then answers `active_visit_exists` and the app goes to that visit (§7), so no path double-debits. The key lives in screen memory only (not on the device) [Likely].
- **No optimistic orders** (architecture): nothing on screen claims an order, token or debit until the server's success answer.
- **Timing (intent metric 6a):** the app records the moment a valid center link is decoded (§3) and sends elapsed ms with Place order **[ARCH: request field, e.g. `scanToSubmitMs`/elapsed to acceptance]**. Invisible to the member; no UI.
- **Large font / small width (all 04 screens):** designed at 360 × 640 dp, must work at 320 dp width and font scale 200 %: every screen scrolls (`ScrollView`), primary actions stay in the scroll flow (no fixed bottom bar that can cover content at 200 %), buttons grow in height and wrap text (`minHeight` 52, no fixed height), the token keeps `allowFontScaling` but caps at `maxFontSizeMultiplier` 1.5 so `012` never wraps, and the menu grid (§5) falls to one column below 360 dp or above font scale 1.3.

### 1. Android: Member wallet changes (03 §9a) — B
| | |
|---|---|
| Check in button | New primary button (full width, 52 dp, green, paper text 7.71:1) placed **between the center row and the balance hero**, label "Check in", sub-text under it (muted, 14) "Scan the QR code at your center's counter." Accessible label "Check in, scan the QR code at your center". Visible whenever the member has ≥ 1 readable membership, including when the selected center is paused or at 0 (the scanned center may differ; the block is explained after the scan, §7) [Likely]. 0 memberships (§9d of 03): no button. |
| Offline | Button **disabled** with the reason visible right under it, replacing the sub-text: "Connect to the internet to check in." (03 rule: actions that need the server are disabled while the banner shows; the reason is never hidden). |
| Active visit card | When `my_active_visits` **[ARCH]** returns ≥ 1 row, one card per active visit sits **above** the Check in button (newest first): paper card, radius 24, eyebrow "YOUR VISIT AT E2E CENTER", token "012" (32, bold), two lines "Tea · ○ In queue", "Shake · ‖ Waiting for tea", button "View your order" (secondary, 48 dp). One accessible element for the summary ("Your visit at E2E Center, token 0 1 2, tea in queue, shake waiting for tea") + the button. A visit at another center than the selected one still shows (it carries its own center name and no balance, so §0 03 "no other center's balance" holds). The Check in button stays (one active visit per member **per center**, CHK-01). |
| History | `debit` rows use the existing 03 label "Shake" with secondary line "Token 012" **[ARCH: `ledger_history` exposes the visit's token, or a visit ref the app resolves]**, change `−1`; TalkBack "Shake, token 0 1 2, 6 December 2026, 1 credit used". |
| Refresh | The wallet's existing re-reads (start, foreground, reconnect, pull-to-refresh, Try again) also re-read `my_active_visits`. No periodic refresh on the wallet. |
| Staff Member view | Same as above inside Member view (O-9). Staff home itself gets no check-in entry. |

### 2. Android: Camera permission — B
| | |
|---|---|
| Purpose | Get camera access with an honest reason; recover if refused. No fallback to picking a center (O-7). |
| Entry | Check in, when `useCameraPermissions()` is not `granted`. Granted → straight to §3 (no screen). |
| **2a First ask** (`status: undetermined`) | Header "Back". Illustration-free card: h1 "Scan to check in" · body "Wellness Pass uses your camera only to read the QR code at your center's counter. It doesn't take or save photos." · primary "Allow camera" → Android system dialog · secondary text button "Not now" → wallet. Granted → §3 immediately; denied → 2b. |
| **2b Denied, can ask again** (`canAskAgain: true`) | h1 "Camera access is off" · body "To check in, Wellness Pass needs your camera to scan the QR code at the counter." · primary "Allow camera" (asks again) · "Not now". |
| **2c Permanently denied** (`canAskAgain: false`) | h1 "Turn on camera access in Settings" · body "Camera access is turned off for Wellness Pass. Open Settings, tap Permissions, then Camera, and choose Allow only while using the app." · primary "Open Settings" (`Linking.openSettings()`) · secondary "Back to home". On return to the foreground the app re-checks: granted → §3 automatically with polite announcement "Camera is on."; still denied → stays on 2c. |
| States | Loading (permission being read): spinner labelled "Checking camera access" (normally < 100 ms, no layout shown). Offline: unaffected (no network needed). Large font: body wraps, buttons stack full width. |
| a11y | Focus starts on h1 on each sub-state change (sub-state change announced by the new h1). Buttons ≥ 48 dp (primary 52). No error colour on 2b/2c: they are info states (no "!" icon). |

### 3. Android: Scanner — B
| | |
|---|---|
| Purpose | Read the center's QR quickly; reject anything that is not a Wellness Pass center link without leaving the camera. |
| Layout | Full-screen `CameraView` (`barcodeScannerSettings: { barcodeTypes: ['qr'] }`, back camera). Over it: dimmed overlay with a clear square cut-out (≈ 70 % of width, max 280 dp) with 4 paper corner marks; top bar on an ink panel (paper text 12.18:1): "Close" (left, 48 dp, label "Close scanner") and title "Scan the center QR"; bottom panel (ink, radius 24): instruction "Point your camera at the Wellness Pass QR code at your center's counter." + "Light" toggle (48 dp, `accessibilityRole="switch"`, label "Flashlight", checked state; `enableTorch`). Text never sits on the raw camera image. |
| Decode rule | `parseCenterLink(text)` **[ARCH: `@wp/domain`, allowed host(s) from config, path `/c/<slug>`, slug format = D-25 slug rule]** → slug or `invalid`. Valid → stop scanning at once (one decode only, guard against the burst of callbacks), short vibration, polite announcement "Code scanned.", record decode time (§0), go to §4. |
| Invalid / foreign QR | Any other content (another site, plain text, a malformed or other-host link): the camera keeps running; an inline message slides into the bottom panel with "!" (danger on paper chip, 7.5:1): "This isn't a Wellness Pass center code. Scan the QR code shown at your center's counter." Announced politely **once per distinct code**; the same code is ignored for 3 s so the message does not flicker or repeat. The content of a foreign code is never shown, opened or logged. |
| Slow scan hint | After 20 s without a valid code, the instruction changes to "Having trouble? Move closer, hold the phone steady, and turn on the light if it's dark. Staff can help." (polite, once). |
| States | **Starting:** black + spinner "Starting camera". **Camera error** (`onMountError`, camera in use or unavailable): card "! We couldn't start the camera." + "Try again" + "Back to home". **Permission revoked while open** (Settings in background): on resume → §2c. **Offline:** banner at the top of the ink bar; scanning still works; the network is needed in §4 (keeps the flow fast when the connection returns). **App backgrounded:** camera released; on return it restarts. **TalkBack:** on open, focus goes to the title and the instruction is read; the camera preview is `importantForAccessibility="no"`; success is confirmed by announcement + vibration, not only by the screen change. |
| Test entry (O-8) | Only in the E2E/test build profile: a non-visual entry (e.g. a `wellnesspass://` deep link or test hook) hands a link string to **the same decode handler** as the camera, so Maestro covers parse, invalid copy and everything after. No visible control and no code path in the build members install **[ARCH/tester: mechanism; UX requires only that it calls the same handler]**. |

### 4. Android: Confirm center — B
| | |
|---|---|
| Purpose | Make sure the member orders at the center they are standing in (PRD §13.4), with that center's balance and status, before anything is chosen. |
| Reads | One read by slug **[ARCH: `checkin_context(slug)` (RPC or Edge GET) → `{ center: {id, name, location} | code, membership: {status, balance}, activeVisit: {visitId, token} | null, menu }`; refusals as codes, §11]**. The menu comes with it so §5 opens instantly. |
| Layout (TalkBack order) | Offline banner · header "Back" · eyebrow "CHECK IN AT" · **center name** (28, semibold, `accessibilityRole="header"`) · location (muted) · when the scanned center differs from the wallet's selected center: info line (mint, "i", polite) "This is a different center from the one you were viewing (E2E Center)." · balance row (paper card): "9 shakes left at E2E Center B" (one element) + `● Active` · line "Tea is free. Your shake uses 1 credit from E2E Center B." · primary "Continue" (52 dp) · secondary "Not this center? Scan again" (→ §3). |
| States | **Loading:** center name area shows "Finding your center…" with spinner (`accessibilityLabel` same); Back works. **Success:** as layout. **Active visit at this center:** no confirm; go to §8 for that visit with a notice (§7d). **Paused / 0 credits / not a member / inactive / unknown:** §7 replaces this screen (no menu shown). **Error:** "! We couldn't load this center." + "Try again" (same slug) + "Back to home". **Offline:** card "You're offline. Connect to the internet to check in at this center." + "Try again" (also retried automatically on reconnect); the slug is kept, no rescan needed. **Session ended:** 02 R9. |
| Center switch | Nothing changes in the wallet here. The wallet's selected center (`useMemberCenter`) switches to the scanned center **only when the order is accepted** (§6), so Back/cancel leaves the member where they were [Likely]. |

### 5. Android: Order — B
| | |
|---|---|
| Purpose | Choose tea (or Surprise me), tea temperature and a shake; see the cost and the balance after; place one combined order. Tea-only is not offered anywhere. |
| Layout (TalkBack order) | Offline banner · header "Back" · eyebrow "YOUR ORDER AT E2E CENTER" · h1 "Choose your tea and shake" · **Tea** group (`accessibilityRole="radiogroup"`, label "Tea flavor"): grid of choice tiles (2 columns, ≥ 56 dp high, radius 12; selected = 2 dp green border + mint fill + "✓" glyph + `accessibilityState.checked`; never colour alone): one per active menu flavor + **"Surprise me"** tile (sub-text "We pick a flavor for you", label "Surprise me, we pick a tea flavor for you") · **Temperature** group (radiogroup "Tea temperature", segmented row of the menu's options, e.g. "Hot" / "Warm", each ≥ 48 dp; the menu's default is preselected **[ARCH: menu marks a default]**) · **Shake** group (radiogroup "Shake", tiles as tea; heading "Shake (uses 1 credit)") · **Summary card** (paper, radius 24): "Tea · Ginger · Warm — free" / "Shake · Vanilla — 1 shake credit" / divider / "1 shake credit will be used at E2E Center." / "Shakes left after: 9" (one live line, `accessibilityLiveRegion="polite"`, updates as choices change) · primary **"Place order"** (52 dp) · text "Cancel" (→ wallet, confirms nothing was ordered: no dialog needed). |
| Defaults | No tea and no shake preselected (the member decides; avoids accidental orders) [Likely]. A 1-item group is preselected. [Uncertain, proposal for owner: preselect the member's last order at this center from a device preference to shorten repeat visits; not in 04 unless approved.] |
| Validation | Place order stays **enabled** (03 rule). Pressing it with a group empty sends nothing and shows "! Choose a tea flavor." / "! Choose a shake." under the group, focus to the first incomplete group; summary line reads "Choose a tea and a shake to see the total." |
| Menu states | **Empty tea or shake menu** (seed missing): dashed card "E2E Center hasn't set up its drink menu yet. Please ask at the counter." and no Place order (cannot order tea-only or shake-only). **Item became unavailable** at submit (`menu_item_unavailable`): that tile shows "Not available now" (disabled, reason text visible), selection cleared, error under the group "! That choice isn't available now. Choose another.", menu re-read. |
| Balance | The balance shown is from §4's read; the server's answer is authoritative (§6). Balance 1 → "Shakes left after: 0" (plain text, no alarm). |
| States | Loading never shown (menu prefetched in §4); if the user arrives without a menu (re-entry) → "Loading the menu…". Offline: banner, Place order disabled with the visible reason "Connect to the internet to place your order." under it, choices kept. Large font/small width: tiles one column; summary wraps; button below summary in the scroll flow. |

### 6. Android: Submitting, failure and recovery — B
| State | Behaviour |
|---|---|
| **Submitting** | Place order → busy label "Placing order…" + spinner, all choices and Back disabled, hardware back ignored; one in-flight ref + frozen key/payload (a double tap sends one request, UX-AC-9). Expected ≤ 1.5 s (D-43 class). After 8 s the line "Still working… Please keep the app open." appears (polite). |
| **Accepted** | Server returns `{ visitId, token, centerId, teaState, shakeState, teaFlavor (resolved if Surprise me), temperature, shake, balanceAfter }` **[ARCH]**. The app selects that center in `useMemberCenter`, replaces the flow with §8 (Back from §8 → wallet, never to Order), announces "Order placed. Your token is 0 1 2.", vibrates once. An idempotent replay returns the same body; the UI is identical. |
| **Network failure / timeout** (no answer, offline mid-request, 5xx `error`) | Stay on Order with choices kept, alert card under the summary: "! We couldn't confirm your order. Your credit is only used if the order went through. Try again to check." + primary **"Try again"** (same key + payload) + secondary "Change order" (unfreezes the choices, drops the key). Focus moves to the alert. If offline, Try again waits behind the banner (disabled with reason) and is **not** auto-sent on reconnect (the member decides) [Likely]. |
| **Lost response, app killed or reopened** | On app start/foreground in member mode, `my_active_visits` **[ARCH]** is read; if the order had been accepted, §9 routing opens its status screen (same token). If no visit exists, nothing was debited; the member scans again. No pending order is stored on the device [Likely]. |
| **Refusal codes at submit** | `membership_paused`, `no_credits`, `not_member`, `center_inactive`, `center_not_found` → §7 (state changed since §4). `active_visit_exists` → §7d (incl. a lost first request answered by a retry with a new key). `menu_item_unavailable`, `invalid_order` → §5 group errors. `idempotency_conflict` → alert "Your order changed after it was sent. Check your choices and place it again." (new key on next press; only reachable by a client bug). `rate_limited` → 03 copy. `unauthorized` / `pin_change_required` → 02 R9. |

### 7. Android: Blocked states (shared `CheckInBlocked` screen) — B
Layout: header "Close" · status card (paper, radius 24) with icon glyph + h1 + body (each blocked message names the center and a recovery path, PRD §11) · one primary action · "Back to home". Focus to h1, announced politely. Info tone (ink, "i") for situations the member cannot fix in the app; never a red screen.
| Case (code) | h1 | Body | Primary |
|---|---|---|---|
| a. Paused (`membership_paused`) | Paused at E2E Center | "Your membership at E2E Center is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin." | "Back to home" (only) |
| b. 0 credits (`no_credits`) | No credits left at E2E Center | "You have 0 shakes left at E2E Center. Ask the center admin to add your plan. Tea is served only with a shake order." | "Back to home" |
| c. Not a member (`not_member`, + center name) | You're not a member at E2E Center B | "This QR code is for E2E Center B. Ask the center admin there to add you, or scan the code at your own center." | "Scan again" |
| c′. same, no name returned | You're not a member at this center | "Ask the center admin here to add you, or scan the code at your own center." | "Scan again" |
| d. Active visit (`active_visit_exists`, + token, visitId) | (no blocked screen) → §8 for that visit with a notice at the top: "You're already checked in at E2E Center, token 012." | — | — |
| e. Center inactive (`center_inactive`) | E2E Center isn't taking check-ins | "Check-in is turned off at this center right now. Please ask at the counter." | "Back to home" |
| f. Unknown center (`center_not_found`) | We don't recognise this center | "This code doesn't match a Wellness Pass center. Scan the QR code shown at your center's counter." | "Scan again" |
Multi-center note: a member paused or at 0 at center A who scans center B is judged by B only (PRD §13.5); copy never mentions A's balance.

### 8. Android: Visit status — B
| | |
|---|---|
| Purpose | Show the token and where tea and shake are, until the visit ends. The screen the member shows at the counter. |
| Entry | Accepted order (§6) · `active_visit_exists` (§7d) · wallet card "View your order" · app start/foreground with an active visit (§9). |
| Reads | `my_active_visits` / one visit by id **[ARCH: member-readable view, own rows only: visitId, center name, token, tea flavor (resolved), temperature, shake, tea state, shake state, accepted_at, visit state; no other member's data; `not pin_change_pending()`]**. |
| Layout (TalkBack order) | Offline banner · header "Back to home" · notice (if any, §7d) · eyebrow "YOUR VISIT AT E2E CENTER" · **token block** (green, radius 24, paper text): eyebrow "YOUR TOKEN", token "012" (64 sp, bold, tabular, letter-spacing 4), line "Show this token at the counter." — one element: "Your token is 0 1 2 at E2E Center" · **Tea card**: "Tea" + state pill (§0) + "Ginger · Warm" (Surprise me: "Surprise me: Mint", or "Surprise me" if the server doesn't resolve it, Q7) + helper line (§0) · **Shake card**: "Shake" + pill + "Vanilla" + helper · line "1 shake credit used at E2E Center." · "Updated 10:42 am" (muted 5.37:1 on paper) · reserved space for 05 "Done with tea" (not built in 04). Each card is one accessible element ("Tea, Ginger, warm, in queue. Wait for token 0 1 2 at the tea counter."). |
| Refresh (O-4) | Pull-to-refresh (`RefreshControl`, label "Refresh order status") + periodic re-read every **10 s while the screen is in the foreground and online** (Q10, [Likely]); stops in the background or offline; one read in flight at a time. On a state change: pill updates and a polite announcement once ("Tea: ready at the tea counter."); unchanged refreshes announce nothing. "Updated …" changes on each successful read. |
| States | **Loading (entered by id, nothing on screen yet):** "Loading your order…". **Refresh error while online:** keep the last token and states, line "! Couldn't update. Last updated 10:42 am." + "Try again" (periodic refresh keeps trying). **Offline:** banner; **token and last states stay on screen** (screen memory only, never stored), pills get the suffix line "As of 10:42 am · You're offline"; refresh resumes automatically on reconnect [Likely; this deliberately differs from the 03 wallet cut (no numbers offline): the token never changes and is what the counter needs; no balance is shown here. Owner to confirm]. **Error on first load:** "! We couldn't load your order." + "Try again" + "Back to home". **Visit ended** (shake served / visit completed, from 05 on): token block turns mint with ink text, h1 "Enjoy your shake!" + "Your visit at E2E Center is complete." + "Back to home"; periodic refresh stops. **Visit not found** (ended and no longer active, or cancelled in 05): "This visit has ended. Ask at the counter if something's wrong." + "Back to home". **Small width/200 %:** token capped (§0), cards stack, nothing truncated. Screen stays awake? No (battery); [Uncertain: `expo-keep-awake` while open, owner/staff feedback]. |

### 9. Android: Routing with an active visit — B
- **App start / foreground in member mode** (not Member view): after the account read, if `my_active_visits` has ≥ 1 row, open §8 for the newest; Back → wallet. Only once per foreground (closing it does not reopen it until the next start/foreground) [Likely].
- **Staff:** start on Staff home as today (03 §9c); no auto-open. In Member view the wallet card (§1) leads to §8.
- **Visit at a center that became inactive** (D-40 hides it): no card, no auto-open (the read returns nothing) [Likely; architect: visits of a deactivated center follow D-40].

### 10. Center QR poster and `/c/<slug>` landing (04-A script output; no app UI)
- **Poster** (A4 portrait PDF + PNG per center, generated by the 04-A script; printed by the center admin): top brand line "WELLNESS PASS" (green, letter-spaced) · center name (≥ 40 pt, ink, wraps to 2 lines max) · location (if set, 18 pt muted) · **QR** centred, ≥ 9 cm square, pure black on white, quiet zone ≥ 4 modules, error correction M or Q, encoding exactly `https://<final domain>/c/<slug>` (O-6: not printed until the domain is final) · instruction block (≥ 20 pt): "1. Open the Wellness Pass app. 2. Tap Check in. 3. Scan this code." · small line (12 pt): "Tea is free. Each shake uses 1 credit." · footer (10 pt muted): "Center code: <slug>" (helps staff and support; slug is public). **No** member data, phone, balance, date, secret or staff name. One center per page; the same layout at A5 must still scan (QR ≥ 6 cm) [Likely].
- **Landing `/c/<slug>`** (web, intent Q4 minimum; a phone camera opening the link lands here): h1 center name (or "Wellness Pass" for an unknown/inactive slug, never "not found" detail), body "To check in, open the Wellness Pass app and tap Check in. Scanning this code with your phone camera doesn't check you in." No sign-in, no member data, no order. Same tokens as console (cream/paper/ink), one axe pass [Likely; architect owns the route].

### 11. Error code → copy (04 codes; names are proposals for reconciliation)
All codes are member-facing (Android, new `ErrorCopySurface` `'checkin'`); `{center}` = the scanned center's name.
| Code (assumed) | When | Where / copy |
|---|---|---|
| `center_not_found` (new) | slug unknown | §7f |
| `center_inactive` (reused, new surface) | center deactivated | §7e: "{center} isn't taking check-ins" |
| `not_member` (new, + `centerName` optional) | no membership at that center (or hidden by D-40) | §7c/c′ |
| `membership_paused` (new) | paused (D-17) | §7a (intent: "Paused at {center}. Please speak to the center admin.") |
| `no_credits` (new) | balance 0 under the row lock | §7b (intent: "No credits left at {center}. Ask the center admin to add your plan.") |
| `active_visit_exists` (new, + `visitId`, `token`, `centerName`) | one active visit per member per center | §7d notice: "You're already checked in at {center}, token {token}." |
| `menu_item_unavailable` (new, + `field`: tea/temperature/shake) | item inactive or not this center's | §5 group error |
| `invalid_order` (new; tea-only / shake missing / malformed) | client bug | §5: "! Choose a tea and a shake." (UI never sends it) |
| `idempotency_conflict`, `rate_limited`, `invalid_request`, `error`, network | — | §6; `rate_limited` "Too many changes in a short time. Wait a minute and try again." (02); others the §6 network copy |
| `unauthorized`, `pin_change_required` | any | 02 R9 "Your access changed. Please sign in again." |
Not API codes (UI copy): invalid/foreign QR (§3, client-side), camera states (§2, §3), status refresh errors (§8), menu-empty card (§5). If the architect merges `no_credits` into the existing `would_go_negative`, the member copy stays §7b (surface decides).

### 12. Copy deck (new strings; keys for the builder)
| Key | Copy |
|---|---|
| wallet.checkin / sub / offline / a11y | Check in / Scan the QR code at your center's counter. / Connect to the internet to check in. / Check in, scan the QR code at your center |
| wallet.visitCard | YOUR VISIT AT {CENTER} / Tea · {state} / Shake · {state} / View your order |
| ledger.debit.secondary | Token {token} |
| perm.first | Scan to check in / Wellness Pass uses your camera only to read the QR code at your center's counter. It doesn't take or save photos. / Allow camera / Not now |
| perm.denied | Camera access is off / To check in, Wellness Pass needs your camera to scan the QR code at the counter. |
| perm.blocked | Turn on camera access in Settings / Camera access is turned off for Wellness Pass. Open Settings, tap Permissions, then Camera, and choose Allow only while using the app. / Open Settings / Back to home / Camera is on. |
| scan.* | Scan the center QR / Point your camera at the Wellness Pass QR code at your center's counter. / Flashlight / Close scanner / Code scanned. / Starting camera / We couldn't start the camera. |
| scan.invalid / slow | This isn't a Wellness Pass center code. Scan the QR code shown at your center's counter. / Having trouble? Move closer, hold the phone steady, and turn on the light if it's dark. Staff can help. |
| confirm.* | CHECK IN AT / This is a different center from the one you were viewing ({center}). / {n} shakes left at {center} / Tea is free. Your shake uses 1 credit from {center}. / Continue / Not this center? Scan again / Finding your center… / We couldn't load this center. / You're offline. Connect to the internet to check in at this center. |
| order.* | YOUR ORDER AT {CENTER} / Choose your tea and shake / Tea flavor / Surprise me / We pick a flavor for you / Tea temperature / Shake (uses 1 credit) / {tea} · {temp} — free / {shake} — 1 shake credit / 1 shake credit will be used at {center}. / Shakes left after: {n} / Choose a tea and a shake to see the total. / Place order / Placing order… / Still working… Please keep the app open. / Cancel |
| order.errors | Choose a tea flavor. / Choose a shake. / That choice isn't available now. Choose another. / Not available now / {center} hasn't set up its drink menu yet. Please ask at the counter. / Connect to the internet to place your order. |
| order.network | We couldn't confirm your order. Your credit is only used if the order went through. Try again to check. / Try again / Change order |
| order.conflict | Your order changed after it was sent. Check your choices and place it again. |
| blocked.* | §7 table |
| status.* | YOUR VISIT AT {CENTER} / YOUR TOKEN / Show this token at the counter. / Your token is {digits} at {center} / 1 shake credit used at {center}. / Updated {time} / Couldn't update. Last updated {time}. / As of {time} · You're offline / Loading your order… / We couldn't load your order. / Order placed. Your token is {digits}. / Refresh order status |
| status.end | Enjoy your shake! / Your visit at {center} is complete. / This visit has ended. Ask at the counter if something's wrong. / Back to home |
| states | §0 table (`orderStateLabel`) |
| poster / landing | §10 |

### 13. New and changed shared components (parallel-overlap impact)
| Component | Where | New / changed | Used by | Overlap note |
|---|---|---|---|---|
| `MemberWallet` Check in button + `ActiveVisitCard` | `apps/mobile/src/components/` | changed / new | 04; 05 adds "Done with tea" state | Medium: 05 edits the card's states only via `orderStateLabel`. |
| `CheckInFlow` (or stack routes): `CameraPermissionScreen`, `ScannerScreen`, `ConfirmCenterScreen`, `OrderScreen`, `CheckInBlocked` | `apps/mobile/src/components/checkin/` | new | 04 | None today; 07 guest visit may reuse `OrderScreen`. |
| `VisitStatusScreen` + `OrderStatePill` | `apps/mobile/src/components/` | new | 04; 05 (Done with tea, Realtime), 06 reuses pill copy | **High for 05:** keep the refresh source behind one hook (`useVisitStatus`) so 05 swaps polling for Realtime. |
| `ChoiceTile` / `ChoiceGroup` (radio tiles) | `apps/mobile/src/components/` | new | 04 order; 08 menu preview | Low. |
| `ErrorLine`, `TryAgain` | today private in `MemberWallet.tsx` | **changed: extract** to shared components | 03 wallet, all 04 screens | Low; pure move, no copy change. |
| `orderStateLabel`, `parseCenterLink`, `formatToken`, `errorCopy` codes + surface `'checkin'`, `ledgerEntryLabel` debit secondary | `packages/domain` | new / changed | mobile, web (05 console, 06 TV) | Architect owns names; copy is §0/§11. |
| `useMemberCenter` | `src/lib/` | changed: `select()` called after acceptance | 04 | Low. |

### 14. UX acceptance criteria (one test each; [A] 04-A, [B] 04-B; ♿ accessibility)
Fixtures: …0001 E2E Member is **read-only** (display-only checks). Every check-in uses a fresh never-deleted pool member ("a test member") with its own grants at E2E Center / E2E Center B; O-5: one check-in per test member per center until 05.
- **UX-AC-1 [B]** Given a test member with 1 membership and 3 credits, when they open the wallet, then a "Check in" button with "Scan the QR code at your center's counter." shows above the balance hero; given offline, then it is disabled and "Connect to the internet to check in." is visible under it; given 0 memberships, then no Check in button.
- **UX-AC-2 [B]** Given camera permission undetermined, when Check in is tapped, then "Scan to check in" with "Allow camera" and "Not now" shows before any system dialog; when denied once, then "Camera access is off" with "Allow camera"; when permanently denied, then "Turn on camera access in Settings" with "Open Settings" and "Back to home" and **no** option to pick a center (O-7).
- **UX-AC-3 [B]** Given permission permanently denied and the member returns from Settings with camera allowed, when the app comes to the foreground, then the scanner opens without another tap and "Camera is on." is announced.
- **UX-AC-4 [B]** Given the scanner (E2E test entry), when a non-Wellness-Pass link, plain text, or a link with another host or a malformed slug is injected, then "This isn't a Wellness Pass center code. …" shows, the scanner stays open, and no request is made; the same code injected again within 3 s does not re-announce.
- **UX-AC-5 [B]** Given a test member at E2E Center and E2E Center B with E2E Center selected, when E2E Center B's link is injected, then Confirm shows "E2E Center B" as the header, "This is a different center from the one you were viewing (E2E Center).", the E2E Center B balance and status, and no E2E Center balance; when they press Back, then the wallet still shows E2E Center.
- **UX-AC-6 [B]** Given Order with nothing chosen, when "Place order" is pressed, then no request is sent, "! Choose a tea flavor." and "! Choose a shake." show under their groups and focus moves to the Tea group; there is no way to place an order without a shake.
- **UX-AC-7 [B]** Given a test member with 3 credits at E2E Center, when they choose a tea, temperature and shake, then the summary shows "1 shake credit will be used at E2E Center." and "Shakes left after: 2"; given "Surprise me", then the summary reads "Surprise me · {temp} — free".
- **UX-AC-8 [B]** Given a valid order, when "Place order" is pressed, then "Placing order…" shows, choices and Back are disabled, and on success the status screen shows a 3-digit token, "Tea · ○ In queue", "Shake · ‖ Waiting for tea", "1 shake credit used at E2E Center."; Back goes to the wallet, which shows the active visit card with the same token, the balance 1 lower, and a history row "Shake · Token {token} −1".
- **UX-AC-9 [B]** Given a double tap on "Place order", then exactly one request is sent (one visit, one debit) and one token is shown.
- **UX-AC-10 [B]** Given the first Place order request's response is dropped (network double), when "We couldn't confirm your order…" shows and "Try again" is pressed, then the same idempotency key and payload are sent and the same token is shown, with exactly one debit; given "Change order" then a new order, then the app shows the existing visit with "You're already checked in at E2E Center, token {token}." and no second debit.
- **UX-AC-11 [B]** Given an accepted order whose response was lost and the app is killed, when the member reopens the app, then the status screen for that visit opens with the same token.
- **UX-AC-12 [B]** Given a test member paused at E2E Center (and, separately, a test member with 0 credits there), when E2E Center's link is injected, then the blocked screen shows "Paused at E2E Center" / "No credits left at E2E Center" with the §7 body, no menu is shown, and nothing is written; given a test member paused at E2E Center but active with credits at E2E Center B, when B's link is injected, then Confirm shows B normally.
- **UX-AC-13 [B]** Given a test member with an active visit at E2E Center, when E2E Center's link is injected, then the status screen of that visit opens with the notice "You're already checked in at E2E Center, token {token}." and no Order screen appears.
- **UX-AC-14 [B]** Given links for a center where the test member has no membership, a deactivated center and an unknown slug, then the §7c, §7e and §7f screens show with their exact copy and "Scan again"/"Back to home".
- **UX-AC-15 [B]** Given the status screen online, when the server state changes between periodic reads (test double or state fixture), then the pill updates within one refresh interval, "Updated {time}" changes, and the change is announced once; an unchanged refresh announces nothing; pull-to-refresh triggers a read.
- **UX-AC-16 [B]** Given the status screen loaded, when the device goes offline, then the banner shows, the token stays, the states show "As of {time} · You're offline", periodic reads stop, and they resume without a tap on reconnect.
- **UX-AC-17 [B]** Given each 04 code in §11 (forced via doubles), then `errorCopy(code, {surface:'checkin', center})` returns the exact copy and it renders at the stated place ("!" for errors, "i"/none for info) (Vitest exact-copy + one jest-expo render per screen).
- **UX-AC-18 [B]** Given a test staff member at E2E Center with a membership there, in Member view, then "Check in" is available and a check-in debits their own membership (O-9); given staff mode (default), then no Check in and no auto-open of an active visit.
- **UX-AC-19 [B] ♿** Given TalkBack on the Order screen, then reading order is banner → Back → eyebrow → h1 → Tea radiogroup (each tile "Ginger, radio button, 1 of 4, not checked") → Temperature → Shake → summary → Place order → Cancel; selection is announced as "checked"; the selected tile is distinguishable without colour (✓ + border).
- **UX-AC-20 [B] ♿** Given TalkBack on the status screen, then the token block is one item "Your token is 0 1 2 at E2E Center", each order card is one item including state and helper, and pills carry text + glyph (glyph not read).
- **UX-AC-21 [B] ♿** Given the scanner with TalkBack on, then focus starts on "Scan the center QR", the instruction is read, the camera preview is not focusable, "Close scanner" and the "Flashlight" switch (with checked state) are reachable, and a valid scan announces "Code scanned." before Confirm.
- **UX-AC-22 [B] ♿** Given every 04 screen, then every touch target is ≥ 48 dp (choice tiles ≥ 56 dp, primary 52 dp), all text/background pairs are ≥ 4.5:1 (state pills ink on mint/line, never muted on line), and status is text + glyph, never colour alone.
- **UX-AC-23 [B] ♿** Given a 320 dp wide screen at font scale 200 %, then Confirm, Order, Blocked and Status scroll with no truncated or overlapping text, the token "012" stays on one line, tiles are one column, and Place order is reachable by scrolling (not hidden behind a fixed bar).
- **UX-AC-24 [B] ♿** Given each flow step change (permission sub-state, Confirm, Order, Blocked, Status), then accessibility focus lands on that screen's h1/header, and hardware back follows §0 (Status → wallet; Submitting → ignored).
- **UX-AC-25 [A]** Given the poster script for E2E Center, then the PDF/PNG contains the center name, the instruction "1. Open the Wellness Pass app. 2. Tap Check in. 3. Scan this code.", "Center code: e2e-center" and a QR that decodes exactly to `https://<configured domain>/c/e2e-center`, and contains no phone, member name, balance or date (decode + text-extract test).
- **UX-AC-26 [A]** Given `/c/e2e-center` and `/c/unknown-slug` on web, then the landing shows "E2E Center" (resp. "Wellness Pass") and "To check in, open the Wellness Pass app and tap Check in. …", no sign-in or member data, and one axe pass reports 0 serious/critical violations.
- **UX-AC-27 [B]** Given the member APK build (not the E2E profile), then no visible test control exists and the test scan entry is absent (build-profile check, O-8).

## Role reconciliation (designer → architect; to settle at the spec gate)
1. **Codes** (§11): `center_not_found`, `not_member` (+ optional `centerName`), `membership_paused`, `no_credits`, `active_visit_exists` (+ `visitId`, `token`, `centerName`), `menu_item_unavailable` (+ `field`), `invalid_order`; reuse `center_inactive`, `idempotency_conflict`, `rate_limited`, `invalid_request`, `error`, `unauthorized`, `pin_change_required`. New `ErrorCopySurface` `'checkin'`. Names are proposals; `no_credits` vs reusing `would_go_negative` is the architect's call (copy stays §7b).
2. **Pre-order read** by slug (`checkin_context`): center name/location or refusal code, membership status + balance, active visit at that center, the center's active menu (ids, names, temperature options with a default, shakes). Without it, §4/§7 can only fail at submit.
3. **Accept response:** visitId, token, centerId, tea/shake states, resolved flavor (Q7), temperature, shake, balanceAfter. Replays return the identical body.
4. **Member read `my_active_visits`** (own rows, RLS + `not pin_change_pending()`, D-40 for deactivated centers): fields listed in §8; drives wallet card, status screen and reopen routing.
5. **`ledger_history`** exposes the debit's token (or visit ref) for "Shake · Token 012".
6. **`parseCenterLink`** in `@wp/domain` with the allowed host list from config (domain open, O-6); slug rule D-25.
7. **Timing field** on the accept request (intent metric 6a).
8. **Owner:** offline status keeps the token on screen (§8), refresh interval 10 s (Q10), Surprise-me resolution (Q7), keep-awake, last-order preselect (all marked [Likely]/[Uncertain]).

## Orchestrator reconciliation (spec gate, 6 Dec)
**Owner rulings (6 Dec, spec gate):** R-1 architect's app-side check (no `checkin_context`) · R-2 conform AC-28 to O-8 · R-3 token stays visible offline, states greyed with "last updated" · R-4 all trims accepted (D-49 reads + console token column → 05; T9, flashlight, slow-scan hint, "Still working…" dropped; one HTML+PNG poster; wallet "View your order" row; 04-A day-4 checkpoint) · R-5 placeholder menu for the test center now, Pondicherry on owner content · R-6 all proposals confirmed · R-7 test changes #24–#34 approved as written in Test strategy. Post-gate edits R-2/R-4/R-8 are applied by the architect/designer in a follow-up `arch:`/`design:` commit before the plan; they implement these rulings and add nothing else.

Where architect and designer differ, the **architect's API/codes/field names govern** (`tokenNo`, `shake_required`, `member-checkin` response shape, "Try again" reuses the key only after no answer); the designer's copy, states and screens govern UX. The tester's strategy already follows this rule (its "Depends on reconciliation" list). Items below need an owner ruling or a post-gate edit.

**R-1 Pre-order center check — owner.** Architect: the app decides from `my_memberships.center_slug` with no server call; a slug the member has no membership at shows "not your center" **without a center name** (no existence oracle, no new endpoint). Designer: a `checkin_context(slug)` read that names the center and pre-checks active visit/menu. Recommendation: architect (keeps 04-A scope; planner agrees). Designer then drops `not_member`+name at confirm; `active_visit_exists` is also caught at confirm from the member's own active visits read.
**R-2 Scanner test entry — conform to O-8 (no ruling needed).** AC-28 (route in every build, runtime redirect) contradicts O-8; post-gate, the architect rewrites AC-28 so `e2e-scan` exists only in the `e2e` build profile (tester's build-profile check already assumes this).
**R-3 Offline status screen — owner.** Designer keeps the token and last-known states on screen offline (memory only). 03 ruled the wallet shows no numbers offline. Recommendation: allow the token offline (it is what the member shows at the counter), states greyed with "last updated hh:mm".
**R-4 Scope trims to hold the day-7 tripwire — owner** (planner §4): move D-49 staff/admin visit reads + their matrix rows and the console token column to 05; drop T9; QR script makes one printable HTML poster + PNG (UX-AC-25 says PDF → HTML/PNG); drop flashlight, slow-scan hint and "Still working…" line; wallet shows one "View your order" row instead of a card. Add a day-4 checkpoint for 04-A (M1+M2 pgTAP green).
**R-5 Menus (O-2 gap) — owner.** Architect seeds only fixture/volume centers. Recommendation: the admin script also seeds placeholder menus for the test center now; Pondicherry when the owner supplies content (Q11).
**R-6 Proposed answers — owner confirms:** Q2 one tea + one shake counter per center; Q3 reset from `centers.timezone`, tokens 001–999 then 4 digits, cap 9999/day; Q6 no offline queue; Q7 server resolves "Surprise me" and the member sees the chosen flavor; Q10 refresh 10 s while focused; (b) `cancelled` in the enums now, unused until 05; (c) nightly T8 times mostly the `active_visit_exists` path until 05.
**R-7 Intentional test changes #24–#34 — owner rulings** (Test strategy lists exact changes; none weakens a test; #26, #31, #32 are needed or those tests fail).
**R-8 Post-gate edits (architect, no ruling):** add an AC for two concurrent check-ins at balance 1 (exactly one accepted, balance never < 0); add an AC for the console member-detail debit row (if R-4 keeps it in 04); reword AC-2, UX-AC-10/11/15 (jest-expo double), UX-AC-12, 19, 22/23 (colour-pair unit + manual) per the planner check; existing `○ Inactive` badge contrast 4.35:1 → issue, not 04.
**Open, owner (not blocking the spec):** final web domain for the QR (O-6; printing blocked by `QR_BASE_URL_FINAL=false`); real menu content (Q11); confirm a token-less POST to `member-checkin` is smoke-safe on prod.

## Test strategy
(tester, 6 Dec 2026; from the architect draft (AC-1..32, M1/M2, `member-checkin`, codes, T7–T9, six test changes) and the designer draft (UX-AC-1..27). Where the two differ, the architect's names and API win (see "Depends on reconciliation" at the end).) Suites: **pg** pgTAP `supabase/tests/` · **fn** Deno `supabase/tests/functions/` · **vt** Vitest (domain; web `lib/**`, node env) · **jx** jest-expo · **pw** Playwright `apps/web/e2e/` · **mo** Maestro `apps/mobile/.maestro/` · **sh** `scripts/tests/` (`*.test.sh` + node:test `*.test.ts`) · **M** manual. Every test joins regression and runs red before its step's code. Where: **PR** = CI ephemeral stack (mo only with the `mobile-e2e` label, D-07; every 04-B PR carries the label) · **N** = also the hosted-dev nightly (fn needs `member-checkin.test.ts` added to the regression.yml Deno list, builder) · **L** = ephemeral only · **S** = `@smoke`, read-only, prod-safe · **M** = manual, R1 staging checklist. vt/jx/sh run locally; pg/fn/pw/mo go red → green in CI only (D-08). D-44: every 04-A step that touches migrations, the ledger, the debit trigger or `member-checkin` is a risky step (never batched); the tester records the CI run id, the failing test names and the reason.

### 1. AC → test map
New, **04-A**: pg `0023_isolation_04` (+ `test-utils/isolation_prelude_04.psql`, loads `isolation_prelude_03.psql` and adds visits/menus per persona), `0024_visits_orders`, `0025_debit_backstop`, `0026_member_check_in`, `0027_tokens_04`, `0028_grants_04`, `0029_menu_reads_04`, `supabase/tests/migrations/04_down.test.sh` · fn `member-checkin` · vt `packages/domain/src/{checkin,qr,errorCopy-unchanged}.test.ts` (+ `__fixtures__/error-copy-03.json`), `apps/web/lib/landing-no-db.test.ts` · pw `checkin-landing`, `member-detail-debit` · sh `center-qr.test.ts`. **04-B**: jx `components/checkin/{CameraPermissionScreen,ScannerScreen,ConfirmCenterScreen,OrderScreen,CheckInBlocked}.test.tsx`, `components/{VisitStatusScreen,ActiveVisitCard}.test.tsx`, `lib/{checkin,visits,menu}.test.ts`, `app/e2e-scan.test.tsx` · mo `checkin`, `checkin-refusals`, `checkin-recovery`, `checkin-permission`, `staff-checkin-member-view`, `scripts/checkin.js` · sh `eas-scan-hook.test.sh`, `mobile-native-04` fixtures. **Appended** (existing cases untouched): fn `admin-sql-concurrency` (A), `seed-fixtures` (A); jx `MemberWallet`, `LedgerList`, `HomeScreen`, `routing` (B); pw `smoke` (A); sh `regression-wiring` (A). **Changed** (owner ruling): §3.

| AC | Tests (file: cases) | M. | Where |
|---|---|---|---|
| 1 | pg 0026: 1 visit `active`, `service_day` = A-local date, token; tea `queued` + shake `locked` with snapshotted code/label/temperature; 1 debit −1 with `visit_id`; 1 audit; ok body keys exactly as spec; `balance` = SUM after. fn: 200 + same body shape over HTTP, `balance` = `my_memberships.balance` | A | PR; fn N |
| 2 | pg 0025 unique debit per visit (23505), deferred `visits_complete` (23514 at commit); pg 0026 after a mixed sequence (accepts, refusals, replays, 2 centers): per center count(debit) = count(visits), each visit 1 debit −1 at its membership, `my_memberships` = `member_roster` = SUM = prev − 1. fn after every race (§3 below). **Nightly read-only reconciliation** over all of dev in `volume-timing --full` (0 mismatching visits/debits, whole DB incl. every hosted test check-in) | A | PR; N |
| 3 | pg 0026: same key + hash 5× sequential → identical jsonb (same `tokenNo`, same Surprise flavor), 1 visit/2 orders/1 debit/1 audit; same key + other selection → `idempotency_conflict`, 0 rows. fn: 5× concurrent same key → identical bodies; replay with a different `scanToSubmitMs` → same body (hash excludes it and the key) | A | PR; N |
| 4 | pg 0026: 2nd key with an active visit → 409 `active_visit_exists` + `visitId`, `tokenNo`, `centerName`, balance unchanged, nothing written but the idem row; active visit at B does not block A. fn: two keys concurrent (§3) | A | PR; N |
| 5 | pg 0026, one case per code, each with a before/after count of `visits`, `orders`, `credit_ledger`, `audit_events` (= 0 change): malformed / unknown / reserved slug → `center_not_found`; inactive → `center_inactive` (incl. PA's own membership there, D-40); none → `not_member` + `centerName`; paused → `membership_paused`; 0 → `no_credits` + `balance:0`. **Check-order matrix:** inactive+paused → `center_inactive`; paused+0 → `membership_paused`; active visit+0 → `active_visit_exists` (gets the token, not "no credits"); 0+unavailable item → `no_credits`. fn: HTTP status per code | A | PR; N |
| 6 | vt `validateOrderSelection` table (no shake → `shake_required`; no temperature, no tea, both flavor and surprise, non-boolean surprise → `invalid_order`). fn: same table over HTTP → 400, no SQL call (no idem row). pg 0026: inactive item, other center's item, wrong kind (shake id as tea, flavor as temperature) → `menu_item_unavailable`. pg 0024 backstop as owner: visit without tea, without shake, without debit → 23514 at commit; 3rd order → 23505; wrong item kind / wrong initial state → 23514 | A | PR; N |
| 7 | pg 0026: one active flavor left (others deactivated) → surprise resolves to it, `surprise=true`, label stored; 0 active flavors → `menu_item_unavailable`; replay → same flavor | A | PR |
| 8 | pg 0027: `private.service_day('Asia/Kolkata', '2026-12-06 18:29:59+00')` = 2026-12-06, `18:30:00+00` = 2026-12-07; tokens 1, 2, 3 at one center; two centers both 1; refused check-in between two accepts → no gap; a rolled-back (savepoint) accept consumes no number; unique `(center_id, service_day, token_no)` 23505 as owner; 9999 cap → check. fn: concurrent allocation (§3) | A | PR; L |
| 9 | pg 0026 + fn: member at A (3) and B (2) checks in at A → A 2, B 2, 0 new rows at B | A | PR; N |
| 10 | pg 0025 (D-45), as owner: debit with null `visit_id`, with a visit of an earlier transaction (fixed `accepted_at` in the past), of another membership, quantity −2, on a paused membership, at an inactive center → 22023 `credit_ledger: entry type reserved`; unknown `visit_id` → 23503; 2nd debit for one visit → 23505; `refund` → 22023; grant/void/OB with `visit_id` → 23514; 03 lock/non-negative/void rules still fire first (debit on an empty wallet → 23514 `would_go_negative`, as 0017 l.155) | A | PR |
| 11 | pg 0024: DELETE and TRUNCATE on `menu_items`, `visits`, `orders` → 42501 for anon, authenticated, service_role **and owner**; UPDATE of each identity column → 42501; allowed columns (`status`/`ended_at`, `state`/`state_changed_at`/`queued_at`, menu label/sort/active) update as owner; FKs into/out of the three tables `confdeltype = 'r'` (0018 catalog check widens automatically) | A | PR |
| 12 | fn: no bearer, malformed, expired, **signed-out session**, session deleted by reset → 401 `unauthorized` [Uncertain: GoTrue `getUser`; red → architect fallback]; PIN change pending → 403; 31st call/min → 429; GET → 405; body > 4 KB → `invalid_request`; staff/CA/PA checking in on their own membership → 200 (O-9). pg 0026 `pin_change_required` | A | PR; N |
| 13 | pg 0026: `after` keys exactly `{membership_id, entry_id, token_no, service_day, tea_code, temperature_code, shake_code, surprise, balance_after}`, `actor_role='self'`, `object_id` = visit, `request_id` = key; no name/phone/label/PIN (D-23 checks green); refusals 0 audit | A | PR |
| 14 | pg 0023 matrix (every cell of the spec table × 11 personas, INSERT/UPDATE/DELETE/TRUNCATE incl. service_role, EXECUTE), own coverage guard; pg 0028 `table_privs_are` × 3 roles on 3 tables + `my_visits` + `ledger_history`, type USAGE, `member_check_in`/`ops_upsert_menu_item`/`private.service_day` EXECUTE service_role only, trigger functions none, private `authenticated` set unchanged, 0 new sequences; 0008 (#24) | A | PR |
| 15 | pg 0029 `my_visits` columns + rows (own, active centers only, PIN-pending 0); `menu_items` active only for members; `ledger_history.visit_token_no` own / CA@A / null when unreadable; 0020 (#25). pw member-detail-debit: CA sees "Shake" + "Token 001" + −1 for a pool member's check-in | A | PR; N |
| 16 | vt `normalizeScanToSubmitMs` (−1, 0, 3,600,000, 3,600,001, 2.5, NaN, absent); pg 0026 stored / null, never a refusal; pg 0029 the spec median query runs | A | PR |
| 17 | fn `zz-functions-log` (unchanged; scans the whole run incl. `member-checkin`); member-checkin.test asserts its own pool phones and names are absent from `/tmp/functions.log` (L) | A | L |
| 18 | sh center-qr: valid run writes 3 files named `-DRAFT` while `QR_BASE_URL_FINAL=false`, HTML holds "DRAFT – do not print"; SVG = `qrcode` re-render of `centerQrUrl(slug)` (ECC M, margin 4) byte-for-byte; PNG 1024 px decodes to exactly the URL [Uncertain: needs a decoder devDependency (`jsqr`, exact version, builder adds); else size + SVG proof only]; invalid slug → exit 2, 0 files; no network (`no-network.mjs` preload). vt qr: round-trip for valid slugs; other host/scheme/path/query/fragment/userinfo/port/uppercase/trailing junk → null; one trailing `/` ok | A | PR |
| 19 | pw checkin-landing: `/c/e2e-center` and `/c/valid-unknown` → 200, identical body (no existence oracle), no sign-in redirect, no member data, one axe pass 0 serious/critical; `/c/BAD_slug` → 404. vt landing-no-db (static: `app/c/[slug]/page.tsx` imports no Supabase client, reads no cookie) | A | PR; N; S |
| 20 | fn seed-fixtures append: seed twice → same menu ids/codes at `e2e-center`, `e2e-center-b`; 0 ledger, visit, audit rows from the menu step; fixture wallets still 10/5/3. pg 0029 `ops_upsert_menu_item` idempotent, check violations raise (`+91…` or bcrypt in a label → 23514) | A | PR; L |
| 21 | sh volume-timing (#29): T7/T8/T9 | A | N dev |
| 22, 32 | whole 01–03 suite + §3 changes | A, B | all |
| 23 | jx ScannerScreen/ConfirmCenterScreen: `parseCenterQr` null → not-a-center inline state, 0 requests; slug not in `my_memberships.center_slug` → not-your-center state, 0 requests, no center name; found → name, balance, status, menu; `useMemberCenter` switches only after acceptance | B | PR |
| 24 | jx `lib/checkin`: key made on first submit; network error / 15 s timeout / 5xx → "Try again" resends the same key + payload; any 2xx/4xx → next submit new key; double tap → 1 call; invoke has `region: 'ap-south-1'` | B | PR |
| 25 | jx VisitStatusScreen: 10 s poll only while focused + foreground (fake timers, AppState), pull-to-refresh, one read in flight; routing append: start/resume with active visit → status | B | PR |
| 26 | vt errorCopy (#30): every 04 code × `checkin` exact copy; jx one render per screen; `unauthorized`/`pin_change_required` → 02 access-changed path | B | PR |
| 27 | jx CameraPermissionScreen: undetermined / denied / blocked; no center picker anywhere (query for any membership list → none) | B | PR |
| 28 | sh eas-scan-hook: only the `e2e` profile in `eas.json` sets `EXPO_PUBLIC_WP_SCAN_HOOK=1`; jx e2e-scan: env unset → redirect home, no handler call | B | PR |
| 29 | sh mobile-native-unchanged (#27) | B | PR |
| 30 | jx LedgerList/MemberWallet append: debit row "Shake" + "Token 012" + −1, a11y label; mo checkin: balance 1 lower | B | PR; mo L |
| 31 | Stopwatch, real phone, staging: scan → token ≤ 60 s, first-time order; evidence `sdlc/releases/R1/` | B | M |

| UX-AC | Tests | Where |
|---|---|---|
| 1 | jx MemberWallet append (button, sub-text, offline disabled + reason, 0 memberships none); mo checkin | PR; mo L |
| 2, 3 | jx CameraPermissionScreen (three sub-states, foreground re-check → scanner + "Camera is on."); mo checkin-permission (deny at launch → "Scan to check in"); permanent deny + Settings return **M** | PR; mo L; M |
| 4 | jx ScannerScreen (foreign/plain/other host/bad slug → inline copy, scanner stays, 0 requests, same code within 3 s not re-announced, content never rendered); mo checkin-refusals (injected `https://example.test/c/x`) | PR; mo L |
| 5, 7 | jx ConfirmCenterScreen / OrderScreen (different-center line, no other balance, Back keeps selection; summary lines, Surprise line); mo checkin (two-center pool member) | PR; mo L |
| 6 | jx OrderScreen: empty groups → 0 requests, both errors, focus to Tea; no tea-only path (no control sends without `shakeId`) | PR |
| 8, 9 | jx OrderScreen busy state, double tap → 1 call; mo checkin (status: 3-digit token, "In queue", "Waiting for tea"; Back → wallet card same token, balance −1, history "Shake · Token …") | PR; mo L |
| 10, 11 | jx `lib/checkin` + OrderScreen with a dropped-response double (same key on Try again, same token; Change order → new key → `active_visit_exists` → status with notice); mo checkin-recovery (airplane on before Place order → alert → off → Try again → 1 token; then `killApp` + `launchApp` → status reopens) | PR; mo L |
| 12, 13, 14 | jx CheckInBlocked per code (server codes via doubles, incl. §7e/§7f only from submit); mo checkin-refusals (pool member paused at A; one at 0; paused at A but funded at B → B confirms normally; second pool member with an active visit → status + notice; link of a center without membership → not-your-center) | PR; mo L |
| 15, 16 | jx VisitStatusScreen (state change between polls → pill + "Updated", one announcement; unchanged → none; offline keeps token, "As of …", polling stops/resumes) | PR |
| 17 | vt errorCopy exact copy + jx one render per screen | PR |
| 18 | mo staff-checkin-member-view (pool member who is staff at E2E Center (ephemeral) → Member view → check in, own wallet −1; staff home: no Check in, no auto-open); jx HomeScreen append | PR; mo L |
| 19–24 ♿ | jx: roles, radiogroup/radio + checked, labels, reading order (query order of accessible elements), ≥ 48/52/56 dp, focus calls on step change, back handling; contrast pairs as vt constants; 320 dp × 200 % render (no fixed footer, tiles one column, token `maxFontSizeMultiplier` 1.5). TalkBack and real 200 % font **M** | PR; M |
| 25 | sh center-qr (decode + text: name, instruction, slug line; no `90000`, no date) | PR |
| 26 | pw checkin-landing (above) | PR; N |
| 27 | sh eas-scan-hook + jx e2e-scan | PR |
| Smoke | pw smoke append: `/c/smoke-check` renders, `/c/BAD_` 404; anon REST `my_visits`, `visits`, `orders`, `menu_items` → 401/42501, no rows; POST `member-checkin` without bearer → 401 [Likely smoke-safe: refused at the Bearer shape check before any DB call; owner confirms] | S |

### 2. Characterization first (green on current code, before step A1)
- vt `errorCopy-unchanged.test.ts` + `__fixtures__/error-copy-03.json`: every current (code, surface, full ctx) → copy pair recorded from the 03 HEAD; 04 may add pairs, never change one [Certain: gap, no snapshot today].
- pg `0029_menu_reads_04` part 1 (written first, green now): `ledger_history` first 11 columns in 03 order (`attnum`), `my_memberships` 7 columns and values for two personas, balance = SUM; stays green after M1 (columns appended only) [Certain: `columns_are` ignores order].
- jx LedgerList append: a `debit` −1 row with no `visit_token_no` renders "Shake", "−1", label "Shake, <date>, 1 credit removed" (today's rule; no debit row is tested now) [Certain: grep].
- jx MemberWallet/HomeScreen/routing: already cover hero, history, offline (no numbers), switcher, staff default, Member view (`MemberWallet.test.tsx`, `HomeScreen.test.tsx` l.130–279) [Certain]; no new case needed.
- sh `mobile-native-unchanged.test.sh` run at the 04 plan HEAD: green against `mobile-native-02.json` and `mobile-fingerprint-02.json`; it must stay green through all of 04-A (no native change in A).
- Already covered: reserved types (0017 l.155–163, stays green: same message), 0019 l.1181 raw debit, 0018 FK catalog check, wallet columns (`wallet.test.ts`), `ledgerCopy` debit "Shake".

### 3. Concurrency and races (fn; L = 20 iterations each on the ephemeral stack via direct SQL in `admin-sql-concurrency` append; N = 3 iterations over HTTP in `member-checkin.test.ts`)
| Race | Expected (every iteration, then the AC-2 reconciliation query) |
|---|---|
| Double submit: same key + body × 5 concurrent | identical bodies, 1 visit, 2 orders, 1 debit, 1 audit, same `tokenNo` |
| Two devices, same key: two sessions (two pin-logins) of one member, concurrent | identical bodies (key is per actor); one debit |
| Same UUID key used by two different members | two independent visits (idempotency namespace per actor) |
| Two different keys, same member, same center, concurrent | exactly 1 `ok`, 1 `active_visit_exists` with the winner's `tokenNo`; 1 debit |
| Two keys, same member, centers A and B | 2 visits, each debit on its own membership |
| Balance 1, two keys, same member, A, concurrent | 1 visit, balance 0, never < 0 (the other `active_visit_exists`) |
| Token allocation: 20 members, one fresh center, concurrent | tokens exactly {1..20}, no duplicate, no gap; two centers in parallel each {1..10} |
| Check-in ∥ admin pause (console-admin) | either accepted then paused, or `membership_paused` and 0 debit |
| Check-in ∥ void of the only grant (balance 1) | either check-in ok and the void → `would_go_negative` + `balance` (now reachable end to end; 03 copy exists), or void ok and `no_credits` |
| Check-in ∥ center deactivate | ok before, or `center_inactive` and 0 rows |
| Concurrent staff actions on orders | **not testable in 04**: no staff order action exists (05 adds them; 05 owns the race tests on state transitions + refund) |

### 4. PRD §11 edge cases
| Case | Proof |
|---|---|
| Duplicate scans | jx scanner single-decode guard (burst of callbacks → 1 navigation); AC-3/AC-4 replay + `active_visit_exists`; mo second injection → status + notice |
| Network interruption | jx no-answer → same key; Deno replay after completion → same body; mo airplane mode + Try again; kill + relaunch → status (resume reads `my_visits`) |
| Canceled order | **out of scope (05)**: pg 0024 asserts 04 writes only `active`/`queued`/`locked`; jx unknown state → "Ask at the counter" via a double |
| Wrong center QR | jx + mo not-your-center (no request, no name); pg `not_member` at submit; foreign QR inline error |
| Expired / paused membership | D-17: credits never expire, so "expired" = paused or 0 credits: pg/fn `membership_paused`, `no_credits`; mo blocked screens |
| Concurrent staff actions | 05 (note in §3); admin pause/void/deactivate races covered in §3 |
| Tea-only rejected | vt/fn `shake_required`; pg 0024 deferred backstop (visit with only a tea → 23514); jx no tea-only control |
| 1-credit requirement | pg exactly −1 per visit (trigger + deferred check), `no_credits` at 0, balance 1 race |
| Shake locked until tea completed | pg 0024: shake inserted `locked`, `queued_at` null, `orders_queued_time`; insert as `queued` → 23514; jx "Waiting for tea" (unlock itself is 05) |

### 5. Changes to existing tests (owner ruling each; checked against the file; nothing weaker)
| # | Test | Exact change | Label | M. |
|---|---|---|---|---|
| 24 | `0008_isolation_matrix` l.135–140 | `iso_covered_elsewhere` gains `menu_items`, `visits`, `orders` → `0023_isolation_04.test.sql`; comment l.144 "(03: 0020)" → "(03: 0020, 04: 0023)"; `plan(278)` unchanged | same (0023's guard, written first, covers every cell) | A |
| 25 | `0020_isolation_03` l.314–317 | `columns_are('ledger_history', …)` array + `visit_id`, `visit_token_no`; description "+ visit token (04)"; the three `hasnt_column` reason/actor checks stay; plan unchanged | same | A |
| 26 | `migrations/03_down.test.sh` l.94 | `supabase migration up --local` (now applies 04 too, so the 03 downs hit 04 dependants) → `supabase db reset --local --version 20261205000001`, plus one assert that `public.visits` does not exist; snapshots, data, downs, repair, final reset unchanged. The 04 downs get their own `04_down.test.sh` | same | A |
| 27 | `scripts/tests/mobile-native-unchanged.test.sh` + `__fixtures__` | **from the 04-B native step only:** expected `1.1.0|appVersion`; snapshot `mobile-native-04.json`; new check: 04 snapshot minus `mobile-native-02.json` = exactly `expo-camera` (dependency + its plugin entry with the CAMERA text), nothing removed; fingerprint `mobile-fingerprint-04.json` recorded by the tester at the 04-B native commit; 02 fixtures kept as history | stricter (exact delta, not a loose re-baseline) | B |
| 28 | `HomeScreen.test.tsx`, `MemberWallet.test.tsx`, `member-wallet*.yaml`, `staff-member-view.yaml` | **no assertion changes** [Likely: checked, no exact element-order, no "no other button" and no `shakes left` text in the new button]; if `MemberWallet`/`HomeScreen` gains a required prop, the render calls add `activeVisits={[]}`; Check in cases are appended | same | B |
| 29 | `scripts/tests/volume-timing.test.sh` | `--full` adds T7 (30 × `begin; member_check_in(…); rollback;` as owner on volume members 0002–0031), T8 (20 × HTTP, member 0001, pinned region), T9 (`my_visits` + `menu_items` EXPLAIN as member 0001) and the read-only reconciliation query; `--self-test` adds T7/T9 50.0/50.1 and T8 1500/1501 verdicts; T1–T6, guards, exit codes unchanged | stricter | A |
| 30 | `packages/domain/src/errorCopy.test.ts` | `API_CODES` + `APPLICABLE` gain the 8 new codes (surface `checkin`) and `checkin` on the reused codes; exact equality with `ERROR_CODES` kept | stricter | A |
| 31 | `apps/web/lib/error-copy.test.ts` | its "every ERROR_CODES member has a row" check fails once codes are added: add `SECTION_12` (04 codes × `checkin`, designer exact copy), `ALL_ROWS` includes it | stricter | A |
| 32 | `apps/mobile/src/lib/wallet.test.ts` l.47–50 | `MEMBERSHIP_COLUMNS` + `center_slug` (AC-23), `LEDGER_COLUMNS` + `visit_token_no` (AC-30); exact equality kept | same | B |
| 33 | `scripts/tests/domain-sync.test.sh` l.5 | file list + `checkin.ts` (and `qr.ts` if the builder syncs it) | stricter | A |
| 34 | `functions/seed-fixtures.test.ts` | append the AC-20 menu cases; the 10 existing cases unchanged ("seed writes no audit rows" still holds: `ops_upsert_menu_item` writes none) | stricter | A |
No edit but wider: 0018 FK catalog check, 0001/0002/0004/0013 generic grant checks, 0011/0015 `nonempty_reads` now see 04 objects; 0017 l.160 keeps its message (trigger text unchanged); 0019 l.1181 raw debit −3 still passes the unchanged `debit` CHECK (Option B) [Likely; proven when M1 lands]. `zz-functions-log` unchanged.

### 6. Fixtures, pools and data hygiene (docs/test-data.md; builder adds the 04 lines)
- **Read-only fixtures:** …0001 (10 @ E2E Center, 5 @ E2E Center B) and …0002 (3 @ E2E Center) are **never checked in** (a debit is a fixture-wallet write). Seeded menus at `e2e-center`/`e2e-center-b` (placeholders "Ginger", "Vanilla" …, `scripts/menu-default.ts`) are read by tests, never deactivated by them.
- **Every check-in uses a fresh pool member** `+91 90000 6xxxx–9xxxx` ("E2E Tmp Member <runId> <n>", random + `profiles` pre-check, never deleted, own grant/opening balance through the real SQL functions). fn/pw (hosted N): memberships at throwaway centers `e2e-tmp-<runId>-<n>` whose menu is written with `ops_upsert_menu_item` from `menu-default.ts` (service role; staging skips via `hasServiceKey()`), deactivated after the run (D-40 then hides their visits). mo (L): pool members attached at E2E Center / E2E Center B on the ephemeral stack (as 03 `member-wallet.js`), so copy reads "E2E Center".
- **O-5, active visits across runs:** a pool member is used for exactly one scenario and never again; before its first check-in the helper asserts `my_visits?status=eq.active` = 0 and fails with "O-5 leftover" (never read as `active_visit_exists`). Scenarios that need an active visit create it in-test. Fresh throwaway center per file, so tokens start at 1 unless the run crosses center-local midnight (assert against the returned `serviceDay`; nightly runs at 02:47 IST).
- **Pool budget:** ≈ 30 pool members per hosted nightly (fn ≈ 28, pw 1–2); L runs are ephemeral. The 03 pool-count check (fails ≥ 36,000) stays the alarm (≈ 11k/year).
- pgTAP personas `+91 90000 030xx`, in-transaction, rolled back. Volume `2xxxx` dev only; T8 makes one real visit for volume member 0001 at vol-a once ever (then `active_visit_exists` path), T7 uses 0002–0031 and rolls back.
- `scripts/checkin.js` (mo, localhost guard as `member-wallet.js`): create/attach/grant/pause pool members, deactivate a menu item on the ephemeral stack, check a pool member in via `member-checkin` with its own session; never deletes, refuses fixture phones.
- No real names or phones anywhere; menu labels are placeholders and checked by the label CHECK; screenshots only of pool or fixture data.

### 7. Regression, smoke, nightly
- **Regression:** every file above. regression.yml Deno list + `member-checkin.test.ts` (builder; sh `regression-wiring` append asserts it is listed). Staging release run: fn check-in tests skip without the service key, so staging check-in proof is the manual checklist + the staging APK Maestro run.
- **Smoke (prod-safe, read-only):** only the rows in §1 "Smoke". **Check-in is not smoke-safe** (it debits); no prod menu or QR test.
- **Nightly timing (b), dev only:** T7 DB p95 ≤ 50 ms, T8 HTTP p95 ≤ 1.5 s with every `x-sb-edge-region` = ap-south-1, T9 p95 ≤ 50 ms, then the reconciliation query; all after `assert-dev-db-url.sh` and the ref match; results in `test-results/timing.txt`; R1 evidence needs one green `--full` run.

### 8. Maestro scanner entry (O-8) and manual
- Maestro runs the **`e2e` EAS profile APK** only. It drives the scanner through `openLink: wellnesspass://e2e-scan?url=<urlencoded>` → `app/e2e-scan.tsx` → the **same** decode handler as `CameraView.onBarcodeScanned` (jx proves both call one function). Members' APK: sh eas-scan-hook + jx redirect (UX-AC-27). Camera permission in mo: `launchApp: permissions: { camera: deny | allow }`; the camera preview itself is never asserted.
- **Manual (R1 staging, real Android phone, evidence `sdlc/releases/R1/`):** camera scan of a printed DRAFT A5 poster and of a screen, in dim light with the torch; permission first ask, deny, "Don't ask again" → Open Settings → return; TalkBack on scanner, order and status (UX-AC-19–21); font 200 % on a small phone; stopwatch scan → token < 60 s, first-time order (AC-31); install 1.1.0 over 1.0.x and confirm a 1.0.x device gets no 04-B update; phone camera on the QR opens `/c/<slug>`; read-only reconciliation query on staging after the session.
- Limits: races sampled (20 L / 3 N); the real camera decode is proven only manually; `getUser` session check [Uncertain] until fn red/green.

### Depends on reconciliation (architect wins; one line each)
1. Response/extra field `tokenNo` (designer `token`); `balance` (not `balanceAfter`); states as `tea.state`/`shake.state`.
2. Missing shake → `shake_required` (designer `invalid_order`); designer copy "Choose a shake." stays client-side.
3. Not-your-center is decided in the app from `my_memberships.center_slug`, no server call, no center name → §7c′ copy; §7c (named) only for a server `not_member` at submit.
4. Unknown slug and inactive center look like not-your-center before submit (D-40 hides the membership); §7e/§7f are reachable only from server codes, so UX-AC-14 tests them with jx doubles + fn, not mo.
5. No `checkin_context` read: confirm uses `my_memberships` + `menu_items`; paused/0 blocked screens come from that row [Likely], the server stays authoritative.
6. `my_visits?status=eq.active` replaces `my_active_visits`; `parseCenterQr` (in `qr.ts`) replaces `parseCenterLink`.
7. `menu_item_unavailable` carries no `field`: tests assert a group-agnostic error + menu re-read, not a marked tile.
8. Menu has no default temperature flag: tests assert no preselection except a 1-item group.
9. "Try again" reuses the key only after no answer (network, 15 s, 5xx); any definite answer → new key.
10. `/c/<slug>` reads nothing: identical page for every valid slug, no center name (UX-AC-26 asserts "Wellness Pass" for both).
11. Poster format = architect (`.svg`/`.png`/`.html`, A5, `-DRAFT`); designer's text lines are tested if kept in the HTML.
12. `orderStateLabel` is not in FR-9: tested in `@wp/domain` if added there, else in the mobile component test.
13. Debit a11y suffix: designer "1 credit used" vs the 03 rule "1 credit removed"; tests follow the settled copy, void rows keep "removed".
14. Status screen keeps the token offline (designer) is an owner call; UX-AC-16 is written to the designer version until ruled.

## Proposed architecture changes (lock held; applied after the spec gate)
Edits to `sdlc/product/architecture.md`:
1. **Stack → Backend:** add `member-checkin` (member-facing, `verify_jwt:false`, verifies JWT itself, called with region ap-south-1) to the Edge Function list. **Stack → apps/mobile:** "From 04 the APK includes `expo-camera` (in-app QR scanner); version 1.1.0; native changes ship as a new EAS build installed on every device."
2. **Core entities:** "Visit 1─2 Order" → "Visit (per membership; token per center per center-local service day; status active/completed/cancelled) 1─2 Order (tea, shake; menu labels snapshotted; state) · MenuItem (per center: tea flavor, tea temperature, shake; deactivate, never delete) · Center QR = `https://<web domain>/c/<slug>`".
3. **Cross-cutting → Credits:** replace "`debit`/`refund` are rejected by a separate trigger … that 04/05 drop" with "`debit` (−1) is written only by `member_check_in`, in the transaction that inserts its visit (trigger `credit_ledger_reserved_types`); a deferred constraint makes every visit carry exactly one tea order, one shake order and one debit; `refund` stays reserved for 05."
4. **Cross-cutting → Order states:** add "`cancelled` exists in the enums for 05; 04 writes only tea `queued`, shake `locked`, visit `active`. Queue order = `queued_at` within center + kind; counters = order kind in R1."
5. **Database grants:** "never deleted (D-38)" list adds `visits`, `orders`, `menu_items`.
6. **Release policy 2(b):** add "T7 `member_check_in` DB p95 ≤ 50 ms (rolled back), T8 `member-checkin` p95 ≤ 1.5 s pinned, T9 member visit/menu reads ≤ 50 ms."
7. **Decision log rows (04):**
   - D-45 First debit path: `member_check_in` (service-role definer via `member-checkin`) is the only `debit` writer; the reserved-type trigger allows a −1 debit only for an active visit of the same membership inserted in the same transaction, active membership, active center; deferred `visits_complete` requires 1 tea + 1 shake + 1 debit per visit; unique debit per visit; `refund` reserved for 05 | D-03 enforced by the DB, not by the function alone; keeps 03 tests unchanged (rule in trigger, not CHECK: accepted D-23 owner-disable caveat) | 04
   - D-46 Visit/order/token model: one active visit per membership (partial unique index); token = `max+1` per center per `service_day` (centers.timezone) under a transaction advisory lock, gapless on success, shown `012` (4 digits after 999, cap 9999); visits/orders/menu never deleted; order labels snapshotted; "Surprise me" resolved by the server at acceptance | O-3, Q2/Q3/Q7; no extra counter table; history stable when 08 edits menus | 04
   - D-47 Center QR = `https://<web domain>/c/<slug>` only; generated by `scripts/center-qr.ts` from `QR_BASE_URL`; DRAFT until the owner fixes the domain; `/c/<slug>` static landing with no DB read | O-1, O-6; printed QR never changes; no existence oracle | 04
   - D-48 Member check-in client contract: invoke pinned to ap-south-1; same key only after no answer, new key after any definite answer; no offline queue; status refresh 10 s while focused + pull-to-refresh; resume reads `my_visits` | Q6, Q10; replay-safe retries; ≈ 1 KB per refresh | 04
   - D-49 Staff and center admins read `visits`/`orders`/`menu_items` of their centers (ids, token, state, labels; no names); members read own through `my_visits` | 05/06 need it; one matrix for the visit family | 04
   - D-50 New APK 1.1.0 with `expo-camera`; the scanned-URL test entry exists only in the `e2e` EAS profile | O-1, O-8 | 04
8. Header `Updated: <merge date> (04 A: visits, orders, debit; D-45..D-50)`. **Flag for the orchestrator (roadmap, main only):** row 04 "Arch change? no" → yes.

## Risks & areas of concern (ranked)
1. **First write that removes credits.** A bug charges members. Mitigation: DB-level D-45 (same-transaction visit, −1, unique, deferred completeness), 03 lock + non-negative trigger, Deno idempotency/race tests, reconciliation query on fixture + volume data. Never batched (D-44). [Likely]
2. **Visits never end before 05 (O-5).** On staging and in the pilot a member is blocked at a center until 05 ships staff completion/cancel; if 05 slips, 04 is unusable beyond one visit per member. 05 must ship visit end + abandoned-visit handling (also visits spanning midnight). [Certain]
3. **APK reinstall on every device.** Staff use the same app; a device left on 1.0.x cannot check in and gets no further JS. Rollout checklist in the release record. [Certain]
4. **QR domain not final (O-6).** Nothing may be printed until `QR_BASE_URL_FINAL = true` (owner decision, code change on main). DRAFT guard prevents accidental prints. [Certain]
5. **`getUser` and dead sessions (D-34 parity).** Assumed GoTrue `/user` refuses a token whose session row is gone [Uncertain]; Deno test after sign-out. Fallback if it fails: pass the verified JWT `session_id` to SQL and check `auth.sessions` there.
6. **Token day boundary.** A visit accepted 23:58 keeps yesterday's token; tomorrow's 001 can coexist on screen. 05/06 must scope queues by `service_day` or show active visits by `queued_at`. [Likely]
7. **Intentional test changes #1–#6** need owner approval at the spec gate; the 03 down test (#3) otherwise fails in CI.
8. **T8 representativeness.** Mostly the `active_visit_exists` path; write cost proven separately by T7. Revisit after 05 (completed visits allow real repeated check-ins).
9. **Static QR can be photographed** (remote order). Accepted in intent; debit + one active visit limit abuse.
10. **Empty menus** on any center not seeded (new real centers) until 08's editor; check-in impossible there. R1 ships all features together (D-09). [Certain]
11. **Client-reported `scan_to_submit_ms`** can be skewed by app bugs; metric only, never authZ.
12. **Maestro cannot point a camera** (O-8 test entry); the real scanner is proven only by the manual staging check (AC-31).

## Out of scope
Per intent: staff queues, state transitions, Done with tea, shake unlock, visit completion, cancel, no-show, refund (05) · TV board/Realtime and its TV-safe view (06) · guest/single visit, override, audit view (07) · menu/counter/plan editing UI, queue monitor (08) · iOS, member web, Play Store, App Links opening the app · offline ordering · queue priority/reorder · push notifications · historic visits in the volume seed · prod menu seeding script (menus via 08 before go-live).

## Open questions for the owner
Proposed, owner confirms: **Q2** one tea + one shake counter per center = order kind (D-46) · **Q3** `centers.timezone` (exists, required) drives the reset; tokens `001`–`999`, then 4 digits, cap 9999/day (D-46) · **Q6** no offline queue; same key only after no answer; resume reads the active visit (D-48) · **Q7** server resolves "Surprise me" at acceptance; staff see the concrete flavor (D-46) · **Q10** refresh every 10 s while the status screen is focused (D-48).
New: (a) staff read visits/orders at their center from 04 (D-49)? (b) `cancelled` reserved in the enums now for 05? (c) T8 measuring the refusal path after one real visit acceptable until 05? Still open from intent: final web domain for the QR (O-6) · menu content (Q11; placeholders seeded).

