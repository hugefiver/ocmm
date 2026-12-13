import { z } from "zod"

import { isReservedPlanningAgentName, parsePlanningAgentName } from "../planning-agents/names.ts"
import { isReservedReviewAgentName, parseReviewAgentName } from "../review-agents/names.ts"
import { REASONING_INPUT_VALUES } from "../shared/reasoning.ts"

export const VariantEnum = z.enum([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "minimal",
  "none",
  "auto",
  "thinking",
])

export const ReasoningInputEnum = z.enum(REASONING_INPUT_VALUES)

export const CanonicalModelEntryObjectSchema = z.object({
  model: z.string().min(1),
  reasoning: ReasoningInputEnum.optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().positive().optional(),
})

export const CanonicalModelEntrySchema = z.union([
  z.string().min(1),
  CanonicalModelEntryObjectSchema,
])

export type CanonicalModelEntryConfig = z.infer<typeof CanonicalModelEntrySchema>

const LocaleCodeSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/, {
    message: "Use a BCP 47-style language or locale tag, for example zh, zh-Hans, zh-CN, or en-US.",
  })

export const FallbackEntrySchema = z.object({
  providers: z.array(z.string().min(1)).min(1),
  model: z.string().min(1),
  variant: VariantEnum.optional(),
  reasoning: ReasoningInputEnum.optional(),
  reasoningEffort: z.string().optional(),
  temperature: z.number().optional(),
  topP: z.number().optional(),
  maxTokens: z.number().int().positive().optional(),
  thinking: z
    .object({
      type: z.enum(["enabled", "disabled"]),
      budgetTokens: z.number().int().positive().optional(),
    })
    .optional(),
})

export const ModelRequirementSchema = z.object({
  fallbackChain: z.array(FallbackEntrySchema).min(1),
  variant: VariantEnum.optional(),
  reasoning: ReasoningInputEnum.optional(),
  requiresModel: z.string().optional(),
  requiresAnyModel: z.boolean().optional(),
  requiresProvider: z.array(z.string()).optional(),
})

const ModelStringOrEntrySchema = z.union([z.string().min(1), FallbackEntrySchema])

const ShorthandFields = {
  description: z.string().optional(),
  alias: z.string().optional(),
  variant: VariantEnum.optional(),
  reasoning: ReasoningInputEnum.optional(),
  model: z.string().optional(),
  models: z.array(CanonicalModelEntrySchema).min(1).optional(),
  fallbackModels: z.array(ModelStringOrEntrySchema).optional(),
  requirement: ModelRequirementSchema.optional(),
}

const AgentOverrideFields = {
  tools: z.record(z.string(), z.boolean()).optional(),
  permission: z.record(z.string(), z.enum(["ask", "allow", "deny"])).optional(),
  skills: z.array(z.string()).optional(),
  promptAppend: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  thinking: z
    .object({
      type: z.enum(["enabled", "disabled"]),
      budgetTokens: z.number().int().positive().optional(),
    })
    .optional(),
  reasoningEffort: z
    .enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
    .optional(),
}

const HOOK_NAMES = [
  "directory-readme-injector",
  "directory-agents-injector",
  "rules-injector",
  "write-existing-file-guard",
  "notepad-write-guard",
  "bash-file-read-guard",
  "bash-file-write-guard",
  "question-label-truncator",
  "tasks-todowrite-disabler",
  "webfetch-redirect-guard",
  "empty-task-response-detector",
  "comment-checker",
  "plan-format-validator",
  "read-image-resizer",
  "json-error-recovery",
  "fsync-skip-warning",
  "tool-output-truncator",
  "todo-description-override",
  "commit-guard-injector",
  "subagent-git-guard",
  "subagent-depth-guard",
  "subagent-interruption-recovery",
  "history-cache-mitigation",
] as const

export type HookName = (typeof HOOK_NAMES)[number]
export type AgentName = (typeof AGENT_NAMES)[number]
export type CommandName = (typeof COMMAND_NAMES)[number]

const HookNameSchema = z.enum(HOOK_NAMES)

const AGENT_NAMES = [
  "orchestrator",
  "builder",
  "reviewer",
  "oracle",
  "oracle-2nd",
  "oracle-3rd",
  "oracle-4th",
  "oracle-5th",
  "oracle-6th",
  "oracle-7th",
  "oracle-8th",
  "oracle-9th",
  "doc-search",
  "code-search",
  "planner",
  "clarifier",
  "plan-critic",
  "media-reader",
  "frontend",
  "creative",
  "hard-reasoning",
  "research",
  "quick",
  "coding",
  "normal-task",
  "complex",
  "deep",
  "documenting",
  "cross-cutting",
] as const

