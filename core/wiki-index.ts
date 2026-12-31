import fs from "node:fs"
import path from "node:path"
import { resolveWikiPath, type WikiConfig } from "./config"
import { clearPageCache, readPageCached, stampOf } from "./cache"
import { abstractOf, extractLinks, tokens, type WikiPage, type WikiStatus } from "./parse"

export const INDEX_FILE = ".index.json"
const INDEX_VERSION = 1
const PAGE_KEY = /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([^/\\]+)\.md$/

/** One page as persisted in the on-disk index: metadata, link graph, and term postings. */
export interface PageIndexEntry {
  section: string
  title: string
  status: WikiStatus
  tags: string[]
  created: string
  updated: string
  sources: string[]
  related: string[]
  links: string[]
  titleTokens: string[]
  tagTokens: string[]
  /** Body term frequencies: the postings used to score searches. */
  bodyTf: Record<string, number>
  bodyLength: number
  abstract: string
  /** File identity (mtime + size) this entry was built from. */
  stamp: string
}

export interface WikiIndex {
  version: number
  generated: string
  pages: Record<string, PageIndexEntry>
}

/** Runtime view of one indexed page: the persisted entry plus derived lookup sets. */
export interface IndexEntry {
  path: string
  file: string
  entry: PageIndexEntry
  titleSet: Set<string>
  tagSet: Set<string>
}

export interface WikiIndexState {
  index: WikiIndex
  entries: IndexEntry[]
  /** Pages that failed to parse on the last refresh. */
  errors: Array<{ path: string; error: string }>
  /** `[[wikilink]]` graph: normalized target path → pages linking to it. */
  inbound: Map<string, Set<string>>
}

/** Coarse, read-only health of the persisted `.index.json` cache file, without rebuilding it. */
export interface IndexFileHealth {
  path: string
  exists: boolean
  valid: boolean
  pageCount: number
  generated: string | null
}

const STATES = new Map<string, WikiIndexState>()
const MAX_PROJECT_INDEXES = 32
const PERSIST_DEBOUNCE_MS = 100
let tempFileSequence = 0

interface PendingWrite {
  config: WikiConfig
  state: WikiIndexState
  timer: ReturnType<typeof setTimeout>
}

const PENDING_WRITES = new Map<string, PendingWrite>()

/** Normalize a wiki reference: no leading `./`, no `.md` suffix. */
export function withoutMd(ref: string): string {
  return ref.replace(/^\.\//, "").replace(/\.md$/, "")
}

function sectionDirectory(config: WikiConfig, sectionId: string): string {
  return resolveWikiPath(config, sectionId)
}

function buildEntry(page: WikiPage, stamp: string): PageIndexEntry {
  const bodyTokens = tokens(page.body)
  const bodyTf = Object.create(null) as Record<string, number>
  for (const token of bodyTokens) bodyTf[token] = (bodyTf[token] ?? 0) + 1
  return {
    section: page.section,
    title: page.title,
    status: page.status,
    tags: page.tags,
    created: page.created,
    updated: page.updated,
    sources: page.sources,
    related: page.related,
    links: extractLinks(page.body),
    titleTokens: tokens(page.title),
    tagTokens: tokens(page.tags.join(" ")),
    bodyTf,
    bodyLength: bodyTokens.length,
    abstract: abstractOf(page.body),
    stamp,
  }
}

function isPageIndexEntry(value: unknown): value is PageIndexEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Partial<PageIndexEntry>
  const strings = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((item) => typeof item === "string")
  return (
    typeof entry.section === "string" &&
    typeof entry.title === "string" &&
    typeof entry.status === "string" &&
    strings(entry.tags) &&
    typeof entry.created === "string" &&
    typeof entry.updated === "string" &&
    strings(entry.sources) &&
    strings(entry.related) &&
    strings(entry.links) &&
    Array.isArray(entry.titleTokens) &&
    Array.isArray(entry.tagTokens) &&
    entry.bodyTf !== null &&
    typeof entry.bodyTf === "object" &&
    Object.values(entry.bodyTf).every((count) => typeof count === "number") &&
    typeof entry.bodyLength === "number" &&
    typeof entry.abstract === "string" &&
    typeof entry.stamp === "string"
  )
}

