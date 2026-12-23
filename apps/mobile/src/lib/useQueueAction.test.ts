// 05 B2 (batch WB1) — `useQueueAction()` (UX §0 3 and 6; D-48 applied to staff actions; plan B2; AC-29,
// UX-AC-4/5 data part).
// Contract (tester, WB1):
//   - `{ send(cardKey, request), retry(cardKey), pending(cardKey), drop(cardKey) }`; `request` is a QueueRequest
//     without `idempotencyKey`. The key is made on the tap (`uuid.v4()` from 'expo', 04 D-10), never at mount.
//   - The call is `supabase.functions.invoke('queue-action', …)` (through lib/queue `invokeQueueAction`), body =
//     request + idempotencyKey, forwarded unchanged: the hook is action-agnostic (no cancel/refund body is built in B2).
//   - No answer (5xx, network, timeout) → the key + body stay frozen for that card; `retry(cardKey)` resends the SAME
//     body. Any definite answer (2xx, 4xx) drops the key: the next send for that card makes a new key.
//     `drop(cardKey)` forgets a frozen key (a read showed the target state).
//   - One request in flight per card: `pending(cardKey)` is true while it runs; a second send for that card sends
//     nothing; other cards stay free. send/retry never reject; the outcome carries `kind`
//     ('ok' | 'refused' | 'no_answer') and, for refused, the server `code`.
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

