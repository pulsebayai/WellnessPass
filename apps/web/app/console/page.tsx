import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase-server';
import { signOut } from '../login/actions';

const NAV = ['Members', 'Credits', 'Queue', 'Settings'];

export default async function ConsolePage() {
  const supabase = await supabaseServer();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: profile } = await supabase.from('profiles').select('display_name, app_role').eq('id', user.id).maybeSingle();
  if (!profile || !['admin', 'platform_admin'].includes(profile.app_role)) redirect('/login');

  return (
    <div className="flex min-h-screen">
      <nav aria-label="Console" className="w-56 border-r border-line bg-paper p-4">
        <p className="mb-6 text-sm font-semibold uppercase tracking-widest text-green">Wellness Pass</p>
        <ul className="flex flex-col gap-1">
          {NAV.map((n) => (
            <li key={n}><span aria-disabled="true" className="block rounded-lg px-3 py-2 text-muted">{n} · soon</span></li>
          ))}
        </ul>
      </nav>
      <main className="flex-1 p-8">
        <header className="mb-8 flex items-center justify-between">
          <h1 className="text-2xl font-semibold">Console</h1>
          <form action={signOut}><button className="rounded-lg border border-line px-3 py-2">Sign out</button></form>
        </header>
        <section className="rounded-2xl border border-dashed border-line bg-paper p-10 text-center">
          <p className="font-medium">Nothing here yet</p>
          <p className="text-sm text-muted">Signed in as {profile.display_name}. Members, credits and queues arrive in the next features.</p>
        </section>
      </main>
    </div>
  );
}
