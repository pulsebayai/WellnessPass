// 02 step 17r (A-29): isDeadSession decides when a missing user means "the session is gone for good" (cookies may be
// expired, access-changed notice) versus a transient failure (keep every cookie, never sign out).
// Real auth-js error classes (re-exported by @supabase/supabase-js 2.119.2), so the guards see genuine instances.
import { describe, expect, it } from 'vitest';
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from '@supabase/supabase-js';
import { isDeadSession } from './auth-errors';

const dead: Array<[string, unknown]> = [
  ['AuthApiError 401', new AuthApiError('invalid JWT', 401, 'bad_jwt')],
  ['AuthApiError 403', new AuthApiError('forbidden', 403, undefined)],
  ['AuthApiError 400 refresh_token_not_found', new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found')],
  ['AuthApiError 400 refresh_token_already_used', new AuthApiError('Already Used', 400, 'refresh_token_already_used')],
  ['AuthApiError 404 user_not_found', new AuthApiError('User not found', 404, 'user_not_found')],
  ['AuthApiError session_not_found', new AuthApiError('Session not found', 403, 'session_not_found')],
  ['AuthApiError 400 session_not_found (code alone decides)', new AuthApiError('Session not found', 400, 'session_not_found')],
  ['AuthSessionMissingError', new AuthSessionMissingError()],
];

const notDead: Array<[string, unknown]> = [
  ['AuthRetryableFetchError status 0 (network)', new AuthRetryableFetchError('fetch failed', 0)],
  ['AuthRetryableFetchError 503', new AuthRetryableFetchError('Service Unavailable', 503)],
  ['AuthApiError 500', new AuthApiError('Internal Server Error', 500, 'unexpected_failure')],
  ['AuthApiError 429 over_request_rate_limit', new AuthApiError('Too many requests', 429, 'over_request_rate_limit')],
  ['AuthApiError 400 without a dead-session code', new AuthApiError('Bad request', 400, 'validation_failed')],
  ['AuthUnknownError', new AuthUnknownError('unexpected', new Error('boom'))],
  ['new Error()', new Error()],
  ['plain object shaped like a 401 (not an AuthError)', { name: 'AuthApiError', status: 401, message: 'invalid JWT' }],
  ['null', null],
  ['undefined', undefined],
];

describe('isDeadSession (A-29)', () => {
  it.each(dead)('%s → true', (_label, error) => {
    expect(isDeadSession(error)).toBe(true);
  });

  it.each(notDead)('%s → false', (_label, error) => {
    expect(isDeadSession(error)).toBe(false);
  });
});
