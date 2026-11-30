import { LoginForm } from './login-form';

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-3xl bg-paper p-8 shadow-[0_18px_50px_#173b3210]">
        <p className="text-sm font-semibold uppercase tracking-widest text-green">Wellness Pass</p>
        <h1 className="mb-6 mt-1 text-2xl font-semibold">Center console</h1>
        <LoginForm />
      </div>
    </main>
  );
}
