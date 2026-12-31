import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import plugin from "../adapters/opencode/index"
import { readPage } from "../core/store"

interface ToolDefinition {
  name: string
  description?: string
  input?: { required?: string[] }
  execute?: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<{ content: string }>
}
interface CommandDefinition {
  name: string
  description?: string
  execute?: (input: {
    sessionID: string
    prompt: { text: string; [key: string]: unknown }
    delivery: "steer" | "queue"
  }) => Promise<void>
}
interface Collected {
  tools: ToolDefinition[]
  skills: Array<{ id: string }>
  commands: CommandDefinition[]
  promptCalls: Array<Record<string, unknown>>
  permissionRequests: Array<Record<string, unknown>>
  permissionAllowed: boolean
  permissionHook?: (event: Record<string, any>) => Promise<void> | void
}

function makeContext(dir: string, collected: Collected) {
  return {
    options: {},
    location: { directory: dir },
    session: {
      async prompt(input: Record<string, unknown>) {
        collected.promptCalls.push(input)
      },
    },
    tool: {
      transform: async (callback: (editor: any) => void) =>
        callback({
          namespace() {},
          add(definition: ToolDefinition) {
            collected.tools.push(definition)
          },
        }),
    },
    skill: {
      transform: async (callback: (editor: any) => void) =>
        callback({
          add(definition: { id: string }) {
            collected.skills.push(definition)
          },
        }),
    },
    command: {
      transform: async (callback: (editor: any) => void) =>
        callback({
          add(definition: CommandDefinition) {
            collected.commands.push(definition)
          },
        }),
    },
    permission: {
      async assert(request: Record<string, unknown>) {
        collected.permissionRequests.push(request)
        if (!collected.permissionAllowed) throw new Error("Permission denied")
      },
      async hook(_name: string, callback: (event: Record<string, any>) => Promise<void> | void) {
        collected.permissionHook = callback
      },
    },
  }
}

function makeCollected(): Collected {
  return { tools: [], skills: [], commands: [], promptCalls: [], permissionRequests: [], permissionAllowed: false }
}

const dirs: string[] = []

afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe("plugin setup", () => {
  test("exports a plugin definition with an id and setup", () => {
    expect(plugin.id).toBe("decisiontrail")
    expect(typeof plugin.setup).toBe("function")
  })

  test("registers the wiki tools, commands, and skills", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-setup-"))
    dirs.push(dir)

    const collected = makeCollected()
    await plugin.setup(makeContext(dir, collected) as any)

    expect(collected.tools.map((tool) => tool.name)).toEqual([
      "status",
      "write",
      "read",
      "list",
      "search",
      "index",
      "delete",
      "audit",
      "doctor",
    ])
    expect(collected.skills.map((skill) => skill.id).sort()).toEqual([
      "feedback-policy",
      "wiki-classify",
    ])
    expect(collected.commands.map((command) => command.name)).toEqual([
      "decisiontrail-add",
      "decisiontrail-audit",
      "decisiontrail-delete",
      "decisiontrail-search",
    ])
  })

  test("forwards command prompts with string text, attachments, and delivery", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-command-"))
    dirs.push(dir)
    const items = makeCollected()
    await plugin.setup(makeContext(dir, items) as any)

    const files = [{ uri: "file:///project/context.md" }]
    await items.commands.find((command) => command.name === "decisiontrail-audit")!.execute!({
      sessionID: "session",
      prompt: { text: "Additional context", files },
      delivery: "queue",
    })

    const call = items.promptCalls[0]
    expect(typeof call.text).toBe("string")
    expect(call.text).toContain("Audit the configured project wiki")
    expect(call.text).toContain("Additional context")
    expect(call).toMatchObject({ sessionID: "session", files, delivery: "queue" })
  })

  test("registers tools under the wiki namespace", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-ns-"))
    dirs.push(dir)

    const namespaces: Array<{ name: string }> = []
    const collected = makeCollected()
    const ctx = makeContext(dir, collected)
    const toolDomain = ctx.tool
    await plugin.setup({
      ...ctx,
      tool: {
        transform: async (callback: (editor: any) => void) =>
          callback({
            namespace(namespace: { name: string }) {
              namespaces.push(namespace)
            },
            add(definition: { name: string }) {
              collected.tools.push(definition)
            },
          }),
      },
    } as any)
    void toolDomain
    expect(namespaces.map((namespace) => namespace.name)).toEqual(["wiki"])
  })

  test("requires native approval before direct overwrite and delete calls", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-approval-"))
    dirs.push(dir)
    const items = makeCollected()
    await plugin.setup(makeContext(dir, items) as any)

    const context = { sessionID: "session", agent: "build", messageID: "message", id: "call" }
    const write = items.tools.find((tool) => tool.name === "write")!
    const remove = items.tools.find((tool) => tool.name === "delete")!
    await write.execute!({ section: "concepts", title: "Auth", body: "original" }, context)

    await expect(
      write.execute!({ section: "concepts", title: "Auth", body: "overwritten", mode: "overwrite" }, context),
    ).rejects.toThrow("Permission denied")
    await expect(remove.execute!({ refs: ["concepts/auth"] }, context)).rejects.toThrow("Permission denied")

    expect(readPage(
      { root: dir, directory: path.join(dir, "docs", ".wiki"), sections: [{ id: "adr", title: "ADRs" }, { id: "concepts", title: "Concepts" }] },
      "concepts/auth",
    ).body).toBe("original")
    expect(items.permissionRequests.map((request) => request.action)).toEqual(["wiki_overwrite", "wiki_delete"])

    const hook = items.permissionHook
    expect(hook).toBeDefined()
    for (const action of ["wiki_overwrite", "wiki_delete"]) {
      const event = { action, effect: "allow", resources: ["docs/.wiki/concepts/auth.md"] }
      await hook!(event)
      expect(event.effect).toBe("ask")
    }
  })

  test("rejects invalid CLI limit values with a usage error", () => {
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../adapters/claude/src/cli.ts")
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-cli-"))
    dirs.push(dir)

    for (const args of [
      ["list", "--limit", "0"],
      ["list", "--limit", "101"],
      ["list", "--limit", "1.5"],
      ["list", "--limit", "invalid"],
      ["search", "token", "--limit", "51"],
      ["search", "token", "--limit", "invalid"],
    ]) {
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: dir,
        env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
        encoding: "utf8",
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("decisiontrail:")
      expect(result.stderr).toContain("usage: decisiontrail")
    }
  })
})
