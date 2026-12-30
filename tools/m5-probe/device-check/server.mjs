#!/usr/bin/env node
// Device check: a throwaway server for measuring WebAuthn passkeys, home-screen
// detection and Web Push on an iPhone, behind Tailscale Serve.
// It binds to 127.0.0.1 only and handles no account data.
//
//   DEVICE_CHECK_ORIGIN=https://<machine>.<tailnet>.ts.net npm run device-check
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import webpush from 'web-push';
import { createState } from './state.mjs';
import { makeIconPng } from './icon.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, 'public');

// The only address this server ever listens on. There is deliberately no option for it.
export const BIND_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;

// Push content is fixed: no amounts, no custom text. The test endpoint accepts no body.
export const PUSH_TITLE = 'Portfolio Backtest Lab';
export const PUSH_BODY = '검토할 계획이 있습니다';
export const PUSH_FIELDS = ['title', 'body', 'id'];

const CONTEXTS = new Set(['standalone', 'browser']);
const SESSION_COOKIE = 'dc_session';
const SESSION_MAX_AGE_S = 86400;
const FLOW_TTL_MS = 5 * 60 * 1000;
const MAX_BODY = 100_000;

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};
const ICON_SIZES = new Set([180, 192, 512]);

// Push endpoints are accepted only on the browser vendors' push services. A subscription
// pointing anywhere else would make this server POST to an arbitrary host.
const PUSH_HOST_EXACT = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
export function isAllowedPushEndpoint(endpoint) {
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOST_EXACT.has(host) || host.endsWith('.push.apple.com');
}

// Library error messages can echo origins and host names (a tailnet name among them), so only a
// fixed classification code is stored or returned.
export function classifyVerifyError(e) {
  const m = String(e?.message ?? '');
  if (/^Unexpected [a-z ]*response challenge/i.test(m)) return 'challenge-mismatch';
  if (/^Unexpected [a-z ]*response (top )?origin|cross-origin/i.test(m)) return 'origin-mismatch';
  if (/^Unexpected [a-z ]*response type|^Unexpected credential type/i.test(m)) return 'wrong-response-type';
  if (/rp ?id/i.test(m)) return 'rp-id-mismatch';
  if (/user verification/i.test(m)) return 'user-verification-failed';
  if (/user (presence|not present)/i.test(m)) return 'user-not-present';
  if (/counter/i.test(m)) return 'counter-too-low';
  if (/signature/i.test(m)) return 'signature-invalid';
  if (/not verified/i.test(m)) return 'not-verified';
  return 'verification-failed';
}

// Defense in depth for old state files and typed labels: never show a ts.net host name in a summary.
const scrubHosts = (v) => (typeof v === 'string' ? v.replace(/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net/gi, 'host.<tailnet>.ts.net') : v);

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const mask = (s) => `${String(s).slice(0, 4)}…`;

export function validateOrigin(origin) {
  let u;
  try {
    u = new URL(origin);
  } catch {
    throw new Error('DEVICE_CHECK_ORIGIN is not a URL');
  }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username || u.port) {
    throw new Error('DEVICE_CHECK_ORIGIN must look like https://<machine>.<tailnet>.ts.net (https, no path, no port)');
  }
  return u.origin;
}

/**
 * @param opts.origin  the public https origin Tailscale Serve exposes (WebAuthn binds to its host)
 * @param opts.stateFile  optional path; omit for in-memory state
 * @param opts.sendNotification  injected for tests; defaults to web-push
 */
