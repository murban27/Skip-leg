/**
 * Independent, spec-derived verification for the model-fallback plugin.
 *
 * Expectations are written as literal strings and observable outcomes from
 * openspec/changes/modernize-opencode-agent-workflow/specs/model-resilience/spec.md
 * rather than by importing the plugin's own profile tables or reusing its test
 * assertions. All I/O is faked: the usage endpoint is never contacted.
 */
import assert from "node:assert/strict"
import test from "node:test"

import plugin from "../src/index.ts"
import { classifyError, meterFromLimitName, type SessionErrorLike } from "../src/classify.ts"
import { executeCommand, type CommandContext } from "../src/commands.ts"
import { buildFallbackWarning, deliverFallbackWarning, deliverNotice, type NoticeSession } from "../src/notify.ts"
import { formatModel, resolveModel, type ModelRef } from "../src/profiles.ts"
import { createResolver, type ResolveEvent } from "../src/resolve.ts"
import { createAlternativeStore, handleRetry, type RetryEvent } from "../src/retry.ts"
import {
  PROFILE_KEY,
  readManual,
  readProfile,
  writeManual,
  writeProfile,
  type Profile,
  type StorageLike,
} from "../src/state.ts"
import {
  allMetersOk,
  decideRestoration,
  rateLimitedMeter,
  shouldCheckRestoration,
  type CredentialLike,
  type MeterUsage,
  type UsageClient,
  type UsageSnapshot,
} from "../src/usage.ts"

// ---------------------------------------------------------------------------
// Literal expectations taken from the specification
// ---------------------------------------------------------------------------

const ROBUST_BY_ROLE: Readonly<Record<string, string>> = {
  orchestrator: "opencode-go/deepseek-v4.1-flash#max",
  frontend: "opencode-go/hy4-flash#high",
  backend: "opencode-go/hy4-flash#high",
  tester: "opencode-go/hy4-flash#high",
  researcher: "opencode-go/hy4-flash#high",
}

const FREE_BY_ROLE: Readonly<Record<string, string>> = {
  orchestrator: "opencode-go/beam-contributor#max",
  frontend: "opencode-go/beam-contributor#high",
  backend: "opencode-go/beam-contributor#high",
  tester: "opencode-go/beam-contributor#high",
  researcher: "opencode-go/beam-contributor#high",
}

const ORCHESTRATOR_ALTERNATIVE: ModelRef = { providerID: "opencode-go", id: "kimi-k3.1-pro", variant: "max" }
const ORCHESTRATOR_ALTERNATIVE_TEXT = "opencode-go/kimi-k3.1-pro#max"
const MANUAL_TEXT = "opencode-go/hy4-flash#high"

const FIXED_NOW = Date.parse("2026-12-04T12:00:00.000Z")
const FIXED_RESET = "2026-12-04T17:32:57.000Z"

function goModel(id: string, variant?: string): ModelRef {
  return { providerID: "opencode-go", id, ...(variant === undefined ? {} : { variant }) }
}

function pastReset(): string {
  return new Date(Date.now() - 60_000).toISOString()
}

function futureReset(): string {
  return new Date(Date.now() + 3_600_000).toISOString()
}

// ---------------------------------------------------------------------------
// Independent fakes
// ---------------------------------------------------------------------------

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
    const limit = options.limit ?? 100
    const keys = [...this.values.keys()]
      .filter((key) => key.startsWith(options.prefix) && (options.after === undefined || key > options.after))
      .sort()
    const page = keys.slice(0, limit)
    return {
      entries: page.map((key) => ({ key, value: this.values.get(key) })),
      ...(keys.length > limit ? { next: page[page.length - 1] } : {}),
    }
  }
}

function noticeRecorder(): NoticeSession & { readonly calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = []
  return {
    calls,
    async synthetic(input) {
      calls.push({ ...input } as Record<string, unknown>)
      return { ok: true }
    },
  }
}

function meter(status: string, resetsAt = FIXED_RESET): MeterUsage {
  return { status, ...(status === "ok" ? { percent: 10 } : { percent: 100 }), resetsAt }
}

