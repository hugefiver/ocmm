import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createConfigHandler } from "./config.ts"
import { defaultConfig } from "../config/schema.ts"
import { BUILTIN_AGENTS } from "../data/agents.ts"
import { createEffectiveRouteRegistry } from "../routing/route-registry.ts"
import { loadAllPrompts } from "../intent/prompt-loader.ts"

loadAllPrompts(join(process.cwd(), "prompts"), "v1")

function makeHandler(config = defaultConfig(), skillsRoot?: string) {
  const routeRegistry = createEffectiveRouteRegistry()
  return {
    routeRegistry,
    handler: createConfigHandler({
      getConfig: () => config,
      routeRegistry,
      getFastMode: () => false,
      ...(skillsRoot ? { skillsRoot } : {}),
    }),
  }
}

test("registers built-in agents, permissions, and effective routes", async () => {
  const { handler, routeRegistry } = makeHandler()
  const target: { agent: Record<string, unknown>; default_agent?: string } = { agent: {} }
  await handler(target, undefined)
  for (const agent of BUILTIN_AGENTS) {
    const entry = target.agent[agent.name]
    assert.ok(entry && typeof entry === "object", `missing ${agent.name}`)
    assert.equal(typeof (entry as Record<string, unknown>).model, "string")
  }
  assert.equal(target.default_agent, "orchestrator")
  const orchestrator = target.agent.orchestrator as Record<string, unknown>
  assert.equal((orchestrator.permission as Record<string, unknown>).task, "allow")
  assert.equal(routeRegistry.snapshot().published, true)
  assert.ok(routeRegistry.snapshot().routes.has("orchestrator"))
})

test("publishes a fresh route snapshot and remains idempotent", async () => {
  const { handler, routeRegistry } = makeHandler()
  const target: { agent: Record<string, unknown> } = { agent: {} }
  await handler(target, undefined)
  const first = JSON.stringify(target)
  const firstSnapshot = routeRegistry.snapshot().snapshotId
  await handler(target, undefined)
  assert.equal(JSON.stringify(target), first)
  assert.ok(routeRegistry.snapshot().snapshotId > firstSnapshot)
})

test("registers configured skills and slash commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-config-skills-"))
  try {
    const skill = join(root, "demo")
    mkdirSync(skill)
    writeFileSync(join(skill, "SKILL.md"), "---\nname: demo\ndescription: Demo skill\n---\nUse $ARGUMENTS")
    const config = defaultConfig()
    config.workflow = "codex"
    config.skills.sources = [root]
    const { handler } = makeHandler(config, root)
    const target: { agent: Record<string, unknown>; skills?: Record<string, unknown>; command?: Record<string, unknown> } = { agent: {} }
    await handler(target, undefined)
    assert.ok((target.skills?.paths as string[]).some((path) => path.endsWith("demo")))
    assert.ok(target.command?.demo)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("registers enabled MCP servers without overwriting disabled entries", async () => {
  const config = defaultConfig()
  config.mcp.servers = { docs: { type: "remote", url: "https://example.com/mcp" } }
  const { handler } = makeHandler(config)
  const target: { agent: Record<string, unknown>; mcp?: Record<string, unknown> } = {
    agent: {},
    mcp: { docs: { enabled: false } },
  }
  await handler(target, undefined)
  assert.deepEqual(target.mcp?.docs, { enabled: false })
})

test("respects explicit agent model requirements in published routes", async () => {
  const config = defaultConfig()
  config.agents = { ...config.agents, orchestrator: { model: "openai/gpt-5.6-sol" } }
  const { handler, routeRegistry } = makeHandler(config)
  const target: { agent: Record<string, unknown> } = { agent: {} }
  await handler(target, undefined)
  assert.equal((target.agent.orchestrator as Record<string, unknown>).model, "openai/gpt-5.6-sol")
  assert.equal(routeRegistry.snapshot().routes.get("orchestrator")?.model, "openai/gpt-5.6-sol")
})
