/**
 * Config file loader.
 *
 * Reads ocmm.json / ocmm.jsonc from project + user locations, parses (with
 * minimal JSONC support - strip comments & trailing commas), validates with
 * Zod, then deep-merges (project wins). Missing files are silently tolerated.
 *
 * Before schema validation, every base layer's `agents` map and every
 * inline/directory profile's `agents` map is canonicalized through the
 * review-agent migration phase (`./review-agent-migration.ts`). Legacy
 * `agents.oracle-high` migrates to `agents.oracle-2nd` with a source-aware
 * deprecation warning; the `oracle-second` alias migrates silently. Different
 * spellings targeting `oracle-2nd` across active layers are conflicts: the pure
 * preparation APIs throw `ReviewConfigConflictError`, and `loadConfig()`
 * catches that and returns defaults.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { AgentEntrySchema, defaultConfig, OcmmConfigSchema, ProfileEntrySchema, type OcmmConfig } from "./schema.ts"
import {
  tolerantParse,
  tolerantParseLayers,
  type RemovedUnknownKey,
  type TolerantParseLayer,
} from "./tolerant-parse.ts"
import { log } from "../shared/logger.ts"
import { stripLeadingUtf8Bom } from "../shared/text.ts"
import { createConfigDiagnostics, type ConfigDiagnostics } from "./diagnostics.ts"
import { deepMerge, isPlainObject, mergeProfileOverlay } from "./merge.ts"
import { materializeQualifiedAgentAliases } from "./profile-aliases.ts"
import { keepUserPermissions } from "./user-permissions.ts"
import type { ProfileDescriptor, ProfileDescriptorError, ProfileSource } from "./profile-types.ts"
import {
  assertSelectedReviewProfileCompatible,
  prepareConfigLayers,
  prepareReviewProfile,
  ReviewConfigConflictError,
  type PreparedReviewProfile,
} from "./review-agent-migration.ts"

export { deepMerge } from "./merge.ts"

const FILE_BASENAMES = ["ocmm.jsonc", "ocmm.json"]
const ProfileSelectionSchema = z.object({
  activeProfile: z.string().optional(),
})

export type ConfigHost = "opencode" | "codex"
export type LoadConfigOptions = { cwd?: string; host?: ConfigHost; includeUser?: boolean }

function userConfigDir(host: ConfigHost): string {
  if (host === "codex") return process.env.CODEX_HOME ?? join(homedir(), ".codex")
  const xdg = process.env.XDG_CONFIG_HOME
  if (xdg) return join(xdg, "opencode")
  return join(homedir(), ".config", "opencode")
}

function projectConfigDir(cwd: string, host: ConfigHost): string {
  return join(cwd, host === "codex" ? ".codex" : ".opencode")
}

/** Strip // line and /* block comments + trailing commas. Cheap, sufficient for our config. */
export function stripJsoncCommentsAndTrailingCommas(input: string): string {
  input = stripLeadingUtf8Bom(input)
  let out = ""
  let i = 0
  let inStr: '"' | "'" | null = null
  while (i < input.length) {
    const c = input[i]
    if (inStr) {
      out += c
      if (c === "\\" && i + 1 < input.length) {
        out += input[i + 1]
        i += 2
        continue
      }
      if (c === inStr) inStr = null
      i++
      continue
    }
    if (c === '"' || c === "'") {
      inStr = c as '"' | "'"
      out += c
      i++
      continue
    }
    if (c === "/" && input[i + 1] === "/") {
      const nl = input.indexOf("\n", i + 2)
      i = nl < 0 ? input.length : nl
      continue
    }
    if (c === "/" && input[i + 1] === "*") {
      const end = input.indexOf("*/", i + 2)
      i = end < 0 ? input.length : end + 2
      continue
    }
    out += c
    i++
  }
  // Strip trailing commas before } or ]
  return out.replace(/,(\s*[}\]])/g, "$1")
}

function readJsoncFile(path: string): unknown | null {
  try {
    const raw = readFileSync(path, "utf8")
    const stripped = stripJsoncCommentsAndTrailingCommas(raw)
    return JSON.parse(stripped)
  } catch (err) {
    log.warn(`failed to read/parse ${path}: ${(err as Error).message}`)
    return null
  }
}

