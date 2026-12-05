import assert from "node:assert/strict"
import test from "node:test"
import plugin from "../src/index.ts"
import { PROFILE_KEY, type StorageLike } from "../src/state.ts"
import type { CredentialLike } from "../src/usage.ts"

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

type Handler = (event: never) => unknown
type Context = Parameters<typeof plugin.setup>[0]

interface Harness {
  readonly context: Context
  readonly storage: MemoryStorage
  readonly notices: Array<Record<string, unknown>>
  readonly handlers: Map<string, Handler>
  readonly commands: Array<{ name: string; execute: (input: unknown) => Promise<void> }>
}

function harness(options: {
  version?: string
  beam?: boolean
  credential?: CredentialLike
} = {}): Harness {
  const storage = new MemoryStorage()
  const notices: Array<Record<string, unknown>> = []
  const handlers = new Map<string, Handler>()
  const commands: Array<{ name: string; execute: (input: unknown) => Promise<void> }> = []

  const context = {
    app: { name: "opencode", version: options.version ?? "2.4.0", channel: "stable" },
    location: { directory: "/tmp", workspaceID: "ws" },
    options: {},
    model: {
      async list() {
        return {
          location: { directory: "/tmp" },
          data:
            options.beam === false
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
      async hook(name: string, callback: Handler) {
        handlers.set(name, callback)
        return { async dispose() {} }
      },
      async synthetic(input: Record<string, unknown>) {
        notices.push(input)
        return { ok: true }
      },
      async get() {
        return { agent: "orchestrator" }
      },
    },
    command: {
      async transform(callback: (editor: { add: (definition: { name: string; execute: (input: unknown) => Promise<void> }) => void }) => void) {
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
          if (subscribeOptions?.signal?.aborted) return
          await new Promise<void>((resolve) => {
            subscribeOptions?.signal?.addEventListener("abort", () => resolve(), { once: true })
          })
        })()
      },
    },
  } as unknown as Context

  return { context, storage, notices, handlers, commands }
}

function resolveEvent(agent = "orchestrator") {
  return {
    sessionID: "ses_1",
    agent,
    kind: "primary" as const,
    model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
  }
}

test("a version mismatch warns but still loads", async () => {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (line: unknown) => {
    warnings.push(String(line))
  }
  try {
    const h = harness({ version: "2.5.0" })
    const cleanup = await plugin.setup(h.context)
    assert.equal(typeof cleanup, "function")
    assert.equal(h.handlers.has("experimental.model.resolve"), true)
    assert.equal(h.handlers.has("retry"), true)
    assert.equal(h.commands.length, 1)
    assert.match(warnings.join("\n"), /expected OpenCode 2\.4\.x, found 2\.5\.0/)
    if (cleanup !== undefined) await cleanup()
  } finally {
    console.warn = original
  }
})

test("missing Beam Contributor reports blocked without routing to a paid model", async () => {
  const h = harness({ beam: false, credential: { type: "key", key: "key" } })
  await h.storage.set(PROFILE_KEY, {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "rolling",
    resetAt: new Date(Date.now() + 3_600_000).toISOString(),
  })
  const cleanup = await plugin.setup(h.context)

  const event = resolveEvent()
  await h.handlers.get("experimental.model.resolve")?.(event as never)

  assert.deepEqual(event.model, { providerID: "opencode-go", id: "beam-contributor", variant: "max" })
  const text = h.notices.map((notice) => String(notice.text)).join("\n")
  assert.match(text, /Beam Contributor is not available/)
  assert.match(text, /No other model was selected silently/)
  assert.doesNotMatch(text, /kimi-k3\.1-pro/)
  if (cleanup !== undefined) await cleanup()
})

test("a missing credential reports pending restoration instead of switching", async () => {
  const h = harness({ beam: true })
  await h.storage.set(PROFILE_KEY, {
    version: 1,
    mode: "free",
    source: "auto",
    meter: "rolling",
    resetAt: new Date(Date.now() - 60_000).toISOString(),
  })
  const cleanup = await plugin.setup(h.context)

  const event = resolveEvent()
  await h.handlers.get("experimental.model.resolve")?.(event as never)

  const text = h.notices.map((notice) => String(notice.text)).join("\n")
  assert.match(text, /automatic restoration is pending/)
  assert.match(text, /usage endpoint could not be read/)
  assert.match(text, /shared Go 5-hour allowance is exhausted/)
  assert.match(text, /trains on request data/)
  assert.deepEqual(event.model, { providerID: "opencode-go", id: "beam-contributor", variant: "max" })
  if (cleanup !== undefined) await cleanup()
})

test("an EntitlementError reports blocked and stops retrying", async () => {
  const h = harness({ beam: true, credential: { type: "key", key: "key" } })
  const cleanup = await plugin.setup(h.context)

  const event = {
    sessionID: "ses_1",
    agent: "orchestrator",
    model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" },
    error: {
      type: "APIError",
      message: "not entitled",
      status: 403,
      response: { body: JSON.stringify({ error: { type: "EntitlementError" } }) },
    },
    attempt: 1,
    decision: { retry: false as const },
  }
  await h.handlers.get("retry")?.(event as never)

  assert.deepEqual(event.decision, { retry: false })
  const text = h.notices.map((notice) => String(notice.text)).join("\n")
  assert.match(text, /not entitled to the selected Go model/)
  assert.doesNotMatch(text, /kimi-k3\.1-pro/)
  if (cleanup !== undefined) await cleanup()
})
