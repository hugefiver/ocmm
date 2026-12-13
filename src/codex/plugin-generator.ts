import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs"
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path"

import { type OcmmConfig } from "../config/schema.ts"
import { loadConfig, type ConfigHost } from "../config/load.ts"
import { createConfigHandler } from "../hooks/config.ts"
import { classifyModelFamily, isGpt61OrLaterSolModel, isGpt6AstraModel, isGpt6LunaModel, supportsNativeGptMaxReasoning } from "../intent/model-family.ts"
import { getDelegationHandoff, loadAllPrompts } from "../intent/prompt-loader.ts"
import { DEFAULT_SKILLS_ROOT, loadSharedSkills, loadV1SkillBriefs, V1_SKILL_DIRS } from "../intent/skill-loader.ts"
import { LOGICAL_TIER_ORDER } from "../logical-tiers/names.ts"
import { createBuiltinMcps, loadMcpJsonSync, mergeMcpServers } from "../mcp/index.ts"
import { PLANNING_AGENT_NAMES, parsePlanningAgentName } from "../planning-agents/names.ts"
import { parseReviewAgentName } from "../review-agents/names.ts"
import { resolveEffectiveRequirement } from "../routing/resolver.ts"
import { translateVariant } from "../routing/variant-translator.ts"
import { isRecord } from "../shared/logger.ts"
import type { FallbackEntry, ModelRequirement, Variant } from "../shared/types.ts"

export const CODEX_PLUGIN_NAME = "deepwork"
export const CODEX_MARKETPLACE_NAME = "deepwork-local"
export const CODEX_PLUGIN_DIR = `plugins/deepwork`
export const CODEX_MARKETPLACE_FILE = ".agents/plugins/marketplace.json"
export const CODEX_PROJECT_AGENTS_DIR = ".codex/agents"
export const CODEX_AGENT_PREFIX = "dw"
export const CODEX_WORKFLOW_SKILL_NAME = "deepwork"
const CODEX_LSP_ENTRYPOINT = join("dist", "cli", "ocmm-lsp.js")
const CODEX_RUNTIME_DIRS = [
  join("dist", "cli"),
  join("dist", "shared"),
  join("dist", "bin"),
]
const CODEX_RUNTIME_NPMIGNORE_SIGNATURE = [
  ".gitignore",
  "pyrightconfig.json",
  "scripts/tests",
  "*.py[cod]",
] as const
const CODEX_RUNTIME_CACHE_DIRS = new Set(["__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache"])
const CODEX_SKILL_TEXT_EXTENSIONS = new Set([".json", ".md", ".mjs", ".ps1", ".py", ".sh", ".txt", ".yaml", ".yml"])
const CODEX_SKILL_TEXT_FILENAMES = new Set([".gitignore", ".npmignore", "LICENSE", "SOURCE"])

const CODEX_COMPATIBLE_PROVIDERS = new Set([
  "openai",
  "github-copilot",
  "opencode",
  "vercel",
  "codex",
])

/**
 * Default Codex subscription model assignment for generated dw-* profiles.
 *
 * When the effective requirement is not a user-config entry, the generator
 * maps each built-in role to a confirmed subscription model (GPT-6.1 Sol,
 * GPT-6 Luna/Astra) with the role's matched reasoning effort. This offline
 * table does not observe a live catalog; future defaults require an update
 * and regeneration, or explicit project configuration. Explicit user
 * configuration (agents/categories entries) always wins and keeps its own
 * chain selection. Roles absent from this table keep their builtin chain
 * heads.
 */
const CODEX_DEFAULT_MODEL_BY_ROLE = new Map<string, { model: string; variant: Variant }>([
  // Agents
  ["orchestrator", { model: "gpt-6-astra", variant: "high" }],
  ["planner", { model: "gpt-6-astra", variant: "xhigh" }],
  ["builder", { model: "gpt-6-astra", variant: "xhigh" }],
  ["reviewer", { model: "gpt-6-astra", variant: "xhigh" }],
  ["clarifier", { model: "gpt-5.6-sol", variant: "xhigh" }],
  ["plan-critic", { model: "gpt-6-astra", variant: "xhigh" }],
  ["oracle", { model: "gpt-6.1-sol", variant: "xhigh" }],
  ["oracle-2nd", { model: "gpt-5.6-sol", variant: "xhigh" }],
  ["doc-search", { model: "gpt-6-luna", variant: "high" }],
  ["explore", { model: "gpt-6-luna", variant: "medium" }],
  ["code-search", { model: "gpt-6-luna", variant: "medium" }],
  ["media-reader", { model: "gpt-6-luna", variant: "high" }],
  // Categories
  ["hard-reasoning", { model: "gpt-6-astra", variant: "max" }],
  ["deep", { model: "gpt-6-astra", variant: "xhigh" }],
  ["complex", { model: "gpt-6.1-sol", variant: "xhigh" }],
  ["creative", { model: "gpt-6-astra", variant: "high" }],
  ["frontend", { model: "gpt-6-astra", variant: "xhigh" }],
  ["research", { model: "gpt-6.1-sol", variant: "xhigh" }],
  ["quick", { model: "gpt-6.1-sol", variant: "medium" }],
  ["coding", { model: "gpt-6.1-sol", variant: "xhigh" }],
  ["normal-task", { model: "gpt-6.1-sol", variant: "xhigh" }],
  ["documenting", { model: "gpt-6.1-sol", variant: "high" }],
])
const CODEX_REASONING_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"])

export type CodexPluginGenerationResult = {
  pluginRoot: string
  marketplacePath: string
  projectAgentsRoot?: string
  configHost: ConfigHost | "provided"
  agentCount: number
  skillCount: number
  mcpCount: number
}

export type CodexAgentSpec = {
  name: string
  sourceName: string
  description: string
  model: string
  reasoningEffort: string
  preferredChain: string[]
  developerInstructions: string
}

type CodexMcpManifest = {
  mcpServers: Record<string, Record<string, unknown>>
}

type LoadedAdapterConfig = {
  config: OcmmConfig
  host: ConfigHost | "provided"
}

export async function generateCodexPlugin(options: {
  projectRoot?: string
  pluginRoot?: string
  marketplacePath?: string
  projectAgentsRoot?: string | false
  config?: OcmmConfig
  includeProjectMcp?: boolean
  packageVersion?: string
} = {}): Promise<CodexPluginGenerationResult> {
  const projectRoot = resolve(options.projectRoot ?? process.cwd())
  const pluginRoot = resolve(options.pluginRoot ?? join(projectRoot, CODEX_PLUGIN_DIR))
  const marketplacePath = resolve(options.marketplacePath ?? join(projectRoot, CODEX_MARKETPLACE_FILE))
  const projectAgentsRoot = options.projectAgentsRoot === false
    ? null
    : resolve(options.projectAgentsRoot ?? join(projectRoot, CODEX_PROJECT_AGENTS_DIR))
  const version = options.packageVersion ?? readPackageVersion(projectRoot)
  const loaded = loadAdapterConfig(projectRoot, options.config)
  const skillsRoot = join(projectRoot, "skills")

  mkdirSync(pluginRoot, { recursive: true })
  writeJson(join(pluginRoot, ".codex-plugin", "plugin.json"), createPluginManifest(version))
  writeJson(join(pluginRoot, "package.json"), createPluginRuntimePackage(version))
  stageCodexRuntime(projectRoot, pluginRoot)
  const mcpManifest = createCodexMcpManifest(loaded.config, projectRoot, pluginRoot, options.includeProjectMcp)
  writeJson(join(pluginRoot, ".mcp.json"), mcpManifest)

  const agents = await buildCodexAgents({
    config: loaded.config,
    cwd: projectRoot,
    skillsRoot,
    // The config handler also resolves MCPs; point it at the manifest just written.
    ...(options.includeProjectMcp === false ? { mcpCwd: pluginRoot } : {}),
  })
  writeCodexAgents(pluginRoot, agents)
  if (projectAgentsRoot) {
    writeProjectCodexAgents(projectRoot, projectAgentsRoot, agents)
  }
  const skillCount = writeCodexSkills({
    config: loaded.config,
    projectRoot,
    pluginRoot,
    skillsRoot,
    agents,
  })
  writePluginReadme(pluginRoot, loaded.config, agents)
  writeJson(marketplacePath, createMarketplaceManifest())

  return {
    pluginRoot,
    marketplacePath,
    ...(projectAgentsRoot ? { projectAgentsRoot } : {}),
    configHost: loaded.host,
    agentCount: agents.length,
    skillCount,
    mcpCount: Object.keys(mcpManifest.mcpServers).length,
  }
}

