import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installClaudeAssets, installTarget, planClaudeAssets } from "../adapters/claude/src/installer";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "decisiontrail-installer-"));
  roots.push(dir);
  return dir;
}

function pluginRoot(home: string): string {
  return path.join(home, ".claude", "skills", "decisiontrail");
}

function packageFixture(version: string, agentContent: string): string {
  const root = tmp();
  const adapter = path.join(root, "adapters", "claude");
  fs.mkdirSync(path.join(adapter, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "decisiontrail", version }));
  fs.writeFileSync(
    path.join(adapter, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "decisiontrail", version }),
  );
  fs.mkdirSync(path.join(adapter, "agents"), { recursive: true });
  fs.writeFileSync(path.join(adapter, "agents", "wiki-librarian.md"), agentContent);
  fs.mkdirSync(path.join(adapter, "commands"), { recursive: true });
  fs.writeFileSync(path.join(adapter, "commands", "decisiontrail-add.md"), "Add wiki knowledge.\n");
  fs.mkdirSync(path.join(adapter, "skills", "wiki-classify"), { recursive: true });
  fs.writeFileSync(
    path.join(adapter, "skills", "wiki-classify", "SKILL.md"),
    "---\nname: wiki-classify\n---\nClassify wiki knowledge.\n",
  );
  return root;
}

function setPackageVersion(root: string, version: string): void {
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "decisiontrail", version }));
  fs.writeFileSync(
    path.join(root, "adapters", "claude", ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "decisiontrail", version }),
  );
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