function locateFile(dir: string): string | null {
  for (const name of FILE_BASENAMES) {
    const p = join(dir, name)
    if (existsSync(p)) return p
  }
  return null
}

export function loadProfileDescriptorsFromDir(
  dir: string,
  source: Exclude<ProfileSource, "inline">,
): Map<string, ProfileDescriptor> {
  const diagnostics = createConfigDiagnostics()
  try {
    return loadProfileDescriptorsFromDirWithDiagnostics(dir, source, diagnostics, () => {})
  } finally {
    diagnostics.flush()
  }
}

function loadProfileDescriptorsFromDirWithDiagnostics(
  dir: string,
  source: Exclude<ProfileSource, "inline">,
  diagnostics: ConfigDiagnostics | undefined,
  warn: (message: string) => void,
): Map<string, DirectoryProfileDescriptor> {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return new Map()
  }

  const grouped = new Map<string, { json?: string; jsonc?: string }>()
  for (const fileName of entries) {
    if (!fileName.endsWith(".jsonc") && !fileName.endsWith(".json")) continue
    const baseName = fileName.replace(/\.(jsonc|json)$/, "")
    const files = grouped.get(baseName) ?? {}
    if (fileName.endsWith(".jsonc")) files.jsonc = fileName
    else files.json = fileName
    grouped.set(baseName, files)
  }

  const descriptors = new Map<string, DirectoryProfileDescriptor>()
  for (const [name, files] of [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const fileName = files.jsonc ?? files.json
    if (!fileName) continue
    const path = resolve(join(dir, fileName))
    const descriptor: DirectoryProfileDescriptor = { name, source, path }
    let parsed: unknown
    try {
      parsed = JSON.parse(stripJsoncCommentsAndTrailingCommas(readFileSync(path, "utf8")))
      // Both descriptor views must retain the same trusted contribution.
      if (source === "project-directory") parsed = stripProjectMcpEnvAllowlist(parsed)
      descriptor.value = parsed
    } catch (err) {
      descriptor.error = { kind: "parse", message: (err as Error).message }
      descriptors.set(name, descriptor)
      continue
    }

    const prepared = prepareProfileDescriptorValue(name, path, parsed, diagnostics, warn)
    descriptor.value = prepared.value
    descriptor.reviewProfile = prepared.profile
    if (prepared.error) descriptor.error = prepared.error
    descriptors.set(name, descriptor)
  }
  return descriptors
}

type DirectoryProfileDescriptor = ProfileDescriptor & {
  reviewProfile?: PreparedReviewProfile
}

function prepareProfileDescriptorValue(
  name: string,
  source: string,
  value: unknown,
  diagnostics: ConfigDiagnostics | undefined,
  warn: (message: string) => void,
): { value: unknown; profile: PreparedReviewProfile; error?: ProfileDescriptorError } {
  const structuralError = profileDescriptorStructuralError(name, source, value)
  if (structuralError) {
    return { value, profile: { name, source, value, origins: new Map() }, error: structuralError }
  }
  let prepared: PreparedReviewProfile
  try {
    prepared = prepareReviewProfile({ name, source, value }, warn)
  } catch (err) {
    return {
      value,
      profile: { name, source, value, origins: new Map() },
      error: { kind: "shape", message: (err as Error).message },
    }
  }
  const sanitized = sanitizeProfileDescriptorLayers(
    name,
    source,
    selectedProfileLayers([prepared], diagnostics),
    diagnostics,
    [{ source }],
  )
  return { ...sanitized, profile: prepared }
}

function profileDescriptorStructuralError(
  name: string,
  source: string,
  value: unknown,
): ProfileDescriptorError | undefined {
  if (!isPlainObject(value)) {
    return { kind: "shape", message: `profile ${name} in ${source} is not a JSON object` }
  }
  if ("profiles" in value || "activeProfile" in value) {
    return { kind: "shape", message: `profile ${name} in ${source} cannot contain profiles or activeProfile` }
  }
  return undefined
}