function snapshot(statuses: {
  rolling?: string
  weekly?: string
  monthly?: string
} = {}): UsageSnapshot {
  return {
    rolling: meter(statuses.rolling ?? "ok"),
    weekly: meter(statuses.weekly ?? "ok"),
    monthly: meter(statuses.monthly ?? "ok"),
  }
}

function usageBodyAllOk(): unknown {
  return { usage: snapshot({}) }
}

function freeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "rolling",
    resetAt: FIXED_RESET,
    activatedAt: new Date(FIXED_NOW).toISOString(),
    ...overrides,
  }
}

function resolveEvent(agent: string, sessionID = "ses_1", model: ModelRef = goModel("deepseek-v4.1-flash", "max")): ResolveEvent {
  return { sessionID, agent, model: { ...model } }
}

function failure(status: number | undefined, type = "APIError"): SessionErrorLike {
  return { type, message: "request failed", ...(status === undefined ? {} : { status }) }
}

function retryEvent(overrides: Partial<RetryEvent> = {}): RetryEvent {
  return {
    sessionID: "ses_retry",
    agent: "orchestrator",
    model: goModel("deepseek-v4.1-flash", "max"),
    error: failure(500),
    attempt: 1,
    decision: { retry: false },
    ...overrides,
  }
}

function fakeUsage(): UsageClient {
  return {
    async get() {
      return { ok: true, snapshot: snapshot({}) }
    },
    async checkRestoration() {
      return { ok: true, snapshot: snapshot({}) }
    },
  }
}

// Plugin-level harness. Every network call is redirected to an in-memory fake
// fetch, so the live Go usage endpoint can never be reached.
type PluginContext = Parameters<typeof plugin.setup>[0]
type HookHandler = (event: any) => unknown

interface HarnessOptions {
  beamAvailable?: boolean
  credential?: CredentialLike
  version?: string
  agent?: string
  events?: Array<Record<string, unknown>>
  usage?: { body?: unknown; status?: number; error?: Error }
}

interface Harness {
  context: PluginContext
  storage: MemoryStorage
  notices: Array<Record<string, unknown>>
  handlers: Map<string, HookHandler>
  commands: Array<{ name: string; execute: (input: any) => Promise<void> }>
  fetchCalls: string[]
  restoreFetch: () => void
}

