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

// Words that mark order-writing, money-movement or auth paths. They are matched against
// whole path SEGMENTS, never against substrings, so read-only paths such as
// "buying-power", "sellable-quantity", "exchange-rate" and the plural "orders"
// (GET lists orders; the method is pinned to GET anyway) stay usable.
//
// A segment is blocked when (case-insensitive):
//   - the whole segment, with separators removed, is in BLOCKED_SEGMENTS, or
//   - any word inside it (split on "-", "_", ".", digits-to-letters and camelCase) is in
//     BLOCKED_WORDS. "place-order", "placeOrder" and "orders-cancel" are caught this way.
// "exchange" directly followed by "rate(s)" is exempt (see RATE_WORDS).
export const BLOCKED_WORDS = new Set([
  'order', // singular: the plural "orders" is the read-only listing
  'place',
  'create',
  'new',
  'submit',
  'execute',
  'confirm',
  'approve',
  'send',
  'cancel',
  'modify',
  'amend',
  'replace',
  'reorder',
  'buy',
  'sell',
  'trade',
  'trading',
  'exchange',
  'transfer',
  'withdraw',
  'deposit',
  'pay',
  'payment',
  'payments',
  'token',
  'tokens',
  'oauth',
  'oauth2',
  'auth',
  'authorize',
  'authorization',
  'login',
  'logout',
  'revoke',
  'key',
  'keys',
  'secret',
  'secrets',
  'password',
  'credential',
  'credentials',
]);

// Whole-segment matches after removing separators (catches "oauth2", "apikey", "clientsecret").
export const BLOCKED_SEGMENTS = new Set(['oauth', 'oauth2', 'token', 'tokens', 'apikey', 'apikeys', 'clientsecret', 'accesstoken']);

// "exchange" alone is a currency-exchange (money movement) word, but the quote "exchange-rate"
// is read-only: the word is skipped when it is directly followed by "rate" or "rates".
const RATE_WORDS = new Set(['rate', 'rates']);

// Only these host suffixes can receive the access token. The docs host is
// openapi.tossinvest.com; the real API host is unverified, so anything else stops the
// probe instead of sending a token to an unknown place.
export const ALLOWED_HOST_SUFFIX = 'tossinvest.com';

// Header names that must never be set through the config: they could change the HTTP
// method (override headers), the target host, the credentials, or the framing of a request.
const FORBIDDEN_HEADER_EXACT = new Set([
  'host',
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'origin',
  'referer',
  'forwarded',
  'te',
  'trailer',
  'upgrade',
  'connection',
  'transfer-encoding',
  'expect',
  'accept',
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
]);

const SEGMENT = /^[A-Za-z0-9_.~-]{1,64}$/;
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

function wordsOf(segment) {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Return the blocked word found in one path segment or identifier, or null. */
export function blockedWordInSegment(segment, { label = false } = {}) {
  const squashed = String(segment).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (BLOCKED_SEGMENTS.has(squashed)) return squashed;
  const words = wordsOf(String(segment));
  for (const [i, w] of words.entries()) {
    if (w === 'exchange' && RATE_WORDS.has(words[i + 1])) continue;
    // In a label (endpoint id, operationId) the noun "order" is harmless ("get-order"); in a URL path it is not.
    if (label && w === 'order') continue;
    if (BLOCKED_WORDS.has(w)) return w;
    const bare = w.replace(/\d+$/, '');
    if (bare && BLOCKED_WORDS.has(bare)) return bare;
  }
  return null;
}

/** Check a path (split on "/") or a single identifier. Path parameter placeholders are skipped. */
export function blockedWordIn(text, { label = false } = {}) {
  for (const seg of String(text).split('/')) {
    if (!seg || /^\{[^{}]*\}$/.test(seg)) continue;
    const w = blockedWordInSegment(seg, { label });
    if (w) return w;
  }
  return null;
}

/** Validate a header name taken from the config. `authHeader` is the credential header. */
export function validateHeaderName(name, { isAuth = false, authHeader = null } = {}) {
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(name)) {
    throw new GuardError('header name is not valid');
  }
  const n = name.toLowerCase();
  const forbidden =
    FORBIDDEN_HEADER_EXACT.has(n) ||
    n.startsWith('content-') ||
    n.startsWith('proxy-') ||
    n.startsWith('sec-') ||
    n.startsWith('x-forwarded-') ||
    /method|override/.test(n);
  // The credential header itself may be "Authorization"; nothing else on the forbidden list.
  if (forbidden && !(isAuth && n === 'authorization')) {
    throw new GuardError(`header "${name}" is not allowed (it could change the method, host, credentials or framing)`);
  }
  if (!isAuth && authHeader && n === String(authHeader).toLowerCase()) {
    throw new GuardError(`header "${name}" would overwrite the credential header`);
  }
  return name;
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
  const word = blockedWordIn(path) ?? blockedWordIn(id, { label: true });
  if (word) {
    throw new GuardError(`endpoint "${id}": order/auth/money-movement path is not allowed (matched "${word}")`);
  }
  if (!Array.isArray(query) || query.some((q) => typeof q !== 'string' || !PARAM_NAME.test(q))) {
    throw new GuardError(`endpoint "${id}": query must be a list of parameter names`);
  }
  const qword = query.map((q) => blockedWordIn(q)).find(Boolean);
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
  if (/[%\\]|\/\.\.?(\/|$)/.test(String(baseUrl))) {
    throw new GuardError('baseUrl must not contain %, backslashes or dot segments');
  }
  // The base path takes part in every request URL, so it gets the same checks as an endpoint path.
  if (/[\\%]/.test(u.pathname) || u.pathname.includes('//') || /(^|\/)\.\.?(\/|$)/.test(u.pathname)) {
    throw new GuardError('baseUrl path must not contain backslashes, %, // or dot segments');
  }
  const pathWord = blockedWordIn(u.pathname);
  if (pathWord) {
    throw new GuardError(`baseUrl path is not allowed (matched "${pathWord}")`);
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
