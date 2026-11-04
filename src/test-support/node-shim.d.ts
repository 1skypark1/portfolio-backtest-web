// Minimal typing for the Node APIs the tests use, since the project does not depend on @types/node.
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string | URL): Uint8Array
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
}
