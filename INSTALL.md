# decisiontrail installation

Requirements: Node.js 22 or newer, npm, and Claude Code or OpenCode installed.
The `decisiontrail` package must be published to npm and reachable from the
configured registry. No GitHub access or plugin marketplace is required.

## OpenCode

Run the installer:

```sh
npx decisiontrail connect opencode
```

The installer runs `opencode plugin add decisiontrail@latest` and adds the
published npm package to OpenCode's global configuration. OpenCode checks and
updates the unpinned package automatically. To preview changes first, add
`--dry-run`:

```sh
npx decisiontrail connect opencode --dry-run
```

decisiontrail provides `wiki` tools and `/decisiontrail-*` commands.

## Claude Code

Install the native Claude Code plugin and CLI:

```sh
npx decisiontrail connect claude
```

The installer copies the plugin, its reference config, and a bundled CLI to
`~/.claude/skills/decisiontrail`. Claude Code loads it as a user-level
skills-directory plugin; the plugin invokes its CLI from that folder, so no
global `decisiontrail` install or PATH entry is required. The `node` command must
still be available to Claude Code's Bash shell. Restart Claude Code, or run
`/reload-plugins` in an existing session.

The plugin also registers a `Stop` hook (`adapters/claude/hooks/hooks.json`) that
runs `decisiontrail stop-hook` at the end of each agent turn. `Stop` was chosen
over `SessionEnd` because only `Stop` can feed an instruction back into a still-active
turn (via its `block` decision) so the agent itself can judge what happened and call
`decisiontrail write`; `SessionEnd` fires after the conversation has ended, cannot
prompt the agent to act, and has a very short default timeout (~1.5s, which
`CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` can extend, but only via host
configuration the plugin does not control). The hook asks the agent to capture
durable knowledge (an ADR, a concept, an architecture note, durable feedback) through
the normal `search` then `write --mode create` flow, or do nothing if there is
nothing to capture; it never writes the wiki itself. It reads `stop_hook_active`
from the hook's JSON input to avoid re-blocking its own turn.

To update the Claude plugin and CLI, rerun the command after publishing a new
version. The installer only replaces a plugin directory it previously installed
and refuses to overwrite local edits or unmanaged files. Preview the operations
with:

```sh
npx decisiontrail connect claude --dry-run
```

If an installation is interrupted, a later run may report the lock file path.
Remove that file only after confirming no decisiontrail install is still running.

The older `decisiontrail install <opencode|claude>` command remains an alias for
`connect`.

## Add project guidance

Add the relevant block to the consuming project's `AGENTS.md` for OpenCode or
`CLAUDE.md` for Claude Code. The guidance tells the agent to discover the
configured wiki before using it, search before writing, and avoid editing wiki
files or the generated index directly.

### OpenCode: `AGENTS.md`

```md
## Project wiki (decisiontrail)

Use the project wiki for concise, durable project knowledge.
- Start with `wiki_status`; never assume the wiki path or sections.
- Search with `wiki_search` before answering from or adding to the wiki.
- Read relevant pages with `wiki_read`.
- Write only with `wiki_write`; use `create` for new pages and overwrite or
  append only when explicitly requested.
- Use the configured section that fits: `adr`, `concepts`, `architecture`, or
  `feedback`.
- Keep pages concise and cite supporting sources when relevant.
- Never edit wiki Markdown or `.index.json` directly; the index is a cache.
```

### Claude Code: `CLAUDE.md`

```md
## Project wiki (decisiontrail)

Use the bundled decisiontrail CLI through Bash for concise, durable project knowledge.
- Run `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status` first; never assume the wiki path or sections.
- Search with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" search` before answering from or adding to the wiki.
- Read relevant pages with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" read`.
- Write only with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" write`; use `--mode create` for new pages and
  `--mode overwrite` or `--mode append` only when explicitly requested.
- Use the configured section that fits: `adr`, `concepts`, `architecture`, or
  `feedback`.
- Keep pages concise and cite supporting sources when relevant.
- Never edit wiki Markdown or `.index.json` directly; the index is a cache.
```

## Configure the project wiki

Create `.decisiontrail.json` at the consuming project's root. Omitted values
use the defaults shown here:

```json
{
  "root": "./docs",
  "dir": ".wiki",
  "sections": [
    {
      "id": "adr",
      "title": "ADRs",
      "hint": "Decisions with rationale and alternatives"
    },
    {
      "id": "concepts",
      "title": "Concepts",
      "hint": "Durable explanations of how things work"
    },
    {
      "id": "architecture",
      "title": "Architecture",
      "hint": "System shape, boundaries, and data flows"
    },
    {
      "id": "feedback",
      "title": "Feedback",
      "hint": "Durable agent-behavior rules and personal preferences"
    }
  ]
}
```

`root` is resolved from the project directory. `dir` must be one directory
name. `sections` replaces the default section list when provided.
`.decisiontrail.json` overrides the reference config per key. OpenCode plugin
options in `opencode.json` have the highest precedence.

The wiki defaults to `docs/.wiki`. Its `.index.json` file is a rebuildable
search cache. For the default `.wiki` directory, add this to the consuming
project's `.gitignore`:

```gitignore
**/.wiki/.index.json
```

If you configure a different wiki directory, ignore its `.index.json` path
instead.

## Claude CLI examples

The bundled Claude CLI commands are `status`, `search`, `read`, `list`, `write`,
`index`, `delete`, and `audit`. Run them through the plugin-local bundle:

```sh
node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status
node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" search "deployment architecture"
node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" write --section concepts --title "Deployment overview" --mode create <<'EOF'
Describe the durable deployment architecture here.
EOF
```

`write` reads the page body from standard input. The default `create` mode
refuses to overwrite an existing page.
