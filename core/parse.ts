import fs from "node:fs"
import path from "node:path"

export type WikiStatus = "draft" | "stable" | "proposed" | "accepted" | "superseded"

export interface WikiPage {
  section: string
  path: string
  title: string
  status: WikiStatus
  tags: string[]
  created: string
  updated: string
  sources: string[]
  related: string[]
  body: string
}

export function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
}

export function tokens(value: string): string[] {
  return normalize(value).match(/[a-z0-9]+/g) ?? []
}

/** Normalized `[[wikilink]]` targets from a body: no leading `./`, no `.md` suffix. */
export function extractLinks(body: string): string[] {
  const links = new Set<string>()
  for (const match of body.matchAll(/\[\[([^\]]+)\]\]/g)) {
    links.add(match[1].replace(/\.md$/, "").replace(/^\.\//, ""))
  }
  return [...links]
}

/** First meaningful line of a body, trimmed to ~160 chars, for index tables. */
export function abstractOf(body: string): string {
  const paragraph = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*#+\s*/, "").replace(/[*_`]/g, "").trim())
    .find(Boolean)
  if (!paragraph) return ""
  return paragraph.length > 160 ? `${paragraph.slice(0, 157)}…` : paragraph
}

function parseArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) return parsed
  } catch {
    // Also accept simple YAML block lists for hand-edited pages.
  }
  return []
}

/** Parse one wiki markdown file (YAML frontmatter + body). Throws when frontmatter is missing. */
export function parsePage(filePath: string, section: string): WikiPage {
  const text = fs.readFileSync(filePath, "utf8")
  const match = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/)
  if (!match) throw new Error(`Missing YAML frontmatter: ${filePath}`)
  const fields = new Map<string, string>()
  const arrays = new Map<string, string[]>()
  let activeArray: string | undefined
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/)
    if (item && activeArray) {
      arrays.get(activeArray)?.push(item[1].replace(/^['"]|['"]$/g, ""))
      continue
    }
    const field = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/)
    if (!field) continue
    activeArray = undefined
    const [, key, raw] = field
    if (raw === "") {
      activeArray = key
      arrays.set(key, [])
    } else if (raw.startsWith("[")) {
      arrays.set(key, parseArray(raw))
    } else {
      let value = raw
      try {
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed === "string") value = parsed
      } catch {
        value = raw.replace(/^['"]|['"]$/g, "")
      }
      fields.set(key, value)
    }
  }
  const relative = path.relative(path.dirname(path.dirname(filePath)), filePath).split(path.sep).join("/")
  return {
    section,
    path: relative,
    title: fields.get("title") ?? "",
    status: (fields.get("status") ?? "draft") as WikiStatus,
    tags: arrays.get("tags") ?? [],
    created: fields.get("created") ?? "",
    updated: fields.get("updated") ?? "",
    sources: arrays.get("sources") ?? [],
    related: arrays.get("related") ?? [],
    body: match[2].trim(),
  }
}
