---
description: Analyze project wiki for contradictions, duplication, stale claims, and broken links
agent: wiki-auditor
subagent: true
---

Audit the configured project wiki for incoherence. Start with `wiki_status`, then run read-only `wiki_audit`, list and read all pages, and compare claims across pages. Report:

1. Direct contradictions with both paths and quoted claims.
2. Likely duplicate or overlapping pages, including near-duplicate signals.
3. Stale or unsupported claims, distinguishing evidence from suspicion.
4. Broken links, missing metadata, and index drift from `wiki_audit`.

Do not change wiki files. Do not treat a similarity score as proof of contradiction. If no issue is found, say so and state how many pages were reviewed.
