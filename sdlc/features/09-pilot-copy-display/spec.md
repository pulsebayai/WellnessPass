# Spec: Pilot copy and display fixes (combo wording, visit-card clock, TV header)
Intent: ./intent.md (approved, owner 21 Dec 2026 18:45 IST; O-1 (b), O-2 (a), O-3 (a), O-4 (a), O-5 (a), O-6, O-7 binding) · Status: **approved (owner, 21 Dec 2026 18:54 IST, all recommendations: D-1 poster line owned by 13, D-2..D-8 (a), designer Q-1..Q-4 (a), approved existing-test edit list; tv-real.spec.ts edits (tester §3) approved by owner 21 Dec 18:59)** — was draft (architect technical sections, 21 Dec 2026) · Release: R1.1
Roles: architect wrote every section except "UX flows & screens" (designer, `ux.md`) and "Test strategy" (tester). Exact strings on screens are the designer's; this spec fixes sources, contracts, data, grants and the test-edit list.

## Summary of the design
- **DB (one migration, schema lock):** new anon definer `public.tv_center(p_center_slug text) returns text`: the name of an **active** center with that slug, else `null`. anon EXECUTE on exactly three public definers afterwards: `tv_board(text)`, `tv_center(text)`, `tv_settings()` (D-60 amended). `tv_board` and `tv_settings` are not touched (their md5/ACL pins in 0050 stay green).
- **Web TV (`/tv/<slug>`):** heading "Queue", tab title "Queue · Wellness Pass" (static, server metadata, O-5 (a)); center name read **by the client** through a new, separate name reader (not inside the 06 poller, so the 06 poller contract and its unit tests stay unchanged); IST date in its own `tv-date` element beside the unchanged `tv-clock` (`HH:MM`). Server HTML and RSC payload still hold no data (D-61).
- **Mobile (JS only, EAS Update):** combo wording per O-1 (b) on member and staff screens; the member visit status screen's Tea and Shake cards show the check-in date/time (from `my_visits.accepted_at`, IST) and a live `h:mm:ss am/pm` IST clock from the device clock that ticks only while the screen is focused and the app in the foreground. No new read, no native change.
- **Console:** one line in `RecordSubscriptionDialog.tsx`.
- **No ledger, order-state, queue, polling-interval or `tv_board` change.**

## User stories & acceptance criteria (technical; UX-ACs are the designer's, in ux.md)
Stories: (S1) as a member I read that my one credit pays for a Tea + Shake Combo, never that tea is free; (S2) as staff I can tell a live visit screen from a screenshot by its check-in time and ticking clock; (S3) as a member in the queue I see on the TV that this is the "Queue" of my center, with today's date and time; (S4) as the owner I know the TV's new read exposes nothing beyond a center's business name.

**Database**
- **AC-1 (catalog).** Given the migration is applied, then `public.tv_center(text)` exists as exactly one overload named `tv_center` in `public`: `language sql`, `STABLE`, `SECURITY DEFINER`, `proconfig = {search_path=""}`, returns `text`, `proretset = false`, argument names `{p_center_slug}`; EXECUTE for `anon` and `service_role` only (none for PUBLIC, `authenticated`).
- **AC-2 (anon definer set).** Given the migration, then the public SECURITY DEFINER functions with anon EXECUTE (extension members excluded) are exactly `{public.tv_board(text), public.tv_center(text), public.tv_settings()}` (sorted `collate "C"` array equality: a fourth, a missing one or an overload fails); PUBLIC and `authenticated` still hold EXECUTE on no public definer.
- **AC-3 (behaviour as anon).** Given centers A (active, name "E2E TV Center A"), B (inactive), when anon calls `tv_center`: slug of A → `'E2E TV Center A'`; slug of B → `null`; an unknown valid slug → `null`; `null` → `null`; `''`, `'BAD_'`, a 200-character string → `null` (never an error); after A is deactivated in the same transaction → `null`; after reactivation → the name again; after a rename → the new name. The function reads only `centers.name`, `centers.slug`, `centers.is_active`.
- **AC-4 (nothing else moves).** Given the migration, then 0050's `tv_board(text)` and `tv_settings()` md5 + attribute + EXECUTE lines pass unchanged; 0040's anon relation/column/sequence sweep passes unchanged; the catalog change from 08-B's head is exactly one added function (no table, column, view, policy, index, sequence, type or grant change elsewhere).
- **AC-5 (down, if owner decision D-4 (a)).** Given the 09 up, when the down runs, then `tv_center` is gone, the catalog equals the 08-B fingerprint, anon calling it gets `42883`, anon `tv_board`/`tv_settings` still answer; re-up succeeds; `supabase db reset --version <V9>` reproduces the 09 fingerprint.
- **AC-6 (PostgREST, `@smoke`, prod-safe).** When anon POSTs `/rest/v1/rpc/tv_center` with `{"p_center_slug":"zz-smoke-09"}` and only the `apikey` header, then 200 and the body is JSON `null`. (Non-prod hosted/PR only, not smoke: `{"p_center_slug":"e2e-center"}` → `"E2E Center"`.)

**Web TV**
- **AC-7 (name request shape).** The name read is exactly `POST {restUrl}/rpc/tv_center`, body `JSON.stringify({ p_center_slug: slug })`, headers exactly `apikey`, `Content-Type: application/json`, `Accept: application/json`; `cache: 'no-store'`, `credentials: 'omit'`; no `Authorization`, no `Prefer`, no query string.
- **AC-8 (name read cadence).** One read at start; after a successful read (string or `null`) the next read is due `SETTINGS_REFRESH_MS` (10 min) later; after a failed read it is due `TV_CENTER_RETRY_MS` (30 s) later; at most one name read in flight; each read is aborted after `TV_CENTER_TIMEOUT_MS` (10 s) and counts as failed; no read while the page is hidden; on becoming visible a read starts at once only if one is due; after `stop()` nothing fires.
- **AC-9 (name validation).** 200 + a JSON string whose trimmed length is 1–80 → that trimmed name is shown; 200 + JSON `null` → no name (a shown name is removed: center deactivated); anything else (non-200, non-string, empty or > 80 after trim, rejected fetch, abort, JSON error) → failed read, the last good value is kept.
- **AC-10 (isolation of the name).** The name reader never changes `data-state`, the connection line, the rows, the stale/starting panels or the board/settings request cadence; the 06 `createPoller` makes no `tv_center` call (its 06 unit tests stay unchanged); the 06 AC-7 hidden test still sees no board/settings request while hidden.
- **AC-11 (no data in the server output).** The server HTML and RSC payload of `/tv/<slug>` contain no center name (also for a known active slug); the name appears only after the client read, as React text (escaped; never `dangerouslySetInnerHTML`).
- **AC-12 (header copy).** `document.title` = `Queue · Wellness Pass` (U+00B7); the board's h1 = `Queue`; eyebrow `Wellness Pass` unchanged; the string `Token board` appears nowhere in `apps/web/app/tv/**` or `apps/web/lib/tv-*.ts`.
- **AC-13 (date).** `tv-date` shows the IST date of the server-corrected time as `Ddd D Mon` (e.g. `Mon 21 Dec`; English 3-letter weekday and month, no leading zero on the day), computed by arithmetic (no `Intl`, no `toLocale*`); before the first client tick it shows the placeholder (designer; empty by default) so hydration matches; it changes at 00:00 IST in the same tick as `tv-clock`; `tv-clock` keeps `HH:MM` (06 patterns at tv.spec.ts:131 and tv-board.spec.ts:274/301 unchanged).
- **AC-14 (fail-soft deploy order).** If the web is live before the migration (PostgREST answers 404 `PGRST202`), the board runs as 06 with no name and keeps retrying every 30 s.

