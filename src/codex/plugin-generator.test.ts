import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defaultConfig } from "../config/schema.ts"
import { loadAllPrompts } from "../intent/prompt-loader.ts"
import {
  buildCodexAgents,
  CODEX_AGENT_PREFIX,
  CODEX_WORKFLOW_SKILL_NAME,
  createCodexMcpManifest,
  createMarketplaceManifest,
  createPluginManifest,
  createPluginRuntimePackage,
  loadAdapterConfig,
  normalizeSkillForCodex,
  renderPlanningLogicalTierProfiles,
} from "./plugin-generator.ts"

loadAllPrompts(join(process.cwd(), "prompts"), "codex")

test("Codex MCP manifest uses plugin-local lsp and explicit server shapes", () => {
  const config = defaultConfig()
  const manifest = createCodexMcpManifest(config, "C:/project", "plugins/deepwork")
  assert.deepEqual(manifest.mcpServers.lsp, {
    command: "node",
    args: ["./dist/cli/ocmm-lsp.js", "mcp"],
    cwd: ".",
  })
  config.mcp.servers = { docs: { type: "remote", url: "https://example.com/mcp" } }
  const withDocs = createCodexMcpManifest(config, "C:/project", "plugins/deepwork")
  assert.equal(withDocs.mcpServers.docs.url, "https://example.com/mcp")
})

test("Codex agents carry final model and effort with calibrated instructions", async () => {
  const config = { ...defaultConfig(), workflow: "codex" as const }
  const agents = await buildCodexAgents({ config, cwd: process.cwd() })
  assert.ok(agents.length > 0)
  const builder = agents.find((agent) => agent.sourceName === "builder")
  assert.ok(builder)
  assert.equal(builder.name, `${CODEX_AGENT_PREFIX}-builder`)
  assert.equal(typeof builder.model, "string")
  assert.equal(typeof builder.reasoningEffort, "string")
  assert.match(builder.developerInstructions, /<deepwork-mode>\s*\S[\s\S]*<\/deepwork-mode>/)
  assert.ok(builder.developerInstructions.includes("Subagent Dispatch Compatibility"))
})

test("planning profile inventory includes generated planning roles", async () => {
  const agents = await buildCodexAgents({ config: { ...defaultConfig(), workflow: "codex" }, cwd: process.cwd() })
  const inventory = renderPlanningLogicalTierProfiles(agents)
  assert.ok(inventory.includes("planner"))
  assert.ok(inventory.includes("plan-critic"))
})

test("skill normalization rewrites identity, line endings, and compatibility once", () => {
  const root = mkdtempSync(join(tmpdir(), "ocmm-codex-skill-"))
  try {
    mkdirSync(join(root, "agents"))
    writeFileSync(join(root, "SKILL.md"), "---\r\nname: old\r\ndescription: Demo\r\n---\r\nBody\r\n")
    writeFileSync(join(root, "agents", "search.yaml"), "search_terms:\r\n  - old\r\nkeep: yes\r\n")
    normalizeSkillForCodex(root, "deepwork-demo")
    const skill = readFileSync(join(root, "SKILL.md"), "utf8")
    assert.ok(skill.startsWith("---\nname: deepwork-demo"))
    assert.ok(skill.includes("## Codex Compatibility"))
    assert.ok(!skill.includes("\r"))
    assert.ok(!readFileSync(join(root, "agents", "search.yaml"), "utf8").includes("search_terms:"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("manifest and runtime package expose the generated plugin layout", () => {
  const manifest = createPluginManifest("1.2.3")
  assert.equal(manifest.name, "deepwork")
  assert.equal(manifest.version, "1.2.3")
  assert.equal((manifest as Record<string, unknown>).skills, "./skills/")
  assert.equal((manifest as Record<string, unknown>).mcpServers, "./.mcp.json")
  const runtime = createPluginRuntimePackage("1.2.3")
  assert.equal(runtime.name, "deepwork-codex-plugin-runtime")
  assert.equal(runtime.version, "1.2.3")
  const marketplace = createMarketplaceManifest()
  assert.ok(JSON.stringify(marketplace).includes(CODEX_WORKFLOW_SKILL_NAME))
})

test("provided adapter configuration wins without reading host profiles", () => {
  const config = defaultConfig()
  config.workflow = "codex"
  const loaded = loadAdapterConfig("C:/missing", config)
  assert.equal(loaded.host, "provided")
  assert.equal(loaded.config, config)
})
