// 14 S15a (ruling R31; spec §5, T6): native `useWebSessionGuard.ts` is what jest (native resolver) and the APK load for
// './useWebSessionGuard': one empty function. It imports nothing, subscribes to nothing, calls no React hook, returns
// undefined and never calls the callback, so the native output is unchanged.
import { renderHook } from '@testing-library/react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- loaded lazily so a missing module fails this case, not the file */

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (p: string, enc: string) => string }>('fs');
const { join } = jest.requireActual<{ join: (...p: string[]) => string }>('path');
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

const mockOnAuthStateChange = jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } }));
jest.mock('./supabase', () => ({ supabase: { auth: { onAuthStateChange: () => mockOnAuthStateChange() } } }));

type Hook = (onUserChange: (userId: string | null) => void) => unknown;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('14 S15a useWebSessionGuard — native (R31: one empty function)', () => {
  it('resolves to the .ts file, imports nothing, never subscribes, returns undefined, never calls the callback', async () => {
    const { useWebSessionGuard } = require('./useWebSessionGuard') as { useWebSessionGuard: Hook };
    expect(requireResolve('./useWebSessionGuard').split(/[\\/]/).pop()).toBe('useWebSessionGuard.ts');
    const src = readFileSync(join(__dirname, 'useWebSessionGuard.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\brequire\s*\(/);

    const cb = jest.fn();
    const h = await renderHook(() => useWebSessionGuard(cb));
    expect(h.result.current).toBeUndefined();
    await h.rerender({});
    await h.unmount();
    expect(mockOnAuthStateChange).not.toHaveBeenCalled();
    expect(cb).not.toHaveBeenCalled();
  });
});
