#!/usr/bin/env node
// Claude Code entry point: one CLI for the wiki tools, called through Bash.
// Shares the core in ../../src with the OpenCode plugin; only the surface differs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditWiki,
  deletePages,
  diagnoseWiki,
  flushWikiIndexPersistence,
  listPages,
  previewDeletePages,
  readPage,
  regenerateIndexes,
  resolveConfig,
  searchWiki,
  statusSummary,
  writePage,
  type WikiConfig,
  type WriteMode,
} from "../../../core/index";
import { installTarget } from "./installer";

const USAGE = `usage: decisiontrail <command> [options]

connect <opencode|claude> [--dry-run]
install <opencode|claude> [--dry-run] (alias)
status
  search <query> [--section id] [--limit n]
  read <section/slug | section/slug.md>
  list [--section id] [--tag t] [--status s] [--limit n]
  write --section id --title "t" [--mode create|overwrite|append] [--status s]
        [--tags a,b] [--sources a,b] [--related a,b] [--slug s]    body on stdin
  index [--section id]
  delete <path.md> [more paths...] [--dry-run] [--yes]
    without --yes, lists what would be deleted and deletes nothing;
    --dry-run always previews, even alongside --yes
  audit
  doctor
  stop-hook (invoked by the Claude Code Stop hook; reads hook JSON on stdin)`;

// Claude Code's own CLI invocation form, as used throughout the bundled
// agents/commands/skills (see scripts/build-claude.ts's CLAUDE_CLI constant).
const CLI_INVOCATION = 'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js"';

class UsageError extends Error {}

function packageRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth++) {
    if (
      fs.existsSync(path.join(directory, "package.json")) &&
      fs.existsSync(path.join(directory, "adapters", "claude"))
    ) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new UsageError("connect and install must be run through npx decisiontrail from the npm package.");
}

function parseArgs(
  argv: string[],
  booleanFlags: ReadonlySet<string> = new Set(),
): {
  positional: string[];
  flags: Map<string, string>;
} {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (booleanFlags.has(name)) {
      flags.set(name, "true");
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new UsageError(`option ${arg} needs a value.`);
    flags.set(name, value);
    index++;
  }
  return { positional, flags };
}

// Flags parsed without a following value, per command.
const BOOLEAN_FLAGS: Record<string, ReadonlySet<string>> = {
  delete: new Set(["dry-run", "yes"]),
};

function list(value: string | undefined): string[] | undefined {
  return value === undefined
    ? undefined
    : value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function required(flags: Map<string, string>, key: string): string {
  const value = flags.get(key);
  if (!value) throw new UsageError(`--${key} is required.`);
  return value;
}

function parseLimit(flags: Map<string, string>, max: number): number | undefined {
  const value = flags.get("limit");
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw new UsageError(`--limit must be an integer between 1 and ${max}.`);
  }
  return limit;
}

