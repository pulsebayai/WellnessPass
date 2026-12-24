// 14-B B2 (batch W-STAFF; architect ruling R21, plan-14B "Files that change" components/web/WebQueueBar; W-1): the
// native half of the Queue's web-only second header row. Contract: `WebQueueBar({ onRefresh, onSignOut })` renders
// nothing on Android (the Queue header and its style stay untouched; Android keeps pull-to-refresh and the More sheet's
// Sign out), with or without `onSignOut`, and never calls either callback.
// jest-expo resolves `./WebQueueBar` to the native file.
import { createElement } from 'react';
import { render } from '@testing-library/react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- the module is loaded by its resolved (native) path */

type Bar = (p: { onRefresh: () => void; onSignOut?: () => void }) => unknown;
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('14-B B2 WebQueueBar (native: renders nothing, R21, W-1)', () => {
  it('jest resolves ./WebQueueBar to the native file and it exports WebQueueBar', () => {
    expect(requireResolve('./WebQueueBar')).toMatch(/[\\/]WebQueueBar\.tsx$/);
    const mod = require('./WebQueueBar') as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => k !== '__esModule')).toEqual(['WebQueueBar']);
    expect(typeof mod.WebQueueBar).toBe('function');
  });

  it.each([
    ['without onSignOut', false],
    ['with onSignOut', true],
  ])('renders nothing %s and calls no callback', async (_name, withSignOut) => {
    const { WebQueueBar } = require('./WebQueueBar') as { WebQueueBar: Bar };
    const onRefresh = jest.fn();
    const onSignOut = jest.fn();
    const view = await render(createElement(WebQueueBar as never, withSignOut ? { onRefresh, onSignOut } : { onRefresh }));
    expect(view.toJSON()).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onSignOut).not.toHaveBeenCalled();
    await view.unmount();
  });
});
