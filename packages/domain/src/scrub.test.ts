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

  it('masks unspaced E.164 numbers the app itself uses, including in DB error text and JSON', () => {
    const e = scrubEvent({
      message: 'duplicate key: Key (phone_e164)=(+919000000001) already exists',
      extra: { body: '{"phone":"+919000000001"}', plain: '919000000001', cookies: 'sb-x=1', session_token: 'abc' },
    });
    expect(e.message).not.toMatch(/9000000001/);
    expect(e.extra.body).not.toMatch(/9000000001/);
    expect(e.extra.plain).not.toMatch(/9000000001/);
    expect(e.extra.cookies).toBe('[redacted]');
    expect(e.extra.session_token).toBe('[redacted]');
  });

  it('does not mangle ordinary long numbers that are not phones', () => {
    expect(scrubEvent({ message: 'order 1234567890123 total 4500' }).message).toBe('order 1234567890123 total 4500');
  });

  // 02 step 18: temporary-PIN fields from reset / create / pin-change requests (D-21, D-28).
  it('redacts PIN-like keys: tempPin, newPin, currentPin, temp_pin in request bodies, extra and breadcrumb data', () => {
    const e = scrubEvent({
      request: { data: { tempPin: '482915', newPin: '482916', currentPin: '482917', temp_pin: '482918', note: 'ok' } },
      extra: { body: { tempPin: '482915', temp_pin: '482918' }, newPin: '482916' },
      breadcrumbs: [{ message: 'POST console-admin', data: { currentPin: '482917', tempPin: '482915', url: '/functions/v1/console-admin' } }],
    });
    expect(e.request.data.tempPin).toBe('[redacted]');
    expect(e.request.data).toEqual({ tempPin: '[redacted]', newPin: '[redacted]', currentPin: '[redacted]', temp_pin: '[redacted]', note: 'ok' });
    expect(e.extra).toEqual({ body: { tempPin: '[redacted]', temp_pin: '[redacted]' }, newPin: '[redacted]' });
    expect(e.breadcrumbs[0]!.data).toEqual({ currentPin: '[redacted]', tempPin: '[redacted]', url: '/functions/v1/console-admin' });
    expect(JSON.stringify(e)).not.toMatch(/48291[5-8]/);
  });

  it('returns the same shape and does not throw on null/undefined/cycles', () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => scrubEvent(a)).not.toThrow();
    expect(scrubEvent(null)).toBeNull();
  });
});
