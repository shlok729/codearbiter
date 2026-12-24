import { ApiRequestError, type RequestErrorCode } from './api';

const MESSAGES: Partial<Record<RequestErrorCode, string>> = {
  UNAUTHENTICATED: 'Your session has ended. Log in again.',
  INVALID_CREDENTIALS: 'Wrong email or password.',
  REGISTRATION_DISABLED: 'Registration is closed on this server.',
  ORIGIN_REJECTED:
    'The server rejected this address. Open the site at the address it is configured for.',
  PAYLOAD_TOO_LARGE: 'That is too large.',
  LANGUAGE_NOT_AVAILABLE: 'That language is not available yet.',
  VERSION_IMMUTABLE: 'A published version cannot be changed.',
  SERVICE_UNAVAILABLE: 'The service is temporarily unavailable. Try again shortly.',
  NETWORK_ERROR: 'The server could not be reached. Check your connection and try again.',
};

/** One sentence for a person, without the field details. */
export function errorMessage(error: unknown): string {
  if (!(error instanceof ApiRequestError)) return 'Something went wrong.';
  if (error.code === 'RATE_LIMITED') {
    const wait = error.retryAfterSeconds;
    return wait ? `Too many requests. Try again in ${wait} s.` : 'Too many requests. Try again shortly.';
  }
  return MESSAGES[error.code] ?? error.message;
}

export function errorDetails(error: unknown): string[] {
  if (!(error instanceof ApiRequestError)) return [];
  return error.details.map(({ path, message }) => (path ? `${path}: ${message}` : message));
}
