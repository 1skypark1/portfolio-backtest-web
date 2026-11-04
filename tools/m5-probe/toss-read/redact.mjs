// Value-free response summaries. Nothing from a response body survives except
// field names (sanitized), array lengths, JSON types and string length ranges.
// Amounts, identifiers and text are never copied, so a summary is safe to paste
// into docs/m5/results.md.

const MAX_DEPTH = 6;
const MAX_KEYS = 60;
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

// Keys can carry data (a map keyed by account number or ticker). Only plain
// identifier-shaped keys without long digit runs are kept, and keys that look like
// a ticker or stock code are masked: all upper-case letters/digits up to 8 characters
// ("AAPL", "QLD", "BRK2") or a capitalised word followed by a digit ("Q3").
// A masked currency key such as "USD" is the accepted cost.
const TICKER_LIKE = /^(?:[A-Z][A-Z0-9]{0,7}|[A-Z][a-z]*\d.*)$/;
function safeKey(key, index) {
  if (SAFE_KEY.test(key) && !/\d{4,}/.test(key) && !TICKER_LIKE.test(key)) return key;
  return `<key#${index}>`;
}

function kindOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v === 'object' ? 'object' : typeof v;
}

/** Describe a list of JSON values that share a position in the document. */
function describe(values, depth) {
  if (depth > MAX_DEPTH) return '<too-deep>';
  const kinds = new Set(values.map(kindOf));
  const parts = [];
  const strings = values.filter((v) => typeof v === 'string');
  for (const k of ['null', 'boolean', 'number']) if (kinds.has(k)) parts.push(k);
  if (strings.length) {
    const lens = strings.map((s) => s.length);
    const lo = Math.min(...lens);
    const hi = Math.max(...lens);
    parts.push(lo === hi ? `string(len ${lo})` : `string(len ${lo}-${hi})`);
  }
  const arrays = values.filter(Array.isArray);
  if (arrays.length) {
    const items = arrays.flat();
    parts.push({
      _count: arrays.length === 1 ? arrays[0].length : arrays.map((a) => a.length),
      _items: items.length ? describe(items, depth + 1) : 'empty',
    });
  }
  const objects = values.filter((v) => kindOf(v) === 'object');
  if (objects.length) parts.push(describeObjects(objects, depth + 1));
  if (kinds.has('undefined') || kinds.has('function') || kinds.has('bigint') || kinds.has('symbol')) {
    parts.push('other');
  }
  return parts.length === 1 ? parts[0] : parts;
}

function describeObjects(objects, depth) {
  const keys = [...new Set(objects.flatMap((o) => Object.keys(o)))];
  if (keys.length > MAX_KEYS) {
    // A map with many keys is data, not a schema: report only its size.
    return { _keys: keys.length, _values: describe(objects.flatMap((o) => Object.values(o)), depth + 1) };
  }
  const out = {};
  keys.forEach((k, i) => {
    const present = objects.filter((o) => Object.hasOwn(o, k)).map((o) => o[k]);
    const name = safeKey(k, i);
    out[name] = describe(present, depth + 1);
  });
  return out;
}

/** Summarize a parsed JSON body into a value-free shape. */
export function summarize(value) {
  return describe([value], 0);
}

const REVEAL_NAME = /^[a-z][A-Za-z0-9]{0,24}Seq$/;
/** Only sequence-number style fields (for example "accountSeq") can be revealed. */
export function validRevealName(name) {
  return typeof name === 'string' && REVEAL_NAME.test(name);
}

/**
 * Opt-in reveal of one field's values (the account sequence number that the account header
 * needs). A value is returned only if it is a non-negative integer of at most 3 digits
 * (a JSON number or a string of 1-3 digits). Anything else is counted, never shown.
 * Other fields are never touched.
 */
export function revealField(text, name) {
  if (!validRevealName(name)) return { values: [], withheld: 0 };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { values: [], withheld: 0 };
  }
  const values = [];
  let withheld = 0;
  const walk = (v, depth) => {
    if (depth > MAX_DEPTH || v === null || typeof v !== 'object') return;
    for (const [k, val] of Object.entries(v)) {
      if (k === name) {
        const short =
          (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 999) ||
          (typeof val === 'string' && /^\d{1,3}$/.test(val));
        if (short && values.length < 20) values.push(Number(val));
        else withheld += 1;
      } else walk(val, depth + 1);
    }
  };
  walk(data, 0);
  return { values, withheld };
}

/** Summarize raw response text; non-JSON bodies only report their length. */
export function summarizeText(text) {
  try {
    return { shape: summarize(JSON.parse(text)) };
  } catch {
    return { shape: `non-json(len ${text.length})` };
  }
}

/**
 * Pull a machine-readable error code out of an error body without copying prose.
 * Only kebab/snake-case tokens under a few well-known keys are returned. The error
 * format is unverified, so an absent code is normal.
 */
export function extractErrorCode(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return /ip-not-allowed/.test(text) ? 'ip-not-allowed' : null;
  }
  const seen = [];
  const walk = (v, depth) => {
    if (depth > 3 || v === null || typeof v !== 'object') return;
    for (const [k, val] of Object.entries(v)) {
      if (['code', 'error', 'errorcode', 'type'].includes(k.toLowerCase()) && typeof val === 'string') {
        if (/^[a-z][a-z0-9_-]{2,63}$/.test(val)) seen.push(val);
      } else walk(val, depth + 1);
    }
  };
  walk(data, 0);
  return seen[0] ?? (/ip-not-allowed/.test(text) ? 'ip-not-allowed' : null);
}

/** Replace every secret value that appears in `text`. Short values are skipped to avoid noise. */
export function scrub(text, secrets) {
  let out = String(text);
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4) out = out.split(s).join('[REDACTED]');
  }
  return out;
}
