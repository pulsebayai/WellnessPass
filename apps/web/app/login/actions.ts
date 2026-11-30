'use server';
import { redirect } from 'next/navigation';
import { normalizePhoneIN } from '@wp/domain';
import { pinLogin, supabaseServer } from '@/lib/supabase-server';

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

  const supabase = await supabaseServer();
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) return { error: MESSAGES.error };
  const { data: profile } = await supabase.from('profiles').select('app_role').maybeSingle();
  if (!profile || !['admin', 'platform_admin'].includes(profile.app_role)) {
    await supabase.auth.signOut();
    return { error: 'This console is for center admins.' };
  }
  redirect('/console');
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  redirect('/login');
}
