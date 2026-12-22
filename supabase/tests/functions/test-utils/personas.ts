// Throwaway personas and centers for function tests (02 plan step 20; spec Test strategy §5; docs/test-data.md).
// - Users: random +91 90000 5xxxx phones, names "E2E Tmp <runId> <n>", synthetic `.invalid` email (so session.ts
//   can mint a session), auth_pins row (default hash is not a usable PIN: these users never call pin-login).
//   Every user created here is deleted by cleanup().
// - Centers: slug e2e-tmp-<runId>-<n>, name "E2E Tmp <runId> <n>" (names are unique forever, so the runId is in
//   both). Centers are never deleted: cleanup() deactivates every active center of this run.
// - Platform admin: the partial unique index role_assignments_one_active_platform is per user (one active
//   platform_admin row per person), not global, so several platform admins may be active (12: up to 3).
//   platformAdmin() picks deterministically (12 spec Test strategy, R-4): the fixture …0004 when it is active and
//   not pending a PIN change, and never changes it. Only on the local/ephemeral stack (SUPABASE_URL on 127.0.0.1 or
//   localhost) may it fall back to the oldest active non-pending one (order created_at, id) and then to a throwaway;
//   off the local stack (hosted dev, staging) it fails with a fixed message instead, so it can never act as the
//   owner's real second admin (12 architect review N-1). throwawayPlatformAdmin() always creates one (5xxxx
//   user, "E2E Tmp PA <runId> <n>"); cleanup() revokes every throwaway assignment before deleting the users.
// Fixture users and fixture roles are never modified (spec Test strategy §5).
// 03 change #8 (D-38, owner 3 Dec; spec Test strategy §3 #8): memberships and wallet history are never deleted, so
// - poolMember() makes users from the member pool +91 90000 6xxxx–9xxxx ("E2E Tmp Member <runId> <n>"): every user
//   that may ever receive a membership comes from there. Pool users are never added to the delete list.
// - cleanup() checks center_memberships before each delete: a hit is reported as "D-38 rule break" and the user is
//   not deleted (no retry). The 5xxxx path (user(), track()) is unchanged and its users never get a membership.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { serviceClient, syntheticEmail } from './session.ts';

export type CenterRole = 'staff' | 'center_admin';
export type Persona = { id: string; phone: string; displayName: string };
export type TmpCenter = { id: string; slug: string; name: string };
export type UserOpts = { role?: CenterRole; centerId?: string; mustChangePin?: boolean; pinHash?: string };

/** First and last number of the member pool (+91 90000 6xxxx–9xxxx, 40,000 numbers; docs/test-data.md, D-38). */
export const POOL_FIRST = '+919000060000';
export const POOL_LAST = '+919000099999';

/** The seeded fixture platform admin (docs/test-data.md). Tests act as it but never change it. */
export const FIXTURE_PLATFORM_ADMIN_PHONE = '+919000000004';

/** True when SUPABASE_URL is the local/ephemeral stack (the only place the platformAdmin() fallbacks apply). */
export function isLocalStack(url: string = Deno.env.get('SUPABASE_URL') ?? ''): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url);
}

/** A random member-pool phone that no profile holds yet (service-role pre-check, ≤ 5 draws). The phone is not
 * reserved: the caller creates the account (directly or through console-admin) right after. */
export async function freshPoolPhone(admin: SupabaseClient, avoid: readonly string[] = []): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const phone = `+9190000${60000 + Math.floor(Math.random() * 40000)}`;
    if (avoid.includes(phone)) continue;
    const p = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('phone_e164', phone);
    if (p.error) throw new Error(`personas: pool pre-check failed: ${p.error.message}`);
    if ((p.count ?? 0) === 0) return phone;
  }
  throw new Error('personas: no free +91 90000 6xxxx–9xxxx pool number after 5 draws');
}

