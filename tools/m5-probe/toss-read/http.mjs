// The only module that calls fetch(). Every request goes through assertAllowed()
// first, uses GET, never follows redirects (a redirect could carry the token to
// another host) and is never retried.
import { assertAllowed, ALLOWED_METHOD } from './guard.mjs';

const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,40}$/;
const MAX_BODY = 1_000_000;

export class NetworkError extends Error {
  constructor(code) {
    // Never include the URL or the original message: they can hold path parameters.
    super(`network error (${code})`);
    this.name = 'NetworkError';
    this.code = code;
  }
}

export function classify(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate-limited';
  if (status >= 300 && status < 400) return 'redirect-refused';
  if (status >= 500) return 'server-error';
  return 'client-error';
}

/** Statuses after which no further call is made in this run. */
export const FATAL = new Set(['unauthorized', 'forbidden', 'rate-limited', 'redirect-refused', 'server-error']);

/**
 * @param deps.fetchImpl injected for tests; defaults to global fetch
 * @param request {endpointId, params, query}
 * @param auth {header, scheme, token}; extraHeaders: {name: value}
 */
export async function guardedGet({ fetchImpl = fetch, config, request, token, extraHeaders = {}, timeoutMs = 15000 }) {
  const target = assertAllowed({ method: ALLOWED_METHOD, ...request }, config.endpoints, config.baseUrl);
  const headerName = config.auth.header;
  if (!HEADER_NAME.test(headerName)) throw new Error('auth.header is not a valid header name');
  const headers = { Accept: 'application/json' };
  headers[headerName] = config.auth.scheme ? `${config.auth.scheme} ${token}` : token;
  for (const [name, value] of Object.entries(extraHeaders)) {
    if (!HEADER_NAME.test(name)) throw new Error('extraHeaders has an invalid header name');
    headers[name] = value;
  }
  let res;
  try {
    res = await fetchImpl(target.url, {
      method: target.method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new NetworkError(e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown');
  }
  const text = (await res.text()).slice(0, MAX_BODY);
  return { status: res.status, kind: classify(res.status), text, template: target.template };
}
