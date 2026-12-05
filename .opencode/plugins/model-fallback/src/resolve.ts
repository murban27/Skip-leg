import { PROVIDER_ID, resolveModel, type ModelRef, type Resolution } from "./profiles.ts"
import { readManual, readProfile, type StorageLike } from "./state.ts"

export interface ResolveEvent {
  readonly sessionID: string
  readonly agent: string
  model: ModelRef
}

export interface ResolverDeps {
  readonly storage: StorageLike
  readonly beamAvailable: () => Promise<boolean>
  readonly alternative?: (sessionID: string) => ModelRef | undefined
  readonly onBlocked?: (event: ResolveEvent) => void | Promise<void>
}

export interface Resolver {
  handle(event: ResolveEvent): Promise<Resolution>
}

/**
 * Builds the request-level resolver. It reads the shared profile and the
 * session's manual entry, applies the decision to `event.model`, and never
 * touches the session's stored model selection.
 */
export function createResolver(deps: ResolverDeps): Resolver {
  return {
    async handle(event) {
      if (event.model.providerID !== PROVIDER_ID) {
        return { kind: "keep", reason: "foreign-provider" }
      }

      const [profileRead, manual] = await Promise.all([
        readProfile(deps.storage),
        readManual(deps.storage, event.sessionID),
      ])

      const resolution = resolveModel({
        agent: event.agent,
        mode: profileRead.profile.mode,
        manual: manual !== undefined,
        beamAvailable: await deps.beamAvailable(),
        alternative: deps.alternative?.(event.sessionID),
      })

      if (resolution.kind === "switch" || resolution.kind === "blocked") {
        event.model = resolution.model
      }
      if (resolution.kind === "blocked") {
        await deps.onBlocked?.(event)
      }

      return resolution
    },
  }
}
