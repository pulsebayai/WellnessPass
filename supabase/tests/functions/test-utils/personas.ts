// Throwaway personas and centers for function tests (02 plan step 20; spec Test strategy §5; docs/test-data.md).
// - Users: random +91 90000 5xxxx phones, names "E2E Tmp <runId> <n>", synthetic `.invalid` email (so session.ts
//   can mint a session), auth_pins row (default hash is not a usable PIN: these users never call pin-login).
//   Every user created here is deleted by cleanup().
// - Centers: slug e2e-tmp-<runId>-<n>, name "E2E Tmp <runId> <n>" (names are unique forever, so the runId is in
//   both). Centers are never deleted: cleanup() deactivates every active center of this run.
// - Platform admin: only one active platform_admin may exist (partial unique index). platformAdmin() reuses the
//   existing one (fixture …0004 on hosted dev / after the seed) and never changes it; only when none exists does
//   it create a throwaway one, whose assignment cleanup() revokes before deleting the user.
// Fixture users and fixture roles are never modified (spec Test strategy §5).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { serviceClient, syntheticEmail } from './session.ts';

export type CenterRole = 'staff' | 'center_admin';
export type Persona = { id: string; phone: string; displayName: string };
export type TmpCenter = { id: string; slug: string; name: string };

export class Personas {
  readonly runId: string;
  readonly admin: SupabaseClient;
  private seq = 0;
  private readonly users: string[] = [];
  private throwawayPaAssignment: string | null = null;
  private pa: Persona | null = null;

  constructor(admin: SupabaseClient = serviceClient()) {
    this.admin = admin;
    this.runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`;
  }

  /** Next run-scoped center identifiers (for centers created through the API or by center()). */
  nextCenterIds(): { slug: string; name: string } {
    const n = ++this.seq;
    return { slug: `e2e-tmp-${this.runId}-${n}`, name: `E2E Tmp ${this.runId} ${n}` };
  }

  /** Center inserted by the service role (no audit row), active unless `active: false`. */
  async center(active = true): Promise<TmpCenter> {
    const ids = this.nextCenterIds();
    const { data, error } = await this.admin.from('centers')
      .insert({ slug: ids.slug, name: ids.name, is_active: active }).select('id').single();
    if (error) throw new Error(`personas: center insert failed: ${error.message}`);
    return { id: data.id as string, ...ids };
  }

  /** Throwaway user with an optional center role and an optional pending PIN change. */
  async user(opts: { role?: CenterRole; centerId?: string; mustChangePin?: boolean; pinHash?: string } = {}): Promise<Persona> {
    const n = ++this.seq;
    const displayName = `E2E Tmp ${this.runId} ${n}`;
    let created: { id: string; phone: string } | null = null;
    let lastError = '';
    for (let i = 0; i < 5 && !created; i++) {
      const phone = `+91900005${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
      const res = await this.admin.auth.admin.createUser({ phone, phone_confirm: true });
      if (res.error) lastError = res.error.message;
      else created = { id: res.data.user.id, phone };
    }
    if (!created) throw new Error(`personas: could not create a throwaway user: ${lastError}`);
    const { id, phone } = created;
    this.users.push(id);
    const e = await this.admin.auth.admin.updateUserById(id, { email: syntheticEmail(id), email_confirm: true });
    if (e.error) throw new Error(`personas: setting the synthetic email failed: ${e.error.message}`);
    const p = await this.admin.from('profiles').insert({ id, display_name: displayName, phone_e164: phone });
    if (p.error) throw new Error(`personas: profile insert failed: ${p.error.message}`);
    const pin = await this.admin.from('auth_pins')
      .insert({ user_id: id, pin_hash: opts.pinHash ?? 'x', must_change_pin: opts.mustChangePin ?? false });
    if (pin.error) throw new Error(`personas: auth_pins insert failed: ${pin.error.message}`);
    if (opts.role) {
      if (!opts.centerId) throw new Error('personas: a center role needs centerId');
      const ra = await this.admin.from('role_assignments').insert({ user_id: id, role: opts.role, center_id: opts.centerId });
      if (ra.error) throw new Error(`personas: role insert failed: ${ra.error.message}`);
    }
    return { id, phone, displayName };
  }

  /** The active platform admin (existing one reused, else a throwaway one). Fails if it has a pending PIN change. */
  async platformAdmin(): Promise<Persona> {
    if (this.pa) return this.pa;
    const existing = await this.admin.from('role_assignments').select('user_id')
      .eq('role', 'platform_admin').is('revoked_at', null).limit(1);
    if (existing.error) throw new Error(`personas: platform admin lookup failed: ${existing.error.message}`);
    if (existing.data.length === 1) {
      const id = existing.data[0].user_id as string;
      const pin = await this.admin.from('auth_pins').select('must_change_pin').eq('user_id', id).maybeSingle();
      if (pin.error) throw new Error(`personas: platform admin auth_pins read failed: ${pin.error.message}`);
      if (pin.data?.must_change_pin === true) throw new Error('personas: the active platform admin has a pending PIN change; cannot act');
      const prof = await this.admin.from('profiles').select('display_name, phone_e164').eq('id', id).single();
      if (prof.error) throw new Error(`personas: platform admin profile read failed: ${prof.error.message}`);
      this.pa = { id, phone: prof.data.phone_e164 as string, displayName: prof.data.display_name as string };
      return this.pa;
    }
    const u = await this.user();
    const ra = await this.admin.from('role_assignments')
      .insert({ user_id: u.id, role: 'platform_admin', center_id: null }).select('id').single();
    if (ra.error) throw new Error(`personas: throwaway platform admin role insert failed: ${ra.error.message}`);
    this.throwawayPaAssignment = ra.data.id as string;
    this.pa = u;
    return u;
  }

  /** Registers an auth user created outside this class (e.g. through console-admin) for deletion by cleanup(). */
  track(userId: string): void {
    if (!this.users.includes(userId)) this.users.push(userId);
  }

  /** Deactivates this run's active centers, revokes a throwaway PA, deletes this run's users. Returns problems. */
  async cleanup(): Promise<string[]> {
    const problems: string[] = [];
    const c = await this.admin.from('centers').update({ is_active: false })
      .like('slug', `e2e-tmp-${this.runId}-%`).eq('is_active', true);
    if (c.error) problems.push(`deactivate centers: ${c.error.message}`);
    if (this.throwawayPaAssignment) {
      const r = await this.admin.from('role_assignments').update({ revoked_at: new Date().toISOString() })
        .eq('id', this.throwawayPaAssignment);
      if (r.error) problems.push(`revoke throwaway platform admin: ${r.error.message}`);
    }
    for (const id of this.users.splice(0)) {
      const d = await this.admin.auth.admin.deleteUser(id);
      if (d.error) problems.push(`delete user ${id}: ${d.error.message}`);
    }
    return problems;
  }
}
