// 12 Platform admins page read (spec API §3, rulings C-3/C-4; ux §2). Server only, as the viewer (RLS decides what
// is readable). Three reads: active platform admin assignments, their (and their adders') profiles, their PIN flags.
// Phones are masked here (D-27): no full number leaves the server. Any failure, or 0 assignments → {ok:false}.
import 'server-only';
import { maskPhoneIN } from '@wp/domain';
import type { supabaseServer } from '@/lib/supabase-server';

type Client = Awaited<ReturnType<typeof supabaseServer>>;

export type PlatformAdminAddedBy = { kind: 'initial' } | { kind: 'name'; name: string } | { kind: 'former' };

export type PlatformAdminRow = {
  assignmentId: string;
  userId: string;
  name: string;
  maskedPhone: string;
  mustChangePin: boolean;
  since: string;
  addedBy: PlatformAdminAddedBy;
  isSelf: boolean;
};

export type PlatformAdminsResult = { ok: true; rows: PlatformAdminRow[] } | { ok: false };

type AssignmentDb = { id: string; user_id: string; created_at: string; created_by: string | null };
type ProfileDb = { id: string; display_name: string | null; phone_e164: string | null };
type PinDb = { user_id: string; must_change_pin: boolean | null };

export async function loadPlatformAdmins(supabase: Client, viewerId: string): Promise<PlatformAdminsResult> {
  try {
    const assignments = await supabase
      .from('role_assignments')
      .select('id,user_id,created_at,created_by')
      .eq('role', 'platform_admin')
      .is('revoked_at', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (assignments.error || !Array.isArray(assignments.data) || assignments.data.length === 0) return { ok: false };
    const rows = assignments.data as AssignmentDb[];

    const userIds = [...new Set(rows.map((r) => r.user_id))];
    const adderIds = rows.map((r) => r.created_by).filter((id): id is string => typeof id === 'string');
    const profileIds = [...new Set([...userIds, ...adderIds])];

    const [profiles, pins] = await Promise.all([
      supabase.from('profiles').select('id,display_name,phone_e164').in('id', profileIds),
      supabase.from('auth_pins').select('user_id,must_change_pin').in('user_id', userIds),
    ]);
    if (profiles.error || !Array.isArray(profiles.data)) return { ok: false };
    if (pins.error || !Array.isArray(pins.data)) return { ok: false };

    const profileById = new Map((profiles.data as ProfileDb[]).map((p) => [p.id, p]));
    const pinById = new Map((pins.data as PinDb[]).map((p) => [p.user_id, p.must_change_pin === true]));

    return {
      ok: true,
      rows: rows.map((r): PlatformAdminRow => {
        const profile = profileById.get(r.user_id);
        const adderName = r.created_by === null ? undefined : profileById.get(r.created_by)?.display_name;
        return {
          assignmentId: r.id,
          userId: r.user_id,
          name: profile?.display_name ?? '',
          maskedPhone: profile?.phone_e164 ? maskPhoneIN(profile.phone_e164) : '•••',
          mustChangePin: pinById.get(r.user_id) ?? false,
          since: r.created_at,
          addedBy:
            r.created_by === null
              ? { kind: 'initial' }
              : adderName
                ? { kind: 'name', name: adderName }
                : { kind: 'former' },
          isSelf: r.user_id === viewerId,
        };
      }),
    };
  } catch {
    return { ok: false };
  }
}
