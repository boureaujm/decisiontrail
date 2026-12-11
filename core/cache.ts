import fs from "node:fs"
import { parsePage, type WikiPage } from "./parse"

interface CacheEntry {
  stamp: string
  page: WikiPage
}

const PAGE_CACHE = new Map<string, CacheEntry>()
const MAX_PAGE_CACHE_ENTRIES = 1000

/** Identity of a file version: mtime + size, at the finest granularity available. */
export function stampOf(stat: fs.Stats): string {
  const nanoseconds = (stat as fs.Stats & { mtimeNs?: bigint }).mtimeNs
  return `${stat.mtimeMs}:${stat.size}:${nanoseconds ?? 0}`
}

/**
 * Parse a wiki page, reusing the previous parse while the file is unchanged.
 * Statting on every call keeps the cache correct across writes, deletes, and
 * external edits without any explicit invalidation protocol.
 */
export function readPageCached(filePath: string, section: string): WikiPage {
  const stamp = stampOf(fs.statSync(filePath))
  const hit = PAGE_CACHE.get(filePath)
  if (hit && hit.stamp === stamp) {
    PAGE_CACHE.delete(filePath)
    PAGE_CACHE.set(filePath, hit)
    return hit.page
  }
  PAGE_CACHE.delete(filePath)
  const page = parsePage(filePath, section)
  PAGE_CACHE.set(filePath, { stamp, page })
  if (PAGE_CACHE.size > MAX_PAGE_CACHE_ENTRIES) {
    const oldest = PAGE_CACHE.keys().next().value
    if (oldest !== undefined) PAGE_CACHE.delete(oldest)
  }
  return page
}

/** Drop one cached parse; the next read re-parses the file. */
export function invalidatePageCache(filePath: string): void {
  PAGE_CACHE.delete(filePath)
}

/** Drop every cached parse; the next reads re-parse each file. */
export function clearPageCache(): void {
  PAGE_CACHE.clear()
}
