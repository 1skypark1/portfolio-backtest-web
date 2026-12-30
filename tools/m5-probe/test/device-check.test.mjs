import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, validateOrigin, isAllowedPushEndpoint, classifyVerifyError, PUSH_BODY, PUSH_FIELDS, BIND_HOST } from '../device-check/server.mjs';
import { makeIconPng } from '../device-check/icon.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://host-a.example-tailnet.ts.net';
const RPID = 'host-a.example-tailnet.ts.net';

// ---- minimal CBOR encoder, just enough for a "none" attestation and a COSE key ----
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  };
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('unsupported');
}

/** A software passkey: enough of an authenticator to exercise the server's verification. */
function makeAuthenticator() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = randomBytes(16);
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const rpIdHash = (rp) => createHash('sha256').update(rp).digest();
  const counter = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  return {
    credId,
    create({ challenge, origin = ORIGIN, rp = RPID }) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }));
      const idLen = Buffer.alloc(2);
      idLen.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpIdHash(rp), Buffer.from([0x45]), counter(0), Buffer.alloc(16), idLen, credId, cose]);
      const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return {
        id: credId.toString('base64url'),
        rawId: credId.toString('base64url'),
        type: 'public-key',
        clientExtensionResults: {},
        response: { clientDataJSON: clientDataJSON.toString('base64url'), attestationObject: attestationObject.toString('base64url'), transports: ['internal'] },
      };
    },
    get({ challenge, origin = ORIGIN, rp = RPID, count = 1 }) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
      const authData = Buffer.concat([rpIdHash(rp), Buffer.from([0x05]), counter(count)]);
      const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]), privateKey);
      return {
        id: credId.toString('base64url'),
        rawId: credId.toString('base64url'),
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: clientDataJSON.toString('base64url'),
          authenticatorData: authData.toString('base64url'),
          signature: signature.toString('base64url'),
        },
      };
    },
  };
}

const openServers = new Set();
after(() => openServers.forEach((srv) => srv.closeAllConnections() || srv.close()));