export function loadAdapterConfig(projectRoot: string, config?: OcmmConfig): LoadedAdapterConfig {
  if (config) return { config, host: "provided" }

  const codex = loadConfig({ cwd: projectRoot, host: "codex", includeUser: false })
  if (codex.sources.project || codex.sources.user) {
    // Force codex workflow for Codex plugin packaging (uses prompts/codex/).
    return { config: { ...codex.config, workflow: "codex" }, host: "codex" }
  }

  const opencode = loadConfig({ cwd: projectRoot, host: "opencode", includeUser: false })
  // Force codex workflow for Codex plugin packaging regardless of source config.
  return { config: { ...opencode.config, workflow: "codex" }, host: "opencode" }
}

export async function buildCodexAgents(args: {
  config: OcmmConfig
  cwd: string
  skillsRoot?: string
  mcpCwd?: string
}): Promise<CodexAgentSpec[]> {
  loadAllPrompts(args.config.promptsRoot ?? join(args.cwd, "prompts"), args.config.workflow)
  // Codex embeds the same default brief used by OpenCode's runtime injection.
  const skillBriefs = loadV1SkillBriefs(args.skillsRoot ?? DEFAULT_SKILLS_ROOT)
  const target: { agent: Record<string, unknown> } = { agent: {} }
  const selections = new Map<string, { entry?: FallbackEntry; variant?: Variant; model: string }>()
  const handler = createConfigHandler({
    getConfig: () => args.config,
    cwd: args.mcpCwd ?? args.cwd,
    skillsRoot: args.skillsRoot ?? DEFAULT_SKILLS_ROOT,
    selectRegistrationModel: ({ agentName, requirement, requirementSource }) => {
      const selected = selectCodexModel(requirement, args.config, {
        role: agentName,
        source: requirementSource,
      })
      const model = selected.entry?.model ?? args.config.systemDefaultModel ?? "gpt-6.1-sol"
      selections.set(agentName, { ...selected, model })
      return model
    },
  })
  await handler(target, undefined)

  const agents: CodexAgentSpec[] = []
  for (const [sourceName, raw] of Object.entries(target.agent).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isRecord(raw) || raw.disable === true) continue
    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : ""
    if (!prompt) continue
    const effective = resolveEffectiveRequirement({
      agentName: sourceName,
      agentsConfig: args.config.agents,
      categoriesConfig: args.config.categories,
      disabledAgents: args.config.disabledAgents,
    })
    const requirement = effective?.requirement ?? null
    const selected = selections.get(sourceName) ?? (() => {
      const fallback = selectCodexModel(requirement, args.config, {
        role: sourceName,
        source: effective?.source,
      })
      return {
        ...fallback,
        model: fallback.entry?.model ?? args.config.systemDefaultModel ?? "gpt-6.1-sol",
      }
    })()
    const model = selected.model
    const reasoningEffort = codexReasoningEffort({
      sourceName,
      entry: selected.entry,
      model,
      variant: selected.variant,
    })
    const preferredChain = (requirement?.fallbackChain ?? [])
      .map((entry) => formatFallbackEntry(entry))
      .filter((entry) => entry.length > 0)
    const description = typeof raw.description === "string" && raw.description.trim()
      ? raw.description.trim()
      : `Deepwork ${sourceName} agent.`

    agents.push({
      name: `${CODEX_AGENT_PREFIX}-${sourceName}`,
      sourceName,
      description,
      model,
      reasoningEffort,
      preferredChain,
      developerInstructions: codexAgentInstructions({
        sourceName,
        prompt,
        workflow: args.config.workflow,
        preferredChain,
        skillBriefs,
      }),
    })
  }
  return agents
}

export function createCodexMcpManifest(config: OcmmConfig, cwd: string, pluginRoot = join(cwd, CODEX_PLUGIN_DIR), includeProjectMcp = true): CodexMcpManifest {
  const projectMcpServers = includeProjectMcp ? loadMcpJsonSync(cwd) : {}
  const servers = mergeMcpServers(
    config.mcp.enabled ? createBuiltinMcps(config.mcp, config.disabledMcps, { cwd }) : {},
    projectMcpServers,
    config.mcp.servers,
  )
  const hasExplicitLsp = Boolean(config.mcp.servers.lsp ?? projectMcpServers.lsp)
  const mcpServers: CodexMcpManifest["mcpServers"] = {}
  for (const [name, server] of Object.entries(servers)) {
    if (config.disabledMcps?.includes(name)) continue
    if (name === "lsp" && !hasExplicitLsp) {
      mcpServers.lsp = createCodexPackageLspServer(cwd, pluginRoot)
      continue
    }
    if (server.enabled === false) continue
    if (server.type === "remote") {
      mcpServers[name] = {
        url: server.url,
        ...(server.headers ? { headers: server.headers } : {}),
        ...(server.oauth !== undefined ? { oauth: server.oauth } : {}),
      }
      continue
    }

    const command = Array.isArray(server.command) ? server.command : [server.command, ...(server.args ?? [])]
    const [executable, ...args] = command
    if (!executable) continue
    mcpServers[name] = {
      command: executable,
      ...(args.length > 0 ? { args } : {}),
      ...(server.env ? { env: server.env } : {}),
      ...(server.environment ? { env: { ...(server.env ?? {}), ...server.environment } } : {}),
      cwd: server.cwd ?? ".",
    }
  }
  return { mcpServers }
}

function createCodexPackageLspServer(projectRoot: string, pluginRoot: string): Record<string, unknown> {
  return {
    command: "node",
    args: [
      relativeCodexPath(pluginRoot, join(pluginRoot, CODEX_LSP_ENTRYPOINT)),
      "mcp",
    ],
    cwd: ".",
  }
}

function relativeCodexPath(from: string, to: string): string {
  const value = relative(from, to).replace(/\\/g, "/")
  return value.startsWith(".") ? value : `./${value}`
}

export function createPluginManifest(version: string): Record<string, unknown> {
  return {
    name: CODEX_PLUGIN_NAME,
    version,
    description: "Codex adapter for deepwork workflows, Deepwork agents, skills, and MCP tool registrations.",
    author: { name: "Hugefiver" },
    license: "LicenseRef-AAAPL",
    keywords: ["codex", "codex-plugin", "deepwork", "workflow", "skills", "mcp"],
    skills: "./skills/",
    mcpServers: "./.mcp.json",
    interface: {
      displayName: "Deepwork",
      shortDescription: "Deepwork workflows and tools for Codex",
      longDescription:
        "Deepwork exposes its OpenCode-proven deepwork workflow prompts, shared skills, generated dw-* agent profiles, and MCP tool registrations as a self-contained Codex plugin without changing the OpenCode plugin entrypoint.",
      developerName: "Hugefiver",
      category: "Developer Tools",
      capabilities: ["Skills", "MCP Tools", "Workflow", "Multi-Agent Guidance"],
      defaultPrompt: [
        "Use deepwork to plan and ship this change.",
        "Review this repo with deepwork reviewer discipline.",
        "Use deepwork research tools for current docs.",
      ],
      brandColor: "#0F766E",
      screenshots: [],
    },
  }
}

