// Tiny state holder for the experiment. It keeps passkey public keys, one push
// subscription and a measurement log. It never stores account data. When a file
// path is given the state survives restarts; the file is created 0600 inside the
// git-ignored .state/ directory.
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_EVENTS = 300;
const MAX_PUSHES = 50;

export function createState(file = null) {
  let data = {
    userId: null, // base64url, random, set on first use
    vapid: null, // {publicKey, privateKey}
    credentials: [], // {id, publicKey, counter, transports, createdAt, context, deviceType, backedUp}
    subscription: null,
    events: [],
    pushes: [], // {id, sentAt, receivedAt, receivedContext}
  };
  if (file) {
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
    }
    if (raw !== undefined) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`state file ${file} must contain a JSON object`);
      }
      data = { ...data, ...parsed };
    }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    chmodSync(file, 0o600);
  };
  return {
    data,
    save,
    event(type, ok, context, extra = {}) {
      data.events.push({ t: new Date().toISOString(), type, ok, context, ...extra });
      if (data.events.length > MAX_EVENTS) data.events.splice(0, data.events.length - MAX_EVENTS);
      save();
    },
    addPush(p) {
      data.pushes.push(p);
      if (data.pushes.length > MAX_PUSHES) data.pushes.splice(0, data.pushes.length - MAX_PUSHES);
      save();
    },
    reset() {
      data.credentials = [];
      data.subscription = null;
      data.events = [];
      data.pushes = [];
      save();
    },
  };
}
