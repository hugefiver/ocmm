import { describe, test } from "node:test"
import assert from "node:assert"
import { isGitWriteCommand, isBuiltinAgentName } from "./index.ts"

const WRITE_COMMANDS = [
  // Direct write subcommands.
  "git commit -m test",
  "git push origin main",
  "git tag v1.0",
  "git reset --hard HEAD~1",
  "git rebase main",
  "git cherry-pick abc123",
  "git revert HEAD",
  // Env or chdir prefix.
  '$env:CI = "true"; git commit -m test',
  "cd /tmp; git commit -m test",
  // Global options before the subcommand.
  "git -c user.name=x commit -m test",
  "git --no-pager push origin main",
  "git --git-dir .git reset --hard HEAD",
  "git --bare rebase main",
  "git --no-pager -c user.name=x push origin main",
  "git -C repo commit -m test",
  // Shell separators, spaced or glued.
  "git status ; git commit -m x",
  "git status && git commit -m x",
  "false || git push origin main",
  "git status;git commit -m x",
  "git status&&git commit -m x",
  "false||git push origin main",
  "echo x|git commit -m x",
  // Shell wrappers, with separators before or inside the payload.
  'pwsh -c "git commit -m x"',
  'pwsh -c "git commit -m x" foo',
  'powershell -Command "git push origin main"',
  'powershell -Command "git push origin main" foo',
  "cmd /c git push origin main",
  'pwsh -c "git status;git commit -m x"',
  'echo ok; pwsh -c "git commit -m x"',
  'git status && pwsh -c "git commit -m x"',
  "false||cmd /c git push origin main",
  'echo ok; pwsh -c "git status;git commit -m x"',
  'git status && pwsh -c "git status&&git commit -m x"',
  'echo ok; powershell -Command "git status;git push origin main"',
  'echo ok; pwsh -c "git status"; git status&&git commit -m x',
  'echo ok; pwsh -c "git status"; git diff||git push origin main',
  "cmd /c git status & git commit -m x",
  "cmd /c git status&git commit -m x",
  "echo pwsh -c x; git commit -m x",
  "echo powershell -command y; git push origin main",
  "echo cmd /c z; git tag v1.0",
  // Case-insensitive command and wrapper option.
  "Git commit -m x",
  'pwsh -Command "git commit -m x"',
  'powershell -command "git push origin main"',
  // Windows executable and quoted full-path forms.
  "git.exe commit -m x",
  "pwsh.exe -c git commit -m x",
  '& "C:\\Program Files\\Git\\bin\\git.exe" commit -m x',
  '& "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "git commit -m x"',
  String.raw`pwsh -c "& ""C:\Program Files\Git\bin\git.exe"" commit -m x"`,
  "pwsh -c '& ''C:\\Program Files\\Git\\bin\\git.exe'' commit -m x'",
  '& `"git`" commit -m x',
  'pwsh -c \'& `"C:\\Program Files\\Git\\bin\\git.exe`" commit -m x\'',
  'pwsh -c "git status";git commit -m x',
  "pwsh -NoProfile -c git commit -m x",
  "cmd /d /c git push origin main",
  // Tag creation, deletion, and write flags after a list flag; operands after `--`.
  "git tag -a v1.0 -m msg",
  "git tag -d v1.0",
  "git tag --list -d v1.0",
  "git tag -l -a v1.0 -m msg",
  "git tag -- --list",
  // Help tokens consumed as option values.
  "git commit -m --help",
  "git tag -a v1.0 -m --help",
  "git commit --author --help",
  "git tag -u --help v1.0",
  "git commit -m -h",
  "git push -o --help origin main",
  "git push --push-option --help origin main",
  // Separators inside quoted wrapper payload arguments are not command boundaries.
  'powershell -Command git reset HEAD "x;y" --hard',
  'pwsh -c git tag --list "v1;*" -d v1',
]

const READ_ONLY_COMMANDS = [
  "git status",
  "git log --oneline",
  "git diff",
  "git reset HEAD~1",
  "git reset --soft HEAD~1",
  // Global options before a read-only subcommand.
  "git -C repo status",
  "git -c user.name=x status",
  "git --no-pager log",
  // Write subcommand names outside a git command.
  "echo commit",
  "echo push",
  "echo git commit",
  "some-tool git push origin main",
  "echo Git commit",
  // Tag listing, with or without a pattern.
  "git tag",
  "git tag -l",
  "git tag --list",
  "git tag -l v1.*",
  "git tag --list release-*",
  // Help forms.
  "git --help commit",
  "git help commit",
  "git help tag",
  "git commit --help",
  "git push --help",
  "git rebase --help",
  "git cherry-pick --help",
  "git revert --help",
  "git tag --help",
  "git reset --help",
  "git commit -q --help",
  "git push --verbose --help",
  "git commit -h",
  "git push -h",
  "git rebase -h",
  "git cherry-pick -h",
  "git revert -h",
  "git -h commit",
  "git commit -m hi`;bye --help",
  "git commit -u --help",
  "git push -u --help",
  "git push --no-push-option --help",
  // Operands after `--` and tokens in later segments never become flags here.
  "git reset HEAD -- --hard",
  "git reset HEAD~1 ; echo --hard",
  "git reset HEAD~1 && printf --hard",
  "git tag ; echo hi",
  // Tag filter, display, and verify modes.
  "git tag --contains HEAD",
  "git tag --merged HEAD",
  "git tag --points-at HEAD",
  "git tag -n5 v0.*",
  "git tag --contains=HEAD v0.*",
  "git tag --no-contains=HEAD v0.*",
  "git tag -n release-*",
  "git tag -v v1.0",
  "git tag --sort=taggerdate release-*",
  "git tag --format=%(refname:short) release-*",
  "git tag --verify v1.0",
  "git tag -i release-*",
  "git tag --column release-*",
  "git tag --color=always release-*",
  "git tag --omit-empty release-*",
  // Separators inside quoted arguments, with a trailing help flag.
  'git commit -m "hi;bye" --help',
  'git push --receive-pack "x;y" --help',
  'cmd /c git commit -m "hi;bye" --help',
  'cmd /c git push --receive-pack "x;y" --help',
  'pwsh -c git commit -m "hi;bye" --help',
]

describe("isGitWriteCommand", () => {
  test("matches git write commands across prefixes, separators, wrappers, and executable forms", () => {
    for (const command of WRITE_COMMANDS) {
      assert.equal(isGitWriteCommand(command), true, command)
    }
  })

  test("does not match read-only git commands or write names outside a git command", () => {
    for (const command of READ_ONLY_COMMANDS) {
      assert.equal(isGitWriteCommand(command), false, command)
    }
  })
})

describe("isBuiltinAgentName", () => {
  test("recognizes only built-in agents and their generated review or planning profiles", () => {
    for (const name of [
      "orchestrator", "builder", "reviewer", "oracle", "explore",
      "oracle-2nd", "oracle-9th-max", "reviewer-low", "oracle-second",
      "planner", "planner-high", "plan-critic", "plan-critic-low",
    ]) {
      assert.equal(isBuiltinAgentName(name), true, name)
    }
    for (const name of [
      "reviewer-2nd", "planner-medium", "planner-high-extra", "plan-critic-2nd",
      "coding", "deep",
    ]) {
      assert.equal(isBuiltinAgentName(name), false, name)
    }
  })
})
