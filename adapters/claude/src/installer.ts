import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type InstallTarget = "claude" | "opencode";

export interface InstallFile {
  path: string;
  content: string;
}

const SKILL_NAMES: Record<string, string> = {
  "feedback-policy": "decisiontrail-feedback-policy",
  "wiki-classify": "decisiontrail-wiki-classify",
};

function filesIn(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory() ? filesIn(full) : [full];
    });
}

function renameSkillReferences(content: string): string {
  let output = content;
  for (const [from, to] of Object.entries(SKILL_NAMES)) {
    output = output.replaceAll(from, to);
  }
  return output;
}

function renameSkillFrontmatter(content: string, name: string): string {
  const match = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?[\s\S]*)$/);
  if (!match) throw new Error(`Claude skill is missing YAML frontmatter: ${name}`);
  const frontmatter = match[2].replace(/^name:\s*.*$/m, `name: ${name}`);
  return `${match[1]}${frontmatter}${match[3]}`;
}

export function planClaudeAssets(packageRoot: string, homeDirectory = os.homedir()): InstallFile[] {
  const sourceRoot = path.join(packageRoot, "adapters", "claude");
  const groups = [
    { source: "agents", destination: "agents", prefix: "decisiontrail-" },
    { source: "commands", destination: "commands", prefix: "" },
    { source: "skills", destination: "skills", prefix: "decisiontrail-" },
  ];
  const plan: InstallFile[] = [];

  for (const group of groups) {
    const sourceDirectory = path.join(sourceRoot, group.source);
    if (!fs.existsSync(sourceDirectory)) {
      throw new Error(`Claude adapter files are missing: ${sourceDirectory}; run npm run build.`);
    }
    for (const source of filesIn(sourceDirectory)) {
      const relative = path.relative(sourceDirectory, source);
      const firstPart = relative.split(path.sep)[0];
      const skillName = group.source === "skills" && firstPart ? SKILL_NAMES[firstPart] : undefined;
      if (group.source === "skills" && !skillName) {
        throw new Error(`Unsupported Claude skill: ${firstPart}`);
      }

      const destinationRelative =
        group.source === "skills" && firstPart
          ? path.join(skillName!, ...relative.split(path.sep).slice(1))
          : group.prefix && !path.basename(relative).startsWith(group.prefix)
            ? path.join(group.prefix + relative)
            : relative;
      let content = fs.readFileSync(source, "utf8");
      content = renameSkillReferences(content);
      if (group.source === "skills" && path.basename(source) === "SKILL.md") {
        content = renameSkillFrontmatter(content, skillName!);
      }
      plan.push({
        path: path.join(homeDirectory, ".claude", group.destination, destinationRelative),
        content,
      });
    }
  }

  return plan;
}

function conflictingFiles(plan: InstallFile[]): string[] {
  return plan.flatMap(({ path: destination, content }) => {
    if (!fs.existsSync(destination)) return [];
    try {
      return fs.readFileSync(destination, "utf8") === content ? [] : [destination];
    } catch {
      return [destination];
    }
  });
}

export function installClaudeAssets(plan: InstallFile[]): { installed: string[]; skipped: string[] } {
  const conflicts = conflictingFiles(plan);
  if (conflicts.length) {
    throw new Error(`Refusing to overwrite existing Claude files:\n${conflicts.join("\n")}`);
  }

  const installed: string[] = [];
  const skipped: string[] = [];
  try {
    for (const { path: destination, content } of plan) {
      if (fs.existsSync(destination)) {
        skipped.push(destination);
        continue;
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.writeFileSync(destination, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      installed.push(destination);
    }
  } catch (error) {
    for (const destination of installed.reverse()) fs.rmSync(destination, { force: true });
    throw error;
  }

  return { installed, skipped };
}

function repositorySpec(packageRoot: string): string {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as {
    repository?: string | { url?: string };
  };
  const repository = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
  if (!repository?.startsWith("git+")) {
    throw new Error('package.json must define a Git repository URL to use "install".');
  }
  return repository.includes("#") ? repository : `${repository}#main`;
}

type CommandRunner = (command: string, args: string[]) => void;

function windowsShellArgument(argument: string): string {
  if (!/^[A-Za-z0-9_+./:@#=-]+$/.test(argument)) {
    throw new Error("Installer argument cannot be represented safely by cmd.exe.");
  }
  return `"${argument}"`;
}

function run(command: string, args: string[]): void {
  const windows = process.platform === "win32";
  const result = spawnSync(command, windows ? args.map(windowsShellArgument) : args, {
    stdio: "inherit",
    shell: windows,
  });
  if (result.error) throw new Error(`Could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? "unknown"}.`);
  }
}

export function installTarget(
  target: string | undefined,
  packageRoot: string,
  options: { dryRun?: boolean; runCommand?: CommandRunner } = {},
): string[] {
  if (target !== "claude" && target !== "opencode") {
    throw new Error("Usage: decisiontrail install <opencode|claude> [--dry-run].");
  }
  const dryRun = options.dryRun ?? false;
  const runCommand = options.runCommand ?? run;
  const source = repositorySpec(packageRoot);

  if (target === "opencode") {
    const command = ["plugin", "add", source];
    if (dryRun) return [`Would run: opencode ${command.join(" ")}`];
    runCommand("opencode", command);
    return ["OpenCode plugin installed."];
  }

  const plan = planClaudeAssets(packageRoot);
  const conflicts = conflictingFiles(plan);
  if (conflicts.length) {
    throw new Error(`Refusing to overwrite existing Claude files:\n${conflicts.join("\n")}`);
  }
  if (dryRun) {
    return [
      `Would run: npm install --global ${source}`,
      `Would install ${plan.length} Claude files under ${path.join(os.homedir(), ".claude")}.`,
    ];
  }

  runCommand("npm", ["install", "--global", source]);
  const result = installClaudeAssets(plan);
  return [
    `Claude CLI installed globally from ${source}.`,
    `Installed ${result.installed.length} Claude files; skipped ${result.skipped.length} identical files.`,
  ];
}