export function createPluginRuntimePackage(version: string): Record<string, unknown> {
  return {
    name: "deepwork-codex-plugin-runtime",
    version,
    private: true,
    type: "module",
  }
}

export function createMarketplaceManifest(): Record<string, unknown> {
  return {
    name: CODEX_MARKETPLACE_NAME,
    interface: { displayName: "Deepwork Local" },
    plugins: [
      {
        name: CODEX_PLUGIN_NAME,
        source: { source: "local", path: `./${CODEX_PLUGIN_DIR}` },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
        category: "Developer Tools",
      },
    ],
  }
}

function writeCodexAgents(pluginRoot: string, agents: readonly CodexAgentSpec[]): void {
  const agentsDir = join(pluginRoot, "agents")
  resetGeneratedDir(agentsDir, pluginRoot)
  writeAgentFiles(agentsDir, agents)
}

function writeProjectCodexAgents(projectRoot: string, agentsRoot: string, agents: readonly CodexAgentSpec[]): void {
  const safetyRoot = resolve(agentsRoot).startsWith(`${resolve(projectRoot)}${sep}`)
    ? projectRoot
    : dirname(dirname(agentsRoot))
  resetGeneratedDir(agentsRoot, safetyRoot)
  writeAgentFiles(agentsRoot, agents)
}

function writeAgentFiles(agentsDir: string, agents: readonly CodexAgentSpec[]): void {
  for (const agent of agents) {
    writeFileSync(join(agentsDir, `${agent.name}.toml`), renderAgentToml(agent), "utf8")
  }
}

function writeCodexSkills(args: {
  config: OcmmConfig
  projectRoot: string
  pluginRoot: string
  skillsRoot: string
  agents: readonly CodexAgentSpec[]
}): number {
  const outDir = join(args.pluginRoot, "skills")
  resetGeneratedDir(outDir, args.pluginRoot)
  let count = 0
  const disabled = new Set([...(args.config.skills.disable ?? []), ...(args.config.disabledSkills ?? [])])

  const sharedSkills = loadSharedSkills({
    rootDir: args.skillsRoot,
    sources: args.config.skills.sources,
    enable: args.config.skills.enable,
    disable: [...args.config.skills.disable, ...(args.config.disabledSkills ?? [])],
  })
  for (const skill of sharedSkills) {
    const codexName = skill.name === "report-fidelity" ? "deepwork-report-fidelity" : basename(skill.path)
    if (skill.name === "report-fidelity" && (disabled.has(skill.name) || disabled.has(codexName))) continue
    const target = join(outDir, codexName)
    copySkillDirectory(skill.path, target)
    normalizeSkillForCodex(target, skill.name === "report-fidelity" ? codexName : undefined)
    count += 1
  }

  for (const name of V1_SKILL_DIRS) {
    const codexName = `deepwork-${name}`
    if (disabled.has(name) || disabled.has(codexName)) continue
    const source = join(args.skillsRoot, "v1", name)
    if (!existsSync(join(source, "SKILL.md"))) continue
    const target = join(outDir, codexName)
    copySkillDirectory(source, target)
    normalizeSkillForCodex(target, codexName)
    count += 1
  }

  const workflowSkillDir = join(outDir, CODEX_WORKFLOW_SKILL_NAME)
  mkdirSync(workflowSkillDir, { recursive: true })
  writeFileSync(
    join(workflowSkillDir, "SKILL.md"),
    renderWorkflowSkill(args.config, args.agents),
    "utf8",
  )
  return count + 1
}

function writePluginReadme(pluginRoot: string, config: OcmmConfig, agents: readonly CodexAgentSpec[]): void {
  const lines = [
    "# Deepwork Codex Plugin",
    "",
    "Generated from the Deepwork source tree. Do not edit generated files by hand; run `pnpm run gen:codex-plugin` from the repository root.",
    "",
    `- Workflow: \`${config.workflow}\``,
    `- Generated agents: ${agents.length}`,
    "- Skills are copied from `skills/` plus flattened `skills/v1/` deepwork skills.",
    "- MCP servers are generated from the Deepwork `mcp` config namespace.",
    "- The default `lsp` MCP uses the plugin-local `ocmm-lsp` wrapper and bundled GitHub Release binary.",
    `- Workflow skill: \`${CODEX_WORKFLOW_SKILL_NAME}\`.`,
    `- Generated Codex agent profiles use the \`${CODEX_AGENT_PREFIX}-*\` prefix, including functional agents such as \`${CODEX_AGENT_PREFIX}-oracle\`, \`${CODEX_AGENT_PREFIX}-oracle-2nd\`, and \`${CODEX_AGENT_PREFIX}-creative\`.`,
    `- Logical Oracle/Reviewer tiers (for example \`${CODEX_AGENT_PREFIX}-oracle-high\`) are emitted only when explicitly configured.`,
    "- Each profile's model and calibration come from the same generation-time configuration snapshot.",
    "- Runtime model overrides do not rewrite generated instructions; change project OCMM configuration and regenerate to select another calibration.",
    "",
    "The OpenCode plugin remains `dist/index.js`; this directory is the Codex adapter bundle.",
  ]
  writeFileSync(join(pluginRoot, "README.md"), `${lines.join("\n")}\n`, "utf8")
}

export function stageCodexRuntime(projectRoot: string, pluginRoot: string): void {
  const runtimeRoot = join(pluginRoot, "dist")
  resetGeneratedDir(runtimeRoot, pluginRoot)
  if (!existsSync(join(projectRoot, CODEX_LSP_ENTRYPOINT))) return

  for (const relativeDir of CODEX_RUNTIME_DIRS) {
    const source = join(projectRoot, relativeDir)
    if (!existsSync(source)) continue
    cpSync(source, join(pluginRoot, relativeDir), { recursive: true })
  }
}

function renderAgentToml(agent: CodexAgentSpec): string {
  const comments = [
    "# Deepwork profile default; explicit user configuration and the available catalog decide runtime model selection.",
  ]
  return [
    "# Generated by Deepwork. Do not edit by hand.",
    ...comments,
    `name = ${tomlString(agent.name)}`,
    `description = ${tomlString(agent.description)}`,
    `nickname_candidates = [${[agent.name, agent.sourceName].map(tomlString).join(", ")}]`,
    `model = ${tomlString(agent.model)}`,
    `model_reasoning_effort = ${tomlString(agent.reasoningEffort)}`,
    `developer_instructions = ${tomlString(agent.developerInstructions)}`,
    "",
  ].join("\n")
}

function renderOrderedOracleProfiles(agents: readonly CodexAgentSpec[]): string {
  const tierRank = { low: 0, normal: 1, high: 2, max: 3 } as const
  const slots = new Map<number, { slot: string; tiers: Set<string> }>()

  for (const agent of agents) {
    const identity = parseReviewAgentName(agent.sourceName)
    if (!identity || identity.role !== "oracle") continue
    const existing = slots.get(identity.ordinal)
    if (existing) {
      existing.tiers.add(identity.logicalTier)
      continue
    }
    slots.set(identity.ordinal, { slot: identity.canonicalSlot, tiers: new Set([identity.logicalTier]) })
  }

  if (slots.size === 0) return "- No Oracle profiles are currently generated."

  return [...slots.entries()]
    .sort(([leftOrdinal], [rightOrdinal]) => leftOrdinal - rightOrdinal)
    .map(([ordinal, value]) => {
      const tiers = [...value.tiers]
        .sort((left, right) => tierRank[left as keyof typeof tierRank] - tierRank[right as keyof typeof tierRank])
        .map((tier) => `\`${tier}\``)
        .join(", ")
      return `- Slot ${ordinal}: \`${CODEX_AGENT_PREFIX}-${value.slot}\` (logical tiers: ${tiers})`
    })
    .join("\n")
}

