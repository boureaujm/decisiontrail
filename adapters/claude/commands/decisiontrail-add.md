---
description: Classify and save durable information in the project wiki
---

Capture this information in the configured project wiki:

$ARGUMENTS

Load the `wiki-classify` skill. Start with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status`; never assume a wiki path. Search before creating to avoid duplicates. Classify, synthesize durable knowledge, cite sources, then use `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" write` with mode `create` or explicitly chosen `append`/`overwrite`. Report classification rationale, saved path, and index changes. Ask a concise question instead of inventing missing decision context for an ADR.
