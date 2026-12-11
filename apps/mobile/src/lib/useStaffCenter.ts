// Staff active center (05 B2; D-29 as updated 9 Dec; UX §1). A device UI preference per user
// (`wp_staff_center:<userId>`, SecureStore), never authZ, never read from or sent to the server: queue actions name
// orders or visits and the server derives the center.
// - One center → that center, no chooser, nothing read or stored.
// - Two or more → the stored id if it is among `centers`; none stored → chooser; the stored id no longer among
//   `centers` → chooser + the name that id was seen with earlier in this run (else null).
import { useCallback, useEffect, useState } from 'react';
import { secureStorage } from './secureStorage';

/** An active assigned center as the staff home knows it (02 `HomeCenter` has these and more). */
export type StaffCenterRef = { id: string; name: string };

export type StaffCenter = {
  /** null while the stored choice is being read, or a choice is needed. */
  centerId: string | null;
  needsChoice: boolean;
  /** The removed center's name (stored choice no longer assigned), for the chooser notice. */
  lostCenterName: string | null;
  choose(id: string): Promise<void>;
};

const keyFor = (userId: string) => `wp_staff_center:${userId}`;

/** Center names seen in this app run (id → name), so a removed assignment can still be named. Memory only. */
const seenNames = new Map<string, string>();

export function useStaffCenter(userId: string, centers: readonly StaffCenterRef[]): StaffCenter {
  const multi = centers.length >= 2;
  // Stored choice for this user: undefined = not read yet.
  const [stored, setStored] = useState<{ userId: string; id: string | null } | undefined>(undefined);
  // Choice made in this run (wins over the stored one).
  const [picked, setPicked] = useState<{ userId: string; id: string } | undefined>(undefined);

  useEffect(() => {
    for (const c of centers) seenNames.set(c.id, c.name);
  }, [centers]);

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

  let centerId: string | null = null;
  let needsChoice = false;
  let lostCenterName: string | null = null;
  if (centers.length === 1) {
    centerId = centers[0]!.id;
  } else if (multi) {
    const pick = picked?.userId === userId ? picked.id : undefined;
    const read = stored?.userId === userId ? stored : undefined;
    if (pick !== undefined || read !== undefined) {
      const id = pick ?? read?.id ?? null;
      if (id !== null && centers.some((c) => c.id === id)) {
        centerId = id;
      } else {
        needsChoice = true;
        lostCenterName = id !== null ? (seenNames.get(id) ?? null) : null;
      }
    }
  }

  const choose = useCallback(
    async (id: string) => {
      if (centers.length < 2 || !centers.some((c) => c.id === id)) return;
      setPicked({ userId, id });
      try {
        await secureStorage.setItem(keyFor(userId), id);
      } catch {
        // A failed write only means the choice is not remembered after a restart.
      }
    },
    [centers, userId],
  );

  return { centerId, needsChoice, lostCenterName, choose };
}
