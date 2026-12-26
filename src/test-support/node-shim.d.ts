// Minimal typing for the Node APIs the tests use, since the project does not depend on @types/node.
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readdirSync(path: string | URL): string[]
  export function readdirSync(path: string | URL, options: { recursive: true; encoding: 'utf8' }): string[]
  export function readFileSync(path: string | URL): Uint8Array
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string): void
  export function renameSync(from: string, to: string): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
}
declare module 'node:path' {
  export function dirname(path: string): string
}
