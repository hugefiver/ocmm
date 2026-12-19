import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  clearSessionIntent,
  createChatMessageHandler,
  createSessionIntentStore,
  createSystemTransformHandler,
  getSessionPrompt,
} from "./chat-message.ts"
import { defaultConfig } from "../config/schema.ts"

const input = (sessionID: string) => ({ sessionID, agent: "orchestrator", messageID: "msg-1" })
const output = (text = "hello") => ({ message: { id: "msg-1", role: "user" }, parts: [{ type: "text", text }] })

test("queues v1 briefs once and expands one-shot slash commands", async () => {
  const config = { ...defaultConfig(), workflow: "v1" as const }
  const handler = createChatMessageHandler({ getConfig: () => config, getV1SkillBriefs: () => "SKILL TEXT" })
  const sessionID = "chat-message-v1"
  clearSessionIntent(sessionID)
  const first = output("/audit-loop Verify everything")
  await handler(input(sessionID), first)
  const queued = getSessionPrompt(sessionID)
  assert.ok(queued?.includes("SKILL TEXT"))
  assert.ok(queued?.includes("Verify everything"))
  assert.equal(first.parts[0]?.text, "Verify everything")
  await handler(input(sessionID), output("next turn"))
  assert.ok(getSessionPrompt(sessionID)?.includes("SKILL TEXT"))
  assert.equal(getSessionPrompt(sessionID)?.includes("Verify everything"), false)
})

test("handles quoted, disabled, and shared-skill commands", async () => {
  const config = { ...defaultConfig(), workflow: "codex" as const }
  const handler = createChatMessageHandler({ getConfig: () => config })
  clearSessionIntent("quoted")
  const quoted = output('"/ralph-loop Ship the fix"')
  await handler(input("quoted"), quoted)
  assert.equal(quoted.parts[0]?.text, "Ship the fix")
  assert.ok(getSessionPrompt("quoted")?.includes("Ship the fix"))

  const disabled = createChatMessageHandler({ getConfig: () => ({ ...config, disabledCommands: ["ralph-loop"] }) })
  clearSessionIntent("disabled")
  const blocked = output("/ralph-loop ignored")
  await disabled(input("disabled"), blocked)
  assert.equal(getSessionPrompt("disabled"), null)
  assert.equal(blocked.parts[0]?.text, "/ralph-loop ignored")

  const root = mkdtempSync(join(tmpdir(), "ocmm-chat-skill-"))
  try {
    mkdirSync(join(root, "local-skill"))
    writeFileSync(join(root, "local-skill", "SKILL.md"), "---\nname: local-skill\ndescription: Local\n---\nUse $ARGUMENTS")
    const skillHandler = createChatMessageHandler({ getConfig: () => config, skillsRoot: root })
    clearSessionIntent("skill")
    const skillOutput = output("/local-skill Do it")
    await skillHandler(input("skill"), skillOutput)
    assert.ok(getSessionPrompt("skill")?.includes("Do it"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("prepends queued prompts to string and array systems exactly once", async () => {
  const config = { ...defaultConfig(), workflow: "v1" as const }
  const messageHandler = createChatMessageHandler({ getConfig: () => config, getV1SkillBriefs: () => "SKILL TEXT" })
  const systemHandler = createSystemTransformHandler({ getConfig: () => ({ ...config, disabledHooks: ["commit-guard-injector"] }) })
  const systems: Array<[string, string[] | string]> = [["array-system", ["base"]], ["string-system", "base"]]
  for (const [sessionID, system] of systems) {
    clearSessionIntent(sessionID)
    await messageHandler(input(sessionID), output())
    const target: { system: string[] | string } = { system }
    await systemHandler(input(sessionID), target)
    const once = target.system
    await systemHandler(input(sessionID), target)
    assert.deepEqual(target.system, once)
    assert.match(String(target.system), /SKILL TEXT/)
  }
})

test("appends the commit guard once and honors the disabled hook", async () => {
  const enabled = createSystemTransformHandler({ getConfig: () => defaultConfig() })
  const target = { system: ["base"] }
  await enabled(input("guard"), target)
  const once = [...target.system]
  await enabled(input("guard"), target)
  assert.deepEqual(target.system, once)

  const disabled = createSystemTransformHandler({ getConfig: () => ({ ...defaultConfig(), disabledHooks: ["commit-guard-injector"] }) })
  const untouched = { system: ["base"] }
  await disabled(input("guard-disabled"), untouched)
  assert.deepEqual(untouched.system, ["base"])
})

test("custom session stores remain isolated", async () => {
  const config = { ...defaultConfig(), workflow: "v1" as const }
  const storeA = createSessionIntentStore()
  const storeB = createSessionIntentStore()
  await createChatMessageHandler({ getConfig: () => config, getV1SkillBriefs: () => "A", store: storeA })(input("shared"), output())
  await createChatMessageHandler({ getConfig: () => config, getV1SkillBriefs: () => "B", store: storeB })(input("shared"), output())
  assert.ok(storeA.getSessionPrompt("shared")?.includes("A"))
  assert.equal(storeA.getSessionPrompt("shared")?.includes("B"), false)
  assert.ok(storeB.getSessionPrompt("shared")?.includes("B"))
})
