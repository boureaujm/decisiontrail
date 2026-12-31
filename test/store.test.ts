import { afterAll, describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { auditWiki, deletePages, diagnoseWiki, listPages, previewDeletePages, readPage, slugify, statusSummary, writePage } from "../core/store"
import { flushWikiIndexPersistence, INDEX_FILE } from "../core/wiki-index"
import type { WikiConfig } from "../core/config"

const roots: string[] = []
const storeModule = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../core/store.ts")).href

function configFor(dir: string): WikiConfig {
  return {
    root: dir,
    directory: path.join(dir, ".wiki"),
    sections: [
      { id: "adr", title: "ADRs", hint: "Decisions" },
      { id: "concepts", title: "Concepts" },
    ],
  }
}

function tmp(): WikiConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-store-"))
  roots.push(dir)
  return configFor(dir)
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

function spawnWrite(config: WikiConfig, input: Parameters<typeof writePage>[1]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const source = `
    const { writePage } = await import(${JSON.stringify(storeModule)});
    const config = ${JSON.stringify(config)};
    try {
      console.log(writePage(config, ${JSON.stringify(input)}).path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(message);
      process.exitCode = message.includes("Page already exists:") ? 1 : 2;
    }
  `
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk))
    child.once("error", reject)
    child.once("close", (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }))
  })
}

describe("slugify", () => {
  test("lowercases and kebab-cases", () => {
    expect(slugify("Use Postgres")).toBe("use-postgres")
  })
  test("strips accents", () => {
    expect(slugify("Déjà Vu")).toBe("deja-vu")
  })
  test("throws on empty result", () => {
    expect(() => slugify("!!!")).toThrow()
  })
})

