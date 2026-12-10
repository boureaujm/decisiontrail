---
description: List wiki entries matching a reference or criteria, then wait for explicit approval before deletion
agent: wiki-librarian
subagent: true
---

Find wiki entries to delete for:

$ARGUMENTS

Call `wiki_status`, then use `wiki_search` and/or `wiki_list` to identify candidates by exact reference, section, tag, status, or query. Display a numbered list with title, path, status, updated date, and a one-line reason each matches. Stop and ask the user to approve exact paths or numbers. Do not call `wiki_delete` yet.

After the user explicitly approves a subset, call `wiki_delete` only with those exact wiki-relative paths. Never delete an unapproved path, an index, or a page outside the configured wiki. Report deleted paths, missing paths, and regenerated indexes.
