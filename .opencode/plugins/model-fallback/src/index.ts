import { Plugin } from "@opencode/plugin"
import { executeCommand } from "./commands.ts"
import {
  buildBlockedWarning,
  buildPendingRestorationWarning,
  buildRestoredWarning,
  buildSubstitutionWarning,
  deliverFallbackWarning,
  deliverNotice,
  type NotifierDeps,
} from "./notify.ts"
import { FREE, PROVIDER_ID, formatModel, isManagedAgent } from "./profiles.ts"
import { createResolver } from "./resolve.ts"
import { createAlternativeStore, handleRetry } from "./retry.ts"
import {
  readManual,
  readProfile,
  removeManual,
  writeManual,
  writeProfile,
  type StorageLike,
} from "./state.ts"
import { createUsageClient, decideRestoration, shouldCheckRestoration, type CredentialLike } from "./usage.ts"

const PLUGIN_ID = "fitnessapp.model-fallback"
const BEAM_MODEL_ID = FREE.orchestrator.id
const SUPPORTED_VERSION_PREFIX = "2.4."
const AVAILABILITY_TTL_MS = 60_000
const AGENT_SWITCH_SUPPRESSION_MS = 2_000

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    if (!ctx.app.version.startsWith(SUPPORTED_VERSION_PREFIX)) {
      console.warn(
        `[${PLUGIN_ID}] expected OpenCode ${SUPPORTED_VERSION_PREFIX}x, found ${ctx.app.version}; loading with compatibility risk`,
      )
    }

    const now = () => Date.now()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const storage: StorageLike = ctx.storage
    const alternatives = createAlternativeStore(now)

    const initial = await readProfile(storage)
    if (initial.issue !== undefined) {
      console.warn(`[${PLUGIN_ID}] ignored ${initial.issue} profile state; using the robust profile`)
    }

    let beam: { readonly value: boolean; readonly checkedAt: number } | undefined
    async function beamAvailable(): Promise<boolean> {
      const at = now()
      if (beam !== undefined && at - beam.checkedAt < AVAILABILITY_TTL_MS) return beam.value

      let value = false
      try {
        const result = await ctx.model.list()
        value = result.data.some(
          (model) =>
            model.providerID === PROVIDER_ID && (model.id === BEAM_MODEL_ID || model.modelID === BEAM_MODEL_ID),
        )
      } catch (error) {
        console.warn(`[${PLUGIN_ID}] could not list models`, error)
      }

      beam = { value, checkedAt: at }
      return value
    }

    async function activeCredential(): Promise<CredentialLike | undefined> {
      const connection = await ctx.integration.connection.active("opencode")
      if (connection === undefined) return undefined
      const value = await ctx.integration.connection.resolve(connection)
      if (value === undefined) return undefined
      if (value.type === "oauth") return { type: "oauth", access: value.access }
      if (value.type === "key") return { type: "key", key: value.key }
      return { type: "external" }
    }

    const usage = createUsageClient({ credential: activeCredential })

    const notifier: NotifierDeps = {
      storage,
      session: ctx.session,
      now,
      timeZone,
      log: (text) => {
        console.warn(`[${PLUGIN_ID}] ${text}`)
      },
    }

    async function notifyBlocked(sessionID: string, key: string, reason: string): Promise<void> {
      await deliverNotice(notifier, {
        sessionID,
        key,
        text: buildBlockedWarning(reason),
        description: "Model fallback blocked",
      })
    }

    // Returns true only when it already delivered the full fallback warning
    // for an updated reset window; the startup warning can then skip a duplicate.
    async function maybeRestore(sessionID: string): Promise<boolean> {
      const [profileRead, manual] = await Promise.all([readProfile(storage), readManual(storage, sessionID)])
      if (manual !== undefined) return false

      const profile = profileRead.profile
      if (!shouldCheckRestoration(profile, now())) return false

      const result = await usage.checkRestoration()
      if (result === undefined) return false

      const decision = decideRestoration(result, profile)
      if (decision.action === "restore") {
        alternatives.clearAll()
        await writeProfile(storage, { version: 1, mode: "robust", source: "auto" })
        await deliverNotice(notifier, {
          sessionID,
          key: `restored:${profile.activatedAt ?? profile.resetAt ?? "unknown"}`,
          text: buildRestoredWarning(timeZone, new Date(now())),
          description: "Model fallback restored",
        })
        return false
      }

      if (decision.action === "stay") {
        await writeProfile(storage, {
          version: 1,
          mode: "free",
          source: "auto",
          meter: decision.meter,
          ...(decision.resetAt === undefined ? {} : { resetAt: decision.resetAt }),
          ...(profile.activatedAt === undefined ? {} : { activatedAt: profile.activatedAt }),
        })
        if (decision.resetChanged) {
          await deliverFallbackWarning(notifier, {
            sessionID,
            meter: decision.meter,
            ...(decision.resetAt === undefined ? {} : { resetAt: decision.resetAt }),
          })
          return true
        }
        return false
      }

      await deliverNotice(notifier, {
        sessionID,
        key: `pending:${decision.reason}:${profile.resetAt ?? "unknown"}`,
        text: buildPendingRestorationWarning(
          decision.reason === "usage-unavailable"
            ? "the usage endpoint could not be read"
            : "the usage endpoint reported an unexpected status",
        ),
        description: "Model fallback pending",
      })
      return false
    }

    let startupWarningPending = true
    async function maybeWarnStartup(sessionID: string, resetWarningDelivered: boolean): Promise<void> {
      if (!startupWarningPending) return
      startupWarningPending = false
      if (resetWarningDelivered) return

      const { profile } = await readProfile(storage)
      if (profile.mode !== "free") return

      await deliverFallbackWarning(notifier, {
        sessionID,
        ...(profile.meter === undefined ? {} : { meter: profile.meter }),
        ...(profile.resetAt === undefined ? {} : { resetAt: profile.resetAt }),
        force: true,
      })
    }

    async function warnManualOrchestrator(sessionID: string, model: { readonly providerID: string; readonly id: string; readonly variant?: string }): Promise<void> {
      try {
        const session = await ctx.session.get({ sessionID })
        if (session.agent !== "orchestrator") return
        await deliverNotice(notifier, {
          sessionID,
          key: `manual-orchestrator:${sessionID}:${formatModel(model)}`,
          text: [
            "This orchestrator session now has a manual model selection; automatic routing leaves it unchanged.",
            "Specialist sessions still follow the active shared profile.",
            "Use /model-fallback status for the project-wide state, /model-fallback free or /model-fallback robust for a project-wide profile, or /model-fallback auto to return this session to automatic routing.",
          ].join("\n"),
          description: "Manual model selection",
        })
      } catch (error) {
        console.warn(`[${PLUGIN_ID}] could not inspect the manual session`, error)
      }
    }

    const resolver = createResolver({
      storage,
      beamAvailable,
      alternative: (sessionID) => alternatives.get(sessionID),
      onBlocked: async (event) => {
        await notifyBlocked(
          event.sessionID,
          `blocked:beam:${event.agent}`,
          "Beam Contributor is not available in this workspace; no other contributor model was chosen",
        )
      },
    })

    const registrations: Array<{ dispose(): Promise<void> }> = []
    try {
      const resolveRegistration = await ctx.session.hook(
        "experimental.model.resolve",
        async (event) => {
          if (event.model.providerID !== PROVIDER_ID || !isManagedAgent(event.agent)) return
          const resetWarningDelivered = await maybeRestore(event.sessionID)
          await maybeWarnStartup(event.sessionID, resetWarningDelivered)
          await resolver.handle(event)
        },
        { providerID: PROVIDER_ID },
      )
      registrations.push(resolveRegistration)

      const retryRegistration = await ctx.session.hook("retry", async (event) => {
        await handleRetry(event, {
          storage,
          now,
          usage: async () => {
            const result = await usage.get()
            return result.ok ? result.snapshot : undefined
          },
          alternatives,
          onShared: async (activation) => {
            await deliverFallbackWarning(notifier, {
              sessionID: activation.sessionID,
              ...(activation.meter === undefined ? {} : { meter: activation.meter }),
              ...(activation.resetAt === undefined ? {} : { resetAt: activation.resetAt }),
            })
          },
          onBlocked: async (retryEvent) => {
            await notifyBlocked(
              retryEvent.sessionID,
              `blocked:entitlement:${retryEvent.sessionID}`,
              "the workspace is not entitled to the selected Go model; fix the workspace configuration or choose another model",
            )
          },
          onSubstitution: async (input) => {
            await deliverNotice(notifier, {
              sessionID: input.sessionID,
              key: `substitute:${input.sessionID}:${formatModel(input.to)}`,
              text: buildSubstitutionWarning(formatModel(input.from), formatModel(input.to)),
              description: "Model substitution",
            })
          },
          onStopped: async (input) => {
            const reason =
              input.reason === "no-alternative"
                ? "no documented paid alternative exists for this role"
                : input.reason === "alternative-exhausted"
                  ? "the paid alternative also failed"
                  : "the failure could not be classified"
            await notifyBlocked(input.sessionID, `stopped:${input.reason}:${input.sessionID}`, reason)
          },
        })
      })
      registrations.push(retryRegistration)

      const commandRegistration = await ctx.command.transform((editor) => {
        editor.add({
          name: "model-fallback",
          description: "Inspect or change the shared Go model profile",
          async execute(input) {
            await executeCommand(
              {
                sessionID: input.sessionID,
                storage,
                usage,
                now,
                timeZone,
                clearAlternatives: () => alternatives.clearAll(),
                reply: async (text, description) => {
                  await ctx.session.synthetic({
                    sessionID: input.sessionID,
                    text,
                    description,
                    delivery: "queue",
                    resume: false,
                  })
                },
              },
              input.prompt.text,
            )
          },
        })
      })
      registrations.push(commandRegistration)

      const controller = new AbortController()
      const suppression = new Map<string, number>()
      const events = (async () => {
        try {
          for await (const event of ctx.event.subscribe({
            types: ["session.agent.selected", "session.model.selected", "session.deleted"],
            signal: controller.signal,
          })) {
            if (event.type === "session.agent.selected") {
              suppression.set(event.data.sessionID, now())
              continue
            }

            if (event.type === "session.deleted") {
              suppression.delete(event.data.sessionID)
              await removeManual(storage, event.data.sessionID)
              alternatives.clear(event.data.sessionID)
              continue
            }

            const switchedAt = suppression.get(event.data.sessionID)
            if (switchedAt !== undefined && now() - switchedAt < AGENT_SWITCH_SUPPRESSION_MS) continue
            if (event.data.previous === undefined) continue

            const model = event.data.model
            await writeManual(storage, event.data.sessionID, {
              model: {
                providerID: model.providerID,
                id: model.id,
                ...(model.variant === undefined ? {} : { variant: model.variant }),
              },
              at: new Date(now()).toISOString(),
            })
            alternatives.clear(event.data.sessionID)
            await warnManualOrchestrator(event.data.sessionID, model)
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            console.warn(`[${PLUGIN_ID}] event subscription stopped`, error)
          }
        }
      })()

      return async () => {
        controller.abort()
        await Promise.allSettled([...registrations.map((registration) => registration.dispose()), events])
      }
    } catch (error) {
      await Promise.allSettled(registrations.map((registration) => registration.dispose()))
      throw error
    }
  },
})