const AgentNameSchema = z.enum(AGENT_NAMES)

const COMMAND_NAMES = [
  "ralph-loop",
  "audit-loop",
  "dwloop",
  "idle-continuation",
] as const

const CommandNameSchema = z.enum(COMMAND_NAMES)

const FeatureGateArrayFields = {
  disabledHooks: z.array(z.union([HookNameSchema, z.string()])).default(["directory-readme-injector"]),
  disabledTools: z.array(z.string()).optional(),
  disabledSkills: z.array(z.string()).optional(),
  disabledCommands: z.array(z.union([CommandNameSchema, z.string()])).optional(),
  disabledMcps: z.array(z.string()).optional(),
}

const defaultSkillsConfig = () => ({
  sources: [],
  enable: [],
  disable: [],
})

const Subagent429ScopeSchema = z.enum(["model", "provider"])

const defaultSubagent429Config = () => ({
  enabled: true,
  maxRetries: 5,
  providerScopes: {},
})

export const DEFAULT_RUNTIME_FALLBACK_RETRY_PATTERNS = [
  "rate.?limit",
  "too.?many.?requests",
  "usage.?quota.{0,20}?(?:exceeded|exhausted|reached)",
  "quota.?exceeded",
  "(?:exceeded|exhausted|reached).{0,20}?quota",
  "free.?usage.{0,20}?(?:exceeded|exhausted|limit)",
  "usage.?exceeded",
  "(?:usage|quota)\\s+limit\\s+exhausted",
  "exhausted\\s+your\\s+capacity",
  "all\\s+credentials\\s+for\\s+model",
  "failed to authenticate",
  "authentication failed",
  "oauth session expired",
  "cool(?:ing)?\\s+down",
  "model.{0,20}?not.{0,10}?supported",
  "model_not_supported",
  "service.?unavailable",
  "temporarily.?unavailable",
  "overloaded",
  "internal server error",
  "gateway timeout",
  "bad gateway",
  "upstream request failed",
  "try\\s+again\\s+(?:later|shortly|in\\s+\\d+\\s*(?:seconds?|minutes?))",
  "\\b429\\b",
  "\\b503\\b",
  "\\b529\\b",
  "使用上限",
  "频率限制",
  "请求过于频繁",
  "暂时不可用",
  "服务不可用",
  "请稍后重试",
] as const

const defaultRuntimeFallbackConfig = () => ({
  enabled: true,
  dispatch: true,
  maxAttempts: 3,
  cooldownSeconds: 60,
  retryOnStatusCodes: [402, 429, 500, 502, 503, 504],
  retryOnPatterns: [...DEFAULT_RUNTIME_FALLBACK_RETRY_PATTERNS],
  subagent429: defaultSubagent429Config(),
})

const defaultIdleContinuationConfig = () => ({
  enabled: false,
  maxContinuations: 20,
})

const defaultHashlineConfig = () => ({
  enabled: false,
})

const defaultHistoryCacheMitigationConfig = () => ({
  enabled: false,
  models: ["gpt-5.6-sol"],
  maxToolOutputChars: 16000,
  preserveRecentToolResults: 24,
})

const defaultRulesConfig = () => ({
  enabled: false,
  skipClaudeUserRules: false,
})

const defaultMcpWebsearchConfig = () => ({
  provider: "exa" as const,
})

const defaultMcpConfig = () => ({
  enabled: true,
  envAllowlist: [],
  websearch: defaultMcpWebsearchConfig(),
  servers: {},
})

const defaultSubagentConfig = () => ({
  maxDepth: 3,
})

const defaultFastModelsConfig = () => ({
  defaultRules: false,
  providers: [],
  mappings: {},
  rules: [],
})

const FastModelMappingKeySchema = z.string().regex(/^[^/]+\/.+$/)

const FastModelMappingValueSchema = z.string().refine((value) => /\S/.test(value), {
  message: "Fast model mapping values must contain non-whitespace text.",
})

const FastOptionPatternSchema = z.string().min(1)

