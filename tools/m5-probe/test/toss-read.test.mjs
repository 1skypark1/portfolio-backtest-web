import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAllowed, validateEndpoint, validateBaseUrl, validateHeaderName, GuardError } from '../toss-read/guard.mjs';
import { guardedGet, NetworkError } from '../toss-read/http.mjs';
import { parseConfig } from '../toss-read/config.mjs';
import { summarize, revealField } from '../toss-read/redact.mjs';
import { candidatesFromSpec } from '../toss-read/spec.mjs';
import { main } from '../toss-read/cli.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Obviously fake, low-entropy stand-ins. None of these is a real credential.
const TOKEN = 'not-a-real-token-AAAA';
const ACCOUNT = 'acct-fake-0001';
const HDRVAL = 'hdr-fake-0001';

const BASE = 'https://api.tossinvest.com';
const rawConfig = (extra = {}) => ({
  baseUrl: BASE,
  auth: { header: 'Authorization', scheme: 'Bearer' },
  extraHeaders: { 'X-Fake-Header': 'FAKE_HEADER_ENV' },
  params: { accountId: 'FAKE_ACCOUNT_ENV' },
  endpoints: [
    { id: 'balance', path: '/v1/accounts/{accountId}/balance' },
    { id: 'holdings', path: '/v1/accounts/{accountId}/holdings', query: ['market'] },
    { id: 'clock', path: '/v1/clock' },
  ],
  ...extra,
});
const config = () => parseConfig(rawConfig());
const env = () => ({ TOSS_ACCESS_TOKEN: TOKEN, FAKE_HEADER_ENV: HDRVAL, FAKE_ACCOUNT_ENV: ACCOUNT });

function harness(responder) {
  const calls = [];
  const lines = [];
  const outDir = mkdtempSync(join(tmpdir(), 'm5probe-'));
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return responder(url, init, calls.length);
  };
  const io = {
    env: env(),
    fetchImpl,
    out: (s) => lines.push(s),
    err: (s) => lines.push(s),
    outDir,
    sleep: async () => {},
    now: () => new Date('2026-11-04T00:00:00Z'),
  };
  return { calls, lines, outDir, io };
}
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function withConfigFile(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'm5cfg-'));
  const path = join(dir, 'config.json');
  (await import('node:fs')).writeFileSync(path, JSON.stringify(rawConfig()));
  return fn(path);
}

test('every method other than GET is rejected by the guard', () => {
  const c = config();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get', undefined, null]) {
    assert.throws(
      () => assertAllowed({ method, endpointId: 'clock' }, c.endpoints, c.baseUrl),
      (e) => e instanceof GuardError && /not allowed/.test(e.message),
      String(method),
    );
  }
  assert.equal(assertAllowed({ method: 'GET', endpointId: 'clock' }, c.endpoints, c.baseUrl).method, 'GET');
});

test('guardedGet sends only GET, never follows redirects, and refuses a caller-supplied other method', async () => {
  const calls = [];
  const fetchImpl = async (u, i) => (calls.push({ u, i }), json(200, {}));
  const c = config();
  await assert.rejects(
    guardedGet({ fetchImpl, config: c, request: { endpointId: 'clock', method: 'POST' }, token: TOKEN }),
    GuardError,
  );
  assert.equal(calls.length, 0, 'fetch must not be reached for a non-GET');
  await guardedGet({ fetchImpl, config: c, request: { endpointId: 'clock' }, token: TOKEN });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].i.method, 'GET');
  assert.equal(calls[0].i.redirect, 'manual');
});

test('paths outside the allow list are rejected before any request', async () => {
  const c = config();
  for (const id of ['orders', 'clock/../orders', '', undefined]) {
    assert.throws(() => assertAllowed({ method: 'GET', endpointId: id }, c.endpoints, c.baseUrl), GuardError);
  }
  const { calls, io, lines } = harness(() => json(200, {}));
  await withConfigFile(async (p) => {
    const code = await main(['call', 'place-order', '--config', p], io);
    assert.equal(code, 2);
  });
  assert.equal(calls.length, 0);
  assert.match(lines.join('\n'), /not in the allow list/);
});

