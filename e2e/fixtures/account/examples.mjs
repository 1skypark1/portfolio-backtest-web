// The synthetic gateway answers of crates/pbl-gateway/api/examples, read as they are. The account specs serve these
// through route interception; no real gateway, broker, key or ledger is involved.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('../../../crates/pbl-gateway/api/examples/', import.meta.url))
const read = (name) => JSON.parse(readFileSync(`${dir}${name}.json`, 'utf8'))

export const examples = {
  account: read('account'),
  contribution: read('contribution'),
  fillsSummary: read('fills-summary'),
  log: read('log'),
  plansCurrent: read('plans-current'),
  plansNone: read('plans-current.none'),
  pushKey: read('push-key'),
  status: read('status'),
  target: read('target'),
  targetPost: read('target-post'),
}