function harness(options: HarnessOptions = {}): Harness {
  const storage = new MemoryStorage()
  const notices: Array<Record<string, unknown>> = []
  const handlers = new Map<string, HookHandler>()
  const commands: Array<{ name: string; execute: (input: any) => Promise<void> }> = []

  const originalFetch = globalThis.fetch
  const fetchCalls: string[] = []
  globalThis.fetch = (async (input: unknown) => {
    fetchCalls.push(String(input))
    const configured = options.usage ?? {}
    if (configured.error !== undefined) throw configured.error
    return new Response(JSON.stringify(configured.body ?? usageBodyAllOk()), {
      status: configured.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof globalThis.fetch

  const context = {
    app: { name: "opencode", version: options.version ?? "2.4.0", channel: "stable" },
    location: { directory: "/tmp", workspaceID: "ws" },
    options: {},
    model: {
      async list() {
        return {
          location: { directory: "/tmp" },
          data:
            options.beamAvailable === false
              ? []
              : [
                  {
                    id: "beam-contributor",
                    modelID: "beam-contributor",
                    providerID: "opencode-go",
                    name: "Beam Contributor",
                    enabled: true,
                  },
                ],
        }
      },
    },
    integration: {
      connection: {
        async active() {
          return options.credential === undefined ? undefined : { id: "connection" }
        },
        async resolve() {
          return options.credential
        },
      },
    },
    storage,
    session: {
      async hook(name: string, callback: HookHandler) {
        handlers.set(name, callback)
        return { async dispose() {} }
      },
      async synthetic(input: Record<string, unknown>) {
        notices.push({ ...input })
        return { ok: true }
      },
      async get() {
        return { agent: options.agent ?? "orchestrator" }
      },
    },
    command: {
      async transform(callback: (editor: { add: (definition: any) => void }) => void) {
        callback({
          add(definition) {
            commands.push(definition)
          },
        })
        return { async dispose() {} }
      },
    },
    event: {
      subscribe(subscribeOptions?: { signal?: AbortSignal }) {
        return (async function* () {
          for (const event of options.events ?? []) {
            if (subscribeOptions?.signal?.aborted) return
            yield event
          }
          if (subscribeOptions?.signal?.aborted) return
          await new Promise<void>((resolve) => {
            subscribeOptions?.signal?.addEventListener("abort", () => resolve(), { once: true })
          })
        })()
      },
    },
  } as unknown as PluginContext

  return {
    context,
    storage,
    notices,
    handlers,
    commands,
    fetchCalls,
    restoreFetch: () => {
      globalThis.fetch = originalFetch
    },
  }
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function setup(options: HarnessOptions = {}): Promise<{ h: Harness; cleanup: () => Promise<void> }> {
  const h = harness(options)
  const result = await plugin.setup(h.context)
  await flush()
  return {
    h,
    cleanup: async () => {
      if (result !== undefined) await result()
      h.restoreFetch()
    },
  }
}

function noticeText(h: Harness): string {
  return h.notices.map((notice) => String(notice.text)).join("\n")
}

function resolveHook(h: Harness, event: ResolveEvent): Promise<unknown> {
  const handler = h.handlers.get("experimental.model.resolve")
  assert.ok(handler, "resolve hook registered")
  return Promise.resolve(handler(event))
}

function retryHook(h: Harness, event: RetryEvent): Promise<unknown> {
  const handler = h.handlers.get("retry")
  assert.ok(handler, "retry hook registered")
  return Promise.resolve(handler(event))
}

// ---------------------------------------------------------------------------
// 1. Routing
// ---------------------------------------------------------------------------

test("robust routing matches the documented model and variant for every managed role", () => {
  for (const [agent, expected] of Object.entries(ROBUST_BY_ROLE)) {
    const resolution = resolveModel({ agent, mode: "robust", manual: false, beamAvailable: true })
    assert.equal(resolution.kind, "switch")
    if (resolution.kind === "switch") assert.equal(formatModel(resolution.model), expected)
  }
})

test("the request resolver applies robust routing to a managed Go event", async () => {
  const storage = new MemoryStorage()
  const resolver = createResolver({ storage, beamAvailable: async () => true })
  for (const [agent, expected] of Object.entries(ROBUST_BY_ROLE)) {
    const event = resolveEvent(agent)
    const resolution = await resolver.handle(event)
    assert.equal(resolution.kind, "switch")
    assert.equal(formatModel(event.model), expected)
  }
})

test("free fallback routes every role to Beam Contributor with #max only for the orchestrator", async () => {
  const storage = new MemoryStorage()
  const resolver = createResolver({ storage, beamAvailable: async () => true })
  await writeProfile(storage, { version: 1, mode: "free", source: "auto" })

  for (const [agent, expected] of Object.entries(FREE_BY_ROLE)) {
    const resolution = resolveModel({ agent, mode: "free", manual: false, beamAvailable: true })
    assert.equal(resolution.kind, "switch")
    if (resolution.kind === "switch") assert.equal(formatModel(resolution.model), expected)

    const event = resolveEvent(agent)
    await resolver.handle(event)
    assert.equal(formatModel(event.model), expected)
  }
})

test("the documented paid alternative is available only for the orchestrator", () => {
  const resolution = resolveModel({
    agent: "orchestrator",
    mode: "robust",
    manual: false,
    beamAvailable: true,
    alternative: ORCHESTRATOR_ALTERNATIVE,
  })
  assert.equal(resolution.kind, "switch")
  if (resolution.kind === "switch") assert.equal(formatModel(resolution.model), ORCHESTRATOR_ALTERNATIVE_TEXT)

  const specialist = resolveModel({
    agent: "backend",
    mode: "robust",
    manual: false,
    beamAvailable: true,
  })
  assert.equal(specialist.kind, "switch")
  if (specialist.kind === "switch") assert.equal(formatModel(specialist.model), ROBUST_BY_ROLE.backend)
})

test("a confirmed shared limit wins over a live paid alternative", () => {
  const resolution = resolveModel({
    agent: "orchestrator",
    mode: "free",
    manual: false,
    beamAvailable: true,
    alternative: ORCHESTRATOR_ALTERNATIVE,
  })
  assert.equal(resolution.kind, "switch")
  if (resolution.kind === "switch") assert.equal(formatModel(resolution.model), FREE_BY_ROLE.orchestrator)
})

test("a model-specific failure substitutes the paid alternative and reports it", async () => {
  const { h, cleanup } = await setup()
  try {
    const event = retryEvent({ error: failure(500) })
    await retryHook(h, event)
    assert.deepEqual(event.decision, { retry: true, delay: 0 })
    assert.match(noticeText(h), /opencode-go\/deepseek-v4.1-flash#max/)
    assert.match(noticeText(h), /opencode-go\/kimi-k3\.1-pro#max/)
    assert.match(noticeText(h), /model-specific/i)
    assert.match(noticeText(h), /not a shared-allowance fallback/i)
  } finally {
    await cleanup()
  }
})

// ---------------------------------------------------------------------------
// 2. Shared-limit classification
// ---------------------------------------------------------------------------

test("shared-limit bodies identify the 5-hour, weekly, and monthly meters", () => {
  const cases = [
    { name: "5 hour", meter: "rolling" },
    { name: "5-hour", meter: "rolling" },
    { name: "Rolling window", meter: "rolling" },
    { name: "weekly", meter: "weekly" },
    { name: "monthly", meter: "monthly" },
  ] as const

  for (const entry of cases) {
    const error: SessionErrorLike = {
      ...failure(429),
      response: {
        body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: entry.name } } }),
      },
    }
    const classification = classifyError(error)
    assert.equal(classification.kind, "shared")
    if (classification.kind === "shared") assert.equal(classification.meter, entry.meter)
    assert.equal(meterFromLimitName(entry.name), entry.meter)
  }
  assert.equal(meterFromLimitName("daily"), undefined)
})

test("entitlement, ambiguous, model-specific, and unknown failures are not shared limits", () => {
  const entitlement = {
    ...failure(403),
    response: { body: JSON.stringify({ error: { type: "EntitlementError" } }) },
  }
  assert.equal(classifyError(entitlement).kind, "blocked")
  assert.equal(classifyError(failure(401)).kind, "blocked")
  assert.equal(classifyError(failure(429)).kind, "ambiguous-429")
  assert.equal(classifyError(failure(404)).kind, "model-specific")
  assert.equal(classifyError(failure(500)).kind, "model-specific")
  assert.equal(classifyError(failure(undefined)).kind, "unknown")
})

test("a confirmed shared 5-hour failure activates free mode without a paid alternative", async () => {
  const storage = new MemoryStorage()
  const shared: unknown[] = []
  const substitutions: unknown[] = []
  const event = retryEvent({
    error: {
      ...failure(429),
      retryAfterMs: 3_600_000,
      response: {
        body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName: "5 hour" } } }),
      },
    },
  })

  await handleRetry(event, {
    storage,
    now: () => FIXED_NOW,
    onShared: (activation) => {
      shared.push(activation)
    },
    onSubstitution: (input) => {
      substitutions.push(input)
    },
  })

  assert.deepEqual(shared, [
    {
      sessionID: "ses_retry",
      agent: "orchestrator",
      meter: "rolling",
      resetAt: new Date(FIXED_NOW + 3_600_000).toISOString(),
    },
  ])
  assert.deepEqual(substitutions, [])
  assert.deepEqual(event.decision, { retry: true, delay: 0 })
  const profile = (await readProfile(storage)).profile
  assert.equal(profile.mode, "free")
  assert.equal(profile.meter, "rolling")
})