describe("decisiontrail installer", () => {
  test("plans a native Claude plugin without marketplace files", () => {
    const home = tmp();
    const plan = planClaudeAssets(ROOT, home, path.join(home, ".claude"));
    const paths = plan.map((file) => file.path);
    const root = pluginRoot(home);

    expect(paths).toContain(path.join(root, ".claude-plugin", "plugin.json"));
    expect(paths).toContain(path.join(root, "agents", "wiki-librarian.md"));
    expect(paths).toContain(path.join(root, "commands", "decisiontrail-add.md"));
    const skill = plan.find((file) =>
      file.path.endsWith(path.join("skills", "wiki-classify", "SKILL.md")),
    );
    expect(skill?.content).toContain("name: Wiki Classify");
    expect(paths.some((file) => file.endsWith(path.join(".claude-plugin", "marketplace.json")))).toBe(false);
    expect(paths.some((file) => file.includes(`${path.sep}dist${path.sep}`))).toBe(false);
    expect(paths).toContain(path.join(root, ".decisiontrail-install.json"));
  });

  test("installs and safely updates its managed Claude plugin directory", () => {
    const home = tmp();
    const root = packageFixture("1.0.0", "version one\n");
    const first = installClaudeAssets(planClaudeAssets(root, home, path.join(home, ".claude")));
    expect(first.updated).toBe(false);
    expect(fs.readFileSync(path.join(pluginRoot(home), "agents", "wiki-librarian.md"), "utf8")).toBe(
      "version one\n",
    );

    fs.writeFileSync(path.join(root, "adapters", "claude", "agents", "wiki-librarian.md"), "version two\n");
    setPackageVersion(root, "1.1.0");
    const updated = installClaudeAssets(planClaudeAssets(root, home, path.join(home, ".claude")));
    expect(updated.updated).toBe(true);
    expect(fs.readFileSync(path.join(pluginRoot(home), "agents", "wiki-librarian.md"), "utf8")).toBe(
      "version two\n",
    );
    expect(
      JSON.parse(
        fs.readFileSync(path.join(pluginRoot(home), ".claude-plugin", "plugin.json"), "utf8"),
      ).version,
    ).toBe("1.1.0");
  });

  test("refuses to overwrite unmanaged or locally modified Claude files", () => {
    const home = tmp();
    const root = pluginRoot(home);
    const plan = planClaudeAssets(ROOT, home, path.join(home, ".claude"));
    fs.mkdirSync(root, { recursive: true });
    const customFile = path.join(root, "my-notes.md");
    fs.writeFileSync(customFile, "user-owned content");
    expect(() => installClaudeAssets(plan)).toThrow(/Refusing to overwrite unmanaged/);
    expect(fs.readFileSync(customFile, "utf8")).toBe("user-owned content");

    fs.rmSync(root, { recursive: true, force: true });
    installClaudeAssets(plan);
    const agent = path.join(root, "agents", "wiki-librarian.md");
    fs.writeFileSync(agent, "user-edited content");
    expect(() => installClaudeAssets(plan)).toThrow(/Refusing to replace modified Claude plugin file/);
    expect(fs.readFileSync(agent, "utf8")).toBe("user-edited content");
  });

  test("stages the full Claude plugin before replacing an installed version", () => {
    const home = tmp();
    const root = packageFixture("1.0.0", "installed\n");
    const plan = planClaudeAssets(root, home, path.join(home, ".claude"));
    installClaudeAssets(plan);

    expect(() =>
      installClaudeAssets([...plan, { path: path.join(home, "outside.txt"), content: "outside" }]),
    ).toThrow(/outside its install directory/);
    expect(fs.readFileSync(path.join(pluginRoot(home), "agents", "wiki-librarian.md"), "utf8")).toBe(
      "installed\n",
    );
  });

  test("preserves edits made while a Claude plugin update is staged", () => {
    const home = tmp();
    const root = packageFixture("1.0.0", "installed\n");
    const configDirectory = path.join(home, ".claude");
    const plan = planClaudeAssets(root, home, configDirectory);
    installClaudeAssets(plan);

    const agent = path.join(pluginRoot(home), "agents", "wiki-librarian.md");
    const updatePlan = planClaudeAssets(root, home, configDirectory);
    const manifest = updatePlan.find((file) =>
      file.path.endsWith(path.join(".claude-plugin", "plugin.json")),
    );
    if (!manifest) throw new Error("Claude plugin plan has no manifest");
    const originalContent = manifest.content;
    Object.defineProperty(manifest, "content", {
      get() {
        fs.writeFileSync(agent, "concurrent edit\n");
        return originalContent;
      },
    });

    expect(() => installClaudeAssets(updatePlan)).toThrow(/changed during update/);
    expect(fs.readFileSync(agent, "utf8")).toBe("concurrent edit\n");
    expect(
      fs.existsSync(path.join(home, ".claude", "skills", ".decisiontrail-install.lock")),
    ).toBe(false);
  });

  test("refuses a concurrent Claude plugin installation lock", () => {
    const home = tmp();
    const lock = path.join(home, ".claude", "skills", ".decisiontrail-install.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, "another process\n");
    const plan = planClaudeAssets(ROOT, home, path.join(home, ".claude"));

    expect(() => installClaudeAssets(plan)).toThrow(/Another Claude plugin installation/);
    expect(fs.readFileSync(lock, "utf8")).toBe("another process\n");
  });

  test("uses the npm package name without requiring a repository URL", () => {
    const packageRoot = tmp();
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "decisiontrail", version: "1.2.3" }),
    );
    const runCommand = () => {
      throw new Error("dry-run must not execute host commands");
    };
    expect(installTarget("opencode", packageRoot, { dryRun: true, runCommand })[0]).toBe(
      "Would run: opencode plugin add decisiontrail@latest",
    );
  });

  test("rejects package metadata that could inject a Windows shell command", () => {
    const packageRoot = tmp();
    fs.writeFileSync(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ name: "decisiontrail&exit", version: "1.2.3" }),
    );

    expect(() => installTarget("opencode", packageRoot, { dryRun: true })).toThrow(
      /valid npm name and version/,
    );
  });

  test("dry-run reports npm-based host installation commands without running them", () => {
    const home = tmp();
    const runCommand = () => {
      throw new Error("dry-run must not execute host commands");
    };
    const opencode = installTarget("opencode", ROOT, { dryRun: true, runCommand });
    const claude = installTarget("claude", ROOT, {
      dryRun: true,
      runCommand,
      homeDirectory: home,
      claudeConfigDirectory: path.join(home, ".claude"),
    });

    expect(opencode[0]).toBe("Would run: opencode plugin add decisiontrail@latest");
    expect(claude[0]).toBe("Would run: npm install --global decisiontrail@0.1.0");
    expect(claude[1]).toContain(path.join(home, ".claude", "skills", "decisiontrail"));
  });

  test("installs the Claude CLI from npm and then installs its native plugin", () => {
    const home = tmp();
    const calls: Array<{ command: string; args: string[] }> = [];
    const output = installTarget("claude", ROOT, {
      homeDirectory: home,
      claudeConfigDirectory: path.join(home, ".claude"),
      runCommand: (command, args) => calls.push({ command, args }),
    });

    expect(calls).toEqual([
      { command: "npm", args: ["install", "--global", "decisiontrail@0.1.0"] },
    ]);
    expect(fs.existsSync(path.join(pluginRoot(home), ".claude-plugin", "plugin.json"))).toBe(true);
    expect(output[0]).toContain("decisiontrail@0.1.0");
  });

  if (process.platform === "win32") {
    test("runs native .cmd shims for OpenCode and npm", () => {
      const bin = tmp();
      const home = tmp();
      fs.writeFileSync(path.join(bin, "opencode.cmd"), "@echo off\r\nexit /b 0\r\n");
      fs.writeFileSync(path.join(bin, "npm.cmd"), "@echo off\r\nexit /b 0\r\n");
      const previousPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ""}`;
      try {
        expect(installTarget("opencode", ROOT)[0]).toContain("OpenCode plugin installed");
        expect(
          installTarget("claude", ROOT, {
            homeDirectory: home,
            claudeConfigDirectory: path.join(home, ".claude"),
          })[0],
        ).toContain("Claude Code plugin installed");
      } finally {
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
      }
    });
  }
});
