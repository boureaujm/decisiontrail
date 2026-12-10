import type { WikiConfig } from "./config"
import { readPageCached } from "./cache"
import { normalize, tokens, type WikiPage } from "./parse"
import { getWikiIndex, withoutMd } from "./wiki-index"

export interface SearchOptions {
  query: string
  section?: string
  limit?: number
}

/** One-hop link-graph neighbours of strong hits get a mild relevance boost. */
const GRAPH_BOOST = 1.15
const GRAPH_TOP = 10

function snippetFor(body: string, terms: string[]): string {
  const lines = body.split(/\r?\n/)
  const relevant = lines
    .map((line, index) => ({ line, index, hits: terms.filter((term) => normalize(line).includes(term)).length }))
    .filter((line) => line.hits > 0)
    .sort((left, right) => right.hits - left.hits || left.index - right.index)
    .slice(0, 3)
    .sort((left, right) => left.index - right.index)
  return relevant.map(({ line }) => line.trim()).join(" … ").slice(0, 420)
}

/**
 * Rank wiki pages by lexical relevance. Scoring runs entirely against the
 * cached index (term postings, title/tag token sets, link graph); page files
 * are opened only for the strongest candidates, to build snippets and apply
 * the exact-phrase body bonus. df counts exact term matches, not substrings.
 */
export function searchWiki(config: WikiConfig, options: SearchOptions): Array<Record<string, unknown>> {
  const terms = [...new Set(tokens(options.query))]
  if (!terms.length) return []
  const state = getWikiIndex(config)
  const scoped = options.section
    ? state.entries.filter((item) => item.entry.section === options.section)
    : state.entries
  if (!scoped.length) return []
  const phrase = normalize(options.query).trim()

  const documentFrequency = new Map<string, number>()
  for (const term of terms) {
    let count = 0
    for (const { entry, titleSet, tagSet } of scoped) {
      if ((entry.bodyTf[term] ?? 0) > 0 || titleSet.has(term) || tagSet.has(term)) count += 1
    }
    documentFrequency.set(term, count)
  }

  let hits = scoped
    .map(({ path, file, entry, titleSet, tagSet }) => {
      let score = 0
      const matched: string[] = []
      for (const term of terms) {
        const tf = entry.bodyTf[term] ?? 0
        const df = documentFrequency.get(term) ?? 0
        const idf = Math.log(1 + scoped.length / (1 + df))
        const termScore = tf * idf + (titleSet.has(term) ? 5 : 0) + (tagSet.has(term) ? 4 : 0)
        if (termScore > 0) matched.push(term)
        score += termScore
      }
      if (phrase && normalize(entry.title).includes(phrase)) score *= 8
      else if (terms.some((term) => titleSet.has(term))) score *= 2
      return { path, file, entry, score, matched }
    })
    .filter((hit) => hit.score > 0)
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))

  const neighbours = new Set<string>()
  for (const hit of hits.slice(0, GRAPH_TOP)) {
    for (const target of hit.entry.links) neighbours.add(withoutMd(target))
    for (const target of hit.entry.related) neighbours.add(withoutMd(target))
  }
  if (neighbours.size) {
    hits = hits
      .map((hit) => (neighbours.has(withoutMd(hit.path)) ? { ...hit, score: hit.score * GRAPH_BOOST } : hit))
      .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
  }

  // Only the candidates that can still make the cut are opened from disk.
  const limit = Math.max(1, Math.min(options.limit ?? 8, 50))
  return hits
    .slice(0, Math.max(limit * 4, 24))
    .map((hit) => {
      let page: WikiPage | undefined
      try {
        page = readPageCached(hit.file, hit.entry.section)
      } catch {
        page = undefined // changed or vanished mid-search; refresh recorded the error
      }
      let score = hit.score
      if (page && phrase && normalize(page.body).includes(phrase)) score += 3
      const linkedBy = [...(state.inbound.get(withoutMd(hit.path)) ?? [])].slice(0, 5)
      return {
        path: hit.path,
        title: hit.entry.title,
        status: hit.entry.status,
        score: Number(score.toFixed(3)),
        matchedTerms: hit.matched,
        snippet: page ? snippetFor(page.body, terms) : "",
        ...(linkedBy.length ? { linkedBy } : {}),
      }
    })
    .sort((left, right) => Number(right.score) - Number(left.score) || String(left.path).localeCompare(String(right.path)))
    .slice(0, limit)
}
