# decisiontrail
Project wiki plugin for OpenCode and Claude Code.

See [INSTALL.md](INSTALL.md) for private-repository installation, project
guidance snippets, and JSON configuration.

Source repository: [boureaujm/decisiontrail](https://github.com/boureaujm/decisiontrail)
(private).

One engine, two thin adapters:

- `core/` — platform-agnostic wiki engine (config, store, parse, search, index).
- `shared/` — canonical markdown (agents, commands, skills), single source of truth.
- `adapters/opencode/` — OpenCode plugin entry, registers the `wiki` tools.
- `adapters/claude/` — Claude Code plugin (`.claude-plugin`) with the `decisiontrail` CLI.

## Local development (OpenCode)
Load this checkout from OpenCode's global config by pointing `plugins` at the
OpenCode adapter:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/decisiontrail/adapters/opencode"]
}
```
Do not also add this checkout as a project package (`{"package":"./"}`) when
it is already loaded globally; that creates a duplicate plugin entry.

The plugin registers the `wiki` tools, `/decisiontrail-*` commands, and bundled
skills. The command prompts embed their librarian/auditor roles because the
OpenCode V2 plugin API currently lets plugins transform existing agents but
does not provide `agent.add`.

## Claude Code
decisiontrail installs Claude Code agents, commands, skills, and its CLI
directly; no Claude marketplace is required. Generate the adapter from shared
sources with:

```sh
npm run build
```

This derives the Claude Code components from `shared/`, copies the reference
`config.json`, and builds `adapters/claude/dist/cli.js`. See
[INSTALL.md](INSTALL.md) for host setup.

## Search index
`wiki_search` and `wiki_audit` run against a derived index at `docs/.wiki/.index.json`
(term postings, page metadata, and the `[[wikilink]]` graph). It refreshes
incrementally from file mtimes, so large wikis skip re-reading and re-tokenizing
every page on every call, and searches score exact terms instead of substrings.
Index snapshots are debounced and atomically replaced; Markdown remains source
of truth, so an interrupted cache write is harmless. A page write regenerates
only its section's Markdown index plus the root index. The JSON file is a cache,
not data: add it to `.gitignore`, delete it freely, and it rebuilds automatically.

## Development
```sh
npm install
npm run check   # tsc --noEmit
npm test        # bun test
npm run build   # generate Claude surface + build the CLI
```
Source: https://opencode.ai/v2/docs/build/plugins