function sanitizeProfileDescriptorLayers(
  name: string,
  source: string,
  layers: readonly TolerantParseLayer[],
  diagnostics: ConfigDiagnostics | undefined,
  diagnosticLayers: readonly DiagnosticLayer[],
): { value: unknown; error?: ProfileDescriptorError } {
  const result = tolerantParseLayers(ProfileEntrySchema, layers, mergeConfigLayers)
  if (diagnostics) collectLayerDiagnostics(diagnostics, result.unknownKeys, diagnosticLayers)
  if (result.success) return { value: mergeConfigLayers(result.layers) }
  return {
    value: mergeConfigLayers(layers),
    error: { kind: "shape", message: `profile ${name} in ${source} failed schema validation` },
  }
}

export type LoadedConfig = {
  config: OcmmConfig
  sources: { user?: string; project?: string }
  /** Name of the profile applied (from config or OCMM_PROFILE env), if any. */
  activeProfile?: string
}

function reviewWarn(message: string): void {
  log.warn(message)
}

type ConfigSources = LoadedConfig["sources"]
type RawConfigLayer = { source: string; value: unknown }
type DiagnosticLayer = { source: string; prefix?: readonly (string | number)[] }
type LocatedConfigLayers = {
  cwd: string
  host: ConfigHost
  includeUser: boolean
  sources: ConfigSources
  rawLayers: RawConfigLayer[]
  userProfiles?: ReadonlyMap<string, DirectoryProfileDescriptor>
  projectProfiles?: ReadonlyMap<string, DirectoryProfileDescriptor>
}

function locateConfigLayers(opts: LoadConfigOptions = {}): LocatedConfigLayers {
  const cwd = resolve(opts.cwd ?? process.cwd())
  const host = opts.host ?? "opencode"
  const sources: ConfigSources = {}

  const userPath = opts.includeUser === false ? null : locateFile(userConfigDir(host))
  const projectPath = locateFile(projectConfigDir(cwd, host))

  // Build the raw layer list. Apply stripProjectOnlyFields to project first.
  const rawLayers: RawConfigLayer[] = []
  if (userPath) {
    const data = readJsoncFile(userPath)
    if (data !== null) {
      rawLayers.push({ source: userPath, value: data })
      sources.user = userPath
    }
  }
  if (projectPath) {
    const data = readJsoncFile(projectPath)
    if (data !== null) {
      rawLayers.push({ source: projectPath, value: stripProjectOnlyFields(data) })
      sources.project = projectPath
    }
  }
  return { cwd, host, includeUser: opts.includeUser !== false, sources, rawLayers }
}

function selectActiveProfile(selection: { activeProfile?: unknown }): string | undefined {
  const noProfile = process.env.OCMM_NO_PROFILE === "1" || process.env.OCMM_NO_PROFILE === "true"
  const envProfile = noProfile ? undefined : (process.env.OCMM_PROFILE || undefined)
  const activeProfileRaw = noProfile ? undefined : (envProfile ?? selection.activeProfile)
  return typeof activeProfileRaw === "string" && activeProfileRaw.length > 0
    ? activeProfileRaw
    : undefined
}

function deriveActiveProfileFromRawLayers(rawLayers: readonly RawConfigLayer[]): string | undefined {
  let mergedRaw: Record<string, unknown> = {}
  for (const layer of rawLayers) {
    if (isPlainObject(layer.value)) {
      mergedRaw = deepMerge(mergedRaw, layer.value) as Record<string, unknown>
    }
  }
  return selectActiveProfile(mergedRaw)
}

function prepareConfigStage(rawLayers: readonly RawConfigLayer[]) {
  const emittedReviewWarnings = new Set<string>()
  const warnReviewOnce = (message: string): void => {
    if (emittedReviewWarnings.has(message)) return
    emittedReviewWarnings.add(message)
    reviewWarn(message)
  }
  return { prepared: prepareConfigLayers(rawLayers, warnReviewOnce), warnReviewOnce }
}

