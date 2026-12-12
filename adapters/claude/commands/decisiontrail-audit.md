---
description: Analyze project wiki for contradictions, duplication, stale claims, and broken links
---

Audit the configured project wiki for incoherence. Start with `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status`, then run read-only `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" audit`, list and read all pages, and compare claims across pages. Report:

1. Direct contradictions with both paths and quoted claims.
2. Likely duplicate or overlapping pages, including near-duplicate signals.
3. Stale or unsupported claims, distinguishing evidence from suspicion.
4. Broken links, missing metadata, and index drift from `node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" audit`.

Do not change wiki files. Do not treat a similarity score as proof of contradiction. If no issue is found, say so and state how many pages were reviewed.
