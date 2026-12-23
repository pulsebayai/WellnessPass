import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { ERROR_CODES, type ErrorCode, type StaffRole } from '@wp/domain';
import { isDeadSession } from './auth-errors';
import { MENU_LOCAL_CODES, type MenuLocalCode } from './menu';
import { PLATFORM_ADMIN_LOCAL_CODES, type PlatformAdminLocalCode } from './platform-admins';
import { sessionCookieOptions } from './cookies';

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        for (const { name, value, options } of list) store.set(name, value, sessionCookieOptions(options));
      },
    },
  });
}

/** Non-persisting client bound to an access token: used to check the role before any cookie is written. */
export function supabaseWithToken(accessToken: string) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

export type PinLoginResult =
  | { ok: true; access_token: string; refresh_token: string }
  | {
      ok: false;
      code: 'invalid' | 'locked' | 'rate_limited' | 'invalid_request' | 'pin_change_required' | 'error';
      retryAfterMin?: number;
    };

/**
 * Headers for the public PIN functions. Forwards the browser's IP so pin-login / pin-change rate-limit per user, not
 * per Vercel egress IP (review B3, D-19); only with the shared secret.
 */
async function pinFunctionHeaders(): Promise<Record<string, string>> {
  const h = await headers();
  const clientIp = h.get('x-real-ip') ?? h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  const forwardSecret = process.env.PIN_LOGIN_FORWARD_SECRET ?? '';
  return {
    'content-type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    ...(forwardSecret && clientIp ? { 'x-wp-forward-secret': forwardSecret, 'x-wp-client-ip': clientIp } : {}),
  };
}

export async function pinLogin(phone: string, pin: string): Promise<PinLoginResult> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
      method: 'POST',
      headers: await pinFunctionHeaders(),
      body: JSON.stringify({ phone, pin }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json();
    if (res.ok) return { ok: true, access_token: body.access_token, refresh_token: body.refresh_token };
    return { ok: false, code: body.code ?? 'error', retryAfterMin: body.retryAfterMin };
  } catch {
    return { ok: false, code: 'error' };
  }
}

export type PinChangeCode =
  | 'invalid'
  | 'locked'
  | 'rate_limited'
  | 'invalid_request'
  | 'weak_pin'
  | 'same_as_temporary'
  | 'not_required'
  | 'error';

/**
 * `network`: no answer could be read (timeout, connection lost, unreadable body), so the change may or may not have
 * been saved (spec UX §1). `error`: the function answered with an error.
 */
export type PinChangeResult =
  | { ok: true; access_token: string; refresh_token: string }
  | { ok: false; code: PinChangeCode | 'network'; retryAfterMin?: number };

const PIN_CHANGE_CODES: readonly string[] = [
  'invalid', 'locked', 'rate_limited', 'invalid_request', 'weak_pin', 'same_as_temporary', 'not_required', 'error',
];

