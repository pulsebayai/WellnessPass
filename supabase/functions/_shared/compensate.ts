// A-38, A-39: the single compensation path for a GoTrue user created by console-admin account.create_or_attach.
// Deletes the user only when its profiles row (the commit marker of admin_create_or_attach) is provably absent.
// Never throws, and never logs an Error object or message (GoTrue/PostgREST messages can echo the phone; A-41):
// log arguments are a fixed text, the user id and a status number or an error name.

export type CompensateDeps = {
  /** profiles row with id = userId exists (true/false), or 'error' when the read failed. */
  profileExists: (id: string) => Promise<boolean | 'error'>;
  /** GoTrue admin deleteUser. */
  deleteUser: (id: string) => Promise<{ error: unknown }>;
  /** console.error in production. */
  log: (...args: unknown[]) => void;
};

export type CompensateResult = 'kept' | 'deleted' | 'skipped' | 'delete_failed';

/** Error name only, and only when it is a plain identifier (never the message). */
function errName(e: unknown): string {
  return e instanceof Error && /^[A-Za-z]{1,64}$/.test(e.name) ? e.name : 'unknown';
}

/** HTTP status of a GoTrue error, 0 when absent. */
function errStatus(e: unknown): number {
  const s = e !== null && typeof e === 'object' ? (e as { status?: unknown }).status : undefined;
  return typeof s === 'number' ? s : 0;
}

export async function compensateCreated(userId: string, deps: CompensateDeps): Promise<CompensateResult> {
  const log = (...args: unknown[]) => {
    try {
      deps.log(...args);
    } catch {
      // logging must never break compensation
    }
  };

  let exists: boolean | 'error';
  try {
    exists = await deps.profileExists(userId);
  } catch (e) {
    log('console-admin: compensation skipped', userId, errName(e));
    return 'skipped';
  }
  if (exists === 'error') {
    log('console-admin: compensation skipped', userId);
    return 'skipped';
  }
  if (exists === true) return 'kept';

  try {
    const { error } = await deps.deleteUser(userId);
    if (error) {
      log('console-admin: compensation deleteUser failed', userId, errStatus(error));
      return 'delete_failed';
    }
  } catch (e) {
    log('console-admin: compensation deleteUser failed', userId, errName(e));
    return 'delete_failed';
  }
  return 'deleted';
}
