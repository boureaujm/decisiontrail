import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type InstallTarget = "claude" | "opencode";

export interface InstallFile {
  path: string;
  content: string;
}

const INSTALL_MARKER = ".decisiontrail-install.json";
const INSTALL_LOCK = ".decisiontrail-install.lock";
const PLUGIN_NAME = "decisiontrail";

interface PackageMetadata {
  name: string;
  version: string;
}

interface InstallMarker {
  managedBy: typeof PLUGIN_NAME;
  package: string;
  files: Record<string, string>;
}

function filesIn(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory() ? filesIn(full) : [full];
  });
}

function packageMetadata(packageRoot: string): PackageMetadata {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as {
    name?: unknown;
    version?: unknown;
  };
  if (
    typeof manifest.name !== "string" ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(manifest.name) ||
    typeof manifest.version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)
  ) {
    throw new Error('package.json must define a valid npm name and version to use "connect".');
  }
  return { name: manifest.name, version: manifest.version };
}

function hash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function relativePath(root: string, destination: string): string {
  const relative = path.relative(root, destination);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Claude plugin file is outside its install directory: ${destination}`);
  }
  return relative.split(path.sep).join("/");
}

function resolveRelative(root: string, relative: string): string {
  if (!relative || relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`Invalid Claude plugin path in install marker: ${relative}`);
  }
  const resolved = path.resolve(root, ...relative.split("/"));
  if (relativePath(root, resolved) !== relative) {
    throw new Error(`Invalid Claude plugin path in install marker: ${relative}`);
  }
  return resolved;
}

function pluginRootFromPlan(plan: InstallFile[]): string {
  const marker = plan.find((file) => path.basename(file.path) === INSTALL_MARKER);
  if (!marker) throw new Error("Claude install plan is missing its ownership marker.");
  return path.dirname(marker.path);
}

function withClaudeInstallLock<T>(pluginRoot: string, operation: () => T): T {
  const parent = path.dirname(pluginRoot);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const lockPath = path.join(parent, INSTALL_LOCK);
  let descriptor: number;
  try {
    descriptor = fs.openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        `Another Claude plugin installation is in progress. If it was interrupted, remove ${lockPath} before retrying.`,
      );
    }
    throw error;
  }

  // shortcut: a killed installer leaves this lock; the error identifies the file to remove.
  try {
    fs.writeFileSync(descriptor, `${process.pid}\n`);
    return operation();
  } finally {
    try {
      fs.closeSync(descriptor);
    } finally {
      fs.rmSync(lockPath, { force: true });
    }
  }
}

function validateClaudeInstall(pluginRoot: string): boolean {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(pluginRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite existing Claude plugin path: ${pluginRoot}`);
  }

  const markerPath = path.join(pluginRoot, INSTALL_MARKER);
  let markerStat: fs.Stats;
  try {
    markerStat = fs.lstatSync(markerPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
    }
    throw error;
  }
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
  }

  const marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Record<string, unknown>;
  const markerFiles = marker.files;
  if (
    marker.managedBy !== PLUGIN_NAME ||
    typeof marker.package !== "string" ||
    markerFiles === null ||
    typeof markerFiles !== "object" ||
    Array.isArray(markerFiles)
  ) {
    throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
  }

  const expectedFiles = markerFiles as Record<string, unknown>;
  const expectedPaths = Object.keys(expectedFiles).sort();
  const actualPaths = filesIn(pluginRoot)
    .map((file) => relativePath(pluginRoot, file))
    .filter((file) => file !== INSTALL_MARKER)
    .sort();
  if (
    expectedPaths.length !== actualPaths.length ||
    expectedPaths.some((file, index) => file !== actualPaths[index])
  ) {
    throw new Error(`Refusing to replace modified Claude plugin files: ${pluginRoot}`);
  }
  for (const relative of expectedPaths) {
    const expectedHash = expectedFiles[relative];
    const file = resolveRelative(pluginRoot, relative);
    const stat = fs.lstatSync(file);
    if (
      typeof expectedHash !== "string" ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      hash(fs.readFileSync(file, "utf8")) !== expectedHash
    ) {
      throw new Error(`Refusing to replace modified Claude plugin file: ${file}`);
    }
  }
  return true;
}

export function planClaudeAssets(
  packageRoot: string,
  homeDirectory = os.homedir(),
  configDirectory = process.env.CLAUDE_CONFIG_DIR || path.join(homeDirectory, ".claude"),
): InstallFile[] {
  const sourceRoot = path.join(packageRoot, "adapters", "claude");
  const metadata = packageMetadata(packageRoot);
  const manifestPath = path.join(sourceRoot, ".claude-plugin", "plugin.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Claude plugin manifest is missing: ${manifestPath}; run npm run build.`);
  }
  const pluginManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  if (pluginManifest.name !== PLUGIN_NAME) {
    throw new Error(`Claude plugin manifest must name "${PLUGIN_NAME}".`);
  }
  const pluginRoot = path.join(path.resolve(configDirectory), "skills", PLUGIN_NAME);
  const plan: InstallFile[] = [
    {
      path: path.join(pluginRoot, ".claude-plugin", "plugin.json"),
      content: `${JSON.stringify({ ...pluginManifest, version: metadata.version }, null, 2)}\n`,
    },
  ];

  for (const [source, relative] of [
    [path.join(sourceRoot, "config.json"), "config.json"],
    [path.join(sourceRoot, "dist", "cli.js"), path.join("dist", "cli.js")],
  ]) {
    if (!fs.existsSync(source)) {
      throw new Error(`Claude CLI bundle file is missing: ${source}; run npm run build.`);
    }
    plan.push({
      path: path.join(pluginRoot, relative),
      content: fs.readFileSync(source, "utf8"),
    });
  }

  for (const directory of ["agents", "commands", "skills", "hooks"]) {
    const sourceDirectory = path.join(sourceRoot, directory);
    if (!fs.existsSync(sourceDirectory)) {
      throw new Error(`Claude adapter files are missing: ${sourceDirectory}; run npm run build.`);
    }
    for (const source of filesIn(sourceDirectory)) {
      const relative = path.relative(sourceDirectory, source);
      plan.push({
        path: path.join(pluginRoot, directory, relative),
        content: fs.readFileSync(source, "utf8"),
      });
    }
  }

  const files = Object.fromEntries(
    plan.map((file) => [relativePath(pluginRoot, file.path), hash(file.content)]),
  );
  const marker: InstallMarker = {
    managedBy: PLUGIN_NAME,
    package: `${metadata.name}@${metadata.version}`,
    files,
  };
  return [
    ...plan,
    {
      path: path.join(pluginRoot, INSTALL_MARKER),
      content: `${JSON.stringify(marker, null, 2)}\n`,
    },
  ];
}

