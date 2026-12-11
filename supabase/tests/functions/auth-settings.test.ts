// Nightly check (c) and PR: hosted/local Auth settings that the sign-in design depends on (D-10).
import { assert } from 'jsr:@std/assert@1';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;

async function post(path: string, body: unknown) {
  const res = await fetch(`${URL_}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON },
    body: JSON.stringify(body),
  });
  await res.body?.cancel();
  return res.status;
}

gatewayTest('public sign-up is disabled (email and phone)', async () => {
  const s1 = await post('/auth/v1/signup', { email: `probe-${crypto.randomUUID()}@users.wellnesspass.invalid`, password: 'Probe-123456' });
  const s2 = await post('/auth/v1/signup', { phone: '+919000059999', password: 'Probe-123456' });
  assert(s1 >= 400, `email signup must be rejected (got ${s1})`);
  assert(s2 >= 400, `phone signup must be rejected (got ${s2})`);
});

gatewayTest('anonymous sign-in is disabled', async () => {
  const s = await post('/auth/v1/signup', {});
  assert(s >= 400, `anonymous sign-in must be rejected (got ${s})`);
});

gatewayTest('public OTP / magic-link requests cannot create users', async () => {
  const s = await post('/auth/v1/otp', { email: `probe-${crypto.randomUUID()}@users.wellnesspass.invalid`, create_user: true });
  assert(s >= 400, `OTP for unknown email must not create a user (got ${s})`);
});
