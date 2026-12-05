import { isRecord } from "./guards.ts"
import type { Meter, Profile } from "./state.ts"

export const USAGE_URL = "https://opencode.ai/inference/go/v1/usage"

export interface MeterUsage {
  readonly status: string
  readonly percent?: number
  readonly resetsAt?: string
}

export interface UsageSnapshot {
  readonly rolling: MeterUsage
  readonly weekly: MeterUsage
  readonly monthly: MeterUsage
}

export type CredentialLike =
  | { readonly type: "oauth"; readonly access: string }
  | { readonly type: "key"; readonly key: string }
  | { readonly type: "external" }

export type UsageFailureReason =
  | "missing-credential"
  | "unauthorized"
  | "timeout"
  | "malformed"
  | "network"
  | "http-error"

export type UsageFetchResult =
  | { readonly ok: true; readonly snapshot: UsageSnapshot }
  | { readonly ok: false; readonly reason: UsageFailureReason; readonly status?: number }

export type RestorationDecision =
  | { readonly action: "restore" }
  | { readonly action: "stay"; readonly meter: Meter; readonly resetAt?: string; readonly resetChanged: boolean }
  | { readonly action: "pending"; readonly reason: "usage-unavailable" | "unknown-status" }

export interface UsageClientOptions {
  readonly credential: () => Promise<CredentialLike | undefined>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
  readonly cacheTtlMs?: number
  readonly restorationThrottleMs?: number
  readonly timeoutMs?: number
}

export interface UsageClient {
  get(): Promise<UsageFetchResult>
  checkRestoration(): Promise<UsageFetchResult | undefined>
}

const METER_NAMES: ReadonlyArray<Meter> = ["rolling", "weekly", "monthly"]

export function meters(snapshot: UsageSnapshot): ReadonlyArray<{ meter: Meter; usage: MeterUsage }> {
  return METER_NAMES.map((meter) => ({ meter, usage: snapshot[meter] }))
}

export function rateLimitedMeter(snapshot: UsageSnapshot): { meter: Meter; usage: MeterUsage } | undefined {
  return meters(snapshot).find((entry) => entry.usage.status === "rate-limited")
}

export function allMetersOk(snapshot: UsageSnapshot): boolean {
  return meters(snapshot).every((entry) => entry.usage.status === "ok")
}

function parseMeter(value: unknown): MeterUsage | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.status !== "string" || value.status.length === 0) return undefined
  if (value.percent !== undefined && (typeof value.percent !== "number" || !Number.isFinite(value.percent))) {
    return undefined
  }
  if (value.resetsAt !== undefined) {
    if (typeof value.resetsAt !== "string" || Number.isNaN(Date.parse(value.resetsAt))) return undefined
  }
  return {
    status: value.status,
    ...(value.percent === undefined ? {} : { percent: value.percent }),
    ...(value.resetsAt === undefined ? {} : { resetsAt: value.resetsAt }),
  }
}

export function parseUsage(value: unknown): UsageSnapshot | undefined {
  if (!isRecord(value) || !isRecord(value.usage)) return undefined
  const rolling = parseMeter(value.usage.rolling)
  const weekly = parseMeter(value.usage.weekly)
  const monthly = parseMeter(value.usage.monthly)
  if (rolling === undefined || weekly === undefined || monthly === undefined) return undefined
  return { rolling, weekly, monthly }
}

export function decideRestoration(result: UsageFetchResult, profile: Profile): RestorationDecision {
  if (!result.ok) return { action: "pending", reason: "usage-unavailable" }
  if (allMetersOk(result.snapshot)) return { action: "restore" }

  const limited = rateLimitedMeter(result.snapshot)
  if (limited === undefined) return { action: "pending", reason: "unknown-status" }

  return {
    action: "stay",
    meter: limited.meter,
    ...(limited.usage.resetsAt === undefined ? {} : { resetAt: limited.usage.resetsAt }),
    resetChanged: limited.usage.resetsAt !== profile.resetAt,
  }
}

/** A free profile is due for a restoration check at or after its known reset time. */
export function shouldCheckRestoration(profile: Profile, now: number): boolean {
  if (profile.mode !== "free" || profile.source !== "auto") return false
  if (profile.resetAt === undefined) return true
  const resetAt = Date.parse(profile.resetAt)
  return Number.isNaN(resetAt) || now >= resetAt
}

function tokenFor(credential: CredentialLike | undefined): string | undefined {
  if (credential === undefined) return undefined
  if (credential.type === "oauth") return credential.access
  if (credential.type === "key") return credential.key
  return undefined
}

async function requestUsage(options: UsageClientOptions): Promise<UsageFetchResult> {
  const token = tokenFor(await options.credential())
  if (token === undefined) return { ok: false, reason: "missing-credential" }

  const fetchImpl = options.fetch ?? globalThis.fetch
  let response: Response
  try {
    response = await fetchImpl(USAGE_URL, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : ""
    if (name === "TimeoutError" || name === "AbortError") return { ok: false, reason: "timeout" }
    return { ok: false, reason: "network" }
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: "unauthorized", status: response.status }
  }
  if (!response.ok) return { ok: false, reason: "http-error", status: response.status }

  let json: unknown
  try {
    json = await response.json()
  } catch {
    return { ok: false, reason: "malformed", status: response.status }
  }

  const snapshot = parseUsage(json)
  if (snapshot === undefined) return { ok: false, reason: "malformed", status: response.status }
  return { ok: true, snapshot }
}

export function createUsageClient(options: UsageClientOptions): UsageClient {
  const now = options.now ?? Date.now
  const cacheTtlMs = options.cacheTtlMs ?? 60_000
  const restorationThrottleMs = options.restorationThrottleMs ?? 5 * 60_000

  let cache: { readonly result: UsageFetchResult; readonly at: number } | undefined
  let lastRestorationCheck: number | undefined

  async function get(): Promise<UsageFetchResult> {
    const at = now()
    if (cache !== undefined && at - cache.at < cacheTtlMs) return cache.result

    const result = await requestUsage(options)
    cache = { result, at }
    return result
  }

  return {
    get,
    async checkRestoration() {
      const at = now()
      if (lastRestorationCheck !== undefined && at - lastRestorationCheck < restorationThrottleMs) {
        return undefined
      }
      lastRestorationCheck = at
      return get()
    },
  }
}
