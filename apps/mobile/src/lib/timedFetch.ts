import { CHECKIN_TIMEOUT_MS } from '@wp/domain';

// 04 B10d (A-48, D-53; spec API → Mobile network timeouts). RN's OkHttp client has no connect/read timeout and
// supabase-js sets none, so on a black-holed link a request never settles. Every request the shared Supabase client
// makes goes through `timedFetch`, bounded by URL class. It rejects with an Error named 'AbortError' (never a
// synthetic Response: auth-js keeps the session on a rejection; postgrest-js does not retry an AbortError).

/** PostgREST reads (`/rest/v1/`). */
export const READ_TIMEOUT_MS = 10_000;
/** Auth (`/auth/v1/`), per attempt. */
export const AUTH_TIMEOUT_MS = 15_000;
/** Edge Functions (`/functions/v1/`): a backstop; the check-in's own 15 s abort decides first (D-48). */
export const FUNCTION_TIMEOUT_MS = CHECKIN_TIMEOUT_MS + 5_000;
/** Any other URL (Storage, Realtime HTTP; unused in 04). */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** Time limit for a request URL. Substring tests only (Hermes' `URL` getters are incomplete). */
export function timeoutFor(url: string): number {
  if (url.includes('/functions/v1/')) return FUNCTION_TIMEOUT_MS;
  if (url.includes('/auth/v1/')) return AUTH_TIMEOUT_MS;
  if (url.includes('/rest/v1/')) return READ_TIMEOUT_MS;
  return DEFAULT_TIMEOUT_MS;
}

function abortError(message: string): Error {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return (input as { url: string }).url;
}

/** Wraps a base fetch (resolved on every call) with the per-URL time limit and the caller's signal. */
export function createTimedFetch(getBase: () => typeof fetch = () => globalThis.fetch): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const ms = timeoutFor(urlOf(input));
    const caller = init?.signal ?? null;
    if (caller?.aborted) return Promise.reject(abortError('Request aborted'));

    return new Promise<Response>((resolve, reject) => {
      const controller = new AbortController();
      let settled = false;

      const onCallerAbort = () => {
        if (settle()) reject(abortError('Request aborted'));
        controller.abort();
      };

      /** Marks the call settled once; clears the timer and the caller listener. True only for the first settle. */
      function settle(): boolean {
        if (settled) return false;
        settled = true;
        clearTimeout(timer);
        caller?.removeEventListener('abort', onCallerAbort);
        return true;
      }

      const timer = setTimeout(() => {
        if (settle()) reject(abortError('Request timed out'));
        controller.abort();
      }, ms);
      caller?.addEventListener('abort', onCallerAbort, { once: true });

      let pending: Promise<Response>;
      try {
        pending = getBase()(input, { ...init, signal: controller.signal });
      } catch (error) {
        if (settle()) reject(error);
        return;
      }
      pending.then(
        (response) => {
          if (settle()) resolve(response);
        },
        (error: unknown) => {
          if (settle()) reject(error);
        },
      );
    });
  };
}

/** The fetch handed to the shared Supabase client (`global.fetch`). */
export const timedFetch = createTimedFetch();
