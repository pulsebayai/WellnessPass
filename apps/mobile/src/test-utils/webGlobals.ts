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

// 14 S6 (opt-in `dom: true`): a minimal DOM for the web platform shims (live region, boot, focus-ring stylesheet,
// roving-focus radios). Only what those shims need: elements with attributes, `style`, `textContent`, children,
// `focus()`, and `getElementById` / `querySelector(All)` for `#id`, `tag`, `[attr]` and `[attr="value"]`
// (optionally combined, e.g. `div[aria-live="polite"]`). `requestAnimationFrame` is a manual queue (`flushFrames()`).

export class MiniNode {
  parentNode: MiniElement | null = null;
  constructor(readonly ownerDocument: MiniDocument) {}
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  get textContent(): string {
    return '';
  }
  set textContent(_v: string) {}
}

export class MiniText extends MiniNode {
  readonly nodeType = 3;
  constructor(
    doc: MiniDocument,
    public data: string,
  ) {
    super(doc);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = String(v);
  }
}

export class MiniElement extends MiniNode {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly childNodes: MiniNode[] = [];
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  hidden = false;
  focusCalls = 0;
  private ownText = '';
  constructor(doc: MiniDocument, tag: string) {
    super(doc);
    this.tagName = tag.toUpperCase();
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get id(): string {
    return this.attributes.get('id') ?? '';
  }
  set id(v: string) {
    this.attributes.set('id', String(v));
  }
  get className(): string {
    return this.attributes.get('class') ?? '';
  }
  set className(v: string) {
    this.attributes.set('class', String(v));
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }
  override get textContent(): string {
    return this.ownText + this.childNodes.map((c) => c.textContent).join('');
  }
  override set textContent(v: string) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.ownText = v == null ? '' : String(v);
  }
  appendChild<T extends MiniNode>(child: T): T {
    child.parentNode?.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  append(...nodes: (MiniNode | string)[]): void {
    for (const n of nodes) this.appendChild(typeof n === 'string' ? new MiniText(this.ownerDocument, n) : n);
  }
  prepend(...nodes: (MiniNode | string)[]): void {
    for (const n of [...nodes].reverse()) this.insertBefore(typeof n === 'string' ? new MiniText(this.ownerDocument, n) : n, this.firstChild);
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    const i = this.childNodes.indexOf(ref);
    this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const i = this.childNodes.indexOf(child);
    if (i < 0) throw new Error('NotFoundError: the node is not a child of this node');
    this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  focus(): void {
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
  }
  blur(): void {}
  /** Every element below this one, depth first. */
  descendants(): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (e: MiniElement) => {
      for (const c of e.children) {
        out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  matches(selector: string): boolean {
    return selector.split(',').some((one) => matchesOne(this, one.trim()));
  }
  querySelector(selector: string): MiniElement | null {
    return this.descendants().find((e) => e.matches(selector)) ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    return this.descendants().filter((e) => e.matches(selector));
  }
}

const SIMPLE = /^([a-zA-Z][\w-]*)?(#[\w-]+)?((?:\[[^\]]+\])*)$/;
function matchesOne(el: MiniElement, sel: string): boolean {
  const m = SIMPLE.exec(sel);
  if (!m) throw new Error(`MiniDom: unsupported selector ${sel}`);
  const [, tag, id, attrs] = m;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (id && el.id !== id.slice(1)) return false;
  for (const a of (attrs ?? '').match(/\[[^\]]+\]/g) ?? []) {
    const am = /^\[\s*([\w:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]$/.exec(a);
    if (!am) throw new Error(`MiniDom: unsupported attribute selector ${a}`);
    const name = am[1]!;
    const want = am[2] ?? am[3] ?? am[4];
    const have = attrOf(el, name);
    if (have === null) return false;
    if (want !== undefined && have !== want) return false;
  }
  return true;
}
/** Attribute value, with `data-*` also read from `dataset` (as a browser reflects them). */
function attrOf(el: MiniElement, name: string): string | null {
  const direct = el.getAttribute(name);
  if (direct !== null) return direct;
  if (name.startsWith('data-')) {
    const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    if (key in el.dataset) return String(el.dataset[key]);
  }
  return null;
}

export class MiniDocument {
  visibilityState = 'visible';
  title = '';
  activeElement: MiniElement | null = null;
  readonly documentElement: MiniElement;
  readonly head: MiniElement;
  readonly body: MiniElement;
  readonly created: MiniElement[] = [];
  constructor(readonly events: Events) {
    this.documentElement = new MiniElement(this, 'html');
    this.head = this.documentElement.appendChild(new MiniElement(this, 'head'));
    this.body = this.documentElement.appendChild(new MiniElement(this, 'body'));
  }
  addEventListener = (type: string, fn: Listener): void => this.events.addEventListener(type, fn);
  removeEventListener = (type: string, fn: Listener): void => this.events.removeEventListener(type, fn);
  createElement(tag: string): MiniElement {
    const e = new MiniElement(this, tag);
    this.created.push(e);
    return e;
  }
  createTextNode(text: string): MiniText {
    return new MiniText(this, text);
  }
  getElementById(id: string): MiniElement | null {
    return this.documentElement.descendants().find((e) => e.id === id) ?? null;
  }
  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
  /** Every element in the document tree (html included). */
  all(): MiniElement[] {
    return [this.documentElement, ...this.documentElement.descendants()];
  }
}

export type MiniDom = {
  document: MiniDocument;
  /** Runs the callbacks queued by `requestAnimationFrame` so far (one frame); returns how many ran. */
  flushFrames(): number;
  pendingFrames(): number;
};

export type WebGlobals = {
  storage: MemoryStorage;
  windowEvents: Events;
  documentEvents: Events;
  setOnline(v: boolean): void;
  restore(): void;
  /** Present only with `installWebGlobals({ dom: true })`. */
  dom?: MiniDom;
};

const g = globalThis as unknown as Record<string, unknown>;

function swap(name: string, desc: PropertyDescriptor, saved: [string, PropertyDescriptor | undefined][], on: object = g): void {
  saved.push([name, Object.getOwnPropertyDescriptor(on, name)]);
  Object.defineProperty(on, name, { configurable: true, ...desc });
}

/** Installs `localStorage`, window `addEventListener`/`removeEventListener`, a minimal `document`
 *  (`visibilityState`, events) and `navigator.onLine` on `globalThis` (= `window` here). */
export function installWebGlobals(opts: { storageFailure?: StorageFailure; online?: boolean; dom?: boolean } = {}): WebGlobals {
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
  let dom: MiniDom | undefined;
  if (opts.dom) {
    const document = new MiniDocument(documentEvents);
    let frames: { id: number; cb: (t: number) => void }[] = [];
    let nextId = 1;
    swap('document', { value: document, writable: true }, saved);
    swap(
      'requestAnimationFrame',
      {
        value: (cb: (t: number) => void) => {
          const id = nextId++;
          frames.push({ id, cb });
          return id;
        },
        writable: true,
      },
      saved,
    );
    swap(
      'cancelAnimationFrame',
      {
        value: (id: number) => {
          frames = frames.filter((f) => f.id !== id);
        },
        writable: true,
      },
      saved,
    );
    dom = {
      document,
      flushFrames() {
        const run = frames;
        frames = [];
        for (const f of run) f.cb(16);
        return run.length;
      },
      pendingFrames: () => frames.length,
    };
  } else {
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
  }
  const nav = (g.navigator ?? {}) as object;
  swap('onLine', { get: () => online }, navSaved, nav);

  return {
    storage,
    windowEvents,
    documentEvents,
    dom,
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
