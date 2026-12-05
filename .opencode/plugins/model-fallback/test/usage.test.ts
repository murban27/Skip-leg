import assert from "node:assert/strict"
import test from "node:test"
import type { Profile } from "../src/state.ts"
import {
  allMetersOk,
  createUsageClient,
  decideRestoration,
  parseUsage,
  rateLimitedMeter,
  shouldCheckRestoration,
  type UsageSnapshot,
} from "../src/usage.ts"

const NOW = Date.parse("2026-12-04T18:00:00.000Z")

const snapshot: UsageSnapshot = {
  rolling: { status: "ok", percent: 10, resetsAt: "2026-12-04T17:32:57.000Z" },
  weekly: { status: "ok", percent: 40, resetsAt: "2026-12-07T00:00:00.000Z" },
  monthly: { status: "ok", percent: 20, resetsAt: "2027-01-01T00:00:00.000Z" },
}

const freeProfile: Profile = {
  version: 1,
  mode: "free",
  source: "auto",
  meter: "rolling",
  resetAt: "2026-12-04T17:32:57.000Z",
  activatedAt: "2026-12-04T12:00:00.000Z",
}

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

function fakeFetch(handler: (url: string, init?: RequestInit) => Promise<Response>): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init)) as typeof globalThis.fetch
}

test("a valid usage response parses", () => {
  assert.deepEqual(parseUsage({ usage: snapshot }), snapshot)
})

test("malformed usage responses are rejected", () => {
  assert.equal(parseUsage(undefined), undefined)
  assert.equal(parseUsage({}), undefined)
  assert.equal(parseUsage({ usage: { rolling: snapshot.rolling, weekly: snapshot.weekly } }), undefined)
  assert.equal(parseUsage({ usage: { ...snapshot, monthly: { status: 42 } } }), undefined)
  assert.equal(parseUsage({ usage: { ...snapshot, weekly: { status: "ok", percent: "40" } } }), undefined)
  assert.equal(parseUsage({ usage: { ...snapshot, rolling: { status: "ok", resetsAt: "not a date" } } }), undefined)
})

test("the client sends the resolved credential and parses a successful response", async () => {
  let authorization: string | undefined
  const client = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "oauth", access: "token-123" }),
    fetch: fakeFetch(async (url, init) => {
      assert.equal(url, "https://opencode.ai/inference/go/v1/usage")
      authorization = new Headers(init?.headers).get("authorization") ?? undefined
      return response({ usage: snapshot })
    }),
  })

  assert.deepEqual(await client.get(), { ok: true, snapshot })
  assert.equal(authorization, "Bearer token-123")
})

test("a key credential is accepted", async () => {
  const client = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key-456" }),
    fetch: fakeFetch(async () => response({ usage: snapshot })),
  })
  assert.equal((await client.get()).ok, true)
})

test("missing and external credentials fail without a request", async () => {
  for (const credential of [undefined, { type: "external" } as const]) {
    let called = false
    const client = createUsageClient({
      now: () => NOW,
      timeoutMs: 10,
      credential: async () => credential,
      fetch: fakeFetch(async () => {
        called = true
        return response({ usage: snapshot })
      }),
    })
    assert.deepEqual(await client.get(), { ok: false, reason: "missing-credential" })
    assert.equal(called, false)
  }
})

test("401 and 403 are unauthorized", async () => {
  for (const status of [401, 403]) {
    const client = createUsageClient({
      now: () => NOW,
      timeoutMs: 10,
      credential: async () => ({ type: "key", key: "key" }),
      fetch: fakeFetch(async () => response({ error: "no" }, status)),
    })
    assert.deepEqual(await client.get(), { ok: false, reason: "unauthorized", status })
  }
})

test("other HTTP failures are reported", async () => {
  const client = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => response({ error: "server" }, 500)),
  })
  assert.deepEqual(await client.get(), { ok: false, reason: "http-error", status: 500 })
})

