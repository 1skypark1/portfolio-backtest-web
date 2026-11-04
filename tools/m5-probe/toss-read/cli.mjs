#!/usr/bin/env node
// Read-only Toss probe, run by the owner in their own terminal.
//
//   node toss-read/cli.mjs check
//   node toss-read/cli.mjs list
//   node toss-read/cli.mjs from-spec <openapi.json>
//   node toss-read/cli.mjs call <endpoint-id> [--query name=value]... [--save] [--dry-run] [--reveal accountSeq]
//   node toss-read/cli.mjs run-all [--save] [--dry-run] [--reveal accountSeq]
//
// The access token is read only from the TOSS_ACCESS_TOKEN environment variable.
// It is never accepted as an argument, written to a file or printed.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { loadConfig, TOKEN_ENV } from './config.mjs';
import { GuardError, assertAllowed } from './guard.mjs';
import { guardedGet, FATAL, NetworkError } from './http.mjs';
import { extractErrorCode, revealField, scrub, summarizeText, validRevealName } from './redact.mjs';
import { candidatesFromSpec } from './spec.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(HERE, 'config.local.json');
const DEFAULT_OUT = join(HERE, '..', 'out');
const GAP_MS = 1100; // the ACCOUNT group allows 1 request per second (docs example); keep a margin

const EXIT = { ok: 0, usage: 2, stopped: 3, network: 4 };

const STOP_HELP = {
  'ip-not-allowed':
    'STOP: 403 ip-not-allowed. This machine\'s public IP is not on the allowed list.\n' +
    '  Do not retry. Check the registered IP in the Toss console against this line\'s current IP,\n' +
    '  make sure no VPN or Tailscale exit node is active, then record it in results.md.',
  forbidden:
    'STOP: 403. Do not retry. If the error code is ip-not-allowed the IP is not registered;\n' +
    '  otherwise the key may lack the permission. Record the status and code in results.md.',
  unauthorized:
    'STOP: 401. The token is missing, expired or revoked. Do not retry automatically.\n' +
    '  Re-issuing a token invalidates the previous one at once (one token per client): only\n' +
    '  re-issue if nothing else is using it, then start a new shell.',
  'rate-limited': 'STOP: 429 rate limited. Wait and run again later; the probe does not retry.',
  'redirect-refused': 'STOP: the server answered with a redirect. The probe never follows redirects.',
  'server-error': 'STOP: server error. Do not retry in a loop; try again later.',
};