const FastOptionRuleMatchSchema = z
  .object({
    provider: FastOptionPatternSchema.optional(),
    model: FastOptionPatternSchema.optional(),
    sdk: FastOptionPatternSchema.optional(),
  })
  .strict()
  .refine(
    (match) => match.provider !== undefined || match.model !== undefined || match.sdk !== undefined,
    { message: "Fast option rules require at least one match field." },
  )

export const FastOptionRuleSchema = z
  .object({
    match: FastOptionRuleMatchSchema,
    options: z.record(z.string(), z.unknown()),
  })
  .strict()

export type FastOptionRule = z.infer<typeof FastOptionRuleSchema>

export const FastModelsConfigSchema = z
  .object({
    defaultRules: z.boolean().default(false),
    providers: z.array(z.string().min(1)).default([]),
    mappings: z.record(FastModelMappingKeySchema, FastModelMappingValueSchema).default({}),
    rules: z.array(FastOptionRuleSchema).default([]),
  })
  .strict()
  .default(defaultFastModelsConfig)

const ProfileFastModelsConfigSchema = z
  .object({
    defaultRules: z.boolean().optional(),
    providers: z.array(z.string().min(1)).optional(),
    mappings: z.record(FastModelMappingKeySchema, FastModelMappingValueSchema).optional(),
    rules: z.array(FastOptionRuleSchema).optional(),
  })
  .strict()

export const SkillSourceEntrySchema = z.union([
  z.string().min(1),
  z
    .object({
      path: z.string().min(1),
      recursive: z.boolean().default(true),
      glob: z.string().optional(),
    }),
])

export const SkillsConfigSchema = z
  .object({
    sources: z.array(SkillSourceEntrySchema).default([]),
    enable: z.array(z.string()).default([]),
    disable: z.array(z.string()).default([]),
  })
  .default(defaultSkillsConfig)

const ProfileSkillsConfigSchema = z
  .object({
    sources: z.array(SkillSourceEntrySchema).optional(),
    enable: z.array(z.string()).optional(),
    disable: z.array(z.string()).optional(),
  })

export const CategoryEntrySchema = z.object(ShorthandFields)

/**
 * Logical-tier override for a canonical normal profile.
 *
 * - A string materializes the native variant for that tier.
 * - An object may override `model` and/or `variant`; at least one is required.
 *   `normal` is not a tier key (the unsuffixed slot IS normal).
 */
export const LogicalTierVariantOverrideSchema = z.union([
  VariantEnum,
  z
    .object({
      model: z.string().min(1),
      variant: VariantEnum.optional(),
    })
    .strict(),
  z
    .object({
      variant: VariantEnum,
    })
    .strict(),
])

export const LogicalTierVariantsSchema = z
  .object({
    low: LogicalTierVariantOverrideSchema.optional(),
    high: LogicalTierVariantOverrideSchema.optional(),
    max: LogicalTierVariantOverrideSchema.optional(),
  })
  .strict()

export type LogicalTierVariantOverride = z.infer<typeof LogicalTierVariantOverrideSchema>
export type LogicalTierVariants = z.infer<typeof LogicalTierVariantsSchema>

export const ReviewVariantOverrideSchema = LogicalTierVariantOverrideSchema
export const ReviewVariantsSchema = LogicalTierVariantsSchema
export type ReviewVariantOverride = LogicalTierVariantOverride
export type ReviewVariants = LogicalTierVariants

export const AgentEntrySchema = z.object({
  ...ShorthandFields,
  ...AgentOverrideFields,
  variants: LogicalTierVariantsSchema.optional(),
  disabled: z.boolean().optional(),
})

const LATER_ORACLE_SLOT_NAMES = new Set([
  "oracle-3rd",
  "oracle-4th",
  "oracle-5th",
  "oracle-6th",
  "oracle-7th",
  "oracle-8th",
  "oracle-9th",
])

function hasDirectNormalRequirement(entry: z.infer<typeof AgentEntrySchema>): boolean {
  return entry.requirement !== undefined
    || (typeof entry.model === "string" && entry.model.trim().length > 0)
    || (Array.isArray(entry.models) && entry.models.length > 0)
    || (Array.isArray(entry.fallbackModels) && entry.fallbackModels.length > 0)
}

function resolvesNormalRequirement(
  name: string,
  agents: Record<string, z.infer<typeof AgentEntrySchema>>,
  visited: ReadonlySet<string> = new Set(),
): boolean {
  if (visited.has(name)) return false
  const entry = agents[name]
  if (!entry) return false
  if (hasDirectNormalRequirement(entry)) return true
  const alias = entry.alias?.trim()
  if (!alias) return false
  return resolvesNormalRequirement(alias, agents, new Set([...visited, name]))
}

