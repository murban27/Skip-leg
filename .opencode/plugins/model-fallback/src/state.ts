import { isRecord } from "./guards.ts"
import type { ModelRef, ProfileMode } from "./profiles.ts"

export type Meter = "rolling" | "weekly" | "monthly"
export type ProfileSource = "auto" | "user"

export interface Profile {
  readonly version: 1
  readonly mode: ProfileMode
  readonly source: ProfileSource
  readonly meter?: Meter
  readonly resetAt?: string
  readonly activatedAt?: string
}

export interface ManualEntry {
  readonly model: ModelRef
  readonly at: string
}

export interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(options: {
    prefix: string
    after?: string
    limit?: number
  }): Promise<{ entries: ReadonlyArray<{ key: string; value: unknown }>; next?: string }>
}

export const PROFILE_KEY = "model-fallback/profile"
export const MANUAL_PREFIX = "model-fallback/manual/"
export const NOTICE_PREFIX = "model-fallback/notice/"

export const DEFAULT_PROFILE: Profile = { version: 1, mode: "robust", source: "auto" }

export type ProfileIssue = "corrupt" | "version-mismatch"

export interface ProfileRead {
  readonly profile: Profile
  readonly issue?: ProfileIssue
}

const METERS: ReadonlyArray<Meter> = ["rolling", "weekly", "monthly"]

function isModelRef(value: unknown): value is ModelRef {
  if (!isRecord(value)) return false
  if (typeof value.providerID !== "string" || value.providerID.length === 0) return false
  if (typeof value.id !== "string" || value.id.length === 0) return false
  return value.variant === undefined || typeof value.variant === "string"
}

function parseProfileValue(value: unknown): ProfileRead {
  if (value === undefined || value === null) return { profile: DEFAULT_PROFILE }
  if (!isRecord(value)) return { profile: DEFAULT_PROFILE, issue: "corrupt" }

  if (value.version !== 1) {
    return {
      profile: DEFAULT_PROFILE,
      issue: typeof value.version === "number" ? "version-mismatch" : "corrupt",
    }
  }

  const mode = value.mode
  const source = value.source
  if (mode !== "robust" && mode !== "free") return { profile: DEFAULT_PROFILE, issue: "corrupt" }
  if (source !== "auto" && source !== "user") return { profile: DEFAULT_PROFILE, issue: "corrupt" }

  const meter = value.meter
  if (meter !== undefined && !METERS.includes(meter as Meter)) {
    return { profile: DEFAULT_PROFILE, issue: "corrupt" }
  }
  if (value.resetAt !== undefined && typeof value.resetAt !== "string") {
    return { profile: DEFAULT_PROFILE, issue: "corrupt" }
  }
  if (value.activatedAt !== undefined && typeof value.activatedAt !== "string") {
    return { profile: DEFAULT_PROFILE, issue: "corrupt" }
  }

  const profile: Profile = {
    version: 1,
    mode,
    source,
    ...(meter === undefined ? {} : { meter: meter as Meter }),
    ...(value.resetAt === undefined ? {} : { resetAt: value.resetAt as string }),
    ...(value.activatedAt === undefined ? {} : { activatedAt: value.activatedAt as string }),
  }
  return { profile }
}

export function parseProfile(value: unknown): ProfileRead {
  return parseProfileValue(value)
}

export async function readProfile(storage: StorageLike): Promise<ProfileRead> {
  try {
    return parseProfileValue(await storage.get(PROFILE_KEY))
  } catch {
    return { profile: DEFAULT_PROFILE, issue: "corrupt" }
  }
}

export async function writeProfile(storage: StorageLike, profile: Profile): Promise<void> {
  await storage.set(PROFILE_KEY, {
    version: 1,
    mode: profile.mode,
    source: profile.source,
    ...(profile.meter === undefined ? {} : { meter: profile.meter }),
    ...(profile.resetAt === undefined ? {} : { resetAt: profile.resetAt }),
    ...(profile.activatedAt === undefined ? {} : { activatedAt: profile.activatedAt }),
  })
}

function manualKey(sessionID: string): string {
  return `${MANUAL_PREFIX}${sessionID}`
}

function parseManual(value: unknown): ManualEntry | undefined {
  if (!isRecord(value)) return undefined
  if (!isModelRef(value.model)) return undefined
  if (typeof value.at !== "string" || value.at.length === 0) return undefined
  return {
    model: {
      providerID: value.model.providerID,
      id: value.model.id,
      ...(value.model.variant === undefined ? {} : { variant: value.model.variant }),
    },
    at: value.at,
  }
}

export async function readManual(storage: StorageLike, sessionID: string): Promise<ManualEntry | undefined> {
  const key = manualKey(sessionID)
  let value: unknown
  try {
    value = await storage.get(key)
  } catch {
    return undefined
  }
  if (value === undefined || value === null) return undefined

  const entry = parseManual(value)
  if (entry === undefined) {
    await storage.remove(key)
    return undefined
  }
  return entry
}

export async function writeManual(storage: StorageLike, sessionID: string, entry: ManualEntry): Promise<void> {
  await storage.set(manualKey(sessionID), {
    model: {
      providerID: entry.model.providerID,
      id: entry.model.id,
      ...(entry.model.variant === undefined ? {} : { variant: entry.model.variant }),
    },
    at: entry.at,
  })
}

export async function removeManual(storage: StorageLike, sessionID: string): Promise<void> {
  await storage.remove(manualKey(sessionID))
}

export interface ManualRecord extends ManualEntry {
  readonly sessionID: string
}

export async function listManual(storage: StorageLike): Promise<ReadonlyArray<ManualRecord>> {
  const records: ManualRecord[] = []
  let after: string | undefined
  for (;;) {
    const page = await storage.scan({
      prefix: MANUAL_PREFIX,
      ...(after === undefined ? {} : { after }),
      limit: 100,
    })
    for (const entry of page.entries) {
      const sessionID = entry.key.slice(MANUAL_PREFIX.length)
      if (sessionID.length === 0) continue
      const parsed = parseManual(entry.value)
      if (parsed !== undefined) records.push({ sessionID, ...parsed })
    }
    if (page.next === undefined || page.next === after) break
    after = page.next
  }
  return records
}

function noticeKey(key: string): string {
  return `${NOTICE_PREFIX}${key}`
}

export async function noticeSeen(storage: StorageLike, key: string): Promise<boolean> {
  try {
    const value = await storage.get(noticeKey(key))
    return isRecord(value) && typeof value.at === "string"
  } catch {
    return false
  }
}

export async function markNotice(storage: StorageLike, key: string, at: string): Promise<void> {
  await storage.set(noticeKey(key), { at })
}
