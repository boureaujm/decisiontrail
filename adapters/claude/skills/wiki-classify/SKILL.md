---
name: Wiki Classify
description: Classify, deduplicate, and write durable project knowledge in the configured LLM wiki when memorizing information or reviewing wiki consistency.
---

## Capture rules

Write only when the fact is durable, generalizable, and explicitly worth keeping:

- The user explicitly disagrees with an agent's behavior, and that disagreement reveals a stable improvement.
- The information concerns the agent or the project durably — not a one-off task state.
- It is generalizable and useful for future exchanges.
- The user explicitly asked to keep it.

Never capture chronology, task state, session notes, secrets, credentials, raw file dumps, or unsupported conclusions.

## Format

- One line per fact. Ultra-concise, no prose.
- No sensitive data. No duplicates — merge similar entries.
- Keep only entries that are useful and still true.

## Storage

Do not write after every exchange by default. Capture only when a capture rule above is met.

## Workflow

1. Call `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status` to learn the configured root and available sections. Never hardcode `docs/.wiki` or another path.
2. Search with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" search` before creating a page. Read likely matches; update an existing page when new information extends it.
3. Choose one section and explain the choice:
   - `adr`: an explicit decision with its rationale. Use `## Context` and `## Decision`; add `## Alternatives` or `## Consequences` only when they carry non-obvious content. ADR status is `proposed`, `accepted`, or `superseded`.
   - `concepts`: reusable explanation of how a domain, feature, or mechanism works. Avoid chronological narration.
   - `architecture`: system boundaries, components, ownership, or data flows.
   - For additional sections, use configured section IDs and follow their configured hints.
4. Write one minimal page with a kebab-case title-derived slug. One sentence per heading; omit sections that add nothing. Frontmatter carries `title`, `type`, `status`, `created`, `updated`; add `tags` (max 2) and `related` only when they earn their place. Add `sources` only for the evidence that justifies the decision — never the files it impacts or changes; omit `sources` when the impact is app-wide. Write with the body on stdin: `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" write --section <id> --title "<title>" --mode create <<'EOF' … EOF`; never write files directly.
5. Report the page path, classification rationale, and any index changes.

## Deletion

For `/decisiontrail-delete`, identify candidates with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" search` or `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" list`, display them, and wait for explicit user approval. Delete only approved exact wiki-relative paths with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" delete --yes`; never delete indexes or unapproved matches. Report deleted and missing paths.

## Consistency review

For an audit, use `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" audit`, then read pages and compare substantive claims. Treat automated near-duplicate results as leads, not conclusions. Cite both pages for every proposed contradiction. Do not modify content during an audit.

## Templates

Read `references/templates.md` for section templates before drafting a new page.
