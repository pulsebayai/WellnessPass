'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, isValidPin, maskPhoneIN, normalizePhoneIN, suggestPin, type ErrorCode, type ErrorCopyContext } from '@wp/domain';
import { addMember, addPerson, addPlatformAdmin, type ActionResult, type PlatformAdminActionResult } from '@/app/console/actions';
import { FieldError, inputClass, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { isValidPlatformAdminName, isValidPlatformAdminReason, platformAdminErrorCopy, PLATFORM_ADMINS_MAX } from '@/lib/platform-admins';
import { ConsentCheckbox } from './ConsentCheckbox';
import { OneTimePinPanel } from './OneTimePinPanel';

// Add a person (spec UX §4a; AC-33). The temporary PIN is suggested in the browser (suggestPin, owner R4), editable,
// sent once in the server-action body and shown once in OneTimePinPanel from client state; "Done" unmounts the
// dialog, so neither the PIN nor the typed phone stays in the DOM. Step 22: center admin (center detail); step 23
// adds the staff variant's page wiring. 03 A11: `role="member"` (spec UX §4) adds a membership at the dialog's center
// through addMember (D-30: that center, never the active-center cookie), with the consent box (O-7) and the
// already_member alert + "Open member" link.

type Role = 'staff' | 'center_admin' | 'member';
type Field = 'name' | 'phone' | 'pin' | 'consent';
type Errors = Partial<Record<Field, string>>;
const FIELD_ORDER: Field[] = ['name', 'phone', 'pin', 'consent'];
const FIELD_OF: Partial<Record<ErrorCode, Field>> = {
  invalid_name: 'name',
  invalid_phone: 'phone',
  weak_pin: 'pin',
  consent_required: 'consent',
};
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
        {role === 'center_admin' ? '+ Add center admin' : role === 'member' ? '+ Add member' : '+ Add staff'}
      </button>
      {open && <AddPersonDialog role={role} centerId={centerId} centerName={centerName} viewer={viewer} onClose={() => setOpen(false)} />}
    </>
  );
}

type Done = { name: string; maskedPhone: string; pin: string | null; membershipId: string | null };
type AddResult = ActionResult<{ existingAccount: boolean; membershipId?: string }>;

type CenterDialogProps = {
  role: Role;
  centerId: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  onClose: () => void;
};
/** 12 (ux §3): network-wide variant, no center. */
type PlatformDialogProps = { role: 'platform_admin'; onClose: () => void };

/** Center roles and members as before; `role="platform_admin"` opens the 12 variant (Reason, confirm step, no center). */
export function AddPersonDialog(props: CenterDialogProps | PlatformDialogProps) {
  if (props.role === 'platform_admin') return <PlatformAdminAddDialog onClose={props.onClose} />;
  return <CenterAddPersonDialog {...props} />;
}

