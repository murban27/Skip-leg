import assert from "node:assert/strict"
import test from "node:test"
import {
  buildFallbackWarning,
  deliverFallbackWarning,
  deliverNotice,
  formatReset,
  type NoticeSession,
} from "../src/notify.ts"
import type { StorageLike } from "../src/state.ts"

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, unknown>()

  async get(key: string): Promise<unknown> {
    return this.values.get(key)
  }

  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, structuredClone(value))
  }

  async remove(key: string): Promise<void> {
    this.values.delete(key)
  }

  async scan(options: {
    prefix: string
    after?: string
    limit?: number
  }): Promise<{ entries: ReadonlyArray<{ key: string; value: unknown }> }> {
    return {
      entries: [...this.values.entries()]
        .filter(([key]) => key.startsWith(options.prefix))
        .map(([key, value]) => ({ key, value })),
    }
  }
}

function fakeSession(): NoticeSession & { readonly calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = []
  return {
    calls,
    async synthetic(input) {
      calls.push(input)
      return { ok: true }
    },
  }
}

const NOW = Date.parse("2026-12-04T18:00:00.000Z")

test("the fallback warning discloses the meter, reset, models, privacy, and recovery", () => {
  const text = buildFallbackWarning({
    meter: "rolling",
    resetAt: "2026-12-04T17:32:57.000Z",
    timeZone: "Europe/Prague",
  })

  assert.match(text, /shared Go 5-hour allowance is exhausted/i)
  assert.match(text, /18:32/)
  assert.match(text, /17:32 UTC/)
  assert.match(text, /opencode-go\/beam-contributor#max/)
  assert.match(text, /opencode-go\/beam-contributor#high/)
  assert.match(text, /trains on request data/i)
  assert.match(text, /30 days/i)
  for (const action of ["status", "free", "robust", "auto"]) {
    assert.match(text, new RegExp(`/model-fallback ${action}`))
  }
})

test("unknown meter and reset still produce a complete warning", () => {
  const text = buildFallbackWarning({ timeZone: "Europe/Prague" })
  assert.match(text, /shared Go allowance is exhausted/i)
  assert.match(text, /Reset time is not known yet/i)
  assert.match(text, /beam-contributor/i)
  assert.equal(formatReset(undefined, "Europe/Prague"), "Reset time is not known yet; automatic restoration checks the usage endpoint.")
  assert.equal(formatReset("not a date", "Europe/Prague"), "Reset time is not known yet; automatic restoration checks the usage endpoint.")
})

test("repeated activations in one window do not duplicate the warning", async () => {
  const storage = new MemoryStorage()
  const session = fakeSession()
  const logs: string[] = []
  const deps = { storage, session, now: () => NOW, log: (line: string) => logs.push(line), timeZone: "Europe/Prague" }

  assert.equal(
    await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: "2026-12-04T17:32:57.000Z" }),
    true,
  )
  assert.equal(
    await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: "2026-12-04T17:32:57.000Z" }),
    false,
  )
  assert.equal(session.calls.length, 1)
  assert.equal(logs.length, 1)
  assert.deepEqual(session.calls[0], {
    sessionID: "ses_1",
    text: buildFallbackWarning({
      meter: "rolling",
      resetAt: "2026-12-04T17:32:57.000Z",
      timeZone: "Europe/Prague",
    }),
    description: "Model fallback activated",
    delivery: "queue",
    resume: false,
  })
})

test("a new reset window produces a new warning", async () => {
  const storage = new MemoryStorage()
  const session = fakeSession()
  const deps = { storage, session, now: () => NOW }

  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: "2026-12-04T17:32:57.000Z" })
  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: "2026-12-04T22:00:00.000Z" })
  assert.equal(session.calls.length, 2)
})

test("a forced warning bypasses deduplication", async () => {
  const storage = new MemoryStorage()
  const session = fakeSession()
  const deps = { storage, session, now: () => NOW }

  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "weekly" })
  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "weekly", force: true })
  assert.equal(session.calls.length, 2)
})

test("a failed delivery releases the notice key for a retry", async () => {
  const storage = new MemoryStorage()
  let fail = true
  const session: NoticeSession = {
    async synthetic() {
      if (fail) throw new Error("session closed")
      return { ok: true }
    },
  }
  const deps = { storage, session, now: () => NOW }

  await assert.rejects(deliverNotice(deps, { sessionID: "ses_1", key: "test", text: "hello" }))
  fail = false
  assert.equal(await deliverNotice(deps, { sessionID: "ses_1", key: "test", text: "hello" }), true)
})
