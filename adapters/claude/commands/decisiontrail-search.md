---
description: Search the project wiki and answer with citations
---

Search the configured project wiki for:

$ARGUMENTS

Call `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status` first; use `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" search`, then `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" read` for the strongest matches. Answer from retrieved pages only and cite wiki-relative paths. Say clearly when the wiki has no relevant information; do not fill gaps with guesses.
