// Config loading. The config holds only names (env var names, header names, paths),
// never secret values; secret values come from the owner's shell environment.
import { readFileSync } from 'node:fs';
import { validateBaseUrl, validateEndpoint, validateHeaderName, GuardError } from './guard.mjs';

export const TOKEN_ENV = 'TOSS_ACCESS_TOKEN';
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,40}$/;

export function parseConfig(raw) {
  if (!raw || typeof raw !== 'object') throw new GuardError('config must be a JSON object');
  const baseUrl = validateBaseUrl(raw.baseUrl);
  const auth = { header: 'Authorization', scheme: 'Bearer', ...(raw.auth ?? {}) };
  if (typeof auth.header !== 'string' || typeof auth.scheme !== 'string') {
    throw new GuardError('auth.header and auth.scheme must be strings');
  }
  validateHeaderName(auth.header, { isAuth: true });
  const envMap = (obj, what) => {
    const out = {};
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (typeof v !== 'string' || !ENV_NAME.test(v) || v === TOKEN_ENV) {
        throw new GuardError(`${what}.${k} must name an environment variable (UPPER_SNAKE), not a value`);
      }
      out[k] = v;
    }
    return out;
  };
  const extraHeaders = envMap(raw.extraHeaders, 'extraHeaders');
  for (const name of Object.keys(extraHeaders)) validateHeaderName(name, { authHeader: auth.header });
  const params = envMap(raw.params, 'params');
  if (!Array.isArray(raw.endpoints) || raw.endpoints.length === 0) {
    throw new GuardError('config.endpoints is empty; build it with the from-spec command');
  }
  const endpoints = raw.endpoints.map((e) => ({ ...validateEndpoint(e), skipInRunAll: e.skipInRunAll === true }));
  const ids = new Set(endpoints.map((e) => e.id));
  if (ids.size !== endpoints.length) throw new GuardError('duplicate endpoint id');
  return { baseUrl, auth, extraHeaders, params, endpoints };
}

export function loadConfig(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new GuardError(`cannot read config at ${path}. Copy config.example.json to config.local.json first.`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new GuardError('config is not valid JSON');
  }
  return parseConfig(raw);
}
