import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { resolveWikiPath, type WikiConfig } from "./config"
import { invalidatePageCache, readPageCached } from "./cache"
import { abstractOf, normalize, type WikiPage, type WikiStatus } from "./parse"
import { getWikiIndex, inspectIndexFile, withoutMd } from "./wiki-index"

export type { WikiPage, WikiStatus } from "./parse"

const LOCK_TIMEOUT_MS = 30_000
const LOCK_STALE_MS = 30_000
const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
let tempFileSequence = 0

export type WriteMode = "create" | "overwrite" | "append"

export interface WritePageInput {
  section: string
  title: string
  body: string
  tags?: string[]
  status?: WikiStatus
  sources?: string[]
  related?: string[]
  slug?: string
  mode?: WriteMode
}

export function slugify(value: string): string {
  const slug = normalize(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!slug) throw new Error("Title does not produce a valid filename slug.")
  return slug
}

function quote(value: string): string {
  return JSON.stringify(value)
}

function serializePage(page: WikiPage): string {
  const array = (name: string, values: string[]) => (values.length ? `${name}: ${JSON.stringify(values)}` : null)
  return [
    "---",
    `title: ${quote(page.title)}`,
    `type: ${quote(page.section)}`,
    `status: ${quote(page.status)}`,
    array("tags", page.tags),
    `created: ${quote(page.created)}`,
    `updated: ${quote(page.updated)}`,
    array("sources", page.sources),
    array("related", page.related),
    "---",
    "",
    page.body.trim(),
    "",
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
}

function safePath(config: WikiConfig, relative: string): string {
  return resolveWikiPath(config, relative)
}

function lockIsStale(lockPath: string): boolean {
  let lockStat: fs.Stats
  try {
    lockStat = fs.lstatSync(lockPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
  if (lockStat.isSymbolicLink() || !lockStat.isDirectory()) throw new Error("Invalid wiki mutation lock.")
  const age = Date.now() - lockStat.mtimeMs

  let owner: { pid?: unknown } = {}
  try {
    const ownerPath = path.join(lockPath, "owner.json")
    if (fs.lstatSync(ownerPath).isSymbolicLink()) throw new Error("Invalid wiki mutation lock.")
    owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { pid?: unknown }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
  }
  if (typeof owner.pid !== "number" || !Number.isInteger(owner.pid) || owner.pid < 1) return age >= LOCK_STALE_MS
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true
    return false
  }
}

/** Read-only snapshot of the mutation lock: whether it exists and whether it looks abandoned. */
function lockStatus(config: WikiConfig): { path: string; present: boolean; stale: boolean } {
  const lockPath = safePath(config, ".decisiontrail.lock")
  if (!fs.existsSync(lockPath)) return { path: lockPath, present: false, stale: false }
  let stale: boolean
  try {
    stale = lockIsStale(lockPath)
  } catch {
    stale = true // malformed lock contents are as actionable as a stale one
  }
  return { path: lockPath, present: true, stale }
}

function withMutationLock<T>(config: WikiConfig, operation: () => T): T {
  const wikiRoot = safePath(config, ".")
  fs.mkdirSync(wikiRoot, { recursive: true })
  const lockPath = safePath(config, ".decisiontrail.lock")
  const deadline = Date.now() + LOCK_TIMEOUT_MS

  for (;;) {
    try {
      fs.mkdirSync(lockPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (lockIsStale(lockPath)) throw new Error(`Stale wiki mutation lock at ${lockPath}; remove it before retrying.`)
      if (Date.now() >= deadline) throw new Error("Timed out waiting for wiki mutation lock.")
      Atomics.wait(LOCK_SLEEP, 0, 0, 10)
      continue
    }
    try {
      fs.writeFileSync(path.join(lockPath, "owner.json"), JSON.stringify({ pid: process.pid }), { flag: "wx" })
    } catch (error) {
      fs.rmSync(lockPath, { recursive: true, force: true })
      throw error
    }
    break
  }

  try {
    return operation()
  } finally {
    fs.rmSync(lockPath, { recursive: true, force: true })
  }
}

function writeAtomically(filePath: string, contents: string): void {
  const temporary = `${filePath}.tmp-${process.pid}-${++tempFileSequence}-${randomUUID()}`
  try {
    fs.writeFileSync(temporary, contents, { encoding: "utf8", flag: "wx" })
    fs.renameSync(temporary, filePath)
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Preserve the original write/rename error.
    }
    throw error
  }
}

export function listPages(config: WikiConfig, sectionId?: string): WikiPage[] {
  const sections = sectionId ? config.sections.filter((section) => section.id === sectionId) : config.sections
  return sections.flatMap((section) => {
    const directory = safePath(config, section.id)
    if (!fs.existsSync(directory)) return []
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "index.md")
      .map((entry) => readPageCached(path.join(directory, entry.name), section.id))
      .sort((left, right) => left.path.localeCompare(right.path))
  })
}

function sectionIndex(config: WikiConfig, sectionId: string): string {
  const pages = listPages(config, sectionId)
  const rows = pages.map(
    (page) => `| [${page.title}](./${path.basename(page.path)}) | ${page.status} | ${page.updated} | ${abstractOf(page.body)} |`,
  )
  return [
    "<!-- generated by decisiontrail -->",
    `# ${config.sections.find((section) => section.id === sectionId)?.title ?? sectionId}`,
    "",
    "| Page | Status | Updated | Summary |",
    "| --- | --- | --- | --- |",
    ...(rows.length ? rows : ["| No pages yet | | | |"]),
    "",
  ].join("\n")
}

function rootIndex(config: WikiConfig): string {
  const indexedPages = getWikiIndex(config).entries.map(({ path: pagePath, entry }) => ({
    path: pagePath,
    title: entry.title,
    updated: entry.updated,
  }))
  const sections = config.sections.map((section) => ({
    section,
    pages: indexedPages.filter((page) => page.path.startsWith(`${section.id}/`)),
  }))
  const newest = sections
    .flatMap(({ pages }) => pages)
    .sort((left, right) => right.updated.localeCompare(left.updated))
    .slice(0, 10)
  return [
    "<!-- generated by decisiontrail -->",
    "# Project Wiki",
    "",
    ...sections.flatMap(({ section, pages }) => [
      `- [${section.title}](./${section.id}/index.md) — ${pages.length} page${pages.length === 1 ? "" : "s"}${section.hint ? `: ${section.hint}` : ""}`,
    ]),
    "",
    "## Recently updated",
    "",
    ...(newest.length
      ? newest.map((page) => `- [${page.title}](./${page.path}) — ${page.updated}`)
      : ["- No pages yet."]),
    "",
  ].join("\n")
}

function regenerateIndexesUnlocked(config: WikiConfig, sectionId?: string): void {
  safePath(config, ".")
  fs.mkdirSync(config.directory, { recursive: true })
  const sections = sectionId ? config.sections.filter((section) => section.id === sectionId) : config.sections
  for (const section of sections) {
    const directory = safePath(config, section.id)
    fs.mkdirSync(directory, { recursive: true })
    writeAtomically(safePath(config, `${section.id}/index.md`), sectionIndex(config, section.id))
  }
  writeAtomically(safePath(config, "index.md"), rootIndex(config))
}

export function regenerateIndexes(config: WikiConfig, sectionId?: string): void {
  withMutationLock(config, () => regenerateIndexesUnlocked(config, sectionId))
}

export function readPage(config: WikiConfig, ref: string): WikiPage {
  const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "")
  const relative = normalized.endsWith(".md") ? normalized : `${normalized}.md`
  const filePath = safePath(config, relative)
  const section = relative.split("/")[0]
  if (!config.sections.some((entry) => entry.id === section)) throw new Error(`Unknown wiki section "${section}".`)
  if (path.basename(filePath) === "index.md" || !fs.existsSync(filePath)) throw new Error(`Wiki page not found: ${relative}`)
  return readPageCached(filePath, section)
}

