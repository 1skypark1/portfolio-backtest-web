// The dataset edits a case matrix asks for (`mutations`), the same ones `run_cases` applies to its copy.

export interface Mutation {
  path: (string | number)[]
  value?: unknown
  delete?: boolean
}

function applyMutation(root: unknown, mutation: Mutation): void {
  const { path } = mutation
  let node = root as Record<string | number, unknown>
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
  const key = path[path.length - 1]!
  if (Array.isArray(node)) {
    const at = key as number
    if (mutation.delete) node.splice(at, 1)
    else node[at] = mutation.value ?? null
  } else if (mutation.delete) delete node[key]
  else node[key] = mutation.value ?? null
}

/** `base` itself for a case without edits, else an edited copy. */
export function mutated<T>(base: T, mutations: Mutation[] | undefined): T {
  if (!mutations || mutations.length === 0) return base
  const copy = structuredClone(base)
  for (const mutation of mutations) applyMutation(copy, mutation)
  return copy
}