function readStdin(): string {
  if (process.stdin.isTTY)
    throw new UsageError(
      "write expects the page body on stdin (heredoc or pipe).",
    );
  const body = fs.readFileSync(0, "utf8");
  if (body.trim() === "")
    throw new UsageError("write got an empty body on stdin.");
  return body;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function pageLine(page: {
  path: string;
  status: string;
  title: string;
  tags: string[];
}): string {
  const tags = page.tags.length ? ` [${page.tags.join(",")}]` : "";
  return `${page.path} | ${page.status} | ${page.title}${tags}`;
}

function install(args: string[]): void {
  const [target, ...flags] = args;
  const unknown = flags.find((flag) => flag !== "--dry-run");
  if (unknown) throw new UsageError(`unknown install option "${unknown}".`);
  for (const line of installTarget(target, packageRoot(), {
    dryRun: flags.includes("--dry-run"),
  })) {
    console.log(line);
  }
}

function run(
  config: WikiConfig,
  command: string,
  positional: string[],
  flags: Map<string, string>,
): string {
  switch (command) {
    case "status":
      return json(statusSummary(config));

    case "search": {
      const query = positional.join(" ");
      if (!query) throw new UsageError("search needs a query.");
      return searchWiki(config, {
        query,
        section: flags.get("section"),
        limit: parseLimit(flags, 50),
      })
        .map((hit) => json(hit))
        .join("\n");
    }

    case "read": {
      if (!positional[0])
        throw new UsageError("read needs a section/slug reference.");
      const page = readPage(config, positional[0]);
      return `${pageLine(page)}\n\n${page.body}`;
    }

    case "list": {
      const limit = parseLimit(flags, 100) ?? 100;
      const tag = flags.get("tag");
      const status = flags.get("status");
      return listPages(config, flags.get("section"))
        .filter((page) => tag === undefined || page.tags.includes(tag))
        .filter((page) => status === undefined || page.status === status)
        .slice(0, limit)
        .map(({ body: _body, ...page }) => pageLine(page))
        .join("\n");
    }

    case "write": {
      const result = writePage(config, {
        section: required(flags, "section"),
        title: required(flags, "title"),
        body: readStdin(),
        mode: flags.get("mode") as WriteMode | undefined,
        status: flags.get("status") as never,
        tags: list(flags.get("tags")),
        sources: list(flags.get("sources")),
        related: list(flags.get("related")),
        slug: flags.get("slug"),
      });
      return json(result);
    }

    case "index": {
      const section = flags.get("section");
      regenerateIndexes(config, section);
      return json({ regenerated: section ?? "all", root: config.directory });
    }

    case "delete": {
      if (positional.length === 0)
        throw new UsageError("delete needs at least one wiki-relative path.");
      const dryRun = flags.get("dry-run") === "true";
      const confirmed = flags.get("yes") === "true";
      if (dryRun || !confirmed) {
        const preview = previewDeletePages(config, positional);
        return json({ ...preview, confirmed: false });
      }
      return json({ ...deletePages(config, positional), confirmed: true });
    }

    case "audit":
      return json(auditWiki(config));

    case "doctor":
      return json(diagnoseWiki(config));

    default:
      throw new UsageError(`unknown command "${command}".`);
  }
}

// Claude Code's Stop hook input (JSON on stdin); only the field we need.
interface StopHookInput {
  stop_hook_active?: boolean;
}

// Invoked as the plugin's Stop hook (see adapters/claude/hooks/hooks.json), once per
// agent turn. The CLI itself can only detect, not judge, durable knowledge, so this
// asks the agent — which just saw the turn's work — to capture it through the normal
// `write` command, or do nothing. `stop_hook_active` is Claude Code's own signal that
// this Stop event was caused by this hook's own prior block; honoring it stops the
// hook from blocking the agent's turn forever.
function stopHook(): void {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }

  let input: StopHookInput = {};
  try {
    input = raw ? (JSON.parse(raw) as StopHookInput) : {};
  } catch {
    return; // malformed hook input: say nothing rather than guess
  }
  if (input.stop_hook_active) return;

  const reason = [
    "Before finishing, check whether this turn produced durable project knowledge worth",
    "recording in the wiki: a decision with rationale (ADR), a concept worth explaining,",
    "an architecture change, or a durable feedback/preference.",
    `If so, run \`${CLI_INVOCATION} status\` for the configured sections, search first with`,
    `\`${CLI_INVOCATION} search "<topic>"\` to avoid duplicating an existing page, then capture`,
    `it concisely with \`${CLI_INVOCATION} write --section <id> --title "<title>" --mode create\``,
    "(page body on stdin). Never write wiki files directly.",
    "If nothing durable happened this turn, do nothing and invent nothing.",
  ].join(" ");

  console.log(JSON.stringify({ decision: "block", reason }));
}

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    return;
  }

  let config: WikiConfig | undefined;
  try {
    if (command === "install" || command === "connect") {
      install(rest);
      return;
    }
    if (command === "stop-hook") {
      stopHook();
      return;
    }
    const { positional, flags } = parseArgs(rest, BOOLEAN_FLAGS[command] ?? new Set());
    // Claude Code runs the CLI from the project; CLAUDE_PROJECT_DIR is the authority when set.
    // The reference config ships next to the built cli.js (one directory up from src/ or dist/).
    config = resolveConfig(
      undefined,
      process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "config.json"),
    );
    const output = run(config, command, positional, flags);
    if (output) console.log(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`decisiontrail: ${message}`);
    if (error instanceof UsageError) console.error(USAGE);
    process.exitCode = 1;
  } finally {
    // The index is persisted on a debounced timer; flush it or the process exits without writing.
    if (config) flushWikiIndexPersistence(config);
  }
}

main();
