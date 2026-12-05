import assert from "node:assert/strict"
import test from "node:test"
import {
  DEFAULT_PROFILE,
  MANUAL_PREFIX,
  PROFILE_KEY,
  listManual,
  markNotice,
  noticeSeen,
  parseProfile,
  readManual,
  readProfile,
  removeManual,
  writeManual,
  writeProfile,
  type StorageLike,
} from "../src/state.ts"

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
  }): Promise<{ entries: ReadonlyArray<{ key: string; value: unknown }>; next?: string }> {
    const keys = [...this.values.keys()]
      .filter((key) => key.startsWith(options.prefix) && (options.after === undefined || key > options.after))
      .sort()
    const limit = options.limit ?? 100
    const page = keys.slice(0, limit)
    return {
      entries: page.map((key) => ({ key, value: this.values.get(key) })),
      ...(keys.length > limit ? { next: page[page.length - 1] } : {}),
    }
  }
}

test("profile round-trips through storage", async () => {
  const storage = new MemoryStorage()
  const profile = {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "rolling",
    resetAt: "2026-12-04T17:32:57.000Z",
    activatedAt: "2026-12-04T12:00:00.000Z",
  } as const

  await writeProfile(storage, profile)
  assert.deepEqual(await readProfile(storage), { profile })
})

test("a missing profile falls back to robust without a warning", async () => {
  const storage = new MemoryStorage()
  assert.deepEqual(await readProfile(storage), { profile: DEFAULT_PROFILE })
})

test("a version mismatch falls back to robust", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 2, mode: "free", source: "auto" })
  assert.deepEqual(await readProfile(storage), { profile: DEFAULT_PROFILE, issue: "version-mismatch" })
})

test("corrupt values fall back to robust", async () => {
  for (const value of ["free", 42, [], { version: 1, mode: "turbo", source: "auto" }, { version: 1, mode: "free" }]) {
    const storage = new MemoryStorage()
    await storage.set(PROFILE_KEY, value)
    assert.deepEqual(await readProfile(storage), { profile: DEFAULT_PROFILE, issue: "corrupt" })
  }
  assert.deepEqual(parseProfile({ version: 1, mode: "free", source: "auto", meter: "daily" }), {
    profile: DEFAULT_PROFILE,
    issue: "corrupt",
  })
})

test("a storage read failure falls back to robust", async () => {
  const storage = new MemoryStorage()
  storage.get = async () => {
    throw new Error("storage offline")
  }
  assert.deepEqual(await readProfile(storage), { profile: DEFAULT_PROFILE, issue: "corrupt" })
})

test("manual entries round-trip and can be removed", async () => {
  const storage = new MemoryStorage()
  const entry = { model: { providerID: "opencode-go", id: "hy4-flash", variant: "high" }, at: "2026-12-04T12:00:00.000Z" }

  assert.equal(await readManual(storage, "ses_1"), undefined)
  await writeManual(storage, "ses_1", entry)
  assert.deepEqual(await readManual(storage, "ses_1"), entry)

  await removeManual(storage, "ses_1")
  assert.equal(await readManual(storage, "ses_1"), undefined)
})

test("a corrupt manual entry is removed when read", async () => {
  const storage = new MemoryStorage()
  const key = `${MANUAL_PREFIX}ses_broken`
  await storage.set(key, { model: { providerID: "opencode-go" }, at: "now" })

  assert.equal(await readManual(storage, "ses_broken"), undefined)
  assert.equal(storage.values.has(key), false)
})

test("manual entries list across scan pages", async () => {
  const storage = new MemoryStorage()
  for (let index = 0; index < 105; index += 1) {
    const sessionID = `ses_${String(index).padStart(3, "0")}`
    await writeManual(storage, sessionID, {
      model: { providerID: "opencode-go", id: "hy4-flash" },
      at: "2026-12-04T12:00:00.000Z",
    })
  }
  const records = await listManual(storage)
  assert.equal(records.length, 105)
  assert.equal(records[0].sessionID, "ses_000")
  assert.equal(records[104].sessionID, "ses_104")
})

test("notice keys deduplicate and distinguish windows", async () => {
  const storage = new MemoryStorage()
  assert.equal(await noticeSeen(storage, "rolling:reset-a"), false)

  await markNotice(storage, "rolling:reset-a", "2026-12-04T12:00:00.000Z")
  assert.equal(await noticeSeen(storage, "rolling:reset-a"), true)
  assert.equal(await noticeSeen(storage, "rolling:reset-b"), false)
})
