import { isAuthApiError, isAuthSessionMissingError } from '@supabase/supabase-js';

const DEAD_SESSION_CODES = ['session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'user_not_found'];

/**
 * True only when Auth says the session is gone for good (A-29): cookies may be expired and the access-changed notice
 * shown. Transient failures (network, 5xx, 429, unknown, non-auth errors, null) are not dead: never sign out on them.
 */
export function isDeadSession(error: unknown): boolean {
  if (isAuthSessionMissingError(error)) return true;
  if (!isAuthApiError(error)) return false;
  return error.status === 401 || error.status === 403 || DEAD_SESSION_CODES.includes(error.code ?? '');
}