describe("writePage / readPage / listPages", () => {
  test("writes an ADR with an auto number and default status", () => {
    const config = tmp()
    const result = writePage(config, {
      section: "adr",
      title: "Use Postgres",
      body: "## Decision\nUse Postgres.",
    })
    expect(result.path).toBe("adr/0001-use-postgres.md")
    const page = readPage(config, "adr/0001-use-postgres")
    expect(page.status).toBe("proposed")
    expect(page.title).toBe("Use Postgres")
  })

  test("regenerates the section index on write", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "How auth works." })
    const indexPath = path.join(config.directory, "concepts", "index.md")
    expect(fs.existsSync(indexPath)).toBe(true)
    expect(fs.readFileSync(indexPath, "utf8")).toContain("Auth")
  })

  test("refuses create when the page already exists", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "first" })
    expect(() =>
      writePage(config, { section: "concepts", title: "Auth", body: "second" }),
    ).toThrow(/already exists/)
  })

  test("append keeps the title and extends the body", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "first" })
    writePage(config, { section: "concepts", slug: "auth", mode: "append", title: "ignored", body: "second" })
    const page = readPage(config, "concepts/auth")
    expect(page.title).toBe("Auth")
    expect(page.body).toContain("first")
    expect(page.body).toContain("second")
  })

  test("listPages returns one entry per section file", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    writePage(config, { section: "adr", title: "A Decision", body: "y" })
    expect(listPages(config)).toHaveLength(2)
    expect(listPages(config, "adr")).toHaveLength(1)
  })

  test("does not follow a symlinked wiki root or section outside the project", () => {
    const rootConfig = tmp()
    const rootTarget = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-root-link-"))
    roots.push(rootTarget)
    fs.mkdirSync(path.join(rootTarget, "concepts"))
    fs.writeFileSync(path.join(rootTarget, "concepts", "outside.md"), '---\ntitle: "Outside"\ntype: "concepts"\nstatus: "draft"\ncreated: "2026-01-01"\nupdated: "2026-01-01"\n---\n\nsecret\n')
    fs.symlinkSync(rootTarget, rootConfig.directory, "dir")

    expect(() => readPage(rootConfig, "concepts/outside")).toThrow(/escapes/)
    expect(() => writePage(rootConfig, { section: "concepts", title: "New", body: "outside" })).toThrow(/escapes/)

    const sectionConfig = tmp()
    const sectionTarget = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-section-link-"))
    roots.push(sectionTarget)
    fs.writeFileSync(path.join(sectionTarget, "outside.md"), '---\ntitle: "Outside"\ntype: "concepts"\nstatus: "draft"\ncreated: "2026-01-01"\nupdated: "2026-01-01"\n---\n\nsecret\n')
    fs.mkdirSync(sectionConfig.directory, { recursive: true })
    fs.symlinkSync(sectionTarget, path.join(sectionConfig.directory, "concepts"), "dir")

    expect(() => listPages(sectionConfig, "concepts")).toThrow(/escapes/)
    expect(() => readPage(sectionConfig, "concepts/outside")).toThrow(/escapes/)
    expect(() => deletePages(sectionConfig, ["concepts/outside"])).toThrow(/escapes/)
    expect(fs.existsSync(path.join(sectionTarget, "outside.md"))).toBe(true)
  })

  test("serializes concurrent creates and preserves unique ADR numbers", async () => {
    const config = tmp()
    const decisions = Array.from({ length: 8 }, (_, index) => `Decision ${index + 1}`)
    const results = await Promise.all(
      decisions.map((title) => spawnWrite(config, { section: "adr", title, body: title })),
    )

    expect(results.map((result) => result.code)).toEqual(Array(8).fill(0))
    // Cross-process lock acquisition order is nondeterministic.
    const numbers = results
      .map((result) => Number(path.basename(result.stdout).match(/^(\d{4})-/)?.[1]))
      .sort((left, right) => left - right)
    expect(numbers).toEqual(decisions.map((_, index) => index + 1))
    expect(new Set(results.map((result) => path.basename(result.stdout).replace(/^\d{4}-|\.md$/g, "")))).toEqual(
      new Set(decisions.map((title) => title.toLowerCase().replaceAll(" ", "-"))),
    )

    const sameSlug = await Promise.all([
      spawnWrite(config, { section: "concepts", slug: "shared", title: "Shared", body: "first" }),
      spawnWrite(config, { section: "concepts", slug: "shared", title: "Shared", body: "second" }),
    ])
    expect(sameSlug.map((result) => result.code).sort()).toEqual([0, 1])
  })

  test("serializes concurrent appends without losing either update", async () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Shared", body: "initial" })
    const results = await Promise.all([
      spawnWrite(config, { section: "concepts", slug: "shared", title: "ignored", body: "first append", mode: "append" }),
      spawnWrite(config, { section: "concepts", slug: "shared", title: "ignored", body: "second append", mode: "append" }),
    ])

    expect(results.map((result) => result.code)).toEqual([0, 0])
    expect(readPage(config, "concepts/shared").body).toContain("first append")
    expect(readPage(config, "concepts/shared").body).toContain("second append")
  })

  test("does not automatically remove an abandoned mutation lock", () => {
    const config = tmp()
    const lock = path.join(config.directory, ".decisiontrail.lock")
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: 0 }), "utf8")
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(lock, old, old)

    expect(() => writePage(config, { section: "concepts", title: "Blocked", body: "content" })).toThrow(/Stale wiki mutation lock/)
    expect(fs.existsSync(lock)).toBe(true)
    fs.rmSync(lock, { recursive: true, force: true })
  })

  test("evicts old parsed pages without returning stale content", () => {
    const config = tmp()
    const directory = path.join(config.directory, "concepts")
    fs.mkdirSync(directory, { recursive: true })
    const pageText = (title: string, body: string) =>
      `---\ntitle: "${title}"\ntype: "concepts"\nstatus: "draft"\ncreated: "2026-01-01"\nupdated: "2026-01-01"\n---\n\n${body}\n`
    const first = path.join(directory, "cache-0.md")
    fs.writeFileSync(first, pageText("Old", "old"), "utf8")
    expect(readPage(config, "concepts/cache-0").body).toBe("old")

    for (let index = 1; index <= 1000; index += 1) {
      fs.writeFileSync(path.join(directory, `cache-${index}.md`), pageText(`Page ${index}`, "body"), "utf8")
      readPage(config, `concepts/cache-${index}`)
    }

    const stamp = fs.statSync(first)
    fs.writeFileSync(first, pageText("New", "new"), "utf8")
    fs.utimesSync(first, stamp.atime, stamp.mtime)
    expect(readPage(config, "concepts/cache-0").body).toBe("new")
  })
})

describe("deletePages", () => {
  test("deletes only approved refs and reports missing", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const result = deletePages(config, ["concepts/auth", "concepts/missing"])
    expect(result.deleted).toEqual(["concepts/auth"])
    expect(result.missing).toEqual(["concepts/missing"])
    expect(listPages(config)).toHaveLength(0)
  })
})

