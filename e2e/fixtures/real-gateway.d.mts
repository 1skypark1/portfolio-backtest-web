export const ORIGIN: string
export function buildGateway(): string
export interface RealGateway {
  browserArgs: string[]
  storage: string
  log(): string
  savedPlan(): string | null
  enrollCode(): Promise<string>
  approve(): Promise<void>
  fault(method: string, path: string, action: 'drop' | Promise<void>): Promise<void>
  stop(): Promise<void>
}
export function startGateway(executable: string, dataDir: string): Promise<RealGateway>
