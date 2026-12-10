import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../adapters/opencode/index"

interface Collected {
  tools: Array<{ name: string }>
  skills: Array<{ id: string }>
  commands: Array<{ name: string; description?: string }>
}

function makeContext(dir: string, collected: Collected) {
  return {
    options: {},
    location: { directory: dir },
    tool: {
      transform: async (callback: (editor: any) => void) =>
        callback({
          namespace() {},
          add(definition: { name: string }) {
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
          add(definition: { name: string; description?: string }) {
            collected.commands.push(definition)
          },
        }),
    },
  }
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

    const collected: Collected = { tools: [], skills: [], commands: [] }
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

  test("registers tools under the wiki namespace", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memorize-ns-"))
    dirs.push(dir)

    const namespaces: Array<{ name: string }> = []
    const collected: Collected = { tools: [], skills: [], commands: [] }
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
})