function loadDirectoryProfileDescriptors(
  located: LocatedConfigLayers,
  diagnostics: ConfigDiagnostics | undefined,
  warn: (message: string) => void,
): Map<string, DirectoryProfileDescriptor> {
  const userDescriptors = located.includeUser
    ? loadProfileDescriptorsFromDirWithDiagnostics(
        join(userConfigDir(located.host), "ocmm-profiles"),
        "user-directory",
        diagnostics,
        warn,
      )
    : new Map()
  const projectDescriptors = located.host === "opencode"
    ? loadProfileDescriptorsFromDirWithDiagnostics(
        join(projectConfigDir(located.cwd, located.host), "ocmm-profiles"),
        "project-directory",
        diagnostics,
        warn,
      )
    : new Map()
  located.userProfiles = userDescriptors
  located.projectProfiles = projectDescriptors
  return composeProfileDescriptors(userDescriptors, projectDescriptors)
}

function withUserPermissions(located: LocatedConfigLayers, loaded: LoadedConfig): LoadedConfig {
  if (!located.includeUser || (!located.sources.project && !located.projectProfiles?.has(loaded.activeProfile ?? ""))) return loaded
  const raw = located.rawLayers.find(layer => layer.source === located.sources.user)?.value
  const user = isPlainObject(raw) ? raw : {}
  const profileAgents = (name: string | undefined) => {
    if (!name) return undefined
    const directory = located.userProfiles?.get(name)
    const selected = directory ? directory.value : isPlainObject(user.profiles) ? user.profiles[name] : undefined
    if (!directory?.error && isPlainObject(selected) && isPlainObject(selected.agents)) return selected.agents
  }
  // A project may select a different profile or shadow a user profile of the same name.
  const own = selectActiveProfile({ activeProfile: user.activeProfile })
  keepUserPermissions(loaded.config, deepMerge(user.agents, profileAgents(own)))
  if (loaded.activeProfile !== own) keepUserPermissions(loaded.config, deepMerge({}, profileAgents(loaded.activeProfile)))
  return loaded
}

export function loadConfig(opts: LoadConfigOptions = {}): LoadedConfig {
  const located = locateConfigLayers(opts)
  return withUserPermissions(located, loadGenericConfig(located))
}

function loadGenericConfig(located: LocatedConfigLayers): LoadedConfig {
  const { sources, rawLayers } = located
  const diagnostics = createConfigDiagnostics()

  try {
    const { prepared, warnReviewOnce } = prepareConfigStage(rawLayers)
    const baseLayers: TolerantParseLayer[] = prepared.layers.map((layer) => ({
      value: cleanAgentEntries(layer.value, diagnostics, layer.source),
    }))
    const baseDiagnosticLayers = prepared.layers.map((layer) => ({ source: layer.source }))

    const profileSelection = tolerantParseLayers(ProfileSelectionSchema, baseLayers, mergeConfigLayers)
    const selectedBaseLayers = profileSelection.success ? profileSelection.layers : baseLayers
    const selection = profileSelection.success ? profileSelection.data : {}

    const activeProfile = selectActiveProfile(selection)
    const directoryDescriptors = loadDirectoryProfileDescriptors(located, undefined, warnReviewOnce)

    let selectedContributions: readonly PreparedReviewProfile[] = []
    if (activeProfile) {
      const directoryWinner = directoryDescriptors.get(activeProfile)
      if (directoryWinner) {
        if (!directoryWinner.error) selectedContributions = [directoryWinner.reviewProfile!]
      } else {
        const activeSources = new Set(
          prepared.layers
            .filter((_, index) => selectedBaseLayers[index]?.value !== undefined)
            .map((layer) => layer.source),
        )
        selectedContributions = (prepared.inlineProfiles.get(activeProfile) ?? [])
          .filter((profile) => activeSources.has(profile.source))
      }
    }

    assertSelectedReviewProfileCompatible(prepared.baseOrigins, selectedContributions)

    const inlineContributions = new Set(prepared.inlineProfiles.get(activeProfile ?? "") ?? [])
    const profileDiagnosticLayers = selectedContributions.map((profile) => ({
      source: profile.source,
      ...(inlineContributions.has(profile) ? { prefix: ["profiles", profile.name] } : {}),
    }))
    const profileLayers = selectedProfileLayers(
      selectedContributions,
      diagnostics,
      (profile) => inlineContributions.has(profile) ? ["profiles", profile.name] : [],
    )
    if (activeProfile && profileLayers.length === 0) {
      log.warn(`active profile "${activeProfile}" not found in profiles; ignored`)
    }

    const parsed = tolerantParseLayers(
      OcmmConfigSchema,
      [...selectedBaseLayers, ...profileLayers],
      mergeConfigLayers,
    )
    collectLayerDiagnostics(diagnostics, parsed.unknownKeys, [...baseDiagnosticLayers, ...profileDiagnosticLayers])
    if (!parsed.success) {
      log.warn(
        `ocmm config validation failed; using defaults. issues:`,
        parsed.issues.slice(0, 5),
      )
      return { config: defaultConfig(), sources, ...(activeProfile ? { activeProfile } : {}) }
    }
    return { config: parsed.data, sources, ...(activeProfile ? { activeProfile } : {}) }
  } catch (err) {
    if (err instanceof ReviewConfigConflictError) {
      log.warn(`ocmm review-agent config conflict; using defaults: ${err.message}`)
      // Re-derive activeProfile from the raw layers without re-running migration,
      // so callers see what would have been selected.
      const activeProfile = deriveActiveProfileFromRawLayers(rawLayers)
      return { config: defaultConfig(), sources, ...(activeProfile ? { activeProfile } : {}) }
    }
    throw err
  } finally {
    diagnostics.flush()
  }
}

class PluginProfilePipelineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PluginProfilePipelineError"
  }
}

export function loadOpenCodePluginConfig(
  options: Omit<LoadConfigOptions, "host"> = {},
): LoadedConfig {
  const located = locateConfigLayers({ ...options, host: "opencode" })
  const diagnostics = createConfigDiagnostics()
  try {
    return withUserPermissions(located, loadOpenCodePluginConfigStrict(located, diagnostics))
  } catch (err) {
    if (!(err instanceof PluginProfilePipelineError) && !(err instanceof ReviewConfigConflictError)) {
      throw err
    }
    const activeProfile = deriveActiveProfileFromRawLayers(located.rawLayers)
    log.warn(`ocmm opencode plugin config validation failed; using defaults: ${(err as Error).message}`)
    return withUserPermissions(located, { config: defaultConfig(), sources: located.sources, ...(activeProfile ? { activeProfile } : {}) })
  } finally {
    diagnostics.flush()
  }
}

function loadOpenCodePluginConfigStrict(located: LocatedConfigLayers, diagnostics: ConfigDiagnostics): LoadedConfig {
  const { prepared, warnReviewOnce } = prepareConfigStage(located.rawLayers)
  const baseLayers: TolerantParseLayer[] = prepared.layers.map((layer) => ({ value: layer.value }))
  // Runtime loading is intentionally tolerant even though OcmmConfigSchema/schema.json are strict.
  // Do not replace this with safeParse: one invalid field must be discarded without erasing valid
  // siblings or lower layers. Only structural/semantic plugin-pipeline failures below are atomic.
  const baseParsed = tolerantParseLayers(OcmmConfigSchema, baseLayers, mergeConfigLayers)
  collectLayerDiagnostics(
    diagnostics,
    baseParsed.unknownKeys,
    prepared.layers.map((layer) => ({ source: layer.source })),
  )
  if (!baseParsed.success) {
    throw new PluginProfilePipelineError("base config validation could not be recovered")
  }

  const directoryDescriptors = loadDirectoryProfileDescriptors(located, diagnostics, warnReviewOnce)
  const descriptors = composeProfileDescriptors(
    inlineProfileDescriptorsFromPreparedProfiles(prepared.inlineProfiles, diagnostics),
    directoryDescriptors,
  )
  const activeProfile = selectActiveProfile({ activeProfile: baseParsed.data.activeProfile })
  let config = baseParsed.data

  if (activeProfile) {
    const descriptor = descriptors.get(activeProfile)
    if (!descriptor) {
      log.warn(`active profile "${activeProfile}" not found in profiles; ignored`)
    } else if (descriptor.error) {
      throw new PluginProfilePipelineError(
        `active profile "${activeProfile}" from ${profileDescriptorLocation(descriptor)} is invalid (${descriptor.error.kind}): ${descriptor.error.message}`,
      )
    } else if (descriptor.value === undefined) {
      throw new PluginProfilePipelineError(
        `active profile "${activeProfile}" from ${profileDescriptorLocation(descriptor)} has no materialized value`,
      )
    } else {
      const selectedContributions = selectedPluginProfileContributions(activeProfile, descriptor, prepared)
      assertSelectedReviewProfileCompatible(prepared.baseOrigins, selectedContributions)
      const selectedProfile = tolerantParseLayers(
        ProfileEntrySchema,
        selectedProfileLayers(selectedContributions),
        mergeConfigLayers,
      )
      collectLayerDiagnostics(
        diagnostics,
        selectedProfile.unknownKeys,
        selectedContributions.map((profile) => ({
          source: profile.source,
          ...(descriptor.source === "inline" ? { prefix: ["profiles", profile.name] } : {}),
        })),
      )
      if (!selectedProfile.success) {
        throw new PluginProfilePipelineError("selected profile validation could not be recovered")
      }
      const finalRaw = mergeConfigLayers([
        { value: baseParsed.data },
        { value: mergeConfigLayers(selectedProfile.layers), profileOverlay: true },
      ])
      const finalParsed = OcmmConfigSchema.safeParse(finalRaw)
      if (!finalParsed.success) {
        throw new PluginProfilePipelineError(`profiled config validation failed: ${formatZodIssues(finalParsed.error.issues)}`)
      }
      config = finalParsed.data
    }
  }

  let materialized: OcmmConfig
  try {
    materialized = materializeQualifiedAgentAliases({
      config,
      baseAgents: baseParsed.data.agents ?? {},
      profiles: descriptors,
    })
  } catch (err) {
    throw new PluginProfilePipelineError(`qualified alias materialization failed: ${(err as Error).message}`)
  }
  return { config: materialized, sources: located.sources, ...(activeProfile ? { activeProfile } : {}) }
}

