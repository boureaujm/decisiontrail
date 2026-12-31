import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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

function pluginRoot(home: string, configDirectory = path.join(home, ".claude")): string {
  return path.join(configDirectory, "skills", "decisiontrail");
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
  fs.writeFileSync(path.join(adapter, "config.json"), JSON.stringify({ dir: ".wiki" }));
  fs.mkdirSync(path.join(adapter, "dist"), { recursive: true });
  fs.writeFileSync(path.join(adapter, "dist", "cli.js"), "bundled CLI\n");
  fs.mkdirSync(path.join(adapter, "agents"), { recursive: true });
  fs.writeFileSync(path.join(adapter, "agents", "wiki-librarian.md"), agentContent);
  fs.mkdirSync(path.join(adapter, "commands"), { recursive: true });
  fs.writeFileSync(path.join(adapter, "commands", "decisiontrail-add.md"), "Add wiki knowledge.\n");
  fs.mkdirSync(path.join(adapter, "skills", "wiki-classify"), { recursive: true });
  fs.writeFileSync(
    path.join(adapter, "skills", "wiki-classify", "SKILL.md"),
    "---\nname: wiki-classify\n---\nClassify wiki knowledge.\n",
  );
  fs.mkdirSync(path.join(adapter, "hooks"), { recursive: true });
  fs.writeFileSync(
    path.join(adapter, "hooks", "hooks.json"),
    JSON.stringify({ hooks: { Stop: [] } }),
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
    expect(paths).toContain(path.join(root, "config.json"));
    expect(paths).toContain(path.join(root, "dist", "cli.js"));
    expect(paths).toContain(path.join(root, "agents", "wiki-librarian.md"));
    expect(paths).toContain(path.join(root, "commands", "decisiontrail-add.md"));
    expect(paths).toContain(path.join(root, "hooks", "hooks.json"));
    const skill = plan.find((file) =>
      file.path.endsWith(path.join("skills", "wiki-classify", "SKILL.md")),
    );
    expect(skill?.content).toContain("name: Wiki Classify");
    const librarian = plan.find((file) => file.path.endsWith(path.join("agents", "wiki-librarian.md")));
    expect(librarian?.content).toContain(
      'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js" status',
    );
    expect(paths.some((file) => file.endsWith(path.join(".claude-plugin", "marketplace.json")))).toBe(false);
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

  test("dry-run reports host installation paths without running commands", () => {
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
    expect(claude[0]).toContain("Would install the Claude Code plugin and local CLI");
    expect(claude[0]).toContain(path.join(home, ".claude", "skills", "decisiontrail"));
  });

  test("installs Claude's local CLI bundle without running a global command", () => {
    const home = tmp();
    const runCommand = () => {
      throw new Error("Claude installation must not use a global command");
    };
    const output = installTarget("claude", ROOT, {
      homeDirectory: home,
      claudeConfigDirectory: path.join(home, ".claude"),
      runCommand,
    });

    expect(fs.existsSync(path.join(pluginRoot(home), "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot(home), "dist", "cli.js"))).toBe(true);
    expect(fs.existsSync(path.join(pluginRoot(home), ".claude-plugin", "plugin.json"))).toBe(true);
    expect(output[0]).toContain("local CLI");
  });

  test("runs wiki commands from the installed Claude CLI bundle and config", () => {
    const home = tmp();
    const configDirectory = path.join(home, "claude-config");
    const project = tmp();
    installClaudeAssets(planClaudeAssets(ROOT, home, configDirectory));
    const localCli = path.join(pluginRoot(home, configDirectory), "dist", "cli.js");
    const result = spawnSync(
      "node",
      [localCli, "status"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: configDirectory,
          CLAUDE_PROJECT_DIR: project,
        },
      },
    );

    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(0);

    const connect = spawnSync("node", [localCli, "connect", "claude", "--dry-run"], {
      encoding: "utf8",
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: configDirectory,
        CLAUDE_PROJECT_DIR: project,
      },
    });
    expect(connect.status).toBe(1);
    expect(connect.stderr).toContain("must be run through npx decisiontrail");
  });

  test("the CLI's stop-hook asks the agent to capture, once per turn", () => {
    // Runs the TypeScript source directly (via bun, which resolves the extensionless
    // relative imports), not the bundled adapters/claude/dist/cli.js: that bundle is
    // only regenerated by `npm run build`, which runs after `npm test` in CI.
    const source = path.join(ROOT, "adapters", "claude", "src", "cli.ts");

    const prompted = spawnSync("bun", [source, "stop-hook"], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "abc", stop_hook_active: false }),
    });
    expect(prompted.status).toBe(0);
    const decision = JSON.parse(prompted.stdout);
    expect(decision.decision).toBe("block");
    expect(decision.reason).toContain("decisiontrail");
    expect(decision.reason).toContain("write");

    const looping = spawnSync("bun", [source, "stop-hook"], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: "abc", stop_hook_active: true }),
    });
    expect(looping.status).toBe(0);
    expect(looping.stdout.trim()).toBe("");

    const malformed = spawnSync("bun", [source, "stop-hook"], {
      encoding: "utf8",
      input: "not json",
    });
    expect(malformed.status).toBe(0);
    expect(malformed.stdout.trim()).toBe("");
  });

  if (process.platform === "win32") {
    test("runs the native OpenCode .cmd shim", () => {
      const bin = tmp();
      fs.writeFileSync(path.join(bin, "opencode.cmd"), "@echo off\r\nexit /b 0\r\n");
      const previousPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ""}`;
      try {
        expect(installTarget("opencode", ROOT)[0]).toContain("OpenCode plugin installed");
      } finally {
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
      }
    });
  }

test("a failed Claude build preserves the previous generated adapter", () => {
    const fixture = tmp();
    fs.mkdirSync(path.join(fixture, "adapters"), { recursive: true });
    for (const name of ["shared", "core", path.join("adapters", "claude")]) {
      fs.cpSync(path.join(ROOT, name), path.join(fixture, name), { recursive: true });
    }
    fs.mkdirSync(path.join(fixture, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "scripts", "build-claude.ts"), path.join(fixture, "scripts", "build-claude.ts"));
    fs.copyFileSync(path.join(ROOT, "config.json"), path.join(fixture, "config.json"));
    const cli = path.join(fixture, "adapters", "claude", "dist", "cli.js");
    const previous = fs.readFileSync(cli, "utf8");
    const emptyPath = path.join(fixture, "empty-path");
    fs.mkdirSync(emptyPath);

    const result = spawnSync(process.execPath, ["run", path.join(fixture, "scripts", "build-claude.ts")], {
      cwd: fixture,
      env: { ...process.env, PATH: emptyPath },
      encoding: "utf8",
    });

    expect(result.status).not.toBe(0);
    expect(fs.readFileSync(cli, "utf8")).toBe(previous);
  expect(fs.readdirSync(path.join(fixture, "adapters")).some((name) => name.startsWith(".claude-build-"))).toBe(false);
});
});
