// Minimal typing for the Node APIs the engine tests use, since the project does not depend on @types/node.
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
}
