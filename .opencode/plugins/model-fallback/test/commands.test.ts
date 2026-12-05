import assert from "node:assert/strict"
import test from "node:test"
import { executeCommand, parseCommandAction, type CommandContext } from "../src/commands.ts"
import { fallbackNoticeKey } from "../src/notify.ts"
import {
  PROFILE_KEY,
  markNotice,
  noticeSeen,
  readManual,
  readProfile,
  writeManual,
  type StorageLike,
} from "../src/state.ts"
import type { UsageClient, UsageSnapshot } from "../src/usage.ts"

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

const NOW = Date.parse("2026-12-04T18:00:00.000Z")

const usage: UsageSnapshot = {
  rolling: { status: "rate-limited", percent: 100, resetsAt: "2026-12-04T17:32:57.000Z" },
  weekly: { status: "ok", percent: 40, resetsAt: "2026-12-07T00:00:00.000Z" },
  monthly: { status: "ok", percent: 20, resetsAt: "2027-01-01T00:00:00.000Z" },
}

function fakeUsage(result: Awaited<ReturnType<UsageClient["get"]>> = { ok: true, snapshot: usage }): UsageClient {
  return {
    async get() {
      return result
    },
    async checkRestoration() {
      return result
    },
  }
}

function context(storage: StorageLike, replies: Array<{ text: string; description: string }>): CommandContext {
  return {
    sessionID: "ses_1",
    storage,
    usage: fakeUsage(),
    now: () => NOW,
    timeZone: "Europe/Prague",
    async reply(text, description) {
      replies.push({ text, description })
    },
  }
}

test("command arguments are parsed with a status default", () => {
  assert.equal(parseCommandAction(""), "status")
  assert.equal(parseCommandAction("status"), "status")
  assert.equal(parseCommandAction("/model-fallback free"), "free")
  assert.equal(parseCommandAction("  ROBUST extra"), "robust")
  assert.equal(parseCommandAction("/model-fallback"), "status")
  assert.equal(parseCommandAction("bogus"), undefined)
})

test("status reports profile, manual sessions, and usage", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "rolling",
    resetAt: "2026-12-04T17:32:57.000Z",
  })
  await writeManual(storage, "ses_other", {
    model: { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
    at: "2026-12-04T12:00:00.000Z",
  })
  const replies: Array<{ text: string; description: string }> = []

  assert.equal(await executeCommand(context(storage, replies), "status"), "status")
  assert.equal(replies.length, 1)
  assert.match(replies[0].text, /Profile: free \(source: auto\)/)
  assert.match(replies[0].text, /Meter: rolling/)
  assert.match(replies[0].text, /18:32/)
  assert.match(replies[0].text, /Manual sessions: ses_other/)
  assert.match(replies[0].text, /This session: automatic/)
  assert.match(replies[0].text, /rolling 100% rate-limited/)
  assert.match(replies[0].text, /weekly 40% ok/)
})

test("auto clears only the current session's manual entry and keeps the mode", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "user", meter: "weekly" })
  await writeManual(storage, "ses_1", {
    model: { providerID: "opencode-go", id: "hy4-flash" },
    at: "2026-12-04T12:00:00.000Z",
  })
  await writeManual(storage, "ses_2", {
    model: { providerID: "opencode-go", id: "hy4-flash" },
    at: "2026-12-04T12:00:00.000Z",
  })
  const replies: Array<{ text: string; description: string }> = []

  assert.equal(await executeCommand(context(storage, replies), "auto"), "auto")
  assert.equal(await readManual(storage, "ses_1"), undefined)
  assert.notEqual(await readManual(storage, "ses_2"), undefined)
  assert.equal((await readProfile(storage)).profile.source, "auto")
  assert.equal((await readProfile(storage)).profile.mode, "free")
  assert.match(replies[0].text, /Manual model selection cleared/)
  assert.match(replies[0].text, /shared profile is free/)
})

test("free forces the free profile and discloses Beam training", async () => {
  const storage = new MemoryStorage()
  const replies: Array<{ text: string; description: string }> = []

  assert.equal(await executeCommand(context(storage, replies), "free"), "free")
  const read = await readProfile(storage)
  assert.equal(read.profile.mode, "free")
  assert.equal(read.profile.source, "user")
  assert.equal(read.profile.meter, undefined)
  assert.equal(read.profile.activatedAt, "2026-12-04T18:00:00.000Z")
  assert.match(replies[0].text, /beam-contributor#max/)
  assert.match(replies[0].text, /beam-contributor#high/)
  assert.match(replies[0].text, /trains on request data/i)
  assert.match(replies[0].text, /30 days/)
})

// Design D10: the robust action forces the profile, clears the fallback meter state
// and the fallback notice key, and warns that a still-exhausted allowance will fail.
// Only the fallback notice key is released; unrelated notices stay deduplicated.
test("robust forces robust, clears the fallback notice key and meter state, and warns about exhaustion", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "monthly",
    resetAt: "2027-01-01T00:00:00.000Z",
  })
  const notice = fallbackNoticeKey("monthly", "2027-01-01T00:00:00.000Z")
  await markNotice(storage, notice, "2026-12-04T12:00:00.000Z")
  const unrelatedNotice = "blocked:beam:orchestrator"
  await markNotice(storage, unrelatedNotice, "2026-12-04T12:00:00.000Z")
  const replies: Array<{ text: string; description: string }> = []

  assert.equal(await executeCommand(context(storage, replies), "robust"), "robust")
  assert.equal(await noticeSeen(storage, notice), false)
  assert.equal(await noticeSeen(storage, unrelatedNotice), true)
  const read = await readProfile(storage)
  assert.deepEqual(read.profile, {
    version: 1,
    mode: "robust",
    source: "user",
    activatedAt: "2026-12-04T18:00:00.000Z",
  })
  assert.match(replies[0].text, /Robust profile forced/)
  assert.match(replies[0].text, /deepseek-v4.1-flash#max/)
  assert.match(replies[0].text, /fail until it resets/)
})

test("an unknown action returns usage plus the valid actions", async () => {
  const storage = new MemoryStorage()
  const replies: Array<{ text: string; description: string }> = []

  assert.equal(await executeCommand(context(storage, replies), "turbo"), "help")
  assert.match(replies[0].text, /Unknown action "turbo"/)
  assert.match(replies[0].text, /Valid actions: status, auto, free, robust/)
  assert.match(replies[0].text, /Profile: robust/)
  assert.match(replies[0].description, /usage/i)
})

test("status survives an unavailable usage endpoint", async () => {
  const storage = new MemoryStorage()
  const replies: Array<{ text: string; description: string }> = []
  const ctx = { ...context(storage, replies), usage: fakeUsage({ ok: false, reason: "timeout" }) }

  await executeCommand(ctx, "status")
  assert.match(replies[0].text, /Usage: unavailable \(timeout\)/)
})