test("weekly and monthly confirmed limits are persisted as the exhausted meter", async () => {
  for (const limitName of ["weekly", "monthly"] as const) {
    const storage = new MemoryStorage()
    const event = retryEvent({
      error: {
        ...failure(429),
        response: {
          body: JSON.stringify({ error: { type: "GoUsageLimitError", metadata: { limitName } } }),
        },
      },
    })
    await handleRetry(event, { storage, now: () => FIXED_NOW })
    const profile = (await readProfile(storage)).profile
    assert.equal(profile.mode, "free")
    assert.equal(profile.meter, limitName)
  }
})

test("one paid model's failure never grants a separate allowance for another", async () => {
  const storage = new MemoryStorage()
  const shared: unknown[] = []
  const substitutions: unknown[] = []
  const event = retryEvent({ error: failure(429) })

  await handleRetry(event, {
    storage,
    now: () => FIXED_NOW,
    usage: async () => ({ ...snapshot({}), rolling: meter("ok"), weekly: meter("ok"), monthly: meter("rate-limited") }),
    onShared: (activation) => {
      shared.push(activation)
    },
    onSubstitution: (input) => {
      substitutions.push(input)
    },
  })

  assert.equal(shared.length, 1)
  assert.deepEqual(substitutions, [])
  assert.equal((shared[0] as { meter?: string }).meter, "monthly")
  assert.equal(event.decision.retry, true)
  assert.equal((await readProfile(storage)).profile.mode, "free")
})

