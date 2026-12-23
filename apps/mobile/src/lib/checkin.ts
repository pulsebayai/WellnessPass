// Member check-in client (04). `onScanned` is the single scan entry point shared by the camera scanner (B4) and the
// E2E-only route `app/e2e-scan` (B3a); its real behaviour (parse the center QR, navigate to Confirm center) is B4.
// `createCheckInAttempt` is one order attempt on the Order screen (B3; D-48, AC-24, UX §6).
import { FunctionRegion, FunctionsHttpError } from '@supabase/supabase-js';
import { uuid } from 'expo';
import { CHECKIN_TIMEOUT_MS, type ErrorCode } from '@wp/domain';
import { supabase, type CheckInOk, type CheckInRefusal } from './supabase';

/** The open scanner's decision for one scanned text (ScannerScreen registers it while mounted). */
export type ScanSink = (text: string) => void;

/** Registered scanners, newest last; the newest one receives scans (a second scanner may open from Confirm). */
const scanSinks: Array<{ sink: ScanSink }> = [];
let pendingScan: string | null = null;

/**
 * Called by the open ScannerScreen; returns the unregister function. The newest registered scanner receives scans;
 * its unregister removes only its own entry, so the previous scanner receives scans again. A text that arrived while
 * no scanner was open (E2E-variant bundles only) is handed to it once, then dropped.
 */
export function registerScanner(sink: ScanSink): () => void {
  const entry = { sink };
  scanSinks.push(entry);
  if (pendingScan !== null) {
    const text = pendingScan;
    pendingScan = null;
    sink(text);
  }
  return () => {
    const i = scanSinks.indexOf(entry);
    if (i !== -1) scanSinks.splice(i, 1);
  };
}

/** Drops a text waiting for a scanner (the scan route was left before a scanner opened). */
export function clearPendingScan(): void {
  pendingScan = null;
}

/**
 * Single entry for a scanned code: the camera's decoded text, or the already-decoded `url` param of the
 * E2E-only route. Callers pass the text unchanged. With a scanner open, the newest one decides (UX §3: parse with
 * `parseCenterQr`, no request). With none open: only in E2E-variant bundles (`EXPO_PUBLIC_WP_SCAN_HOOK=1`, D-50; the
 * E2E route opened from the wallet) the text waits for the scanner and the route is replaced by `/scan`, so the
 * non-visual E2E route never stays on the stack and the text gets exactly the camera's handling; every other bundle
 * does nothing (nothing held, no navigation). The text is never logged.
 */
export function onScanned(text: string): void {
  const newest = scanSinks[scanSinks.length - 1];
  if (newest) {
    newest.sink(text);
    return;
  }
  // Read here (not at module level) so Expo inlines it per bundle and member bundles drop this branch.
  if (process.env.EXPO_PUBLIC_WP_SCAN_HOOK !== '1') return;
  pendingScan = text;
  // Required lazily (no dynamic import: jest-expo cannot run `import()`), so this module loads without a router.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { router } = require('expo-router') as typeof import('expo-router');
  router.replace('/scan');
}

/** The member's order as the Order screen sends it (`teaFlavorId` null with Surprise me). */
export type CheckInPayload = {
  centerSlug: string;
  teaFlavorId: string | null;
  surprise: boolean;
  temperatureId: string;
  shakeId: string;
  /** 10 (D-68, AC-21): the chosen ice item, or null when the centre offers none; the screens always send it. */
  iceId?: string | null;
  scanToSubmitMs?: number;
};

/**
 * Outcome of one submit/retry. Never a rejection:
 * - `accepted`: 200 body (also an idempotent replay);
 * - `refused`: any other definite answer (4xx, or a 2xx without an accepted body) with the server's body;
 * - `no_answer`: network error, no reply within CHECKIN_TIMEOUT_MS, or 5xx: `retry()` resends the same key + payload;
 * - `idle`: `retry()` with nothing to retry (no attempt, or the last one got a definite answer); nothing was sent.
 */
export type CheckInResult =
  | { kind: 'accepted'; body: CheckInOk }
  | { kind: 'refused'; status: number; body: CheckInRefusal }
  | { kind: 'no_answer' }
  | { kind: 'idle' };

export type CheckInAttempt = {
  /** Sends the order. Makes the idempotency key on the first submit; while a key is frozen (after no answer) the
   *  frozen key + payload are resent unchanged (call `reset()` first to send a changed order). */
  submit(payload: CheckInPayload): Promise<CheckInResult>;
  /** "Try again" after no answer: same key, same payload. */
  retry(): Promise<CheckInResult>;
  /** "Change order": drops the key; the next submit makes a new one. */
  reset(): void;
};

