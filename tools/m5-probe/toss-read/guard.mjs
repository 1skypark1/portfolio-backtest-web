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

// Parts that mark order-writing, money-movement, account-change or auth paths.
// Each path segment is lower-cased and stripped of every separator ("-", "_", ".", case),
// then searched for these parts as SUBSTRINGS. That catches run-together and decorated forms:
// "placeorder", "ORDERCANCEL", "currencyexchange", "oauth2token", "v1cancel", "withdrawals",
// "cancellation", "modifications". Stems are used on purpose ("modif", "regist", "conver").
// False positives are accepted (the probe is a measurement tool); false negatives are not.
export const BLOCKED_PARTS = [
  'order', // also blocks "reorder", "conditional-orders"; the read-only names below are exempt
  'place',
  'purchas', // purchase, purchases
  'create',
  'new',
  'submit',
  'execute',
  'confirm',
  'approve',
  'send',
  'cancel',
  'modif', // modify, modification
  'amend',
  'replace',
  'delete',
  'remove',
  'update',
  'updat',
  'upsert',
  'regist', // register, registration
  'subscri', // subscribe, subscription
  'apply',
  'applic', // application
  'conver', // convert, conversion
  'reissue',
  'issue',
  'remit',
  'liquidat',
  'buy',
  'sell',
  'trade',
  'trading',
  'exchange',
  'transfer',
  'withdraw',
  'deposit',
  'pay',
  'oauth',
  'token',
  'auth', // auth, authorize, authorization
  'login',
  'logout',
  'signin',
  'signup',
  'session',
  'revoke',
  'refresh',
  'grant',
  'key',
  'secret',
  'password',
  'passwd',
  'credential',
];

// Read-only segments that contain a blocked part. They are exempt ONLY on an exact match
// of the whole segment (case and separators ignored); "orders" is allowed but
// "orders-cancel" or "conditional-orders" are not. These are the read paths listed in
// docs/m5/research.md 1.7: GET orders (list), orderbook, trades, buying-power,
// sellable-quantity and exchange-rate.
export const READ_SEGMENTS = new Set([
  'orders',
  'orderbook',
  'trades',
  'buyingpower',
  'sellablequantity',
  'exchangerate',
  'exchangerates',
]);

// In an identifier label (endpoint id, OpenAPI operationId, e.g. "get-order", "getBuyingPower")
// these read-only phrases are removed before the same substring search, so labels of the
// allowed read paths pass while "place-order" or "cancelOrder" do not.
const READ_LABEL_PHRASES = ['buyingpower', 'sellablequantity', 'exchangerates', 'exchangerate', 'orderbook', 'orders', 'trades', 'order'];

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
  'x-host',
  'via',
  'max-forwards',
]);

const SEGMENT = /^[A-Za-z0-9_.~-]{1,64}$/;
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

const squash = (text) => String(text).toLowerCase().replace(/[^a-z0-9]/g, '');
const firstPart = (squashed) => BLOCKED_PARTS.find((w) => squashed.includes(w)) ?? null;

/** Return the blocked part found in one URL path segment, or null. */
export function blockedWordInSegment(segment) {
  const squashed = squash(segment);
  if (READ_SEGMENTS.has(squashed)) return null;
  return firstPart(squashed);
}

/** Same search for an identifier label; the read-only phrases are removed first. */
export function blockedWordInLabel(label) {
  let squashed = squash(label);
  if (squashed.includes('reorder')) return 'reorder';
  // A space breaks the join, so removing a phrase cannot create a new blocked part.
  for (const phrase of READ_LABEL_PHRASES) squashed = squashed.split(phrase).join(' ');
  return firstPart(squashed);
}

/**
 * Check a URL path (split on "/") or a single parameter name. Path parameter placeholders
 * such as {orderId} are values, not segments, and are skipped.
 */
export function blockedWordIn(text, { label = false } = {}) {
  if (label) return blockedWordInLabel(text);
  for (const seg of String(text).split('/')) {
    if (!seg || /^\{[^{}]*\}$/.test(seg)) continue;
    const w = blockedWordInSegment(seg);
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
    n.startsWith('x-original-') ||
    n.startsWith('x-rewrite-') ||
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