describe("previewDeletePages", () => {
  test("reports what would be deleted without touching the filesystem", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const preview = previewDeletePages(config, ["concepts/auth", "concepts/missing"])
    expect(preview.wouldDelete).toEqual(["concepts/auth"])
    expect(preview.missing).toEqual(["concepts/missing"])
    expect(listPages(config)).toHaveLength(1)
    expect(readPage(config, "concepts/auth").body).toBe("x")
  })
})

describe("statusSummary", () => {
  test("counts pages per section", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const status = statusSummary(config) as { pageCount: number; sections: Array<{ id: string; count: number }> }
    expect(status.pageCount).toBe(1)
    expect(status.sections.find((s) => s.id === "concepts")?.count).toBe(1)
  })
})

describe("auditWiki", () => {
  test("detects broken wiki links", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "see [[concepts/missing-page]]" })
    const audit = auditWiki(config) as { issues: Array<{ kind: string }> }
    expect(audit.issues.some((issue) => issue.kind === "broken-link")).toBe(true)
  })

  test("detects near-duplicate pages", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth Flow", body: "tokens are exchanged for a session cookie" })
    writePage(config, { section: "concepts", title: "Auth Flows", body: "tokens are exchanged for a session cookie" })
    const audit = auditWiki(config) as { nearDuplicates: unknown[] }
    expect(audit.nearDuplicates.length).toBeGreaterThan(0)
  })
})

describe("diagnoseWiki", () => {
  type Report = {
    root: string
    projectRoot: string
    sections: Array<{ id: string; title: string; exists: boolean }>
    filesystem: { projectRootExists: boolean; wikiRootExists: boolean; wikiRootWritable: boolean | null }
    index: { exists: boolean; valid: boolean }
    lock: { path: string; present: boolean; stale: boolean }
    problems: string[]
  }

  test("reports the effective root, configured sections, and no problems for a healthy wiki", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const report = diagnoseWiki(config) as Report
    expect(report.root).toBe(config.directory)
    expect(report.projectRoot).toBe(config.root)
    expect(report.sections.map((section) => section.id)).toEqual(["adr", "concepts"])
    expect(report.sections.find((section) => section.id === "concepts")?.exists).toBe(true)
    expect(report.filesystem.projectRootExists).toBe(true)
    expect(report.filesystem.wikiRootExists).toBe(true)
    expect(report.filesystem.wikiRootWritable).toBe(true)
    expect(report.lock.present).toBe(false)
    expect(report.problems).toEqual([])
  })

  test("reports an uninitialized wiki without treating it as a problem", () => {
    const config = tmp()
    const report = diagnoseWiki(config) as Report
    expect(report.filesystem.wikiRootExists).toBe(false)
    expect(report.sections.every((section) => section.exists === false)).toBe(true)
    expect(report.problems).toEqual([])
  })

  test("flags a stale mutation lock as a problem", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const lock = path.join(config.directory, ".decisiontrail.lock")
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: 0 }), "utf8")
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(lock, old, old)

    const report = diagnoseWiki(config) as Report
    expect(report.lock).toEqual({ path: lock, present: true, stale: true })
    expect(report.problems.some((problem) => problem.includes("Stale wiki mutation lock"))).toBe(true)
    fs.rmSync(lock, { recursive: true, force: true })
  })

  test("does not flag an actively held, non-stale lock", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    const lock = path.join(config.directory, ".decisiontrail.lock")
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: process.pid }), "utf8")

    const report = diagnoseWiki(config) as Report
    expect(report.lock).toEqual({ path: lock, present: true, stale: false })
    expect(report.problems).toEqual([])
    fs.rmSync(lock, { recursive: true, force: true })
  })

  test("flags a malformed on-disk index cache without rebuilding it", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    flushWikiIndexPersistence(config)
    const indexPath = path.join(config.directory, INDEX_FILE)
    fs.writeFileSync(indexPath, "{ not json", "utf8")

    const report = diagnoseWiki(config) as Report
    expect(report.index.exists).toBe(true)
    expect(report.index.valid).toBe(false)
    expect(report.problems.some((problem) => problem.includes("malformed"))).toBe(true)
    expect(fs.readFileSync(indexPath, "utf8")).toBe("{ not json")
  })
})