type Reply = { data: unknown; error: unknown };
type InvokeOptions = { body?: unknown; region?: string; signal?: AbortSignal };
const mockInvoke = jest.fn<Promise<Reply>, [string, InvokeOptions?]>();
jest.mock('./supabase', () => ({
  supabase: {
    functions: { invoke: (...args: [string, InvokeOptions?]) => mockInvoke(...args) },
    from: jest.fn(() => {
      throw new Error('queue actions read no table');
    }),
    rpc: jest.fn(() => {
      throw new Error('queue actions call no RPC directly');
    }),
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

let mockUuidN = 0;
const mockV4 = jest.fn(() => {
  mockUuidN += 1;
  return `44444444-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
});
jest.mock('expo', () => ({ ...jest.requireActual('expo'), uuid: { v4: () => mockV4() } }));

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useQueueAction } from './useQueueAction';

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

const ORDER_1 = '33333333-0000-4000-8000-000000000001';
const ORDER_2 = '33333333-0000-4000-8000-000000000002';
const VISIT_1 = '22222222-0000-4000-8000-000000000001';
// 11 A5 (E-16, AC-31): `advance` is retired; a queued order is started, a preparing one stepped.
const ADVANCE_1 = { action: 'start' as const, orderId: ORDER_1 };
const ADVANCE_1B = { action: 'step' as const, orderId: ORDER_1, expectedState: 'preparing' as const };
const ADVANCE_2 = { action: 'start' as const, orderId: ORDER_2 };
const TEA_DONE_1 = { action: 'tea_done' as const, visitId: VISIT_1 };
const CARD_1 = `tea:${ORDER_1}`;
const CARD_2 = `tea:${ORDER_2}`;

const ok = (body: unknown = { ok: true, noop: false }): Promise<Reply> => Promise.resolve({ data: body, error: null });
const http = (status: number, body: unknown): Promise<Reply> =>
  Promise.resolve({
    data: null,
    error: new FunctionsHttpError(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
  });
const network = (): Promise<Reply> =>
  Promise.resolve({ data: null, error: new FunctionsFetchError(new TypeError('Network request failed')) });

const bodyOf = (n: number): Record<string, unknown> => {
  const raw = mockInvoke.mock.calls[n]![1]?.body;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
};
const keyOf = (n: number) => bodyOf(n).idempotencyKey as string;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

beforeEach(() => {
  mockInvoke.mockReset();
  mockV4.mockClear();
  mockUuidN = 0;
});

describe('useQueueAction (AC-29)', () => {
  it('key on the tap; body = request + key, sent to queue-action pinned to ap-south-1', async () => {
    mockInvoke.mockImplementation(() => ok());
    const { result } = await renderHook(() => useQueueAction());
    expect(mockV4).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.send(CARD_1, ADVANCE_1);
    });
    expect(outcome).toMatchObject({ kind: 'ok' });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toBe('queue-action');
    expect(mockInvoke.mock.calls[0]![1]?.region).toBe('ap-south-1');
    expect(mockV4).toHaveBeenCalled();
    expect(keyOf(0)).toMatch(UUID);
    expect(keyOf(0)).toBe(mockV4.mock.results[mockV4.mock.results.length - 1]!.value);
    expect(bodyOf(0)).toEqual({ ...ADVANCE_1, idempotencyKey: keyOf(0) });

    // tea_done goes through unchanged too.
    await act(async () => {
      await result.current.send(`waiting:${VISIT_1}`, TEA_DONE_1);
    });
    expect(bodyOf(1)).toEqual({ ...TEA_DONE_1, idempotencyKey: keyOf(1) });
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('no answer → retry sends same key + body', async () => {
    const { result } = await renderHook(() => useQueueAction());
    for (const noAnswer of [() => http(503, { ok: false, code: 'error' }), network]) {
      mockInvoke.mockReset();
      mockInvoke.mockImplementationOnce(noAnswer);
      let first: unknown;
      await act(async () => {
        first = await result.current.send(CARD_1, ADVANCE_1);
      });
      expect(first).toMatchObject({ kind: 'no_answer' });
      expect(result.current.pending(CARD_1)).toBe(false);

      mockInvoke.mockImplementationOnce(() => network());
      let second: unknown;
      await act(async () => {
        second = await result.current.retry(CARD_1);
      });
      expect(second).toMatchObject({ kind: 'no_answer' });
      mockInvoke.mockImplementationOnce(() => ok());
      let third: unknown;
      await act(async () => {
        third = await result.current.retry(CARD_1);
      });
      expect(third).toMatchObject({ kind: 'ok' });
      expect(mockInvoke).toHaveBeenCalledTimes(3);
      expect(bodyOf(1)).toEqual(bodyOf(0));
      expect(bodyOf(2)).toEqual(bodyOf(0));
      expect(bodyOf(0)).toEqual({ ...ADVANCE_1, idempotencyKey: keyOf(0) });
    }
  });

  it('2xx/4xx → next send new key', async () => {
    const { result } = await renderHook(() => useQueueAction());
    mockInvoke.mockImplementationOnce(() => ok());
    await act(async () => {
      await result.current.send(CARD_1, ADVANCE_1);
    });
    mockInvoke.mockImplementationOnce(() => http(409, { ok: false, code: 'state_changed', currentState: 'served', tokenNo: 12 }));
    let refused: unknown;
    await act(async () => {
      refused = await result.current.send(CARD_1, ADVANCE_1B);
    });
    expect(refused).toMatchObject({ kind: 'refused', code: 'state_changed' });
    mockInvoke.mockImplementationOnce(() => ok());
    await act(async () => {
      await result.current.send(CARD_1, ADVANCE_1B);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(3);
    expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(3);

    // After a definite answer there is nothing to retry: retry sends nothing.
    await act(async () => {
      await result.current.retry(CARD_1);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it('drop(cardKey) forgets a frozen key: the next send makes a new key', async () => {
    const { result } = await renderHook(() => useQueueAction());
    mockInvoke.mockImplementationOnce(() => network());
    await act(async () => {
      await result.current.send(CARD_1, ADVANCE_1);
    });
    await act(async () => {
      result.current.drop(CARD_1);
    });
    await act(async () => {
      await result.current.retry(CARD_1);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    mockInvoke.mockImplementationOnce(() => ok());
    await act(async () => {
      await result.current.send(CARD_1, ADVANCE_1B);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(bodyOf(1)).toEqual({ ...ADVANCE_1B, idempotencyKey: keyOf(1) });
  });

  it('per-card pending (another card free)', async () => {
    let release: (r: Reply) => void = () => undefined;
    mockInvoke.mockImplementationOnce(
      () =>
        new Promise<Reply>((resolve) => {
          release = resolve;
        }),
    );
    const { result } = await renderHook(() => useQueueAction());
    expect(result.current.pending(CARD_1)).toBe(false);

    let first: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = result.current.send(CARD_1, ADVANCE_1);
    });
    await waitFor(() => expect(result.current.pending(CARD_1)).toBe(true));
    expect(result.current.pending(CARD_2)).toBe(false);

    // A second tap on the same card sends nothing (double tap → one request).
    await act(async () => {
      void result.current.send(CARD_1, ADVANCE_1);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Another card is free.
    mockInvoke.mockImplementationOnce(() => ok());
    await act(async () => {
      await result.current.send(CARD_2, ADVANCE_2);
    });
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(bodyOf(1)).toEqual({ ...ADVANCE_2, idempotencyKey: keyOf(1) });
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(result.current.pending(CARD_1)).toBe(true);

    await act(async () => {
      release({ data: { ok: true, noop: false }, error: null });
      await first;
    });
    await waitFor(() => expect(result.current.pending(CARD_1)).toBe(false));
    await expect(first).resolves.toMatchObject({ kind: 'ok' });
  });

  it('action-agnostic: lib/queue and useQueueAction build no cancel or refund body (WB1 safety condition)', () => {
    for (const f of ['queue.ts', 'useQueueAction.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src).not.toMatch(/['"`](cancel|refund)['"`]/);
    }
  });

  // 11 A5 (AC-22/AC-31, P-5): no mobile source sends the retired `advance` action (a pre-11 body is a 400).
  it('no queue source names the retired action advance (11 A5)', () => {
    for (const f of [
      'queue.ts',
      'useQueueAction.ts',
      '../components/queue/QueueOrderCard.tsx',
      // 11 B3 (E-16): `PostServeCard` replaces `WaitingForTeaCard` (deleted); the scan follows the replacement.
      '../components/queue/PostServeCard.tsx',
      '../components/queue/QueueScreen.tsx',
    ]) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect({ f, hit: /['"`]advance['"`]/.test(src) }).toEqual({ f, hit: false });
    }
  });
});
