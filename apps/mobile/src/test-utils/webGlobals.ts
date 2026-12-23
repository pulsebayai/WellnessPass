// 14 (spec T1): hand-written browser stubs for jest-expo's default environment, where `window === globalThis`
// but there is no `localStorage`, no `document` and no `navigator.onLine`. Tests install them per test and
// always call the returned `restore()` (afterEach), so native suites never see them.

type Listener = (ev: { type: string; [k: string]: unknown }) => void;

/** Which localStorage operation throws (Safari quota, disabled storage). `access` = reading `window.localStorage`
 *  itself throws (Safari/Firefox with storage blocked raise a SecurityError on the property access). */
export type StorageFailure = 'none' | 'get' | 'set' | 'remove' | 'all' | 'access';

export class MemoryStorage {
  readonly map = new Map<string, string>();
  readonly calls: { op: 'getItem' | 'setItem' | 'removeItem' | 'clear' | 'key'; key?: string }[] = [];
  constructor(private failure: StorageFailure = 'none') {}
  setFailure(f: StorageFailure): void {
    this.failure = f;
  }
  private fail(op: 'get' | 'set' | 'remove'): void {
    if (this.failure === op || this.failure === 'all') {
      const e = new Error('The operation is insecure.');
      e.name = op === 'set' ? 'QuotaExceededError' : 'SecurityError';
      throw e;
    }
  }
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    this.calls.push({ op: 'key' });
    return [...this.map.keys()][i] ?? null;
  }
  getItem(key: string): string | null {
    this.calls.push({ op: 'getItem', key });
    this.fail('get');
    return this.map.has(String(key)) ? (this.map.get(String(key)) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.calls.push({ op: 'setItem', key });
    this.fail('set');
    this.map.set(String(key), String(value));
  }
  removeItem(key: string): void {
    this.calls.push({ op: 'removeItem', key });
    this.fail('remove');
    this.map.delete(String(key));
  }
  clear(): void {
    this.calls.push({ op: 'clear' });
    this.fail('remove');
    this.map.clear();
  }
}

class Events {
  private readonly l = new Map<string, Set<Listener>>();
  addEventListener = (type: string, fn: Listener): void => {
    if (!this.l.has(type)) this.l.set(type, new Set());
    this.l.get(type)!.add(fn);
  };
  removeEventListener = (type: string, fn: Listener): void => {
    this.l.get(type)?.delete(fn);
  };
  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const fn of [...(this.l.get(type) ?? [])]) fn({ type, ...extra });
  }
  count(type: string): number {
    return this.l.get(type)?.size ?? 0;
  }
}

export type WebGlobals = {
  storage: MemoryStorage;
  windowEvents: Events;
  documentEvents: Events;
  setOnline(v: boolean): void;
  restore(): void;
};

const g = globalThis as unknown as Record<string, unknown>;

function swap(name: string, desc: PropertyDescriptor, saved: [string, PropertyDescriptor | undefined][], on: object = g): void {
  saved.push([name, Object.getOwnPropertyDescriptor(on, name)]);
  Object.defineProperty(on, name, { configurable: true, ...desc });
}

/** Installs `localStorage`, window `addEventListener`/`removeEventListener`, a minimal `document`
 *  (`visibilityState`, events) and `navigator.onLine` on `globalThis` (= `window` here). */
export function installWebGlobals(opts: { storageFailure?: StorageFailure; online?: boolean } = {}): WebGlobals {
  const saved: [string, PropertyDescriptor | undefined][] = [];
  const navSaved: [string, PropertyDescriptor | undefined][] = [];
  const failure = opts.storageFailure ?? 'none';
  const storage = new MemoryStorage(failure === 'access' ? 'none' : failure);
  const windowEvents = new Events();
  const documentEvents = new Events();
  let online = opts.online ?? true;

  swap(
    'localStorage',
    failure === 'access'
      ? {
          get() {
            const e = new Error('The operation is insecure.');
            e.name = 'SecurityError';
            throw e;
          },
        }
      : { value: storage, writable: true },
    saved,
  );
  swap('addEventListener', { value: windowEvents.addEventListener, writable: true }, saved);
  swap('removeEventListener', { value: windowEvents.removeEventListener, writable: true }, saved);
  swap(
    'document',
    {
      value: {
        visibilityState: 'visible',
        addEventListener: documentEvents.addEventListener,
        removeEventListener: documentEvents.removeEventListener,
      },
      writable: true,
    },
    saved,
  );
  const nav = (g.navigator ?? {}) as object;
  swap('onLine', { get: () => online }, navSaved, nav);

  return {
    storage,
    windowEvents,
    documentEvents,
    setOnline(v: boolean) {
      online = v;
    },
    restore() {
      for (const [name, d] of navSaved.reverse()) {
        if (d) Object.defineProperty(nav, name, d);
        else delete (nav as Record<string, unknown>)[name];
      }
      for (const [name, d] of saved.reverse()) {
        if (d) Object.defineProperty(g, name, d);
        else delete g[name];
      }
    },
  };
}
