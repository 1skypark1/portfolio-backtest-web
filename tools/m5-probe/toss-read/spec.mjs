// Offline helper: read an OpenAPI file the owner saved locally and list the GET
// endpoints that pass the guard. No network access. The output is a starting point
// for config.local.json; the owner reviews it before use.
import { blockedWordIn } from './guard.mjs';

const kebab = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

// The guard accepts ids of 1 to 41 characters. Cut only after any prefix or suffix is
// attached, so the final id always fits, and drop a dangling "-" left by the cut.
const MAX_ID = 41;
const fitId = (base, suffix = '') =>
  `${base.slice(0, MAX_ID - suffix.length).replace(/-+$/, '')}${suffix}`;

function resolveRef(spec, p) {
  if (p && typeof p.$ref === 'string' && p.$ref.startsWith('#/')) {
    return p.$ref
      .slice(2)
      .split('/')
      .reduce((acc, k) => acc?.[k], spec);
  }
  return p;
}

export function candidatesFromSpec(spec) {
  const servers = (spec.servers ?? []).map((s) => s?.url).filter((u) => typeof u === 'string');
  const endpoints = [];
  const excluded = [];
  const headerHints = [];
  const pathParams = new Set();
  let nonGet = 0;
  const usedIds = new Set();

  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    if (!item || typeof item !== 'object') continue;
    for (const m of ['post', 'put', 'patch', 'delete']) if (item[m]) nonGet += 1;
    const op = item.get;
    if (!op) continue;
    if (blockedWordIn(path) || blockedWordIn(op.operationId ?? '', { label: true })) {
      excluded.push(path);
      continue;
    }
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => resolveRef(spec, p)).filter(Boolean);
    const query = params.filter((p) => p.in === 'query');
    for (const p of params.filter((p) => p.in === 'path')) pathParams.add(p.name);
    for (const p of params.filter((p) => p.in === 'header')) {
      headerHints.push({ path, name: p.name, required: p.required === true });
    }
    let base = kebab(op.operationId || path) || 'endpoint';
    if (!/^[a-z]/.test(base)) base = `e-${base}`;
    let id = fitId(base);
    for (let n = 2; usedIds.has(id); n++) id = fitId(base, `-${n}`);
    usedIds.add(id);
    const entry = { id, path, query: query.map((p) => p.name) };
    if (query.some((p) => p.required === true)) entry.skipInRunAll = true;
    endpoints.push(entry);
  }
  return {
    servers,
    endpoints,
    excluded,
    nonGetOperationsSkipped: nonGet,
    pathParams: [...pathParams],
    headerHints,
  };
}
