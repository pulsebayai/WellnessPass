'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidCenterSlug, slugify, type ErrorCode } from '@wp/domain';
import { createCenter } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';

// New center (spec UX §3b, platform admin). Identifier suggested by slugify(name) while typing until the admin edits
// it; client checks first (nothing sent on a client error), then server codes (§10) under their fields.

const TIMEZONES = [{ value: 'Asia/Kolkata', label: 'Asia/Kolkata (India)' }] as const;

type Field = 'name' | 'location' | 'slug' | 'timezone';
type Errors = Partial<Record<Field, string>>;
const FIELD_ORDER: Field[] = ['name', 'location', 'slug', 'timezone'];

const FIELD_OF: Partial<Record<ErrorCode, Field>> = {
  invalid_name: 'name',
  name_taken: 'name',
  invalid_slug: 'slug',
  slug_taken: 'slug',
  invalid_timezone: 'timezone',
};

/** "+ New center" and its dialog. */
export function NewCenterButton() {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" disabled={!online} onClick={() => setOpen(true)} className={primaryButtonClass}>
        + New center
      </button>
      {open && <NewCenterDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function NewCenterDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    location: useRef<HTMLInputElement>(null),
    slug: useRef<HTMLInputElement>(null),
    timezone: useRef<HTMLSelectElement>(null),
  };
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [timezone, setTimezone] = useState<string>(TIMEZONES[0].value);
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim();
    const local: Errors = {};
    if (trimmedName.length < 2 || trimmedName.length > 80) local.name = errorCopy('invalid_name', { surface: 'center' });
    if (!isValidCenterSlug(trimmedSlug)) local.slug = errorCopy('invalid_slug', { surface: 'center', slug: trimmedSlug });
    if (!TIMEZONES.some((t) => t.value === timezone)) local.timezone = errorCopy('invalid_timezone', { surface: 'center' });
    showErrors(local);
    if (Object.keys(local).length > 0) return;

    const values = { name: trimmedName, slug: trimmedSlug, location: location.trim(), timezone };
    inFlight.current = true;
    setBusy(true);
    let r: Awaited<ReturnType<typeof createCenter>>;
    try {
      r = await createCenter({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      toast(`${trimmedName} created.`);
      router.refresh();
      onClose();
      return;
    }
    const field = FIELD_OF[r.code];
    if (field) {
      showErrors({ [field]: errorCopy(r.code, { surface: 'center', slug: trimmedSlug }) });
      return;
    }
    showErrors({});
    const known: ErrorCode[] = ['forbidden', 'rate_limited', 'idempotency_conflict', 'invalid_request'];
    setAlert(errorCopy(known.includes(r.code) ? r.code : 'error', { surface: 'center' }));
  };

  const titleId = `${id}-title`;
  const fieldProps = (f: Field) => ({
    id: `${id}-${f}`,
    'aria-invalid': errors[f] ? true : undefined,
    'aria-describedby': [f === 'slug' ? `${id}-slug-help` : null, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ') || undefined,
    disabled: busy,
  });

  return (
    <Modal labelledBy={titleId} onClose={onClose} busy={busy} initialFocus={refs.name}>
      <form onSubmit={submit} noValidate>
        <h2 id={titleId} className="text-xl font-semibold">
          New center
        </h2>
        {summary && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {summary}
          </p>
        )}

        <label htmlFor={`${id}-name`} className="mt-4 block text-sm font-medium">
          Name
        </label>
        <input
          {...fieldProps('name')}
          ref={refs.name}
          type="text"
          maxLength={80}
          autoComplete="off"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(slugify(e.target.value));
          }}
          className={inputClass}
        />
        <FieldError id={`${id}-name-error`} text={errors.name} />

        <label htmlFor={`${id}-location`} className="mt-4 block text-sm font-medium">
          Location
        </label>
        <input
          {...fieldProps('location')}
          ref={refs.location}
          type="text"
          maxLength={200}
          autoComplete="off"
          placeholder="Pondicherry, Lawspet"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          className={inputClass}
        />
        <p className="mt-1 text-xs text-muted">Optional.</p>
        <FieldError id={`${id}-location-error`} text={errors.location} />

        <label htmlFor={`${id}-slug`} className="mt-4 block text-sm font-medium">
          Identifier
        </label>
        <input
          {...fieldProps('slug')}
          ref={refs.slug}
          type="text"
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
          value={slug}
          onChange={(e) => {
            setSlug(e.target.value);
            setSlugEdited(true);
          }}
          className={`${inputClass} font-mono`}
        />
        <p id={`${id}-slug-help`} className="mt-1 text-xs text-muted">
          Used in the center QR and TV link. Can&apos;t be changed later.
        </p>
        <FieldError id={`${id}-slug-error`} text={errors.slug} />

        <label htmlFor={`${id}-timezone`} className="mt-4 block text-sm font-medium">
          Timezone
        </label>
        <select {...fieldProps('timezone')} ref={refs.timezone} value={timezone} onChange={(e) => setTimezone(e.target.value)} className={inputClass}>
          {TIMEZONES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <FieldError id={`${id}-timezone-error`} text={errors.timezone} />

        {alert && (
          <div role="alert" className="mt-3">
            <FieldError id={`${id}-alert`} text={alert} />
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={primaryButtonClass}>
            {busy ? 'Creating…' : 'Create center'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