**Mobile and console**
- **AC-15 (combo copy, O-1 (b), O-7).** No string in non-test `apps/mobile/src/**` calls tea free (`/\bfree\b/i` in user-visible copy) or says `shake credit`; the owner's line `Tea + Shake Combo - 1 Credit` (hyphen-minus U+002D, one space each side, capital C) appears verbatim where the designer places it on the wallet hero, Confirm center and Order summary; the replacement strings for the other sources listed under "Existing code affected" are the designer's (ux.md).
- **AC-16 (console).** `RecordSubscriptionDialog` shows the designer's combo line in place of `1 credit = 1 shake.`; nothing else in the dialog changes.
- **AC-17 (check-in time).** Given a `my_visits` row with `accepted_at`, the Tea and Shake cards each show the check-in date and time formatted from `accepted_at` in IST (fixed +05:30), e.g. `21 Dec, 10:42 am`; correct across the UTC/IST date boundary (e.g. `2026-12-20T19:00:00Z` → `21 Dec, 12:30 am`); no new network read (the screen's request count per poll is unchanged).
- **AC-18 (live clock).** The cards show the IST time of the device clock as `h:mm:ss am|pm` (12-hour, no leading zero on the hour, lower-case am/pm); it advances every 1 s while the screen is focused and the app is not in `background`; no timer runs while blurred or backgrounded, and on return it shows the current time at once; one timer per screen (both cards share it); unmount leaves no timer.
- **AC-19 (no native change).** `mobile-native-unchanged` green; no change to `apps/mobile/package.json`, `app.json`/`app.config.*`, `eas.json`, the lockfile or any native folder.
- **AC-20 (ledger and states untouched).** No changed file writes or reads `credit_ledger` differently; nightly reconciliation parts 1–7 unchanged; order-state labels on the TV and phone unchanged (feature 11 owns them).

## Functional requirements (technical)
- **FR-1** Migration `20261221000001_tv_center.sql` per "Data model changes" (exact); down file per the same section.
- **FR-2** `apps/web/lib/tv-board-logic.ts` gains pure exports: `istDate(epochMs)`, `centerRequest(cfg, signal)`, `parseCenterName(body)`, `createCenterNameReader(cfg, env, onName)` and the constants `TV_CENTER_RETRY_MS = 30_000`, `TV_CENTER_TIMEOUT_MS = 10_000` (see API). `createPoller`, `boardRequest`, `settingsRequest`, `parseRows`, `displayState`, `istTime` are unchanged byte for byte.
- **FR-3** `TvBoard` starts the name reader beside the poller in the same effect, forwards visibility to it, stops it on unmount, and renders the name and the date in the header (layout per ux.md; testids `tv-center-name`, `tv-date`).
- **FR-4** `tv-labels.ts`: `TV_COPY.title` → `Queue · Wellness Pass`, `TV_COPY.heading` → `Queue`, new keys only as ux.md lists them (e.g. `datePlaceholder`); new CSS classes all `tv-`-prefixed with px before vh; `TV_ROWS_PER_COLUMN` stays 6; row and token sizes unchanged.
- **FR-5** Mobile: copy replacements in the five screens listed below; new pure formatters `apps/mobile/src/lib/istTime.ts` (`istCheckInTime(iso)`, `istClockSeconds(epochMs)`) and a hook `apps/mobile/src/lib/useLiveClock.ts` (`useIsFocused` + the `AppState` rule `state !== 'background'` used by `useVisitStatus`); `VisitStatusScreen` renders both per card.
- **FR-6** Console copy line; poster line if owner decision D-1 (a).

## Non-functional requirements
- **Performance.** `tv_center` is one unique-index probe on `centers(slug)` (< 1 ms). Load per TV: 1 name read per 10 min (≈ 60/day for a 10 h day) beside ≈ 18,000 board reads/day: no measurable DB or egress change (≈ 0.5 KB each). T15/T16 unchanged (the board request is unchanged). No new nightly timing gate (owner decision D-6).
- **Security.** Anon gains one read: slug → active center name. This is an existence oracle 06 avoided (O-4 risk, **accepted by the owner 21 Dec**): anyone with the public key can test slugs and learn active center names. Slugs are printed on posters; names are business names. Emergency control (D-60 pattern): a migration revoking anon EXECUTE on `tv_center`; the TV then shows no name and keeps the board running (AC-14). No rate limit beyond the platform's.
- **Privacy.** Returns `centers.name` only; never location, timezone, id, counts or anything personal. The TV DOM and payloads still hold no person names, phones, ids or balances (06 checks unchanged).
- **Accessibility.** TV: date is plain text, no live region, nothing focusable (06 UX-AC-22). Mobile: the ticking clock is never in a live region and must not re-announce every second (see owner decision D-3 on the card's accessibility label); text + icon rules unchanged.
- **Compatibility.** TV browser floor unchanged (Next 16 defaults, D-61); new client code uses only what 06 already uses (`fetch`, `AbortController`, timers). Mobile: Hermes on APK 1.1.0; no `Intl` needed.
- **Time source.** TV: server-corrected (06 offset). Mobile: device clock (O-3 (a)); a phone with a wrong clock shows a wrong time (accepted in the intent; staff can compare with the TV).

## UX flows & screens
(designer: see ux.md)

## Data model changes
Schema lock: 09 (first in the R1.1 order 09 → 10 → 12 → 11). One migration, no table change, no data change.

### `supabase/migrations/20261221000001_tv_center.sql` (exact)
```sql
-- 09-M1 TV center name (09 spec "Data model changes"; intent O-4 (a), owner 21 Dec 2026; D-60 amended).
-- The TV's own browser calls public.tv_center(text) as anon through PostgREST with the public key, like tv_board and
-- tv_settings (06-M1). Returns the name of an ACTIVE center with that slug, else null (unknown, inactive, malformed or
-- null slug). Reads centers.name/slug/is_active only. Accepted (owner, 21 Dec): slug -> active center name is readable
-- by anyone with the public key (existence oracle; slugs are printed on posters, names are business names).
-- anon EXECUTE afterwards on exactly {tv_board(text), tv_center(text), tv_settings()} (pgTAP 0009, 0055).
-- tv_board and tv_settings are not touched (0050 pins their md5, attributes and EXECUTE).
-- No table, column, index, policy, sequence (A-37: nothing to revoke) or data change.

create function public.tv_center(p_center_slug text)
returns text
language sql stable security definer set search_path = '' as $$
  select c.name from public.centers c where c.slug = p_center_slug and c.is_active
$$;
-- Hosted default privileges grant EXECUTE on new public functions to anon and authenticated (D-14): revoke first.
revoke execute on function public.tv_center(text) from public, anon, authenticated;
grant execute on function public.tv_center(text) to anon, service_role;
```
Notes: a scalar `select` with no row returns `null`; `slug` is `unique` (index `centers_slug_key`), so ≤ 1 row; the `centers` RLS does not apply inside the definer (owner role), which is the point, and the `where` is the whole access rule. The name is returned as stored (2–80 characters after `btrim`, `centers` CHECK); the client trims.

### `supabase/migrations/down/20261221000001_tv_center.down.sql` (exact)
```sql
-- Rollback for 09-M1 20261221000001_tv_center (dev/staging only; never prod). No data involved, so this down is safe
-- at any time (05 F1's one-way rule concerns downs that drop columns holding data). Effect on running TVs: the name
-- read fails (404 PGRST202), the header shows no name, the board keeps working.
drop function public.tv_center(text);
```

### Down test (owner decision D-4)
(a) **Recommended:** `supabase/tests/migrations/09_down.test.sh` (tester; pattern of `06_down.test.sh`/`08b_down.test.sh`): local-only guard first; `db reset --version 20261217000001`; fingerprint F08B; up (`psql -1 -f`) + `migration repair --status applied`; catalog diff = exactly one added `fn` line `public.tv_center(text)`; anon call on an active test center → name; down → catalog = F08B, anon call → 42883, anon `tv_board`/`tv_settings` still answer; re-up; `migration repair --status reverted` + `db reset --version 20261221000001` → F09; final full reset with an object check. CI: one step in `.github/workflows/ci.yml` job `db` after the `08b_down` step, followed by the existing cron re-disable pattern, plus its line in the TAP→JUnit step (builder; a CI change: single step, never batched). (b) No down test: saves one CI step; the down is a one-line `drop`. 

### Grants summary after 09-M1
| Function | PUBLIC | anon | authenticated | service_role |
|---|---|---|---|---|
| `public.tv_board(text)` (05/06, unchanged) | — | EXECUTE | — | EXECUTE |
| `public.tv_settings()` (06, unchanged) | — | EXECUTE | — | EXECUTE |
| `public.tv_center(text)` (new) | — | EXECUTE | — | EXECUTE |

### Environments, nightly and prod smoke
- **Deploy order** (per environment): `db push` → web → EAS Update. Order-independent in effect (AC-14): web before DB shows no name; DB before web is unused.
- **Nightly:** (a) migration history/drift: the new function arrives by `db push`, so no drift; (b) no new timing gate (owner decision D-6); hosted Playwright against dev may read `e2e-center`'s name (tester); reconciliation unchanged; egress unchanged in practice.
- **Prod smoke rows (proposed, read-only, `@smoke`):** anon `rpc/tv_center` with an unknown slug → 200 `null`; anon `rpc/tv_center` with `select=` any column or a second argument → 4xx (no other shape); `/tv/<slug>` HTML (server output) contains no center name. Prod has no centers until Pondicherry, so a known-slug check is a staging/release item.
- **Release checklist rows (R1.1):** real-TV check repeated (06 UX-AC-30) with name, "Queue", date and time readable from the farthest point of the queue line, 6 rows per column unchanged; owner signs off wallet hero, Confirm and Order screens on staging; the visit card time equals `accepted_at` in IST (± 1 min) and the clock visibly ticks, on a real phone at 320 dp / 200 % font.

## API / interfaces
### Name read (exact)
```
POST {NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/tv_center
apikey: {NEXT_PUBLIC_SUPABASE_ANON_KEY}
Content-Type: application/json
Accept: application/json

{"p_center_slug":"<slug>"}
```
- `fetch` options: identical to the 06 board read (`rpcRequest` helper), body as above. 200 → a bare JSON string or `null` (PostgREST scalar return). Errors (failed read): 401/42501, 404/`PGRST202`, 5xx, rejected fetch, abort, JSON failure, validation failure (AC-9).

### `apps/web/lib/tv-board-logic.ts` additions (pure; no React, no DOM globals)
```ts
export const TV_CENTER_RETRY_MS = 30_000;
export const TV_CENTER_TIMEOUT_MS = 10_000;
/** IST 'Ddd D Mon' by arithmetic, e.g. 'Mon 21 Dec'. No Intl. */
export function istDate(epochMs: number): string;
export function centerRequest(cfg: TvPollConfig, signal: AbortSignal): { url: string; init: RequestInit };
/** undefined = invalid body (failed read); null = no active center; string = trimmed name (1–80). */
export function parseCenterName(body: unknown): string | null | undefined;
export type TvCenterReader = { start(): void; stop(): void; onVisible(): void };
/** Cadence per AC-8; uses the same injected TvPollEnv as createPoller; calls onName only when the shown value changes. */
export function createCenterNameReader(cfg: TvPollConfig, env: TvPollEnv, onName: (name: string | null) => void): TvCenterReader;
```
`createPoller` and the existing exports keep their signatures and behaviour (AC-10). `onOnline` is not forwarded to the name reader (its 30 s retry covers recovery; one fewer path to test).

### `apps/web/app/tv/[center]/*`
- `page.tsx`: no code change (metadata reads `TV_COPY.title`); header comment updated to name the third read. Still reads no database.
- `tv-board.tsx`: `useState<string | null>(null)` for the name; reader created and started in the existing effect after the poller, `onVisible()` in the existing visibility handler, `stop()` in the cleanup; header renders `TV_COPY.heading`, the name element (`data-testid="tv-center-name"`, rendered empty/absent when `null` per ux.md) and the date element.
- `clock.tsx`: gains a sibling presentational `TvDate({ nowMs })` (`data-testid="tv-date"`, placeholder before the first tick); `Clock` unchanged. The UI tick's re-render condition already fires on every minute change, which covers the date change at 00:00.

### Mobile
- `apps/mobile/src/lib/istTime.ts` (new, pure): `istCheckInTime(iso: string): string` (`'21 Dec, 10:42 am'`; exact format from ux.md), `istClockSeconds(epochMs: number): string` (`'10:42:07 am'`). Fixed +05:30 offset like `LedgerList.tsx:17`; no `Intl`.
- `apps/mobile/src/lib/useLiveClock.ts` (new): `useLiveClock(): number | null` → device `Date.now()` updated each second while `useIsFocused()` and `AppState` ≠ `background`; `null` never after mount (first value set synchronously on mount).
- `VisitStatusScreen.tsx`: `OrderCard` gets `acceptedAt` and `nowMs` props; one `useLiveClock()` in the screen. No change to `useVisitStatus`, `my_visits` columns or `supabase.ts` types (`accepted_at` already typed, l.57).
- No `packages/domain` change (keeps the domain sync and its tests untouched).

## Existing code affected
Source (builder):
| File | Change |
|---|---|
| `supabase/migrations/20261221000001_tv_center.sql` | new (exact above) |
| `supabase/migrations/down/20261221000001_tv_center.down.sql` | new (exact above) |
| `apps/web/lib/tv-labels.ts` | `title`, `heading`; new keys/classes per ux.md; header CSS for name + date |
| `apps/web/lib/tv-board-logic.ts` | additions only (API above) |
| `apps/web/app/tv/[center]/tv-board.tsx` | name state + reader lifecycle; header markup |
| `apps/web/app/tv/[center]/clock.tsx` | `TvDate` sibling |
| `apps/web/app/tv/[center]/page.tsx` | comment only |
| `apps/mobile/src/components/MemberWallet.tsx:299` | hero small line → combo line |
| `apps/mobile/src/components/checkin/ConfirmCenterScreen.tsx:198` | → combo line (with center, per ux.md) |
| `apps/mobile/src/components/checkin/OrderScreen.tsx:392, 402, 403, 411` | heading, summary lines, "will be used" line |
| `apps/mobile/src/components/VisitStatusScreen.tsx:80–100, 335, 353` | card time + clock; "1 shake credit …" lines |
| `apps/mobile/src/components/queue/CancelSheet.tsx:236, 277` | "shake credit" → "credit" (staff) |
| `apps/mobile/src/lib/istTime.ts`, `useLiveClock.ts` | new |
| `apps/web/components/console/RecordSubscriptionDialog.tsx:212` | console combo line |
| `scripts/center-qr.ts:91` | poster credit line (only if owner decision D-1 (a)) |
| `.github/workflows/ci.yml` | one `09_down` step (only if D-4 (a); single CI step) |

Not changed (checked): `supabase/functions/**` (no function), `packages/domain/**`, `apps/mobile/src/lib/useVisitStatus.ts`, `supabase.ts`, `tv_board`, `tv_settings`, `scripts/center-qr.ts` QR URL logic, `/c/<slug>` page (stays name-free, D-47).

### Existing tests that need owner-approved edits (same assertion, new value; none weakened)
Each line is a copy or set value the intent's owner decisions change. The tester edits them in the `test:` commit; the verifier checks each is a value swap, not a loosening.
- **pgTAP:** `supabase/tests/0009_grants_02.test.sql:62–63` (comment) and `:82–83` (array + description → three functions); `supabase/tests/0055_grants_08b.test.sql:83–84` (array + description; header comment l.8–9 may note 09).
- **Web unit:** `apps/web/lib/tv-labels.test.ts:40` (title), `:42` (heading), plus the new keys added to `EXPECTED_COPY` (l.39–63; the key-set equality at l.100 requires it).
- **Playwright:** `apps/web/e2e/tv.spec.ts:4` (comment), `:128` (heading `Queue`); `apps/web/e2e/test-utils/tv.ts:29, 31` (COPY), `:89–90/115` (TvMock must route and record `rpc/tv_center` instead of treating it as unexpected; new `center` list and reply), `apps/web/e2e/tv-board.spec.ts:89` (message of `noOtherSupabaseCall`: "other than rpc/tv_board, rpc/tv_settings and rpc/tv_center"; the assertion `toEqual([])` stays).
- **jest (mobile):** `ConfirmCenterScreen.test.tsx:14` (comment), `:155` (`TEA_FREE` constant; its uses at 248, 291, 697 follow); `OrderScreen.test.tsx:15, 17, 18` (comments), `:199` (`SHAKE_HEADING`), `:203` (`WILL_USE`), `:481, 482, 496, 500, 501, 530, 531, 1177` (summary lines); `VisitStatusScreen.test.tsx:17, 1397, 1410` (comments), `:118` (`USED`), `:1442` (`B6_REFUNDED`), `:1515, 1536` (test name/comment); `CancelSheet.test.tsx:13, 20` (comments), `:388, 454, 628`.
- **Maestro:** `checkin.yaml:51, 71, 106, 107, 108, 115, 116, 140`; `checkin-recovery.yaml:64, 86, 87`; `checkin-refusals.yaml:183`; `staff-checkin-member-view.yaml:54, 67`; `staff-cancel-refund.yaml:56, 82`; `scripts/tests/maestro-taps.test.sh:113` (tap text list).
- **Becomes vacuous, should be strengthened (owner OK):** `apps/mobile/.maestro/staff-guest.yaml:49` (`assertNotVisible ".*uses 1 credit.*"`) and `GuestVisitSheet.test.tsx:470–471` still pass after the heading change but no longer prove the guest sheet hides the credit line; replace the pattern with the new combo line.
- **Only if D-1 (a):** `scripts/tests/center-qr.test.ts:204` (poster credit line).
- **Only if D-3 (b):** card label pins `checkin.yaml:133, 134, 138`, `checkin-recovery.yaml:158, 159` and `VisitStatusScreen.test.tsx` label assertions (l.396, 409 use `toContain`, safe).
- **Unchanged on purpose:** 0050 (md5 pins), 0040 (anon sweep), `tv-board-logic.test.ts` (poller makes no `other` call, l.511), clock patterns `tv.spec.ts:131`, `tv-board.spec.ts:274, 301`, `tv-real.spec.ts` except the owner-approved edits of Test strategy §2 (the earlier "ignores other paths" note was wrong, §9 item 1), `tv-visibility.spec.ts`, every "shakes left" pin (see D-2).

## Backward compatibility
- **Mobile:** JS-only; ships by EAS Update to runtime `appVersion` 1.1.0 (dev/staging/production channels). No native dependency, `app.json` or `eas.json` change, so no new APK; `mobile-native-unchanged` stays green. Any `apps/mobile/**` change alters the E2E APK fingerprint: one cold Android E2E build (~40 min) on the `mobile-e2e` PR run, then cache hits. APK 1.0.x gets nothing (already the case since 04; no pilot device runs it). Prod has no real members, so no in-field copy mismatch window.
- **Web:** old TV tabs keep running 06 code until reloaded (no name, old heading); a reload picks up 09. No API removed.
- **DB:** additive function; old web ignores it. Down is safe at any time (no data).
- **Feature 11 overlap:** 11 changes `tv_board` (0050 md5), TV state labels in `tv-labels.ts` and `tv-labels.test.ts`, and staff cards. 09 merges first; 11 rebases on `TV_COPY`/`EXPECTED_COPY` and on the three-function anon set (if 11 adds or changes an anon function, it edits 0009/0055 again).

## Proposed architecture changes (for architecture.md; 09 takes the architecture lock; applied in the 09 `arch:` commit after the owner gate, not now)
1. **D-60 amendment** (append to the D-60 row): "**Amended 2026-12-2x (09, owner O-4 (a) 21 Dec):** anon also holds EXECUTE on `public.tv_center(text)` (sql stable definer, `search_path ''`, EXECUTE anon + service_role): the name of an active center for a slug, else null; read by the TV client once at start, every 10 min after a success, 30 s after a failure, paused while hidden, never by the server page (D-61 unchanged). Accepted (owner): anyone with the public key can map a slug to an active center's name (existence oracle; slugs are printed, names are business names). Emergency control unchanged in kind: revoke anon EXECUTE; the TV then shows no name and keeps the board."
2. **Cross-cutting, TV bullet:** "The TV board reads only `tv_board(slug)`, its poll interval from `tv_settings()` and the center name from `tv_center(slug)` (09) …; the name read returns `centers.name` of an active center only."
3. **Database grants, D-60 exception sentence:** "anon holds EXECUTE on exactly `public.tv_board(text)`, `public.tv_center(text)` and `public.tv_settings()`; pgTAP 0009 and 0055 pin that set."
4. **Stack, apps/web TV sentence:** add "header: 'Queue', center name (client read), IST date and time (09)".
5. **Credits wording (O-1 (b)):** replace "**Credits:** tea = 0, shake = 1." with "**Credits:** one credit per Tea + Shake Combo; tea and shake are one order and neither is priced alone (member copy 'Tea + Shake Combo - 1 Credit', 09)." The rest of the bullet (D-03 debit, refunds, locks) is unchanged. **product.md:** no line says tea is free or prices the shake alone (checked: "visits … for a tea + shake"); no change needed.
6. **Release & regression policy:** prod smoke rows and R1.1 release checklist rows as listed under "Environments, nightly and prod smoke".
7. **Header of architecture.md:** dated entry for 09 (lock holder, D-60 amended, Credits wording).
No new D-number is proposed: the name read is a D-60 amendment and the wording is copy.

## Risks
1. **Existence oracle (accepted, O-4).** Slug → name for active centers. Mitigation: active only; one column; revocable.
2. **Maestro settle with a ticking clock (medium).** Maestro waits for the screen to settle; text changing every second on the visit screen may lengthen waits or time out `scrollUntilVisible`/`assertVisible` in `checkin.yaml`, `checkin-recovery.yaml`, `staff-checkin-member-view.yaml`. Mitigation: tester checks flow durations on the `mobile-e2e` run against the last green run; if it bites, the designer/architect choose between a seconds-free clock under E2E (rejected by default: test-only behaviour) and Maestro `waitToSettleTimeoutMs`. Flag early.
3. **Jest timing (low).** A 1 s interval adds renders under fake timers in `VisitStatusScreen.test.tsx` (uses `advanceTimersByTimeAsync`, no `runAllTimers`), so no infinite-timer loop; `act` warnings possible. The hook must clear its interval on blur/unmount.
4. **TalkBack chatter (medium, D-3).** If the ticking clock sits inside the card's accessible group label, TalkBack re-reads on focus with a new time and the label changes every second; recommended structure keeps the existing label and exposes the time as its own static-on-focus element.
5. **Header crowding on the TV (medium).** Names up to 80 characters plus date and time in a 7vh header at 1280×720; ellipsis truncation (designer) and a real-TV re-check (release row). Row height and 6 rows per column unchanged.
6. **Fixed IST on mobile (low).** `my_visits` exposes no center timezone; every R1/R1.1 center is `Asia/Kolkata`. A future non-IST center would show IST times (same limitation as `LedgerList.tsx` and the TV). Owner decision D-7.
7. **Merge conflict with 11 (low).** Same files (`tv-labels.ts`, its test, VisitStatusScreen staff/member areas are separate). Order 09 → 11.
8. **Copy drift outside the app (low).** The printed poster says "Tea is free" (`scripts/center-qr.ts:91`) and feature 13 reuses that output; if D-1 is (b), printed posters contradict the app.
9. **Deploy order (low).** Covered by AC-14 (fail soft).

## Out of scope
Queue workflow, Ready/Collect labels, Served leaving the TV, post-serve queue, pick-up (11) · shake ice option (10) · second platform admin, console QR poster (13) · staff card clock (O-2 (a); 11) · "shakes left" unit wording unless D-2 (b) · center name on `/c/<slug>` · per-center TV settings · server time for the mobile clock · any ledger, pricing, debit or order-state change · `tv_board` change.

## Owner decisions needed (spec gate)
- **D-1 Poster copy.** `scripts/center-qr.ts:91` prints "Tea is free. Each shake uses 1 credit." on the A5 poster (missed by the intent). (a) **Recommended:** change it in 09 to the combo line (one test line, `center-qr.test.ts:204`), so posters printed for Pondicherry and feature 13's console poster agree with the app. (b) Leave it to 12.
- **D-2 "Shakes left" unit.** Wallet hero "SHAKES LEFT AT …", "n shakes left", Order "Shakes left after: n", CheckInBlocked: about 150 pinned lines in ~25 test files. (a) **Recommended:** keep in 09 (it counts combos 1:1 and does not call tea free); log a follow-up if the pilot finds it confusing. (b) Change to "credits left" in 09 (+ ≈ 1 day, large pinned-edit list).
- **D-3 Card accessibility label.** (a) **Recommended:** keep each card's existing accessible label unchanged and show the check-in time and clock in the same card frame as a separate element (no Maestro/jest label edits, no per-second label change). (b) Add the time to the label (edits listed under "Only if D-3 (b)").
- **D-4 Down test.** (a) **Recommended:** `09_down.test.sh` + one CI step (as 06–08B). (b) None.
- **D-5 Name read cadence.** (a) **Recommended:** 30 s retry after a failure, 10 min after a success, paused while hidden. (b) Only every 10 min with the settings refresh (a TV that boots offline shows no name for up to 10 min).
- **D-6 Nightly gate.** (a) **Recommended:** no new timing gate for `tv_center` (one indexed probe, 1 call/10 min). (b) Add T18 (HTTP p95 ≤ 1 s, single-shot).
- **D-7 Mobile time zone.** (a) **Recommended:** fixed IST, as `LedgerList` and the TV. (b) Add `center_timezone` to `my_visits` (view change, pinned view columns; not worth it for R1.1).
- **D-8 Locks.** 09 takes the schema lock and the architecture lock (recorded by the orchestrator in roadmap.md on main); both released at 09's close-out to 10 (schema) per the R1.1 order.

## Test strategy
Tester, 21 Dec 2026 (Stage 2, strategy only; no test file written yet). Assumes the recommended owner answers D-2 (a), D-3 (a), D-5 (a), D-6 (a), D-7 (a), ux Q-3 (a), Q-4 (a); rows marked **[D-4 (a)]** or **[Q-1 (a)]** exist only with that answer. D-1 (poster, `scripts/center-qr.ts:91`, `center-qr.test.ts:204`) is **not** in 09: the orchestrator moved the poster line to the QR-poster feature (numbering note under "Contradictions"). Fixtures: `E2E Center` / `e2e-center`, throwaway `e2e-tmp-<runId>-<n>` ("E2E Tmp <runId> <n>"), invented names only, `+91 90000 0xxxx` / pool `6xxxx–9xxxx`; no test writes a fixture wallet. Prod: only `@smoke` rows run (`--grep @smoke --no-deps`), all read-only.

### 1. AC / UX-AC → test map
| AC | Type | File (new = N, edited = E) | Prod smoke? |
|---|---|---|---|
| AC-1 catalog (lang, volatility, definer, `search_path`, return, arg names, one overload, EXECUTE anon + service_role only) | pgTAP | N `supabase/tests/0056_tv_center_09.test.sql` | no |
| AC-2 anon definer set = 3 | pgTAP | E `0009_grants_02.test.sql:82–83`, E `0055_grants_08b.test.sql:83–84`; N 0056 repeats it with its own description | no |
| AC-3 behaviour as anon (active → name; inactive, unknown, `null`, `''`, `BAD_`, 200 chars → null, never an error; deactivate/reactivate/rename in-transaction; `authenticated` → 42501); body pinned: `prosrc` whitespace-normalised equals the spec text (proves it reads only `name`, `slug`, `is_active`) | pgTAP | N 0056 | no |
| AC-4 nothing else moves | pgTAP (existing, unchanged) + down test | 0050, 0040 unchanged and green; catalog diff in N `supabase/tests/migrations/09_down.test.sh` **[D-4 (a)]** (with (b): 0056 counts public functions named `tv_%` = 3 and 0040 stays the anon sweep) | no |
| AC-5 down / re-up / reset fingerprint | shell (CI `db` job) | N `09_down.test.sh` **[D-4 (a)]** | no |
| AC-6 PostgREST: unknown slug → 200 `null`; second argument → 4xx (`PGRST202`); `select=` on the scalar → 4xx **[Uncertain: PostgREST may ignore `select` on a scalar; proven on the red/green run, row dropped with owner OK if it answers 200]**; non-smoke: `e2e-center` → `"E2E Center"` | Playwright | E `apps/web/e2e/smoke.spec.ts` (new `@smoke` test, additive) + non-smoke case in N `apps/web/e2e/tv-header.spec.ts` | **yes** (unknown-slug and refusal rows only) |
| AC-7 request shape | Vitest | N `apps/web/lib/tv-center.test.ts` (`centerRequest`) + Playwright header check in N `tv-header.spec.ts` (TvMock records headers/body) | no |
| AC-8 cadence (start, 10 min after success, 30 s after failure, ≤ 1 in flight, 10 s abort, hidden pause, onVisible only if due, stop) | Vitest fake env (same `TvPollEnv` double style as `tv-board-logic.test.ts`) | N `tv-center.test.ts` (`createCenterNameReader`) | no |
| AC-9 validation (1–80 after trim, `null` clears, everything else = failed read, last good kept; `onName` only on change) | Vitest | N `tv-center.test.ts` (`parseCenterName`, reader) | no |
| AC-10 isolation (no `data-state`/connection/row/panel/cadence change; `createPoller` never calls `tv_center`) | Vitest + Playwright | `tv-board-logic.test.ts` **unchanged** (l.511 "no other call" keeps proving the poller); N `tv-center.test.ts` (reader never touches poller env calls); N `tv-header.spec.ts` (name read 500 / hold / abort → board still `live`, same `mock.board` cadence) | no |
| AC-11 no name in server HTML / RSC | Playwright (real stack) | `tv-real.spec.ts:211` unchanged (now non-vacuous: `tv_center` exists); N `tv-header.spec.ts` raw-GET with a mocked name (name never in the body) | no (prod has no centers; `tv.spec.ts` raw-GET smoke on `zz-smoke-06` stays) |
| AC-12 title, h1, eyebrow, no "Token board" | Vitest + Playwright + grep | E `tv-labels.test.ts:40,42`; E `tv.spec.ts:128` (`@smoke`); E `test-utils/tv.ts:29,31` (feeds `tv.spec.ts:46,118,129` and `tv-board.spec.ts:812`); "Token board" absent from `apps/web/app/tv/**`, `apps/web/lib/tv-*.ts` (non-test) in N `scripts/tests/combo-copy.test.ts` | **yes** (title + h1 via `tv.spec.ts`) |
| AC-13 date (`Ddd D Mon`, no `Intl`, placeholder, midnight flip in the same tick as the clock, server-corrected) | Vitest + Playwright `page.clock` | N `tv-center.test.ts` (`istDate`: table incl. 18:29:59.999Z/18:30Z, 1 Jan, 29 Feb 2028, every weekday/month; source has no `Intl`/`toLocale`); N `tv-header.spec.ts` (UX-AC-17) | date pattern only, in the `tv.spec.ts` smoke (E, additive line) |
| AC-14 fail-soft (404 `PGRST202` → no name, board as 06, retry every 30 s) | Playwright mocked + Vitest | N `tv-header.spec.ts`; N `tv-center.test.ts` | no |
| AC-15 / UX-AC-1, UX-AC-2, UX-AC-4 combo copy | jest + Maestro + grep | jest E/N (§3), Maestro E (§3); N `scripts/tests/combo-copy.test.ts` (node:test; strips `//` and `/* */` comments, then fails on `/\bfree\b/i`, `/shake credit/i`, `— free` in non-test `apps/mobile/src/**`, `apps/web/components/console/**`, `apps/web/app/console/**` and in `apps/mobile/.maestro/**/*.yaml`; positive control: the fixture string `"Tea is free"` in a temp file is caught) | no |
| AC-16 console line + still the `aria-describedby` target | Playwright | E-additive in `apps/web/e2e/member-detail.spec.ts` (the spec that opens Record subscription; one new assertion on `#…-credits-help` text and `aria-describedby`) — no existing line pins it today | no |
| AC-17 / UX-AC-5, UX-AC-10 check-in time (IST, boundary, unparsable → no row, no new read) | jest | N `apps/mobile/src/lib/istTime.test.ts`; N block appended to `VisitStatusScreen.test.tsx` (`reads()` count per poll unchanged, l.157 helper) | no |
| AC-18 / UX-AC-6, 7, 8, 9 live clock | jest fake timers | N `apps/mobile/src/lib/useLiveClock.test.tsx` (focus via mocked `useIsFocused`, `AppState` `change` events, `jest.getTimerCount()` 0 when blurred/background/unmounted, one shared interval); N block in `VisitStatusScreen.test.tsx` (both cards same text, loading/error/no-visit: no `Now …` and no 1 s timer; offline banner + clock advancing) | no |
| UX-AC-11 TalkBack (card label unchanged, time row label N3, clock hidden, no label change over 5 ticks, `announceForAccessibility` spy not called) | jest | N block in `VisitStatusScreen.test.tsx`; existing card-label pins (`checkin.yaml:133–139`, `checkin-recovery.yaml:158–161`, jest `teaCard`/`shakeCard`) unchanged and must stay green | no |
| UX-AC-12 wrap structure | jest (structure) + manual | `VisitStatusScreen.test.tsx` block (`flexWrap: 'wrap'`, no `numberOfLines`, no `maxFontSizeMultiplier`); manual 320 dp / 200 % on staging | no |
| UX-AC-13 contrast | jest | `VisitStatusScreen.test.tsx` block (style colour = `colors.ink`, background `colors.paper`); ratio already pinned by `lib/theme-contrast.test.ts` | no |
| UX-AC-14 live vs screenshot | manual (release checklist) | `sdlc/releases/R1.1.md` | — |
| UX-AC-3 price line read once (N4 label on Confirm and Order; wallet hero label unchanged) | jest | E/N in `ConfirmCenterScreen.test.tsx`, `OrderScreen.test.tsx`, `MemberWallet.test.tsx` | no |
| UX-AC-15 title | Playwright | `tv.spec.ts:46,56,118–119` via E `test-utils/tv.ts:29` | **yes** |
| UX-AC-16 header content and order, boxes | Playwright mocked | N `tv-header.spec.ts` | no |
| UX-AC-17 date value, midnight flip, server time (browser 3 h off) | Playwright `page.clock` | N `tv-header.spec.ts` | no |
| UX-AC-18 server HTML (`--:--`, empty name/date, no name) | Playwright raw GET | N `tv-header.spec.ts` (mocked name) + `tv-real.spec.ts:194–212` unchanged | `tv.spec.ts` raw-GET smoke gains "`tv-date` and `tv-center-name` present and empty" (E, additive) — **yes** |
| UX-AC-19 80-char name, UX-AC-20 short name, UX-AC-28 narrow 390×844 | Playwright mocked | N `tv-header.spec.ts` (1920×1080, 1280×720; 06 UX-AC-20 safe-area loop re-run with the long name shown) | no |
| UX-AC-21 no name (null) + real-stack unknown/inactive/active | Playwright mocked + real | N `tv-header.spec.ts`; E `tv-real.spec.ts:147–150` (§2) | no |
| UX-AC-22 name read fails / later success / later null | Playwright mocked | N `tv-header.spec.ts` | no |
| UX-AC-23 name in reconnecting/stale/back; fallback (no JS, chunks blocked) | Playwright mocked | N `tv-header.spec.ts` (06 `tv-board.spec.ts` fallback set-ups reused, not edited) | no |
| UX-AC-24 markup-as-text (`<b>A&B</b> "Centre"`) | Playwright mocked | N `tv-header.spec.ts` | no |
| UX-AC-25 sizes and contrast | Playwright + Vitest CSS | N `tv-header.spec.ts`; N assertions in `tv-labels.test.ts` (additive `it`: `.tv-center` `white-space:nowrap; overflow:hidden; text-overflow:ellipsis`, `.tv-center:empty{display:none}`, px before vh, `tv-` prefix — the existing CSS `it` keeps checking prefix/px rules for the new classes) | no |
| UX-AC-26 nothing focusable, no live region | Playwright | `tv-board.spec.ts:797–809` unchanged, re-run in `tv-header.spec.ts` with a name shown | no |
| UX-AC-27 privacy (name only as `tv-center-name` text) | Playwright real | E `tv-real.spec.ts:170, 173–179` (§2) | no |
| UX-AC-29 real TV | manual (release gate) | `sdlc/releases/R1.1/` | — |
| AC-19 no native change | shell | `scripts/tests/mobile-native-unchanged.test.sh` unchanged | no |
| AC-20 ledger/states untouched | nightly reconciliation 1–7 unchanged; verifier diff scope | — | no |
| Intent metric 3 (T15/T16) | nightly, unchanged | `regression.yml` | no |

TvMock (E `apps/web/e2e/test-utils/tv.ts`, required by every mocked TV spec): add `isCenter` to the catch-all exclusion (l.115), a third route with `centerQueue` / `centerDefault` (default reply `rows(null)` = "no name", so every 06 mocked test renders exactly as today) and `readonly center: SeenRequest[]`; the fetch probe (l.183) already counts `rpc/tv_*`, so `settle()` includes the name read. Without this edit every `noOtherSupabaseCall` in `tv-board.spec.ts` (≈ 30 calls) fails, because the reader's POST is recorded as unexpected.

### 2. `tv-real.spec.ts` — resolved verdict (designer right, architect wrong)
The TV header is **inside** `tv-board` (`apps/web/app/tv/[center]/tv-board.tsx:119–120`: `<main data-testid="tv-board">` → `<header className="tv-header">`), and the AC-13 test does not "ignore other paths": it collects **every** Supabase REST/Auth/Functions request (l.72–75) and fails on any that is not `rpc/tv_board` or `rpc/tv_settings` (l.122–125). So, once the client reads `tv_center`:
| Line(s) | Today | Must change? | Edit (same assertion, new value; never weaker) |
|---|---|---|---|
| 124 | regex `tv_(board\|settings)` | **yes** — the name POST lands in `others` and fails l.125 | `tv_(board\|center\|settings)`; message l.125 unchanged. Strengthen in the same test: add a third branch to the l.79 `requestfinished` router (it stores **response** bodies) for `/rest/v1/rpc/tv_center`, and assert ≥ 1 response body and each, trimmed, is exactly `JSON.stringify(busy.center.name)` (the PostgREST scalar reply: one JSON string, nothing else). The request body `{"p_center_slug":"<slug>"}` is AC-7, proven in `tv-center.test.ts` and `tv-header.spec.ts`, not in this file (wording made exact by the architect, plan P-12, 22 Dec; same approved edit) |
| 147 | `.replace(TIME, '<time>')` | yes (robustness) | also replace the date pattern (`/(Mon\|Tue\|…\|Sun) \d{1,2} (Jan\|…\|Dec)/`) with `<date>`, so a run across IST midnight cannot differ |
| 149 | inactive = unknown | **no** | both answer `null`, no name; stays as is (before the snapshot, wait for the page's first `rpc/tv_center` response, so "no name" is not just "not read yet") |
| 150 | active empty = unknown | **yes** — the active board's `innerText` now holds its name | `texts[2]` contains `empty.name` exactly once, `texts[0]` does not, and `texts[2].replace(empty.name, '')` equals `texts[0]`; before the snapshot `tv-center-name` has text `empty.name` (UX-AC-21, amends 06 UX-AC-8) |
| 170 | `outerHTML` has no center name | **yes** — the name is now in the DOM | after `tv-center-name` shows `busy.center.name`: the name occurs **exactly once** in `outerHTML`, and that occurrence is `tv-center-name`'s `textContent` (UX-AC-27) |
| 173–179 (+ pattern list l.179) | allow-list of `tv-board` text nodes | **yes** — the name and date text nodes would be "odd" (l.190–191) | add `busy.center.name` to `allowed`; add `/^(Mon\|Tue\|Wed\|Thu\|Fri\|Sat\|Sun) \d{1,2} (Jan\|…\|Dec)$/` to `patterns`. `COPY.heading` becomes "Queue" through `test-utils/tv.ts` (no line edit here) |
| 1–11 | header comment | yes (comment only) | name the 09 amendments |
| 211, 194–210 | raw server HTML: no tokens, no names, no center name | **no** | stays; it is AC-11's real-stack proof |
| 220–267 (B18 guest) | no "Guest" in page text | **no** | throwaway names are "E2E Tmp …"; no change |

### 3. Definitive list of existing test lines to edit (owner approval; value swaps unless noted)
- **pgTAP:** `0009_grants_02.test.sql:62–63` (comment), `:82–83` (array + description → `{public.tv_board(text), public.tv_center(text), public.tv_settings()}`); `0055_grants_08b.test.sql:83–84` (same), header l.8–9 comment optional.
- **Web unit:** `tv-labels.test.ts:40` (`Queue · Wellness Pass`), `:42` (`Queue`), `EXPECTED_COPY` l.39–63 gains exactly the keys ux.md adds (e.g. `datePlaceholder: ''`), required by the key-set equality at l.100. `tv-board-logic.test.ts`: **no edit** (new logic tested in the new `tv-center.test.ts`).
- **Playwright:** `tv.spec.ts:4` (comment), `:128` (`'Token board'` → `'Queue'`); `test-utils/tv.ts:29, 31` (COPY), l.1–18 comment, l.89–90 + l.114–119 (TvMock: `isCenter`, third route, `center` list, default `null` reply); `tv-board.spec.ts:89` (message only: "other than rpc/tv_board, rpc/tv_settings and rpc/tv_center"; `toEqual([])` stays); `tv-real.spec.ts` per §2.
- **jest (mobile):** `ConfirmCenterScreen.test.tsx:14` (comment), `:155` (`TEA_FREE` → `PRICE_LINE = 'Tea + Shake Combo - 1 Credit'`, no center parameter; uses at 248, 291, 697 follow, and at 248/291 add `getByTestId('confirm-price-line')` + label N4); `OrderScreen.test.tsx:15, 17, 18` (comments), `:199` (`SHAKE_HEADING` → `'Shake'`), `:203` (`WILL_USE` → `1 credit will be used at ${c}.`), `:481, 482, 496, 500, 501, 530, 531, 1177` (summary lines) — **see vacuity note below**; `VisitStatusScreen.test.tsx:17, 1397, 1410` (comments), `:118` (`USED` → `1 credit used at …`), `:1442` (`B6_REFUNDED` → `1 credit was returned …`), `:1515, 1536` (test name/comment); `CancelSheet.test.tsx:13, 20` (comments), `:388, 454, 628` (`Refund 1 credit to …`, `Adds 1 credit back at …`).
- **Maestro:** `checkin.yaml:51, 71` and `checkin-refusals.yaml:183`, `staff-checkin-member-view.yaml:54`, `checkin-recovery.yaml:64` → `visible: { id: "confirm-price-line", text: "Tea \\+ Shake Combo - 1 Credit" }` (the id is needed: the same string is on the wallet and Order, so a bare text wait could pass on the wrong screen; the center is still proven by the balance/header line that follows each wait today); `checkin.yaml:106, 115` → `{ id: "order-summary-tea", text: "Ginger · Hot" }` / `"Surprise me · Hot"`; `checkin.yaml:107, 116`, `checkin-recovery.yaml:86` → `{ id: "order-summary-shake", text: "Vanilla" }`, `checkin-recovery.yaml:87` → `{ id: "order-summary-tea", text: "Ginger · Hot" }`; after `checkin.yaml:107` add `{ id: "order-price-line", text: "Tea \\+ Shake Combo - 1 Credit" }`; `checkin.yaml:108`, `staff-checkin-member-view.yaml:67` → `1 credit will be used at E2E Center.`; `checkin.yaml:140` → `1 credit used at E2E Center\\.`; `staff-cancel-refund.yaml:56, 82` → `Refund 1 credit to .+`; `scripts/tests/maestro-taps.test.sh:113` (tap list `text:Refund 1 credit to .+`).
- **Vacuity guards (must ship with the swaps):** a bare `"Vanilla"` (Maestro `scrollUntilVisible`) or RNTL `shows('Vanilla')` matches the shake **tile**, and `Ginger · Hot` vs `— free` loses its distinguishing suffix; so the Order summary assertions match by testID (`order-summary-tea`, `order-summary-shake`) with exact text, in jest and Maestro.
- **Not in 09:** `scripts/tests/center-qr.test.ts:204` (poster; QR-poster feature). Unchanged on purpose: 0050, 0040, `tv-board-logic.test.ts`, clock patterns `tv.spec.ts:131`, `tv-board.spec.ts:274, 301`, `tv-visibility.spec.ts`, every "shakes left" pin, card-label pins (D-3 (a)).

### 4. Would pass vacuously after the change — proposed strengthening (owner OK; additive, nothing removed)
- `apps/mobile/.maestro/staff-guest.yaml:49` `assertNotVisible: ".*uses 1 credit.*"`: after C3 no screen shows that text, so it proves nothing. Keep it and add, on the next lines, `assertNotVisible: ".*Combo - 1 Credit.*"` and `assertNotVisible: { id: "order-price-line" }` (the guest sheet must not show the member price line; its own intro "no credit is used" stays asserted at l.48).
- `GuestVisitSheet.test.tsx:470–471`: l.470's comment and l.471's `/uses 1 credit/` become vacuous. Keep l.471 and add `expect(screen.queryByText(/Tea \+ Shake Combo|1 Credit/, HIDDEN_OK)).toBeNull()` and `expect(screen.queryByTestId('order-price-line', HIDDEN_OK)).toBeNull()`; l.470 comment → "the visible heading is plain 'Shake'".

### 5. New tests (all new files are tester-owned test paths)
- **`supabase/tests/0056_tv_center_09.test.sql`** (pgTAP): AC-1, AC-2, AC-3 (as `anon` via `set local role anon`; `authenticated` → `42501`; `prosrc` pin), plus "no PUBLIC EXECUTE" and "`tv_board`/`tv_settings` md5 untouched" cross-reference to 0050. Red before M1: `has_function` fails.
- **`supabase/tests/migrations/09_down.test.sh`** **[D-4 (a)]**: pattern of `08b_down.test.sh` (local-only guard first; F08B fingerprint; up → diff = exactly one `fn public.tv_center(text)` line; anon call → name; down → F08B, anon → `42883`, anon `tv_board`/`tv_settings` still 200; re-up; `db reset --version 20261221000001` → F09; final full reset). CI step + TAP→JUnit line + cron re-disable are the builder's (single, never batched).
- **`apps/web/lib/tv-center.test.ts`** (Vitest; non-literal `load()` like `tv-board-logic.test.ts`, so typecheck stays green before the code exists): `istDate`, `centerRequest`, `parseCenterName`, `createCenterNameReader` (failure + 30 s retry, success + 10 min, hidden, `onVisible`, abort at 10 s, one in flight, `stop()`), constants `TV_CENTER_RETRY_MS = 30000`, `TV_CENTER_TIMEOUT_MS = 10000`; a source scan of `tv-board-logic.ts` for `Intl`/`toLocale`.
- **`apps/web/e2e/tv-header.spec.ts`** (Playwright, mocked via TvMock; not `@smoke`): AC-7, AC-10, AC-11 (mocked), AC-13/UX-AC-17, AC-14, UX-AC-16, 18–26, 28; plus the non-smoke real read `e2e-center` → `"E2E Center"` (PR/hosted dev only).
- **`apps/web/e2e/smoke.spec.ts`** new `@smoke anon rpc/tv_center: 200 null for an unknown slug; extra argument refused; select= refused` (prod-safe; no service key; slug `zz-smoke-09`).
- **`apps/web/e2e/tv.spec.ts`** additive `@smoke` lines: `tv-date` matches the date pattern once live; raw GET has empty `tv-date` and `tv-center-name`.
- **`scripts/tests/combo-copy.test.ts`** (node:test, runs in `pnpm test:unit` via `run.sh fast`): UX-AC-2 and AC-12 grep as in §1.
- **Mobile jest:** N `src/lib/istTime.test.ts` (`istCheckInTime`, `istClockSeconds`: UX-AC-5/6 tables, 12 am/pm edges, invalid input → no `NaN`; fakes a UTC−05:00 device with `apps/mobile/src/test-utils/deviceZone.ts` `forceNonIstDeviceZone()` (patches Date's local getters only; UTC getters and `getTime` untouched) and asserts the fake took effect (`getTimezoneOffset()` = 300), so IST-by-offset is not proven by accident; `process.env.TZ` has no effect inside a jest worker (see plan.md Deviations from plan, S7)); `LedgerList.test.tsx` unchanged (byte-identical output if the formatter moves); N `src/lib/useLiveClock.test.tsx`; appended describe in `VisitStatusScreen.test.tsx` (AC-17/18, UX-AC-5–13; mock `../lib/useOnline` and NetInfo as the file already does; `await` every `unmount()`); N test in `MemberWallet.test.tsx` (`wallet-price-line` exact text, hero label unchanged, no "free"); Confirm/Order per §3.
- **Maestro (additive, `checkin.yaml` after l.137, `checkin-recovery.yaml` after l.161):** `scrollUntilVisible: { element: { id: "visit-card-time-tea" } }` and `assertVisible: { id: "visit-card-time-tea", text: "${output.checkedInSpoken}" }` (same for shake), where a new `scripts/checkin.js` action `accepted_ist` reads the visit's `accepted_at` (service-role read, as `expect_visits`) and outputs the N3 label. No regex quantifier on any `${…}` line (pitfall). The ticking clock is **not** asserted in Maestro (see "Untestable").

### 6. testIDs the builder adds (ID · element · screen)
`tv-center-name` · `<p>` name · TV header | `tv-date` · `<p>` date · TV header | `visit-card-time-tea`, `visit-card-time-shake` · the accessible time-row View (its label is the asserted text) · Android visit status | `visit-card-clock-tea`, `visit-card-clock-shake` · the `Now …` Text · Android visit status (jest only) | `wallet-price-line` · the price Text in the wallet hero · Android wallet | `confirm-price-line` · the price Text · Confirm center | `order-price-line` · the price Text · Order | `order-summary-tea`, `order-summary-shake` · the summary Text lines · Order. (ux.md §5's single `price-line` is split per screen: one id on three screens would let a wait pass on the wrong screen.)

### 7. Risk: Maestro settle with a ticking clock — measurement on the `mobile-e2e` run
- Expectation: the clock Text is `no-hide-descendants` (ux §2.6), so it is absent from the UiAutomator hierarchy Maestro compares when it waits for the screen to settle; the tick should not delay taps. Unproven, so measured.
- Method: the 09 PR carries the `mobile-e2e` label (cold APK build expected). From the timestamped Maestro output (`android-e2e-run.sh`), per flow, compare duration with the last full green Android run on main (nightly 50195324188, or the newest green nightly at PR time): flows that show the visit status screen — `checkin`, `checkin-recovery`, `member-done-tea`, `staff-checkin-member-view` — against control flows that never show it (`signin-member`, `member-wallet`, `staff-queue`). Also, inside `checkin` and `member-done-tea`, the gap between consecutive commands issued on the visit status screen (`tapOn` "Done with tea", the `scrollUntilVisible` of the card labels).
- Flag (tester reports in the handoff, owner/architect decide): a visit-screen flow > 25 % or > 30 s slower than its baseline while the controls are within ± 10 %, or any single visit-screen command ≥ 5 s that took < 2 s in the baseline. Mitigation choice then per spec Risk 2 (no test-only clock behaviour by default).

### 8. Untestable or manual
- **Clock tick on a device:** Maestro cannot see the `Now …` Text (hidden from accessibility by design), so per-second ticking is proven by jest fake timers only; on a phone by UX-AC-14 (manual, staging).
- **Wallet price line in Maestro:** the hero is one accessible element (label `{n} shakes left at …`), so the inner price Text is not in the Maestro hierarchy; jest + owner sign-off on staging only.
- **Device-clock correctness, TalkBack reading, 320 dp / 200 % font, real TV readability** (UX-AC-12 manual half, 14, 29): manual release rows.
- **Prod name read with a real slug:** prod has no center until Pondicherry; the known-slug row is staging/release only.
- **AC-14 on hosted:** web-before-DB ordering is only simulated (mocked 404 `PGRST202`); the real deploy order is DB first.

### 9. Contradictions found (for the architect/owner)
1. Spec "Unchanged on purpose: `tv-real.spec.ts` (ignores other paths)" is wrong (§2): l.124, 147, 150, 170, 173–179 change. ux.md §6 items 1–4 are right; item 2's "line 149 stays" is right.
2. ux.md §5 `price-line` (one id) vs this strategy's three per-screen ids (§6): proposal, designer to confirm.
3. Feature numbering: spec D-1/Risk 8 call the console QR poster feature "12"; the orchestrator's note calls it 13. The poster line stays out of 09 either way; the copy grep (UX-AC-2) does not scan `scripts/center-qr.ts`, so the printed poster keeps "Tea is free" until that feature (spec Risk 8).
4. UX-AC-11 (b) "next element in swipe order is the time row" is checkable in jest only as tree order; real TalkBack swipe order is manual.
5. AC-6 `select=` refusal on a scalar function is unverified (marked Uncertain in §1).
