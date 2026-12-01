import { LoginForm } from './login-form';

// Fixed token only (AC-24): the query value is never echoed into the page.
const ACCESS_CHANGED = 'access_changed';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  const { notice } = await searchParams;
  const accessChanged = notice === ACCESS_CHANGED;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-3xl bg-paper p-8 shadow-[0_18px_50px_#173b3210]">
        <p className="text-sm font-semibold uppercase tracking-widest text-green">Wellness Pass</p>
        <h1 className="mb-6 mt-1 text-2xl font-semibold">Center console</h1>
        {accessChanged && (
          <p role="status" className="mb-4 rounded-lg bg-lime px-3 py-2 text-sm">
            Your access changed. Please sign in again.
          </p>
        )}
        <LoginForm />
      </div>
    </main>
  );
}
