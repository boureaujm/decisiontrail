#!/usr/bin/env bun
// Generate the Claude Code plugin surface from the canonical shared/ markdown,
// copy the reference config, and build the CLI bundle. shared/ is the single
// source of truth; this script derives the `memorize` CLI wording (and the
// Claude-specific frontmatter) from the OpenCode-shaped `wiki_*` sources.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SHARED = path.join(ROOT, "shared")
const CLAUDE = path.join(ROOT, "adapters", "claude")
const STAGING_ROOT = fs.mkdtempSync(path.join(path.dirname(CLAUDE), ".claude-build-"))
const STAGING = path.join(STAGING_ROOT, "new")
const BACKUP = path.join(STAGING_ROOT, "previous")

const CLAUDE_CLI =
  'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js"'
const WRITE_INSTRUCTION =
  `Write with the body on stdin: \`${CLAUDE_CLI} write --section <id> --title "<title>" --mode create <<'EOF' … EOF\`; never write files directly.`

// Order matters: whole phrases before their constituent tool tokens.
const REPLACEMENTS: Array<[string, string]> = [
  ["Use `wiki_write`; never write files directly.", WRITE_INSTRUCTION],
  ["the `wiki` tools", `the local \`${CLAUDE_CLI}\` CLI through Bash`],
  ["the wiki read/list tools", `\`${CLAUDE_CLI} read\` and \`${CLAUDE_CLI} list\``],
  ["`wiki_status`", `\`${CLAUDE_CLI} status\``],
  ["`wiki_write`", `\`${CLAUDE_CLI} write\``],
  ["`wiki_read`", `\`${CLAUDE_CLI} read\``],
  ["`wiki_list`", `\`${CLAUDE_CLI} list\``],
  ["`wiki_search`", `\`${CLAUDE_CLI} search\``],
  ["`wiki_audit`", `\`${CLAUDE_CLI} audit\``],
  ["`wiki_delete`", `\`${CLAUDE_CLI} delete --yes\``],
]

function applyReplacements(text: string): string {
  let out = text
  for (const [from, to] of REPLACEMENTS) out = out.split(from).join(to)
  return out
}

// kind: "agents" | "commands" | "skills" — decides how the frontmatter is remapped.
function transformFile(source: string, kind: string): string {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return applyReplacements(source) // references/*.md and any bare prose
  const [, frontmatter, body] = match
  let lines = frontmatter.split(/\r?\n/)
  if (kind === "agents") {
    lines = [...lines.filter((line) => line.startsWith("description:")), "tools: Read, Grep, Glob, Bash"]
  } else if (kind === "commands") {
    lines = lines.filter((line) => line.startsWith("description:"))
  }
  return `---\n${lines.join("\n")}\n---\n${applyReplacements(body)}`
}

function kindOf(rel: string): string {
  if (rel.startsWith("agents")) return "agents"
  if (rel.startsWith("commands")) return "commands"
  return "skills"
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

try {
  fs.cpSync(CLAUDE, STAGING, { recursive: true })
  for (const dir of ["agents", "commands", "skills", "dist"]) {
    // Remove leftovers when a shared source file is renamed or deleted.
    fs.rmSync(path.join(STAGING, dir), { recursive: true, force: true })
  }

  for (const file of walk(SHARED)) {
    const rel = path.relative(SHARED, file)
    const dest = path.join(STAGING, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (file.endsWith(".md")) {
      fs.writeFileSync(dest, transformFile(fs.readFileSync(file, "utf8"), kindOf(rel)), "utf8")
    } else {
      fs.copyFileSync(file, dest)
    }
  }

  fs.copyFileSync(path.join(ROOT, "config.json"), path.join(STAGING, "config.json"))
  const cliOutput = path.join(STAGING, "dist", "cli.js")
  fs.mkdirSync(path.dirname(cliOutput), { recursive: true })

  const proc = Bun.spawnSync({
    cmd: ["bun", "build", "adapters/claude/src/cli.ts", "--target=node", `--outfile=${cliOutput}`],
    cwd: ROOT,
  })
  if (proc.stdout.length) process.stdout.write(proc.stdout)
  if (proc.stderr.length) process.stderr.write(proc.stderr)
  if (proc.exitCode !== 0) throw new Error("Claude CLI build failed.")

  fs.renameSync(CLAUDE, BACKUP)
  try {
    fs.renameSync(STAGING, CLAUDE)
  } catch (error) {
    fs.renameSync(BACKUP, CLAUDE)
    throw error
  }
} finally {
  fs.rmSync(STAGING_ROOT, { recursive: true, force: true })
}
