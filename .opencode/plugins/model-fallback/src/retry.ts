import { classifyError, type Classification, type SessionErrorLike } from "./classify.ts"
import { ALTERNATIVE, PROVIDER_ID, isManagedAgent, type ModelRef, type Role } from "./profiles.ts"
import { readManual, readProfile, writeProfile, type Meter, type StorageLike } from "./state.ts"
import { rateLimitedMeter, type UsageSnapshot } from "./usage.ts"

export type RetryDecision = { readonly retry: false } | { readonly retry: true; readonly delay: number }

export interface RetryEvent {
  readonly sessionID: string
  readonly agent: string
  readonly model: ModelRef
  readonly error: SessionErrorLike
  readonly attempt: number
  decision: RetryDecision
}

export interface AlternativeStore {
  get(sessionID: string): ModelRef | undefined
  set(sessionID: string, model: ModelRef): void
  clear(sessionID: string): void
  clearAll(): void
}

export interface SharedActivation {
  readonly sessionID: string
  readonly agent: string
  readonly meter?: Meter
  readonly resetAt?: string
}

export interface RetryDeps {
  readonly storage: StorageLike
  readonly now?: () => number
  readonly usage?: () => Promise<UsageSnapshot | undefined>
  readonly alternatives?: AlternativeStore
  readonly onShared?: (activation: SharedActivation) => void | Promise<void>
  readonly onBlocked?: (event: RetryEvent) => void | Promise<void>
  readonly onSubstitution?: (input: {
    readonly sessionID: string
    readonly agent: string
    readonly from: ModelRef
    readonly to: ModelRef
  }) => void | Promise<void>
  readonly onStopped?: (input: {
    readonly sessionID: string
    readonly agent: string
    readonly reason: "alternative-exhausted" | "no-alternative" | "unknown"
  }) => void | Promise<void>
}

export function createAlternativeStore(now: () => number = Date.now, ttlMs = 10 * 60_000): AlternativeStore {
  const entries = new Map<string, { readonly model: ModelRef; readonly at: number }>()
  return {
    get(sessionID) {
      const entry = entries.get(sessionID)
      if (entry === undefined) return undefined
      if (now() - entry.at > ttlMs) {
        entries.delete(sessionID)
        return undefined
      }
      return entry.model
    },
    set(sessionID, model) {
      entries.set(sessionID, { model, at: now() })
    },
    clear(sessionID) {
      entries.delete(sessionID)
    },
    clearAll() {
      entries.clear()
    },
  }
}

async function activateShared(
  event: RetryEvent,
  deps: RetryDeps,
  meter: Meter | undefined,
  resetAt: string | undefined,
  manual: boolean,
): Promise<Classification> {
  const now = (deps.now ?? Date.now)()
  const resolvedResetAt = resetAt ?? (event.error.retryAfterMs === undefined ? undefined : new Date(now + event.error.retryAfterMs).toISOString())

  deps.alternatives?.clearAll()
  await writeProfile(deps.storage, {
    version: 1,
    mode: "free",
    source: "auto",
    ...(meter === undefined ? {} : { meter }),
    ...(resolvedResetAt === undefined ? {} : { resetAt: resolvedResetAt }),
    activatedAt: new Date(now).toISOString(),
  })

  event.decision = manual ? { retry: false } : { retry: true, delay: 0 }
  await deps.onShared?.({
    sessionID: event.sessionID,
    agent: event.agent,
    ...(meter === undefined ? {} : { meter }),
    ...(resolvedResetAt === undefined ? {} : { resetAt: resolvedResetAt }),
  })

  return { kind: "shared", ...(meter === undefined ? {} : { meter }) }
}

async function useAlternative(
  event: RetryEvent,
  deps: RetryDeps,
  classification: Classification,
): Promise<Classification> {
  const role = event.agent as Role
  const alternative = ALTERNATIVE[role]

  if (alternative === undefined) {
    event.decision = { retry: false }
    await deps.onStopped?.({ sessionID: event.sessionID, agent: event.agent, reason: "no-alternative" })
    return classification
  }

  if (deps.alternatives?.get(event.sessionID) !== undefined) {
    event.decision = { retry: false }
    await deps.onStopped?.({ sessionID: event.sessionID, agent: event.agent, reason: "alternative-exhausted" })
    return classification
  }

  deps.alternatives?.set(event.sessionID, alternative)
  event.decision = { retry: true, delay: 0 }
  await deps.onSubstitution?.({
    sessionID: event.sessionID,
    agent: event.agent,
    from: event.model,
    to: alternative,
  })
  return classification
}

/**
 * Decides whether a failed request is retried, on which profile, and whether
 * the shared allowance must be treated as exhausted. Only the five managed
 * agents on the Go provider are handled.
 */
export async function handleRetry(event: RetryEvent, deps: RetryDeps): Promise<Classification | undefined> {
  if (event.model.providerID !== PROVIDER_ID) return undefined
  if (!isManagedAgent(event.agent)) return undefined

  const classification = classifyError(event.error)
  const [profileRead, manualEntry] = await Promise.all([
    readProfile(deps.storage),
    readManual(deps.storage, event.sessionID),
  ])
  const manual = manualEntry !== undefined
  const profile = profileRead.profile
  const automaticFallbackAllowed = profile.source === "auto" && profile.mode === "robust"

  if (classification.kind === "shared") {
    if (!automaticFallbackAllowed) {
      event.decision = { retry: false }
      return classification
    }
    return activateShared(event, deps, classification.meter, undefined, manual)
  }

  if (classification.kind === "blocked") {
    event.decision = { retry: false }
    await deps.onBlocked?.(event)
    return classification
  }

  if (classification.kind === "ambiguous-429") {
    const snapshot = await deps.usage?.()
    const limited = snapshot === undefined ? undefined : rateLimitedMeter(snapshot)
    if (limited !== undefined) {
      if (!automaticFallbackAllowed) {
        event.decision = { retry: false }
        return classification
      }
      return activateShared(event, deps, limited.meter, limited.usage.resetsAt, manual)
    }
    if (manual || profile.mode === "free") {
      event.decision = { retry: false }
      return { kind: "model-specific", status: 429 }
    }
    return useAlternative(event, deps, { kind: "model-specific", status: 429 })
  }

  if (classification.kind === "model-specific") {
    if (manual || profile.mode === "free") {
      event.decision = { retry: false }
      return classification
    }
    return useAlternative(event, deps, classification)
  }

  event.decision = { retry: false }
  await deps.onStopped?.({ sessionID: event.sessionID, agent: event.agent, reason: "unknown" })
  return classification
}
