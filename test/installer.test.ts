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

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

  describe("decisiontrail installer", () => {
  test("plans Claude assets with namespaced agents and skills", () => {
    const home = tmp();
    const plan = planClaudeAssets(ROOT, home);
    const paths = plan.map((file) => file.path);

    expect(paths).toContain(path.join(home, ".claude", "agents", "decisiontrail-wiki-librarian.md"));
    expect(paths).toContain(path.join(home, ".claude", "commands", "decisiontrail-add.md"));
    const skill = plan.find((file) =>
      file.path.endsWith(path.join("decisiontrail-wiki-classify", "SKILL.md")),
    );
    expect(skill?.content).toContain("name: decisiontrail-wiki-classify");
    expect(skill?.content).not.toContain("`wiki-classify`");
    expect(paths.some((file) => file.includes(".claude-plugin"))).toBe(false);
  });

  test("installs assets without overwriting existing Claude files", () => {
    const home = tmp();
    const plan = planClaudeAssets(ROOT, home);
    const conflict = plan[0];
    if (!conflict) throw new Error("Claude install plan is empty");
    fs.mkdirSync(path.dirname(conflict.path), { recursive: true });
    fs.writeFileSync(conflict.path, "user-owned content", "utf8");

    expect(() => installClaudeAssets(plan)).toThrow(/Refusing to overwrite/);
    expect(fs.readFileSync(conflict.path, "utf8")).toBe("user-owned content");
    expect(plan.slice(1).some((file) => fs.existsSync(file.path))).toBe(false);
  });

  test("dry-run reports native host installation commands without running them", () => {
    const runCommand = () => {
      throw new Error("dry-run must not execute host commands");
    };
    const opencode = installTarget("opencode", ROOT, { dryRun: true, runCommand });
    const claude = installTarget("claude", ROOT, { dryRun: true, runCommand });

    expect(opencode[0]).toContain("opencode plugin add git+ssh://git@github.com/boureaujm/decisiontrail.git#main");
    expect(claude[0]).toContain("npm install --global git+ssh://git@github.com/boureaujm/decisiontrail.git#main");
    expect(claude[1]).toContain("Claude files");
  });

  if (process.platform === "win32") {
    test("runs native Windows command shims", () => {
      const bin = tmp();
      fs.writeFileSync(path.join(bin, "opencode.cmd"), "@echo off\r\nexit /b 0\r\n", "utf8");
      const previousPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ""}`;

      try {
        expect(installTarget("opencode", ROOT)).toEqual(["OpenCode plugin installed."]);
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