test("an unconfirmed 429 uses the documented alternative rather than free mode", async () => {
  const storage = new MemoryStorage()
  const alternatives = createAlternativeStore(() => FIXED_NOW)
  const substitutions: unknown[] = []
  const shared: unknown[] = []
  const event = retryEvent({ error: failure(429) })

  await handleRetry(event, {
    storage,
    now: () => FIXED_NOW,
    usage: async () => snapshot({}),
    alternatives,
    onShared: (activation) => {
      shared.push(activation)
    },
    onSubstitution: (input) => {
      substitutions.push(input)
    },
  })

  assert.deepEqual(shared, [])
  assert.equal(event.decision.retry, true)
  assert.deepEqual(alternatives.get("ses_retry"), ORCHESTRATOR_ALTERNATIVE)
  assert.equal(substitutions.length, 1)
  assert.equal((await readProfile(storage)).profile.mode, "robust")
})

test("an entitlement failure blocks and leaves the profile untouched", async () => {
  const storage = new MemoryStorage()
  let blocked = 0
  const event = retryEvent({
    error: {
      ...failure(403),
      response: { body: JSON.stringify({ error: { type: "EntitlementError" } }) },
    },
  })
  await handleRetry(event, {
    storage,
    now: () => FIXED_NOW,
    onBlocked: () => {
      blocked += 1
    },
  })
  assert.deepEqual(event.decision, { retry: false })
  assert.equal(blocked, 1)
  assert.equal((await readProfile(storage)).profile.mode, "robust")
})

test("a model-specific failure for a role without a documented alternative stops", async () => {
  const storage = new MemoryStorage()
  const stopped: string[] = []
  const event = retryEvent({ agent: "backend", error: failure(500) })
  await handleRetry(event, {
    storage,
    now: () => FIXED_NOW,
    onStopped: (input) => {
      stopped.push(input.reason)
    },
  })
  assert.deepEqual(event.decision, { retry: false })
  assert.deepEqual(stopped, ["no-alternative"])
  assert.equal((await readProfile(storage)).profile.mode, "robust")
})

// ---------------------------------------------------------------------------
// 3. Warning content, visibility, and deduplication
// ---------------------------------------------------------------------------

test("the fallback warning discloses the meter, reset time, free models, and privacy terms", () => {
  const text = buildFallbackWarning({ meter: "rolling", resetAt: FIXED_RESET, timeZone: "UTC" })
  assert.match(text, /shared Go 5-hour allowance is exhausted/i)
  assert.match(text, /17:32/)
  assert.match(text, /UTC/)
  assert.ok(text.includes("opencode-go/beam-contributor#max"))
  assert.ok(text.includes("opencode-go/beam-contributor#high"))
  assert.match(text, /trains on request data/i)
  assert.match(text, /30 days/i)
})

test("weekly and monthly warnings name their own exhausted meter", () => {
  for (const meterName of ["weekly", "monthly"] as const) {
    const text = buildFallbackWarning({ meter: meterName, resetAt: FIXED_RESET, timeZone: "UTC" })
    assert.ok(text.includes(`shared Go ${meterName} allowance is exhausted`))
  }
})

test("an unknown meter or reset still produces a complete, non-silent warning", () => {
  const text = buildFallbackWarning({ timeZone: "UTC" })
  assert.match(text, /shared Go allowance is exhausted/i)
  assert.match(text, /Reset time is not known yet/i)
  assert.ok(text.includes("opencode-go/beam-contributor#max"))
  assert.match(text, /30 days/i)
})