export function renderPlanningLogicalTierProfiles(agents: readonly CodexAgentSpec[]): string {
  const lines = PLANNING_AGENT_NAMES
    .flatMap((role) => {
      const profiles = agents
        .flatMap((agent) => {
          const identity = parsePlanningAgentName(agent.sourceName)
          return identity?.role === role ? [{ agent, logicalTier: identity.logicalTier }] : []
        })
        .sort((left, right) =>
          LOGICAL_TIER_ORDER.indexOf(left.logicalTier) - LOGICAL_TIER_ORDER.indexOf(right.logicalTier))
        .map(({ agent }) => `\`${agent.name}\``)
      return profiles.length > 0 ? [`- \`${role}\`: ${profiles.join(", ")}`] : []
    })
  return lines.length > 0
    ? lines.join("\n")
    : "- No planning logical-tier profiles are generated in this bundle."
}

function renderCodexGenericDelegationEnvelope(): string {
  return [
    "`GOAL:` Describe the permitted role, bounded outcome, and material scope/ownership constraints.",
    "`STOP WHEN:` Describe the observable completion condition and relevant non-goals.",
    "`EVIDENCE:` Describe useful completion evidence; the worker may find corresponding resources within scope.",
  ].join("\n")
}

function renderCodexDispatchCompatibility(): string {
  return `### Callable Dispatch Contract

The current callable dispatch-tool schema is the only authority. Examples are not feature proof; omit hidden fields.

Compatibility routing never relaxes role delegation permission, target allowlists, or workflow ownership. For generic dispatch without a role prompt, include the child reporting defaults in the assignment. Only call \`create_goal\` when a user, system, or developer instruction explicitly requests runtime goal creation. Ordinary workflow, planning, delegation, or a \`GOAL:\` line does not qualify.

Use the first permitted route in this order:

1. **Exact profile** — use \`agent_type\`, \`agent_path\`, or \`agent_nickname\` only when the current callable schema explicitly guarantees it selects a generated \`${CODEX_AGENT_PREFIX}-*\` profile.
2. **Direct composition** — use only when the current callable schema exposes every model field required by the role, the schema-exact \`reasoning\` or \`reasoning_effort\` field when the role requires reasoning, the role's full system/developer instructions, and all required skills. Report this route as composition, not exact-profile selection.
3. **V1/V2 generic or flat dispatch** — state the permitted role, bounded goal, and material constraints clearly; the brief prompts below are optional guidance. The child keeps its default or inherited runtime model unless the callable schema exposes and receives a valid explicit override.
4. **Local execution** — resolvable non-product routine work may run directly without entering dispatch routing. Otherwise use this fallback when no callable native dispatch tool is available. When delegation is not permitted, preserve the role contract and its workflow owner rather than routing around that restriction.

For generic or flat dispatch, clear prose is sufficient. These labels are illustrative, not required protocol fields or report sections:

${renderCodexGenericDelegationEnvelope()}

Workers may discover relevant resources within the communicated scope; do not require exhaustive file lists, per-item revision/hash/receipt locks, or fixed report fields. Discovery does not expand permissions or bypass material ownership, irreversible-operation, or protocol/integrity identity boundaries. Workers run lightweight local checks for substantive changes and return outcomes, changes, local evidence/results, and material risks or unverified coverage in conversation, not workspace reports. The orchestrator owns integration and consolidated global/heavy verification, not full suites per small task; required safety, release, pre-commit, and user checks remain binding. A generic brief does not load a profile, select a model, attach a skill, or enable a missing feature.

When the planning logical-tier selector chooses the unsuffixed normal profile and the callable schema proves exact-profile selection is available, the V1 example is \`multi_agent_v1.spawn_agent(agent_type="dw-plan-critic", message="Read <plan path>. Review it against <relevant user decisions and constraints>. Return blockers with supporting evidence.")\`. V1 may send \`model\` only when the current callable schema exposes \`model\`. V1 may send exactly the schema-named \`reasoning\` or \`reasoning_effort\` field only when that exact field is exposed. If either field is hidden, omit it; never send both reasoning spellings. V1 may add \`fork_context\` only when the callable V1 schema exposes it and an explicit inheritance decision requires it.

V2-style flat dispatch uses \`spawn_agent\` to create, \`wait_agent\` to await, \`followup_task\` to continue, and \`interrupt_agent\` to stop. Use each flat tool only when it is present in the current callable schema and pass only parameters exposed by that tool's schema. No stable \`multi_agent_v2\` namespace is guaranteed. V2-style flat tools never receive \`fork_context\`. Never synthesize a namespace, copy parameters between tools, or add hidden parameters.

Only when the callable schema exposes \`fork_turns\` may the agent use \`fork_turns: none\` to request no context. If \`fork_turns\` is hidden, omit it. Other \`fork_turns\` values are only for explicit branch exploration.

\`task_name\` is an identity, not a profile selector. Do not pass \`${CODEX_AGENT_PREFIX}-*.toml\` as a prompt, item, or skill attachment: generated TOML files are installation artifacts, not runtime skills.`
}

function renderCodexRuntimeCompatibility(): string {
  return `## Runtime Controls

${renderCodexDispatchCompatibility()}

### Generated profile references

- \`[@${CODEX_AGENT_PREFIX}-*](subagent://${CODEX_AGENT_PREFIX}-*)\` is a profile reference, not a spawn.
- Plan review normal-profile example, only when chosen by the planning selector and proven callable: \`[@${CODEX_AGENT_PREFIX}-plan-critic](subagent://${CODEX_AGENT_PREFIX}-plan-critic)\`.
- Primary-model or primary-lane implementation self-review: \`[@${CODEX_AGENT_PREFIX}-reviewer](subagent://${CODEX_AGENT_PREFIX}-reviewer)\`.
- External-model implementation cross-check starts with \`[@${CODEX_AGENT_PREFIX}-oracle](subagent://${CODEX_AGENT_PREFIX}-oracle)\`; use \`[@${CODEX_AGENT_PREFIX}-oracle-2nd](subagent://${CODEX_AGENT_PREFIX}-oracle-2nd)\` through later configured slots only when explicit additional independent evidence is needed.
- Use Reviewer and Oracle profiles only for software implementation acceptance or focused code-quality verification after an implementation diff exists; never use them for research, ideation, architecture design, root-cause debugging, general-answer validation, or routine confidence.
- If an exact profile returns \`unknown agent_type\`, continue with Direct composition, then V1/V2 generic or flat dispatch, then Local execution.`
}