test('order-writing, money-movement and auth path segments cannot enter the allow list', () => {
  const bad = [
    '/oauth2/token',
    '/OAuth2/Token',
    '/api/v1/oauth2/token',
    '/api/v1/orders/{id}/cancel',
    '/api/v1/orders/{orderId}/modify',
    '/api/v1/orders/{orderId}/Cancel',
    '/api/v1/orders/place',
    '/api/v1/orders/create',
    '/api/v1/orders/new',
    '/api/v1/order',
    '/v1/place-order',
    '/v1/placeOrder',
    '/v1/PlaceOrder',
    '/v1/trading/buy',
    '/v1/order-cancel',
    '/v1/exchange/rate',
    '/v1/exchange',
    '/v1/transfer',
    '/v1/withdraw',
    '/v1/deposit',
    '/v1/api-keys',
    '/v1/apiKey',
    '/v1/login',
    '/v1/accounts/{accountId}/sell',
    // run-together and decorated forms
    '/placeorder',
    '/ORDERCANCEL',
    '/currencyexchange',
    '/oauth2token',
    '/refreshtoken',
    '/accesstokens',
    '/v1cancel',
    // plural and noun forms
    '/withdrawals',
    '/purchase',
    '/purchases',
    '/deposits',
    '/transfers',
    '/cancels',
    '/api/v1/orders/{id}/cancellation',
    '/api/v1/orders/{id}/modification',
    '/api/v1/orders/{id}/modifications',
    '/api/v1/orders/{id}/amendments',
    // verbs that were missing from the first list
    '/api/v1/accounts/delete',
    '/api/v1/accounts/update',
    '/api/v1/accounts/register',
    '/api/v1/accounts/convert',
    '/api/v1/accounts/reissue',
    '/api/v1/accounts/remit',
    '/api/v1/accounts/liquidate',
    '/api/v1/accounts/subscribe',
    '/api/v1/accounts/apply',
    // a read-only name does not exempt anything but its exact self
    '/api/v1/orders-cancel',
    '/api/v1/conditional-orders',
    '/api/v1/orders/cancel-all',
    '/api/v1/exchange-rate-convert',
    '/api/v1/buying-power/update',
  ];
  for (const path of bad) {
    assert.throws(() => validateEndpoint({ id: 'x', path }), GuardError, path);
  }
  assert.throws(() => validateEndpoint({ id: 'cancel-order-list', path: '/v1/list' }), GuardError, 'id');
  assert.throws(() => validateEndpoint({ id: 'place-order', path: '/v1/list' }), GuardError, 'id');
  assert.throws(() => validateEndpoint({ id: 'x', path: '/v1/exchange-rate/exchange' }), GuardError, 'exchange after rate');
  assert.throws(() => validateEndpoint({ id: 'x', path: '/v1/list', query: ['orderId'] }), GuardError, 'query');
  assert.doesNotThrow(() => validateEndpoint({ id: 'balance', path: '/v1/accounts/{accountId}/balance' }));
});

