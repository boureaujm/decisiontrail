---
on:
  label_command:
    name: "agent:implement"
    events: [issues]

permissions:
  contents: read
  id-token: write

network:
  allowed:
    - defaults
    - node

engine:
  id: claude
  model-catalog: false
  auth:
    type: github-oidc
    provider: anthropic
    federation-rule-id: ${{ vars.ANTHROPIC_FEDERATION_RULE_ID }}
    organization-id: ${{ vars.ANTHROPIC_ORGANIZATION_ID }}
    service-account-id: ${{ vars.ANTHROPIC_SERVICE_ACCOUNT_ID }}
    workspace-id: ${{ vars.ANTHROPIC_WORKSPACE_ID }}

safe-outputs:
  create-pull-request:
    draft: true
---

Implement the change requested in the triggering issue.

Steps:

1. Read the issue title and body. Extract the requested change and any acceptance criteria. If the issue links files or functions, use them as the starting point.
2. Locate the files and symbols involved, and check callers before editing so a change does not break them.
3. Follow the repository conventions (AGENTS.md): English throughout, Conventional Commits, smallest complete change, no unrequested features.
4. Make the change and keep it minimal.
5. Verify locally: run `npm ci`, then `npm run check` (tsc --noEmit) and `npm test` (bun test). Fix anything you introduced.
6. If the request is ambiguous, incomplete, or looks unsafe, do NOT guess and do NOT open a pull request yet. Ask for clarification in a comment on the issue instead.
7. When the change is complete and verified, create the pull request with `create-pull-request`. Leave it as a draft; never mark it ready for review, never approve, never merge.
