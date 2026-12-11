import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { auditWiki, regenerateIndexes, writePage } from "../core/store"
import { searchWiki } from "../core/search"
import { flushWikiIndexPersistence, getWikiIndex, INDEX_FILE, resetWikiIndexCache } from "../core/wiki-index"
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-index-"))
  roots.push(dir)
  return configFor(dir)
}

afterAll(() => {
  resetWikiIndexCache()
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

describe("searchWiki over the index", () => {
  test("returns matches with snippets, and boosts title matches", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Postgres Backups", body: "Nightly dumps go to object storage." })
    writePage(config, { section: "concepts", title: "Storage Notes", body: "We mention postgres in a body line about dumps." })
    const results = searchWiki(config, { query: "postgres" }) as Array<{ path: string; matchedTerms: string[]; snippet: string }>
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].path).toBe("concepts/postgres-backups.md")
    expect(results.every((result) => result.matchedTerms.includes("postgres"))).toBe(true)
    // A body match carries a snippet; a title-only match (rank 1) may not.
    expect(results.some((result) => result.snippet.length > 0)).toBe(true)
  })

  test("returns nothing for an unrelated query", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "How auth works." })
    expect(searchWiki(config, { query: "kubernetes" })).toEqual([])
  })

  test("filters by section", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "Tokens and cookies" })
    writePage(config, { section: "adr", title: "Choose Tokens", body: "Tokens everywhere" })
    const results = searchWiki(config, { query: "tokens", section: "adr" }) as Array<{ path: string }>
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((result) => result.path.startsWith("adr/"))).toBe(true)
  })

  test("counts terms exactly, not as substrings", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Latest Releases", body: "Release notes live here." })
    const results = searchWiki(config, { query: "test" }) as unknown[]
    expect(results).toEqual([])
  })

  test("indexes prototype-named terms", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Prototype Keys", body: "constructor constructor" })

    const results = searchWiki(config, { query: "constructor" }) as Array<{ path: string; matchedTerms: string[] }>
    expect(results).toHaveLength(1)
    expect(results[0].path).toBe("concepts/prototype-keys.md")
    expect(results[0].matchedTerms).toContain("constructor")
  })

  test("skips pages with broken frontmatter instead of throwing", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "How auth works." })
    fs.writeFileSync(path.join(config.directory, "concepts", "broken.md"), "no frontmatter here", "utf8")
    const results = searchWiki(config, { query: "auth" }) as Array<{ path: string }>
    expect(results.some((result) => result.path === "concepts/auth.md")).toBe(true)
    expect(results.some((result) => result.path === "concepts/broken.md")).toBe(false)
  })

  test("reports inbound wikilinks on results", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Gateway", body: "Routes traffic." })
    writePage(config, { section: "concepts", title: "Edge", body: "Sits before the [[concepts/gateway]]." })
    const results = searchWiki(config, { query: "gateway" }) as Array<{ path: string; linkedBy?: string[] }>
    const gateway = results.find((result) => result.path === "concepts/gateway.md")
    expect(gateway?.linkedBy).toContain("concepts/edge")
  })
})

