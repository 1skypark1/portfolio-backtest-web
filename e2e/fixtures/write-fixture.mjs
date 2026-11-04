// Writes the synthetic dataset.json and manifest.json (see make-fixture.ts). Plain JS so it needs no Node typings.
//   npx tsx e2e/fixtures/write-fixture.mjs [outDir]

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFixture } from './make-fixture.ts'

export const DEFAULT_FIXTURE_DIR = resolve(fileURLToPath(new URL('../../node_modules/.cache/pbl-e2e-fixture', import.meta.url)))

export function writeFixture(dir = DEFAULT_FIXTURE_DIR) {
  mkdirSync(dir, { recursive: true })
  const { dataset, manifest } = buildFixture()
  writeFileSync(join(dir, 'dataset.json'), JSON.stringify(dataset))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`fixture written to ${writeFixture(process.argv[2] ? resolve(process.argv[2]) : undefined)}`)
}