function renderWorkflowSkill(config: OcmmConfig, agents: readonly CodexAgentSpec[]): string {
  const agentRows = agents
    .map((agent) => `| ${agent.name} | ${agent.reasoningEffort} | ${agent.sourceName} |`)
    .join("\n")
  const orderedOracleProfiles = renderOrderedOracleProfiles(agents)
  const planningLogicalTierProfiles = renderPlanningLogicalTierProfiles(agents)
  return `---
name: ${CODEX_WORKFLOW_SKILL_NAME}
description: "Use for a software engineering task in Codex that needs the Deepwork development workflow. Standalone research, writing and general planning use their domain skills directly."
---

# Deepwork

This is the Codex adapter skill for deepwork. Use it to apply Deepwork's autonomous workflow semantics inside Codex while leaving the OpenCode plugin untouched.

## Runtime Mapping

- Use Codex \`update_plan\` for TodoWrite-style planning.
- Use the current callable Codex subagent-dispatch tool when delegation is useful and available. Match its actual schema: prefer exact profile selection, then complete model-plus-role composition, then generic/flat dispatch with a self-contained role-and-skills message.
- Use Codex MCP tools exposed by this plugin for docs/search/context where available.
- Use Codex \`apply_patch\` for manual edits; use shell commands for read-only inspection and project verification.
- Use generated \`${CODEX_AGENT_PREFIX}-*\` agent TOML files from this plugin bundle's \`agents/\` directory as installable profiles when you want Deepwork role prompts as Codex agents. Resolve the directory relative to the installed plugin root, not a source checkout path.

## Workflow

Configured workflow: \`${config.workflow}\`

1. Classify the request into quick, normal-task, coding, complex, deep, research, frontend, hard-reasoning, creative, or documenting.
2. Select the matching Deepwork role or generated \`${CODEX_AGENT_PREFIX}-*\` Codex agent.
3. Load development workflow skills only for the matching software engineering phase. For non-development work, use relevant domain skills and native parallel tools without loading the development skills.
4. Verify using repository commands relevant to the changed surface; workers provide lightweight local evidence, and the orchestrator coordinates integration/global checks before reporting completion.

Define the ideal end state, dependencies, interfaces, risks, and useful acceptance evidence. Plans guide execution rather than prescribe a fixed script: each wave has a goal, and actual results may change the order or equivalent implementation. Deep and workers may make minimal evidence-based decisions that preserve the approved goal, constraints, permissions, and final acceptance. Carry forward only current requirements, design constraints, dependencies, unresolved authorization boundaries, material risks, unverified coverage, and acceptance evidence, not a decision or assumption history. Escalate user-visible scope or acceptance changes, security/data/API/permission/irreversible risks, or decisions supported only by guesses.

Documents, code and comments, tests, and commit messages describe only final effective requirements, design, and behavior. Do not retain development narratives, decision histories, assumption rationale/cost records, intermediate changes, rejected alternatives, or decision counterexamples; trace history through the Git commit tree. Only documents with a strictly chronological purpose, such as roadmaps and changelogs, record changes over time. Current constraints, unresolved authorization, risks, actual defects, unverified coverage, and required license, attribution, and source identity remain part of the effective contract.

\`docs/superpowers/specs/\` and \`docs/superpowers/plans/\` are reserved for final product requirements to be delivered. Each spec or plan describes one final deliverable. Represent changed requirements with separate plans, not an accumulated decision history. Other tasks use conversation-level coordination or a task-owned temporary plan, never these directories; complexity does not change that boundary.

Tests protect valid requirements, functional behavior, and external interfaces against regressions. Do not add string, regex, snapshot, or parsed-content locks for documentation, commit messages, package information, or error/log wording that does not affect functionality or a system boundary. Verify executable configuration, protocol fields, resource delivery, and safety boundaries through behavior. Use synthetic payloads for text transport and conversion, and semantic review for real policy wording. Deliverables require correct functionality, interfaces, and usability, not universal text/hash locks; hashes/checksums are only for explicitly necessary integrity, provenance/security, or protocol identity. Update corresponding tests when requirements change. Delete tests dedicated to a removed requirement, subsystem, tool, helper, or module; never replace them with assertions of absence or rejected alternatives. Negative tests for valid safety, protocol, and input-handling requirements remain appropriate.

Source-to-generated artifact synchronization is a delivery check, not proof of policy correctness. Use the generation command and required generated-diff gates without weakening release checks; do not lock full policy documents or their parsed wording in tests.

For multi-task or parallel work, consolidate necessary global/heavy checks at task completion or important phase boundaries, not per small task. Workers hand off changes, lightweight local evidence/results for substantive modifications, and material risks or unverified coverage. The orchestrator owns integration and global verification.

Reuse passing evidence when it still covers the current claim and no change materially affects tested behavior or interfaces. Unchanged code needs no rerun absent a relevant change; dependency/environment changes during long tasks and unrelated parallel code edits don't automatically invalidate evidence. Assess concrete relevance, rerun only affected or missing checks, and report uncovered risks. Never classify behavior/interface-affecting changes as unrelated or treat failed/stale evidence as a pass. Safety/data/API/permission boundaries, required release checks, repository pre-commit typecheck/test/build gates, and explicit user verification remain binding.

Completion means complete functionality, clear usable interfaces, meaningful regression coverage, and evidence from the real surface. Task status labels are informational; acknowledgements alone are not evidence. An optional or redundant child does not block a result already proven through the actual interface. Use stricter process only when the user explicitly requires it or a concrete high-risk boundary needs it, limited to that risk.

Git commits are the compatibility boundary. Uncommitted intermediate behavior may be changed incompatibly to satisfy final requirements without transition shims or tests preserving it. An uncommitted edit to an existing component does not erase its committed contracts; API, security, data, permission, and irreversible-operation changes still require their applicable authorization. This policy does not authorize Git writes. Git writes require user authorization for the specific action. A request that necessarily includes that action is sufficient without asking twice. Implement/fix does not authorize commit; commit does not authorize push, tag, rebase, or release. Do not expand authorization or separately commit specs/plans by default.

${getDelegationHandoff()}

${renderCodexRuntimeCompatibility()}

## Generated Agents

| Codex agent | Profile effort | Deepwork source |
|---|---|---|
${agentRows}

Generated profile defaults are installation metadata, not mandatory choices. Actual delegation must preserve explicit user configuration and select overrides only from the currently available model catalog.

## Runtime Model Selection

For an exact profile, omit \`model\` and \`reasoning_effort\` by default so Codex can apply the selected \`${CODEX_AGENT_PREFIX}-*\` profile. For direct composition, select the tier model below only when the current tool exposes \`model\`, preserve the profile's existing reasoning effort as the baseline, and load the selected role's developer instructions and required skills. For generic/flat dispatch with no model field, do not invent an override: the child inherits its native/default model while the role and skills are carried in \`message\`. An explicit user-selected model always wins.

### Runtime model upgrades (only when directly selectable)

Apply this section only when the current dispatch surface exposes a \`model\` field or an exact profile route that also accepts a model override. An explicit user-selected model always wins. Determine availability from the current callable surface or active model catalog; model names in examples are references only and never prove availability. When no suitable model in a lane is available, omit the override and preserve the generated profile's existing model and reasoning behavior unchanged.

| Role lane | Selection principle | Reasoning effort | Roles |
|---|---|---|---|
| Flagship | Best available primary reasoning model in the user's catalog | \`xhigh\` minimum for planning, deep implementation, hard reasoning, architecture, algorithmic, security, or high-risk work; use native \`max\` only when the selected model exposes it. \`high\` remains acceptable for coordination, implementation, or clarification roles below that threshold. | ${CODEX_AGENT_PREFIX}-orchestrator, ${CODEX_AGENT_PREFIX}-planner, ${CODEX_AGENT_PREFIX}-builder, ${CODEX_AGENT_PREFIX}-clarifier, ${CODEX_AGENT_PREFIX}-deep, ${CODEX_AGENT_PREFIX}-hard-reasoning |
| Primary self-review | Same primary reasoning lane as flagship work, selected from available models; Reviewer has logical tiers only and no ordinal slots | \`xhigh\` minimum; use native \`max\` when explicitly supported for complex, cross-module, security, performance, high-risk, or final-gate review | ${CODEX_AGENT_PREFIX}-reviewer |
| External Oracle cross-check | Oracle slots are external-model priority, not capability ranking (\`${CODEX_AGENT_PREFIX}-oracle\`, then \`${CODEX_AGENT_PREFIX}-oracle-2nd\` through configured later slots) | Preserve the generated review floor and native \`max\` when explicitly selected and supported | ${CODEX_AGENT_PREFIX}-oracle*, ${CODEX_AGENT_PREFIX}-oracle-2nd*, ${CODEX_AGENT_PREFIX}-oracle-3rd*... |
| Plan review | Same primary reasoning lane when directly configurable | Every normal or suffixed profile has an xhigh minimum (the xhigh-equivalent floor); local \`max\` only by explicit local configuration | ${CODEX_AGENT_PREFIX}-plan-critic* |
| Mid | Best available mid-tier model; if none exists, use the primary reasoning model at a lower effort | Preserve the profile baseline unless task complexity requires more | ${CODEX_AGENT_PREFIX}-complex, ${CODEX_AGENT_PREFIX}-normal-task, ${CODEX_AGENT_PREFIX}-coding, ${CODEX_AGENT_PREFIX}-research, ${CODEX_AGENT_PREFIX}-frontend, ${CODEX_AGENT_PREFIX}-creative, ${CODEX_AGENT_PREFIX}-documenting, ${CODEX_AGENT_PREFIX}-media-reader, ${CODEX_AGENT_PREFIX}-doc-search |
| Mini | Best available lightweight model for mechanical, search, or fast lookup work | \`high\` for accuracy unless the user explicitly configures otherwise | ${CODEX_AGENT_PREFIX}-quick, ${CODEX_AGENT_PREFIX}-code-search, ${CODEX_AGENT_PREFIX}-explore |

When a newer family is explicitly available, select a demonstrably better model in the same capability lane instead of pinning an example name. Keep the role's high/xhigh/max complexity rule, never override an explicit user model, and fall back to the generated profile default when availability or capability evidence is absent.

Reviewer and Oracle routes preserve their generated review-effort floor. Use native \`max\` only when the selected model's cataloged controls support it.

Every \`${CODEX_AGENT_PREFIX}-plan-critic*\` profile uses an \`xhigh\`-equivalent minimum; raise it only through explicit local configuration.

### Ordered Oracle profiles in this bundle

${orderedOracleProfiles}

Slot ordering is always by Oracle ordinal (\`oracle\`, \`oracle-2nd\`, \`oracle-3rd\`, ...). Logical tier choice never reorders slots.

### Planning logical-tier profiles in this bundle

${planningLogicalTierProfiles}

This inventory describes generated installation output only. The current callable dispatch-tool schema is the final authority for profile availability; generated files and configuration examples are not proof that a profile can be called.

For base generated role \`${CODEX_AGENT_PREFIX}-R\` (\`${CODEX_AGENT_PREFIX}-planner\` or \`${CODEX_AGENT_PREFIX}-plan-critic\`), choose the first actually available candidate:

- An explicit user cost/latency request tries \`${CODEX_AGENT_PREFIX}-R-low\`, then \`${CODEX_AGENT_PREFIX}-R\`; select low only for that explicit cost/latency request.
- Small or clear work without that request uses the unsuffixed \`${CODEX_AGENT_PREFIX}-R\` normal profile.
- Complex, cross-module, or coordination-heavy work tries \`${CODEX_AGENT_PREFIX}-R-high\`, then unsuffixed normal.
- High-risk security, performance, data-loss, release-safety, runtime-safety, or critical-migration work tries \`${CODEX_AGENT_PREFIX}-R-max\`, then high, then unsuffixed normal.

Never invent or synthesize a missing profile. The tier changes only the configured model route, never the role, prompt, mode, permissions, or review responsibilities. \`${CODEX_AGENT_PREFIX}-plan-critic-low\` may select a lower-cost or lower-latency model, but it retains the xhigh-equivalent effort floor. Every \`${CODEX_AGENT_PREFIX}-plan-critic*\` suffix has the same minimum.

### Ordered Oracle review

- Reviewer is primary-model or primary-lane self-review; Oracle profiles are external-model implementation cross-checks. Explicit user model configuration may remove model heterogeneity.
- Reviewer and Oracle profiles are only for software implementation acceptance or focused code-quality verification after an implementation diff exists, never research, ideation, architecture design, root-cause debugging, general-answer validation, or routine confidence.
- Oracle priority is ordered by slot: \`${CODEX_AGENT_PREFIX}-oracle\`, then \`${CODEX_AGENT_PREFIX}-oracle-2nd\` through later configured slots.
- Oracle slots are model priority, not capability ranking.
- The unsuffixed profile is logical \`normal\`; configured \`-low\`, \`-high\`, and \`-max\` profiles select task rigor independently of slot priority.
- When an external cross-check is useful or explicitly required, select the first available Oracle normal profile; complexity alone does not require dispatch.
- When a focused review needs greater rigor, choose configured \`high\`, falling back to unsuffixed \`normal\`; select Reviewer and Oracle only for their distinct evidentiary value.
- A review addressing concrete security, performance, data-loss, release, or runtime-safety risk selects configured \`max\`, otherwise configured \`high\`, otherwise unsuffixed \`normal\`.
- Logical \`low\` is selected only by an explicit user/workflow cost-or-latency request and still receives the review-effort floor.
- Additional Oracle passes select later configured slots in order only when additional independent evidence is explicitly needed.
- Configuring multiple Oracle profiles does not fan-out automatically.
- Reviewer has logical tier variants only and has no ordinal profiles.

### Tier assignments

| Tier | Agents | Model | Effort |
|---|---|---|---|
| Flagship | ${CODEX_AGENT_PREFIX}-orchestrator, ${CODEX_AGENT_PREFIX}-planner, ${CODEX_AGENT_PREFIX}-builder, ${CODEX_AGENT_PREFIX}-clarifier, ${CODEX_AGENT_PREFIX}-deep, ${CODEX_AGENT_PREFIX}-hard-reasoning | Primary reasoning model from the user's available catalog | xhigh minimum for planner/deep/hard-reasoning; native max only when supported for maximum-reasoning work; high for coordination, implementation, or clarification roles below that threshold |
| Primary self-review | ${CODEX_AGENT_PREFIX}-reviewer | Primary reasoning lane | Preserve the generated review floor; use native max when supported for complex or high-risk review |
| External Oracle cross-check | ${CODEX_AGENT_PREFIX}-oracle, ${CODEX_AGENT_PREFIX}-oracle-2nd, later configured Oracle slots | Ordered by Oracle slot ordinal; tier choice does not reorder slots | Preserve the generated review floor; use native max when supported for complex or high-risk verification |
| Plan review | ${CODEX_AGENT_PREFIX}-plan-critic* | Primary reasoning lane | xhigh-equivalent minimum for normal and every suffix unless local config raises it |
| Mid | ${CODEX_AGENT_PREFIX}-complex, ${CODEX_AGENT_PREFIX}-normal-task, ${CODEX_AGENT_PREFIX}-coding, ${CODEX_AGENT_PREFIX}-research, ${CODEX_AGENT_PREFIX}-frontend, ${CODEX_AGENT_PREFIX}-creative, ${CODEX_AGENT_PREFIX}-documenting, ${CODEX_AGENT_PREFIX}-media-reader, ${CODEX_AGENT_PREFIX}-doc-search | Available mid-tier model, else primary reasoning model at lower effort | max or high by task shape |
| Mini | ${CODEX_AGENT_PREFIX}-quick, ${CODEX_AGENT_PREFIX}-code-search, ${CODEX_AGENT_PREFIX}-explore | Available lightweight model | high |

### Model tier definitions

- **Flagship**: the most capable primary reasoning model available to the user.
- **Mid-tier**: a lighter-but-capable configured model. If no mid-tier lane is available, use the primary reasoning lane at \`high\` effort instead.
- **Mini**: the smallest/cheapest model available for fast mechanical or lookup tasks.

### Review dispatch guardrail

Oracle and Reviewer profiles are selectable options, not automatic fan-out or default delivery authorities. Choose only reviews that resolve a concrete uncertainty or meet an explicit user requirement, rather than attaching reviews to every task or wave.

Complex implementation of product business logic or behavior defaults to orchestrator-owned \`${CODEX_AGENT_PREFIX}-planner\` → \`${CODEX_AGENT_PREFIX}-plan-critic\` → implementation. Skip planning or criticism for that work only for a limited, simple, low-risk, clearly bounded change or when the user explicitly requests the skip; state the applicable exception in conversation. Clear requirements or model capability do not exempt complex product implementation. Non-product routine operations, docs, maintenance, and release preparation use direct execution when resolvable, otherwise a material question or useful \`${CODEX_AGENT_PREFIX}-complex\`/specialist delegation, not automatic or repeated planner/critic/review cycles. Explicit process requirements and concrete major safety verification remain binding; authorization, API contracts, and data guarantees are unchanged.

Keep short-lived state and agent reports in conversation; synchronize useful results at delivery or major phase boundaries, not every checklist update. Do not materialize coordination, review conclusions, or evidence as workspace files unless explicitly requested as deliverables. Temporary, debug, disposable, or retired artifacts need no repeated stability/hash comparisons or completion writes before deleting their disposable resource checklist/journal. Do not introduce repository debug journals or extra ledgers. Cleanup still requires exact task ownership, safe resolved paths, PID plus start identity, and preservation of user edits.

${CODEX_AGENT_PREFIX}-plan-critic* provides blocker-focused plan review through the Plan review lane at an \`xhigh\`-equivalent minimum for every suffix. Resolve substantive blockers through correction, concrete evidence rebuttal, or escalation before implementation; non-blocking suggestions do not delay it. No fixed verdict format, receipt, workflow hash, unlimited loop, or routine edit re-review is required.

When review is needed, provide the goal, acceptance criteria, current diff or range plus new files, verification evidence, and global constraints in a useful form without prescribed labels or order. Rerun only the affected review when its inputs change substantively; do not repeat unchanged reviews. Do not invent workflow hashes, artifact identities, stamps, or digest receipts; preserve existing Git commit SHAs and explicitly required external integrity/release protocols. Review supports judgment, not unconditional approval as a default completion gate.

Reviewer and Oracle routes preserve their generated review-effort floor. Request \`max\` only when the selected model and catalog expose a maximum-effort control.

### Example names

Concrete model names in docs, tests, or generated profile comments are examples and compatibility references only. Select from the user's currently available model catalog and explicit local configuration; never require a specific example name or provider channel.
`
}

