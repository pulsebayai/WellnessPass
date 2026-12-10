// Per-card queue actions (05 B2; UX §0 3 and 6; D-48 applied to staff actions). Action-agnostic: the caller passes
// the request; this hook adds the idempotency key and never builds a body itself.
// - The key is made on the tap (`uuid.v4()` from expo, 04 D-10), never at mount.
// - No answer → key + body stay frozen for that card; `retry` resends them unchanged. Any definite answer (2xx,
//   4xx) drops the key. `drop` forgets a frozen key (a read showed the target state).
// - One request in flight per card; other cards stay free.
import type { QueueRequest } from '@wp/domain';
import { uuid } from 'expo';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invokeQueueAction, type QueueRefusalBody } from './queue';

/** A request as the screen builds it; the hook adds the key. */
export type QueueActionRequest = QueueRequest extends infer R
  ? R extends QueueRequest
    ? Omit<R, 'idempotencyKey'>
    : never
  : never;

/** Outcome of send/retry. `idle` = retry with nothing frozen for that card; nothing was sent. */
export type QueueActionOutcome =
  | { kind: 'ok'; body: unknown }
  | { kind: 'refused'; status: number; code: string; body: QueueRefusalBody }
  | { kind: 'no_answer' }
  | { kind: 'idle' };

export type QueueActions = {
  send(cardKey: string, request: QueueActionRequest): Promise<QueueActionOutcome>;
  retry(cardKey: string): Promise<QueueActionOutcome>;
  pending(cardKey: string): boolean;
  drop(cardKey: string): void;
};

const IDLE: QueueActionOutcome = { kind: 'idle' };

/** Same request ignoring the key (a fresh tap repeating a frozen request reuses its key). */
function sameRequest(body: Readonly<QueueRequest>, request: QueueActionRequest): boolean {
  const a = body as Record<string, unknown>;
  const b = request as Record<string, unknown>;
  const keys = Object.keys(a).filter((k) => k !== 'idempotencyKey');
  return keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]));
}

export function useQueueAction(): QueueActions {
  const frozen = useRef(new Map<string, Readonly<QueueRequest>>());
  const inFlight = useRef(new Map<string, Promise<QueueActionOutcome>>());
  const mounted = useRef(true);
  const [, setVersion] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const bump = useCallback(() => {
    if (mounted.current) setVersion((v) => v + 1);
  }, []);

  const run = useCallback(
    (cardKey: string, body: Readonly<QueueRequest>): Promise<QueueActionOutcome> => {
      const request = invokeQueueAction(body)
        .catch(() => ({ kind: 'no_answer' }) as const)
        .then((result): QueueActionOutcome => {
          // A definite answer ends this key; no answer keeps it (unless drop() removed it meanwhile).
          if (result.kind !== 'no_answer' && frozen.current.get(cardKey) === body) frozen.current.delete(cardKey);
          return result;
        })
        .finally(() => {
          inFlight.current.delete(cardKey);
          bump();
        });
      inFlight.current.set(cardKey, request);
      bump();
      return request;
    },
    [bump],
  );

  const send = useCallback(
    (cardKey: string, request: QueueActionRequest) => {
      const running = inFlight.current.get(cardKey);
      if (running) return running;
      let body = frozen.current.get(cardKey);
      if (!body || !sameRequest(body, request)) {
        body = Object.freeze({ ...request, idempotencyKey: uuid.v4() } as QueueRequest);
        frozen.current.set(cardKey, body);
      }
      return run(cardKey, body);
    },
    [run],
  );

  const retry = useCallback(
    (cardKey: string) => {
      const running = inFlight.current.get(cardKey);
      if (running) return running;
      const body = frozen.current.get(cardKey);
      if (!body) return Promise.resolve(IDLE);
      return run(cardKey, body);
    },
    [run],
  );

  const pending = useCallback((cardKey: string) => inFlight.current.has(cardKey), []);

  const drop = useCallback((cardKey: string) => {
    frozen.current.delete(cardKey);
  }, []);

  return useMemo(() => ({ send, retry, pending, drop }), [send, retry, pending, drop]);
}