/** Request body exactly as sent: every request key explicit (the server hashes the body as sent, D-48). */
type CheckInBody = {
  idempotencyKey: string;
  centerSlug: string;
  teaFlavorId: string | null;
  surprise: boolean;
  temperatureId: string;
  shakeId: string;
  iceId?: string | null;
  scanToSubmitMs?: number;
};

type Frozen = { readonly body: Readonly<CheckInBody> };

const NO_ANSWER: CheckInResult = { kind: 'no_answer' };
const IDLE: CheckInResult = { kind: 'idle' };

function buildBody(key: string, p: CheckInPayload): Readonly<CheckInBody> {
  const body: CheckInBody = {
    idempotencyKey: key,
    centerSlug: p.centerSlug,
    teaFlavorId: p.teaFlavorId ?? null,
    surprise: p.surprise,
    temperatureId: p.temperatureId,
    shakeId: p.shakeId,
  };
  if (p.iceId !== undefined) body.iceId = p.iceId;
  if (typeof p.scanToSubmitMs === 'number') body.scanToSubmitMs = p.scanToSubmitMs;
  return Object.freeze(body);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function fallbackCode(status: number): ErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  return 'error';
}

function refusal(status: number, raw: unknown): CheckInResult {
  const body: CheckInRefusal =
    isObject(raw) && raw.ok === false && typeof raw.code === 'string'
      ? (raw as CheckInRefusal)
      : { ok: false, code: fallbackCode(status) };
  return { kind: 'refused', status, body };
}

function isHttpError(error: unknown): error is FunctionsHttpError {
  return (
    error instanceof FunctionsHttpError ||
    (isObject(error) && error.name === 'FunctionsHttpError' && isObject(error.context))
  );
}

async function classify(data: unknown, error: unknown): Promise<CheckInResult> {
  if (!error) {
    if (isObject(data) && data.ok === true && typeof data.tokenNo === 'number') {
      return { kind: 'accepted', body: data as CheckInOk };
    }
    return refusal(200, data);
  }
  if (isHttpError(error)) {
    const response = error.context as Response;
    const status = typeof response?.status === 'number' ? response.status : 0;
    if (status === 0 || status >= 500) return NO_ANSWER;
    let raw: unknown = null;
    try {
      raw = await response.json();
    } catch {
      raw = null;
    }
    return refusal(status, raw);
  }
  // FunctionsFetchError (network, abort), FunctionsRelayError or anything unknown: no answer from our function.
  return NO_ANSWER;
}

/** One request; settles as no answer after CHECKIN_TIMEOUT_MS. Never rejects. */
async function invokeOnce(body: Readonly<CheckInBody>): Promise<CheckInResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CheckInResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(NO_ANSWER);
    }, CHECKIN_TIMEOUT_MS);
  });
  const call = (async (): Promise<CheckInResult> => {
    try {
      const { data, error } = await supabase.functions.invoke('member-checkin', {
        body: { ...body },
        method: 'POST',
        region: FunctionRegion.ApSouth1,
        signal: controller.signal,
      });
      return await classify(data, error);
    } catch {
      return NO_ANSWER;
    }
  })();
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** One order attempt (D-48): key on first submit, same key after no answer, new key after a definite answer. */
export function createCheckInAttempt(): CheckInAttempt {
  let frozen: Frozen | null = null;
  let inFlight: Promise<CheckInResult> | null = null;

  const send = (attempt: Frozen): Promise<CheckInResult> => {
    const request = invokeOnce(attempt.body)
      .then((result) => {
        // A definite answer ends this key; a no-answer keeps it (unless reset() dropped it meanwhile).
        if (result.kind !== 'no_answer' && frozen === attempt) frozen = null;
        return result;
      })
      .catch(() => NO_ANSWER)
      .finally(() => {
        inFlight = null;
      });
    inFlight = request;
    return request;
  };

  return {
    submit(payload) {
      if (inFlight) return inFlight;
      if (!frozen) frozen = { body: buildBody(uuid.v4(), payload) };
      return send(frozen);
    },
    retry() {
      if (inFlight) return inFlight;
      if (!frozen) return Promise.resolve(IDLE);
      return send(frozen);
    },
    reset() {
      frozen = null;
    },
  };
}
