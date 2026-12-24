// Web build only (14 spec §3.1): the session and centre preferences live in window.localStorage.
// Same exports and key transform as the native adapter; no chunking (localStorage has no 2 KB limit).
// Every storage exception (Safari quota, blocked storage) is swallowed: getItem resolves null and writes
// resolve, so auth-js behaves as signed out. Never logs (values are session tokens).
type WebStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const safe = (key: string) => key.replace(/[^\w.-]/g, '_');

// Read the property on every call: accessing it can itself throw (SecurityError) when storage is blocked.
function storage(): WebStorage | null {
  const w = globalThis as unknown as { localStorage?: WebStorage };
  return w.localStorage ?? null;
}

export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      const value = storage()?.getItem(safe(key));
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    try {
      storage()?.setItem(safe(key), value);
    } catch {
      // Storage full or blocked: the session is not kept; the user signs in again.
    }
  },
  async removeItem(key: string): Promise<void> {
    try {
      storage()?.removeItem(safe(key));
    } catch {
      // Storage blocked: nothing to remove.
    }
  },
};
