'use client';
import { useActionState, useEffect, useState } from 'react';
import { signIn, type LoginState } from './actions';

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, {});
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  useEffect(() => { if (state.error) setPin(''); }, [state]);
  const ready = phone.replace(/\D/g, '').length >= 10 && /^\d{6}$/.test(pin);

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {!online && <p role="status" className="rounded-lg bg-lime px-3 py-2 text-sm">No connection</p>}
      <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="phone">
        Phone number
        <span className="flex items-center rounded-xl border border-line bg-paper focus-within:ring-2 focus-within:ring-green">
          <span className="px-3 text-muted" aria-hidden="true">+91</span>
          <input id="phone" name="phone" inputMode="numeric" autoComplete="tel-national" required
            className="h-12 flex-1 rounded-r-xl bg-transparent pr-3 text-base outline-none"
            value={phone} onChange={(e) => setPhone(e.target.value)} disabled={pending} />
        </span>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="pin">
        PIN
        <input id="pin" name="pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} required
          aria-describedby={state.error ? 'login-error' : undefined}
          className="h-12 rounded-xl border border-line bg-paper px-3 text-base tracking-[0.5em] outline-none focus:ring-2 focus:ring-green"
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} disabled={pending} />
      </label>
      {state.error && <p id="login-error" role="alert" className="text-sm font-medium text-danger">{state.error}</p>}
      <button type="submit" disabled={!ready || pending || !online}
        className="h-12 rounded-xl bg-green font-semibold text-paper disabled:opacity-50">
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