/**
 * Declarative `agents` map schema used for JSON-schema generation. The
 * runtime schema below adds cross-entry review-agent constraints that JSON
 * Schema cannot express.
 */
export const AgentsConfigSchemaForJsonSchema = z.record(z.string(), AgentEntrySchema)

/**
 * Strict configuration boundary for every agent map. Generic runtime loading
 * applies `tolerantParse` before this schema, but direct callers must receive
 * errors for any malformed entry or invalid review-agent declaration.
 */
export const AgentsConfigSchema = z.record(z.string(), AgentEntrySchema).superRefine((agents, ctx) => {
  for (const [name, entry] of Object.entries(agents)) {
    const reviewIdentity = parseReviewAgentName(name)
    const canonicalReviewNormal =
      reviewIdentity?.logicalTier === "normal" && reviewIdentity.canonicalName === name
    const planningIdentity = parsePlanningAgentName(name)
    const canonicalPlanningNormal =
      planningIdentity?.logicalTier === "normal" && planningIdentity.canonicalName === name
    const canonicalTierBase = canonicalReviewNormal || canonicalPlanningNormal

    if (
      (isReservedReviewAgentName(name) || isReservedPlanningAgentName(name))
      && !canonicalTierBase
    ) {
      ctx.addIssue({
        code: "custom",
        path: [name],
        message: "logical-tier agent config keys must be canonical unsuffixed roles or review slots",
      })
    }
    if (entry.variants !== undefined && !canonicalTierBase) {
      ctx.addIssue({
        code: "custom",
        path: [name, "variants"],
        message: "variants is allowed only on canonical Oracle, Reviewer, planner, or plan-critic entries",
      })
    }
  }

  for (const name of Object.keys(agents)) {
    const entry = agents[name]
    const hasDeferredQualifiedRequirement = entry?.alias?.includes(":") === true
    if (LATER_ORACLE_SLOT_NAMES.has(name) && !hasDeferredQualifiedRequirement && !resolvesNormalRequirement(name, agents)) {
      ctx.addIssue({
        code: "custom",
        path: [name],
        message: "later Oracle slots must resolve a normal model requirement through model, models, fallbackModels, requirement, or alias",
      })
    }
  }
})

/**
 * Reactive runtime-fallback config.
 *
 * Fires on `session.error`: if the error is retryable (matching status codes
 * or patterns), we pick the next model from the agent/category fallback chain
 * and re-dispatch the prompt via `ctx.client.session.prompt`.
 *
 * `dispatch: false` makes the hook observe-only (classify + log, no retry).
 */
export const Subagent429ConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    maxRetries: z.number().int().min(0).default(5),
    providerScopes: z.record(z.string(), Subagent429ScopeSchema).default({}),
  })
  .default(defaultSubagent429Config)

const ProfileSubagent429ConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    maxRetries: z.number().int().min(0).optional(),
    providerScopes: z.record(z.string(), Subagent429ScopeSchema).optional(),
  })

export const RuntimeFallbackConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    /** When false, only classify + log; never call ctx.client.session.prompt. */
    dispatch: z.boolean().default(true),
    /** Max committed fallback model switches per session. Same-model retries do not count. */
    maxAttempts: z.number().int().positive().default(3),
    /** Per-model cooldown window in seconds. */
    cooldownSeconds: z.number().int().positive().default(60),
    /** HTTP status codes that trigger a retry. */
    retryOnStatusCodes: z
      .array(z.number().int())
      .default([402, 429, 500, 502, 503, 504]),
    /** Regex patterns matched against the error message; match => retryable. */
    retryOnPatterns: z
      .array(z.string())
      .default([...DEFAULT_RUNTIME_FALLBACK_RETRY_PATTERNS]),
    subagent429: Subagent429ConfigSchema,
  })
  .default(defaultRuntimeFallbackConfig)

export const IdleContinuationConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    maxContinuations: z.number().int().min(0).max(100).default(20),
    prompt: z.string().optional(),
  })
  .default(defaultIdleContinuationConfig)

export const HashlineConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
  })
  .default(defaultHashlineConfig)

export const HistoryCacheMitigationConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    models: z.array(z.string().min(1)).default(["gpt-5.6-sol"]),
    maxToolOutputChars: z.number().int().min(1000).max(200000).default(16000),
    preserveRecentToolResults: z.number().int().min(0).max(1000).default(24),
  })
  .default(defaultHistoryCacheMitigationConfig)

const ProfileHashlineConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
  })

const ProfileHistoryCacheMitigationConfigSchema = z.object({
  enabled: z.boolean().optional(),
  models: z.array(z.string().min(1)).optional(),
  maxToolOutputChars: z.number().int().min(1000).max(200000).optional(),
  preserveRecentToolResults: z.number().int().min(0).max(1000).optional(),
})

export const RulesConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    skipClaudeUserRules: z.boolean().default(false),
  })
  .default(defaultRulesConfig)

const ProfileRulesConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    skipClaudeUserRules: z.boolean().optional(),
  })

const McpLocalServerConfigSchema = z
  .object({
    type: z.literal("local"),
    command: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
    environment: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().default(true),
  })

const McpRemoteServerConfigSchema = z
  .object({
    type: z.literal("remote"),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
    oauth: z.boolean().optional(),
    enabled: z.boolean().default(true),
  })

export const McpServerConfigSchema = z.discriminatedUnion("type", [
  McpLocalServerConfigSchema,
  McpRemoteServerConfigSchema,
])

export const McpConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    envAllowlist: z.array(z.string()).default([]),
    websearch: z
      .object({
        provider: z.enum(["exa", "tavily"]).default("exa"),
      })
      .default(defaultMcpWebsearchConfig),
    servers: z.record(z.string(), McpServerConfigSchema).default({}),
  })
  .default(defaultMcpConfig)

export const SubagentConfigSchema = z
  .object({
    maxDepth: z.number().int().min(0).max(20).default(3),
  })
  .default(defaultSubagentConfig)

const ProfileSubagentConfigSchema = z
  .object({
    maxDepth: z.number().int().min(0).max(20).optional(),
  })

const ProfileMcpConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    envAllowlist: z.array(z.string()).optional(),
    websearch: z
      .object({
        provider: z.enum(["exa", "tavily"]).optional(),
      })
      .optional(),
    servers: z.record(z.string(), McpServerConfigSchema).optional(),
  })

/**
 * A profile is a partial config overlay. It may carry any top-level field
 * EXCEPT `profiles` and `activeProfile` themselves (nested profiles are not
 * allowed — keeps the model flat and avoids recursion ambiguity).
 *
 * At load time, after merging user + project configs, the active profile (if
 * any) is deep-merged over the result. Profile wins over both user and project.
 */
export const ProfileEntrySchema = z
  .object({
    categories: z.record(z.string(), CategoryEntrySchema).optional(),
    agents: AgentsConfigSchema.optional(),
    disabledAgents: z.array(z.union([AgentNameSchema, z.string()])).optional(),
    ...FeatureGateArrayFields,
    skills: ProfileSkillsConfigSchema.optional(),
    fallbackModels: z.array(z.string()).optional(),
    systemDefaultModel: z.string().optional(),
    locale: LocaleCodeSchema.optional(),
    intent: z
      .object({
        enabled: z.boolean().optional(),
        skipAgents: z.array(z.string()).optional(),
      })
      .optional(),
    // Partial form of RuntimeFallbackConfig — only specified fields override.
    // We avoid .default({}) here so a profile that omits runtimeFallback
    // doesn't inject defaults that would clobber the base config on merge.
    runtimeFallback: z
      .object({
        enabled: z.boolean().optional(),
        dispatch: z.boolean().optional(),
        maxAttempts: z.number().int().positive().optional(),
        cooldownSeconds: z.number().int().positive().optional(),
        retryOnStatusCodes: z.array(z.number().int()).optional(),
        retryOnPatterns: z.array(z.string()).optional(),
        subagent429: ProfileSubagent429ConfigSchema.optional(),
      })
      .optional(),
    idleContinuation: z
      .object({
        enabled: z.boolean().optional(),
        maxContinuations: z.number().int().min(0).max(100).optional(),
        prompt: z.string().optional(),
      })
      .optional(),
    hashline: ProfileHashlineConfigSchema.optional(),
    historyCacheMitigation: ProfileHistoryCacheMitigationConfigSchema.optional(),
    rules: ProfileRulesConfigSchema.optional(),
    mcp: ProfileMcpConfigSchema.optional(),
    subagent: ProfileSubagentConfigSchema.optional(),
    fastModels: ProfileFastModelsConfigSchema.optional(),
    registerBuiltinAgents: z.boolean().optional(),
    promptsRoot: z.string().optional(),
    debug: z.boolean().optional(),
  })

