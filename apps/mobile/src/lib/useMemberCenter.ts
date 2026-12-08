import { useCallback, useEffect, useMemo, useState } from 'react';
import { secureStorage } from './secureStorage';
import type { MyMembership } from './supabase';

// The member's chosen center: a device UI preference per user (`wp_member_center:<userId>`), never authZ and never
// sent to the server (architecture: mobile). Unknown/stale stored id → first membership by center name, silently.
// One membership → nothing is read or written.

const keyFor = (userId: string) => `wp_member_center:${userId}`;

// Mounted instances (wallet, Confirm, Order) each hold their own state; a `select()` in one (04: Order after an
// accepted check-in) is passed to every mounted instance of the same user, so the wallet already on the stack shows
// the new center without a restart. Only mounted instances listen; nothing is kept here after they unmount.
type PickListener = (userId: string, centerId: string) => void;
const pickListeners = new Set<PickListener>();

/** Member view is offered only to someone with at least one readable membership (UX §9c). */
export function memberViewAvailable(count: number): boolean {
  return count > 0;
}

export function useMemberCenter(
  userId: string,
  memberships: readonly MyMembership[],
): { selected: MyMembership | null; select(centerId: string): Promise<void> } {
  const sorted = useMemo(
    () => [...memberships].sort((a, b) => a.center_name.localeCompare(b.center_name)),
    [memberships],
  );
  const multi = sorted.length >= 2;

  // Stored choice for this user: undefined = not read yet.
  const [stored, setStored] = useState<{ userId: string; id: string | null } | undefined>(undefined);
  // Choice made in this run (wins over the stored one).
  const [picked, setPicked] = useState<{ userId: string; id: string } | undefined>(undefined);

  useEffect(() => {
    const listener: PickListener = (u, id) => {
      if (u === userId) setPicked({ userId: u, id });
    };
    pickListeners.add(listener);
    return () => {
      pickListeners.delete(listener);
    };
  }, [userId]);

  useEffect(() => {
    if (!multi) return;
    let live = true;
    secureStorage
      .getItem(keyFor(userId))
      .catch(() => null)
      .then((id) => {
        if (live) setStored({ userId, id });
      });
    return () => {
      live = false;
    };
  }, [userId, multi]);

  let selected: MyMembership | null = null;
  if (sorted.length === 1) {
    selected = sorted[0]!;
  } else if (multi) {
    const pick = picked?.userId === userId ? picked.id : undefined;
    const read = stored?.userId === userId ? stored : undefined;
    if (pick !== undefined || read !== undefined) {
      const id = pick ?? read?.id ?? null;
      selected = sorted.find((m) => m.center_id === id) ?? sorted[0]!;
    }
  }

  const select = useCallback(
    async (centerId: string) => {
      if (!memberships.some((m) => m.center_id === centerId)) return;
      if (memberships.length < 2) return;
      setPicked({ userId, id: centerId });
      for (const listener of [...pickListeners]) listener(userId, centerId);
      try {
        await secureStorage.setItem(keyFor(userId), centerId);
      } catch {
        // A failed write only means the choice is not remembered after a restart.
      }
    },
    [memberships, userId],
  );

  return { selected, select };
}