/** Calls pin-change (D-21) with the same forwarded headers as pinLogin. Never logs the body (PINs, phone). */
export async function pinChange(phone: string, currentPin: string, newPin: string): Promise<PinChangeResult> {
  let res: Response;
  let body: Record<string, unknown> | null;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/pin-change`, {
      method: 'POST',
      headers: await pinFunctionHeaders(),
      body: JSON.stringify({ phone, currentPin, newPin }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    // Any 5xx = outcome unknown (the PIN may already be stored), whatever the body says; mobile parity.
    if (res.status >= 500) return { ok: false, code: 'network' };
    body = (await res.json()) as Record<string, unknown> | null;
  } catch {
    return { ok: false, code: 'network' };
  }
  if (res.ok && typeof body?.access_token === 'string' && typeof body?.refresh_token === 'string') {
    return { ok: true, access_token: body.access_token, refresh_token: body.refresh_token };
  }
  if (res.ok) return { ok: false, code: 'network' };
  const code = typeof body?.code === 'string' && PIN_CHANGE_CODES.includes(body.code) ? (body.code as PinChangeCode) : 'error';
  const retryAfterMin = typeof body?.retryAfterMin === 'number' ? body.retryAfterMin : undefined;
  return retryAfterMin === undefined ? { ok: false, code } : { ok: false, code, retryAfterMin };
}

// ---------- console-admin (B, D-22; A-35/A-36): server-to-server only ----------

export type ConsoleAction =
  | 'center.create'
  | 'center.deactivate'
  | 'center.reactivate'
  | 'account.create_or_attach'
  | 'role.remove'
  | 'account.reset_pin'
  // 03 (spec API → console-admin actions)
  | 'member.create_or_attach'
  | 'member.update_name'
  | 'member.pause'
  | 'member.resume'
  | 'ledger.grant'
  | 'ledger.opening_balance'
  | 'ledger.void'
  // 08-A (spec API §3, P-8; D-59)
  | 'platform.settings'
  // 08-B (spec-08b API §1, §5; D-66)
  | 'menu.add'
  | 'menu.rename'
  | 'menu.deactivate'
  | 'menu.reactivate'
  | 'menu.reorder'
  // 12 (spec API §1, §2; D-22; no centerId, D-30 inverse)
  | 'platform_admin.add'
  | 'platform_admin.remove'
  | 'platform_admin.reset_pin';

/** Failure extras (03, API → Error codes): `membershipId` (already_member), `orderId` (order_id_taken), `balance`
 * (would_go_negative). 08-B: `code` may also be a web-local menu code (`MENU_LOCAL_CODES`, Q-1 (a)); `itemId` is the
 * clashing item of `name_taken` (spec-08b API §2), kept only when it is a UUID. 12: `code` may also be a web-local
 * platform admin code (`PLATFORM_ADMIN_LOCAL_CODES`, spec API §1); `call()` narrows which actions may show it. */
export type ConsoleAdminFailure = {
  ok: false;
  code: ErrorCode | MenuLocalCode | PlatformAdminLocalCode;
  currentRole?: StaffRole;
  membershipId?: string;
  orderId?: string;
  balance?: number;
  itemId?: string;
};

export type ConsoleAdminResult = ({ ok: true } & Record<string, unknown>) | ConsoleAdminFailure;

const isErrorCode = (v: unknown): v is ErrorCode => typeof v === 'string' && (ERROR_CODES as readonly string[]).includes(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isMenuLocalCode = (v: unknown): v is MenuLocalCode =>
  typeof v === 'string' && (MENU_LOCAL_CODES as readonly string[]).includes(v);
const isPlatformAdminLocalCode = (v: unknown): v is PlatformAdminLocalCode =>
  typeof v === 'string' && (PLATFORM_ADMIN_LOCAL_CODES as readonly string[]).includes(v);

/**
 * Calls console-admin with the signed-in user's access token from the cookie session (never the service key; the
 * browser never calls the function). The body must carry `idempotencyKey`. Never logs the body: it may hold a
 * temporary PIN and a phone number. Network failure, timeout or an unknown answer → `error` (transient, not access
 * loss, A-30); no session at all → `unauthorized`.
 */
export async function consoleAdmin(action: ConsoleAction, body: Record<string, unknown>): Promise<ConsoleAdminResult> {
  let token: string;
  try {
    const supabase = await supabaseServer();
    const { data, error } = await supabase.auth.getSession();
    if (!data.session) return { ok: false, code: !error || isDeadSession(error) ? 'unauthorized' : 'error' };
    token = data.session.access_token;
  } catch {
    return { ok: false, code: 'error' };
  }
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/console-admin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, action }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const out = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (out?.ok === true) return out as { ok: true } & Record<string, unknown>;
    const code = isErrorCode(out?.code) || isMenuLocalCode(out?.code) || isPlatformAdminLocalCode(out?.code) ? out.code : 'error';
    const failure: ConsoleAdminFailure = { ok: false, code };
    const role = out?.currentRole;
    if (role === 'staff' || role === 'center_admin') failure.currentRole = role;
    if (typeof out?.membershipId === 'string') failure.membershipId = out.membershipId;
    if (typeof out?.orderId === 'string') failure.orderId = out.orderId;
    if (typeof out?.balance === 'number') failure.balance = out.balance;
    if (typeof out?.itemId === 'string' && UUID_RE.test(out.itemId)) failure.itemId = out.itemId;
    return failure;
  } catch {
    return { ok: false, code: 'error' };
  }
}
