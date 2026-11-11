// Types for vite.config.ts and playwright.config.ts (the project has no allowJs).
export interface PortOptions {
  env?: Record<string, string | undefined>
  file?: string
}
export const DEFAULT_DEV_PORT: number
export const DEFAULT_E2E_PORT: number
export const WORKSPACE_ENV: string
export function devPort(options?: PortOptions): number
export function e2ePort(options?: PortOptions): number
export function inWorkspace(options?: Pick<PortOptions, 'file'>): boolean