function validStatus(section: string, status: string | undefined): WikiStatus {
  const accepted = section === "adr" ? ["proposed", "accepted", "superseded"] : ["draft", "stable"]
  const result = status ?? (section === "adr" ? "proposed" : "draft")
  if (!accepted.includes(result)) throw new Error(`Invalid status "${result}" for ${section}; use ${accepted.join(", ")}.`)
  return result as WikiStatus
}

export function writePage(config: WikiConfig, input: WritePageInput): { path: string; mode: WriteMode } {
  const section = config.sections.find((entry) => entry.id === input.section)
  if (!section) throw new Error(`Unknown wiki section "${input.section}".`)
  if (!input.title.trim() || !input.body.trim()) throw new Error("title and body must be non-empty.")
  const mode = input.mode ?? "create"
  if (!["create", "overwrite", "append"].includes(mode)) throw new Error(`Unknown write mode "${mode}".`)
  return withMutationLock(config, () => {
    const today = new Date().toISOString().slice(0, 10)
    const pages = listPages(config, section.id)
    let slug = input.slug ? slugify(input.slug) : slugify(input.title)
    if (section.id === "adr" && !/^\d{4}-/.test(slug)) {
      const max = pages.reduce((highest, page) => {
        const number = Number(path.basename(page.path).match(/^(\d{4})-/)?.[1] ?? 0)
        return Math.max(highest, number)
      }, 0)
      slug = `${String(max + 1).padStart(4, "0")}-${slug}`
    }
    const relative = `${section.id}/${slug}.md`
    const filePath = safePath(config, relative)
    const exists = fs.existsSync(filePath)
    if (mode === "create" && exists) throw new Error(`Page already exists: ${relative}; use overwrite or append explicitly.`)
    if (mode !== "create" && !exists) throw new Error(`Cannot ${mode} missing page: ${relative}.`)

    const existing = exists ? readPageCached(filePath, section.id) : undefined
    const body = mode === "append" && existing ? `${existing.body}\n\n${input.body.trim()}` : input.body.trim()
    const page: WikiPage = {
      section: section.id,
      path: relative,
      title: mode === "append" && existing ? existing.title : input.title.trim(),
      status: validStatus(section.id, input.status ?? existing?.status),
      tags: [...new Set([...(mode === "append" ? existing?.tags ?? [] : []), ...(input.tags ?? [])])],
      created: existing?.created ?? today,
      updated: today,
      sources: [...new Set([...(mode === "append" ? existing?.sources ?? [] : []), ...(input.sources ?? [])])],
      related: [...new Set([...(mode === "append" ? existing?.related ?? [] : []), ...(input.related ?? [])])],
      body,
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    writeAtomically(safePath(config, relative), serializePage(page))
    invalidatePageCache(filePath)
    regenerateIndexesUnlocked(config, section.id)
    return { path: relative, mode }
  })
}

interface DeletionTarget {
  normalized: string
  filePath: string
}

function resolveDeletionTargets(config: WikiConfig, refs: string[]): { targets: DeletionTarget[]; missing: string[] } {
  if (!Array.isArray(refs) || refs.length === 0) throw new Error("refs must be a non-empty array of wiki-relative paths.")
  const targets: DeletionTarget[] = []
  const missing: string[] = []
  const seen = new Set<string>()
  for (const ref of refs) {
    if (typeof ref !== "string" || ref.trim() === "") throw new Error("Every ref must be a non-empty wiki-relative path.")
    const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.md$/, "")
    if (seen.has(normalized)) continue
    seen.add(normalized)
    const filePath = safePath(config, `${normalized}.md`)
    const section = normalized.split("/")[0]
    if (!config.sections.some((entry) => entry.id === section) || path.basename(filePath) === "index.md" || !fs.existsSync(filePath)) {
      missing.push(normalized)
      continue
    }
    targets.push({ normalized, filePath })
  }
  return { targets, missing }
}

