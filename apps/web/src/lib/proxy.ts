// The thin proxy behind /api/v1: the browser talks to one origin, so the session
// cookie and the API's Origin check work as they are. Both bodies are streamed,
// which keeps event streams live.
import { ERROR_STATUS, type ErrorCode } from '@codearbiter/shared';

// X-Forwarded-For is left out on purpose: a client can set it to anything.
const REQUEST_HEADERS = ['accept', 'content-type', 'cookie', 'idempotency-key', 'origin', 'user-agent'];
const RESPONSE_HEADERS = [
  'cache-control',
  'content-type',
  'idempotent-replay',
  'retry-after',
  'x-accel-buffering',
  'x-content-type-options',
  'x-request-id',
];

/** The API address for a request path, or null if the path is not under /api/v1. */
export function targetUrl(api: string, pathname: string, search: string): URL | null {
  const url = new URL(api);
  // Assigning the path cannot change the host, and resolves any dot segments.
  url.pathname = pathname;
  url.search = search;
  return url.pathname.startsWith('/api/v1/') ? url : null;
}

/** Copies only what the API needs. It never adds a header, so an Origin cannot be invented. */
export function requestHeaders(incoming: Headers): Headers {
  const headers = new Headers({ 'accept-encoding': 'identity' });
  for (const name of REQUEST_HEADERS) {
    const value = incoming.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

export function responseHeaders(upstream: Headers): Headers {
  const headers = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.get(name);
    if (value !== null) headers.set(name, value);
  }
  // One header each: joining cookies with a comma would break them.
  for (const cookie of upstream.getSetCookie()) headers.append('set-cookie', cookie);
  return headers;
}

function failure(code: ErrorCode, message: string): Response {
  const requestId = crypto.randomUUID();
  return Response.json(
    { error: { code, message, details: [], requestId } },
    { status: ERROR_STATUS[code], headers: { 'cache-control': 'no-store', 'x-request-id': requestId } },
  );
}

export async function forward(request: Request, api: string): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const url = targetUrl(api, pathname, search);
  if (!url) return failure('NOT_FOUND', 'Not found');
  try {
    const upstream = await fetch(url, {
      method: request.method,
      headers: requestHeaders(request.headers),
      body: request.body,
      // Required by Node to send a body while it is still arriving.
      duplex: 'half',
      // A client that leaves must free its stream at the API.
      signal: request.signal,
      redirect: 'manual',
      cache: 'no-store',
    } as RequestInit);
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders(upstream.headers),
    });
  } catch {
    return failure('SERVICE_UNAVAILABLE', 'The service is temporarily unavailable');
  }
}