function codexAgentInstructions(args: {
  sourceName: string
  prompt: string
  workflow: OcmmConfig["workflow"]
  preferredChain: readonly string[]
  skillBriefs: string
}): string {
  return [
    `You are the deepwork Codex adapter for Deepwork agent "${args.sourceName}".`,
    `Deepwork workflow: ${args.workflow}.`,
    "Model defaults come from the generated profile. Runtime model selection must preserve explicit user configuration and use only models available in the current catalog.",
    "",
    "Codex tool compatibility:",
    "- Use update_plan for TodoWrite-style planning.",
    "- Use the current callable Codex subagent-dispatch tool when available; make delegated tasks self-contained and follow its actual parameter schema.",
    "- Use apply_patch for manual code edits.",
    "- Use shell commands for inspection and verification, preferring rg for text search.",
    "- Treat AGENTS.md as native Codex project guidance.",
    "- The model and reasoning_effort in your profile are defaults. The main agent may override them only when its current dispatch tool exposes those parameters.",
    "",
    "## Discovery Brief",
    "",
    args.skillBriefs.replaceAll("`brainstorming`", "`deepwork-brainstorming`"),
    "",
    "Original Deepwork prompt:",
    args.prompt,
    "",
    "## Subagent Dispatch Compatibility (HARD-GATE)",
    renderCodexDispatchCompatibility(),
    "Implementation review semantics:",
    "- Reviewer is primary-model or primary-lane self-review; Oracle profiles are external-model cross-checks. Explicit user model configuration may remove heterogeneity.",
    "- Use Reviewer and Oracle profiles only for software implementation acceptance or focused code-quality verification after an implementation diff exists; never for research, ideation, architecture design, root-cause debugging, general-answer validation, or routine confidence.",
    "- Oracle slots are model priority, not capability ranking: dw-oracle, then dw-oracle-2nd through configured later slots.",
    "- Unsuffixed profile is logical normal; -low/-high/-max tiers choose rigor independent of slot priority.",
    "- Implementation review is selected for a concrete uncertainty or explicit user requirement, not automatically for complexity or each task/wave. The planner → plan-critic default applies to complex product business-logic or behavior implementation, not routine non-product operations/docs/maintenance/release preparation; explicit process requirements and concrete major safety verification remain binding.",
    "- When useful, an external cross-check selects first available Oracle normal; greater review rigor selects high then normal. Use Reviewer plus Oracle only for distinct evidentiary value.",
    "- A review of concrete security/performance/data-loss/release/runtime-safety risk selects max then high then normal.",
    "- Provide the goal, acceptance criteria, current diff/range plus new files, verification evidence, and global constraints without fixed labels, receipts, or workflow hashes. Rerun affected reviews only after substantive input changes; review informs judgment rather than granting default delivery permission.",
    "- Logical low is only for explicit cost/latency requests and still receives the review floor.",
    "- Additional Oracle passes use later configured slots in order only when additional independent evidence is explicitly needed.",
    "- Configuring multiple Oracle profiles does not fan-out automatically.",
    "- Reviewer has logical tiers only and no ordinal profiles.",
    "When a model override is directly supported, preserve an explicit user model and select only from the user's current available catalog. Preserve every generated review-effort floor; never lower an xhigh or native-max profile baseline. If no suitable model is available in a lane, keep the profile default; if a newer cataloged model is demonstrably better in the same lane, it may replace an example preference without changing the role contract.",
  ].join("\n")
}

