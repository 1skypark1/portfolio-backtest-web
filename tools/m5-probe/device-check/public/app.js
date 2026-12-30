// Device check page. Measures passkeys, home-screen detection and Web Push.
// Everything shown or copied is value-free: no full endpoints, credential ids or keys.
const $ = (id) => document.getElementById(id);
const b64uToBuf = (s) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
};
const bufToB64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const standalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
const context = () => (standalone() ? 'standalone' : 'browser');

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    /* non-json */
  }
  return { status: res.status, ...json };
}

function uaFacts() {
  const ua = navigator.userAgent;
  return {
    os: /OS (\d+[_\d]*) like Mac OS X/.exec(ua)?.[1]?.replace(/_/g, '.') ?? 'n/a',
    safari: /Version\/([\d.]+)/.exec(ua)?.[1] ?? 'n/a',
    iphone: /iPhone/.test(ua),
  };
}

async function envFacts() {
  const uvpaa = await (window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.() ?? Promise.resolve(null)).catch(() => null);
  const cond = await (window.PublicKeyCredential?.isConditionalMediationAvailable?.() ?? Promise.resolve(null)).catch(() => null);
  const ua = uaFacts();
  return {
    'home-screen app (standalone)': standalone() ? 'yes' : 'no',
    'display-mode standalone': String(window.matchMedia('(display-mode: standalone)').matches),
    'navigator.standalone': String(window.navigator.standalone ?? 'undefined'),
    'secure context': String(window.isSecureContext),
    WebAuthn: String('PublicKeyCredential' in window),
    'platform authenticator': String(uvpaa),
    'conditional UI': String(cond),
    'service worker': String('serviceWorker' in navigator),
    PushManager: String('PushManager' in window),
    'Notification.permission': 'Notification' in window ? Notification.permission : 'unsupported',
    'iOS (from UA, may be frozen)': ua.os,
    'Safari (from UA)': ua.safari,
    iPhone: String(ua.iphone),
  };
}

async function renderEnv() {
  const facts = await envFacts();
  $('env').replaceChildren(
    ...Object.entries(facts).flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  $('standalone-banner').textContent = standalone()
    ? '홈 화면 앱으로 열려 있습니다.'
    : 'Safari 탭으로 열려 있습니다. 푸시와 패스키 측정은 홈 화면 앱에서 다시 하세요.';
  return facts;
}

const setStatus = (id, text) => ($(id).textContent = text);

async function registerPasskey() {
  setStatus('passkey-status', '등록 중…');
  const t0 = performance.now();
  try {
    const { flowId, options } = await api('/api/webauthn/register/options', {});
    const cred = await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: b64uToBuf(options.challenge),
        user: { ...options.user, id: b64uToBuf(options.user.id) },
        excludeCredentials: (options.excludeCredentials ?? []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
      },
    });
    const response = {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
      clientExtensionResults: cred.getClientExtensionResults(),
      response: {
        clientDataJSON: bufToB64u(cred.response.clientDataJSON),
        attestationObject: bufToB64u(cred.response.attestationObject),
        transports: cred.response.getTransports?.() ?? [],
      },
    };
    const ms = performance.now() - t0;
    const r = await api('/api/webauthn/register/verify', { flowId, response, context: context(), ms });
    setStatus('passkey-status', r.ok ? `등록 성공 (${Math.round(ms)}ms, ${context()})` : `등록 실패: ${r.error}`);
  } catch (e) {
    setStatus('passkey-status', `등록 실패: ${e.name}`);
    await api('/api/observe', { label: `register-error:${e.name}`, ok: false, context: context() });
  }
}

async function authenticate() {
  setStatus('passkey-status', '인증 중…');
  const t0 = performance.now();
  try {
    const { flowId, options } = await api('/api/webauthn/auth/options', {});
    const cred = await navigator.credentials.get({
      publicKey: {
        ...options,
        challenge: b64uToBuf(options.challenge),
        allowCredentials: (options.allowCredentials ?? []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
      },
    });
    const response = {
      id: cred.id,
      rawId: bufToB64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
      clientExtensionResults: cred.getClientExtensionResults(),
      response: {
        clientDataJSON: bufToB64u(cred.response.clientDataJSON),
        authenticatorData: bufToB64u(cred.response.authenticatorData),
        signature: bufToB64u(cred.response.signature),
        userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : undefined,
      },
    };
    const ms = performance.now() - t0;
    const r = await api('/api/webauthn/auth/verify', { flowId, response, context: context(), ms });
    setStatus('passkey-status', r.ok ? `인증 성공 (${Math.round(ms)}ms, ${context()}). 세션 쿠키 발급.` : `인증 실패: ${r.error}`);
  } catch (e) {
    setStatus('passkey-status', `인증 실패: ${e.name}`);
    await api('/api/observe', { label: `auth-error:${e.name}`, ok: false, context: context() });
  }
}

async function checkSession() {
  const r = await api('/api/session');
  setStatus('passkey-status', r.authenticated ? '세션 유효 (쿠키가 남아 있음)' : '세션 없음 (쿠키가 사라졌거나 만료)');
  await api('/api/observe', { label: `session:${r.authenticated ? 'kept' : 'absent'}`, ok: Boolean(r.authenticated), context: context() });
}

async function subscribe() {
  setStatus('push-status', '권한 요청 중…');
  try {
    // requestPermission must run directly inside the tap, before other awaits.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      setStatus('push-status', `알림 권한: ${permission}`);
      await api('/api/observe', { label: `permission:${permission}`, ok: false, context: context() });
      return;
    }
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const cfg = await api('/api/config');
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBuf(cfg.vapidPublicKey) }));
    const r = await api('/api/push/subscribe', { subscription: sub.toJSON(), context: context() });
    setStatus('push-status', r.ok ? '구독 완료' : '구독 저장 실패');
  } catch (e) {
    setStatus('push-status', `구독 실패: ${e.name}`);
    await api('/api/observe', { label: `subscribe-error:${e.name}`, ok: false, context: context() });
  }
}