test("repeated activations of the same window deliver exactly one warning", async () => {
  const storage = new MemoryStorage()
  const session = noticeRecorder()
  const deps = { storage, session, now: () => FIXED_NOW, timeZone: "UTC" }
  const input = { sessionID: "ses_1", meter: "rolling" as const, resetAt: FIXED_RESET }

  assert.equal(await deliverFallbackWarning(deps, input), true)
  assert.equal(await deliverFallbackWarning(deps, input), false)
  assert.equal(session.calls.length, 1)
})

test("a new reset window and a forced activation each deliver another warning", async () => {
  const storage = new MemoryStorage()
  const session = noticeRecorder()
  const deps = { storage, session, now: () => FIXED_NOW, timeZone: "UTC" }

  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: FIXED_RESET })
  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: "2026-12-04T22:00:00.000Z" })
  await deliverFallbackWarning(deps, { sessionID: "ses_1", meter: "rolling", resetAt: FIXED_RESET, force: true })
  assert.equal(session.calls.length, 3)
})

test("a failed delivery releases the notice key so the warning can be retried", async () => {
  const storage = new MemoryStorage()
  let fail = true
  const session: NoticeSession = {
    async synthetic() {
      if (fail) throw new Error("session closed")
      return { ok: true }
    },
  }
  const deps = { storage, session, now: () => FIXED_NOW }
  const input = { sessionID: "ses_1", key: "fallback-independent", text: "warning" }

  await assert.rejects(deliverNotice(deps, input))
  fail = false
  assert.equal(await deliverNotice(deps, input), true)
})

test("a restart during fallback keeps Beam Contributor routing and repeats the warning", async () => {
  const { h, cleanup } = await setup()
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: futureReset(),
    })
    const first = resolveEvent("orchestrator")
    await resolveHook(h, first)
    assert.equal(formatModel(first.model), "opencode-go/beam-contributor#max")
    assert.match(noticeText(h), /shared Go 5-hour allowance is exhausted/i)
    assert.match(noticeText(h), /trains on request data/i)

    const warningCount = h.notices.length
    const second = resolveEvent("backend")
    await resolveHook(h, second)
    assert.equal(formatModel(second.model), "opencode-go/beam-contributor#high")
    assert.equal(h.notices.length, warningCount)
  } finally {
    await cleanup()
  }
})

test("an unavailable Beam Contributor blocks without silently choosing another model", async () => {
  const { h, cleanup } = await setup({ beamAvailable: false })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: futureReset(),
    })
    const event = resolveEvent("orchestrator")
    await resolveHook(h, event)

    assert.equal(formatModel(event.model), "opencode-go/beam-contributor#max")
    assert.match(noticeText(h), /blocked/i)
    assert.match(noticeText(h), /Beam Contributor is not available/i)
    assert.match(noticeText(h), /No other model was selected silently/i)
    assert.doesNotMatch(noticeText(h), /kimi-k3\.1-pro/i)
    assert.doesNotMatch(noticeText(h), /deepseek-v4\.1-flash/i)
  } finally {
    await cleanup()
  }
})

// ---------------------------------------------------------------------------
// 4. Manual-selection precedence
// ---------------------------------------------------------------------------

test("a manual selection overrides automatic routing in every mode", () => {
  for (const mode of ["robust", "free"] as const) {
    for (const beamAvailable of [true, false]) {
      assert.deepEqual(
        resolveModel({
          agent: "orchestrator",
          mode,
          manual: true,
          beamAvailable,
          alternative: ORCHESTRATOR_ALTERNATIVE,
        }),
        { kind: "keep", reason: "manual" },
      )
    }
  }
})

test("the request resolver leaves a manually selected session untouched", async () => {
  const storage = new MemoryStorage()
  await writeProfile(storage, { version: 1, mode: "free", source: "auto", meter: "rolling", resetAt: futureReset() })
  await writeManual(storage, "ses_manual", {
    model: goModel("hy4-flash", "high"),
    at: new Date(FIXED_NOW).toISOString(),
  })
  const resolver = createResolver({ storage, beamAvailable: async () => true })
  const event = resolveEvent("orchestrator", "ses_manual", goModel("hy4-flash", "high"))

  assert.deepEqual(await resolver.handle(event), { kind: "keep", reason: "manual" })
  assert.equal(formatModel(event.model), MANUAL_TEXT)
  assert.deepEqual((await readManual(storage, "ses_manual"))?.model, goModel("hy4-flash", "high"))
})

