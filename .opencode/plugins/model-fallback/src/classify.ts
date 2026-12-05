import { isRecord } from "./guards.ts"
import type { Meter } from "./state.ts"

export interface SessionErrorLike {
  readonly type: string
  readonly message: string
  readonly status?: number
  readonly response?: { readonly body: string }
  readonly retryAfterMs?: number
}

export type Classification =
  | {
      readonly kind: "shared"
      readonly meter?: Meter
      readonly retryAfterMs?: number
    }
  | { readonly kind: "blocked"; readonly reason: "entitlement" }
  | { readonly kind: "ambiguous-429" }
  | { readonly kind: "model-specific"; readonly status?: number }
  | { readonly kind: "unknown"; readonly status?: number }

function parseBody(body: string | undefined): Record<string, unknown> | undefined {
  if (body === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function bodyError(body: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (body === undefined) return undefined
  if (isRecord(body.error)) return body.error
  if (typeof body.type === "string") return body
  return undefined
}

function errorType(value: Record<string, unknown> | undefined): string | undefined {
  return value !== undefined && typeof value.type === "string" ? value.type : undefined
}

function limitName(value: Record<string, unknown> | undefined): string | undefined {
  if (value === undefined || !isRecord(value.metadata)) return undefined
  return typeof value.metadata.limitName === "string" ? value.metadata.limitName : undefined
}

export function meterFromLimitName(name: string | undefined): Meter | undefined {
  if (name === undefined) return undefined
  const normalized = name.trim().toLowerCase()
  if (normalized.includes("5 hour") || normalized.includes("5-hour") || normalized.includes("rolling")) return "rolling"
  if (normalized.includes("week")) return "weekly"
  if (normalized.includes("month")) return "monthly"
  return undefined
}

/**
 * Classifies a failed request without performing I/O. An unconfirmed 429 is
 * reported as ambiguous so the caller can consult the usage endpoint once.
 */
export function classifyError(error: SessionErrorLike): Classification {
  const body = parseBody(error.response?.body)
  const nested = bodyError(body)
  const bodyType = errorType(nested)

  if (error.type === "GoUsageLimitError" || bodyType === "GoUsageLimitError") {
    const meter = meterFromLimitName(limitName(nested)) ?? meterFromLimitName(limitName(body))
    return {
      kind: "shared",
      ...(meter === undefined ? {} : { meter }),
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    }
  }

  if (error.type === "EntitlementError" || bodyType === "EntitlementError") {
    return { kind: "blocked", reason: "entitlement" }
  }

  if (error.status === 401 || error.status === 403) {
    return { kind: "blocked", reason: "entitlement" }
  }

  if (error.status === 429) {
    return { kind: "ambiguous-429" }
  }

  if (error.status !== undefined && error.status >= 400 && error.status < 600) {
    return { kind: "model-specific", status: error.status }
  }

  return { kind: "unknown", ...(error.status === undefined ? {} : { status: error.status }) }
}
