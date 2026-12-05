import assert from "node:assert/strict"
import test from "node:test"
import { ALTERNATIVE } from "../src/profiles.ts"
import { createAlternativeStore, handleRetry, type RetryEvent } from "../src/retry.ts"
import { readProfile, writeManual, writeProfile, type StorageLike } from "../src/state.ts"
import type { UsageSnapshot } from "../src/usage.ts"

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

const NOW = Date.parse("2026-12-04T12:00:00.000Z")

function usage(statuses: { rolling?: string; weekly?: string; monthly?: string }): UsageSnapshot {
  const meter = (status: string) => ({ status, percent: status === "ok" ? 10 : 100, resetsAt: "2026-12-04T17:32:57.000Z" })
  return {
    rolling: meter(statuses.rolling ?? "ok"),
    weekly: meter(statuses.weekly ?? "ok"),
    monthly: meter(statuses.monthly ?? "ok"),
  }
}

function failure(overrides: Partial<RetryEvent["error"]> = {}): RetryEvent {
  return {
    sessionID: "ses_test",
    agent: "orchestrator",
    model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
    error: { type: "APIError", message: "failed", ...overrides },
    attempt: 1,
    decision: { retry: false },
  }
}

test("a shared 5-hour limit activates free mode and retries immediately", async () => {
  const storage = new MemoryStorage()
  const shared: unknown[] = []
  const event = failure({
    status: 429,
    retryAfterMs: 3_600_000,
    response: {
      body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "5 hour" } } }),
    },
  })

  await handleRetry(event, {
    storage,
    now: () => NOW,
    onShared: (activation) => {
      shared.push(activation)
    },
  })

  assert.deepEqual(event.decision, { retry: true, delay: 0 })
  assert.deepEqual(await readProfile(storage), {
    profile: {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: "2026-12-04T13:00:00.000Z",
      activatedAt: "2026-12-04T12:00:00.000Z",
    },
  })
  assert.deepEqual(shared, [
    { sessionID: "ses_test", agent: "orchestrator", meter: "rolling", resetAt: "2026-12-04T13:00:00.000Z" },
  ])
})

// Spec "Manual model selection is authoritative": automation must leave a manual
// session on its selected model. The confirmed shared limit may still switch the
// shared profile to free for non-manual sessions, and that switch stays visible.
test("a shared limit does not retry a manual session or replace its model but still announces free mode", async () => {
  const storage = new MemoryStorage()
  const manual = { providerID: "opencode-go", id: "hy4-flash", variant: "high" } as const
  await writeManual(storage, "ses_test", { model: manual, at: "2026-12-04T11:00:00.000Z" })
  const event = {
    ...failure({
      response: { body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "5 hour" } } }) },
    }),
    model: manual,
  }
  const shared: unknown[] = []

  await handleRetry(event, {
    storage,
    now: () => NOW,
    onShared: (activation) => {
      shared.push(activation)
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(event.model, manual)
  assert.equal((await readProfile(storage)).profile.mode, "free")
  assert.deepEqual(shared, [{ sessionID: "ses_test", agent: "orchestrator", meter: "rolling" }])
})

// Spec "Manual model selection is authoritative": even the documented
// model-specific paid alternative must not overwrite a manual selection.
test("a model-specific failure does not substitute a model in a manual session", async () => {
  const storage = new MemoryStorage()
  const manual = { providerID: "opencode-go", id: "hy4-flash", variant: "high" } as const
  await writeManual(storage, "ses_test", { model: manual, at: "2026-12-04T11:00:00.000Z" })
  const alternatives = createAlternativeStore(() => NOW)
  let substitutions = 0
  const event = { ...failure({ status: 500 }), model: manual }

  await handleRetry(event, {
    storage,
    now: () => NOW,
    alternatives,
    onSubstitution: () => {
      substitutions += 1
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(event.model, manual)
  assert.equal(alternatives.get("ses_test"), undefined)
  assert.equal(substitutions, 0)
  assert.equal((await readProfile(storage)).profile.mode, "robust")
})

// A source "user" profile is authoritative: shared activation is reserved for an
// automatic robust profile, so neither mode may be rewritten by a shared failure.
test("a user-forced profile is never switched by a shared failure", async () => {
  for (const mode of ["free", "robust"] as const) {
    const storage = new MemoryStorage()
    await writeProfile(storage, { version: 1, mode, source: "user" })
    let shared = 0
    const event = failure({
      response: { body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "5 hour" } } }) },
    })

    await handleRetry(event, {
      storage,
      now: () => NOW,
      onShared: () => {
        shared += 1
      },
    })

    assert.deepEqual(event.decision, { retry: false })
    assert.deepEqual((await readProfile(storage)).profile, { version: 1, mode, source: "user" })
    assert.equal(shared, 0)
  }
})