function installClaudeAssetsLocked(plan: InstallFile[]): { installed: number; updated: boolean } {
  const pluginRoot = pluginRootFromPlan(plan);
  const updated = validateClaudeInstall(pluginRoot);
  const parent = path.dirname(pluginRoot);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stagingRoot = fs.mkdtempSync(path.join(parent, ".decisiontrail-install-"));
  const incomingRoot = path.join(stagingRoot, "incoming");
  const backupRoot = path.join(parent, `.decisiontrail-backup-${path.basename(stagingRoot)}`);
  let movedExisting = false;
  try {
    for (const { path: destination, content } of plan) {
      const stagedFile = path.join(incomingRoot, ...relativePath(pluginRoot, destination).split("/"));
      fs.mkdirSync(path.dirname(stagedFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(stagedFile, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }

    if (updated) {
      fs.renameSync(pluginRoot, backupRoot);
      movedExisting = true;
      try {
        if (!validateClaudeInstall(backupRoot)) {
          throw new Error(`Previous Claude plugin is missing from ${backupRoot}`);
        }
      } catch (error) {
        try {
          fs.renameSync(backupRoot, pluginRoot);
          movedExisting = false;
        } catch (restoreError) {
          throw new Error(
            `Claude plugin changed during update; the previous plugin is preserved at ${backupRoot}: ${
              (restoreError as Error).message
            }`,
          );
        }
        throw new Error(
          `Claude plugin changed during update; the previous version was restored: ${
            (error as Error).message
          }`,
        );
      }
    }
    try {
      fs.renameSync(incomingRoot, pluginRoot);
    } catch (error) {
      if (movedExisting) {
        try {
          fs.renameSync(backupRoot, pluginRoot);
          movedExisting = false;
        } catch (restoreError) {
          throw new Error(
            `Claude plugin install failed; the previous plugin is preserved at ${backupRoot}: ${
              (restoreError as Error).message
            }`,
          );
        }
      }
      throw error;
    }
    if (movedExisting) {
      try {
        if (!validateClaudeInstall(backupRoot)) {
          throw new Error(`Previous Claude plugin is missing from ${backupRoot}`);
        }
      } catch (error) {
        throw new Error(
          `Claude plugin changed during update; the previous files are preserved at ${backupRoot}: ${
            (error as Error).message
          }`,
        );
      }
      fs.rmSync(backupRoot, { recursive: true, force: true });
    }
    return { installed: plan.length - 1, updated };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

export function installClaudeAssets(plan: InstallFile[]): { installed: number; updated: boolean } {
  return withClaudeInstallLock(pluginRootFromPlan(plan), () => installClaudeAssetsLocked(plan));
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
  options: {
    dryRun?: boolean;
    runCommand?: CommandRunner;
    homeDirectory?: string;
    claudeConfigDirectory?: string;
  } = {},
): string[] {
  if (target !== "claude" && target !== "opencode") {
    throw new Error("Usage: decisiontrail connect <opencode|claude> [--dry-run].");
  }
  const dryRun = options.dryRun ?? false;
  const runCommand = options.runCommand ?? run;
  const metadata = packageMetadata(packageRoot);

  if (target === "opencode") {
    const command = ["plugin", "add", `${metadata.name}@latest`];
    if (dryRun) return [`Would run: opencode ${command.join(" ")}`];
    runCommand("opencode", command);
    return [`OpenCode plugin installed from npm package ${metadata.name}@latest.`];
  }

  const homeDirectory = options.homeDirectory ?? os.homedir();
  const configDirectory =
    options.claudeConfigDirectory ??
    process.env.CLAUDE_CONFIG_DIR ??
    path.join(homeDirectory, ".claude");
  const plan = planClaudeAssets(packageRoot, homeDirectory, configDirectory);
  const pluginRoot = pluginRootFromPlan(plan);
  if (dryRun) {
    const updated = validateClaudeInstall(pluginRoot);
    return [
      `Would ${updated ? "update" : "install"} the Claude Code plugin and local CLI under ${pluginRoot}.`,
    ];
  }

  return withClaudeInstallLock(pluginRoot, () => {
    validateClaudeInstall(pluginRoot);
    const result = installClaudeAssetsLocked(plan);
    return [
      "Claude Code plugin and local CLI installed.",
      `${result.updated ? "Updated" : "Installed"} ${result.installed} plugin files under ${pluginRoot}.`,
    ];
  });
}