// Lists the exact normalized paths deletePages would remove, without touching the filesystem.
export function previewDeletePages(config: WikiConfig, refs: string[]): { wouldDelete: string[]; missing: string[] } {
  const { targets, missing } = resolveDeletionTargets(config, refs)
  return { wouldDelete: targets.map((target) => target.normalized), missing }
}

export function deletePages(config: WikiConfig, refs: string[]): { deleted: string[]; missing: string[] } {
  return withMutationLock(config, () => {
    const { targets, missing } = resolveDeletionTargets(config, refs)
    const deleted: string[] = []
    for (const target of targets) {
      fs.rmSync(target.filePath)
      invalidatePageCache(target.filePath)
      deleted.push(target.normalized)
    }
    if (deleted.length) regenerateIndexesUnlocked(config)
    return { deleted, missing }
  })
}

export function auditWiki(config: WikiConfig): Record<string, unknown> {
  const state = getWikiIndex(config)
  const issues: Array<Record<string, string>> = []
  for (const error of state.errors) {
    issues.push({ kind: "invalid-frontmatter", path: error.path, detail: error.error })
  }
  const pages: WikiPage[] = []
  for (const { file, entry } of state.entries) {
    try {
      pages.push(readPageCached(file, entry.section))
    } catch {
      // Changed or vanished mid-scan; refresh already recorded the error.
    }
  }
  const titles = new Map<string, string>()
  const pagePaths = new Set(pages.map((page) => withoutMd(page.path)))

  for (const page of pages) {
    if (!page.title) issues.push({ kind: "missing-title", path: page.path, detail: "Frontmatter title is empty." })
    if (!page.created || !page.updated) issues.push({ kind: "missing-date", path: page.path, detail: "created or updated date is missing." })
    const titleKey = normalize(page.title).trim()
    const previous = titles.get(titleKey)
    if (previous) issues.push({ kind: "duplicate-title", path: page.path, detail: `Same normalized title as ${previous}.` })
    else titles.set(titleKey, page.path)
  }

  // Broken wikilinks and orphans come from the link graph in the index.
  for (const { path: pagePath, entry } of state.entries) {
    for (const link of entry.links) {
      if (!pagePaths.has(link)) issues.push({ kind: "broken-link", path: pagePath, detail: `Unresolved wiki link [[${link}]].` })
    }
  }
  const orphans = pages
    .filter((page) => (state.inbound.get(withoutMd(page.path))?.size ?? 0) === 0)
    .map((page) => withoutMd(page.path))

  const nearDuplicates: Array<{ left: string; right: string; similarity: number }> = []
  const pageTokens = pages.map((page) => new Set(`${page.title} ${page.body}`.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []))
  for (let leftIndex = 0; leftIndex < pages.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < pages.length; rightIndex += 1) {
      const left = pageTokens[leftIndex]
      const right = pageTokens[rightIndex]
      let intersection = 0
      for (const token of left) if (right.has(token)) intersection += 1
      const union = left.size + right.size - intersection
      const similarity = union ? intersection / union : 0
      if (similarity >= 0.72) nearDuplicates.push({ left: pages[leftIndex].path, right: pages[rightIndex].path, similarity: Number(similarity.toFixed(2)) })
    }
  }

  const indexDrift: string[] = []
  for (const section of config.sections) {
    const filePath = safePath(config, `${section.id}/index.md`)
    let expected = ""
    try {
      expected = sectionIndex(config, section.id)
    } catch {
      indexDrift.push(`${section.id}/index.md`)
      continue
    }
    if (!fs.existsSync(filePath) || fs.readFileSync(filePath, "utf8") !== expected) {
      indexDrift.push(`${section.id}/index.md`)
    }
  }
  const rootIndexPath = safePath(config, "index.md")
  let expectedRootIndex = ""
  try {
    expectedRootIndex = rootIndex(config)
  } catch {
    indexDrift.push("index.md")
  }
  if (!indexDrift.includes("index.md") && (!fs.existsSync(rootIndexPath) || fs.readFileSync(rootIndexPath, "utf8") !== expectedRootIndex)) {
    indexDrift.push("index.md")
  }
  const mergeCandidates = nearDuplicates
    .filter((candidate) => candidate.similarity >= 0.85)
    .map((candidate) => ({
      left: candidate.left,
      right: candidate.right,
      similarity: candidate.similarity,
      suggestion: `High content overlap — consider merging ${candidate.left} into ${candidate.right}.`,
    }))
  return { pageCount: pages.length, issues, orphans, nearDuplicates, mergeCandidates, indexDrift }
}

