// 05 Playwright queue-action helper (plan A18, tester A-6). Makes a refund row through the real Edge Function
// `queue-action` acting as a pool staff account, so the console history shows a ledger `refund` written by
// `queue_cancel_visit` (D-55), never by a direct insert. This is not the Deno helper in supabase/functions/test-utils
// (A-6: Playwright files never import function test code). Service key only (local stack or hosted dev): callers skip
// on staging/prod. Never in @smoke (writes data).
// The staff account is a fresh member-pool account (+91 90000 6xxxx–9xxxx, never deleted, D-38) with a `staff` role at
// the caller's throwaway center and no membership there, so the D-41 "never refund your own membership" rule never
// applies. Its session is minted with the D-10 magic-link token hash (0 pin-login calls).
import { randomUUID } from 'node:crypto';
import { createPoolMember, type ThrowawayCenter, type ThrowawayUser } from './admin-db';
import { sessionTokenFor } from './checkin';

/** A fresh pool account with an active `staff` role at `center` (a throwaway center). */
export async function freshPoolStaff(center: ThrowawayCenter): Promise<ThrowawayUser> {
  if (!center.slug.startsWith('e2e-tmp-')) throw new Error('queue-action helper: pool staff only at throwaway centers');
  return createPoolMember({ role: 'staff', centerId: center.id });
}

export type QueueActionAnswer = { status: number; body: Record<string, unknown> | null };

/** POSTs one body to `queue-action` with `staff`'s own session (pinned to ap-south-1 on hosted). */
export async function postQueueAction(staff: ThrowawayUser, body: Record<string, unknown>): Promise<QueueActionAnswer> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('queue-action helper: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(staff.id);
  const res = await fetch(`${url}/functions/v1/queue-action`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // reported by the caller through status/body
  }
  return { status: res.status, body: parsed };
}

/**
 * Staff cancels an active visit and refunds its credit in one call (`{action:'cancel', refund:true}`, owner R-6).
 * Throws with status and code unless the answer is 200 ok and not a noop.
 */
export async function cancelWithRefund(o: { staff: ThrowawayUser; visitId: string; reason?: string }): Promise<Record<string, unknown>> {
  const a = await postQueueAction(o.staff, {
    action: 'cancel',
    idempotencyKey: randomUUID(),
    visitId: o.visitId,
    reason: o.reason ?? 'E2E test: member left before the shake',
    refund: true,
  });
  if (a.status !== 200 || a.body?.ok !== true || a.body?.noop === true) {
    throw new Error(`queue-action helper: cancel+refund → ${a.status} ${String(a.body?.code ?? (a.body ? 'noop' : 'non-JSON body'))}`);
  }
  return a.body;
}
