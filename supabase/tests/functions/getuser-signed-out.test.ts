// 04 step A1: GoTrue probe for AC-12 (spec Risk 5, plan I-2; D-34 parity for member-checkin).
// member-checkin will verify its caller with `admin.auth.getUser(token)` (console-admin actorFrom pattern, N-5).
// D-34 makes RLS refuse an access token whose Auth session is gone; this probe checks whether GoTrue's
// `/auth/v1/user` does the same for a token whose session was signed out (`admin.auth.admin.signOut(token, 'local')`,
// as pin-change.test.ts 'A-46: signing out a session kills its access token at once').
// Expected GREEN [Uncertain]. A RED result is the D-51 FINDING, not a test defect: do not edit this test; the step
// is `Blocked - needs architect` (fallback: pass the verified JWT session_id to member_check_in, which checks
// auth.sessions). Runs on the local stack (ci.yml functions). 1 session minted (1 token verification).
// Data: one throwaway user from test-utils/personas.ts (+91 90000 5xxxx, no membership), deleted by cleanup.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { Personas } from './test-utils/personas.ts';
import { sessionFor } from './test-utils/session.ts';

const personas = new Personas();
const admin = personas.admin;

Deno.test("GoTrue admin.auth.getUser(token) after admin.auth.admin.signOut(token, 'local') → error status 4xx", async () => {
  const u = await personas.user(); // fresh user, no membership, no role
  const t = await sessionFor(u.id, admin);

  const before = await admin.auth.getUser(t.accessToken);
  assertEquals(before.error, null, `precondition: getUser accepts the live token (${before.error?.message})`);
  assertEquals(before.data.user?.id, u.id, 'precondition: getUser returns the token owner');

  const out = await admin.auth.admin.signOut(t.accessToken, 'local');
  assertEquals(out.error, null, `admin signOut(T, local): ${out.error?.message}`);

  const after = await admin.auth.getUser(t.accessToken);
  const status = (after.error as { status?: number } | null)?.status ?? 0;
  assert(after.error !== null,
    `D-51 FINDING: getUser still accepts a signed-out token (user ${after.data.user?.id ?? 'none'}); AC-12 fallback needed`);
  assert(status >= 400 && status < 500,
    `getUser on a signed-out token must fail with 4xx (member-checkin maps 4xx → 401, 0/5xx → 500); got ${status}`);
  assertEquals(after.data.user, null, 'no user returned for a signed-out token');
});

Deno.test("cleanup: delete this run's users", async () => {
  assertEquals(await personas.cleanup(), []);
});
