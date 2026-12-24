// The browser's API client. Replies are checked against the shared contracts.
import { ApiError, type ErrorCode, type ErrorDetail } from '@codearbiter/shared';
import type { z } from 'zod';

export type RequestErrorCode = ErrorCode | 'NETWORK_ERROR' | 'BAD_RESPONSE';

export class ApiRequestError extends Error {
  readonly code: RequestErrorCode;
  readonly details: ErrorDetail[];
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: RequestErrorCode,
    message: string,
    options: { details?: ErrorDetail[]; retryAfterSeconds?: number | undefined } = {},
  ) {
    super(message);
    this.code = code;
    this.details = options.details ?? [];
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export async function errorFrom(response: Response): Promise<ApiRequestError> {
  const parsed = ApiError.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return new ApiRequestError('BAD_RESPONSE', `The server answered ${response.status}`);
  }
  const retryAfter = Number(response.headers.get('retry-after'));
  const { code, message, details } = parsed.data.error;
  return new ApiRequestError(code, message, {
    details,
    retryAfterSeconds: retryAfter > 0 ? retryAfter : undefined,
  });
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

async function send(path: string, { method = 'GET', body, headers = {} }: Options): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
    });
  } catch {
    throw new ApiRequestError('NETWORK_ERROR', 'The server could not be reached');
  }
  if (!response.ok) throw await errorFrom(response);
  return response;
}

export async function api<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
  options: Options = {},
): Promise<z.output<Schema>> {
  const response = await send(path, options);
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new ApiRequestError('BAD_RESPONSE', 'The server sent an unexpected reply');
  return parsed.data;
}

/** For replies without a body. */
export async function apiVoid(path: string, options: Options): Promise<void> {
  await send(path, options);
}
