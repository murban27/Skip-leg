export const PROVIDER_ID = "opencode-go"

export type Role = "orchestrator" | "researcher" | "frontend" | "backend" | "tester"

export type ProfileMode = "robust" | "free"

export interface ModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export type Resolution =
  | { readonly kind: "keep"; readonly reason: "manual" | "unmanaged" | "foreign-provider" }
  | { readonly kind: "switch"; readonly reason: "free" | "alternative" | "robust"; readonly model: ModelRef }
  | { readonly kind: "blocked"; readonly reason: "beam-unavailable"; readonly model: ModelRef }

export const ROBUST: Record<Role, ModelRef> = {
  orchestrator: { providerID: PROVIDER_ID, id: "deepseek-v4.1-flash", variant: "max" },
  researcher: { providerID: PROVIDER_ID, id: "hy4-flash", variant: "high" },
  frontend: { providerID: PROVIDER_ID, id: "hy4-flash", variant: "high" },
  backend: { providerID: PROVIDER_ID, id: "hy4-flash", variant: "high" },
  tester: { providerID: PROVIDER_ID, id: "hy4-flash", variant: "high" },
}

export const FREE: Record<Role, ModelRef> = {
  orchestrator: { providerID: PROVIDER_ID, id: "beam-contributor", variant: "max" },
  researcher: { providerID: PROVIDER_ID, id: "beam-contributor", variant: "high" },
  frontend: { providerID: PROVIDER_ID, id: "beam-contributor", variant: "high" },
  backend: { providerID: PROVIDER_ID, id: "beam-contributor", variant: "high" },
  tester: { providerID: PROVIDER_ID, id: "beam-contributor", variant: "high" },
}

export const ALTERNATIVE: Partial<Record<Role, ModelRef>> = {
  orchestrator: { providerID: PROVIDER_ID, id: "kimi-k3.1-pro", variant: "max" },
}

const ROLES = Object.keys(ROBUST) as Role[]

export function isManagedAgent(agent: string): agent is Role {
  return ROLES.includes(agent as Role)
}

export function formatModel(model: ModelRef): string {
  const variant = model.variant === undefined ? "" : `#${model.variant}`
  return `${model.providerID}/${model.id}${variant}`
}

export function modelsForMode(mode: ProfileMode): ReadonlyArray<{ role: Role; model: ModelRef }> {
  const table = mode === "free" ? FREE : ROBUST
  return ROLES.map((role) => ({ role, model: table[role] }))
}

export interface ResolveInput {
  readonly agent: string
  readonly mode: ProfileMode
  readonly manual: boolean
  readonly beamAvailable: boolean
  readonly alternative?: ModelRef
}

/**
 * Resolves the model for one request. Manual selection wins, then the active
 * shared profile, then a live model-specific alternative, then the robust model.
 * The caller applies the result; this function never mutates its input.
 */
export function resolveModel(input: ResolveInput): Resolution {
  if (!isManagedAgent(input.agent)) return { kind: "keep", reason: "unmanaged" }
  if (input.manual) return { kind: "keep", reason: "manual" }

  if (input.mode === "free") {
    if (!input.beamAvailable) return { kind: "blocked", reason: "beam-unavailable", model: FREE[input.agent] }
    return { kind: "switch", reason: "free", model: FREE[input.agent] }
  }

  if (input.alternative !== undefined) {
    return { kind: "switch", reason: "alternative", model: input.alternative }
  }

  return { kind: "switch", reason: "robust", model: ROBUST[input.agent] }
}
