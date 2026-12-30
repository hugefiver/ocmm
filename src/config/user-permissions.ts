import { BUILTIN_AGENTS } from "../data/agents.ts"
import { isPlainObject } from "./merge.ts"
import { migrationTarget } from "./review-agent-migration.ts"
import type { AgentEntry, OcmmConfig } from "./schema.ts"
import type { PermissionValue } from "./normalize.ts"

const EDIT_TOOLS = ["edit", "write", "patch", "multiedit", "apply_patch"]
const LEVEL = { allow: 0, ask: 1, deny: 2 } as const

type Rule = { name: string; action: PermissionValue; wildcard?: RegExp }

function rulesFor(field: unknown, tools: boolean): Rule[] {
  if (!isPlainObject(field)) return []
  // OpenCode uses the last matching rule, including for explicitly named tools.
  return Object.entries(field).reverse().flatMap(([name, value]) => {
    const action = tools ? (value === false ? "deny" : value === true ? "allow" : undefined) : value
    if (action !== "allow" && action !== "ask" && action !== "deny") return []
    const wildcard = /[*?]/.test(name)
      ? new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`)
      : undefined
    return [{ name, action, wildcard }]
  })
}

function applyLimits(entry: AgentEntry, tools: Rule[], permissions: Rule[]): void {
  const limits = [...tools, ...permissions].filter(rule => rule.action !== "allow")
  const hasDeny = limits.some(rule => rule.action === "deny")
  const flags = entry.tools ?? {}
  const actions = entry.permission ?? {}
  const keys = new Set([...Object.keys(flags), ...Object.keys(actions), ...limits.map(rule => rule.name)])
  // OpenCode checks all write tools against the same edit permission.
  if (limits.some(rule => EDIT_TOOLS.includes(rule.name))) keys.add("edit")

  // Resolve each user field in declaration order before comparing it to the project.
  function limitFor(name: string): PermissionValue {
    let result: PermissionValue = "allow"
    for (const rules of [tools, permissions]) {
      const match = rules.find(rule => rule.name === name || rule.wildcard?.test(name))
      if (match && LEVEL[match.action] > LEVEL[result]) result = match.action
    }
    return result
  }

  for (const key of keys) {
    if (!/[*?]/.test(key)) continue
    // A project wildcard could reopen a restricted name even if the literal patterns differ.
    if (flags[key] === true && !tools.some(rule => rule.name === key)) delete flags[key]
    if (!permissions.some(rule => rule.name === key) && (actions[key] === "allow" || (hasDeny && actions[key] === "ask"))) {
      delete actions[key]
    }
  }
  const editLimit = EDIT_TOOLS.filter(name => keys.has(name)).map(limitFor)
    .reduce<PermissionValue>((a, b) => LEVEL[a] >= LEVEL[b] ? a : b, "allow")
  for (const key of keys) {
    const limit = EDIT_TOOLS.includes(key) ? editLimit : limitFor(key)
    if (limit !== "allow") {
      actions[key] = limit === "deny" || flags[key] === false || actions[key] === "deny" ? "deny" : "ask"
      if (flags[key] === true) {
        if (actions[key] === "deny") flags[key] = false
        else delete flags[key]
      }
    } else if (flags[key] !== undefined) actions[key] ??= flags[key] ? "allow" : "deny"
  }
  // Place concrete decisions after the patterns they resolve, including restored profile rules.
  const patterns = Object.entries(actions).filter(([name]) => /[*?]/.test(name))
  entry.permission = { ...Object.fromEntries(patterns), ...actions }
}

/** Bound the final effective agent, after project overlays and alias resolution. */
export function keepUserPermissions(config: OcmmConfig, userAgents: unknown): void {
  if (!isPlainObject(userAgents)) return
  for (const [rawName, agent] of Object.entries(userAgents)) {
    if (!isPlainObject(agent)) continue
    const tools = rulesFor(agent.tools, true)
    const permissions = rulesFor(agent.permission, false)
    if (![...tools, ...permissions].some(rule => rule.action !== "allow")) continue
    const name = migrationTarget(rawName) ?? rawName
    const agents = config.agents ?? {}
    if (!Object.hasOwn(agents, name) && !BUILTIN_AGENTS.some(agent => agent.name === name)) continue
    const entry = agents[name] ?? {}
    applyLimits(entry, tools, permissions)
    agents[name] = entry
    config.agents = agents
  }
}