function selectCodexModel(
  requirement: ModelRequirement | null,
  config: OcmmConfig,
  opts?: { role?: string; source?: string },
): { entry?: FallbackEntry; variant?: Variant } {
  // Codex subscription defaults: built-in roles (agent-default /
  // category-default sources) use the offline 6/6.1 table. Explicit user
  // configuration keeps its own chain; no migration is applied to it.
  if (opts?.role && opts.source !== "user-config") {
    const subscriptionDefault = CODEX_DEFAULT_MODEL_BY_ROLE.get(opts.role)
    if (subscriptionDefault) {
      // Prefer the chain entry with the same model when it carries an
      // explicit reasoningEffort; otherwise the table's variant is the
      // role's Codex default effort.
      const chainEntry = requirement?.fallbackChain.find((entry) => entry.model === subscriptionDefault.model)
      const entry: FallbackEntry = chainEntry?.reasoningEffort !== undefined
        ? chainEntry
        : { providers: ["codex"], model: subscriptionDefault.model }
      return {
        entry,
        variant: subscriptionDefault.variant,
      }
    }
  }
  const chain = requirement?.fallbackChain ?? []
  const selected = chain.find(isCodexCompatibleEntry)
    ?? chain.find((entry) => classifyModelFamily({ modelID: entry.model, providerID: entry.providers[0] }) === "gpt")
    ?? chain.find((entry) => classifyModelFamily({ modelID: entry.model, providerID: entry.providers[0] }) === "codex")
  const fallback = selected ?? (config.systemDefaultModel ? { providers: ["codex"], model: config.systemDefaultModel } : undefined)
  return {
    ...(fallback ? { entry: fallback } : {}),
    ...(fallback?.variant ?? requirement?.variant ? { variant: (fallback?.variant ?? requirement?.variant) as Variant } : {}),
  }
}

function isCodexCompatibleEntry(entry: FallbackEntry): boolean {
  if (entry.providers.some((provider) => CODEX_COMPATIBLE_PROVIDERS.has(provider))) return true
  const family = classifyModelFamily({ providerID: entry.providers[0], modelID: entry.model })
  return family === "gpt" || family === "codex"
}

function codexReasoningEffort(args: {
  sourceName: string
  entry?: FallbackEntry
  model: string
  variant?: Variant
}): string {
  const direct = args.entry?.reasoningEffort
  // New Luna assignments keep the table/config's low/medium rung without
  // weakening the older GPT floor or the review floors applied below.
  const effort = direct === "minimal" && (isGpt61OrLaterSolModel(args.model) || isGpt6AstraModel(args.model))
    ? "low"
    : direct ?? (args.variant
    ? translateVariant("codex", args.variant, {
      modelID: args.model,
      respectExplicit: isGpt6LunaModel(args.model) && (args.variant === "low" || args.variant === "medium"),
    }).reasoningEffort
    : undefined)
  const normalized = effort && CODEX_REASONING_EFFORTS.has(effort)
      ? effort
      : "high"
  const family = classifyModelFamily({
    providerID: args.entry?.providers[0],
    modelID: args.model,
  })
  const isGptCodex = family === "gpt" || family === "codex"
  const gated = isGptCodex && normalized === "max" && !supportsNativeGptMaxReasoning(args.model)
    ? "xhigh"
    : normalized
  const planningIdentity = parsePlanningAgentName(args.sourceName)
  if (planningIdentity?.role === "plan-critic") {
    return gated === "xhigh" || gated === "max" ? gated : "xhigh"
  }
  const protectedReview = parseReviewAgentName(args.sourceName) !== null
  if (protectedReview && isGptCodex) {
    return gated === "xhigh" || gated === "max" ? gated : "xhigh"
  }
  return gated
}