export const IsolationModeSchema = z.enum(["none", "inline", "config-file", "config-dir", "xdg"])

export const ShimConfigSchema = z
  .object({
    mode: IsolationModeSchema.default("none"),
    configDir: z.string().optional(),
    configFile: z.string().optional(),
    opencode: z.string().optional(),
    keepOmo: z.boolean().optional(),
    noProviders: z.boolean().optional(),
    noPlugins: z.boolean().optional(),
  })

export type IsolationMode = z.infer<typeof IsolationModeSchema>
export type ShimConfig = z.infer<typeof ShimConfigSchema>

export const OcmmConfigSchema = z
  .object({
    $schema: z.string().optional(),
    categories: z.record(z.string(), CategoryEntrySchema).optional(),
    agents: AgentsConfigSchema.optional(),
    disabledAgents: z.array(z.union([AgentNameSchema, z.string()])).optional(),
    ...FeatureGateArrayFields,
    skills: SkillsConfigSchema,
    fallbackModels: z.array(z.string()).optional(),
    systemDefaultModel: z.string().optional(),
    locale: LocaleCodeSchema.optional(),
    /** 'v1' enables the deepwork 5-phase chain; 'codex' uses Codex-adapted prompts for the Codex plugin bundle. */
    workflow: z.enum(["v1", "codex"]).default("v1"),
    intent: z
      .object({
        enabled: z.boolean().default(true),
        skipAgents: z.array(z.string()).default([]),
      })
      .default({ enabled: true, skipAgents: [] }),
    runtimeFallback: RuntimeFallbackConfigSchema,
    idleContinuation: IdleContinuationConfigSchema,
    hashline: HashlineConfigSchema,
    historyCacheMitigation: HistoryCacheMitigationConfigSchema,
    rules: RulesConfigSchema,
    mcp: McpConfigSchema,
    subagent: SubagentConfigSchema,
    fastModels: FastModelsConfigSchema,
    /** Named partial overlays selectable via `activeProfile` or OCMM_PROFILE. */
    profiles: z.record(z.string(), ProfileEntrySchema).default({}),
    /**
     * Name of the profile to apply at load time. Overridden by the OCMM_PROFILE
     * env var when set. If the named profile doesn't exist, it is silently
     * ignored (the base config loads unchanged).
     */
    activeProfile: z.string().optional(),
    registerBuiltinAgents: z.boolean().default(true),
    defaultAgent: z.union([z.string(), z.boolean()]).default("orchestrator"),
    disableOpenCodeBuiltinAgents: z.boolean().default(true),
    promptsRoot: z.string().optional(),
    debug: z.boolean().default(false),
    /** Defaults for the `ocmm` shim binary. CLI flags override these. */
    shim: ShimConfigSchema.optional(),
  })

export type OcmmConfig = z.infer<typeof OcmmConfigSchema>
export type AgentEntry = z.infer<typeof AgentEntrySchema>
export type CategoryEntry = z.infer<typeof CategoryEntrySchema>
export type FallbackEntryConfig = z.infer<typeof FallbackEntrySchema>
export type ModelRequirementConfig = z.infer<typeof ModelRequirementSchema>
export type RuntimeFallbackConfig = z.infer<typeof RuntimeFallbackConfigSchema>
export type Subagent429Config = z.infer<typeof Subagent429ConfigSchema>
export type IdleContinuationConfig = z.infer<typeof IdleContinuationConfigSchema>
export type HashlineConfig = z.infer<typeof HashlineConfigSchema>
export type HistoryCacheMitigationConfig = z.infer<typeof HistoryCacheMitigationConfigSchema>
export type RulesConfig = z.infer<typeof RulesConfigSchema>
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>
export type McpConfig = z.infer<typeof McpConfigSchema>
export type SubagentConfig = z.infer<typeof SubagentConfigSchema>
export type FastModelsConfig = z.infer<typeof FastModelsConfigSchema>
export type ProfileEntry = z.infer<typeof ProfileEntrySchema>
export type SkillSourceEntry = z.infer<typeof SkillSourceEntrySchema>
export type SkillsConfig = z.infer<typeof SkillsConfigSchema>

export function defaultConfig(): OcmmConfig {
  return OcmmConfigSchema.parse({})
}
