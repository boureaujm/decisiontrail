import fs from "node:fs"
import path from "node:path"

export interface WikiSection {
  id: string
  title: string
  hint?: string
}

export interface WikiConfig {
  root: string
  directory: string
  sections: WikiSection[]
}

function contains(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function canonicalPath(target: string): string {
  let current = path.resolve(target)
  const missing: string[] = []
  for (;;) {
    try {
      fs.lstatSync(current)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missing.unshift(path.basename(current))
      current = parent
      continue
    }
    return path.resolve(fs.realpathSync(current), ...missing)
  }
}

/** Resolve a wiki path only when its existing symlink chain stays inside the configured project wiki. */
export function resolveWikiPath(config: WikiConfig, relative: string): string {
  const projectRoot = path.resolve(config.root)
  const wikiRoot = path.resolve(config.directory)
  const target = path.resolve(wikiRoot, relative)
  if (!contains(projectRoot, wikiRoot) || !contains(wikiRoot, target)) {
    throw new Error("Wiki path escapes the configured wiki root.")
  }

  const canonicalProjectRoot = canonicalPath(projectRoot)
  const canonicalWikiRoot = canonicalPath(wikiRoot)
  const canonicalTarget = canonicalPath(target)
  if (!contains(canonicalProjectRoot, canonicalWikiRoot) || !contains(canonicalWikiRoot, canonicalTarget)) {
    throw new Error("Wiki path escapes the configured wiki root.")
  }
  return target
}

type Options = Record<string, unknown>

const DEFAULT_SECTIONS: WikiSection[] = [
  { id: "adr", title: "ADRs", hint: "Decisions with rationale and alternatives" },
  { id: "concepts", title: "Concepts", hint: "Durable explanations of how things work" },
  { id: "architecture", title: "Architecture", hint: "System shape, boundaries, and data flows" },
  { id: "feedback", title: "Feedback", hint: "Durable agent-behavior rules and personal preferences" },
]

const ALLOWED_OPTIONS = new Set(["root", "dir", "sections"])
const SECTION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function invalid(source: string, message: string): never {
  throw new Error(`decisiontrail configuration in ${source}: ${message}`)
}

/** Read one config layer. A missing file contributes nothing; a malformed one is fatal. */
function readLayer(file: string): Options {
  if (!fs.existsSync(file)) return {}

  let text: string
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    return invalid(file, `cannot be read (${(error as Error).message}).`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return invalid(file, `is not valid JSON (${(error as Error).message}).`)
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return invalid(file, "must be a JSON object.")
  }
  return parsed as Options
}

/**
 * Merge config layers, lowest precedence first, key by key so a partial override stays
 * partial. Records which file supplied each key so validation errors name the right file.
 */
function merge(layers: { file: string }[]): Map<string, { value: unknown; source: string }> {
  const merged = new Map<string, { value: unknown; source: string }>()
  for (const { file } of layers) {
    for (const [key, value] of Object.entries(readLayer(file))) {
      if (!ALLOWED_OPTIONS.has(key)) {
        invalid(file, `unknown option "${key}". Accepted keys: root, dir, sections.`)
      }
      merged.set(key, { value, source: file })
    }
  }
  return merged
}

function resolveRoot(merged: Map<string, { value: unknown; source: string }>): string {
  const entry = merged.get("root")
  if (!entry) return "./docs"
  if (typeof entry.value !== "string" || entry.value.trim().length === 0) {
    invalid(entry.source, '"root" must be a non-empty path string.')
  }
  return entry.value
}

function resolveDirectory(merged: Map<string, { value: unknown; source: string }>): string {
  const entry = merged.get("dir")
  if (!entry) return ".wiki"
  const value = entry.value
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    invalid(entry.source, '"dir" must be one directory name (no separators, ".", or "..").')
  }
  return value
}

function resolveSections(merged: Map<string, { value: unknown; source: string }>): WikiSection[] {
  const entry = merged.get("sections")
  if (!entry) return DEFAULT_SECTIONS
  const source = entry.source

  if (!Array.isArray(entry.value) || entry.value.length === 0) {
    invalid(source, '"sections" must be a non-empty array.')
  }

  const ids = new Set<string>()
  return (entry.value as unknown[]).map((section, index): WikiSection => {
    if (section === null || typeof section !== "object" || Array.isArray(section)) {
      invalid(source, `sections[${index}] must be an object with id and title.`)
    }
    const value = section as Record<string, unknown>
    for (const key of Object.keys(value)) {
      if (!["id", "title", "hint"].includes(key)) invalid(source, `sections[${index}] has unknown key "${key}".`)
    }
    if (typeof value.id !== "string" || !SECTION_ID.test(value.id)) {
      invalid(source, `sections[${index}].id must match ${SECTION_ID}.`)
    }
    if (ids.has(value.id)) invalid(source, `duplicate section id "${value.id}".`)
    ids.add(value.id)
    if (typeof value.title !== "string" || value.title.trim() === "") {
      invalid(source, `sections[${index}].title must be a non-empty string.`)
    }
    if (value.hint !== undefined && typeof value.hint !== "string") {
      invalid(source, `sections[${index}].hint must be a string when provided.`)
    }
    return { id: value.id, title: value.title, ...(value.hint === undefined ? {} : { hint: value.hint as string }) }
  })
}

/**
 * Resolve the wiki layout for one project. Layers, lowest precedence first:
 * the plugin's own `config.json`, the legacy `.opencode/memorize.json`, the
 * project's `.memorize.json`, then `opencode.json` plugin options. Paths resolve
 * against the project directory, so every project keeps its own wiki under a
 * shared plugin.
 */
export function resolveConfig(options: unknown, projectDirectory: string | undefined, referenceFile: string): WikiConfig {
  if (!projectDirectory) invalid("config", "No project directory was provided.")
  if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
    invalid("opencode.json", "plugin options must be an object.")
  }

  const legacyProjectConfig = path.join(projectDirectory, ".opencode", "memorize.json")
  const projectConfig = path.join(projectDirectory, ".memorize.json")
  const merged = merge([
    { file: referenceFile },
    { file: legacyProjectConfig },
    { file: projectConfig },
  ])
  for (const [key, value] of Object.entries((options ?? {}) as Options)) {
    if (!ALLOWED_OPTIONS.has(key)) {
      invalid("opencode.json", `unknown option "${key}". Accepted keys: root, dir, sections.`)
    }
    merged.set(key, { value, source: "opencode.json" })
  }

  const root = resolveRoot(merged)
  const directory = resolveDirectory(merged)
  const sections = resolveSections(merged)

  const resolvedRoot = path.resolve(projectDirectory, root)
  return { root: resolvedRoot, directory: path.join(resolvedRoot, directory), sections }
}