export function createApp({ origin, stateFile = null, sendNotification = webpush.sendNotification.bind(webpush), now = Date.now }) {
  const rpID = new URL(origin).hostname;
  const state = createState(stateFile);
  const d = state.data;
  if (!d.userId) d.userId = b64u(randomBytes(16));
  if (!d.vapid) {
    const k = webpush.generateVAPIDKeys();
    d.vapid = { publicKey: k.publicKey, privateKey: k.privateKey };
  }
  state.save();

  // Subject is sent to the push service; the origin avoids putting an e-mail address there.
  const vapidDetails = { subject: process.env.VAPID_SUBJECT || origin, publicKey: d.vapid.publicKey, privateKey: d.vapid.privateKey };
  const flows = new Map(); // flowId -> {type, challenge, expires}
  const sessions = new Map(); // sha256(cookie) -> expires

  const newFlow = (type, challenge) => {
    const id = b64u(randomBytes(12));
    flows.set(id, { type, challenge, expires: now() + FLOW_TTL_MS });
    for (const [k, v] of flows) if (v.expires < now()) flows.delete(k);
    return id;
  };
  const takeFlow = (id, type) => {
    const f = flows.get(id);
    flows.delete(id);
    return f && f.type === type && f.expires >= now() ? f.challenge : null;
  };
  const hashed = (s) => createHash('sha256').update(s).digest('hex');
  const cookieOf = (req) => /(?:^|;\s*)dc_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const hasSession = (req) => {
    const c = cookieOf(req);
    const exp = c ? sessions.get(hashed(c)) : undefined;
    return Boolean(exp && exp > now());
  };

  const ctxOf = (v) => (CONTEXTS.has(v) ? v : 'unknown');
  const credentialOf = (id) => d.credentials.find((c) => c.id === id);

  async function handleApi(req, res, path, body) {
    const send = (status, obj, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(obj));
    };

    if (req.method === 'GET' && path === '/api/config') {
      return send(200, { rpID, origin, vapidPublicKey: d.vapid.publicKey, pushBody: PUSH_BODY });
    }
    if (req.method === 'GET' && path === '/api/session') return send(200, { authenticated: hasSession(req) });
    if (req.method === 'GET' && path === '/api/summary') {
      return send(200, {
        credentials: d.credentials.map((c) => ({
          id: mask(c.id),
          createdAt: c.createdAt,
          context: c.context,
          deviceType: c.deviceType,
          backedUp: c.backedUp,
          counter: c.counter,
        })),
        subscribed: Boolean(d.subscription),
        pushes: d.pushes.map((p) => ({
          id: mask(p.id),
          sentAt: p.sentAt,
          receivedAt: p.receivedAt ?? null,
          latencyMs: p.receivedAt ? Date.parse(p.receivedAt) - Date.parse(p.sentAt) : null,
          receivedContext: p.receivedContext ?? null,
        })),
        events: d.events.map((ev) => Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, scrubHosts(v)]))),
      });
    }
    if (req.method !== 'POST') return send(405, { error: 'method' });

    if (path === '/api/webauthn/register/options') {
      const options = await generateRegistrationOptions({
        rpName: 'Device Check',
        rpID,
        userName: 'device-check',
        userDisplayName: 'Device Check',
        userID: Buffer.from(d.userId, 'base64url'),
        attestationType: 'none',
        excludeCredentials: d.credentials.map((c) => ({ id: c.id, transports: c.transports })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      return send(200, { flowId: newFlow('register', options.challenge), options });
    }
    if (path === '/api/webauthn/register/verify') {
      const ctx = ctxOf(body.context);
      const challenge = takeFlow(body.flowId, 'register');
      if (!challenge) return send(400, { ok: false, error: 'flow expired or unknown' });
      try {
        const v = await verifyRegistrationResponse({
          response: body.response,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
        });
        if (!v.verified) throw new Error('not verified');
        const c = v.registrationInfo.credential;
        d.credentials.push({
          id: c.id,
          publicKey: b64u(c.publicKey),
          counter: c.counter,
          transports: c.transports ?? [],
          createdAt: new Date().toISOString(),
          context: ctx,
          deviceType: v.registrationInfo.credentialDeviceType,
          backedUp: v.registrationInfo.credentialBackedUp,
        });
        state.event('passkey-register', true, ctx, {
          ms: Number.isFinite(body.ms) ? Math.round(body.ms) : null,
          deviceType: v.registrationInfo.credentialDeviceType,
          backedUp: v.registrationInfo.credentialBackedUp,
        });
        return send(200, { ok: true });
      } catch (e) {
        const error = classifyVerifyError(e);
        state.event('passkey-register', false, ctx, { error });
        return send(400, { ok: false, error });
      }
    }
    if (path === '/api/webauthn/auth/options') {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
      return send(200, { flowId: newFlow('auth', options.challenge), options });
    }
    if (path === '/api/webauthn/auth/verify') {
      const ctx = ctxOf(body.context);
      const challenge = takeFlow(body.flowId, 'auth');
      if (!challenge) return send(400, { ok: false, error: 'flow expired or unknown' });
      const stored = credentialOf(body.response?.id);
      if (!stored) {
        state.event('passkey-auth', false, ctx, { error: 'unknown credential' });
        return send(400, { ok: false, error: 'unknown credential' });
      }
      try {
        const v = await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential: {
            id: stored.id,
            publicKey: Buffer.from(stored.publicKey, 'base64url'),
            counter: stored.counter,
            transports: stored.transports,
          },
        });
        if (!v.verified) throw new Error('not verified');
        stored.counter = v.authenticationInfo.newCounter;
        const cookie = b64u(randomBytes(32));
        sessions.set(hashed(cookie), now() + SESSION_MAX_AGE_S * 1000);
        state.event('passkey-auth', true, ctx, {
          ms: Number.isFinite(body.ms) ? Math.round(body.ms) : null,
          registeredIn: stored.context,
        });
        return send(
          200,
          { ok: true },
          { 'set-cookie': `${SESSION_COOKIE}=${cookie}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_S}` },
        );
      } catch (e) {
        const error = classifyVerifyError(e);
        state.event('passkey-auth', false, ctx, { error });
        return send(400, { ok: false, error });
      }
    }

    if (path === '/api/push/subscribe') {
      const s = body.subscription;
      const okShape =
        s && typeof s.endpoint === 'string' && isAllowedPushEndpoint(s.endpoint) && s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
      if (!okShape) return send(400, { ok: false, error: 'bad subscription' });
      d.subscription = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
      state.event('push-subscribe', true, ctxOf(body.context));
      return send(200, { ok: true });
    }
    if (path === '/api/push/test') {
      if (!d.subscription) return send(400, { ok: false, error: 'no subscription' });
      // The stored subscription may predate the host check (an older state file): check again before any send.
      if (!isAllowedPushEndpoint(d.subscription.endpoint)) {
        d.subscription = null;
        state.event('push-send', false, ctxOf(body.context), { error: 'endpoint-not-allowed' });
        return send(400, { ok: false, error: 'stored subscription is not on a known push service; subscribe again' });
      }
      const id = b64u(randomBytes(9));
      // Fixed payload; the request body is ignored on purpose.
      const payload = JSON.stringify({ title: PUSH_TITLE, body: PUSH_BODY, id });
      const sentAt = new Date().toISOString();
      state.addPush({ id, sentAt });
      try {
        await sendNotification(d.subscription, payload, { vapidDetails, TTL: 120, urgency: 'high' });
        state.event('push-send', true, ctxOf(body.context));
        return send(200, { ok: true, id, sentAt });
      } catch (e) {
        const idx = d.pushes.findIndex((p) => p.id === id);
        if (idx >= 0) d.pushes.splice(idx, 1);
        const status = Number.isInteger(e?.statusCode) ? e.statusCode : null;
        state.event('push-send', false, ctxOf(body.context), { status });
        if (status === 404 || status === 410) d.subscription = null; // expired or revoked on the device
        state.save();
        return send(502, { ok: false, status });
      }
    }
    if (path === '/api/push/received') {
      const p = d.pushes.find((x) => x.id === body.id);
      if (!p) return send(404, { ok: false });
      if (!p.receivedAt) {
        p.receivedAt = new Date().toISOString();
        p.receivedContext = ctxOf(body.context);
        state.event('push-received', true, p.receivedContext);
      }
      return send(200, { ok: true });
    }
    if (path === '/api/observe') {
      // Manual observations typed in by the owner (what they actually saw on the phone).
      const label = typeof body.label === 'string' ? body.label.replace(/[^\p{L}\p{N} _:/.-]/gu, '').slice(0, 60) : '';
      if (!label) return send(400, { ok: false });
      state.event('observe', body.ok === true, ctxOf(body.context), { label });
      return send(200, { ok: true });
    }
    if (path === '/api/reset') {
      state.reset();
      sessions.clear();
      return send(200, { ok: true });
    }
    return send(404, { error: 'not found' });
  }

  const hostOk = (req) => {
    const host = String(req.headers.host ?? '').toLowerCase();
    return host === rpID || /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
  };

  const server = http.createServer(async (req, res) => {
    const secure = {
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    };
    try {
      if (!hostOk(req)) {
        const seen = String(req.headers.host ?? '');
        res.writeHead(421, secure);
        // Echo the Host only when it is plainly a hostname: it helps debug a Serve mismatch.
        return res.end(`wrong host${/^[A-Za-z0-9.:-]{1,100}$/.test(seen) ? `: ${seen}` : ''} (expected ${rpID})`);
      }
      const path = new URL(req.url, 'http://x').pathname;
      if (path.startsWith('/api/')) {
        let body = {};
        if (req.method === 'POST') {
          // Cross-site writes are refused: the Origin header must be this app's own origin.
          if (req.headers.origin !== origin) {
            res.writeHead(403, { ...secure, 'content-type': 'application/json' });
            return res.end('{"error":"origin"}');
          }
          const chunks = [];
          let size = 0;
          for await (const c of req) {
            size += c.length;
            if (size > MAX_BODY) {
              res.writeHead(413, secure);
              return res.end();
            }
            chunks.push(c);
          }
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          } catch {
            res.writeHead(400, { ...secure, 'content-type': 'application/json' });
            return res.end('{"error":"json"}');
          }
        }
        for (const [k, v] of Object.entries(secure)) res.setHeader(k, v);
        return await handleApi(req, res, path, body ?? {});
      }
      if (req.method !== 'GET') {
        res.writeHead(405, secure);
        return res.end();
      }
      const icon = /^\/icon-(\d+)\.png$/.exec(path);
      if (icon && ICON_SIZES.has(Number(icon[1]))) {
        res.writeHead(200, { ...secure, 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' });
        return res.end(makeIconPng(Number(icon[1])));
      }
      const entry = STATIC[path];
      if (!entry) {
        res.writeHead(404, secure);
        return res.end('not found');
      }
      res.writeHead(200, { ...secure, 'content-type': entry[1], 'cache-control': 'no-store' });
      return res.end(readFileSync(join(PUBLIC_DIR, entry[0])));
    } catch (e) {
      console.error('request failed:', e?.name);
      if (!res.headersSent) res.writeHead(500, secure);
      res.end('error');
    }
  });

  return {
    server,
    state,
    rpID,
    listen: (port = DEFAULT_PORT) =>
      new Promise((ok, fail) => {
        server.once('error', fail);
        server.listen(port, BIND_HOST, () => ok(server.address()));
      }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let origin;
  try {
    origin = validateOrigin(process.env.DEVICE_CHECK_ORIGIN ?? '');
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const port = Number(process.env.PORT || DEFAULT_PORT);
  const app = createApp({ origin, stateFile: join(HERE, '.state', 'state.json') });
  const addr = await app.listen(port);
  console.log(`device-check listening on http://${addr.address}:${addr.port} (loopback only)`);
  console.log(`expecting browsers at ${origin}; expose with Tailscale Serve (never Funnel).`);
  console.log('This server is an experiment: it holds no account data. Stop it with Ctrl-C when done.');
}