async function sendPush() {
  setStatus('push-status', '전송 중…');
  const r = await api('/api/push/test', { context: context() });
  if (!r.ok) {
    setStatus('push-status', `전송 실패 (${r.error ?? `푸시 서비스 응답 ${r.status}`})`);
    return;
  }
  setStatus('push-status', '전송함. 수신 확인 중…');
  for (let i = 0; i < 30; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    const s = await api('/api/summary');
    const p = s.pushes?.find((x) => x.id === `${r.id.slice(0, 4)}…`);
    if (p?.receivedAt) {
      setStatus('push-status', `서비스 워커 수신 ${p.latencyMs}ms. 배너가 보였는지 아래 버튼으로 기록하세요.`);
      return;
    }
  }
  setStatus('push-status', '60초 안에 서비스 워커 수신 기록 없음. 배너가 보였다면 아래 버튼으로 기록하세요.');
}

async function observe(ok) {
  const label = `banner:${$('scenario').value}`;
  await api('/api/observe', { label, ok, context: context() });
  setStatus('push-status', `기록: ${label} = ${ok ? '보임' : '안 보임'}`);
}

async function buildSummary() {
  const facts = await envFacts();
  const s = await api('/api/summary');
  const lines = [`Device Check 요약 ${new Date().toISOString().slice(0, 19)}Z`, '', '[환경]'];
  for (const [k, v] of Object.entries(facts)) lines.push(`- ${k}: ${v}`);
  lines.push('', '[패스키 등록 목록]');
  for (const c of s.credentials ?? []) lines.push(`- ${c.id} ${c.context} ${c.deviceType} backedUp=${c.backedUp} counter=${c.counter}`);
  lines.push('', `[푸시] 구독=${s.subscribed}`);
  for (const p of s.pushes ?? []) lines.push(`- ${p.id} 서비스워커수신=${p.receivedAt ? 'yes' : 'no'} 지연=${p.latencyMs ?? 'n/a'}ms`);
  lines.push('', '[기록(시간순)]');
  for (const e of s.events ?? []) {
    const extra = Object.entries(e)
      .filter(([k]) => !['t', 'type', 'ok', 'context'].includes(k))
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    lines.push(`- ${e.t.slice(11, 19)} ${e.type} ok=${e.ok} ctx=${e.context}${extra ? ` ${extra}` : ''}`);
  }
  $('summary').value = lines.join('\n');
}

async function copySummary() {
  const ta = $('summary');
  if (!ta.value) await buildSummary();
  try {
    await navigator.clipboard.writeText(ta.value);
  } catch {
    ta.removeAttribute('readonly');
    ta.select();
    document.execCommand('copy');
    ta.setAttribute('readonly', '');
  }
}

async function reset() {
  if (!confirm('서버에 저장된 패스키, 구독, 기록을 지웁니다. 기기의 패스키는 설정 앱에서 따로 지워야 합니다.')) return;
  const r = await api('/api/reset', {});
  if (!r.ok) {
    setStatus('passkey-status', `초기화 실패 (${r.error ?? `응답 ${r.status}`})`);
    return;
  }
  $('summary').value = '';
  setStatus('passkey-status', '지움');
}

$('btn-register').addEventListener('click', registerPasskey);
$('btn-auth').addEventListener('click', authenticate);
$('btn-session').addEventListener('click', checkSession);
$('btn-subscribe').addEventListener('click', subscribe);
$('btn-push').addEventListener('click', sendPush);
$('btn-saw').addEventListener('click', () => observe(true));
$('btn-not-saw').addEventListener('click', () => observe(false));
$('btn-summary').addEventListener('click', buildSummary);
$('btn-copy').addEventListener('click', copySummary);
$('btn-reset').addEventListener('click', reset);
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'push') setStatus('push-status', '푸시 수신 (페이지가 열린 상태에서 서비스 워커가 알림)');
});
renderEnv();