// Spec "Free fallback maps every role to Beam Contributor": while the free profile
// is active, a model-specific failure must not route the request to a paid model.
test("the free profile never substitutes a paid alternative", async () => {
  const storage = new MemoryStorage()
  await writeProfile(storage, { version: 1, mode: "free", source: "auto" })
  const alternatives = createAlternativeStore(() => NOW)
  let substitutions = 0
  const event = failure({ status: 500 })

  await handleRetry(event, {
    storage,
    now: () => NOW,
    alternatives,
    onSubstitution: () => {
      substitutions += 1
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.equal(alternatives.get("ses_test"), undefined)
  assert.equal(substitutions, 0)
})

// Design D7: activating free mode clears all one-shot paid alternatives, so a
// stale substitution cannot survive into the free profile. Tie the clearing to
// an actual activation rather than to any unrelated failure.
test("shared activation clears one-shot alternatives", async () => {
  const storage = new MemoryStorage()
  const alternatives = createAlternativeStore(() => NOW)
  const alternative = ALTERNATIVE.orchestrator
  assert.ok(alternative)
  alternatives.set("ses_other", alternative)
  const event = failure({
    response: { body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "weekly" } } }) },
  })

  await handleRetry(event, { storage, now: () => NOW, alternatives })

  assert.deepEqual(event.decision, { retry: true, delay: 0 })
  assert.equal((await readProfile(storage)).profile.mode, "free")
  assert.equal(alternatives.get("ses_other"), undefined)
})

// A 429 the usage endpoint cannot confirm is model-specific. It must not become a
// paid substitution in a manual session either, since the manual model is authoritative.
test("an unconfirmed 429 stops a manual session without a paid substitution", async () => {
  const storage = new MemoryStorage()
  const manual = { providerID: "opencode-go", id: "hy4-flash", variant: "high" } as const
  await writeManual(storage, "ses_test", { model: manual, at: "2026-12-04T11:00:00.000Z" })
  const alternatives = createAlternativeStore(() => NOW)
  let substitutions = 0
  const event = { ...failure({ status: 429 }), model: manual }

  await handleRetry(event, {
    storage,
    now: () => NOW,
    usage: async () => usage({}),
    alternatives,
    onSubstitution: () => {
      substitutions += 1
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(event.model, manual)
  assert.equal(alternatives.get("ses_test"), undefined)
  assert.equal(substitutions, 0)
  assert.equal((await readProfile(storage)).profile.mode, "robust")
})

// The free profile routes every role to Beam Contributor, so an unconfirmed 429
// must not silently install the orchestrator's paid alternative.
test("an unconfirmed 429 in free mode never substitutes a paid alternative", async () => {
  const storage = new MemoryStorage()
  await writeProfile(storage, { version: 1, mode: "free", source: "auto", meter: "rolling" })
  const alternatives = createAlternativeStore(() => NOW)
  let substitutions = 0
  const event = failure({ status: 429 })

  await handleRetry(event, {
    storage,
    now: () => NOW,
    usage: async () => usage({}),
    alternatives,
    onSubstitution: () => {
      substitutions += 1
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.equal(alternatives.get("ses_test"), undefined)
  assert.equal(substitutions, 0)
  assert.equal((await readProfile(storage)).profile.mode, "free")
})

// The usage-confirmation path is a second route into shared activation; it must
// honour the authoritative "user" source just like the classified-error path.
test("a usage-confirmed shared limit does not switch a user-forced profile", async () => {
  for (const mode of ["free", "robust"] as const) {
    const storage = new MemoryStorage()
    await writeProfile(storage, { version: 1, mode, source: "user" })
    let shared = 0
    const event = failure({ status: 429 })

    await handleRetry(event, {
      storage,
      now: () => NOW,
      usage: async () => usage({ weekly: "rate-limited" }),
      onShared: () => {
        shared += 1
      },
    })

    assert.deepEqual(event.decision, { retry: false })
    assert.deepEqual((await readProfile(storage)).profile, { version: 1, mode, source: "user" })
    assert.equal(shared, 0)
  }
})

// Shared activation clears paid alternatives globally, even when the session that
// triggered it is manual and therefore not retried itself.
test("a manual-triggered shared limit still clears other sessions' alternatives", async () => {
  const storage = new MemoryStorage()
  const manual = { providerID: "opencode-go", id: "hy4-flash", variant: "high" } as const
  await writeManual(storage, "ses_test", { model: manual, at: "2026-12-04T11:00:00.000Z" })
  const alternatives = createAlternativeStore(() => NOW)
  const alternative = ALTERNATIVE.orchestrator
  assert.ok(alternative)
  alternatives.set("ses_other", alternative)
  const event = {
    ...failure({
      response: { body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "5 hour" } } }) },
    }),
    model: manual,
  }

  await handleRetry(event, { storage, now: () => NOW, alternatives })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(event.model, manual)
  assert.equal(alternatives.get("ses_other"), undefined)
  assert.equal((await readProfile(storage)).profile.mode, "free")
})

test("weekly and monthly shared limits persist their meter", async () => {
  for (const limitName of ["weekly", "monthly"] as const) {
    const storage = new MemoryStorage()
    const event = failure({
      response: { body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName } } }) },
    })
    await handleRetry(event, { storage, now: () => NOW })
    const read = await readProfile(storage)
    assert.equal(read.profile.mode, "free")
    assert.equal(read.profile.meter, limitName)
    assert.equal(read.profile.resetAt, undefined)
  }
})

