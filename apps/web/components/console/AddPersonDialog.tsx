'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidPin, maskPhoneIN, normalizePhoneIN, suggestPin, type ErrorCode, type ErrorCopyContext } from '@wp/domain';
import { addPerson } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { OneTimePinPanel } from './OneTimePinPanel';

// Add a person (spec UX §4a; AC-33). The temporary PIN is suggested in the browser (suggestPin, owner R4), editable,
// sent once in the server-action body and shown once in OneTimePinPanel from client state; "Done" unmounts the
// dialog, so neither the PIN nor the typed phone stays in the DOM. Step 22: center admin (center detail); step 23
// adds the staff variant's page wiring.

type Role = 'staff' | 'center_admin';
type Field = 'name' | 'phone' | 'pin';
type Errors = Partial<Record<Field, string>>;
const FIELD_ORDER: Field[] = ['name', 'phone', 'pin'];
const FIELD_OF: Partial<Record<ErrorCode, Field>> = { invalid_name: 'name', invalid_phone: 'phone', weak_pin: 'pin' };
const ALERT_CODES: ErrorCode[] = [
  'forbidden',
  'invalid_role',
  'center_inactive',
  'already_assigned',
  'idempotency_conflict',
  'account_conflict',
  'rate_limited',
  'invalid_request',
];

export function AddPersonButton({
  role,
  centerId,
  centerName,
  viewer,
}: {
  role: Role;
  centerId: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
}) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" disabled={!online} onClick={() => setOpen(true)} className={primaryButtonClass}>
        {role === 'center_admin' ? '+ Add center admin' : '+ Add staff'}
      </button>
      {open && <AddPersonDialog role={role} centerId={centerId} centerName={centerName} viewer={viewer} onClose={() => setOpen(false)} />}
    </>
  );
}

type Done = { name: string; maskedPhone: string; pin: string | null };

export function AddPersonDialog({
  role,
  centerId,
  centerName,
  viewer,
  onClose,
}: {
  role: Role;
  centerId: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const refs = { name: useRef<HTMLInputElement>(null), phone: useRef<HTMLInputElement>(null), pin: useRef<HTMLInputElement>(null) };
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState(() => suggestPin());
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  const title = role === 'center_admin' ? 'Add center admin' : `Add staff at ${centerName}`;
  const titleId = `${id}-title`;

  const focusNext = useRef<Field | null>(null);

  const showErrors = (next: Errors) => {
    setErrors(next);
    const count = FIELD_ORDER.filter((f) => next[f]).length;
    setSummary(count > 0 ? `Fix ${count} field${count === 1 ? '' : 's'} to continue.` : null);
    focusNext.current = FIELD_ORDER.find((f) => next[f]) ?? null;
  };

  // Focus the first invalid field once it is rendered enabled again (fields are disabled while a request is out).
  useEffect(() => {
    if (busy || !focusNext.current) return;
    refs[focusNext.current].current?.focus();
    focusNext.current = null;
  }, [errors, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    setAlert(null);
    const displayName = name.trim();
    const normalized = normalizePhoneIN(phone);
    const local: Errors = {};
    if (displayName.length < 2 || displayName.length > 80) local.name = errorCopy('invalid_name', { surface: 'person' });
    if (!normalized.ok) local.phone = errorCopy('invalid_phone', { surface: 'person' });
    if (!isValidPin(pin)) local.pin = errorCopy('weak_pin', { surface: 'person' });
    showErrors(local);
    if (!normalized.ok || Object.keys(local).length > 0) return;

    const values = { role, centerId, displayName, phone: normalized.e164, tempPin: pin };
    inFlight.current = true;
    setBusy(true);
    let r: Awaited<ReturnType<typeof addPerson>>;
    try {
      r = await addPerson({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      // Existing account: the typed name and PIN are discarded (they keep their own).
      setDone({ name: displayName, maskedPhone: maskPhoneIN(normalized.e164), pin: r.existingAccount ? null : pin });
      setName('');
      setPhone('');
      setPin('');
      router.refresh();
      return;
    }
    const field = FIELD_OF[r.code];
    if (field) {
      showErrors({ [field]: errorCopy(r.code, { surface: 'person' }) });
      return;
    }
    showErrors({});
    const ctx: ErrorCopyContext = { surface: 'person', center: centerName, viewer, currentRole: r.currentRole, requestedRole: role };
    // not_found here means the center (person not_found copy needs a person who had a role).
    const text = r.code === 'not_found' ? errorCopy('not_found', { surface: 'center' }) : errorCopy(ALERT_CODES.includes(r.code) ? r.code : 'error', ctx);
    setAlert({ text, reload: r.code === 'forbidden' });
  };

  if (done) {
    return (
      <Modal labelledBy={titleId} onClose={onClose}>
        <OneTimePinPanel
          titleId={titleId}
          heading={done.pin ? `${done.name} can now sign in.` : 'Existing Wellness Pass account, they keep their current PIN.'}
          maskedPhone={done.maskedPhone}
          pin={done.pin}
          onDone={onClose}
        />
      </Modal>
    );
  }

  const describedBy = (f: Field, help?: string) =>
    [help ?? null, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ') || undefined;

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={refs.name}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          {title}
        </h2>
        {summary && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {summary}
          </p>
        )}

        <label htmlFor={`${id}-name`} className="mt-4 block text-sm font-medium">
          Full name
        </label>
        <input
          id={`${id}-name`}
          ref={refs.name}
          type="text"
          maxLength={80}
          autoComplete="off"
          value={name}
          disabled={busy}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy('name')}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
        <FieldError id={`${id}-name-error`} text={errors.name} />

        <label htmlFor={`${id}-phone`} className="mt-4 block text-sm font-medium">
          Phone
        </label>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="mt-1 text-base text-muted">
            +91
          </span>
          <input
            id={`${id}-phone`}
            ref={refs.phone}
            type="tel"
            inputMode="numeric"
            maxLength={14}
            autoComplete="off"
            value={phone}
            disabled={busy}
            aria-invalid={errors.phone ? true : undefined}
            aria-describedby={describedBy('phone')}
            onChange={(e) => setPhone(e.target.value)}
            className={inputClass}
          />
        </div>
        <FieldError id={`${id}-phone-error`} text={errors.phone} />

        <label htmlFor={`${id}-pin`} className="mt-4 block text-sm font-medium">
          Temporary PIN
        </label>
        <div className="flex items-center gap-3">
          <input
            id={`${id}-pin`}
            ref={refs.pin}
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="off"
            spellCheck={false}
            value={pin}
            disabled={busy}
            aria-invalid={errors.pin ? true : undefined}
            aria-describedby={describedBy('pin', `${id}-pin-help`)}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            className={`${inputClass} font-mono tracking-widest`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => setPin(suggestPin())}
            className="mt-1 whitespace-nowrap text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
          >
            New suggestion
          </button>
        </div>
        <p id={`${id}-pin-help`} className="mt-1 text-xs text-muted">
          Hand this over in person. They must change it at first sign-in. It doesn&apos;t expire.
        </p>
        <FieldError id={`${id}-pin-error`} text={errors.pin} />

        {alert && (
          <div role="alert" className="mt-3">
            <FieldError id={`${id}-alert`} text={alert.text} />
            {alert.reload && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  router.refresh();
                }}
                className="mt-1 text-sm font-medium text-green underline"
              >
                Reload
              </button>
            )}
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Adding…' : 'Add'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
