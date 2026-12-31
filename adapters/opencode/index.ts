import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { auditWiki, deletePages, diagnoseWiki, listPages, readPage, regenerateIndexes, resolveConfig, searchWiki, slugify, statusSummary, writePage } from "../../core/index"

type Input = Record<string, unknown>
type ToolContext = { sessionID: string; agent?: string; messageID: string; id: string }
type Executor = (input: Input, context: ToolContext) => Promise<unknown> | unknown

function text(result: unknown): { content: string } {
  return { content: typeof result === "string" ? result : JSON.stringify(result, null, 2) }
}

function register(editor: any, definition: {
  name: string
  description: string
  properties?: Record<string, unknown>
  required?: string[]
  execute: Executor
}): void {
  editor.add({
    name: definition.name,
    description: definition.description,
    input: {
      type: "object",
      properties: definition.properties ?? {},
      required: definition.required,
      additionalProperties: false,
    },
    options: { namespace: "wiki", codemode: true },
    execute: async (input, context) => text(await definition.execute((input ?? {}) as Input, context)),
  })
}

function string(input: Input, key: string, required = true): string {
  const value = input[key]
  if (typeof value !== "string" || (required && value.trim() === "")) {
    throw new Error(`"${key}" must be ${required ? "a non-empty " : "a "}string.`)
  }
  return value
}

function stringArray(input: Input, key: string): string[] | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`"${key}" must be an array of strings.`)
  }
  return value
}

export default Plugin.define({
  id: "decisiontrail",
  async setup(ctx) {
    const root = path.dirname(fileURLToPath(import.meta.url))
    const sharedRoot = path.resolve(root, "..", "..", "shared")
    const referenceFile = path.resolve(root, "..", "..", "config.json")
    const config = resolveConfig(ctx.options, ctx.location.directory, referenceFile)
    await registerSkills(ctx, sharedRoot)
    await registerCommands(ctx, sharedRoot)
    await ctx.permission.hook("evaluate", (event) => {
      if (event.action !== "wiki_delete" && event.action !== "wiki_overwrite") return
      // Custom plugin actions default to allow; force the native approval prompt for destructive operations.
      event.effect = "ask"
      event.message = event.action === "wiki_delete" ? "Delete wiki pages?" : "Overwrite this wiki page?"
    })
    await ctx.tool.transform((editor) => {
      editor.namespace({ name: "wiki", description: `Read and maintain the project wiki at ${config.directory}` })
      register(editor, {
        name: "status",
        description: "Show configured wiki root, sections, and page counts. Run before assuming any wiki path.",
        execute: () => statusSummary(config),
      })
      register(editor, {
        name: "write",
        description: "Create or explicitly update a wiki page. Regenerates its section index and the root index.",
        properties: {
          section: { type: "string", enum: config.sections.map((section) => section.id) },
          title: { type: "string" },
          body: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          status: { type: "string", enum: ["draft", "stable", "proposed", "accepted", "superseded"] },
          sources: { type: "array", items: { type: "string" } },
          related: { type: "array", items: { type: "string" } },
          slug: { type: "string" },
          mode: { type: "string", enum: ["create", "overwrite", "append"] },
        },
        required: ["section", "title", "body"],
        execute: async (input, context) => {
          const section = string(input, "section")
          const title = string(input, "title")
          const body = string(input, "body")
          const slug = slugify(typeof input.slug === "string" && input.slug ? input.slug : title)
          if (input.mode === "overwrite") {
            if (!config.sections.some((entry) => entry.id === section)) throw new Error(`Unknown wiki section "${section}".`)
            await ctx.permission.assert({
              sessionID: context.sessionID,
              agent: context.agent,
              source: { type: "tool", messageID: context.messageID, id: context.id },
              action: "wiki_overwrite",
              resources: [path.resolve(config.directory, section, `${slug}.md`)],
              metadata: { section, title, mode: "overwrite" },
            })
          }
          return writePage(config, {
            section,
            title,
            body,
            tags: stringArray(input, "tags"),
            status: input.status as never,
            sources: stringArray(input, "sources"),
            related: stringArray(input, "related"),
            slug: input.slug === undefined ? undefined : string(input, "slug"),
            mode: input.mode as never,
          })
        },
      })
      register(editor, {
        name: "read",
        description: "Read one wiki page by section/slug or relative .md path.",
        properties: { ref: { type: "string" } },
        required: ["ref"],
        execute: (input) => readPage(config, string(input, "ref")),
      })
      register(editor, {
        name: "list",
        description: "List wiki pages, optionally filtering by section, tag, or status.",
        properties: {
          section: { type: "string", enum: config.sections.map((section) => section.id) },
          tag: { type: "string" },
          status: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        execute: (input) => {
          const pages = listPages(config, input.section === undefined ? undefined : string(input, "section"))
            .filter((page) => input.tag === undefined || page.tags.includes(string(input, "tag")))
            .filter((page) => input.status === undefined || page.status === string(input, "status"))
            .slice(0, typeof input.limit === "number" ? Math.max(1, Math.min(input.limit, 100)) : 100)
          return pages.map(({ body: _body, ...page }) => page)
        },
      })
      register(editor, {
        name: "search",
        description: "Rank wiki pages by lexical relevance from a cached index (term postings plus a wikilink graph); returns paths, matched terms, snippets, and inbound links.",
        properties: {
          query: { type: "string" },
          section: { type: "string", enum: config.sections.map((section) => section.id) },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        required: ["query"],
        execute: (input) => searchWiki(config, {
          query: string(input, "query"),
          section: input.section === undefined ? undefined : string(input, "section"),
          limit: typeof input.limit === "number" ? input.limit : undefined,
        }),
      })
      register(editor, {
        name: "index",
        description: "Regenerate generated wiki indexes, optionally for one section.",
        properties: { section: { type: "string", enum: config.sections.map((section) => section.id) } },
        execute: (input) => {
          const section = input.section === undefined ? undefined : string(input, "section")
          if (section && !config.sections.some((entry) => entry.id === section)) throw new Error(`Unknown section "${section}".`)
          regenerateIndexes(config, section)
          return { regenerated: section ?? "all", root: config.directory }
        },
      })
      register(editor, {
        name: "delete",
        description: "Delete explicitly approved wiki pages by exact wiki-relative paths. Regenerates indexes.",
        properties: { refs: { type: "array", items: { type: "string" }, minItems: 1 } },
        required: ["refs"],
        execute: async (input, context) => {
          const refs = input.refs
          if (!Array.isArray(refs) || !refs.every((ref) => typeof ref === "string")) throw new Error('"refs" must be an array of strings.')
          if (refs.length === 0) throw new Error("refs must be a non-empty array of wiki-relative paths.")
          if (refs.some((ref) => ref.trim() === "")) throw new Error("Every ref must be a non-empty wiki-relative path.")
          const resources = refs.map((ref) => {
            const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.md$/, "")
            const resource = path.resolve(config.directory, `${normalized}.md`)
            const relative = path.relative(config.directory, resource)
            if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
              throw new Error("Wiki path escapes the configured wiki root.")
            }
            return resource
          })
          await ctx.permission.assert({
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
            action: "wiki_delete",
            resources,
            metadata: { refs },
          })
          return deletePages(config, refs)
        },
      })
      register(editor, {
        name: "audit",
        description: "Check metadata, duplicate/near-duplicate pages, broken wiki links, orphan pages, and generated-index drift. Read-only.",
        execute: () => auditWiki(config),
      })
      register(editor, {
        name: "doctor",
        description: "Diagnose setup and wiki problems: effective root and sections, filesystem access, index cache health, and stale mutation locks. Read-only.",
        execute: () => diagnoseWiki(config),
      })
    })
  },
})

