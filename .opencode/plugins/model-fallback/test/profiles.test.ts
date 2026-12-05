import assert from "node:assert/strict"
import test from "node:test"
import {
  ALTERNATIVE,
  FREE,
  ROBUST,
  formatModel,
  isManagedAgent,
  modelsForMode,
  resolveModel,
  type Role,
} from "../src/profiles.ts"

const ROLES: Role[] = ["orchestrator", "researcher", "frontend", "backend", "tester"]

test("robust profile routes every role", () => {
  for (const role of ROLES) {
    assert.deepEqual(resolveModel({ agent: role, mode: "robust", manual: false, beamAvailable: true }), {
      kind: "switch",
      reason: "robust",
      model: ROBUST[role],
    })
  }
})

test("free profile routes every role to Beam Contributor", () => {
  for (const role of ROLES) {
    assert.deepEqual(resolveModel({ agent: role, mode: "free", manual: false, beamAvailable: true }), {
      kind: "switch",
      reason: "free",
      model: FREE[role],
    })
    assert.equal(FREE[role].id, "beam-contributor")
    assert.equal(FREE[role].variant, role === "orchestrator" ? "max" : "high")
  }
})

test("the paid alternative applies only when supplied", () => {
  const alternative = ALTERNATIVE.orchestrator
  assert.ok(alternative)
  assert.deepEqual(
    resolveModel({ agent: "orchestrator", mode: "robust", manual: false, beamAvailable: true, alternative }),
    { kind: "switch", reason: "alternative", model: alternative },
  )
  assert.deepEqual(resolveModel({ agent: "backend", mode: "robust", manual: false, beamAvailable: true }), {
    kind: "switch",
    reason: "robust",
    model: ROBUST.backend,
  })
})

test("a manual selection is authoritative", () => {
  assert.deepEqual(resolveModel({ agent: "frontend", mode: "free", manual: true, beamAvailable: false }), {
    kind: "keep",
    reason: "manual",
  })
  assert.deepEqual(
    resolveModel({
      agent: "orchestrator",
      mode: "robust",
      manual: true,
      beamAvailable: true,
      alternative: ALTERNATIVE.orchestrator,
    }),
    { kind: "keep", reason: "manual" },
  )
})

test("unmanaged agents are never routed", () => {
  for (const agent of ["build", "plan", "general", "title", ""]) {
    assert.deepEqual(resolveModel({ agent, mode: "free", manual: false, beamAvailable: true }), {
      kind: "keep",
      reason: "unmanaged",
    })
  }
  assert.equal(isManagedAgent("orchestrator"), true)
  assert.equal(isManagedAgent("mobile-dev"), false)
})

test("free mode wins over a model-specific alternative", () => {
  assert.deepEqual(
    resolveModel({
      agent: "orchestrator",
      mode: "free",
      manual: false,
      beamAvailable: true,
      alternative: ALTERNATIVE.orchestrator,
    }),
    { kind: "switch", reason: "free", model: FREE.orchestrator },
  )
})

test("an unavailable Beam Contributor blocks without switching", () => {
  assert.deepEqual(resolveModel({ agent: "tester", mode: "free", manual: false, beamAvailable: false }), {
    kind: "blocked",
    reason: "beam-unavailable",
    model: FREE.tester,
  })
})

test("profile tables cover exactly the managed roles", () => {
  assert.deepEqual(modelsForMode("robust").map((entry) => entry.role), ROLES)
  assert.deepEqual(modelsForMode("free").map((entry) => entry.role), ROLES)
  assert.equal(formatModel({ providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" }), "opencode-go/deepseek-v4.1-flash#max")
  assert.equal(formatModel({ providerID: "opencode-go", id: "hy4-flash" }), "opencode-go/hy4-flash")
})