test("a timeout is distinguished from a network error", async () => {
  const timeout = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => {
      throw new DOMException("timed out", "TimeoutError")
    }),
  })
  assert.deepEqual(await timeout.get(), { ok: false, reason: "timeout" })

  const network = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => {
      throw new TypeError("fetch failed")
    }),
  })
  assert.deepEqual(await network.get(), { ok: false, reason: "network" })
})

test("malformed JSON is reported without throwing", async () => {
  const client = createUsageClient({
    now: () => NOW,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => new Response("{not json", { status: 200 })),
  })
  assert.deepEqual(await client.get(), { ok: false, reason: "malformed", status: 200 })
})

test("responses are cached for sixty seconds", async () => {
  let calls = 0
  let now = NOW
  const client = createUsageClient({
    now: () => now,
    timeoutMs: 10,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => {
      calls += 1
      return response({ usage: snapshot })
    }),
  })

  await client.get()
  await client.get()
  assert.equal(calls, 1)

  now += 60_001
  await client.get()
  assert.equal(calls, 2)
})

test("restoration checks are throttled independently of the response cache", async () => {
  let calls = 0
  let now = NOW
  const client = createUsageClient({
    now: () => now,
    timeoutMs: 10,
    cacheTtlMs: 0,
    credential: async () => ({ type: "key", key: "key" }),
    fetch: fakeFetch(async () => {
      calls += 1
      return response({ usage: snapshot })
    }),
  })

  assert.equal((await client.checkRestoration())?.ok, true)
  assert.equal(await client.checkRestoration(), undefined)
  assert.equal(calls, 1)

  now += 5 * 60_000
  assert.equal((await client.checkRestoration())?.ok, true)
  assert.equal(calls, 2)
})

test("all-ok usage restores the robust profile", () => {
  assert.deepEqual(decideRestoration({ ok: true, snapshot }, freeProfile), { action: "restore" })
  assert.equal(allMetersOk(snapshot), true)
  assert.equal(rateLimitedMeter(snapshot), undefined)
})

test("a still rate-limited meter keeps free mode and reports a reset change", () => {
  const limited: UsageSnapshot = {
    ...snapshot,
    rolling: { status: "rate-limited", percent: 100, resetsAt: "2026-12-04T19:00:00.000Z" },
  }
  assert.deepEqual(decideRestoration({ ok: true, snapshot: limited }, freeProfile), {
    action: "stay",
    meter: "rolling",
    resetAt: "2026-12-04T19:00:00.000Z",
    resetChanged: true,
  })

  const same: UsageSnapshot = {
    ...snapshot,
    rolling: { status: "rate-limited", percent: 100, resetsAt: freeProfile.resetAt },
  }
  assert.deepEqual(decideRestoration({ ok: true, snapshot: same }, freeProfile), {
    action: "stay",
    meter: "rolling",
    resetAt: freeProfile.resetAt,
    resetChanged: false,
  })
})

test("unavailable or unexpected usage keeps free mode pending", () => {
  assert.deepEqual(decideRestoration({ ok: false, reason: "timeout" }, freeProfile), {
    action: "pending",
    reason: "usage-unavailable",
  })
  const unknown: UsageSnapshot = {
    ...snapshot,
    weekly: { status: "unknown", percent: 40 },
  }
  assert.deepEqual(decideRestoration({ ok: true, snapshot: unknown }, freeProfile), {
    action: "pending",
    reason: "unknown-status",
  })
})

test("restoration is due only after the recorded reset", () => {
  assert.equal(shouldCheckRestoration(freeProfile, Date.parse("2026-12-04T17:00:00.000Z")), false)
  assert.equal(shouldCheckRestoration(freeProfile, Date.parse("2026-12-04T17:32:57.000Z")), true)
  assert.equal(shouldCheckRestoration({ ...freeProfile, resetAt: undefined }, NOW), true)
  assert.equal(shouldCheckRestoration({ ...freeProfile, resetAt: "invalid" }, NOW), true)
  assert.equal(shouldCheckRestoration({ ...freeProfile, source: "user" }, NOW), false)
  assert.equal(shouldCheckRestoration({ ...freeProfile, mode: "robust" }, NOW), false)
})