export function statusSummary(config: WikiConfig): Record<string, unknown> {
  const pages: WikiPage[] = []
  const invalidPages: Array<{ path: string; error: string }> = []
  const counts = new Map<string, number>()
  for (const section of config.sections) {
    const directory = safePath(config, section.id)
    if (!fs.existsSync(directory)) {
      counts.set(section.id, 0)
      continue
    }
    const files = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "index.md")
    counts.set(section.id, files.length)
    for (const file of files) {
      const filePath = path.join(directory, file.name)
      try {
        pages.push(readPageCached(filePath, section.id))
      } catch (error) {
        invalidPages.push({
          path: `${section.id}/${file.name}`,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  return {
    root: config.directory,
    sections: config.sections.map((section) => ({
      id: section.id,
      title: section.title,
      count: counts.get(section.id) ?? 0,
    })),
    pageCount: [...counts.values()].reduce((total, count) => total + count, 0),
    invalidPages,
    newest: pages.sort((left, right) => right.updated.localeCompare(left.updated)).slice(0, 5).map(({ path: pagePath, title, updated }) => ({ path: pagePath, title, updated })),
  }
}

/**
 * Diagnose setup and wiki problems without touching wiki data: effective root and
 * sections, filesystem access, on-disk index cache health, and mutation lock state.
 */
export function diagnoseWiki(config: WikiConfig): Record<string, unknown> {
  const problems: string[] = []

  // A missing project/wiki root is normal before the first write; only an
  // existing-but-wrong-shaped path or a genuine permission problem is actionable.
  const projectRootExists = fs.existsSync(config.root)
  if (projectRootExists && !fs.statSync(config.root).isDirectory()) {
    problems.push(`Project root exists but is not a directory: ${config.root}`)
  }

  let wikiRoot = config.directory
  try {
    wikiRoot = safePath(config, ".")
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  const wikiRootExists = fs.existsSync(wikiRoot)
  if (wikiRootExists && !fs.statSync(wikiRoot).isDirectory()) {
    problems.push(`Wiki root exists but is not a directory: ${wikiRoot}`)
  }

  // Walk up to the nearest existing ancestor so a not-yet-initialized wiki can
  // still be checked for whether it could be created.
  let writableCheckPath = wikiRootExists ? wikiRoot : path.dirname(wikiRoot)
  while (!fs.existsSync(writableCheckPath)) {
    const parent = path.dirname(writableCheckPath)
    if (parent === writableCheckPath) break
    writableCheckPath = parent
  }
  let wikiRootWritable: boolean | null = null
  if (fs.existsSync(writableCheckPath)) {
    try {
      fs.accessSync(writableCheckPath, fs.constants.W_OK)
      wikiRootWritable = true
    } catch {
      wikiRootWritable = false
      problems.push(`No write access to ${writableCheckPath}; wiki writes will fail.`)
    }
  }

  const sections = config.sections.map((section) => {
    try {
      return { id: section.id, title: section.title, exists: fs.existsSync(safePath(config, section.id)) }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
      return { id: section.id, title: section.title, exists: false }
    }
  })

  const index = inspectIndexFile(config)
  if (index.exists && !index.valid) {
    problems.push(`Wiki index at ${index.path} is malformed or outdated; it will be rebuilt automatically on next read.`)
  }

  const lock = lockStatus(config)
  if (lock.present && lock.stale) {
    problems.push(`Stale wiki mutation lock at ${lock.path}; remove it before retrying writes.`)
  }

  return {
    root: config.directory,
    projectRoot: config.root,
    sections,
    filesystem: { projectRootExists, wikiRootExists, wikiRootWritable },
    index,
    lock,
    problems,
  }
}
