import { formatModel, modelsForMode } from "./profiles.ts"
import { NOTICE_PREFIX, markNotice, noticeSeen, type Meter, type StorageLike } from "./state.ts"

export interface NoticeSession {
  synthetic(input: {
    sessionID: string
    text: string
    description?: string
    delivery?: "queue" | "steer"
    resume?: boolean
  }): Promise<unknown>
}

export interface NotifierDeps {
  readonly storage: StorageLike
  readonly session: NoticeSession
  readonly now?: () => number
  readonly log?: (message: string) => void
  readonly timeZone?: string
}

export interface FallbackWarningInput {
  readonly meter?: Meter
  readonly resetAt?: string
  readonly timeZone?: string
}

const METER_LABELS: Record<Meter, string> = {
  rolling: "5-hour",
  weekly: "weekly",
  monthly: "monthly",
}

function resolvedTimeZone(input: string | undefined): string {
  if (input !== undefined && input.length > 0) return input
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function formatReset(resetAt: string | undefined, timeZone: string | undefined): string {
  if (resetAt === undefined) {
    return "Reset time is not known yet; automatic restoration checks the usage endpoint."
  }
  const date = new Date(resetAt)
  if (Number.isNaN(date.getTime())) {
    return "Reset time is not known yet; automatic restoration checks the usage endpoint."
  }

  const zone = resolvedTimeZone(timeZone)
  const local = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(date)
  const utc = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(date)
  return `Reset: ${local} (${zone}) / ${utc} UTC.`
}

function freeModelSummary(): string {
  const free = modelsForMode("free")
  const orchestrator = free.find((entry) => entry.role === "orchestrator")
  const specialists = [...new Set(free.filter((entry) => entry.role !== "orchestrator").map((entry) => formatModel(entry.model)))]
  const parts: string[] = []
  if (orchestrator !== undefined) parts.push(`orchestrator ${formatModel(orchestrator.model)}`)
  if (specialists.length > 0) parts.push(`specialists ${specialists.join(", ")}`)
  return `Free models: ${parts.join("; ")}.`
}

export function buildFallbackWarning(input: FallbackWarningInput): string {
  const meter = input.meter === undefined ? "The shared Go allowance is exhausted." : `The shared Go ${METER_LABELS[input.meter]} allowance is exhausted.`
  return [
    `${meter} ${formatReset(input.resetAt, input.timeZone)}`,
    freeModelSummary(),
    "Beam Contributor trains on request data and retains it for 30 days.",
    "Recovery: /model-fallback status | /model-fallback free | /model-fallback robust | /model-fallback auto",
  ].join("\n")
}

export function buildRestoredWarning(timeZone: string | undefined, now: Date = new Date()): string {
  const robust = modelsForMode("robust")
  const orchestrator = robust.find((entry) => entry.role === "orchestrator")
  const zone = resolvedTimeZone(timeZone)
  const restoredAt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(now)
  return [
    `The shared Go allowance has reset (${restoredAt} ${zone}). The robust profile is active again.`,
    ...(orchestrator === undefined ? [] : [`Orchestrator model: ${formatModel(orchestrator.model)}.`]),
    "Manual model selections were left unchanged. Use /model-fallback status to inspect the profile.",
  ].join("\n")
}

export function buildSubstitutionWarning(from: string, to: string): string {
  return [
    `${from} failed for a model-specific reason. Retrying once with ${to}.`,
    "This is not a shared-allowance fallback; paid Go models share one allowance.",
    "Use /model-fallback status to inspect the profile.",
  ].join("\n")
}

export function buildBlockedWarning(reason: string): string {
  return [
    `Automatic model fallback is blocked: ${reason}.`,
    "No other model was selected silently. Use /model-fallback status, /model-fallback free, or /model-fallback robust.",
  ].join("\n")
}

export function buildPendingRestorationWarning(reason: string): string {
  return [
    `The free profile is still active because automatic restoration is pending: ${reason}.`,
    "The robust profile returns only after the usage endpoint confirms the shared meters are no longer rate-limited.",
    "Use /model-fallback status to inspect the profile.",
  ].join("\n")
}

export function fallbackNoticeKey(meter: Meter | undefined, resetAt: string | undefined): string {
  return `fallback:${meter ?? "unknown"}:${resetAt ?? "unknown"}`
}

export interface DeliverNoticeInput {
  readonly sessionID: string
  readonly key: string
  readonly text: string
  readonly description?: string
  readonly force?: boolean
}

/**
 * Delivers one durable synthetic notice and deduplicates it by key. The key is
 * marked before delivery so concurrent activations cannot duplicate it, and is
 * released again if delivery fails.
 */
export async function deliverNotice(deps: NotifierDeps, input: DeliverNoticeInput): Promise<boolean> {
  if (input.force !== true && (await noticeSeen(deps.storage, input.key))) return false

  const at = new Date((deps.now ?? Date.now)()).toISOString()
  await markNotice(deps.storage, input.key, at)

  try {
    deps.log?.(input.text)
    await deps.session.synthetic({
      sessionID: input.sessionID,
      text: input.text,
      description: input.description ?? "Model fallback",
      delivery: "queue",
      resume: false,
    })
    return true
  } catch (error) {
    await deps.storage.remove(`${NOTICE_PREFIX}${input.key}`)
    throw error
  }
}

export async function deliverFallbackWarning(
  deps: NotifierDeps,
  input: { readonly sessionID: string; readonly meter?: Meter; readonly resetAt?: string; readonly force?: boolean },
): Promise<boolean> {
  return deliverNotice(deps, {
    sessionID: input.sessionID,
    key: fallbackNoticeKey(input.meter, input.resetAt),
    text: buildFallbackWarning({
      ...(input.meter === undefined ? {} : { meter: input.meter }),
      ...(input.resetAt === undefined ? {} : { resetAt: input.resetAt }),
      ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
    }),
    description: "Model fallback activated",
    ...(input.force === undefined ? {} : { force: input.force }),
  })
}
