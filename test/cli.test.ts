import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CLI = path.join(ROOT, "adapters", "claude", "src", "cli.ts")
const BUN = path.join(ROOT, "node_modules", ".bin", "bun")

const roots: string[] = []

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "decisiontrail-cli-"))
  roots.push(dir)
  fs.writeFileSync(path.join(dir, ".decisiontrail.json"), JSON.stringify({ root: "." }))
  return dir
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

function decisiontrail(projectDir: string, args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(BUN, [CLI, ...args], {
    cwd: ROOT,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    input,
    encoding: "utf8",
  })
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() }
}

function sectionIndex(projectDir: string): string {
  return fs.readFileSync(path.join(projectDir, ".wiki", "concepts", "index.md"), "utf8")
}

describe("decisiontrail delete (CLI)", () => {
  test("dry-run lists normalized paths and performs no mutation", () => {
    const dir = project()
    decisiontrail(dir, ["write", "--section", "concepts", "--title", "Auth", "--mode", "create"], "x")
    const indexBefore = sectionIndex(dir)

    const result = decisiontrail(dir, ["delete", "concepts/auth.md", "--dry-run"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ wouldDelete: ["concepts/auth"], missing: [], confirmed: false })
    expect(fs.existsSync(path.join(dir, ".wiki", "concepts", "auth.md"))).toBe(true)
    expect(sectionIndex(dir)).toBe(indexBefore)
  })

  test("omitting --yes cancels the deletion and preserves pages and indexes", () => {
    const dir = project()
    decisiontrail(dir, ["write", "--section", "concepts", "--title", "Auth", "--mode", "create"], "x")
    const indexBefore = sectionIndex(dir)

    const result = decisiontrail(dir, ["delete", "concepts/auth.md"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ wouldDelete: ["concepts/auth"], missing: [], confirmed: false })
    expect(fs.existsSync(path.join(dir, ".wiki", "concepts", "auth.md"))).toBe(true)
    expect(sectionIndex(dir)).toBe(indexBefore)
  })

  test("--dry-run still previews even when --yes is also passed", () => {
    const dir = project()
    decisiontrail(dir, ["write", "--section", "concepts", "--title", "Auth", "--mode", "create"], "x")

    const result = decisiontrail(dir, ["delete", "concepts/auth.md", "--dry-run", "--yes"])
    expect(JSON.parse(result.stdout)).toEqual({ wouldDelete: ["concepts/auth"], missing: [], confirmed: false })
    expect(fs.existsSync(path.join(dir, ".wiki", "concepts", "auth.md"))).toBe(true)
  })

  test("--yes performs the deletion and refreshes indexes", () => {
    const dir = project()
    decisiontrail(dir, ["write", "--section", "concepts", "--title", "Auth", "--mode", "create"], "x")

    const result = decisiontrail(dir, ["delete", "concepts/auth.md", "--yes"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ deleted: ["concepts/auth"], missing: [], confirmed: true })
    expect(fs.existsSync(path.join(dir, ".wiki", "concepts", "auth.md"))).toBe(false)
    expect(sectionIndex(dir)).toContain("No pages yet")
  })
})