export class Personas {
  readonly runId: string;
  readonly admin: SupabaseClient;
  private seq = 0;
  private readonly users: string[] = [];
  private readonly throwawayPaAssignments: string[] = [];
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
    this.users.push(created.id);
    return this.finishUser(created, displayName, opts);
  }

  /** Member-pool user (+91 90000 6xxxx–9xxxx, "E2E Tmp Member <runId> <n>"), same account shape and options as
   * user(). Never deleted (D-38): it is not added to the delete list, so it may receive memberships. */
  async poolMember(opts: UserOpts = {}, runId: string = this.runId, n: number = ++this.seq): Promise<Persona> {
    const displayName = `E2E Tmp Member ${runId} ${n}`;
    let created: { id: string; phone: string } | null = null;
    let lastError = '';
    for (let i = 0; i < 5 && !created; i++) {
      const phone = await freshPoolPhone(this.admin);
      const res = await this.admin.auth.admin.createUser({ phone, phone_confirm: true });
      if (res.error) lastError = res.error.message;
      else created = { id: res.data.user.id, phone };
    }
    if (!created) throw new Error(`personas: could not create a pool member: ${lastError}`);
    return this.finishUser(created, displayName, opts);
  }

  /** Synthetic email, profile, auth_pins and the optional center role of a freshly created GoTrue user. */
  private async finishUser(created: { id: string; phone: string }, displayName: string, opts: UserOpts): Promise<Persona> {
    const { id, phone } = created;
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

  /** User ids of every active platform admin (revoked_at is null), sorted by role row created_at, id. */
  async activePlatformAdminIds(): Promise<string[]> {
    const r = await this.admin.from('role_assignments').select('user_id')
      .eq('role', 'platform_admin').is('revoked_at', null)
      .order('created_at', { ascending: true }).order('id', { ascending: true });
    if (r.error) throw new Error(`personas: active platform admin lookup failed: ${r.error.message}`);
    return r.data.map((row) => row.user_id as string);
  }

  /** The platform admin tests act as (deterministic, 12 spec R-4): the fixture +919000000004 when it is active and
   * not pending a PIN change. Local stack only: else the oldest active non-pending one (role row created_at, id),
   * else a throwaway. Off the local stack it fails instead (architect N-1). Never changes the one it picks. */
  async platformAdmin(): Promise<Persona> {
    if (this.pa) return this.pa;
    const ids = await this.activePlatformAdminIds();
    if (!isLocalStack()) {
      const fx = await this.admin.from('profiles').select('id, display_name, phone_e164')
        .eq('phone_e164', FIXTURE_PLATFORM_ADMIN_PHONE).maybeSingle();
      if (fx.error) throw new Error(`personas: fixture platform admin read failed: ${fx.error.message}`);
      const id = fx.data?.id as string | undefined;
      if (!id || !ids.includes(id)) {
        throw new Error('personas: the fixture platform admin +919000000004 is not active; off the local stack no other platform admin is used');
      }
      const pin = await this.admin.from('auth_pins').select('must_change_pin').eq('user_id', id).maybeSingle();
      if (pin.error) throw new Error(`personas: platform admin auth_pins read failed: ${pin.error.message}`);
      if (pin.data?.must_change_pin === true) {
        throw new Error('personas: the fixture platform admin +919000000004 has a pending PIN change; off the local stack no other platform admin is used');
      }
      this.pa = { id, phone: fx.data!.phone_e164 as string, displayName: fx.data!.display_name as string };
      return this.pa;
    }
    if (ids.length > 0) {
      const pins = await this.admin.from('auth_pins').select('user_id, must_change_pin').in('user_id', ids);
      if (pins.error) throw new Error(`personas: platform admin auth_pins read failed: ${pins.error.message}`);
      const pending = new Set(pins.data.filter((p) => p.must_change_pin === true).map((p) => p.user_id as string));
      const ready = ids.filter((id) => !pending.has(id));
      if (ready.length > 0) {
        const profs = await this.admin.from('profiles').select('id, display_name, phone_e164').in('id', ready);
        if (profs.error) throw new Error(`personas: platform admin profile read failed: ${profs.error.message}`);
        const byId = new Map(profs.data.map((p) => [p.id as string, p]));
        const fixtureId = ready.find((id) => byId.get(id)?.phone_e164 === FIXTURE_PLATFORM_ADMIN_PHONE);
        const id = fixtureId ?? ready.find((x) => byId.has(x));
        if (id) {
          const prof = byId.get(id)!;
          this.pa = { id, phone: prof.phone_e164 as string, displayName: prof.display_name as string };
          return this.pa;
        }
      }
    }
    this.pa = await this.throwawayPlatformAdmin();
    return this.pa;
  }

  /** A new throwaway platform admin: 5xxxx user ("E2E Tmp PA <runId> <n>", synthetic `.invalid` email) with an
   * active platform_admin row inserted by the service role (setup tooling, not the system under test), tracked for
   * cleanup(). `pending: true` gives it a pending PIN change. */
  async throwawayPlatformAdmin(opts: { pending?: boolean } = {}): Promise<Persona> {
    const u = await this.user({ mustChangePin: opts.pending ?? false });
    const displayName = `E2E Tmp PA ${this.runId} ${++this.seq}`;
    const n = await this.admin.from('profiles').update({ display_name: displayName }).eq('id', u.id);
    if (n.error) throw new Error(`personas: throwaway platform admin name failed: ${n.error.message}`);
    const ra = await this.admin.from('role_assignments')
      .insert({ user_id: u.id, role: 'platform_admin', center_id: null }).select('id').single();
    if (ra.error) throw new Error(`personas: throwaway platform admin role insert failed: ${ra.error.message}`);
    this.throwawayPaAssignments.push(ra.data.id as string);
    return { ...u, displayName };
  }

  /** Registers an auth user created outside this class (e.g. through console-admin) for deletion by cleanup(). */
  track(userId: string): void {
    if (!this.users.includes(userId)) this.users.push(userId);
  }

  /** Deactivates this run's active centers, revokes throwaway PAs, deletes this run's users (never one that holds a
   * membership: that is reported as "D-38 rule break"). Returns problems. */
  async cleanup(): Promise<string[]> {
    const problems: string[] = [];
    const c = await this.admin.from('centers').update({ is_active: false })
      .like('slug', `e2e-tmp-${this.runId}-%`).eq('is_active', true);
    if (c.error) problems.push(`deactivate centers: ${c.error.message}`);
    const paIds = this.throwawayPaAssignments.splice(0);
    if (paIds.length > 0) {
      const r = await this.admin.from('role_assignments').update({ revoked_at: new Date().toISOString() })
        .in('id', paIds).is('revoked_at', null);
      if (r.error) problems.push(`revoke throwaway platform admin: ${r.error.message}`);
    }
    for (const id of this.users.splice(0)) {
      // D-38 (change #8): a user holding a membership is never deleted; one check, no retry.
      const m = await this.admin.from('center_memberships').select('id', { count: 'exact', head: true }).eq('user_id', id);
      if (m.error) {
        problems.push(`membership check for user ${id}: ${m.error.message}; not deleted`);
        continue;
      }
      if ((m.count ?? 0) > 0) {
        problems.push(`D-38 rule break: user ${id} holds a membership; not deleted`);
        continue;
      }
      const d = await this.admin.auth.admin.deleteUser(id);
      if (d.error) problems.push(`delete user ${id}: ${d.error.message}`);
    }
    return problems;
  }
}
