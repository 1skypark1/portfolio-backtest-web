// Offline helper: read an OpenAPI file the owner saved locally and list the GET
// endpoints that pass the guard. No network access. The output is a starting point
// for config.local.json; the owner reviews it before use.
import { blockedWordIn } from './guard.mjs';

const kebab = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 40);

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
    if (blockedWordIn(path) || blockedWordIn(op.operationId ?? '')) {
      excluded.push(path);
      continue;
    }
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => resolveRef(spec, p)).filter(Boolean);
    const query = params.filter((p) => p.in === 'query');
    for (const p of params.filter((p) => p.in === 'path')) pathParams.add(p.name);
    for (const p of params.filter((p) => p.in === 'header')) {
      headerHints.push({ path, name: p.name, required: p.required === true });
    }
    let id = kebab(op.operationId || path) || 'endpoint';
    if (!/^[a-z]/.test(id)) id = `e-${id}`;
    for (let n = 2; usedIds.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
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