/**
 * Load the on-disk index. Corrupt, outdated, or shape-invalid content is
 * discarded; refresh() then rebuilds it from the source files.
 */
function loadIndex(config: WikiConfig): WikiIndex {
  const file = resolveWikiPath(config, INDEX_FILE)
  if (!fs.existsSync(file)) return { version: INDEX_VERSION, generated: "", pages: {} }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== INDEX_VERSION ||
      typeof (parsed as { pages?: unknown }).pages !== "object" ||
      (parsed as { pages?: unknown }).pages === null
    ) {
      return { version: INDEX_VERSION, generated: "", pages: {} }
    }
    const pages: Record<string, PageIndexEntry> = {}
    for (const [key, value] of Object.entries((parsed as { pages: Record<string, unknown> }).pages)) {
      const match = key.match(PAGE_KEY)
      if (!match || !isPageIndexEntry(value) || value.section !== match[1]) continue
      pages[key] = value
    }
    return { version: INDEX_VERSION, generated: (parsed as { generated?: unknown }).generated as string ?? "", pages }
  } catch {
    return { version: INDEX_VERSION, generated: "", pages: {} }
  }
}

/**
 * Report whether the on-disk index cache exists and parses to the expected shape,
 * without loading, repairing, or rebuilding it. Used by diagnostics; never call
 * this where a usable index is actually needed (use getWikiIndex instead).
 */
export function inspectIndexFile(config: WikiConfig): IndexFileHealth {
  const file = resolveWikiPath(config, INDEX_FILE)
  if (!fs.existsSync(file)) return { path: file, exists: false, valid: true, pageCount: 0, generated: null }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    const valid =
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as { version?: unknown }).version === INDEX_VERSION &&
      typeof (parsed as { pages?: unknown }).pages === "object" &&
      (parsed as { pages?: unknown }).pages !== null
    if (!valid) return { path: file, exists: true, valid: false, pageCount: 0, generated: null }
    const pages = (parsed as { pages: Record<string, unknown> }).pages
    return {
      path: file,
      exists: true,
      valid: true,
      pageCount: Object.keys(pages).length,
      generated: ((parsed as { generated?: unknown }).generated as string) ?? null,
    }
  } catch {
    return { path: file, exists: true, valid: false, pageCount: 0, generated: null }
  }
}

function persist(config: WikiConfig, index: WikiIndex): void {
  resolveWikiPath(config, ".")
  fs.mkdirSync(config.directory, { recursive: true })
  const destination = resolveWikiPath(config, INDEX_FILE)
  const temporary = `${destination}.tmp-${process.pid}-${++tempFileSequence}`
  try {
    fs.writeFileSync(temporary, JSON.stringify(index), "utf8")
    fs.renameSync(temporary, destination)
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Preserve the original write/rename error.
    }
    throw error
  }
}

function schedulePersist(config: WikiConfig, state: WikiIndexState): void {
  const previous = PENDING_WRITES.get(config.directory)
  if (previous) clearTimeout(previous.timer)
  const timer = setTimeout(() => {
    PENDING_WRITES.delete(config.directory)
    try {
      persist(config, state.index)
    } catch (error) {
    console.error(`decisiontrail: failed to persist wiki index at ${config.directory}`, error)
    }
  }, PERSIST_DEBOUNCE_MS)
  timer.unref?.()
  PENDING_WRITES.set(config.directory, { config, state, timer })
}

