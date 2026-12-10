import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveConfig } from "../core/index"

const REFERENCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "config.json")

const roots: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-config-"))
  roots.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

describe("resolveConfig", () => {
  test("applies the shared reference config.json by default", () => {
    const dir = tmp()
    const config = resolveConfig({}, dir, REFERENCE)
    expect(config.root).toBe(path.resolve(dir, "docs"))
    expect(config.directory).toBe(path.resolve(dir, "docs", ".wiki"))
    expect(config.sections.map((section) => section.id)).toEqual([
      "adr",
      "concepts",
      "architecture",
      "feedback",
    ])
  })

  test("keeps the legacy .opencode/memorize.json override as a fallback", () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, ".opencode"), { recursive: true })
    fs.writeFileSync(
      path.join(dir, ".opencode", "memorize.json"),
      JSON.stringify({ dir: "knowledge" }),
      "utf8",
    )
    const config = resolveConfig({}, dir, REFERENCE)
    expect(config.directory).toBe(path.resolve(dir, "docs", "knowledge"))
    expect(config.sections).toHaveLength(4)
  })

  test("prefers .memorize.json while retaining missing keys from the legacy override", () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, ".opencode"), { recursive: true })
    fs.writeFileSync(
      path.join(dir, ".opencode", "memorize.json"),
      JSON.stringify({ dir: "legacy-knowledge" }),
      "utf8",
    )
    fs.writeFileSync(
      path.join(dir, ".memorize.json"),
      JSON.stringify({ root: "./notes" }),
      "utf8",
    )

    const config = resolveConfig({}, dir, REFERENCE)
    expect(config.root).toBe(path.resolve(dir, "notes"))
    expect(config.directory).toBe(path.resolve(dir, "notes", "legacy-knowledge"))
  })

  test("plugin options take highest precedence", () => {
    const dir = tmp()
    const config = resolveConfig({ root: "./notes" }, dir, REFERENCE)
    expect(config.root).toBe(path.resolve(dir, "notes"))
  })

  test("rejects unknown options naming the source", () => {
    const dir = tmp()
    expect(() => resolveConfig({ nope: true }, dir, REFERENCE)).toThrow(/unknown option "nope"/)
  })

  test("rejects a dir value containing a separator", () => {
    const dir = tmp()
    expect(() => resolveConfig({ dir: "a/b" }, dir, REFERENCE)).toThrow(/one directory name/)
  })

  test("requires a project directory", () => {
    expect(() => resolveConfig({}, undefined, REFERENCE)).toThrow(/project directory/)
  })
})
