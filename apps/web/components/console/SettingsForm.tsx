'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { errorCopy, POLL_INTERVAL_MAX_MS, POLL_INTERVAL_MIN_MS } from '@wp/domain';
import { savePlatformSettings, type SaveSettingsResult } from '@/app/console/actions';
import { FieldError, Modal, nextKey, primaryButtonClass, secondaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import type { PlatformSettings } from '@/lib/platform-settings';
import { DialogAlert, fixSummary } from './RecordSubscriptionDialog';

// Platform settings form + confirm dialog (08-A; spec API §3, §9 rulings 31–35; ux-08a.md §3a–§3c). Whole seconds in
// the fields (intervals ÷1000 shown, ×1000 sent; linger in s). The form keeps a local baseline (the values it treats as
// stored): it is the `expected` of the next send and the "Current: {v} s." of every help, replaced at once by `saved`
// (ok, noop included) or by `current` (settings_changed), never waiting for router.refresh(); a later props change
// replaces it only when its values differ. Idempotency (D-48 as 07 amended): the same key only after no answer (the
// action rejected, or `code:'error'`), a new key after any definite answer or once a value changed (`nextKey`). One
// send in flight (synchronous ref, ruling 33). A Next redirect rejection is rethrown. Nothing is logged.

type Field = 'staff' | 'tv' | 'linger';
const FIELD_ORDER: Field[] = ['staff', 'tv', 'linger'];
type Values = Record<Field, string>;

const LABEL: Record<Field, string> = { staff: 'Staff refresh', tv: 'TV refresh', linger: 'TV keeps served orders' };
const INTERVAL_ERROR = 'Enter a whole number from 1 to 30.';
const LINGER_ERROR = 'Enter a whole number from 0 to 600.';
const GENERIC = 'Something went wrong. Try again.';
const OFFLINE = 'Connect to the internet to save.';
const CHANGED = 'Another admin changed these settings. The current values are shown; review and save again.';
const OUT_OF_RANGE = 'A value is outside its allowed range. Check the numbers and try again.';

// Field ranges in seconds. `lib/platform-settings.ts` imports the server Supabase client, so a client component may take
// only its type; linger = its LINGER_MIN_S..LINGER_MAX_S (the platform_settings CHECK), re-checked by the action.
const INTERVAL_MIN_S = POLL_INTERVAL_MIN_MS / 1000;
const INTERVAL_MAX_S = POLL_INTERVAL_MAX_MS / 1000;
const LINGER_MIN_S = 0;
const LINGER_MAX_S = 600;

const toValues = (s: PlatformSettings): Values => ({
  staff: String(s.staffPollIntervalMs / 1000),
  tv: String(s.tvPollIntervalMs / 1000),
  linger: String(s.tvServedLingerS),
});

/** Seconds as shown for each field. */
const secondsOf = (s: PlatformSettings): Record<Field, number> => ({
  staff: s.staffPollIntervalMs / 1000,
  tv: s.tvPollIntervalMs / 1000,
  linger: s.tvServedLingerS,
});

const sameSettings = (a: PlatformSettings, b: PlatformSettings) =>
  a.staffPollIntervalMs === b.staffPollIntervalMs && a.tvPollIntervalMs === b.tvPollIntervalMs && a.tvServedLingerS === b.tvServedLingerS;

/** A whole number of digits only (no blank, sign, decimal or exponent), else NaN. */
function parseWhole(raw: string): number {
  const t = raw.trim();
  return /^\d{1,6}$/.test(t) ? Number(t) : NaN;
}

function help(field: Field, v: number): string {
  switch (field) {
    case 'staff':
      return `How often staff phones check for new orders. 1 to 30 seconds. Default 2. Current: ${v} s.`;
    case 'tv':
      return `How often TV boards check for changes. 1 to 30 seconds. Default 2. Current: ${v} s.`;
    case 'linger':
      return `How long a served order stays on the TV board. 0 to 600 seconds; 0 removes it as soon as it is served. Default 60. Current: ${v} s.`;
  }
}

/** Summary value: "{v} s", linger 0 → "0 s (not shown)"; the screen-reader form spells out the unit. */
function summaryValue(field: Field, v: number): { shown: string; spoken: string } {
  const hidden = field === 'linger' && v === 0;
  return {
    shown: hidden ? '0 s (not shown)' : `${v} s`,
    spoken: `${v} ${v === 1 ? 'second' : 'seconds'}${hidden ? ' (not shown)' : ''}`,
  };
}

const fieldClass =
  'h-12 w-[calc(6ch+1.5rem)] rounded-xl border border-line bg-paper px-3 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green aria-[invalid=true]:border-danger';

export function SettingsForm({ initial }: { initial: PlatformSettings }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [baseline, setBaseline] = useState<PlatformSettings>(initial);
  const [values, setValues] = useState<Values>(() => toValues(initial));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [nothing, setNothing] = useState(false);
  const [changedAlert, setChangedAlert] = useState(false);
  const [confirm, setConfirm] = useState<PlatformSettings | null>(null);
  const [alert, setAlert] = useState<{ text: string; reload: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const keyState = useRef({ key: crypto.randomUUID(), sent: null as string | null });
  const inFlight = useRef(false);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const inputs = useRef<Record<Field, HTMLInputElement | null>>({ staff: null, tv: null, linger: null });
  const titleRef = useRef<HTMLHeadingElement>(null);
  const changedRef = useRef<HTMLDivElement>(null);
  const focusChanged = useRef(false);

  // Props change from a refresh: replace baseline and fields only when the values differ from the baseline (API §3).
  const { staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS } = initial;
  useEffect(() => {
    const fromProps = { staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS };
    if (sameSettings(fromProps, baselineRef.current)) return;
    setBaseline(fromProps);
    setValues(toValues(fromProps));
    setErrors({});
  }, [staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS]);

  // The settings_changed alert takes focus once the dialog is gone (after Modal returned focus to its opener).
  useEffect(() => {
    if (!focusChanged.current || confirm !== null || !changedAlert) return;
    focusChanged.current = false;
    changedRef.current?.focus();
  }, [confirm, changedAlert]);

  const resetTo = (s: PlatformSettings) => {
    setBaseline(s);
    setValues(toValues(s));
    setErrors({});
  };

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    if (!online) return;
    setChangedAlert(false);
    setNothing(false);
    const staff = parseWhole(values.staff);
    const tv = parseWhole(values.tv);
    const linger = parseWhole(values.linger);
    const local: Partial<Record<Field, string>> = {};
    if (!(staff >= INTERVAL_MIN_S && staff <= INTERVAL_MAX_S)) local.staff = INTERVAL_ERROR;
    if (!(tv >= INTERVAL_MIN_S && tv <= INTERVAL_MAX_S)) local.tv = INTERVAL_ERROR;
    if (!(linger >= LINGER_MIN_S && linger <= LINGER_MAX_S)) local.linger = LINGER_ERROR;
    setErrors(local);
    const first = FIELD_ORDER.find((f) => local[f]);
    if (first) {
      inputs.current[first]?.focus();
      return;
    }
    const next: PlatformSettings = { staffPollIntervalMs: staff * 1000, tvPollIntervalMs: tv * 1000, tvServedLingerS: linger };
    if (sameSettings(next, baseline)) {
      setNothing(true);
      return;
    }
    setAlert(null);
    setConfirm(next);
  };

  const close = () => {
    setAlert(null);
    setConfirm(null);
  };

  const save = async () => {
    if (inFlight.current || !online || confirm === null) return;
    inFlight.current = true;
    const payload = { expected: baseline, next: confirm };
    setAlert(null);
    setBusy(true);
    let r: SaveSettingsResult;
    try {
      try {
        r = await savePlatformSettings({ idempotencyKey: nextKey(keyState.current, payload), ...payload });
      } catch (err) {
        // Access lost: the action redirects to /console/access-changed; Next's redirect must propagate. Anything else is
        // no answer: the same key is sent again while the values are unchanged.
        if (isRedirectError(err)) throw err;
        r = { ok: false, code: 'error' };
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    // D-48: any definite answer ends this key; only no answer (`error`) keeps it for the retry.
    if (r.ok || r.code !== 'error') keyState.current = { key: crypto.randomUUID(), sent: null };
    if (r.ok) {
      resetTo(r.saved);
      setConfirm(null);
      toast(r.noop ? 'No change: the settings already had these values.' : 'Settings saved. Phones and TVs pick them up within 10 minutes.');
      router.refresh();
      return;
    }
    if (r.code === 'settings_changed' && 'current' in r) {
      resetTo(r.current);
      setConfirm(null);
      setChangedAlert(true);
      focusChanged.current = true;
      return;
    }
    let text: string;
    switch (r.code) {
      case 'invalid_value':
        text = OUT_OF_RANGE;
        break;
      case 'forbidden':
      case 'rate_limited':
      case 'idempotency_conflict':
        text = errorCopy(r.code, { surface: 'console' });
        break;
      default:
        text = GENERIC;
    }
    setAlert({ text, reload: r.code === 'forbidden' });
  };

  const reload = () => {
    close();
    router.refresh();
  };

  const shown = secondsOf(baseline);
  const titleId = `${id}-title`;
  const sectionId = `${id}-section`;
  const summaryLine = fixSummary(FIELD_ORDER.filter((f) => errors[f]).length);
  const changedRows = confirm === null ? [] : FIELD_ORDER.filter((f) => secondsOf(confirm)[f] !== shown[f]);

  return (
    <div className="mt-8">
      <h2 id={sectionId} className="text-lg font-semibold">
        Refresh and display
      </h2>
      <form aria-labelledby={sectionId} onSubmit={review} noValidate className="mt-4 space-y-5">
        {FIELD_ORDER.map((f) => (
          <div key={f}>
            <label htmlFor={`${id}-${f}`} className="block text-sm font-medium">
              {LABEL[f]}
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                id={`${id}-${f}`}
                ref={(el) => {
                  inputs.current[f] = el;
                }}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={values[f]}
                aria-invalid={errors[f] ? true : undefined}
                aria-describedby={[`${id}-${f}-help`, errors[f] ? `${id}-${f}-error` : null].filter(Boolean).join(' ')}
                onChange={(e) => {
                  const v = e.target.value;
                  setValues((prev) => ({ ...prev, [f]: v }));
                }}
                className={fieldClass}
              />
              <span className="text-sm">seconds</span>
            </div>
            <p id={`${id}-${f}-help`} className="mt-1 text-xs text-muted">
              {help(f, shown[f])}
            </p>
            <FieldError id={`${id}-${f}-error`} text={errors[f]} />
          </div>
        ))}

        {changedAlert && (
          <div ref={changedRef} role="alert" tabIndex={-1} className="flex gap-1 text-sm font-medium text-danger focus:outline-none">
            <span aria-hidden="true">!</span>
            <span>{CHANGED}</span>
          </div>
        )}
        {summaryLine && (
          <p role="alert" className="text-sm font-medium text-danger">
            {summaryLine}
          </p>
        )}

        <div>
          <button type="submit" disabled={!online} className={primaryButtonClass}>
            Review changes
          </button>
          {!online && <p className="mt-1 text-sm">{OFFLINE}</p>}
          {nothing && (
            <p role="status" className="mt-1 text-sm">
              Nothing changed. Edit a value first.
            </p>
          )}
        </div>
      </form>

      {confirm !== null && (
        <Modal labelledBy={titleId} onClose={close} busy={busy} initialFocus={titleRef}>
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            className="text-xl font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
          >
            Save settings?
          </h2>
          <p className="mt-2 text-sm">These apply to every center. Phones and TVs pick up the change within 10 minutes.</p>
          <ul className="mt-3 space-y-1 rounded-xl bg-mint/40 p-3 text-sm">
            {changedRows.map((f) => {
              const from = summaryValue(f, shown[f]);
              const to = summaryValue(f, secondsOf(confirm)[f]);
              return (
                <li key={f}>
                  {`${LABEL[f]}: `}
                  <span aria-hidden="true">{`${from.shown} → ${to.shown}`}</span>
                  <span className="sr-only">{`from ${from.spoken} to ${to.spoken}`}</span>
                </li>
              );
            })}
          </ul>

          <DialogAlert id={`${id}-alert`} alert={alert} onReload={reload} />

          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" disabled={busy || !online} onClick={save} className={primaryButtonClass}>
              {busy ? 'Saving…' : 'Save settings'}
            </button>
            <button type="button" disabled={busy} onClick={close} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
          {!online && <p className="mt-2 text-sm">{OFFLINE}</p>}
        </Modal>
      )}
    </div>
  );
}