function composeProfileDescriptors<T extends ProfileDescriptor>(
  ...descriptorMaps: readonly Map<string, T>[]
): Map<string, T> {
  const out = new Map<string, T>()
  for (const descriptors of descriptorMaps) {
    for (const [name, descriptor] of descriptors) out.set(name, descriptor)
  }
  return out
}

function inlineProfileDescriptorsFromPreparedProfiles(
  profiles: ReadonlyMap<string, readonly PreparedReviewProfile[]>,
  diagnostics: ConfigDiagnostics,
): Map<string, ProfileDescriptor> {
  const descriptors = new Map<string, ProfileDescriptor>()
  for (const [name, contributions] of profiles) {
    const layers = selectedProfileLayers(contributions, diagnostics, (profile) => ["profiles", profile.name])
    const rawValue = mergeConfigLayers(layers)
    const structuralError = profileDescriptorStructuralError(name, "inline profile", rawValue)
    const prepared = structuralError
      ? { value: rawValue, error: structuralError }
      : sanitizeProfileDescriptorLayers(
          name,
          "inline profile",
          layers,
          diagnostics,
          contributions.map((profile) => ({ source: profile.source, prefix: ["profiles", profile.name] })),
        )
    const descriptor: ProfileDescriptor = { name, source: "inline", value: prepared.value }
    if (prepared.error) descriptor.error = prepared.error
    descriptors.set(name, descriptor)
  }
  return descriptors
}

function selectedPluginProfileContributions(
  name: string,
  descriptor: ProfileDescriptor,
  prepared: ReturnType<typeof prepareConfigLayers>,
): readonly PreparedReviewProfile[] {
  if (descriptor.source === "inline") return prepared.inlineProfiles.get(name) ?? []
  return [(descriptor as DirectoryProfileDescriptor).reviewProfile!]
}

