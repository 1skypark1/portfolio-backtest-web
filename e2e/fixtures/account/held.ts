import type { Page, Route } from '@playwright/test'

/** Each request of one kind waits until the test lets it through, loses it or answers it. */
export async function held(page: Page, pattern: string, method = 'GET') {
  const waiting: Route[] = []
  let holding = true
  await page.route(pattern, async (route) => {
    if (route.request().method() !== method || !holding) return route.fallback()
    waiting.push(route)
  })
  return {
    count: () => waiting.length,
    take: (at: number) => waiting[at]!.fallback(),
    lose: (at: number) => waiting[at]!.abort('internetdisconnected'),
    fail: (at: number) => waiting[at]!.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }),
    /** Answers 401, as the gateway does a request whose session is gone. */
    refuse: (at: number) => waiting[at]!.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"SESSION_REQUIRED"}' }),
    /** Answers with this body, as it stood when the request was sent. */
    answer: (at: number, body: string) => waiting[at]!.fulfill({ contentType: 'application/json', body }),
    /** Answers that it was taken, whatever the session is by now. */
    accept: (at: number) => waiting[at]!.fulfill({ status: 204 }),
    /** Lets what is asked from here on through; what waits stays unanswered. */
    pass(): void {
      holding = false
    },
    /** Lets everything through from here on. */
    async open(): Promise<void> {
      holding = false
      for (const route of waiting.splice(0)) await route.fallback()
    },
  }
}
