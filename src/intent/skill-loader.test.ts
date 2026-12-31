import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

import { buildSkillCommand, loadSharedSkills, loadV1SkillCommands, loadV1SkillBriefs, V1_BRIEF_SKILLS, V1_COMMAND_SKILLS } from "./skill-loader.ts"

function makeSkillsRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "ocmm-skills-"))
  for (const dir of V1_COMMAND_SKILLS) {
    mkdirSync(join(root, "v1", dir), { recursive: true })
  }
  return root
}

test("default briefs and explicit full skill commands use separate resources", () => {
  const root = makeSkillsRoot()
  try {
    for (const dir of V1_COMMAND_SKILLS) {
      writeFileSync(join(root, "v1", dir, "SKILL.md"), `# Skill ${dir}`)
    }
    writeFileSync(join(root, "v1", "brainstorming", "brief.md"), "[fixture:brief]")
    assert.equal(loadV1SkillBriefs(root), "[fixture:brief]")
    const command = loadV1SkillCommands({ rootDir: root }).find(({ name }) => name === "brainstorming")
    assert.ok(command?.template.includes("# Skill brainstorming"))
    writeFileSync(join(root, "v1", "brainstorming", "brief.md"), "[fixture:updated-brief]")
    assert.equal(loadV1SkillBriefs(root), "[fixture:updated-brief]")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("missing briefs do not fall back to full skill documents", () => {
  const root = makeSkillsRoot()
  try {
    writeFileSync(join(root, "v1", "brainstorming", "SKILL.md"), "only one skill")
    assert.equal(loadV1SkillBriefs(root), "")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadSharedSkills scans top-level skills and excludes v1", () => {
  const root = makeSkillsRoot()
  try {
    writeSkill(root, "git-master", "git-master", "Git tools")
    writeSkill(root, "debugging", "debugging", "Debug tools")
    writeFileSync(join(root, "v1", "brainstorming", "SKILL.md"), skillDoc("brainstorming", "v1"))

    const skills = loadSharedSkills({ rootDir: root })

    assert.deepEqual(skills.map((s) => s.name), ["debugging", "git-master"])
    assert.ok(skills.every((s) => !s.path.includes(`${join("v1", "")}`)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("shared skills are discovered outside v1 injection and build OpenCode commands on demand", () => {
  const skills = loadSharedSkills()
  const v1Root = join(process.cwd(), "skills", "v1")
  for (const name of ["publish", "report-fidelity", "avoid-ai-slop", "coding-agent-sessions"]) {
    const skill = skills.find((item) => item.name === name)
    assert.ok(skill, `shared ${name} skill must be discovered`)
    assert.equal(relative(v1Root, skill.path).startsWith(".."), true)
    assert.ok(skill.description.trim())
    assert.equal((V1_BRIEF_SKILLS as readonly string[]).includes(name), false)
    assert.equal((V1_COMMAND_SKILLS as readonly string[]).includes(name), false)
    const command = buildSkillCommand(skill)
    assert.equal(command?.name, name)
    assert.match(command?.description ?? "", /^\(ocmm - Skill\)/)
    assert.match(command?.template ?? "", /<skill-instruction>/)
    assert.doesNotMatch(command?.template ?? "", /^#+ (?:Sources and license|Attribution|Provenance)$|^Adapted from |\[LICENSE\]\(\.\/LICENSE\)/im, name)
    assert.match(command?.template ?? "", /<user-request>\n\$ARGUMENTS\n<\/user-request>/)
  }
})

test("shared discovery returns metadata while explicit loading reads the current body", () => {
  const root = makeSkillsRoot()
  try {
    writeSkill(root, "avoid-ai-slop", "avoid-ai-slop", "Fixture")
    const [skill] = loadSharedSkills({ rootDir: root })
    assert.ok(skill)
    writeFileSync(join(skill.path, "SKILL.md"), "---\nname: avoid-ai-slop\ndescription: Fixture\n---\n[fixture:updated-body]\n")
    assert.ok(buildSkillCommand(skill)?.template.includes("[fixture:updated-body]"))
    assert.equal(loadV1SkillBriefs(root).includes("[fixture:updated-body]"), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadSharedSkills applies enable and disable filters", () => {
  const root = makeSkillsRoot()
  try {
    writeSkill(root, "git-master", "git-master", "Git tools")
    writeSkill(root, "debugging", "debugging", "Debug tools")
    writeSkill(root, "frontend", "frontend", "Frontend tools")

    const skills = loadSharedSkills({
      rootDir: root,
      enable: ["debugging", "git-master"],
      disable: ["debugging"],
    })

    assert.deepEqual(skills.map((s) => s.name), ["git-master"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("buildSkillCommand wraps a SKILL.md body as an OpenCode command template", () => {
  const root = makeSkillsRoot()
  try {
    writeSkill(root, "git-master", "git-master", "Git tools")
    const [skill] = loadSharedSkills({ rootDir: root })
    assert.ok(skill)

    const command = buildSkillCommand(skill, "test")

    assert.equal(command?.name, "git-master")
    assert.match(command?.description ?? "", /^\(test - Skill\) Git tools$/)
    assert.match(command?.template ?? "", /<skill-instruction>/)
    assert.match(command?.template ?? "", /# git-master/)
    assert.doesNotMatch(command?.template ?? "", /---\nname:/)
    assert.match(command?.template ?? "", /<user-request>\n\$ARGUMENTS\n<\/user-request>/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("loadV1SkillCommands wraps v1 skills and applies disable filters", () => {
  const root = makeSkillsRoot()
  try {
    for (const dir of V1_COMMAND_SKILLS) {
      writeSkill(join(root, "v1"), dir, dir, `${dir} skill`)
    }

    const commands = loadV1SkillCommands({ rootDir: root, disable: ["writing-plans"] })

    assert.ok(commands.some((command) => command.name === "brainstorming"))
    assert.equal(commands.some((command) => command.name === "writing-plans"), false)
    assert.ok(commands.every((command) => command.description.startsWith("(ocmm deepwork - Skill)")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(existsSync(join(process.cwd(), "THIRD_PARTY_NOTICES.md")), true, "centralized third-party notices exist at repository root")
  for (const command of loadV1SkillCommands()) {
    assert.doesNotMatch(command.template, /<!--[\s\S]*?(?:obra\/superpowers|Local fork)[\s\S]*?-->/i, `${command.name}: no HTML attribution comment`)
    assert.equal(existsSync(join(process.cwd(), "skills", "v1", command.name, "LICENSE")), false, `${command.name}: omits scattered LICENSE file`)
  }
})

test("loadSharedSkills scans additional sources recursively", () => {
  const root = makeSkillsRoot()
  const extra = mkdtempSync(join(tmpdir(), "ocmm-extra-skills-"))
  try {
    writeSkill(extra, join("nested", "ast-grep"), "ast-grep", "AST grep")

    const skills = loadSharedSkills({
      rootDir: root,
      sources: [{ path: extra, recursive: true, glob: "nested/*" }],
    })

    assert.deepEqual(skills.map((s) => s.name), ["ast-grep"])
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(extra, { recursive: true, force: true })
  }
})

function writeSkill(root: string, dir: string, name: string, description: string): void {
  const skillDir = join(root, dir)
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, "SKILL.md"), skillDoc(name, description))
}

function skillDoc(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`
}
