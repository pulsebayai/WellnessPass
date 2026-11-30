// Step 11: nothing sensitive (PIN, phone, tokens) leaves the app in Sentry events or breadcrumbs.
import { describe, expect, it } from 'vitest';
import { scrubEvent } from './scrub';

describe('scrubEvent', () => {
  it('redacts sensitive keys anywhere in the event', () => {
    const e = scrubEvent({
      request: { data: { phone: '+919000000001', pin: '482915', note: 'ok' }, headers: { authorization: 'Bearer abc', apikey: 'k' } },
      extra: { nested: { access_token: 't', refresh_token: 'r', pin_hash: 'h' } },
    });
    expect(e.request.data).toEqual({ phone: '[redacted]', pin: '[redacted]', note: 'ok' });
    expect(e.request.headers).toEqual({ authorization: '[redacted]', apikey: '[redacted]' });
    expect(e.extra.nested).toEqual({ access_token: '[redacted]', refresh_token: '[redacted]', pin_hash: '[redacted]' });
  });

  it('masks Indian mobile numbers and 6-digit PIN-like values inside free text and breadcrumbs', () => {
    const e = scrubEvent({
      message: 'login failed for +91 90000 00001 and 9000000002',
      breadcrumbs: [{ message: 'POST pin-login {"phone":"9000000001","pin":"482915"}', data: { url: '/functions/v1/pin-login' } }],
    });
    expect(e.message).toBe('login failed for [phone] and [phone]');
    expect(e.breadcrumbs[0]!.message).not.toMatch(/9000000001|482915/);
    expect(e.breadcrumbs[0]!.data.url).toBe('/functions/v1/pin-login');
  });

  it('returns the same shape and does not throw on null/undefined/cycles', () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => scrubEvent(a)).not.toThrow();
    expect(scrubEvent(null)).toBeNull();
  });
});