/** Flush a pending derived-index write immediately (also useful for tests). */
export function flushWikiIndexPersistence(config: WikiConfig): void {
  const pending = PENDING_WRITES.get(config.directory)
  if (!pending) return
  clearTimeout(pending.timer)
  PENDING_WRITES.delete(config.directory)
  persist(pending.config, pending.state.index)
}

function rebuildRuntime(config: WikiConfig, state: WikiIndexState): void {
  const entries: IndexEntry[] = []
  for (const [pagePath, entry] of Object.entries(state.index.pages)) {
    entries.push({
      path: pagePath,
      file: path.join(config.directory, pagePath),
      entry,
      titleSet: new Set(entry.titleTokens),
      tagSet: new Set(entry.tagTokens),
    })
  }
  entries.sort((left, right) => left.path.localeCompare(right.path))
  state.entries = entries

  const inbound = new Map<string, Set<string>>()
  for (const { path: pagePath, entry } of entries) {
    for (const link of entry.links) {
      const target = withoutMd(link)
      const sources = inbound.get(target) ?? new Set<string>()
      sources.add(withoutMd(pagePath))
      inbound.set(target, sources)
    }
  }
  state.inbound = inbound
}

/**
 * Bring the in-memory state up to date: stat every candidate file, re-parse only
 * those whose mtime/size changed, drop vanished pages, record parse errors, and
 * debounce the index write when anything moved. Stat-only work when nothing changed.
 */
function refresh(config: WikiConfig, state: WikiIndexState): void {
  const seen = new Set<string>()
  const errors: Array<{ path: string; error: string }> = []
  let dirty = false
  for (const section of config.sections) {
    const directory = sectionDirectory(config, section.id)
    if (!fs.existsSync(directory)) continue
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith(".md") || item.name === "index.md") continue
      const pagePath = `${section.id}/${item.name}`
      seen.add(pagePath)
      const absolute = path.join(directory, item.name)
      let stamp: string
      try {
        stamp = stampOf(fs.statSync(absolute))
      } catch {
        continue // vanished between readdir and stat; dropped by the sweep below
      }
      if (state.index.pages[pagePath]?.stamp === stamp) continue
      try {
        state.index.pages[pagePath] = buildEntry(readPageCached(absolute, section.id), stamp)
        dirty = true
      } catch (error) {
        errors.push({ path: pagePath, error: error instanceof Error ? error.message : String(error) })
        if (state.index.pages[pagePath]) {
          delete state.index.pages[pagePath]
          dirty = true
        }
      }
    }
  }
  for (const pagePath of Object.keys(state.index.pages)) {
    if (!seen.has(pagePath)) {
      delete state.index.pages[pagePath]
      dirty = true
    }
  }
  state.errors = errors
  if (dirty) {
    state.index.generated = new Date().toISOString()
    schedulePersist(config, state)
  }
  rebuildRuntime(config, state)
}

/**
 * The wiki index for one project directory: an in-memory state kept warm for the
 * process lifetime, backed by `<wiki>/.index.json` so a cold start skips
 * re-tokenizing unchanged pages. Safe against hand-edited files, concurrent
 * writes, and a deleted or corrupt index file.
 */
export function getWikiIndex(config: WikiConfig): WikiIndexState {
  let state = STATES.get(config.directory)
  if (!state) {
    state = { index: loadIndex(config), entries: [], errors: [], inbound: new Map() }
    STATES.set(config.directory, state)
    if (STATES.size > MAX_PROJECT_INDEXES) {
      const oldest = STATES.keys().next().value
      if (oldest !== undefined) STATES.delete(oldest)
    }
  } else {
    STATES.delete(config.directory)
    STATES.set(config.directory, state)
  }
  refresh(config, state)
  return state
}

/** Drop every in-memory index and page cache; used by tests and cold reloads. */
export function resetWikiIndexCache(): void {
  for (const pending of PENDING_WRITES.values()) clearTimeout(pending.timer)
  PENDING_WRITES.clear()
  STATES.clear()
  clearPageCache()
}