test("an unnamed shared limit still activates free mode", async () => {
  const storage = new MemoryStorage()
  const event = failure({ type: "GoUsageLimitError" })
  await handleRetry(event, { storage, now: () => NOW })

  const read = await readProfile(storage)
  assert.equal(read.profile.mode, "free")
  assert.equal(read.profile.meter, undefined)
  assert.equal(event.decision.retry, true)
})

test("an entitlement failure stops retrying and leaves the profile alone", async () => {
  const storage = new MemoryStorage()
  let blocked = 0
  const event = failure({
    status: 403,
    response: { body: JSON.stringify({ error: { type: "EntitlementError" } }) },
  })

  await handleRetry(event, {
    storage,
    now: () => NOW,
    onBlocked: () => {
      blocked += 1
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.equal((await readProfile(storage)).profile.mode, "robust")
  assert.equal(blocked, 1)
})

test("an ambiguous 429 confirmed by the usage endpoint activates the exhausted meter", async () => {
  const storage = new MemoryStorage()
  const event = failure({ status: 429 })
  await handleRetry(event, {
    storage,
    now: () => NOW,
    usage: async () => usage({ weekly: "rate-limited" }),
  })

  const read = await readProfile(storage)
  assert.equal(read.profile.mode, "free")
  assert.equal(read.profile.meter, "weekly")
  assert.equal(read.profile.resetAt, "2026-12-04T17:32:57.000Z")
  assert.deepEqual(event.decision, { retry: true, delay: 0 })
})

test("an unconfirmed 429 becomes a model-specific alternative for the orchestrator", async () => {
  const storage = new MemoryStorage()
  const alternatives = createAlternativeStore(() => NOW)
  const substitutions: unknown[] = []
  const event = failure({ status: 429 })

  await handleRetry(event, {
    storage,
    now: () => NOW,
    usage: async () => usage({}),
    alternatives,
    onSubstitution: (input) => {
      substitutions.push(input)
    },
  })

  assert.deepEqual(event.decision, { retry: true, delay: 0 })
  assert.deepEqual(alternatives.get("ses_test"), ALTERNATIVE.orchestrator)
  assert.equal(substitutions.length, 1)

  const second = failure({ status: 429 })
  const stopped: string[] = []
  await handleRetry(second, {
    storage,
    now: () => NOW,
    usage: async () => usage({}),
    alternatives,
    onStopped: (input) => {
      stopped.push(input.reason)
    },
  })
  assert.deepEqual(second.decision, { retry: false })
  assert.deepEqual(stopped, ["alternative-exhausted"])
})

test("a model-specific failure without a role alternative stops", async () => {
  const storage = new MemoryStorage()
  const stopped: string[] = []
  const event = { ...failure({ status: 500 }), agent: "backend" }

  await handleRetry(event, {
    storage,
    now: () => NOW,
    onStopped: (input) => {
      stopped.push(input.reason)
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(stopped, ["no-alternative"])
})

test("an unknown failure stops without switching models", async () => {
  const storage = new MemoryStorage()
  const stopped: string[] = []
  const event = failure()

  await handleRetry(event, {
    storage,
    now: () => NOW,
    onStopped: (input) => {
      stopped.push(input.reason)
    },
  })

  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(stopped, ["unknown"])
})

test("foreign providers and unmanaged agents are ignored", async () => {
  const storage = new MemoryStorage()
  const foreign = {
    ...failure({ status: 429 }),
    model: { providerID: "anthropic", id: "claude-sonnet-4" },
  }
  assert.equal(await handleRetry(foreign, { storage, now: () => NOW }), undefined)
  assert.deepEqual(foreign.decision, { retry: false })

  const unmanaged = { ...failure({ status: 429 }), agent: "build" }
  assert.equal(await handleRetry(unmanaged, { storage, now: () => NOW }), undefined)
  assert.deepEqual(unmanaged.decision, { retry: false })
})