test('read-only paths that merely contain a write word as a substring are allowed', () => {
  const ok = [
    ['buying-power', '/api/v1/buying-power'],
    ['sellable-quantity', '/api/v1/sellable-quantity'],
    ['exchange-rate', '/api/v1/exchange-rate'],
    ['get-exchange-rate', '/api/v1/Exchange-Rate'],
    ['get-exchange-rate-quote', '/api/v1/exchangeRate'],
    ['orders', '/api/v1/orders'],
    ['order-detail', '/api/v1/orders/{orderId}'],
    ['orderbook', '/api/v1/orderbook'],
    ['holdings', '/api/v1/holdings'],
    ['accounts', '/api/v1/accounts'],
    ['prices', '/api/v1/prices'],
    ['trades', '/api/v1/trades'],
    ['commissions', '/api/v1/commissions'],
    ['candles', '/api/v1/candles'],
    ['stocks', '/api/v1/stocks/{symbol}/warnings'],
    ['market-calendar-kr', '/api/v1/market-calendar/KR'],
    ['sellable-quantity-2', '/api/v1/Sellable-Quantity'],
    ['exchange-rates', '/api/v1/exchange_rates'],
    ['price-limits', '/api/v1/price-limits'],
    ['market-calendar-us', '/api/v1/market-calendar/US'],
  ];
  for (const [id, path] of ok) {
    assert.doesNotThrow(() => validateEndpoint({ id, path: path }), path);
  }
  // Still GET only: listing orders does not make a write possible.
  const c = parseConfig(rawConfig({ endpoints: [{ id: 'orders', path: '/api/v1/orders' }] }));
  assert.throws(() => assertAllowed({ method: 'POST', endpointId: 'orders' }, c.endpoints, c.baseUrl), /not allowed/);
  assert.equal(assertAllowed({ method: 'GET', endpointId: 'orders' }, c.endpoints, c.baseUrl).url, `${BASE}/api/v1/orders`);
});

test('the base URL path gets the same segment check, and cannot carry dot segments or escapes', () => {
  for (const url of [
    'https://api.tossinvest.com/oauth2/token',
    'https://api.tossinvest.com/api/orders/cancel',
    'https://api.tossinvest.com/v1/placeOrder',
    'https://api.tossinvest.com/a/%2e%2e/b',
    'https://api.tossinvest.com//x',
  ]) {
    assert.throws(() => validateBaseUrl(url), GuardError, url);
  }
  assert.equal(validateBaseUrl('https://api.tossinvest.com/api/'), 'https://api.tossinvest.com/api');
  assert.equal(validateBaseUrl('https://api.tossinvest.com/api/v1/'), 'https://api.tossinvest.com/api/v1');
});

test('headers that could change the method, host or credentials are refused in the config and again before sending', async () => {
  const names = [
    'X-HTTP-Method-Override',
    'x-http-method',
    'X-Method-Override',
    'Host',
    'Authorization',
    'authorization',
    'Content-Type',
    'Content-Length',
    'Cookie',
    'Transfer-Encoding',
    'Proxy-Authorization',
    'X-Forwarded-Host',
    'Accept',
    'X-Original-Method',
    'X-Original-URL',
    'X-Rewrite-URL',
    'X-Host',
    'Via',
    'Max-Forwards',
  ];
  for (const name of names) {
    assert.throws(() => parseConfig(rawConfig({ extraHeaders: { [name]: 'FAKE_HEADER_ENV' } })), GuardError, name);
    assert.throws(() => validateHeaderName(name, { authHeader: 'Authorization' }), GuardError, name);
    const cfg = config();
    await assert.rejects(
      guardedGet({ fetchImpl: async () => json(200, {}), config: cfg, request: { endpointId: 'clock' }, token: TOKEN, extraHeaders: { [name]: 'x' } }),
      GuardError,
      `send ${name}`,
    );
  }
  // A custom credential header cannot be overwritten through extraHeaders, in any letter case.
  assert.throws(
    () => parseConfig(rawConfig({ auth: { header: 'X-Api-Token', scheme: '' }, extraHeaders: { 'x-api-token': 'FAKE_HEADER_ENV' } })),
    GuardError,
  );
  // The credential header itself may be Authorization, but not a method-changing header.
  assert.doesNotThrow(() => parseConfig(rawConfig()));
  assert.throws(() => parseConfig(rawConfig({ auth: { header: 'X-HTTP-Method-Override', scheme: '' } })), GuardError);
  assert.doesNotThrow(() => parseConfig(rawConfig({ extraHeaders: { 'X-Tossinvest-Account': 'FAKE_HEADER_ENV' } })));
});