test("a manual orchestrator selection warns that specialists still follow the shared profile", async () => {
  const { h, cleanup } = await setup({
    events: [
      {
        type: "session.model.selected",
        data: {
          sessionID: "ses_manual",
          previous: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
          model: { providerID: "opencode-go", id: "hy4-flash", variant: "high" },
        },
      },
    ],
  })
  try {
    assert.deepEqual((await readManual(h.storage, "ses_manual"))?.model, goModel("hy4-flash", "high"))
    assert.match(noticeText(h), /manual model selection/i)
    assert.match(noticeText(h), /Specialist sessions still follow the active shared profile/i)
    assert.match(noticeText(h), /\/model-fallback auto/i)
  } finally {
    await cleanup()
  }
})

test("explicit automatic routing clears only this session's manual selection", async () => {
  const storage = new MemoryStorage()
  await writeProfile(storage, { version: 1, mode: "free", source: "user", meter: "weekly" })
  await writeManual(storage, "ses_1", { model: goModel("hy4-flash"), at: new Date(FIXED_NOW).toISOString() })
  await writeManual(storage, "ses_2", { model: goModel("hy4-flash", "high"), at: new Date(FIXED_NOW).toISOString() })
  const replies: Array<{ text: string; description: string }> = []
  const ctx: CommandContext = {
    sessionID: "ses_1",
    storage,
    usage: fakeUsage(),
    now: () => FIXED_NOW,
    timeZone: "UTC",
    async reply(text, description) {
      replies.push({ text, description })
    },
  }

  await executeCommand(ctx, "/model-fallback auto")
  assert.equal(await readManual(storage, "ses_1"), undefined)
  assert.ok(await readManual(storage, "ses_2"))
  const profile = (await readProfile(storage)).profile
  assert.equal(profile.mode, "free")
  assert.equal(profile.source, "auto")
})

test("a manual override during fallback is left unchanged by restoration", async () => {
  const { h, cleanup } = await setup({ credential: { type: "key", key: "fake-key" } })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: pastReset(),
    })
    await writeManual(h.storage, "ses_1", {
      model: goModel("hy4-flash", "high"),
      at: new Date(FIXED_NOW).toISOString(),
    })
    const event = resolveEvent("orchestrator", "ses_1", goModel("hy4-flash", "high"))
    await resolveHook(h, event)

    assert.equal(formatModel(event.model), MANUAL_TEXT)
    assert.equal((await readProfile(h.storage)).profile.mode, "free")
    assert.equal(h.fetchCalls.length, 0)
    assert.doesNotMatch(noticeText(h), /robust profile is active again/i)
  } finally {
    await cleanup()
  }
})

// ---------------------------------------------------------------------------
// 5. Restoration decisions
// ---------------------------------------------------------------------------

test("all meters ok restores robust routing for non-manual sessions and future specialists", async () => {
  const { h, cleanup } = await setup({ credential: { type: "key", key: "fake-key" } })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: pastReset(),
    })
    const event = resolveEvent("orchestrator")
    await resolveHook(h, event)

    assert.ok(h.fetchCalls.length >= 1)
    assert.equal(formatModel(event.model), "opencode-go/deepseek-v4.1-flash#max")
    assert.equal((await readProfile(h.storage)).profile.mode, "robust")
    assert.match(noticeText(h), /robust profile is active again/i)
    assert.match(noticeText(h), /Manual model selections were left unchanged/i)

    const resolver = createResolver({ storage: h.storage, beamAvailable: async () => true })
    const future = resolveEvent("backend")
    await resolver.handle(future)
    assert.equal(formatModel(future.model), "opencode-go/hy4-flash#high")
  } finally {
    await cleanup()
  }
})

test("an unreadable usage endpoint keeps free mode and warns restoration is pending", async () => {
  const { h, cleanup } = await setup({
    credential: { type: "key", key: "fake-key" },
    usage: { error: new Error("network down") },
  })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: pastReset(),
    })
    const event = resolveEvent("orchestrator")
    await resolveHook(h, event)

    assert.equal(formatModel(event.model), "opencode-go/beam-contributor#max")
    assert.equal((await readProfile(h.storage)).profile.mode, "free")
    assert.match(noticeText(h), /automatic restoration is pending/i)
    assert.match(noticeText(h), /usage endpoint could not be read/i)
  } finally {
    await cleanup()
  }
})

