'use server';
import { redirect } from 'next/navigation';
import { normalizePhoneIN } from '@wp/domain';
import { pinLogin, supabaseServer, supabaseWithToken } from '@/lib/supabase-server';

export type LoginState = { error?: string };

const MESSAGES: Record<string, string> = {
  invalid: 'Phone or PIN is incorrect.',
  invalid_request: 'Phone or PIN is incorrect.',
  rate_limited: 'Too many attempts. Please wait a minute and try again.',
  error: 'Something went wrong. Try again.',
};

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const phone = normalizePhoneIN(String(form.get('phone') ?? ''));
  const pin = String(form.get('pin') ?? '');
  if (!phone.ok || !/^\d{6}$/.test(pin)) return { error: MESSAGES.invalid };

  const r = await pinLogin(phone.e164, pin);
  if (!r.ok) {
    if (r.code === 'locked') return { error: `Too many attempts. Try again in ${r.retryAfterMin ?? 15} min or ask your center admin.` };
    return { error: MESSAGES[r.code] ?? MESSAGES.error };
  }

  // Check the role BEFORE writing any cookie (review B4). A rejected sign-in revokes only the session
  // just minted (scope 'local'), never the user's sessions on other devices.
  const probe = supabaseWithToken(r.access_token);
  // Filter by own id (P-11): center and platform admins can also read the profiles they manage.
  const { data: { user } } = await probe.auth.getUser(r.access_token);
  const { data: profile } = user
    ? await probe.from('profiles').select('app_role').eq('id', user.id).maybeSingle()
    : { data: null };
  if (!profile || !['admin', 'platform_admin'].includes(profile.app_role)) {
    const throwaway = supabaseWithToken(r.access_token);
    await throwaway.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
    await throwaway.auth.signOut({ scope: 'local' });
    return { error: 'This console is for center admins.' };
  }

  const supabase = await supabaseServer();
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) return { error: MESSAGES.error };
  redirect('/console');
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/login');
}