function profileDescriptorLocation(descriptor: ProfileDescriptor): string {
  return descriptor.path ?? descriptor.source
}

function formatZodIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "<root>"
      return `${path}: ${issue.message}`
    })
    .join("; ")
}

function stripProjectOnlyFields(value: unknown): unknown {
  const cleaned = stripProjectMcpEnvAllowlist(value)
  if (!isPlainObject(cleaned) || !isPlainObject(cleaned.profiles)) return cleaned
  let profiles: Record<string, unknown> | undefined
  for (const [name, profile] of Object.entries(cleaned.profiles)) {
    const filtered = stripProjectMcpEnvAllowlist(profile)
    if (filtered === profile) continue
    profiles ??= { ...cleaned.profiles }
    profiles[name] = filtered
  }
  return profiles ? { ...cleaned, profiles } : cleaned
}

function stripProjectMcpEnvAllowlist(value: unknown): unknown {
  if (!isPlainObject(value)) return value
  if (!isPlainObject(value.mcp) || !("envAllowlist" in value.mcp)) return value
  const mcp = { ...value.mcp }
  delete mcp.envAllowlist
  return { ...value, mcp }
}

function mergeConfigLayers(layers: readonly TolerantParseLayer[]): unknown {
  let base: unknown = {}
  let profile: unknown = {}
  let hasProfile = false
  for (const layer of layers) {
    if (layer.profileOverlay) {
      profile = mergeProfileOverlay(profile, layer.value)
      hasProfile = true
    } else {
      base = deepMerge(base, layer.value)
    }
  }
  return hasProfile ? mergeProfileOverlay(base, profile) : base
}

function selectedProfileLayers(
  selectedProfiles: readonly PreparedReviewProfile[],
  diagnostics?: ConfigDiagnostics,
  prefixFor: (profile: PreparedReviewProfile) => readonly (string | number)[] = () => [],
): TolerantParseLayer[] {
  return selectedProfiles.map((profile) => ({
    value: cleanAgentEntries(profile.value, diagnostics, profile.source, prefixFor(profile)),
    profileOverlay: true,
  }))
}

function cleanAgentEntries(
  value: unknown,
  diagnostics?: ConfigDiagnostics,
  source?: string,
  prefix: readonly (string | number)[] = [],
): unknown {
  if (!isPlainObject(value)) return value
  const cleaned = { ...value }
  cleanAgentMap(cleaned, diagnostics, source, prefix)
  if (!isPlainObject(cleaned.profiles)) return cleaned

  const profiles: Record<string, unknown> = { ...cleaned.profiles }
  for (const [name, profile] of Object.entries(profiles)) {
    if (!isPlainObject(profile)) continue
    const profileCopy = { ...profile }
    cleanAgentMap(profileCopy, diagnostics, source, [...prefix, "profiles", name])
    profiles[name] = profileCopy
  }
  cleaned.profiles = profiles
  return cleaned
}

function cleanAgentMap(
  value: Record<string, unknown>,
  diagnostics?: ConfigDiagnostics,
  source?: string,
  prefix: readonly (string | number)[] = [],
): void {
  if (!isPlainObject(value.agents)) return
  const agents: Record<string, unknown> = { ...value.agents }
  for (const [name, entry] of Object.entries(agents)) {
    const parsed = tolerantParse(AgentEntrySchema, entry)
    if (diagnostics && source) diagnostics.collect(source, parsed.unknownKeys, [...prefix, "agents", name])
    if (parsed.success) agents[name] = parsed.data
    else delete agents[name]
  }
  value.agents = agents
}

function collectLayerDiagnostics(
  diagnostics: ConfigDiagnostics,
  unknownKeys: readonly RemovedUnknownKey[],
  layers: readonly DiagnosticLayer[],
): void {
  for (const unknownKey of unknownKeys) {
    const layer = unknownKey.layer === undefined ? undefined : layers[unknownKey.layer]
    if (!layer) continue
    diagnostics.collect(layer.source, [unknownKey], layer.prefix)
  }
}