function readMarkdown(file: string): { frontmatter: Record<string, string>; content: string } {
  const source = fs.readFileSync(file, "utf8")
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/)
  if (!match) return { frontmatter: {}, content: source.trim() }
  const frontmatter: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^([\w-]+):\s*(.*)$/)
    if (item) frontmatter[item[1]] = item[2]
  }
  return { frontmatter, content: match[2].trim() }
}

async function registerSkills(ctx: any, root: string): Promise<void> {
  await ctx.skill.transform((editor) => {
    for (const id of ["feedback-policy", "wiki-classify"]) {
      const file = path.join(root, "skills", id, "SKILL.md")
      const { frontmatter, content } = readMarkdown(file)
      editor.add({ id: id as never, name: frontmatter.name ?? id, description: frontmatter.description ?? "", path: file as never, content })
    }
  })
}

async function registerCommands(ctx: any, root: string): Promise<void> {
  await ctx.command.transform((editor) => {
    for (const name of ["decisiontrail-add", "decisiontrail-audit", "decisiontrail-delete", "decisiontrail-search"]) {
      const { frontmatter, content } = readMarkdown(path.join(root, "commands", `${name}.md`))
      const role = frontmatter.agent ? `\n\nAct as the ${frontmatter.agent} subagent.\n` : ""
      editor.add({
        name,
        description: frontmatter.description,
        execute: async ({ sessionID, prompt, delivery }) => {
          await ctx.session.prompt({ ...prompt, sessionID, text: `${role}${content}\n\n${prompt.text}`, delivery })
        },
      })
    }
  })
}