test('malformed paths, parameters and queries are refused', () => {
  for (const path of ['/v1/a?x=1', '/v1/a#f', '/v1/a//b', '/v1/../b', '/v1/%2e%2e', 'v1/a', '/v1/{', '/v1/a b', '/v1/한글']) {
    assert.throws(() => validateEndpoint({ id: 'x', path }), GuardError, path);
  }
  const c = config();
  const run = (extra) => () => assertAllowed({ method: 'GET', ...extra }, c.endpoints, c.baseUrl);
  assert.throws(run({ endpointId: 'balance' }), /missing/); // path param not provided
  for (const bad of ['../x', 'a/b', 'a%2fb', '..', '', 'a b']) {
    assert.throws(run({ endpointId: 'balance', params: { accountId: bad } }), GuardError, bad);
  }
  assert.throws(run({ endpointId: 'holdings', params: { accountId: 'a1' }, query: { other: '1' } }), /not declared/);
  const ok = run({ endpointId: 'holdings', params: { accountId: 'a1' }, query: { market: 'US' } })();
  assert.equal(ok.url, `${BASE}/v1/accounts/a1/holdings?market=US`);
  assert.equal(ok.template, '/v1/accounts/{accountId}/holdings'); // output uses the template, not the value
});

test('the token can only be sent to a tossinvest.com https host', () => {
  for (const url of [
    'http://api.tossinvest.com',
    'https://evil.example.com',
    'https://tossinvest.com.evil.example.com',
    'https://eviltossinvest.com',
    'https://user:pw@api.tossinvest.com',
    'https://api.tossinvest.com:8443',
    'https://api.tossinvest.com?x=1',
    'not a url',
    '',
  ]) {
    assert.throws(() => validateBaseUrl(url), GuardError, url);
  }
  assert.equal(validateBaseUrl('https://api.tossinvest.com/'), 'https://api.tossinvest.com');
  assert.equal(validateBaseUrl('https://tossinvest.com'), 'https://tossinvest.com');
});

test('a failure while reading the response body is reported as a NetworkError', async () => {
  const cfg = config();
  const brokenBody = {
    status: 200,
    text: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); },
  };
  await assert.rejects(
    guardedGet({ fetchImpl: async () => brokenBody, config: cfg, request: { endpointId: 'clock' }, token: TOKEN }),
    (err) => err instanceof NetworkError && err.code === 'ECONNRESET',
  );
});

test('config holds env var names, never values', () => {
  assert.throws(() => parseConfig(rawConfig({ params: { accountId: 'a-real-looking-value-123' } })), GuardError);
  assert.throws(() => parseConfig(rawConfig({ extraHeaders: { X: 'TOSS_ACCESS_TOKEN' } })), GuardError);
  assert.throws(() => parseConfig(rawConfig({ endpoints: [] })), /empty/);
});

for (const [status, body, label] of [
  [403, { code: 'ip-not-allowed' }, '403 ip-not-allowed'],
  [403, { message: 'denied' }, '403 without a code'],
  [401, { code: 'unauthorized' }, '401'],
]) {
  test(`${label} stops run-all immediately with no retry`, async () => {
    const { calls, lines, io } = harness(() => json(status, body));
    const code = await withConfigFile((p) => main(['run-all', '--config', p], io));
    assert.equal(code, 3);
    assert.equal(calls.length, 1, 'exactly one request; no retry, no further endpoints');
    const text = lines.join('\n');
    assert.match(text, /STOP/);
    if (label.includes('ip-not-allowed')) assert.match(text, /ip-not-allowed/);
    if (status === 401) assert.match(text, /one token per client/);
  });
}

test('a single call also does not retry on 403', async () => {
  const { calls, io } = harness(() => json(403, { code: 'ip-not-allowed' }));
  const code = await withConfigFile((p) => main(['call', 'clock', '--config', p], io));
  assert.equal(code, 3);
  assert.equal(calls.length, 1);
});