test("an unexpected usage status keeps free mode pending", async () => {
  const { h, cleanup } = await setup({
    credential: { type: "key", key: "fake-key" },
    usage: { body: { usage: { ...snapshot({}), weekly: meter("unknown") } } },
  })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: pastReset(),
    })
    const event = resolveEvent("orchestrator")
    await resolveHook(h, event)

    assert.equal(formatModel(event.model), "opencode-go/beam-contributor#max")
    assert.equal((await readProfile(h.storage)).profile.mode, "free")
    assert.match(noticeText(h), /automatic restoration is pending/i)
    assert.match(noticeText(h), /unexpected status/i)
  } finally {
    await cleanup()
  }
})

test("a still rate-limited meter keeps free mode with the updated reset", async () => {
  const { h, cleanup } = await setup({
    credential: { type: "key", key: "fake-key" },
    usage: { body: { usage: { ...snapshot({}), rolling: meter("rate-limited", "2026-12-04T19:00:00.000Z") } } },
  })
  try {
    await writeProfile(h.storage, {
      version: 1,
      mode: "free",
      source: "auto",
      meter: "rolling",
      resetAt: pastReset(),
    })
    const event = resolveEvent("orchestrator")
    await resolveHook(h, event)

    const profile = (await readProfile(h.storage)).profile
    assert.equal(profile.mode, "free")
    assert.equal(profile.resetAt, "2026-12-04T19:00:00.000Z")
    assert.equal(formatModel(event.model), "opencode-go/beam-contributor#max")
    assert.match(noticeText(h), /shared Go 5-hour allowance is exhausted/i)
  } finally {
    await cleanup()
  }
})

test("pure restoration decisions follow the usage meters, not the profile preference", () => {
  assert.deepEqual(decideRestoration({ ok: true, snapshot: snapshot({}) }, freeProfile()), { action: "restore" })
  assert.equal(allMetersOk(snapshot({})), true)
  assert.equal(rateLimitedMeter(snapshot({})), undefined)

  const stillLimited = { ...snapshot({}), weekly: meter("rate-limited", "2026-12-04T19:00:00.000Z") }
  assert.equal(allMetersOk(stillLimited), false)
  assert.equal(rateLimitedMeter(stillLimited)?.meter, "weekly")
  assert.deepEqual(decideRestoration({ ok: true, snapshot: stillLimited }, freeProfile()), {
    action: "stay",
    meter: "weekly",
    resetAt: "2026-12-04T19:00:00.000Z",
    resetChanged: true,
  })

  const sameReset = { ...snapshot({}), rolling: meter("rate-limited", FIXED_RESET) }
  assert.deepEqual(decideRestoration({ ok: true, snapshot: sameReset }, freeProfile()), {
    action: "stay",
    meter: "rolling",
    resetAt: FIXED_RESET,
    resetChanged: false,
  })

  assert.deepEqual(decideRestoration({ ok: false, reason: "timeout" }, freeProfile()), {
    action: "pending",
    reason: "usage-unavailable",
  })
  const unknown = { ...snapshot({}), monthly: meter("unknown") }
  assert.deepEqual(decideRestoration({ ok: true, snapshot: unknown }, freeProfile()), {
    action: "pending",
    reason: "unknown-status",
  })
})

test("a restoration check is due only for automatic free profiles after their reset", () => {
  const profile = freeProfile()
  const resetTime = Date.parse(FIXED_RESET)
  assert.equal(shouldCheckRestoration(profile, resetTime - 1), false)
  assert.equal(shouldCheckRestoration(profile, resetTime), true)
  assert.equal(shouldCheckRestoration({ ...profile, resetAt: undefined }, FIXED_NOW), true)
  assert.equal(shouldCheckRestoration({ ...profile, source: "user" }, FIXED_NOW), false)
  assert.equal(shouldCheckRestoration({ ...profile, mode: "robust" }, FIXED_NOW), false)
})
