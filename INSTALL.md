# decisiontrail installation

These instructions assume decisiontrail is hosted in the private repository
`boureaujm/decisiontrail`. You need Git credentials that can access it.

## OpenCode

Run the target-aware installer from the private repository:

```sh
npx --yes --package=git+ssh://git@github.com/boureaujm/decisiontrail.git#main -- decisiontrail install opencode
```

The installer runs `opencode plugin add` and adds decisiontrail to OpenCode's
global configuration. To preview changes first, add `--dry-run`:

```sh
npx --yes --package=git+ssh://git@github.com/boureaujm/decisiontrail.git#main -- decisiontrail install opencode --dry-run
```

decisiontrail provides `wiki` tools and `/decisiontrail-*` commands.

## Claude Code

Install the agents, commands, skills, and CLI directly; no Claude marketplace is
required:

```sh
npx --yes --package=git+ssh://git@github.com/boureaujm/decisiontrail.git#main -- decisiontrail install claude
```

The installer globally installs the `decisiontrail` CLI from the same private
repository and copies namespaced Claude components to the user-level
`~/.claude/agents`, `~/.claude/commands`, and `~/.claude/skills` directories.
It refuses to overwrite different files already at those destinations. Preview
the operations with:

```sh
npx --yes --package=git+ssh://git@github.com/boureaujm/decisiontrail.git#main -- decisiontrail install claude --dry-run
```

GitHub SSH access is required because the repository is private. Restart Claude
Code after installation to load the new components.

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

Use the decisiontrail CLI through Bash for concise, durable project knowledge.
- Run `decisiontrail status` first; never assume the wiki path or sections.
- Search with `decisiontrail search` before answering from or adding to the wiki.
- Read relevant pages with `decisiontrail read`.
- Write only with `decisiontrail write`; use `--mode create` for new pages and
  `--mode overwrite` or `--mode append` only when explicitly requested.
- Use the configured section that fits: `adr`, `concepts`, `architecture`, or
  `feedback`.
- Keep pages concise and cite supporting sources when relevant.
- Never edit wiki Markdown or `.index.json` directly; the index is a cache.
```

## Configure the project wiki

Create `.memorize.json` at the consuming project's root. Omitted values use
the defaults shown here:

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
`.opencode/memorize.json` remains supported as a lower-priority legacy
fallback; `.memorize.json` overrides it per key. OpenCode plugin options in
`opencode.json` have the highest precedence.

The wiki defaults to `docs/.wiki`. Its `.index.json` file is a rebuildable
search cache. For the default `.wiki` directory, add this to the consuming
project's `.gitignore`:

```gitignore
**/.wiki/.index.json
```

If you configure a different wiki directory, ignore its `.index.json` path
instead.

## CLI examples

The Claude CLI commands are `status`, `search`, `read`, `list`, `write`,
`index`, `delete`, and `audit`. For example:

```sh
decisiontrail status
decisiontrail search "deployment architecture"
decisiontrail write --section concepts --title "Deployment overview" --mode create <<'EOF'
Describe the durable deployment architecture here.
EOF
```

`write` reads the page body from standard input. The default `create` mode
refuses to overwrite an existing page.