test('a redirect is refused, not followed', async () => {
  const { calls, io, lines } = harness(
    () => new Response(null, { status: 302, headers: { location: 'https://evil.example.com/x' } }),
  );
  const code = await withConfigFile((p) => main(['call', 'clock', '--config', p], io));
  assert.equal(code, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.doesNotMatch(lines.join('\n'), /evil\.example/);
});

test('secrets never reach stdout, stderr or the saved summary, even if the server echoes them', async () => {
  const body = {
    echoedToken: TOKEN,
    echoedAccount: ACCOUNT,
    message: `bad token ${TOKEN} for ${ACCOUNT} via ${HDRVAL}`,
    cash: 1234567.89,
    holdings: [{ symbol: 'QLD', quantity: 42, marketValue: 98765.43 }],
  };
  for (const status of [200, 403, 401, 500]) {
    const { lines, io, outDir } = harness(() => json(status, body));
    await withConfigFile((p) => main(['run-all', '--save', '--config', p], io));
    const all = lines.join('\n');
    for (const secret of [TOKEN, ACCOUNT, HDRVAL]) assert.ok(!all.includes(secret), `status ${status}: ${secret}`);
    for (const value of ['1234567', '98765', 'QLD']) assert.ok(!all.includes(value), `value ${value}`);
    if (status === 200) {
      const files = readdirSync(outDir);
      assert.ok(files.length >= 1);
      for (const f of files) {
        const content = readFileSync(join(outDir, f), 'utf8');
        for (const secret of [TOKEN, ACCOUNT, HDRVAL, '1234567', '98765', 'QLD']) {
          assert.ok(!content.includes(secret), `${f} leaked ${secret}`);
        }
        assert.match(content, /holdings/); // field names are kept
      }
    }
  }
});

test('the token is not sent anywhere but the Authorization header and the URL has no account value in output', async () => {
  const { calls, lines, io } = harness(() => json(200, { ok: true }));
  await withConfigFile((p) => main(['call', 'balance', '--config', p], io));
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].init.headers['X-Fake-Header'], HDRVAL);
  assert.ok(!calls[0].url.includes(TOKEN));
  assert.ok(!lines.join('\n').includes(ACCOUNT));
  assert.match(lines.join('\n'), /GET \/v1\/accounts\/\{accountId\}\/balance -> 200/);
});

test('a network failure is reported without the URL', async () => {
  const { lines, io } = harness(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', message: `${BASE}/v1/accounts/${ACCOUNT}` } });
  });
  const code = await withConfigFile((p) => main(['call', 'balance', '--config', p], io));
  assert.equal(code, 4);
  const text = lines.join('\n');
  assert.match(text, /ENOTFOUND/);
  assert.ok(!text.includes(ACCOUNT) && !text.includes('tossinvest'));
});

test('credentials cannot be passed as options and a missing token stops before any call', async () => {
  const { calls, io, lines } = harness(() => json(200, {}));
  assert.equal(await main(['call', 'clock', '--token', 'x'], io), 2);
  const noToken = { ...io, env: {} };
  const code = await withConfigFile((p) => main(['call', 'clock', '--config', p], noToken));
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
  assert.match(lines.join('\n'), /TOSS_ACCESS_TOKEN is not set/);
});

test('dry-run sends nothing', async () => {
  const { calls, io, lines } = harness(() => json(200, {}));
  const code = await withConfigFile((p) => main(['run-all', '--dry-run', '--config', p], io));
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  assert.match(lines.join('\n'), /DRY-RUN GET \/v1\/clock/);
});

test('summaries contain shapes only', () => {
  const s = summarize({
    cash: 1234567.89,
    name: 'Alice Example',
    active: true,
    note: null,
    items: [
      { symbol: 'QLD', qty: 3 },
      { symbol: 'SSO', qty: 5, extra: 'x' },
    ],
    '9876543210': 'account-keyed',
    byTicker: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`T${i}`, { v: i }])),
  });
  const text = JSON.stringify(s);
  for (const v of ['1234567', 'Alice', 'QLD', 'SSO', '9876543210', 'account-keyed']) assert.ok(!text.includes(v), v);
  assert.equal(s.cash, 'number');
  assert.equal(s.name, 'string(len 13)');
  assert.equal(s.items._count, 2);
  assert.deepEqual(Object.keys(s.items._items).sort(), ['extra', 'qty', 'symbol']);
  assert.equal(s.byTicker._keys, 80);
});

