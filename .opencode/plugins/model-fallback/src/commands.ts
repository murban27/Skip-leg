import { fallbackNoticeKey, formatReset } from "./notify.ts"
import { formatModel, modelsForMode } from "./profiles.ts"
import {
  NOTICE_PREFIX,
  listManual,
  readProfile,
  removeManual,
  writeProfile,
  type Profile,
  type StorageLike,
} from "./state.ts"
import { meters, type UsageClient, type UsageFetchResult } from "./usage.ts"

export type CommandAction = "status" | "auto" | "free" | "robust"

const ACTIONS: ReadonlyArray<CommandAction> = ["status", "auto", "free", "robust"]

export interface CommandContext {
  readonly sessionID: string
  readonly storage: StorageLike
  readonly usage: UsageClient
  readonly now?: () => number
  readonly timeZone?: string
  readonly clearAlternatives?: () => void
  readonly reply: (text: string, description: string) => Promise<void>
}

export function parseCommandAction(text: string): CommandAction | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return "status"

  const withoutCommand = trimmed.startsWith("/model-fallback")
    ? trimmed.slice("/model-fallback".length).trim()
    : trimmed
  if (withoutCommand.length === 0) return "status"

  const action = withoutCommand.split(/\s+/)[0]?.toLowerCase()
  return ACTIONS.includes(action as CommandAction) ? (action as CommandAction) : undefined
}

function usageLine(result: UsageFetchResult, timeZone: string | undefined): string {
  if (!result.ok) return `Usage: unavailable (${result.reason}).`
  const parts = meters(result.snapshot).map((entry) => {
    const percent = entry.usage.percent === undefined ? "" : ` ${entry.usage.percent}%`
    const reset = entry.usage.resetsAt === undefined ? "" : `, ${formatReset(entry.usage.resetsAt, timeZone)}`
    return `${entry.meter}${percent} ${entry.usage.status}${reset}`
  })
  return `Usage: ${parts.join("; ")}.`
}

function modelSummary(mode: Profile["mode"]): string {
  return modelsForMode(mode)
    .map((entry) => `${entry.role} ${formatModel(entry.model)}`)
    .join("; ")
}

export async function buildStatusText(context: CommandContext): Promise<string> {
  const [{ profile }, manual] = await Promise.all([readProfile(context.storage), listManual(context.storage)])
  const usage = await context.usage.get()
  const currentManual = manual.find((entry) => entry.sessionID === context.sessionID)

  return [
    `Profile: ${profile.mode} (source: ${profile.source}).`,
    `Meter: ${profile.meter ?? "none"}. ${formatReset(profile.resetAt, context.timeZone)}`,
    `Models: ${modelSummary(profile.mode)}.`,
    `Manual sessions: ${manual.length === 0 ? "none" : manual.map((entry) => entry.sessionID).join(", ")}.`,
    `This session: ${currentManual === undefined ? "automatic" : `manual ${formatModel(currentManual.model)}`}.`,
    usageLine(usage, context.timeZone),
  ].join("\n")
}

function forcedProfile(mode: Profile["mode"], now: number): Profile {
  return { version: 1, mode, source: "user", activatedAt: new Date(now).toISOString() }
}

async function runAction(action: CommandAction, context: CommandContext): Promise<string> {
  const now = (context.now ?? Date.now)()

  if (action === "status") return buildStatusText(context)

  if (action === "auto") {
    await removeManual(context.storage, context.sessionID)
    context.clearAlternatives?.()
    const { profile } = await readProfile(context.storage)
    await writeProfile(context.storage, {
      version: 1,
      mode: profile.mode,
      source: "auto",
      ...(profile.meter === undefined ? {} : { meter: profile.meter }),
      ...(profile.resetAt === undefined ? {} : { resetAt: profile.resetAt }),
      ...(profile.activatedAt === undefined ? {} : { activatedAt: profile.activatedAt }),
    })
    return [
      "Manual model selection cleared for this session.",
      `Automatic routing is active again; the shared profile is ${profile.mode}.`,
      "Other sessions keep their own manual selections. Use /model-fallback status to inspect them.",
    ].join("\n")
  }

  if (action === "free") {
    context.clearAlternatives?.()
    await writeProfile(context.storage, forcedProfile("free", now))
    return [
      "Free profile forced for all non-manual sessions.",
      modelSummary("free") + ".",
      "Beam Contributor trains on request data and retains it for 30 days.",
      "Automatic restoration is disabled while the source is user; use /model-fallback auto or /model-fallback robust to leave free mode.",
    ].join("\n")
  }

  const previous = (await readProfile(context.storage)).profile
  if (previous.meter !== undefined || previous.resetAt !== undefined) {
    await context.storage.remove(`${NOTICE_PREFIX}${fallbackNoticeKey(previous.meter, previous.resetAt)}`)
  }
  context.clearAlternatives?.()
  await writeProfile(context.storage, forcedProfile("robust", now))
  return [
    "Robust profile forced and fallback state cleared.",
    modelSummary("robust") + ".",
    "The forced profile is authoritative: automatic fallback and restoration stay off until you choose another profile action.",
    "If the shared Go allowance is still exhausted, requests will fail until it resets.",
    "Use /model-fallback free to return to Beam Contributor, or /model-fallback auto to let the active profile follow automatic routing.",
  ].join("\n")
}

export async function executeCommand(context: CommandContext, text: string): Promise<CommandAction | "help"> {
  const action = parseCommandAction(text)
  if (action === undefined) {
    await context.reply(
      [
        `Unknown action "${text.trim()}". Valid actions: ${ACTIONS.join(", ")}.`,
        await buildStatusText(context),
      ].join("\n\n"),
      "Model fallback usage",
    )
    return "help"
  }

  await context.reply(await runAction(action, context), `Model fallback: ${action}`)
  return action
}
