import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAllowed, validateEndpoint, validateBaseUrl, GuardError } from '../toss-read/guard.mjs';
import { guardedGet } from '../toss-read/http.mjs';
import { parseConfig } from '../toss-read/config.mjs';
import { summarize } from '../toss-read/redact.mjs';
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

test('order, money-movement and auth paths cannot enter the allow list', () => {
  const bad = [
    '/v1/orders',
    '/v1/accounts/{accountId}/orders',
    '/v1/accounts/{accountId}/orders/{orderId}',
    '/v1/place-order',
    '/v1/placeOrder',
    '/v1/trading/buy',
    '/v1/order-cancel',
    '/v1/orders/{orderId}/modify',
    '/v1/exchange/rate',
    '/oauth/token',
    '/v1/transfer',
    '/v1/withdraw',
    '/v1/api-keys',
  ];
  for (const path of bad) {
    assert.throws(() => validateEndpoint({ id: 'x', path }), GuardError, path);
  }
  assert.throws(() => validateEndpoint({ id: 'order-list', path: '/v1/list' }), GuardError, 'id');
  assert.doesNotThrow(() => validateEndpoint({ id: 'balance', path: '/v1/accounts/{accountId}/balance' }));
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

test('from-spec lists GET endpoints and excludes order paths', () => {
  const spec = {
    servers: [{ url: 'https://api.tossinvest.com' }],
    paths: {
      '/v1/accounts/{accountId}/balance': { get: { operationId: 'getBalance', parameters: [{ in: 'path', name: 'accountId' }] } },
      '/v1/quotes': { get: { operationId: 'listQuotes', parameters: [{ in: 'query', name: 'symbol', required: true }] } },
      '/v1/orders': { get: { operationId: 'listOrders' }, post: { operationId: 'placeOrder' } },
      '/v1/orders/{orderId}': { delete: { operationId: 'cancelOrder' } },
    },
  };
  const r = candidatesFromSpec(spec);
  assert.deepEqual(r.endpoints.map((e) => e.id), ['get-balance', 'list-quotes']);
  assert.equal(r.endpoints[1].skipInRunAll, true);
  assert.deepEqual(r.excluded, ['/v1/orders']);
  assert.equal(r.nonGetOperationsSkipped, 2);
  assert.deepEqual(r.pathParams, ['accountId']);
  for (const e of r.endpoints) assert.doesNotThrow(() => validateEndpoint(e));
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
