---
description: Classify and save durable information in the project wiki
agent: wiki-librarian
subagent: true
---

Capture this information in the configured project wiki:

$ARGUMENTS

Load the `wiki-classify` skill. Start with `wiki_status`; never assume a wiki path. Search before creating to avoid duplicates. Classify, synthesize durable knowledge, cite sources, then use `wiki_write` with mode `create` or explicitly chosen `append`/`overwrite`. Report classification rationale, saved path, and index changes. Ask a concise question instead of inventing missing decision context for an ADR.