function CenterAddPersonDialog({
  role,
  centerId,
  centerName,
  viewer,
  onClose,
}: CenterDialogProps) {
  const id = useId();
  const router = useRouter();
  const online = useOnline();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const toast = useToast();
  const member = role === 'member';
  const refs = {
    name: useRef<HTMLInputElement>(null),
    phone: useRef<HTMLInputElement>(null),
    pin: useRef<HTMLInputElement>(null),
    consent: useRef<HTMLInputElement>(null),
  };
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState(() => suggestPin());
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean; openHref?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  const title = role === 'center_admin' ? 'Add center admin' : member ? `Add member at ${centerName}` : `Add staff at ${centerName}`;
  const surface = member ? 'member' : 'person';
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
    if (displayName.length < 2 || displayName.length > 80) local.name = errorCopy('invalid_name', { surface });
    if (!normalized.ok) local.phone = errorCopy('invalid_phone', { surface });
    if (!isValidPin(pin)) local.pin = errorCopy('weak_pin', { surface });
    if (member && !consent) local.consent = errorCopy('consent_required', { surface });
    showErrors(local);
    if (!normalized.ok || Object.keys(local).length > 0) return;

    inFlight.current = true;
    setBusy(true);
    let r: AddResult;
    try {
      if (role === 'member') {
        const values = { centerId, displayName, phone: normalized.e164, tempPin: pin, consent: true };
        r = await addMember({ ...values, idempotencyKey: nextKey(keyState.current, values) });
      } else {
        const values = { role, centerId, displayName, phone: normalized.e164, tempPin: pin };
        r = await addPerson({ ...values, idempotencyKey: nextKey(keyState.current, values) });
      }
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      // Existing account: the typed name and PIN are discarded (they keep their own).
      setDone({
        name: displayName,
        maskedPhone: maskPhoneIN(normalized.e164),
        pin: r.existingAccount ? null : pin,
        membershipId: r.membershipId ?? null,
      });
      setName('');
      setPhone('');
      setPin('');
      setConsent(false);
      router.refresh();
      return;
    }
    const field = FIELD_OF[r.code];
    if (field && (field !== 'consent' || member)) {
      showErrors({ [field]: errorCopy(r.code, { surface }) });
      return;
    }
    showErrors({});
    if (member && r.code === 'already_member') {
      // Same center only (SQL); nothing was written. "Open member" needs the id from the error.
      setAlert({
        text: errorCopy('already_member', { surface, center: centerName }),
        reload: false,
        openHref: r.membershipId ? `/console/members/${r.membershipId}` : undefined,
      });
      return;
    }
    const ctx: ErrorCopyContext = member
      ? { surface, center: centerName, viewer }
      : { surface, center: centerName, viewer, currentRole: r.currentRole, requestedRole: role };
    // not_found here means the center (person not_found copy needs a person who had a role).
    const text = r.code === 'not_found' ? errorCopy('not_found', { surface: 'center' }) : errorCopy(ALERT_CODES.includes(r.code) ? r.code : 'error', ctx);
    setAlert({ text, reload: r.code === 'forbidden' });
  };

  if (done) {
    const finish = () => {
      if (member) {
        toast(done.pin ? `${done.name} added at ${centerName}.` : `${done.name} added at ${centerName}. They keep their current PIN.`);
      }
      onClose();
      // Focus to the new row's name link once the dialog has returned focus to its trigger (spec UX §2 Success).
      if (member && done.membershipId) {
        const target = done.membershipId;
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-membership-id="${target}"]`)?.focus());
      }
    };
    const memberNote = done.pin ? 'They sign in on the Wellness Pass Android app.' : `${done.name} is now a member at ${centerName}.`;
    return (
      <Modal labelledBy={titleId} onClose={finish}>
        <OneTimePinPanel
          titleId={titleId}
          heading={done.pin ? `${done.name} can now sign in.` : 'Existing Wellness Pass account, they keep their current PIN.'}
          maskedPhone={done.maskedPhone}
          pin={done.pin}
          note={member ? memberNote : undefined}
          secondary={member && done.membershipId ? { label: 'Open member', href: `/console/members/${done.membershipId}` } : undefined}
          onDone={finish}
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
          aria-describedby={describedBy('name', member ? `${id}-name-help` : undefined)}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
        {member && (
          <p id={`${id}-name-help`} className="mt-1 text-xs text-muted">
            Shown at {centerName}.
          </p>
        )}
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
          {member
            ? "Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire."
            : "Hand this over in person. They must change it at first sign-in. It doesn't expire."}
        </p>
        <FieldError id={`${id}-pin-error`} text={errors.pin} />

        {member && (
          <ConsentCheckbox
            id={`${id}-consent`}
            checked={consent}
            disabled={busy}
            error={errors.consent}
            inputRef={refs.consent}
            onChange={setConsent}
          />
        )}

        {alert && (
          <div role="alert" className="mt-3">
            <FieldError id={`${id}-alert`} text={alert.text} />
            {alert.openHref && (
              <a href={alert.openHref} className="mt-1 inline-block text-sm font-medium text-green underline">
                Open member
              </a>
            )}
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
            {busy ? 'Adding…' : member ? 'Add member' : 'Add'}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// 12 platform admins (ux §2a 4, §3): "+ Add platform admin" and the network-wide Add dialog (no center, Reason,
// confirm step, one-time PIN panel). `addPlatformAdmin` is referenced only in this branch (spec "Existing code
// affected": the center variants never touch it).

const PA_CAP_REASON = `You can have up to ${PLATFORM_ADMINS_MAX} platform admins. Remove one to add another.`;
const PA_OFFLINE_REASON = 'Connect to the internet to make changes.';
// Narrow widths at 200 % text (ux §2b): buttons grow in height and wrap instead of overflowing.
const PA_WRAP = '[overflow-wrap:anywhere]';
const paPrimary =
  'min-h-12 rounded-xl bg-green px-3 sm:px-5 font-semibold text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 disabled:opacity-50 [overflow-wrap:anywhere]';
const paSecondary =
  'min-h-12 rounded-xl border border-line px-3 sm:px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50 [overflow-wrap:anywhere]';
const PA_ADD_BASE =
  'min-h-12 w-full rounded-xl px-3 font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 sm:px-5 md:w-auto';
const PA_ADD_ENABLED = `${PA_ADD_BASE} bg-green text-paper ${PA_WRAP}`;
const PA_ADD_DISABLED = `${PA_ADD_BASE} cursor-not-allowed border border-line bg-line text-ink ${PA_WRAP}`;

/** ux §2a 4: disabled with a visible reason (cap, offline), stays focusable (`aria-disabled`), does nothing. */
export function AddPlatformAdminButton({ count }: { count: number }) {
  const id = useId();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const reason = count >= PLATFORM_ADMINS_MAX ? PA_CAP_REASON : !online ? PA_OFFLINE_REASON : null;
  const reasonId = `${id}-reason`;
  return (
    <div className="w-full md:w-auto">
      <button
        type="button"
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? reasonId : undefined}
        onClick={() => {
          if (!reason) setOpen(true);
        }}
        className={reason ? PA_ADD_DISABLED : PA_ADD_ENABLED}
      >
        + Add platform admin
      </button>
      {reason && (
        <p id={reasonId} className="mt-1 text-sm text-muted">
          {reason}
        </p>
      )}
      {open && <AddPersonDialog role="platform_admin" onClose={() => setOpen(false)} />}
    </div>
  );
}

type PaField = 'name' | 'phone' | 'pin' | 'reason';
const PA_FIELD_ORDER: PaField[] = ['name', 'phone', 'pin', 'reason'];
const PA_FIELD_OF: Partial<Record<string, PaField>> = {
  invalid_name: 'name',
  invalid_phone: 'phone',
  weak_pin: 'pin',
  reason_required: 'reason',
};
type PaDone = { name: string; maskedPhone: string; pin: string | null };
type PaAddResult = PlatformAdminActionResult<{ existingAccount: boolean; displayName: string }>;

function PhoneLine({ masked }: { masked: string }) {
  const last4 = masked.startsWith('+91') ? masked.slice(-4) : '';
  return (
    <p className="mt-2 text-sm text-muted">
      {last4 ? (
        <>
          <span aria-hidden="true" className="whitespace-nowrap">
            {masked}
          </span>
          <span className="sr-only">phone ending {last4.split('').join(' ')}</span>
        </>
      ) : (
        <span className="whitespace-nowrap">{masked}</span>
      )}
    </p>
  );
}

function PlatformAdminAddDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const router = useRouter();
  const online = useOnline();
  const toast = useToast();
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    phone: useRef<HTMLInputElement>(null),
    pin: useRef<HTMLInputElement>(null),
    reason: useRef<HTMLTextAreaElement>(null),
  };
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState(() => suggestPin());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Partial<Record<PaField, string>>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PaDone | null>(null);
  const titleId = `${id}-title`;

  const focusNext = useRef<PaField | 'confirm' | null>(null);

  const showErrors = (next: Partial<Record<PaField, string>>) => {
    setErrors(next);
    const count = PA_FIELD_ORDER.filter((f) => next[f]).length;
    setSummary(count > 0 ? `Fix ${count} field${count === 1 ? '' : 's'} to continue.` : null);
    focusNext.current = PA_FIELD_ORDER.find((f) => next[f]) ?? null;
  };

  // Focus the first invalid field (or the confirm title) once it is rendered and enabled.
  useEffect(() => {
    if (busy || !focusNext.current) return;
    if (focusNext.current === 'confirm') confirmRef.current?.focus();
    else refs[focusNext.current].current?.focus();
    focusNext.current = null;
  }, [errors, busy, step]);

  const toConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setAlert(null);
    const local: Partial<Record<PaField, string>> = {};
    if (!isValidPlatformAdminName(name)) local.name = platformAdminErrorCopy('invalid_name', {});
    if (!normalizePhoneIN(phone).ok) local.phone = platformAdminErrorCopy('invalid_phone', {});
    if (!isValidPin(pin)) local.pin = platformAdminErrorCopy('weak_pin', {});
    if (!isValidPlatformAdminReason(reason)) local.reason = platformAdminErrorCopy('reason_required', {});
    showErrors(local);
    if (Object.keys(local).length > 0) return;
    focusNext.current = 'confirm';
    setStep('confirm');
  };

  const back = () => {
    setAlert(null);
    focusNext.current = 'name';
    setStep('form');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current || !online) return;
    const normalized = normalizePhoneIN(phone);
    if (!normalized.ok) return;
    setAlert(null);
    const values = { displayName: name.trim(), phone: normalized.e164, tempPin: pin, reason: reason.trim() };
    inFlight.current = true;
    setBusy(true);
    let r: PaAddResult;
    try {
      r = await addPlatformAdmin({ ...values, idempotencyKey: nextKey(keyState.current, values) });
    } catch (e) {
      // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate.
      if (isRedirectError(e)) throw e;
      r = { ok: false, code: 'error' };
    }
    inFlight.current = false;
    setBusy(false);
    if (r.ok) {
      setDone({ name: r.displayName, maskedPhone: maskPhoneIN(normalized.e164), pin: r.existingAccount ? null : pin });
      setName('');
      setPhone('');
      setPin('');
      setReason('');
      router.refresh();
      return;
    }
    const field = PA_FIELD_OF[r.code];
    if (field) {
      setStep('form');
      showErrors({ [field]: platformAdminErrorCopy(r.code, {}) });
      return;
    }
    switch (r.code) {
      case 'already_platform_admin':
        router.refresh();
        setAlert({ text: platformAdminErrorCopy(r.code, {}), reload: false });
        return;
      case 'platform_admin_cap':
      case 'forbidden':
        setAlert({ text: platformAdminErrorCopy(r.code, {}), reload: true });
        return;
      case 'account_conflict':
      case 'rate_limited':
      case 'idempotency_conflict':
        setAlert({ text: platformAdminErrorCopy(r.code, {}), reload: false });
        return;
      default:
        setAlert({ text: platformAdminErrorCopy('error', {}), reload: false });
    }
  };

  const finish = () => {
    if (done) toast(`${done.name} added as a platform admin.`);
    onClose();
  };

  const describedBy = (f: PaField, help?: string) =>
    [help ?? null, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ') || undefined;

  let body: React.ReactNode;
  if (done) {
    body = (
      <OneTimePinPanel
        titleId={titleId}
        heading={done.pin ? `${done.name} is now a platform admin.` : `${done.name} is now a platform admin. They keep their current PIN.`}
        maskedPhone={done.maskedPhone}
        pin={done.pin}
        note={done.pin ? 'They sign in to the console with this phone and PIN.' : 'They sign in to the console with their usual phone and PIN.'}
        onDone={finish}
      />
    );
  } else if (step === 'confirm') {
    const normalized = normalizePhoneIN(phone);
    body = (
      <form onSubmit={submit} noValidate className={PA_WRAP}>
        <h2 id={titleId} ref={confirmRef} tabIndex={-1} className="text-xl font-semibold focus:outline-none">
          {`Make ${name.trim()} a platform admin?`}
        </h2>
        {normalized.ok && <PhoneLine masked={maskPhoneIN(normalized.e164)} />}
        <p className="mt-2 text-sm">
          They can then create and change centers, assign center admins, reset PINs and change network settings, at every
          center. If this phone already has a Wellness Pass account, they keep their name and PIN. This is recorded in the
          audit log.
        </p>
        <p className="mt-2 text-sm text-muted">{`Reason: ${reason.trim()}`}</p>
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
                className="mt-1 text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
              >
                Reload
              </button>
            )}
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !online} className={paPrimary}>
            {busy ? 'Adding…' : 'Make platform admin'}
          </button>
          <button type="button" disabled={busy} onClick={back} className={paSecondary}>
            Back
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={paSecondary}>
            Cancel
          </button>
        </div>
      </form>
    );
  } else {
    body = (
      <form onSubmit={toConfirm} noValidate className={PA_WRAP}>
        <h2 id={titleId} className="text-xl font-semibold">
          Add platform admin
        </h2>
        {summary && (
          <p role="alert" className="mt-2 text-sm font-medium text-danger">
            {summary}
          </p>
        )}
        <p className="mt-2 text-sm">They will be able to manage every center. Check their phone in person before you add them.</p>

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
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy('name', `${id}-name-help`)}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
        <p id={`${id}-name-help`} className="mt-1 text-xs text-muted">
          Used only if this phone is new to Wellness Pass. An existing account keeps its name.
        </p>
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
            aria-invalid={errors.phone ? true : undefined}
            aria-describedby={describedBy('phone')}
            onChange={(e) => setPhone(e.target.value)}
            className={`${inputClass} min-w-0`}
          />
        </div>
        <FieldError id={`${id}-phone-error`} text={errors.phone} />

        <label htmlFor={`${id}-pin`} className="mt-4 block text-sm font-medium">
          Temporary PIN
        </label>
        <div className="flex flex-wrap items-center gap-x-3">
          <input
            id={`${id}-pin`}
            ref={refs.pin}
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="off"
            spellCheck={false}
            value={pin}
            aria-invalid={errors.pin ? true : undefined}
            aria-describedby={describedBy('pin', `${id}-pin-help`)}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            className={`${inputClass} min-w-0 flex-1 basis-40 font-mono tracking-widest`}
          />
          <button
            type="button"
            onClick={() => setPin(suggestPin())}
            className="mt-1 text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
          >
            New suggestion
          </button>
        </div>
        <p id={`${id}-pin-help`} className="mt-1 text-xs text-muted">
          Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It
          doesn&apos;t expire.
        </p>
        <FieldError id={`${id}-pin-error`} text={errors.pin} />

        <label htmlFor={`${id}-reason`} className="mt-4 block text-sm font-medium">
          Reason
        </label>
        <textarea
          id={`${id}-reason`}
          ref={refs.reason}
          name="reason"
          rows={3}
          maxLength={200}
          value={reason}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={describedBy('reason')}
          onChange={(e) => setReason(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
        <FieldError id={`${id}-reason-error`} text={errors.reason} />

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" className={paPrimary}>
            Continue
          </button>
          <button type="button" onClick={onClose} className={paSecondary}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <Modal labelledBy={titleId} onClose={done ? finish : onClose} busy={busy} initialFocus={refs.name}>
      {body}
    </Modal>
  );
}