function parseArgs(argv) {
  const flags = { save: false, dryRun: false, query: {}, config: DEFAULT_CONFIG, reveal: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--save') flags.save = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--query') {
      const kv = argv[++i] ?? '';
      const eq = kv.indexOf('=');
      if (eq < 1) throw new GuardError('--query expects name=value');
      flags.query[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (a === '--reveal') {
      const name = argv[++i] ?? '';
      if (flags.reveal !== null) throw new GuardError('--reveal takes exactly one field name');
      if (!validRevealName(name)) {
        throw new GuardError('--reveal accepts only a sequence-number field such as accountSeq (name ends in "Seq")');
      }
      flags.reveal = name;
    } else if (a === '--config') flags.config = resolve(argv[++i] ?? '');
    else if (a.startsWith('-')) throw new GuardError(`unknown option ${a} (credentials are never passed as options)`);
    else positional.push(a);
  }
  return { flags, positional };
}

/**
 * @param argv command-line arguments after the script name
 * @param io {env, fetchImpl, out, err, outDir, now, sleep}
 * @returns exit code
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const outDir = io.outDir ?? DEFAULT_OUT;
  const now = io.now ?? (() => new Date());
  const sleep = io.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let secrets = [];
  const out = (s = '') => (io.out ?? console.log)(scrub(s, secrets));
  const err = (s = '') => (io.err ?? console.error)(scrub(s, secrets));

  try {
    const { flags, positional } = parseArgs(argv);
    const [cmd, arg] = positional;

    if (cmd === 'from-spec') {
      if (!arg) throw new GuardError('usage: from-spec <openapi.json>');
      let spec;
      try {
        spec = JSON.parse(readFileSync(arg, 'utf8'));
      } catch {
        throw new GuardError('cannot read or parse the OpenAPI file');
      }
      out(JSON.stringify(candidatesFromSpec(spec), null, 2));
      return EXIT.ok;
    }

    const config = loadConfig(flags.config);
    const token = env[TOKEN_ENV];
    const extraHeaders = {};
    for (const [name, envName] of Object.entries(config.extraHeaders)) {
      if (env[envName]) extraHeaders[name] = env[envName];
    }
    const paramValues = {};
    for (const [name, envName] of Object.entries(config.params)) {
      if (env[envName]) paramValues[name] = env[envName];
    }
    secrets = [token, ...Object.values(extraHeaders), ...Object.values(paramValues)].filter(Boolean);

    if (cmd === 'list') {
      for (const e of config.endpoints) out(`${e.id}\tGET ${e.path}${e.query.length ? `  query: ${e.query.join(',')}` : ''}`);
      return EXIT.ok;
    }

    if (cmd === 'check') {
      out(`config ok: ${config.endpoints.length} allowed GET endpoints, base host ${new URL(config.baseUrl).hostname}`);
      out(`${TOKEN_ENV}: ${token ? 'set' : 'NOT SET'}`);
      for (const [h, e] of Object.entries(config.extraHeaders)) out(`header ${h} <- ${e}: ${env[e] ? 'set' : 'NOT SET'}`);
      for (const [p, e] of Object.entries(config.params)) out(`path param ${p} <- ${e}: ${env[e] ? 'set' : 'NOT SET'}`);
      return token ? EXIT.ok : EXIT.usage;
    }

    if (cmd !== 'call' && cmd !== 'run-all') {
      throw new GuardError('usage: check | list | from-spec <file> | call <id> | run-all');
    }
    if (!token && !flags.dryRun) throw new GuardError(`${TOKEN_ENV} is not set in this shell`);

    const targets = cmd === 'call' ? config.endpoints.filter((e) => e.id === arg) : config.endpoints.filter((e) => !e.skipInRunAll);
    if (cmd === 'call' && targets.length === 0) throw new GuardError(`"${arg ?? ''}" is not in the allow list (see: list)`);

    let first = true;
    let failures = 0;
    for (const ep of targets) {
      const missing = ep.segments
        .map((s) => /^\{(.+)\}$/.exec(s)?.[1])
        .filter((n) => n && !paramValues[n]);
      if (missing.length) {
        out(`SKIP ${ep.id}: path parameter env not set for ${missing.join(', ')}`);
        failures += cmd === 'call' ? 1 : 0;
        continue;
      }
      const request = { endpointId: ep.id, params: paramValues, query: cmd === 'call' ? flags.query : {} };
      if (flags.dryRun) {
        const t = assertAllowed({ method: 'GET', ...request }, config.endpoints, config.baseUrl);
        out(`DRY-RUN GET ${t.template} (no request sent)`);
        continue;
      }
      if (!first) await sleep(GAP_MS);
      first = false;
      let res;
      try {
        res = await guardedGet({ fetchImpl: io.fetchImpl, config, request, token, extraHeaders });
      } catch (e) {
        if (e instanceof NetworkError) {
          err(`${ep.id}: ${e.message}. No retry. Check the connection and that the base URL host is correct.`);
          return EXIT.network;
        }
        throw e;
      }
      out(`GET ${res.template} -> ${res.status} (${res.kind})`);
      if (res.kind === 'ok') {
        const summary = summarizeText(res.text);
        out(`shape: ${JSON.stringify(summary.shape, null, 2)}`);
        if (flags.reveal) {
          // The one opt-in value output: short integers of a single named field only.
          const r = revealField(res.text, flags.reveal);
          out(`revealed ${flags.reveal}: ${r.values.length ? r.values.join(', ') : '(none)'}${r.withheld ? ` (${r.withheld} withheld: not a 1-3 digit integer)` : ''}`);
        }
        if (flags.save) {
          mkdirSync(outDir, { recursive: true, mode: 0o700 });
          const stamp = now().toISOString().replace(/[:.]/g, '-');
          const file = join(outDir, `${ep.id}-${stamp}.summary.json`);
          const doc = { endpoint: ep.id, template: res.template, status: res.status, capturedAt: now().toISOString(), ...summary };
          writeFileSync(file, scrub(JSON.stringify(doc, null, 2), secrets) + '\n', { mode: 0o600 });
          out(`saved value-free summary: ${file}`);
        }
      } else {
        const code = extractErrorCode(res.text);
        out(`error code: ${code ?? 'none found (error format is unverified)'}`);
        failures += 1;
        if (FATAL.has(res.kind)) {
          err(STOP_HELP[code === 'ip-not-allowed' ? 'ip-not-allowed' : res.kind]);
          return EXIT.stopped;
        }
      }
    }
    return failures ? EXIT.stopped : EXIT.ok;
  } catch (e) {
    if (e instanceof GuardError) {
      err(`refused: ${e.message}`);
      return EXIT.usage;
    }
    err(`unexpected ${e?.name ?? 'error'}`); // never print e.message: it may echo request data
    return EXIT.usage;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