test('from-spec lists GET endpoints and excludes write-verb paths', () => {
  const spec = {
    servers: [{ url: 'https://api.tossinvest.com' }],
    paths: {
      '/v1/accounts/{accountId}/balance': { get: { operationId: 'getBalance', parameters: [{ in: 'path', name: 'accountId' }] } },
      '/v1/quotes': { get: { operationId: 'listQuotes', parameters: [{ in: 'query', name: 'symbol', required: true }] } },
      '/v1/orders': { get: { operationId: 'listOrders' }, post: { operationId: 'placeOrder' } },
      '/v1/orders/{orderId}': { delete: { operationId: 'cancelOrder' } },
      '/v1/orders/{orderId}/cancel': { get: { operationId: 'cancelPreview' } },
      '/v1/buying-power': { get: { operationId: 'getBuyingPower' } },
    },
  };
  const r = candidatesFromSpec(spec);
  assert.deepEqual(r.endpoints.map((e) => e.id), ['get-balance', 'list-quotes', 'list-orders', 'get-buying-power']);
  assert.equal(r.endpoints[1].skipInRunAll, true);
  assert.deepEqual(r.excluded, ['/v1/orders/{orderId}/cancel']);
  assert.equal(r.nonGetOperationsSkipped, 2);
  assert.deepEqual(r.pathParams, ['accountId']);
  for (const e of r.endpoints) assert.doesNotThrow(() => validateEndpoint(e));
});

test('from-spec ids stay within the guard limit after prefix and suffix, and stay unique', () => {
  const long = 'getVeryLongOperationNameThatKeepsGoingAndGoingForeverAndEver';
  const paths = {
    '/v1/a': { get: { operationId: long } },
    '/v1/b': { get: { operationId: `${long}X` } }, // same 41-char prefix: needs a suffix
    '/v1/c': { get: { operationId: `${long}Y` } },
    '/v1/d': { get: { operationId: '123456789012345678901234567890123456789012345678901234567890' } }, // digit start: prefix
  };
  const r = candidatesFromSpec({ paths });
  assert.equal(r.endpoints.length, 4);
  const ids = r.endpoints.map((e) => e.id);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids) {
    assert.ok(id.length <= 41, `${id} (${id.length})`);
    assert.doesNotMatch(id, /-$/);
  }
  for (const e of r.endpoints) assert.doesNotThrow(() => validateEndpoint(e), e.id);
  assert.match(ids[3], /^e-/);
});

test('ticker-like and account-like keys are masked in summaries', () => {
  const s = summarize({
    AAPL: { qty: 1 },
    QLD: { qty: 2 },
    BRK2: { qty: 3 },
    Q3: 1,
    '005930': { qty: 4 },
    accountSeq: 1,
    holdings: [],
    marketValue: 1,
  });
  const text = JSON.stringify(s);
  for (const v of ['AAPL', 'QLD', 'BRK2', 'Q3', '005930']) assert.ok(!text.includes(v), v);
  assert.deepEqual(Object.keys(s).filter((k) => !k.startsWith('<key#')).sort(), ['accountSeq', 'holdings', 'marketValue']);
  assert.equal(Object.keys(s).filter((k) => k.startsWith('<key#')).length, 5);
});

test('--reveal prints only short integers of the one named sequence field', async () => {
  const body = {
    accounts: [
      { accountSeq: 1, accountNumber: 123, balance: 77, name: 'Alice' },
      { accountSeq: 2, accountNumber: 456 },
      { accountSeq: 1234 }, // 4 digits: withheld
      { accountSeq: '12345678901' }, // long string: withheld
      { accountSeq: 1.5 }, // not an integer: withheld
      { accountSeq: -3 }, // negative: withheld
      { accountSeq: '7' },
    ],
    cash: 999999,
  };
  const { lines, io } = harness(() => json(200, body));
  assert.equal(await withConfigFile((p) => main(['call', 'clock', '--reveal', 'accountSeq', '--config', p], io)), 0);
  const text = lines.join('\n');
  assert.match(text, /revealed accountSeq: 1, 2, 7 \(4 withheld/);
  for (const v of ['1234', '12345678901', '1.5', '-3', '999999', 'Alice', '456', '77']) {
    // 'shape' lines print field names and types only; check no value leaked outside it
    assert.ok(!text.replace(/revealed accountSeq: 1, 2, 7/, '').includes(`: ${v}`) && !new RegExp(`\\b${v.replace('.', '\\.')}\\b`).test(text.replace(/\(4 withheld[^)]*\)/, '')), v);
  }
  // Without the flag nothing is revealed.
  const plain = harness(() => json(200, body));
  await withConfigFile((p) => main(['call', 'clock', '--config', p], plain.io));
  assert.doesNotMatch(plain.lines.join('\n'), /revealed/);
});

