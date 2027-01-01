import type { Page } from '@playwright/test'

export type WorkerMode = 'run' | 'hold' | 'fail' | 'refuse'

/** The words of the refusal the `refuse` mode answers with. */
export const REFUSED = '시험이 거절한 계획입니다.'

type Change = { forecast?: WorkerMode; search?: WorkerMode }

/**
 * Puts the two workers under the test's hand, before the page is opened: what is asked of the forecast or of the search of
 * the ages is answered, kept back until released, refused by the engine, or fails as a worker that stopped does. It stops
 * only once it is up: a worker that never started is no failure, the client then computes in the page
 * (src/engine-client/client.ts).
 */
export async function forecastWorkers(page: Page, start: Change = {}): Promise<(change: Change) => Promise<void>> {
  await page.addInitScript(
    ({ from, refused }) => {
      type Kind = 'forecast' | 'search'
      const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void
      const modes: Record<Kind, string> = { forecast: 'run', search: 'run', ...from }
      const held: { kind: Kind; worker: Worker; args: unknown[] }[] = []
      const up = new WeakMap<Worker, Promise<void>>()
      const send = (kind: Kind, worker: Worker, args: unknown[]) => {
        if (modes[kind] === 'hold') held.push({ kind, worker, args })
        else if (modes[kind] === 'fail') void up.get(worker)!.then(() => setTimeout(() => worker.dispatchEvent(new ErrorEvent('error', { message: 'stopped', cancelable: true })), 0))
        else if (modes[kind] === 'refuse') {
          const { id } = args[0] as { id: number }
          const outcome = { status: 'failure', reason: 'invalid_plan', path: null, message: refused, gaps: [] }
          void up.get(worker)!.then(() => setTimeout(() => worker.dispatchEvent(new MessageEvent('message', { data: { type: 'forecasted', id, outcome } })), 0))
        } else post.apply(worker, args)
      }
      Object.assign(window, {
        setWorkers(change: Partial<Record<Kind, string>>) {
          Object.assign(modes, change)
          for (const job of held.splice(0)) send(job.kind, job.worker, job.args)
        },
      })
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        // The first message goes out as the worker is made, before it can have said that it is ready.
        if (!up.has(this)) up.set(this, new Promise((resolve) => this.addEventListener('message', () => resolve(), { once: true })))
        const message = args[0] as { type?: string; options?: { retirementSearch?: boolean } }
        // The search of the ages goes to a pool of workers as shards of its paths, where there is more than one core.
        if (message.type !== 'forecast' && message.type !== 'searchShard') return post.apply(this, args)
        send(message.options?.retirementSearch ? 'search' : 'forecast', this, args)
      } as typeof Worker.prototype.postMessage
    },
    { from: start, refused: REFUSED },
  )
  return (change) => page.evaluate((next) => (window as unknown as { setWorkers(c: object): void }).setWorkers(next), change)
}
