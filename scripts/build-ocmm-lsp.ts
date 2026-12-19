import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { join as joinPath, resolve as resolvePath } from "node:path"
import { spawnSync } from "node:child_process"

import { ocmmLspBinaryNames } from "../src/shared/ocmm-lsp-binary.ts"

const root = resolvePath(import.meta.dirname, "..")
const manifest = joinPath(root, "crates", "ocmm-lsp", "Cargo.toml")
const cargo = process.env.CARGO ?? "cargo"

const result = spawnSync(cargo, ["build", "--release", "--manifest-path", manifest], {
  cwd: root,
  stdio: "inherit",
})

if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)

const exe = process.platform === "win32" ? "ocmm-lsp.exe" : "ocmm-lsp"
const source = joinPath(root, "target", "release", exe)
const outDir = joinPath(root, "dist", "bin")
mkdirSync(outDir, { recursive: true })
for (const name of readdirSync(outDir)) {
  if (name.startsWith("ocmm-lsp")) rmSync(joinPath(outDir, name), { force: true })
}
for (const target of ocmmLspBinaryNames()) {
  const destination = joinPath(outDir, target)
  copyFileSync(source, destination)
  if (process.platform !== "win32") chmodSync(destination, 0o755)
}
