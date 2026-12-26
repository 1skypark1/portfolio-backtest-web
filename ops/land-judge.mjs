// The last word of .github/workflows/land.yml before the push: every check the plan chose must have succeeded. Reads the
// workflow's `needs` context as JSON from $NEEDS. A job may be skipped only when none of its checks was chosen.
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** The checks each job runs, by the names ops/land-ci.sh prints. `secrets` runs for every landing. */
export const JOBS = {
  secrets: null,
  web: ['typecheck', 'vitest', 'build'],
  tools: ['pytest', 'tools', 'deny'],
  rust: ['rust'],
  e2e: ['e2e'],
}

/** What stops the landing, one line each; empty when it may go on. */
export function problems(needs) {
  if (needs.plan?.result !== 'success') return [`plan: ${needs.plan?.result ?? 'missing'}`]
  const chosen = needs.plan.outputs ?? {}
  const out = []
  for (const [job, checks] of Object.entries(JOBS)) {
    const values = checks?.map((c) => chosen[c]) ?? ['true']
    const result = needs[job]?.result ?? 'missing'
    if (values.some((v) => v !== 'true' && v !== 'false')) out.push(`${job}: the plan does not say whether to run it`)
    else if (values.includes('true') ? result !== 'success' : result !== 'skipped') out.push(`${job}: ${result}`)
  }
  return out
}

// The real path: behind a symlink the two would differ, and the judge would say nothing and pass.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const found = problems(JSON.parse(process.env.NEEDS))
  for (const line of found) console.error(`land: ${line}`)
  if (found.length > 0) { console.error('land: develop is unchanged'); process.exit(1) }
  console.log('land: every chosen check passed')
}
