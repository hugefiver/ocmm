import { test } from "node:test"
import assert from "node:assert/strict"

import {
  applyHashlineEditsWithReport,
  computeLineHash,
  formatHashLine,
  generateUnifiedDiff,
  normalizeHashlineEdits,
  parseLineRef,
  validateLineRefs,
} from "./index.ts"

test("formats and parses stable line references", () => {
  const formatted = formatHashLine(2, "  return true")
  const hash = computeLineHash(2, "  return true")

  assert.equal(formatted, `2#${hash}|  return true`)
  assert.deepEqual(parseLineRef(`>>> 2 # ${hash}|  return true`), { line: 2, hash })
})

test("reports hash mismatches with updated line references", () => {
  const stale = `2#${computeLineHash(2, "old")}`

  assert.throws(
    () => validateLineRefs(["one", "new", "three"], [stale]),
    /line has changed since last read[\s\S]*>>> 2#/,
  )
})

test("applies multiple edits against the original snapshot", () => {
  const content = ["alpha", "beta", "gamma"].join("\n")
  const edits = normalizeHashlineEdits([
    { op: "replace", pos: `2#${computeLineHash(2, "beta")}`, lines: "BETA" },
    { op: "append", pos: `1#${computeLineHash(1, "alpha")}`, lines: ["inserted"] },
  ])

  const report = applyHashlineEditsWithReport(content, edits)

  assert.equal(report.content, ["alpha", "inserted", "BETA", "gamma"].join("\n"))
  assert.equal(report.noopEdits, 0)
  assert.equal(report.deduplicatedEdits, 0)
})

test("rejects conflicting original anchors but allows inserts outside a shrinking range", () => {
  const lines = ["A", "B", "C", "D", "E", "F"]
  const at = (n: number) => `${n}#${computeLineHash(n, lines[n - 1])}`
  const range = { op: "replace", pos: at(2), end: at(4), lines: "X" } as const
  const single = { op: "replace", pos: at(3), lines: "Y" } as const
  const apply = (edits: Parameters<typeof applyHashlineEditsWithReport>[1]) =>
    applyHashlineEditsWithReport(lines.join("\n"), edits).content
  for (const [op, line] of [["replace", 2], ["replace", 3], ["replace", 4], ["append", 2], ["prepend", 4]] as const) {
    assert.throws(() => apply([range, { op, pos: at(line), lines: "Y" }]), /overlap/i)
  }
  assert.throws(() => apply([single, { ...single, lines: "Z" }]), /overlap/i)
  assert.equal(apply([range, { op: "prepend", pos: at(2), lines: "before" },
    { op: "append", pos: at(4), lines: "after" }]), "A\nbefore\nX\nafter\nE\nF")
  assert.equal(apply([{ ...single, lines: ["Y", "Z"] }, { op: "append", pos: at(3), lines: "after" }]),
    "A\nB\nY\nZ\nafter\nD\nE\nF")
  assert.equal(apply([{ ...range, end: at(3), lines: ["if (test) {", "  foo()", "}"] },
    { op: "append", pos: at(3), lines: "}" }]), "A\nif (test) {\n  foo()\n}\n}\nD\nE\nF")
})

test("preserves one-line code and strings while recovering unambiguous merged lines", () => {
  for (const [old, text, expected = text] of [
    ["a();\nb();", "if (ok) { a(); b(); }"],
    ["a();\nb();", "// a(); b();"],
    ["a();\nb();", "a(); // b();"],
    ["// TODO:\nremove()", "// TODO: remove();"],
    ["return\nvalue", "return value + 1"],
    ["log('a');\nlog('b');", "log('a; b');"],
    ["a();\nb();\nc();", "for (let i = 0; i < 4; i++) run(i);"],
    ["const a = 1;\n  const b = 2;", "const a = 10; const b = 20;", "const a = 10;\n  const b = 20;"],
    ["const ready = loaded &&\n  visible", "const ready = loaded || visible", "const ready = loaded ||\n  visible"],
  ]) {
    const lines = old.split("\n")
    const pos = `1#${computeLineHash(1, lines[0])}`
    const end = `${lines.length}#${computeLineHash(lines.length, lines[lines.length - 1])}`
    assert.equal(applyHashlineEditsWithReport(old, [{ op: "replace", pos, end, lines: text }]).content, expected)
  }
})

test("minimal unified diff reports additions and deletions", () => {
  const diff = generateUnifiedDiff("a\nb\nc\n", "a\nB\nc\nd\n", "file.txt")

  assert.match(diff, /^--- file\.txt\n\+\+\+ file\.txt\n@@ /)
  assert.match(diff, /^-b$/m)
  assert.match(diff, /^\+B$/m)
  assert.match(diff, /^\+d$/m)
})
