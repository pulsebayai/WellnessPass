// 08-A platform settings (spec API §3, §9 #4 and #6; D-59). Validation before any call and the console read of the
// three-column grant on `platform_settings`.
import { POLL_INTERVAL_MAX_MS, POLL_INTERVAL_MIN_MS } from '@wp/domain';
import { supabaseServer } from '@/lib/supabase-server';

// = the platform_settings CHECK on tv_served_linger_s (M 1001 l.401).
export const LINGER_MIN_S = 0;
export const LINGER_MAX_S = 600;

export type PlatformSettings = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };

const inRange = (n: unknown, min: number, max: number): boolean => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/** The first invalid field in declaration order (staff, tv, linger), or null when all three are valid. */
export function settingsError(s: PlatformSettings): null | { field: keyof PlatformSettings; code: 'invalid_value' } {
  if (!inRange(s.staffPollIntervalMs, POLL_INTERVAL_MIN_MS, POLL_INTERVAL_MAX_MS)) return { field: 'staffPollIntervalMs', code: 'invalid_value' };
  if (!inRange(s.tvPollIntervalMs, POLL_INTERVAL_MIN_MS, POLL_INTERVAL_MAX_MS)) return { field: 'tvPollIntervalMs', code: 'invalid_value' };
  if (!inRange(s.tvServedLingerS, LINGER_MIN_S, LINGER_MAX_S)) return { field: 'tvServedLingerS', code: 'invalid_value' };
  return null;
}

type SettingsRow = { staff_poll_interval_ms: number; tv_poll_interval_ms: number; tv_served_linger_s: number };

/** The single settings row as the caller may read it (RLS + column grant); 0 rows or an error → null. */
export async function loadPlatformSettings(): Promise<PlatformSettings | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from('platform_settings')
    .select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s')
    .maybeSingle();
  if (error || !data) return null;
  const row = data as SettingsRow;
  return { staffPollIntervalMs: row.staff_poll_interval_ms, tvPollIntervalMs: row.tv_poll_interval_ms, tvServedLingerS: row.tv_served_linger_s };
}