describe("wiki index persistence and refresh", () => {
  test("persists postings and the link graph to .index.json", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "Tokens are exchanged for sessions. See [[concepts/gateway]]." })
    getWikiIndex(config)
    const file = path.join(config.directory, INDEX_FILE)
    expect(fs.existsSync(file)).toBe(false)
    flushWikiIndexPersistence(config)
    expect(fs.existsSync(file)).toBe(true)
    const persisted = JSON.parse(fs.readFileSync(file, "utf8")) as {
      pages: Record<string, { title: string; bodyTf: Record<string, number>; links: string[] }>
    }
    const entry = persisted.pages["concepts/auth.md"]
    expect(entry.title).toBe("Auth")
    expect(entry.bodyTf.tokens).toBeGreaterThan(0)
    expect(entry.links).toContain("concepts/gateway")
  })

  test("re-indexes edited files through stat stamps, without a cache reset", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "old body" })
    const before = getWikiIndex(config)
    expect(before.entries[0].entry.title).toBe("Auth")
    fs.writeFileSync(
      path.join(config.directory, "concepts", "auth.md"),
      '---\ntitle: "Sessions"\ntype: "concepts"\nstatus: "draft"\ncreated: "2026-01-01"\nupdated: "2026-01-02"\ntags: ["cache"]\n---\n\nsessions and caching\n',
      "utf8",
    )
    const after = getWikiIndex(config)
    expect(after.entries).toHaveLength(1)
    expect(after.entries[0].entry.title).toBe("Sessions")
    const results = searchWiki(config, { query: "caching" }) as Array<{ path: string }>
    expect(results.map((result) => result.path)).toContain("concepts/auth.md")
  })

  test("drops deleted files from the index", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "x" })
    expect(getWikiIndex(config).entries).toHaveLength(1)
    fs.rmSync(path.join(config.directory, "concepts", "auth.md"))
    expect(getWikiIndex(config).entries).toHaveLength(0)
  })

  test("rebuilds from a corrupt index file", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "tokens" })
    getWikiIndex(config)
    fs.writeFileSync(path.join(config.directory, INDEX_FILE), "{ not json", "utf8")
    resetWikiIndexCache()
    const state = getWikiIndex(config)
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0].entry.bodyTf.tokens).toBeGreaterThan(0)
  })

  test("debounces changes and atomically flushes the latest index", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "old token" })
    writePage(config, { section: "concepts", title: "Auth", body: "new token", mode: "overwrite" })
    const file = path.join(config.directory, INDEX_FILE)
    expect(fs.existsSync(file)).toBe(false)
    flushWikiIndexPersistence(config)
    const persisted = JSON.parse(fs.readFileSync(file, "utf8")) as {
      pages: Record<string, { bodyTf: Record<string, number> }>
    }
    expect(persisted.pages["concepts/auth.md"].bodyTf.new).toBe(1)
    expect(persisted.pages["concepts/auth.md"].bodyTf.old).toBeUndefined()
    expect(fs.readdirSync(config.directory).some((name) => name.startsWith(`${INDEX_FILE}.tmp-`))).toBe(false)
  })

  test("persists automatically after the quiet window", async () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "scheduled token" })
    const file = path.join(config.directory, INDEX_FILE)
    expect(fs.existsSync(file)).toBe(false)
    await Bun.sleep(150)
    expect(fs.existsSync(file)).toBe(true)
  })
})

describe("targeted markdown index regeneration", () => {
  test("writePage refreshes only touched section index plus root index", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "Authentication." })
    writePage(config, { section: "adr", title: "Choose Cookies", body: "Use cookies." })
    const untouchedSectionIndex = path.join(config.directory, "adr", "index.md")
    fs.writeFileSync(untouchedSectionIndex, "preserve this untouched section index\n", "utf8")

    writePage(config, { section: "concepts", title: "Search Cache", body: "Indexed search." })

    expect(fs.readFileSync(untouchedSectionIndex, "utf8")).toBe("preserve this untouched section index\n")
    expect(fs.readFileSync(path.join(config.directory, "concepts", "index.md"), "utf8")).toContain("Search Cache")
    expect(fs.readFileSync(path.join(config.directory, "index.md"), "utf8")).toContain("Search Cache")
  })

  test("explicit regeneration still refreshes every section", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Auth", body: "Authentication." })
    writePage(config, { section: "adr", title: "Choose Cookies", body: "Use cookies." })
    fs.writeFileSync(path.join(config.directory, "adr", "index.md"), "stale\n", "utf8")

    regenerateIndexes(config)

    expect(fs.readFileSync(path.join(config.directory, "adr", "index.md"), "utf8")).toContain("Choose Cookies")
  })
})

describe("auditWiki link graph", () => {
  test("detects orphan pages", () => {
    const config = tmp()
    writePage(config, { section: "concepts", title: "Gateway", body: "Routes traffic. See [[concepts/edge]]." })
    writePage(config, { section: "concepts", title: "Edge", body: "Terminates TLS." })
    const audit = auditWiki(config) as { orphans: string[] }
    expect(audit.orphans).toContain("concepts/gateway")
    expect(audit.orphans).not.toContain("concepts/edge")
  })
})
