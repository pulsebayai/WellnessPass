// Step 7: seeding is idempotent and resets lock state. Runs in the functions job (local stack).
import { assertEquals } from 'jsr:@std/assert@1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const FIXTURES = ['+919000000001', '+919000000002', '+919000000003'];

async function seed() {
  const p = new Deno.Command('node', { args: ['scripts/seed-fixtures.ts'], env: { FIXTURE_PIN: '482915' } }).outputSync();
  assertEquals(p.code, 0, new TextDecoder().decode(p.stderr));
}

Deno.test('seed twice → exactly the 3 fixture users, roles set, counters reset', async () => {
  await seed();
  const first = await admin.from('profiles').select('id').in('phone_e164', FIXTURES);
  await admin.from('auth_pins').update({ failed_attempts: 4, locked_until: new Date(Date.now() + 600000).toISOString() }).in('user_id', first.data!.map((r) => r.id));
  await seed();
  const { data } = await admin.from('profiles').select('id, phone_e164, app_role').in('phone_e164', FIXTURES).order('phone_e164');
  assertEquals(data!.map((r) => [r.phone_e164, r.app_role]), [
    ['+919000000001', 'member'], ['+919000000002', 'staff'], ['+919000000003', 'admin'],
  ]);
  assertEquals(data!.map((r) => r.id).sort(), first.data!.map((r) => r.id).sort(), 'same users, not recreated');
  const pins = await admin.from('auth_pins').select('failed_attempts, locked_until').in('user_id', data!.map((r) => r.id));
  assertEquals(pins.data!.every((p) => p.failed_attempts === 0 && p.locked_until === null), true);
});
