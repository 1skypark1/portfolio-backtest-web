// The dev-server and E2E-preview ports of this checkout: the environment (PBL_DEV_PORT, PBL_E2E_PORT), else the ports
// reserved for this Paradev workspace (<checkout>/.runtime/paradev.env, written by tools/paradev-workspace.mjs setup),
// else 5173 and 4173. The original checkout has no such file, so it keeps the defaults (#33).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DEV_PORT = 5173;
export const DEFAULT_E2E_PORT = 4173;
export const WORKSPACE_ENV = fileURLToPath(new URL('../.runtime/paradev.env', import.meta.url));

function parse(name, text, from) {
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < 1 || value > 65535) throw new Error(`${name}=${JSON.stringify(text)}${from} is not a port`);
  return value;
}

function fromFile(name, file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const match = new RegExp(`^${name}=(.*?)\\s*$`, 'm').exec(text);
  return match ? parse(name, match[1], ` in ${file}`) : undefined;
}

function port(name, fallback, { env = process.env, file = WORKSPACE_ENV } = {}) {
  const set = env[name];
  if (set !== undefined && set !== '') return parse(name, set, '');
  return fromFile(name, file) ?? fallback;
}

export const devPort = (options) => port('PBL_DEV_PORT', DEFAULT_DEV_PORT, options);
export const e2ePort = (options) => port('PBL_E2E_PORT', DEFAULT_E2E_PORT, options);
/** True in a Paradev workspace that has been set up: only there does the file exist. */
export const inWorkspace = ({ file = WORKSPACE_ENV } = {}) => existsSync(file);
