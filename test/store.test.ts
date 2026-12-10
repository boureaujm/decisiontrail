import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { auditWiki, deletePages, listPages, readPage, slugify, statusSummary, writePage } from "../core/store"
import type { WikiConfig } from "../core/config"

const roots: string[] = []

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
