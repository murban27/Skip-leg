import assert from "node:assert/strict"
import test from "node:test"
import { FREE, ROBUST, type ModelRef, type Role } from "../src/profiles.ts"
import { createResolver, type ResolveEvent } from "../src/resolve.ts"
import { PROFILE_KEY, writeManual, type StorageLike } from "../src/state.ts"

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

const ROLES: Role[] = ["orchestrator", "researcher", "frontend", "backend", "tester"]

function event(
  agent: string,
  model: ModelRef = { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
): ResolveEvent {
  return { sessionID: "ses_test", agent, model: { ...model } }
}

test("robust and free profiles reach a fake resolve event", async () => {
  const storage = new MemoryStorage()
  const resolver = createResolver({ storage, beamAvailable: async () => true })

  for (const role of ROLES) {
    await storage.set(PROFILE_KEY, { version: 1, mode: "robust", source: "auto" })
    const robust = event(role)
    await resolver.handle(robust)
    assert.deepEqual(robust.model, ROBUST[role])

    await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "auto" })
    const free = event(role)
    await resolver.handle(free)
    assert.deepEqual(free.model, FREE[role])
  }
})

test("a manual session is untouched in free mode", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "auto" })
  const manual = { providerID: "opencode-go", id: "hy4-flash", variant: "high" } as const
  await writeManual(storage, "ses_test", { model: manual, at: "2026-12-04T12:00:00.000Z" })

  const resolver = createResolver({ storage, beamAvailable: async () => true })
  const request = event("orchestrator")
  assert.deepEqual(await resolver.handle(request), { kind: "keep", reason: "manual" })
  assert.deepEqual(request.model, { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" })
})

test("a non-opencode-go selection is untouched", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "auto" })
  const resolver = createResolver({ storage, beamAvailable: async () => false })

  const request = event("orchestrator", { providerID: "anthropic", id: "claude-sonnet-4" })
  assert.deepEqual(await resolver.handle(request), { kind: "keep", reason: "foreign-provider" })
  assert.deepEqual(request.model, { providerID: "anthropic", id: "claude-sonnet-4" })
})

test("an unavailable Beam Contributor is reported without switching", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "auto" })
  const blocked: string[] = []
  const resolver = createResolver({
    storage,
    beamAvailable: async () => false,
    onBlocked: (request) => {
      blocked.push(request.agent)
    },
  })

  const request = event("backend")
  assert.deepEqual(await resolver.handle(request), {
    kind: "blocked",
    reason: "beam-unavailable",
    model: FREE.backend,
  })
  assert.deepEqual(blocked, ["backend"])
  assert.deepEqual(request.model, FREE.backend)
})

test("a live alternative is applied for its role", async () => {
  const storage = new MemoryStorage()
  const resolver = createResolver({
    storage,
    beamAvailable: async () => true,
    alternative: () => ({ providerID: "opencode-go", id: "kimi-k3.1-pro", variant: "max" }),
  })

  const request = event("orchestrator")
  await resolver.handle(request)
  assert.deepEqual(request.model, { providerID: "opencode-go", id: "kimi-k3.1-pro", variant: "max" })
})

test("unmanaged agents keep their selection", async () => {
  const storage = new MemoryStorage()
  await storage.set(PROFILE_KEY, { version: 1, mode: "free", source: "auto" })
  const resolver = createResolver({ storage, beamAvailable: async () => true })

  const request = event("build")
  assert.deepEqual(await resolver.handle(request), { kind: "keep", reason: "unmanaged" })
  assert.deepEqual(request.model, { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" })
})
