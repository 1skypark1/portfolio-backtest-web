// Request guard for the read-only Toss probe.
// Every outgoing request must pass assertAllowed() first. The guard is the only
// place that knows which methods and paths are acceptable; http.mjs calls it
// right before the request is sent, and the tests prove that nothing else can send a request.

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
  }
}

// Only this method is ever allowed.
export const ALLOWED_METHOD = 'GET';

// Segments that mark order, money-movement, or auth paths. A path containing any of
// these is rejected even if it is (wrongly) listed in the allow list.
// Matching is on lower-cased text with separators ignored, so "place-order",
// "placeOrder" and "orders" are all caught.
export const BLOCKED_WORDS = [
  'order',
  'trade',
  'trading',
  'buy',
  'sell',
  'cancel',
  'modify',
  'amend',
  'replace',
  'exchange',
  'transfer',
  'withdraw',
  'deposit',
  'payment',
  'token',
  'oauth',
  'auth',
  'login',
  'logout',
  'revoke',
  'key',
  'secret',
];

// Only these host suffixes can receive the access token. The docs host is
// openapi.tossinvest.com; the real API host is unverified, so anything else stops the
// probe instead of sending a token to an unknown place.
export const ALLOWED_HOST_SUFFIX = 'tossinvest.com';

const SEGMENT = /^[A-Za-z0-9_.~-]{1,64}$/;
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

const normalizeForBlock = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function blockedWordIn(text) {
  const n = normalizeForBlock(text);
  return BLOCKED_WORDS.find((w) => n.includes(w)) ?? null;
}

/** Validate one allow-list entry from the config. Throws GuardError on any problem. */
export function validateEndpoint(ep) {
  if (!ep || typeof ep !== 'object') throw new GuardError('endpoint entry must be an object');
  const { id, path, query = [] } = ep;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(id)) {
    throw new GuardError(`endpoint id "${id}" must be lower-case letters, digits and "-"`);
  }
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new GuardError(`endpoint "${id}": path must start with "/"`);
  }
  if (/[?#\\%]/.test(path) || path.includes('//') || path.includes('..')) {
    throw new GuardError(`endpoint "${id}": path must not contain ? # \\ % // or ..`);
  }
  const segments = path.split('/').slice(1);
  if (segments.some((s) => s === '')) throw new GuardError(`endpoint "${id}": empty path segment`);
  for (const s of segments) {
    const m = /^\{([^{}]+)\}$/.exec(s);
    if (m) {
      if (!PARAM_NAME.test(m[1])) throw new GuardError(`endpoint "${id}": bad path parameter "${s}"`);
    } else if (!SEGMENT.test(s) || s.includes('{') || s.includes('}')) {
      throw new GuardError(`endpoint "${id}": bad path segment "${s}"`);
    }
  }
  const word = blockedWordIn(path) ?? blockedWordIn(id);
  if (word) {
    throw new GuardError(`endpoint "${id}": order/auth/money-movement path is not allowed (matched "${word}")`);
  }
  if (!Array.isArray(query) || query.some((q) => typeof q !== 'string' || !PARAM_NAME.test(q))) {
    throw new GuardError(`endpoint "${id}": query must be a list of parameter names`);
  }
  const qword = query.map(blockedWordIn).find(Boolean);
  if (qword) throw new GuardError(`endpoint "${id}": query name matched blocked word "${qword}"`);
  return { id, path, query, segments };
}

export function validateBaseUrl(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new GuardError('baseUrl is not a valid URL');
  }
  if (u.protocol !== 'https:') throw new GuardError('baseUrl must use https');
  if (u.username || u.password || u.search || u.hash) {
    throw new GuardError('baseUrl must not contain credentials, a query or a fragment');
  }
  if (u.port) throw new GuardError('baseUrl must not set a port');
  const host = u.hostname.toLowerCase();
  if (!(host === ALLOWED_HOST_SUFFIX || host.endsWith(`.${ALLOWED_HOST_SUFFIX}`))) {
    throw new GuardError(
      `baseUrl host must be ${ALLOWED_HOST_SUFFIX} or a subdomain (got "${host}"). ` +
        'If the real API host differs, stop and ask the repository agent to review the change.',
    );
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

/**
 * Resolve an allow-list endpoint to a concrete request after checking everything.
 * `request.method` is checked against GET here, which is what makes a non-GET impossible.
 * `endpoints` must be validated entries. `params` supply path parameter values.
 */
export function assertAllowed(request, endpoints, baseUrl) {
  const { method, endpointId, params = {}, query = {} } = request;
  if (method !== ALLOWED_METHOD) {
    throw new GuardError(`method ${String(method)} is not allowed; only ${ALLOWED_METHOD}`);
  }
  const ep = endpoints.find((e) => e.id === endpointId);
  if (!ep) throw new GuardError(`endpoint "${String(endpointId)}" is not in the allow list`);
  // Re-validate on every call: an entry mutated after load must not slip through.
  validateEndpoint(ep);
  const base = validateBaseUrl(baseUrl);

  const path = ep.segments
    .map((seg) => {
      const m = /^\{(.+)\}$/.exec(seg);
      if (!m) return seg;
      const v = params[m[1]];
      if (typeof v !== 'string' || !SEGMENT.test(v) || v === '.' || v === '..') {
        throw new GuardError(`path parameter "${m[1]}" is missing or has characters outside [A-Za-z0-9_.~-]`);
      }
      return encodeURIComponent(v);
    })
    .join('/');

  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (!ep.query.includes(k)) throw new GuardError(`query "${k}" is not declared for endpoint "${ep.id}"`);
    if (typeof v !== 'string' || v.length > 64 || /[\u0000-\u001f]/.test(v)) {
      throw new GuardError(`query "${k}" has an invalid value`);
    }
    search.set(k, v);
  }
  const qs = search.toString();
  const url = `${base}/${path}${qs ? `?${qs}` : ''}`;
  const parsed = new URL(url);
  if (parsed.origin !== new URL(base).origin) throw new GuardError('resolved URL left the base origin');
  return { method: ALLOWED_METHOD, url, template: ep.path };
}