async function boot(extra = {}) {
  const sent = [];
  const app = createApp({
    origin: ORIGIN,
    sendNotification: async (sub, payload, opts) => {
      if (extra.pushError) throw Object.assign(new Error('push failed'), { statusCode: extra.pushError });
      sent.push({ sub, payload, opts });
    },
    ...extra.app,
  });
  const addr = await app.listen(0);
  openServers.add(app.server);
  const call = (method, path, { body, headers = {}, origin = ORIGIN, host } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const h = { host: host ?? `127.0.0.1:${addr.port}`, ...headers };
      if (method === 'POST') {
        if (origin) h.origin = origin;
        h['content-type'] = 'application/json';
      }
      const req = http.request({ host: BIND_HOST, port: addr.port, method, path, headers: h, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(raw.toString('utf8'));
          } catch {
            /* not json */
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  return { app, addr, call, sent, close: () => new Promise((r) => (app.server.close(r), app.server.closeAllConnections())) };
}

test('binds to 127.0.0.1 only; the source offers no other host', async () => {
  const t = await boot();
  assert.equal(t.addr.address, '127.0.0.1');
  await t.close();
  const src = readFileSync(join(ROOT, 'device-check/server.mjs'), 'utf8');
  assert.equal(BIND_HOST, '127.0.0.1');
  assert.equal((src.match(/server\.listen\(/g) ?? []).length, 1);
  assert.match(src, /server\.listen\(port, BIND_HOST/);
  assert.doesNotMatch(src, /0\.0\.0\.0|'::'|process\.env\.(HOST|BIND)/);
});

test('origin must be https without path or port', () => {
  assert.equal(validateOrigin('https://host-a.example-tailnet.ts.net'), ORIGIN);
  for (const bad of ['', 'http://x.ts.net', 'https://x.ts.net/path', 'https://x.ts.net:8443', 'https://u:p@x.ts.net', 'nope']) {
    assert.throws(() => validateOrigin(bad), Error, bad);
  }
});

test('static files carry a strict CSP, icons are valid PNGs, other paths are 404', async () => {
  const t = await boot();
  const index = await t.call('GET', '/');
  assert.equal(index.status, 200);
  assert.match(index.headers['content-security-policy'], /script-src 'self'/);
  assert.doesNotMatch(index.raw.toString(), /<script(?![^>]*src=)[^>]*>/, 'no inline script');
  for (const p of ['/app.js', '/sw.js', '/style.css', '/manifest.webmanifest']) assert.equal((await t.call('GET', p)).status, 200, p);
  for (const size of [180, 192, 512]) {
    const icon = await t.call('GET', `/icon-${size}.png`);
    assert.equal(icon.status, 200);
    assert.deepEqual([...icon.raw.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  assert.equal((await t.call('GET', '/icon-999.png')).status, 404);
  for (const p of ['/server.mjs', '/../server.mjs', '/..%2fserver.mjs', '/.state/state.json', '/public/app.js']) {
    assert.equal((await t.call('GET', p)).status, 404, p);
  }
  assert.ok(makeIconPng(16).length > 50);
  await t.close();
});

test('wrong Host is refused and cross-origin writes are refused', async () => {
  const t = await boot();
  assert.equal((await t.call('GET', '/', { host: 'evil.example.com' })).status, 421);
  assert.equal((await t.call('POST', '/api/webauthn/auth/options', { body: {}, origin: null })).status, 403);
  assert.equal((await t.call('POST', '/api/webauthn/auth/options', { body: {}, origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await t.call('POST', '/api/webauthn/auth/options', { body: {} })).status, 200);
  await t.close();
});

async function register(t, authn, overrides = {}) {
  const o = await t.call('POST', '/api/webauthn/register/options', { body: {} });
  assert.equal(o.status, 200);
  assert.equal(o.json.options.rp.id, RPID);
  assert.equal(o.json.options.authenticatorSelection.userVerification, 'required');
  const response = authn.create({ challenge: o.json.options.challenge, ...overrides });
  return t.call('POST', '/api/webauthn/register/verify', { body: { flowId: o.json.flowId, response, context: 'standalone', ms: 1200 } });
}

test('passkey register and authenticate end to end, with a session cookie', async () => {
  const t = await boot();
  const authn = makeAuthenticator();
  const reg = await register(t, authn);
  assert.equal(reg.json.ok, true, JSON.stringify(reg.json));

  const o = await t.call('POST', '/api/webauthn/auth/options', { body: {} });
  const verify = await t.call('POST', '/api/webauthn/auth/verify', {
    body: { flowId: o.json.flowId, response: authn.get({ challenge: o.json.options.challenge }), context: 'standalone', ms: 800 },
  });
  assert.equal(verify.json.ok, true, JSON.stringify(verify.json));
  const cookie = verify.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await t.call('GET', '/api/session')).json.authenticated, false);
  assert.equal((await t.call('GET', '/api/session', { headers: { cookie: cookie.split(';')[0] } })).json.authenticated, true);

  // the same flow cannot be replayed
  const replay = await t.call('POST', '/api/webauthn/auth/verify', {
    body: { flowId: o.json.flowId, response: authn.get({ challenge: o.json.options.challenge, count: 2 }), context: 'standalone' },
  });
  assert.equal(replay.json.ok, false);
  assert.match(replay.json.error, /flow/);

  const s = (await t.call('GET', '/api/summary')).json;
  assert.equal(s.credentials.length, 1);
  assert.equal(s.credentials[0].counter, 1);
  assert.deepEqual(s.events.map((e) => [e.type, e.ok]), [['passkey-register', true], ['passkey-auth', true]]);
  assert.ok(!JSON.stringify(s).includes(authn.credId.toString('base64url')), 'credential id is masked');
  await t.close();
});

test('registration and authentication fail for a wrong origin, wrong RP and unknown credential', async () => {
  const t = await boot();
  const a = makeAuthenticator();
  assert.equal((await register(t, a, { origin: 'https://evil.example.com' })).json.ok, false);
  assert.equal((await register(t, a, { rp: 'evil.example.com' })).json.ok, false);
  assert.equal((await register(t, a)).json.ok, true);

  const stranger = makeAuthenticator();
  const o = await t.call('POST', '/api/webauthn/auth/options', { body: {} });
  const unknown = await t.call('POST', '/api/webauthn/auth/verify', {
    body: { flowId: o.json.flowId, response: stranger.get({ challenge: o.json.options.challenge }), context: 'browser' },
  });
  assert.equal(unknown.json.ok, false);
  assert.equal(unknown.headers['set-cookie'], undefined);

  const o2 = await t.call('POST', '/api/webauthn/auth/options', { body: {} });
  const badOrigin = await t.call('POST', '/api/webauthn/auth/verify', {
    body: { flowId: o2.json.flowId, response: a.get({ challenge: o2.json.options.challenge, origin: 'https://evil.example.com' }), context: 'browser' },
  });
  assert.equal(badOrigin.json.ok, false);
  const o3 = await t.call('POST', '/api/webauthn/auth/options', { body: {} });
  const wrongChallenge = await t.call('POST', '/api/webauthn/auth/verify', {
    body: { flowId: o3.json.flowId, response: a.get({ challenge: Buffer.from('other').toString('base64url') }), context: 'browser' },
  });
  assert.equal(wrongChallenge.json.ok, false);
  await t.close();
});

const SUB = { endpoint: 'https://web.push.apple.com/abc-fake-endpoint', keys: { p256dh: 'p256dh-fake-0001', auth: 'auth-fake-0001' } };

test('push payload is a fixed whitelist with no amounts, whatever the request says', async () => {
  const t = await boot();
  assert.equal((await t.call('POST', '/api/push/test', { body: {} })).status, 400, 'no subscription yet');
  assert.equal((await t.call('POST', '/api/push/subscribe', { body: { subscription: { ...SUB, endpoint: 'http://insecure.example.invalid/x' } } })).status, 400);
  assert.equal((await t.call('POST', '/api/push/subscribe', { body: { subscription: SUB, context: 'standalone' } })).json.ok, true);

  const r = await t.call('POST', '/api/push/test', { body: { body: '잔고 1,234,567원', title: 'QLD 100주 매수', amount: 5 } });
  assert.equal(r.json.ok, true);
  assert.equal(t.sent.length, 1);
  const payload = JSON.parse(t.sent[0].payload);
  assert.deepEqual(Object.keys(payload).sort(), [...PUSH_FIELDS].sort());
  assert.equal(payload.body, PUSH_BODY);
  assert.equal(PUSH_BODY, '검토할 계획이 있습니다');
  assert.doesNotMatch(payload.body + payload.title, /\d/);
  assert.match(payload.id, /^[A-Za-z0-9_-]{12}$/);
  assert.equal(t.sent[0].opts.vapidDetails.subject, ORIGIN, 'no e-mail address is sent to the push service by default');
  await t.close();
});

test('push receipt is recorded with latency, and a gone subscription is dropped', async () => {
  const t = await boot();
  await t.call('POST', '/api/push/subscribe', { body: { subscription: SUB } });
  const r = await t.call('POST', '/api/push/test', { body: {} });
  assert.equal((await t.call('POST', '/api/push/received', { body: { id: 'unknown-id' } })).status, 404);
  assert.equal((await t.call('POST', '/api/push/received', { body: { id: r.json.id, context: 'unknown' } })).json.ok, true);
  const s = (await t.call('GET', '/api/summary')).json;
  assert.equal(s.pushes.length, 1);
  assert.ok(s.pushes[0].latencyMs >= 0);
  const txt = JSON.stringify(s);
  assert.ok(!txt.includes('push.example.invalid') && !txt.includes('p256dh-fake') && !txt.includes(r.json.id), 'no endpoint, key or full id in summary');
  await t.close();

  const gone = await boot({ pushError: 410 });
  await gone.call('POST', '/api/push/subscribe', { body: { subscription: SUB } });
  const failed = await gone.call('POST', '/api/push/test', { body: {} });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.status, 410);
  assert.equal((await gone.call('GET', '/api/summary')).json.subscribed, false);
  await gone.close();
});

test('observations are sanitized and reset clears state', async () => {
  const t = await boot();
  await t.call('POST', '/api/observe', { body: { label: 'banner:locked<script>', ok: true, context: 'standalone' } });
  assert.equal((await t.call('POST', '/api/observe', { body: { label: '' } })).status, 400);
  let s = (await t.call('GET', '/api/summary')).json;
  assert.equal(s.events[0].label, 'banner:lockedscript');
  await t.call('POST', '/api/reset', { body: {} });
  s = (await t.call('GET', '/api/summary')).json;
  assert.deepEqual([s.events.length, s.credentials.length, s.subscribed], [0, 0, false]);
  await t.close();
});

test('the state file is created owner-only and survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm5dc-'));
  const file = join(dir, '.state', 'state.json');
  const a = await boot({ app: { stateFile: file } });
  await a.call('POST', '/api/push/subscribe', { body: { subscription: SUB } });
  await a.close();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const b = await boot({ app: { stateFile: file } });
  assert.equal((await b.call('GET', '/api/summary')).json.subscribed, true);
  await b.close();
});

test('a corrupt or unreadable state file throws instead of being overwritten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm5dc-corrupt-'));
  try {
    const file = join(dir, 'state.json');
    writeFileSync(file, '{not-json');
    await assert.rejects(() => boot({ app: { stateFile: file } }));
    assert.equal(readFileSync(file, 'utf8'), '{not-json', 'corrupt file must not be overwritten');
    const dirPath = join(dir, 'is-a-dir');
    mkdirSync(dirPath);
    await assert.rejects(() => boot({ app: { stateFile: dirPath } }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a push receipt arriving while sendNotification is still in flight is recorded instead of 404', async () => {
  let resolveSend;
  let sentId;
  const t = await boot({
    app: {
      sendNotification: (_sub, payload) => {
        sentId = JSON.parse(payload).id;
        return new Promise((r) => { resolveSend = r; });
      },
    },
  });
  try {
    await t.call('POST', '/api/push/subscribe', { body: { subscription: SUB } });
    const sending = t.call('POST', '/api/push/test', { body: {} });
    while (!sentId) await new Promise((r) => setTimeout(r, 5));
    const receipt = await t.call('POST', '/api/push/received', { body: { id: sentId, context: 'standalone' } });
    assert.equal(receipt.status, 200);
    resolveSend();
    assert.equal((await sending).status, 200);
  } finally {
    resolveSend?.();
    await t.close();
  }
});

test('push subscriptions are accepted only for the known push services', async () => {
  for (const ok of [
    'https://web.push.apple.com/abc',
    'https://api.sandbox.push.apple.com/abc',
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://WEB.PUSH.APPLE.COM:443/abc',
  ]) {
    assert.equal(isAllowedPushEndpoint(ok), true, ok);
  }
  for (const bad of [
    'http://web.push.apple.com/abc',
    'https://push.apple.com.evil.example/abc',
    'https://evil.example/push.apple.com',
    'https://evilpush.apple.com.example/abc',
    'https://web.push.apple.com@evil.example/abc',
    'https://user:pw@web.push.apple.com/abc',
    'https://web.push.apple.com:8443/abc',
    'https://127.0.0.1/abc',
    'https://localhost/abc',
    'https://push.example.invalid/abc',
    'https://notfcm.googleapis.com/abc',
    'https://fcm.googleapis.com.evil.example/abc',
    'https://apple.com/abc',
    'not a url',
    '',
  ]) {
    assert.equal(isAllowedPushEndpoint(bad), false, bad);
  }
  const t = await boot();
  const post = (endpoint) => t.call('POST', '/api/push/subscribe', { body: { subscription: { ...SUB, endpoint } } });
  assert.equal((await post('https://evil.example/x')).status, 400);
  assert.equal((await t.call('GET', '/api/summary')).json.subscribed, false);
  assert.equal((await post('https://fcm.googleapis.com/fcm/send/abc')).json.ok, true);
  await t.close();
});

test('verification errors are stored and returned as classification codes only, never library text or host names', async () => {
  const t = await boot();
  const a = makeAuthenticator();
  const r = await register(t, a, { origin: 'https://leak-check.example-tailnet.ts.net' });
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, 'origin-mismatch');
  const r2 = await register(t, a, { rp: 'evil.example.com' });
  assert.equal(r2.json.error, 'rp-id-mismatch');
  const s = (await t.call('GET', '/api/summary')).json;
  const text = JSON.stringify(s);
  assert.ok(!text.includes('leak-check') && !text.includes('example-tailnet') && !text.includes('evil.example'));
  assert.deepEqual(s.events.map((e) => e.error), ['origin-mismatch', 'rp-id-mismatch']);
  assert.equal(classifyVerifyError(new Error('Unexpected registration response challenge "x", expected "y"')), 'challenge-mismatch');
  assert.equal(classifyVerifyError(new Error('anything host-a.tail1234.ts.net')), 'verification-failed');
  await t.close();
});

test('a ts.net host name inside stored events is masked in the summary', async () => {
  const t = await boot();
  t.app.state.data.events.push({ t: 'x', type: 'old', ok: false, context: 'browser', error: 'bad origin https://host-a.tail1234.ts.net/x' });
  const text = JSON.stringify((await t.call('GET', '/api/summary')).json);
  assert.ok(!text.includes('host-a') && !text.includes('tail1234'));
  assert.match(text, /host\.<tailnet>\.ts\.net/);
  await t.close();
});

test('a stored subscription that is not on a known push service is dropped before any send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm5dc-'));
  const file = join(dir, '.state', 'state.json');
  const a = await boot({ app: { stateFile: file } });
  await a.call('POST', '/api/push/subscribe', { body: { subscription: SUB } });
  // Simulate a state file written by an older version that accepted any https endpoint.
  a.app.state.data.subscription.endpoint = 'https://evil.example/collect';
  a.app.state.save();
  await a.close();
  const b = await boot({ app: { stateFile: file } });
  assert.equal((await b.call('GET', '/api/summary')).json.subscribed, true);
  const r = await b.call('POST', '/api/push/test', { body: {} });
  assert.equal(r.status, 400);
  assert.equal(b.sent.length, 0, 'sendNotification must not be reached');
  assert.equal((await b.call('GET', '/api/summary')).json.subscribed, false);
  await b.close();
});
