// Staff queue data layer (05 B2; spec API "Reads (RLS)", "Polling contract", `queue-action`; D-53, D-56, D-57).
// Every read goes through the shared `supabase` client (global fetch = timedFetch, D-53). `invokeQueueAction` is
// action-agnostic: it forwards the body it is given and never builds one (WB1 safety condition).
import { FunctionRegion, FunctionsHttpError } from '@supabase/supabase-js';
import {
  QUEUE_ACTION_TIMEOUT_MS,
  STAFF_QUEUE_COLUMNS,
  normalizePollInterval,
  type ErrorCode,
  type QueueRequest,
} from '@wp/domain';
import { supabase, type StaffQueueRow } from './supabase';

/** Rows per Not served page (`range(offset, offset + 49)`). */
export const UNSERVED_PAGE_SIZE = 50;

/** Active visits of the current service day at one center (the app sorts; no other filter). Rejects on error. */
export async function fetchStaffQueue(centerId: string): Promise<StaffQueueRow[]> {
  const { data, error } = await supabase
    .from('staff_queue')
    .select(STAFF_QUEUE_COLUMNS.join(','))
    .eq('center_id', centerId)
    .eq('visit_status', 'active');
  if (error) throw error;
  return (data ?? []) as unknown as StaffQueueRow[];
}

/** One page of the center's Not served list (cancelled visits of the last 7 service days), newest first. */
export async function fetchUnservedVisits(centerId: string, offset: number): Promise<StaffQueueRow[]> {
  const { data, error } = await supabase
    .from('staff_unserved_visits')
    .select('*')
    .eq('center_id', centerId)
    .order('service_day', { ascending: false })
    .order('token_no', { ascending: false })
    .range(offset, offset + UNSERVED_PAGE_SIZE - 1);
  if (error) throw error;
  return (data ?? []) as unknown as StaffQueueRow[];
}

/** The platform staff poll interval (D-59): 1000–30000 ms, anything else (or no readable row) → 2000. */
export async function fetchPollSettings(): Promise<number> {
  const { data, error } = await supabase.from('platform_settings').select('staff_poll_interval_ms').maybeSingle();
  if (error) throw error;
  return normalizePollInterval((data as { staff_poll_interval_ms?: unknown } | null)?.staff_poll_interval_ms);
}

/** Server refusal body (spec API error table); extra fields (currentState, tokenNo, …) pass through. */
export type QueueRefusalBody = { ok: false; code: ErrorCode | string } & Record<string, unknown>;

/**
 * One queue-action call. Never rejects:
 * - `ok`: 2xx with the server body;
 * - `refused`: 4xx with the server code and body;
 * - `no_answer`: 5xx, network error, abort, or no reply within QUEUE_ACTION_TIMEOUT_MS (the caller may resend the
 *   same key + body, D-48).
 */
export type QueueInvokeResult =
  | { kind: 'ok'; body: unknown }
  | { kind: 'refused'; status: number; code: string; body: QueueRefusalBody }
  | { kind: 'no_answer' };

const NO_ANSWER: QueueInvokeResult = { kind: 'no_answer' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function fallbackCode(status: number): string {
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  return 'error';
}

function isHttpError(error: unknown): error is FunctionsHttpError {
  return (
    error instanceof FunctionsHttpError ||
    (isObject(error) && error.name === 'FunctionsHttpError' && isObject(error.context))
  );
}

async function classify(data: unknown, error: unknown): Promise<QueueInvokeResult> {
  if (!error) return { kind: 'ok', body: data };
  if (!isHttpError(error)) return NO_ANSWER; // FunctionsFetchError (network, abort), relay error, unknown
  const response = error.context as Response;
  const status = typeof response?.status === 'number' ? response.status : 0;
  if (status < 400 || status >= 500) return NO_ANSWER;
  let raw: unknown = null;
  try {
    raw = await response.json();
  } catch {
    raw = null;
  }
  const body: QueueRefusalBody =
    isObject(raw) && typeof raw.code === 'string'
      ? (raw as QueueRefusalBody)
      : { ok: false, code: fallbackCode(status) };
  return { kind: 'refused', status, code: body.code, body };
}

export async function invokeQueueAction(body: QueueRequest): Promise<QueueInvokeResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<QueueInvokeResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(NO_ANSWER);
    }, QUEUE_ACTION_TIMEOUT_MS);
  });
  const call = (async (): Promise<QueueInvokeResult> => {
    try {
      const { data, error } = await supabase.functions.invoke('queue-action', {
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