function formatFallbackEntry(entry: FallbackEntry): string {
  const provider = entry.providers[0] ?? ""
  return provider ? `${provider}/${entry.model}` : entry.model
}

function copySkillDirectory(source: string, target: string): void {
  requireRealSkillSourceDirectory(source)
  rmSync(target, { recursive: true, force: true })
  const applyRuntimeFilter = hasCodexRuntimeFilterSignature(source)
  cpSync(source, target, {
    recursive: true,
    filter: (path) => {
      const stats = lstatSync(path)
      if (stats.isSymbolicLink()) return false
      return !applyRuntimeFilter || !isCodexRuntimeExcludedPath(source, path)
    },
  })
  normalizeCopiedSkillText(target)
}

function requireRealSkillSourceDirectory(source: string): void {
  let stats: Stats
  try {
    stats = lstatSync(source)
  } catch (error) {
    throw new Error(`Codex skill source is missing or inaccessible: ${source}`, { cause: error })
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`Codex skill source must be a real directory, not a symbolic link or junction: ${source}`)
  }
  if (!stats.isDirectory()) {
    throw new Error(`Codex skill source must be a real directory: ${source}`)
  }
}

export function normalizeCopiedSkillText(root: string): void {
  for (const path of listRegularFiles(root)) {
    const filename = basename(path)
    if (!CODEX_SKILL_TEXT_FILENAMES.has(filename) && !CODEX_SKILL_TEXT_EXTENSIONS.has(extname(filename).toLowerCase())) {
      continue
    }
    const original = readFileSync(path, "utf8")
    const normalized = original.replace(/\r\n?/g, "\n")
    if (normalized !== original) writeFileSync(path, normalized, "utf8")
  }
}

function hasCodexRuntimeFilterSignature(skillDir: string): boolean {
  const npmignorePath = join(skillDir, ".npmignore")

  let text: string
  try {
    const stats = lstatSync(npmignorePath)
    if (stats.isSymbolicLink() || !stats.isFile()) return false
    text = readFileSync(npmignorePath, "utf8")
  } catch {
    return false
  }
  const rules = new Set(
    text
      .split(/\r?\n/)
      .map(normalizeNpmIgnoreRule)
      .filter((rule): rule is string => rule !== ""),
  )
  return CODEX_RUNTIME_NPMIGNORE_SIGNATURE.every((marker) => rules.has(marker))
}

function normalizeNpmIgnoreRule(line: string): string {
  const normalized = line.trim().replaceAll("\\", "/")
  if (!normalized || normalized.startsWith("#")) return ""
  return normalized.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "")
}

function isCodexRuntimeExcludedPath(skillDir: string, path: string): boolean {
  const relativePath = relative(skillDir, path).replaceAll("\\", "/")
  if (!relativePath) return false

  const normalizedPath = relativePath.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "")
  const parts = normalizedPath.split("/")
  if (parts.some((part) => CODEX_RUNTIME_CACHE_DIRS.has(part))) return true
  if ([".gitignore", ".npmignore", "pyrightconfig.json"].includes(normalizedPath)) return true
  if (normalizedPath === "scripts/tests" || normalizedPath.startsWith("scripts/tests/")) return true
  return normalizedPath.endsWith(".pyc") || normalizedPath.endsWith(".pyo") || normalizedPath.endsWith(".pyd")
}

export function normalizeSkillForCodex(skillDir: string, name?: string): void {
  const skillPath = join(skillDir, "SKILL.md")
  requireRealSkillDocument(skillPath)
  let text = readFileSync(skillPath, "utf8")
  text = text.replace(/^(?:\s*<!--[\s\S]*?-->\s*)+(?=---\s*\r?\n)/, "")
  if (name) text = text.replace(/^name:\s*.+$/m, `name: ${name}`)
  if (!text.includes("## Codex Compatibility")) {
    text = `${text.trimEnd()}\n\n## Codex Compatibility\n\n- When this skill mentions TodoWrite, use Codex \`update_plan\`.\n- When this skill mentions OpenCode \`task(...)\`, preserve its task contract and use the current callable Codex dispatch route.\n- When this skill mentions OpenCode-specific tool names, choose the nearest callable Codex tool with the same intent and preserve the workflow contract.\n`
  }
  if (!text.includes("### Callable Dispatch Contract")) {
    text = `${text.trimEnd()}\n\n${renderCodexDispatchCompatibility()}\n`
  }
  writeFileSync(
    skillPath,
    text,
    "utf8",
  )
  sanitizeSkillAgentMetadata(skillDir)
}

function requireRealSkillDocument(skillPath: string): void {
  let stats: Stats
  try {
    stats = lstatSync(skillPath)
  } catch (error) {
    throw new Error(`Codex skill document is missing or inaccessible: ${skillPath}`, { cause: error })
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`Codex skill document must be a real regular file, not a symbolic link or junction: ${skillPath}`)
  }
  if (!stats.isFile()) {
    throw new Error(`Codex skill document must be a real regular file: ${skillPath}`)
  }
}

function sanitizeSkillAgentMetadata(skillDir: string): void {
  const agentsDir = join(skillDir, "agents")
  if (!existsSync(agentsDir)) return
  for (const path of listRegularFiles(agentsDir)) {
    if (!/\.(ya?ml)$/i.test(path)) continue
    const original = readFileSync(path, "utf8")
    const sanitized = removeYamlBlock(original, "search_terms")
    if (sanitized !== original) writeFileSync(path, sanitized, "utf8")
  }
}

function listRegularFiles(root: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root)) {
    const path = join(root, entry)
    const stats = lstatSync(path)
    if (stats.isSymbolicLink()) continue
    if (stats.isDirectory()) out.push(...listRegularFiles(path))
    else if (stats.isFile()) out.push(path)
  }
  return out
}

function removeYamlBlock(text: string, key: string): string {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const match = line.match(/^(\s*)([A-Za-z0-9_-]+):\s*$/)
    if (!match || match[2] !== key) {
      out.push(line)
      continue
    }
    const indent = match[1].length
    i += 1
    while (i < lines.length) {
      const next = lines[i]
      if (next.trim() && leadingSpaces(next) <= indent) {
        i -= 1
        break
      }
      i += 1
    }
  }
  return out.join("\n")
}

function leadingSpaces(value: string): number {
  const match = value.match(/^ */)
  return match ? match[0].length : 0
}

function resetGeneratedDir(path: string, pluginRoot: string): void {
  const resolvedPath = resolve(path)
  const resolvedPluginRoot = resolve(pluginRoot)
  if (!resolvedPath.startsWith(`${resolvedPluginRoot}${sep}`)) {
    throw new Error(`refusing to remove path outside plugin root: ${resolvedPath}`)
  }
  rmSync(resolvedPath, { recursive: true, force: true })
  mkdirSync(resolvedPath, { recursive: true })
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(resolve(path, ".."), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8")
}

function readPackageVersion(projectRoot: string): string {
  const parsed = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as unknown
  if (isRecord(parsed) && typeof parsed.version === "string") return parsed.version
  return "0.0.0"
}

function tomlString(value: string): string {
  return JSON.stringify(value.replace(/\r\n/g, "\n"))
}
