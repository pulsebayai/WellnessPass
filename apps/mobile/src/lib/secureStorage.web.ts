// SPIKE 14-A1 prototype: localStorage adapter, same key transform as native, never throws.
const safe = (key: string) => key.replace(/[^\w.-]/g, '_');

export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      return window.localStorage.getItem(safe(key));
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    try {
      window.localStorage.setItem(safe(key), value);
    } catch {
      /* storage blocked */
    }
  },
  async removeItem(key: string): Promise<void> {
    try {
      window.localStorage.removeItem(safe(key));
    } catch {
      /* storage blocked */
    }
  },
};
