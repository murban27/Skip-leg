import assert from "node:assert/strict"
import test from "node:test"
import { classifyError, meterFromLimitName, type SessionErrorLike } from "../src/classify.ts"

function failure(overrides: Partial<SessionErrorLike> = {}): SessionErrorLike {
  return { type: "APIError", message: "request failed", ...overrides }
}

function body(value: unknown): string {
  return JSON.stringify(value)
}

test("GoUsageLimitError maps each documented limit name", () => {
  const cases = [
    { limitName: "5 hour", meter: "rolling" },
    { limitName: "5-hour", meter: "rolling" },
    { limitName: "weekly", meter: "weekly" },
    { limitName: "monthly", meter: "monthly" },
  ] as const

  for (const entry of cases) {
    const classification = classifyError(
      failure({
        status: 429,
        response: { body: body({ error: { type: "GoUsageLimitError", metadata: { limitName: entry.limitName } } }) },
      }),
    )
    assert.deepEqual(classification, { kind: "shared", meter: entry.meter })
  }
})

test("limit names are normalized and unknown names stay unnamed", () => {
  assert.equal(meterFromLimitName("  5 HOUR "), "rolling")
  assert.equal(meterFromLimitName("Rolling window"), "rolling")
  assert.equal(meterFromLimitName("Weekly"), "weekly")
  assert.equal(meterFromLimitName("Monthly"), "monthly")
  assert.equal(meterFromLimitName("daily"), undefined)
  assert.equal(meterFromLimitName(undefined), undefined)
})

test("a top-level GoUsageLimitError body is recognized", () => {
  assert.deepEqual(
    classifyError(
      failure({ response: { body: body({ type: "GoUsageLimitError", metadata: { limitName: "weekly" } }) } }),
    ),
    { kind: "shared", meter: "weekly" },
  )
})

test("an error type without a body is still a shared limit", () => {
  assert.deepEqual(classifyError(failure({ type: "GoUsageLimitError", retryAfterMs: 60_000 })), {
    kind: "shared",
    retryAfterMs: 60_000,
  })
})

test("EntitlementError and bare 401/403 are blocked", () => {
  assert.deepEqual(
    classifyError(failure({ response: { body: body({ error: { type: "EntitlementError" } }) } })),
    { kind: "blocked", reason: "entitlement" },
  )
  assert.deepEqual(classifyError(failure({ status: 401 })), { kind: "blocked", reason: "entitlement" })
  assert.deepEqual(classifyError(failure({ status: 403 })), { kind: "blocked", reason: "entitlement" })
})

test("a generic 429 is ambiguous and needs the usage check", () => {
  assert.deepEqual(classifyError(failure({ status: 429 })), { kind: "ambiguous-429" })
  assert.deepEqual(classifyError(failure({ status: 429, response: { body: "{not json" } })), {
    kind: "ambiguous-429",
  })
})

test("generic 4xx and 5xx failures are model-specific", () => {
  assert.deepEqual(classifyError(failure({ status: 500 })), { kind: "model-specific", status: 500 })
  assert.deepEqual(classifyError(failure({ status: 404 })), { kind: "model-specific", status: 404 })
  assert.deepEqual(classifyError(failure({ status: 502, response: { body: body({ error: { type: "Other" } }) } })), {
    kind: "model-specific",
    status: 502,
  })
})

test("malformed bodies fall back to the HTTP status", () => {
  assert.deepEqual(classifyError(failure({ status: 500, response: { body: "not json" } })), {
    kind: "model-specific",
    status: 500,
  })
  assert.deepEqual(classifyError(failure({ status: 401, response: { body: "not json" } })), {
    kind: "blocked",
    reason: "entitlement",
  })
  assert.deepEqual(classifyError(failure({ status: undefined, response: { body: "not json" } })), {
    kind: "unknown",
  })
})

test("failures without a status are unknown rather than model-specific", () => {
  assert.deepEqual(classifyError(failure()), { kind: "unknown" })
  assert.deepEqual(classifyError(failure({ status: 0 })), { kind: "unknown", status: 0 })
})
