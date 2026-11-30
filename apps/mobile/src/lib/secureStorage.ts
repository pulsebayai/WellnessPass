import * as SecureStore from 'expo-secure-store';

// SecureStore values are limited to ~2 KB; Supabase sessions can be larger, so values are chunked.
const CHUNK = 1800;
const safe = (key: string) => key.replace(/[^\w.-]/g, '_');

// Serialise writes per key so a token refresh racing setSession cannot interleave chunks.
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  queues.set(key, next);
  return next;
}

export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    const k = safe(key);
    const count = await SecureStore.getItemAsync(`${k}.n`);
    if (count === null) return null;
    const parts: string[] = [];
    for (let i = 0; i < Number(count); i++) {
      const p = await SecureStore.getItemAsync(`${k}.${i}`);
      if (p === null) return null;
      parts.push(p);
    }
    return parts.join('');
  },
  setItem(key: string, value: string): Promise<void> {
    return serial(key, () => writeChunks(key, value));
  },
  removeItem(key: string): Promise<void> {
    return serial(key, () => removeChunks(key));
  },
};

async function writeChunks(key: string, value: string): Promise<void> {
    await removeChunks(key);
    const k = safe(key);
    const n = Math.max(1, Math.ceil(value.length / CHUNK));
    for (let i = 0; i < n; i++) await SecureStore.setItemAsync(`${k}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    await SecureStore.setItemAsync(`${k}.n`, String(n));
}

async function removeChunks(key: string): Promise<void> {
    const k = safe(key);
    const count = await SecureStore.getItemAsync(`${k}.n`);
    if (count !== null) for (let i = 0; i < Number(count); i++) await SecureStore.deleteItemAsync(`${k}.${i}`);
    await SecureStore.deleteItemAsync(`${k}.n`);
}
