import { closeSync, constants, fchmodSync, ftruncateSync, openSync, writeFileSync } from "node:fs"

/** Provider and MCP settings may contain inline credentials. */
export function writePrivateConfig(path: string, contents: string | Buffer): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT, 0o600)
  try {
    // A writable file may belong to someone else. Keep its contents if chmod fails.
    if (process.platform !== "win32") fchmodSync(fd, 0o600)
    ftruncateSync(fd, 0)
    writeFileSync(fd, contents)
  } finally {
    closeSync(fd)
  }
}