test('--reveal rejects other fields, several fields and a missing name; the saved summary never has revealed values', async () => {
  for (const argv of [
    ['--reveal', 'quantity'],
    ['--reveal', 'accountNumber'],
    ['--reveal', 'balance'],
    ['--reveal'],
    ['--reveal', 'accountSeq', '--reveal', 'otherSeq'],
  ]) {
    const { calls, io, lines } = harness(() => json(200, {}));
    const code = await withConfigFile((p) => main(['call', 'clock', ...argv, '--config', p], io));
    assert.equal(code, 2, argv.join(' '));
    assert.equal(calls.length, 0, 'refused before any request');
    assert.match(lines.join('\n'), /--reveal/);
  }
  assert.deepEqual(revealField('{"quantity":5}', 'quantity'), { values: [], withheld: 0 });
  assert.deepEqual(revealField('not json', 'accountSeq'), { values: [], withheld: 0 });
  // A distinctive value: it appears on screen (the opt-in) but never in the saved summary.
  const { io, outDir, lines } = harness(() => json(200, { accountSeq: 987, nested: { accountSeq: 654 } }));
  await withConfigFile((p) => main(['call', 'clock', '--save', '--reveal', 'accountSeq', '--config', p], io));
  assert.match(lines.join('\n'), /revealed accountSeq: 987, 654/);
  const saved = readdirSync(outDir);
  assert.ok(saved.length >= 1);
  for (const f of saved) {
    const content = readFileSync(join(outDir, f), 'utf8');
    assert.ok(!content.includes('987') && !content.includes('654'), `${f} holds a revealed value`);
    assert.match(content, /accountSeq/); // the field name is still recorded
  }
});

test('run-all waits at least 1.1 s between calls (ACCOUNT group allows 1 request per second)', async () => {
  const gaps = [];
  const { io } = harness(() => json(200, {}));
  io.sleep = async (ms) => gaps.push(ms);
  await withConfigFile((p) => main(['run-all', '--config', p], io));
  assert.ok(gaps.length >= 1 && gaps.every((g) => g >= 1100), String(gaps));
});

test('source lint: only http.mjs calls fetch, and non-GET method names live only in the guard (and the offline spec reader)', () => {
  const dir = join(ROOT, 'toss-read');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    if (f !== 'http.mjs') assert.doesNotMatch(src, /\bfetch\s*\(/, `${f} must not call fetch`);
    if (f !== 'guard.mjs' && f !== 'spec.mjs') assert.doesNotMatch(src, /['"`](POST|PUT|PATCH|DELETE)['"`]/i, `${f} names a write method`);
    assert.doesNotMatch(src, /process\.env\.TOSS|writeFileSync\([^)]*token/i, `${f} touches the token`);
  }
  const http = readFileSync(join(dir, 'http.mjs'), 'utf8');
  assert.equal((http.match(/\bfetchImpl\s*\(/g) ?? []).length, 1, 'one request site');
  assert.match(http, /assertAllowed\(/);
});

test('owner-local output is ignored by git', () => {
  const gi = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n');
  for (const p of ['out/', 'toss-read/config.local.json', 'device-check/.state/', 'node_modules/']) {
    assert.ok(gi.includes(p), p);
  }
  assert.ok(!existsSync(join(ROOT, 'toss-read', 'config.local.json')));
});
