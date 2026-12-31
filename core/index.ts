// Public API of the platform-agnostic wiki engine. Adapters (OpenCode, Claude)
// and tests import from here; nothing outside core/ should reach into the
// individual modules.

export { resolveConfig } from "./config"
export type { WikiConfig, WikiSection } from "./config"

export {
  auditWiki,
  deletePages,
  diagnoseWiki,
  listPages,
  previewDeletePages,
  readPage,
  regenerateIndexes,
  slugify,
  statusSummary,
  writePage,
} from "./store"
export type { WriteMode, WritePageInput } from "./store"
export type { WikiPage, WikiStatus } from "./parse"

export { searchWiki } from "./search"
export type { SearchOptions } from "./search"

export { flushWikiIndexPersistence, getWikiIndex, INDEX_FILE, resetWikiIndexCache } from "./wiki-index"
export type { WikiIndex, WikiIndexState } from "./wiki-index"
