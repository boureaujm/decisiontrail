#!/usr/bin/env node

// adapters/claude/src/cli.ts
import fs7 from "node:fs";
import path6 from "node:path";
import { fileURLToPath } from "node:url";

// core/config.ts
import fs from "node:fs";
import path from "node:path";
function contains(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function canonicalPath(target) {
  let current = path.resolve(target);
  const missing = [];
  for (;; ) {
    try {
      fs.lstatSync(current);
    } catch (error) {
      const code = error.code;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        throw error;
      const parent = path.dirname(current);
      if (parent === current)
        throw error;
      missing.unshift(path.basename(current));
      current = parent;
      continue;
    }
    return path.resolve(fs.realpathSync(current), ...missing);
  }
}
function resolveWikiPath(config, relative) {
  const projectRoot = path.resolve(config.root);
  const wikiRoot = path.resolve(config.directory);
  const target = path.resolve(wikiRoot, relative);
  if (!contains(projectRoot, wikiRoot) || !contains(wikiRoot, target)) {
    throw new Error("Wiki path escapes the configured wiki root.");
  }
  const canonicalProjectRoot = canonicalPath(projectRoot);
  const canonicalWikiRoot = canonicalPath(wikiRoot);
  const canonicalTarget = canonicalPath(target);
  if (!contains(canonicalProjectRoot, canonicalWikiRoot) || !contains(canonicalWikiRoot, canonicalTarget)) {
    throw new Error("Wiki path escapes the configured wiki root.");
  }
  return target;
}
var DEFAULT_SECTIONS = [
  { id: "adr", title: "ADRs", hint: "Decisions with rationale and alternatives" },
  { id: "concepts", title: "Concepts", hint: "Durable explanations of how things work" },
  { id: "architecture", title: "Architecture", hint: "System shape, boundaries, and data flows" },
  { id: "feedback", title: "Feedback", hint: "Durable agent-behavior rules and personal preferences" }
];
var ALLOWED_OPTIONS = new Set(["root", "dir", "sections"]);
var SECTION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function invalid(source, message) {
  throw new Error(`decisiontrail configuration in ${source}: ${message}`);
}
function readLayer(file) {
  if (!fs.existsSync(file))
    return {};
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return invalid(file, `cannot be read (${error.message}).`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return invalid(file, `is not valid JSON (${error.message}).`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return invalid(file, "must be a JSON object.");
  }
  return parsed;
}
function merge(layers) {
  const merged = new Map;
  for (const { file } of layers) {
    for (const [key, value] of Object.entries(readLayer(file))) {
      if (!ALLOWED_OPTIONS.has(key)) {
        invalid(file, `unknown option "${key}". Accepted keys: root, dir, sections.`);
      }
      merged.set(key, { value, source: file });
    }
  }
  return merged;
}
function resolveRoot(merged) {
  const entry = merged.get("root");
  if (!entry)
    return "./docs";
  if (typeof entry.value !== "string" || entry.value.trim().length === 0) {
    invalid(entry.source, '"root" must be a non-empty path string.');
  }
  return entry.value;
}
function resolveDirectory(merged) {
  const entry = merged.get("dir");
  if (!entry)
    return ".wiki";
  const value = entry.value;
  if (typeof value !== "string" || value.trim().length === 0 || value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
    invalid(entry.source, '"dir" must be one directory name (no separators, ".", or "..").');
  }
  return value;
}
function resolveSections(merged) {
  const entry = merged.get("sections");
  if (!entry)
    return DEFAULT_SECTIONS;
  const source = entry.source;
  if (!Array.isArray(entry.value) || entry.value.length === 0) {
    invalid(source, '"sections" must be a non-empty array.');
  }
  const ids = new Set;
  return entry.value.map((section, index) => {
    if (section === null || typeof section !== "object" || Array.isArray(section)) {
      invalid(source, `sections[${index}] must be an object with id and title.`);
    }
    const value = section;
    for (const key of Object.keys(value)) {
      if (!["id", "title", "hint"].includes(key))
        invalid(source, `sections[${index}] has unknown key "${key}".`);
    }
    if (typeof value.id !== "string" || !SECTION_ID.test(value.id)) {
      invalid(source, `sections[${index}].id must match ${SECTION_ID}.`);
    }
    if (ids.has(value.id))
      invalid(source, `duplicate section id "${value.id}".`);
    ids.add(value.id);
    if (typeof value.title !== "string" || value.title.trim() === "") {
      invalid(source, `sections[${index}].title must be a non-empty string.`);
    }
    if (value.hint !== undefined && typeof value.hint !== "string") {
      invalid(source, `sections[${index}].hint must be a string when provided.`);
    }
    return { id: value.id, title: value.title, ...value.hint === undefined ? {} : { hint: value.hint } };
  });
}
function resolveConfig(options, projectDirectory, referenceFile) {
  if (!projectDirectory)
    invalid("config", "No project directory was provided.");
  if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
    invalid("opencode.json", "plugin options must be an object.");
  }
  const projectConfig = path.join(projectDirectory, ".decisiontrail.json");
  const merged = merge([
    { file: referenceFile },
    { file: projectConfig }
  ]);
  for (const [key, value] of Object.entries(options ?? {})) {
    if (!ALLOWED_OPTIONS.has(key)) {
      invalid("opencode.json", `unknown option "${key}". Accepted keys: root, dir, sections.`);
    }
    merged.set(key, { value, source: "opencode.json" });
  }
  const root = resolveRoot(merged);
  const directory = resolveDirectory(merged);
  const sections = resolveSections(merged);
  const resolvedRoot = path.resolve(projectDirectory, root);
  return { root: resolvedRoot, directory: path.join(resolvedRoot, directory), sections };
}
// core/store.ts
import { randomUUID } from "node:crypto";
import fs5 from "node:fs";
import path4 from "node:path";

// core/cache.ts
import fs3 from "node:fs";

// core/parse.ts
import fs2 from "node:fs";
import path2 from "node:path";
function normalize(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function tokens(value) {
  return normalize(value).match(/[a-z0-9]+/g) ?? [];
}
function extractLinks(body) {
  const links = new Set;
  for (const match of body.matchAll(/\[\[([^\]]+)\]\]/g)) {
    links.add(match[1].replace(/\.md$/, "").replace(/^\.\//, ""));
  }
  return [...links];
}
function abstractOf(body) {
  const paragraph = body.split(/\r?\n/).map((line) => line.replace(/^\s*#+\s*/, "").replace(/[*_`]/g, "").trim()).find(Boolean);
  if (!paragraph)
    return "";
  return paragraph.length > 160 ? `${paragraph.slice(0, 157)}…` : paragraph;
}
function parseArray(value) {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string"))
      return parsed;
  } catch {}
  return [];
}
function parsePage(filePath, section) {
  const text = fs2.readFileSync(filePath, "utf8");
  const match = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);
  if (!match)
    throw new Error(`Missing YAML frontmatter: ${filePath}`);
  const fields = new Map;
  const arrays = new Map;
  let activeArray;
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && activeArray) {
      arrays.get(activeArray)?.push(item[1].replace(/^['"]|['"]$/g, ""));
      continue;
    }
    const field = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (!field)
      continue;
    activeArray = undefined;
    const [, key, raw] = field;
    if (raw === "") {
      activeArray = key;
      arrays.set(key, []);
    } else if (raw.startsWith("[")) {
      arrays.set(key, parseArray(raw));
    } else {
      let value = raw;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "string")
          value = parsed;
      } catch {
        value = raw.replace(/^['"]|['"]$/g, "");
      }
      fields.set(key, value);
    }
  }
  const relative = path2.relative(path2.dirname(path2.dirname(filePath)), filePath).split(path2.sep).join("/");
  return {
    section,
    path: relative,
    title: fields.get("title") ?? "",
    status: fields.get("status") ?? "draft",
    tags: arrays.get("tags") ?? [],
    created: fields.get("created") ?? "",
    updated: fields.get("updated") ?? "",
    sources: arrays.get("sources") ?? [],
    related: arrays.get("related") ?? [],
    body: match[2].trim()
  };
}

// core/cache.ts
var PAGE_CACHE = new Map;
var MAX_PAGE_CACHE_ENTRIES = 1000;
function stampOf(stat) {
  const nanoseconds = stat.mtimeNs;
  return `${stat.mtimeMs}:${stat.size}:${nanoseconds ?? 0}`;
}
function readPageCached(filePath, section) {
  const stamp = stampOf(fs3.statSync(filePath));
  const hit = PAGE_CACHE.get(filePath);
  if (hit && hit.stamp === stamp) {
    PAGE_CACHE.delete(filePath);
    PAGE_CACHE.set(filePath, hit);
    return hit.page;
  }
  PAGE_CACHE.delete(filePath);
  const page = parsePage(filePath, section);
  PAGE_CACHE.set(filePath, { stamp, page });
  if (PAGE_CACHE.size > MAX_PAGE_CACHE_ENTRIES) {
    const oldest = PAGE_CACHE.keys().next().value;
    if (oldest !== undefined)
      PAGE_CACHE.delete(oldest);
  }
  return page;
}
function invalidatePageCache(filePath) {
  PAGE_CACHE.delete(filePath);
}

// core/wiki-index.ts
import fs4 from "node:fs";
import path3 from "node:path";
var INDEX_FILE = ".index.json";
var INDEX_VERSION = 1;
var PAGE_KEY = /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([^/\\]+)\.md$/;
var STATES = new Map;
var MAX_PROJECT_INDEXES = 32;
var PERSIST_DEBOUNCE_MS = 100;
var tempFileSequence = 0;
var PENDING_WRITES = new Map;
function withoutMd(ref) {
  return ref.replace(/^\.\//, "").replace(/\.md$/, "");
}
function sectionDirectory(config, sectionId) {
  return resolveWikiPath(config, sectionId);
}
function buildEntry(page, stamp) {
  const bodyTokens = tokens(page.body);
  const bodyTf = Object.create(null);
  for (const token of bodyTokens)
    bodyTf[token] = (bodyTf[token] ?? 0) + 1;
  return {
    section: page.section,
    title: page.title,
    status: page.status,
    tags: page.tags,
    created: page.created,
    updated: page.updated,
    sources: page.sources,
    related: page.related,
    links: extractLinks(page.body),
    titleTokens: tokens(page.title),
    tagTokens: tokens(page.tags.join(" ")),
    bodyTf,
    bodyLength: bodyTokens.length,
    abstract: abstractOf(page.body),
    stamp
  };
}
function isPageIndexEntry(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const entry = value;
  const strings = (list) => Array.isArray(list) && list.every((item) => typeof item === "string");
  return typeof entry.section === "string" && typeof entry.title === "string" && typeof entry.status === "string" && strings(entry.tags) && typeof entry.created === "string" && typeof entry.updated === "string" && strings(entry.sources) && strings(entry.related) && strings(entry.links) && Array.isArray(entry.titleTokens) && Array.isArray(entry.tagTokens) && entry.bodyTf !== null && typeof entry.bodyTf === "object" && Object.values(entry.bodyTf).every((count) => typeof count === "number") && typeof entry.bodyLength === "number" && typeof entry.abstract === "string" && typeof entry.stamp === "string";
}
function loadIndex(config) {
  const file = resolveWikiPath(config, INDEX_FILE);
  if (!fs4.existsSync(file))
    return { version: INDEX_VERSION, generated: "", pages: {} };
  try {
    const parsed = JSON.parse(fs4.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== INDEX_VERSION || typeof parsed.pages !== "object" || parsed.pages === null) {
      return { version: INDEX_VERSION, generated: "", pages: {} };
    }
    const pages = {};
    for (const [key, value] of Object.entries(parsed.pages)) {
      const match = key.match(PAGE_KEY);
      if (!match || !isPageIndexEntry(value) || value.section !== match[1])
        continue;
      pages[key] = value;
    }
    return { version: INDEX_VERSION, generated: parsed.generated ?? "", pages };
  } catch {
    return { version: INDEX_VERSION, generated: "", pages: {} };
  }
}
function inspectIndexFile(config) {
  const file = resolveWikiPath(config, INDEX_FILE);
  if (!fs4.existsSync(file))
    return { path: file, exists: false, valid: true, pageCount: 0, generated: null };
  try {
    const parsed = JSON.parse(fs4.readFileSync(file, "utf8"));
    const valid = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && parsed.version === INDEX_VERSION && typeof parsed.pages === "object" && parsed.pages !== null;
    if (!valid)
      return { path: file, exists: true, valid: false, pageCount: 0, generated: null };
    const pages = parsed.pages;
    return {
      path: file,
      exists: true,
      valid: true,
      pageCount: Object.keys(pages).length,
      generated: parsed.generated ?? null
    };
  } catch {
    return { path: file, exists: true, valid: false, pageCount: 0, generated: null };
  }
}
function persist(config, index) {
  resolveWikiPath(config, ".");
  fs4.mkdirSync(config.directory, { recursive: true });
  const destination = resolveWikiPath(config, INDEX_FILE);
  const temporary = `${destination}.tmp-${process.pid}-${++tempFileSequence}`;
  try {
    fs4.writeFileSync(temporary, JSON.stringify(index), "utf8");
    fs4.renameSync(temporary, destination);
  } catch (error) {
    try {
      fs4.rmSync(temporary, { force: true });
    } catch {}
    throw error;
  }
}
function schedulePersist(config, state) {
  const previous = PENDING_WRITES.get(config.directory);
  if (previous)
    clearTimeout(previous.timer);
  const timer = setTimeout(() => {
    PENDING_WRITES.delete(config.directory);
    try {
      persist(config, state.index);
    } catch (error) {
      console.error(`decisiontrail: failed to persist wiki index at ${config.directory}`, error);
    }
  }, PERSIST_DEBOUNCE_MS);
  timer.unref?.();
  PENDING_WRITES.set(config.directory, { config, state, timer });
}
function flushWikiIndexPersistence(config) {
  const pending = PENDING_WRITES.get(config.directory);
  if (!pending)
    return;
  clearTimeout(pending.timer);
  PENDING_WRITES.delete(config.directory);
  persist(pending.config, pending.state.index);
}
function rebuildRuntime(config, state) {
  const entries = [];
  for (const [pagePath, entry] of Object.entries(state.index.pages)) {
    entries.push({
      path: pagePath,
      file: path3.join(config.directory, pagePath),
      entry,
      titleSet: new Set(entry.titleTokens),
      tagSet: new Set(entry.tagTokens)
    });
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  state.entries = entries;
  const inbound = new Map;
  for (const { path: pagePath, entry } of entries) {
    for (const link of entry.links) {
      const target = withoutMd(link);
      const sources = inbound.get(target) ?? new Set;
      sources.add(withoutMd(pagePath));
      inbound.set(target, sources);
    }
  }
  state.inbound = inbound;
}
function refresh(config, state) {
  const seen = new Set;
  const errors = [];
  let dirty = false;
  for (const section of config.sections) {
    const directory = sectionDirectory(config, section.id);
    if (!fs4.existsSync(directory))
      continue;
    for (const item of fs4.readdirSync(directory, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith(".md") || item.name === "index.md")
        continue;
      const pagePath = `${section.id}/${item.name}`;
      seen.add(pagePath);
      const absolute = path3.join(directory, item.name);
      let stamp;
      try {
        stamp = stampOf(fs4.statSync(absolute));
      } catch {
        continue;
      }
      if (state.index.pages[pagePath]?.stamp === stamp)
        continue;
      try {
        state.index.pages[pagePath] = buildEntry(readPageCached(absolute, section.id), stamp);
        dirty = true;
      } catch (error) {
        errors.push({ path: pagePath, error: error instanceof Error ? error.message : String(error) });
        if (state.index.pages[pagePath]) {
          delete state.index.pages[pagePath];
          dirty = true;
        }
      }
    }
  }
  for (const pagePath of Object.keys(state.index.pages)) {
    if (!seen.has(pagePath)) {
      delete state.index.pages[pagePath];
      dirty = true;
    }
  }
  state.errors = errors;
  if (dirty) {
    state.index.generated = new Date().toISOString();
    schedulePersist(config, state);
  }
  rebuildRuntime(config, state);
}
function getWikiIndex(config) {
  let state = STATES.get(config.directory);
  if (!state) {
    state = { index: loadIndex(config), entries: [], errors: [], inbound: new Map };
    STATES.set(config.directory, state);
    if (STATES.size > MAX_PROJECT_INDEXES) {
      const oldest = STATES.keys().next().value;
      if (oldest !== undefined)
        STATES.delete(oldest);
    }
  } else {
    STATES.delete(config.directory);
    STATES.set(config.directory, state);
  }
  refresh(config, state);
  return state;
}

// core/store.ts
var LOCK_TIMEOUT_MS = 30000;
var LOCK_STALE_MS = 30000;
var LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
var tempFileSequence2 = 0;
function slugify(value) {
  const slug = normalize(value).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug)
    throw new Error("Title does not produce a valid filename slug.");
  return slug;
}
function quote(value) {
  return JSON.stringify(value);
}
function serializePage(page) {
  const array = (name, values) => values.length ? `${name}: ${JSON.stringify(values)}` : null;
  return [
    "---",
    `title: ${quote(page.title)}`,
    `type: ${quote(page.section)}`,
    `status: ${quote(page.status)}`,
    array("tags", page.tags),
    `created: ${quote(page.created)}`,
    `updated: ${quote(page.updated)}`,
    array("sources", page.sources),
    array("related", page.related),
    "---",
    "",
    page.body.trim(),
    ""
  ].filter((line) => line !== null).join(`
`);
}
function safePath(config, relative) {
  return resolveWikiPath(config, relative);
}
function lockIsStale(lockPath) {
  let lockStat;
  try {
    lockStat = fs5.lstatSync(lockPath);
  } catch (error) {
    if (error.code === "ENOENT")
      return false;
    throw error;
  }
  if (lockStat.isSymbolicLink() || !lockStat.isDirectory())
    throw new Error("Invalid wiki mutation lock.");
  const age = Date.now() - lockStat.mtimeMs;
  let owner = {};
  try {
    const ownerPath = path4.join(lockPath, "owner.json");
    if (fs5.lstatSync(ownerPath).isSymbolicLink())
      throw new Error("Invalid wiki mutation lock.");
    owner = JSON.parse(fs5.readFileSync(ownerPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError))
      throw error;
  }
  if (typeof owner.pid !== "number" || !Number.isInteger(owner.pid) || owner.pid < 1)
    return age >= LOCK_STALE_MS;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    if (error.code === "ESRCH")
      return true;
    return false;
  }
}
function lockStatus(config) {
  const lockPath = safePath(config, ".decisiontrail.lock");
  if (!fs5.existsSync(lockPath))
    return { path: lockPath, present: false, stale: false };
  let stale;
  try {
    stale = lockIsStale(lockPath);
  } catch {
    stale = true;
  }
  return { path: lockPath, present: true, stale };
}
function withMutationLock(config, operation) {
  const wikiRoot = safePath(config, ".");
  fs5.mkdirSync(wikiRoot, { recursive: true });
  const lockPath = safePath(config, ".decisiontrail.lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;; ) {
    try {
      fs5.mkdirSync(lockPath);
    } catch (error) {
      if (error.code !== "EEXIST")
        throw error;
      if (lockIsStale(lockPath))
        throw new Error(`Stale wiki mutation lock at ${lockPath}; remove it before retrying.`);
      if (Date.now() >= deadline)
        throw new Error("Timed out waiting for wiki mutation lock.");
      Atomics.wait(LOCK_SLEEP, 0, 0, 10);
      continue;
    }
    try {
      fs5.writeFileSync(path4.join(lockPath, "owner.json"), JSON.stringify({ pid: process.pid }), { flag: "wx" });
    } catch (error) {
      fs5.rmSync(lockPath, { recursive: true, force: true });
      throw error;
    }
    break;
  }
  try {
    return operation();
  } finally {
    fs5.rmSync(lockPath, { recursive: true, force: true });
  }
}
function writeAtomically(filePath, contents) {
  const temporary = `${filePath}.tmp-${process.pid}-${++tempFileSequence2}-${randomUUID()}`;
  try {
    fs5.writeFileSync(temporary, contents, { encoding: "utf8", flag: "wx" });
    fs5.renameSync(temporary, filePath);
  } catch (error) {
    try {
      fs5.rmSync(temporary, { force: true });
    } catch {}
    throw error;
  }
}
function listPages(config, sectionId) {
  const sections = sectionId ? config.sections.filter((section) => section.id === sectionId) : config.sections;
  return sections.flatMap((section) => {
    const directory = safePath(config, section.id);
    if (!fs5.existsSync(directory))
      return [];
    return fs5.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "index.md").map((entry) => readPageCached(path4.join(directory, entry.name), section.id)).sort((left, right) => left.path.localeCompare(right.path));
  });
}
function sectionIndex(config, sectionId) {
  const pages = listPages(config, sectionId);
  const rows = pages.map((page) => `| [${page.title}](./${path4.basename(page.path)}) | ${page.status} | ${page.updated} | ${abstractOf(page.body)} |`);
  return [
    "<!-- generated by decisiontrail -->",
    `# ${config.sections.find((section) => section.id === sectionId)?.title ?? sectionId}`,
    "",
    "| Page | Status | Updated | Summary |",
    "| --- | --- | --- | --- |",
    ...rows.length ? rows : ["| No pages yet | | | |"],
    ""
  ].join(`
`);
}
function rootIndex(config) {
  const indexedPages = getWikiIndex(config).entries.map(({ path: pagePath, entry }) => ({
    path: pagePath,
    title: entry.title,
    updated: entry.updated
  }));
  const sections = config.sections.map((section) => ({
    section,
    pages: indexedPages.filter((page) => page.path.startsWith(`${section.id}/`))
  }));
  const newest = sections.flatMap(({ pages }) => pages).sort((left, right) => right.updated.localeCompare(left.updated)).slice(0, 10);
  return [
    "<!-- generated by decisiontrail -->",
    "# Project Wiki",
    "",
    ...sections.flatMap(({ section, pages }) => [
      `- [${section.title}](./${section.id}/index.md) — ${pages.length} page${pages.length === 1 ? "" : "s"}${section.hint ? `: ${section.hint}` : ""}`
    ]),
    "",
    "## Recently updated",
    "",
    ...newest.length ? newest.map((page) => `- [${page.title}](./${page.path}) — ${page.updated}`) : ["- No pages yet."],
    ""
  ].join(`
`);
}
function regenerateIndexesUnlocked(config, sectionId) {
  safePath(config, ".");
  fs5.mkdirSync(config.directory, { recursive: true });
  const sections = sectionId ? config.sections.filter((section) => section.id === sectionId) : config.sections;
  for (const section of sections) {
    const directory = safePath(config, section.id);
    fs5.mkdirSync(directory, { recursive: true });
    writeAtomically(safePath(config, `${section.id}/index.md`), sectionIndex(config, section.id));
  }
  writeAtomically(safePath(config, "index.md"), rootIndex(config));
}
function regenerateIndexes(config, sectionId) {
  withMutationLock(config, () => regenerateIndexesUnlocked(config, sectionId));
}
function readPage(config, ref) {
  const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "");
  const relative = normalized.endsWith(".md") ? normalized : `${normalized}.md`;
  const filePath = safePath(config, relative);
  const section = relative.split("/")[0];
  if (!config.sections.some((entry) => entry.id === section))
    throw new Error(`Unknown wiki section "${section}".`);
  if (path4.basename(filePath) === "index.md" || !fs5.existsSync(filePath))
    throw new Error(`Wiki page not found: ${relative}`);
  return readPageCached(filePath, section);
}
function validStatus(section, status) {
  const accepted = section === "adr" ? ["proposed", "accepted", "superseded"] : ["draft", "stable"];
  const result = status ?? (section === "adr" ? "proposed" : "draft");
  if (!accepted.includes(result))
    throw new Error(`Invalid status "${result}" for ${section}; use ${accepted.join(", ")}.`);
  return result;
}
function writePage(config, input) {
  const section = config.sections.find((entry) => entry.id === input.section);
  if (!section)
    throw new Error(`Unknown wiki section "${input.section}".`);
  if (!input.title.trim() || !input.body.trim())
    throw new Error("title and body must be non-empty.");
  const mode = input.mode ?? "create";
  if (!["create", "overwrite", "append"].includes(mode))
    throw new Error(`Unknown write mode "${mode}".`);
  return withMutationLock(config, () => {
    const today = new Date().toISOString().slice(0, 10);
    const pages = listPages(config, section.id);
    let slug = input.slug ? slugify(input.slug) : slugify(input.title);
    if (section.id === "adr" && !/^\d{4}-/.test(slug)) {
      const max = pages.reduce((highest, page) => {
        const number = Number(path4.basename(page.path).match(/^(\d{4})-/)?.[1] ?? 0);
        return Math.max(highest, number);
      }, 0);
      slug = `${String(max + 1).padStart(4, "0")}-${slug}`;
    }
    const relative = `${section.id}/${slug}.md`;
    const filePath = safePath(config, relative);
    const exists = fs5.existsSync(filePath);
    if (mode === "create" && exists)
      throw new Error(`Page already exists: ${relative}; use overwrite or append explicitly.`);
    if (mode !== "create" && !exists)
      throw new Error(`Cannot ${mode} missing page: ${relative}.`);
    const existing = exists ? readPageCached(filePath, section.id) : undefined;
    const body = mode === "append" && existing ? `${existing.body}

${input.body.trim()}` : input.body.trim();
    const page = {
      section: section.id,
      path: relative,
      title: mode === "append" && existing ? existing.title : input.title.trim(),
      status: validStatus(section.id, input.status ?? existing?.status),
      tags: [...new Set([...mode === "append" ? existing?.tags ?? [] : [], ...input.tags ?? []])],
      created: existing?.created ?? today,
      updated: today,
      sources: [...new Set([...mode === "append" ? existing?.sources ?? [] : [], ...input.sources ?? []])],
      related: [...new Set([...mode === "append" ? existing?.related ?? [] : [], ...input.related ?? []])],
      body
    };
    fs5.mkdirSync(path4.dirname(filePath), { recursive: true });
    writeAtomically(safePath(config, relative), serializePage(page));
    invalidatePageCache(filePath);
    regenerateIndexesUnlocked(config, section.id);
    return { path: relative, mode };
  });
}
function resolveDeletionTargets(config, refs) {
  if (!Array.isArray(refs) || refs.length === 0)
    throw new Error("refs must be a non-empty array of wiki-relative paths.");
  const targets = [];
  const missing = [];
  const seen = new Set;
  for (const ref of refs) {
    if (typeof ref !== "string" || ref.trim() === "")
      throw new Error("Every ref must be a non-empty wiki-relative path.");
    const normalized = ref.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.md$/, "");
    if (seen.has(normalized))
      continue;
    seen.add(normalized);
    const filePath = safePath(config, `${normalized}.md`);
    const section = normalized.split("/")[0];
    if (!config.sections.some((entry) => entry.id === section) || path4.basename(filePath) === "index.md" || !fs5.existsSync(filePath)) {
      missing.push(normalized);
      continue;
    }
    targets.push({ normalized, filePath });
  }
  return { targets, missing };
}
function previewDeletePages(config, refs) {
  const { targets, missing } = resolveDeletionTargets(config, refs);
  return { wouldDelete: targets.map((target) => target.normalized), missing };
}
function deletePages(config, refs) {
  return withMutationLock(config, () => {
    const { targets, missing } = resolveDeletionTargets(config, refs);
    const deleted = [];
    for (const target of targets) {
      fs5.rmSync(target.filePath);
      invalidatePageCache(target.filePath);
      deleted.push(target.normalized);
    }
    if (deleted.length)
      regenerateIndexesUnlocked(config);
    return { deleted, missing };
  });
}
function auditWiki(config) {
  const state = getWikiIndex(config);
  const issues = [];
  for (const error of state.errors) {
    issues.push({ kind: "invalid-frontmatter", path: error.path, detail: error.error });
  }
  const pages = [];
  for (const { file, entry } of state.entries) {
    try {
      pages.push(readPageCached(file, entry.section));
    } catch {}
  }
  const titles = new Map;
  const pagePaths = new Set(pages.map((page) => withoutMd(page.path)));
  for (const page of pages) {
    if (!page.title)
      issues.push({ kind: "missing-title", path: page.path, detail: "Frontmatter title is empty." });
    if (!page.created || !page.updated)
      issues.push({ kind: "missing-date", path: page.path, detail: "created or updated date is missing." });
    const titleKey = normalize(page.title).trim();
    const previous = titles.get(titleKey);
    if (previous)
      issues.push({ kind: "duplicate-title", path: page.path, detail: `Same normalized title as ${previous}.` });
    else
      titles.set(titleKey, page.path);
  }
  for (const { path: pagePath, entry } of state.entries) {
    for (const link of entry.links) {
      if (!pagePaths.has(link))
        issues.push({ kind: "broken-link", path: pagePath, detail: `Unresolved wiki link [[${link}]].` });
    }
  }
  const orphans = pages.filter((page) => (state.inbound.get(withoutMd(page.path))?.size ?? 0) === 0).map((page) => withoutMd(page.path));
  const nearDuplicates = [];
  const pageTokens = pages.map((page) => new Set(`${page.title} ${page.body}`.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []));
  for (let leftIndex = 0;leftIndex < pages.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1;rightIndex < pages.length; rightIndex += 1) {
      const left = pageTokens[leftIndex];
      const right = pageTokens[rightIndex];
      let intersection = 0;
      for (const token of left)
        if (right.has(token))
          intersection += 1;
      const union = left.size + right.size - intersection;
      const similarity = union ? intersection / union : 0;
      if (similarity >= 0.72)
        nearDuplicates.push({ left: pages[leftIndex].path, right: pages[rightIndex].path, similarity: Number(similarity.toFixed(2)) });
    }
  }
  const indexDrift = [];
  for (const section of config.sections) {
    const filePath = safePath(config, `${section.id}/index.md`);
    let expected = "";
    try {
      expected = sectionIndex(config, section.id);
    } catch {
      indexDrift.push(`${section.id}/index.md`);
      continue;
    }
    if (!fs5.existsSync(filePath) || fs5.readFileSync(filePath, "utf8") !== expected) {
      indexDrift.push(`${section.id}/index.md`);
    }
  }
  const rootIndexPath = safePath(config, "index.md");
  let expectedRootIndex = "";
  try {
    expectedRootIndex = rootIndex(config);
  } catch {
    indexDrift.push("index.md");
  }
  if (!indexDrift.includes("index.md") && (!fs5.existsSync(rootIndexPath) || fs5.readFileSync(rootIndexPath, "utf8") !== expectedRootIndex)) {
    indexDrift.push("index.md");
  }
  const mergeCandidates = nearDuplicates.filter((candidate) => candidate.similarity >= 0.85).map((candidate) => ({
    left: candidate.left,
    right: candidate.right,
    similarity: candidate.similarity,
    suggestion: `High content overlap — consider merging ${candidate.left} into ${candidate.right}.`
  }));
  return { pageCount: pages.length, issues, orphans, nearDuplicates, mergeCandidates, indexDrift };
}
function statusSummary(config) {
  const pages = [];
  const invalidPages = [];
  const counts = new Map;
  for (const section of config.sections) {
    const directory = safePath(config, section.id);
    if (!fs5.existsSync(directory)) {
      counts.set(section.id, 0);
      continue;
    }
    const files = fs5.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "index.md");
    counts.set(section.id, files.length);
    for (const file of files) {
      const filePath = path4.join(directory, file.name);
      try {
        pages.push(readPageCached(filePath, section.id));
      } catch (error) {
        invalidPages.push({
          path: `${section.id}/${file.name}`,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }
  return {
    root: config.directory,
    sections: config.sections.map((section) => ({
      id: section.id,
      title: section.title,
      count: counts.get(section.id) ?? 0
    })),
    pageCount: [...counts.values()].reduce((total, count) => total + count, 0),
    invalidPages,
    newest: pages.sort((left, right) => right.updated.localeCompare(left.updated)).slice(0, 5).map(({ path: pagePath, title, updated }) => ({ path: pagePath, title, updated }))
  };
}
function diagnoseWiki(config) {
  const problems = [];
  const projectRootExists = fs5.existsSync(config.root);
  if (projectRootExists && !fs5.statSync(config.root).isDirectory()) {
    problems.push(`Project root exists but is not a directory: ${config.root}`);
  }
  let wikiRoot = config.directory;
  try {
    wikiRoot = safePath(config, ".");
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  const wikiRootExists = fs5.existsSync(wikiRoot);
  if (wikiRootExists && !fs5.statSync(wikiRoot).isDirectory()) {
    problems.push(`Wiki root exists but is not a directory: ${wikiRoot}`);
  }
  let writableCheckPath = wikiRootExists ? wikiRoot : path4.dirname(wikiRoot);
  while (!fs5.existsSync(writableCheckPath)) {
    const parent = path4.dirname(writableCheckPath);
    if (parent === writableCheckPath)
      break;
    writableCheckPath = parent;
  }
  let wikiRootWritable = null;
  if (fs5.existsSync(writableCheckPath)) {
    try {
      fs5.accessSync(writableCheckPath, fs5.constants.W_OK);
      wikiRootWritable = true;
    } catch {
      wikiRootWritable = false;
      problems.push(`No write access to ${writableCheckPath}; wiki writes will fail.`);
    }
  }
  const sections = config.sections.map((section) => {
    try {
      return { id: section.id, title: section.title, exists: fs5.existsSync(safePath(config, section.id)) };
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      return { id: section.id, title: section.title, exists: false };
    }
  });
  const index = inspectIndexFile(config);
  if (index.exists && !index.valid) {
    problems.push(`Wiki index at ${index.path} is malformed or outdated; it will be rebuilt automatically on next read.`);
  }
  const lock = lockStatus(config);
  if (lock.present && lock.stale) {
    problems.push(`Stale wiki mutation lock at ${lock.path}; remove it before retrying writes.`);
  }
  return {
    root: config.directory,
    projectRoot: config.root,
    sections,
    filesystem: { projectRootExists, wikiRootExists, wikiRootWritable },
    index,
    lock,
    problems
  };
}
// core/search.ts
var GRAPH_BOOST = 1.15;
var GRAPH_TOP = 10;
function snippetFor(body, terms) {
  const lines = body.split(/\r?\n/);
  const relevant = lines.map((line, index) => ({ line, index, hits: terms.filter((term) => normalize(line).includes(term)).length })).filter((line) => line.hits > 0).sort((left, right) => right.hits - left.hits || left.index - right.index).slice(0, 3).sort((left, right) => left.index - right.index);
  return relevant.map(({ line }) => line.trim()).join(" … ").slice(0, 420);
}
function searchWiki(config, options) {
  const terms = [...new Set(tokens(options.query))];
  if (!terms.length)
    return [];
  const state = getWikiIndex(config);
  const scoped = options.section ? state.entries.filter((item) => item.entry.section === options.section) : state.entries;
  if (!scoped.length)
    return [];
  const phrase = normalize(options.query).trim();
  const documentFrequency = new Map;
  for (const term of terms) {
    let count = 0;
    for (const { entry, titleSet, tagSet } of scoped) {
      if ((entry.bodyTf[term] ?? 0) > 0 || titleSet.has(term) || tagSet.has(term))
        count += 1;
    }
    documentFrequency.set(term, count);
  }
  let hits = scoped.map(({ path, file, entry, titleSet, tagSet }) => {
    let score = 0;
    const matched = [];
    for (const term of terms) {
      const tf = entry.bodyTf[term] ?? 0;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + scoped.length / (1 + df));
      const termScore = tf * idf + (titleSet.has(term) ? 5 : 0) + (tagSet.has(term) ? 4 : 0);
      if (termScore > 0)
        matched.push(term);
      score += termScore;
    }
    if (phrase && normalize(entry.title).includes(phrase))
      score *= 8;
    else if (terms.some((term) => titleSet.has(term)))
      score *= 2;
    return { path, file, entry, score, matched };
  }).filter((hit) => hit.score > 0).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  const neighbours = new Set;
  for (const hit of hits.slice(0, GRAPH_TOP)) {
    for (const target of hit.entry.links)
      neighbours.add(withoutMd(target));
    for (const target of hit.entry.related)
      neighbours.add(withoutMd(target));
  }
  if (neighbours.size) {
    hits = hits.map((hit) => neighbours.has(withoutMd(hit.path)) ? { ...hit, score: hit.score * GRAPH_BOOST } : hit).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  }
  const limit = Math.max(1, Math.min(options.limit ?? 8, 50));
  return hits.slice(0, Math.max(limit * 4, 24)).map((hit) => {
    let page;
    try {
      page = readPageCached(hit.file, hit.entry.section);
    } catch {
      page = undefined;
    }
    let score = hit.score;
    if (page && phrase && normalize(page.body).includes(phrase))
      score += 3;
    const linkedBy = [...state.inbound.get(withoutMd(hit.path)) ?? []].slice(0, 5);
    return {
      path: hit.path,
      title: hit.entry.title,
      status: hit.entry.status,
      score: Number(score.toFixed(3)),
      matchedTerms: hit.matched,
      snippet: page ? snippetFor(page.body, terms) : "",
      ...linkedBy.length ? { linkedBy } : {}
    };
  }).sort((left, right) => Number(right.score) - Number(left.score) || String(left.path).localeCompare(String(right.path))).slice(0, limit);
}
// adapters/claude/src/installer.ts
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs6 from "node:fs";
import os from "node:os";
import path5 from "node:path";
var INSTALL_MARKER = ".decisiontrail-install.json";
var INSTALL_LOCK = ".decisiontrail-install.lock";
var PLUGIN_NAME = "decisiontrail";
function filesIn(directory) {
  return fs6.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name)).flatMap((entry) => {
    const full = path5.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(full) : [full];
  });
}
function packageMetadata(packageRoot) {
  const manifest = JSON.parse(fs6.readFileSync(path5.join(packageRoot, "package.json"), "utf8"));
  if (typeof manifest.name !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(manifest.name) || typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    throw new Error('package.json must define a valid npm name and version to use "connect".');
  }
  return { name: manifest.name, version: manifest.version };
}
function hash(content) {
  return createHash("sha256").update(content).digest("hex");
}
function relativePath(root, destination) {
  const relative = path5.relative(root, destination);
  if (relative === "" || relative === ".." || relative.startsWith(`..${path5.sep}`) || path5.isAbsolute(relative)) {
    throw new Error(`Claude plugin file is outside its install directory: ${destination}`);
  }
  return relative.split(path5.sep).join("/");
}
function resolveRelative(root, relative) {
  if (!relative || relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`Invalid Claude plugin path in install marker: ${relative}`);
  }
  const resolved = path5.resolve(root, ...relative.split("/"));
  if (relativePath(root, resolved) !== relative) {
    throw new Error(`Invalid Claude plugin path in install marker: ${relative}`);
  }
  return resolved;
}
function pluginRootFromPlan(plan) {
  const marker = plan.find((file) => path5.basename(file.path) === INSTALL_MARKER);
  if (!marker)
    throw new Error("Claude install plan is missing its ownership marker.");
  return path5.dirname(marker.path);
}
function withClaudeInstallLock(pluginRoot, operation) {
  const parent = path5.dirname(pluginRoot);
  fs6.mkdirSync(parent, { recursive: true, mode: 448 });
  const lockPath = path5.join(parent, INSTALL_LOCK);
  let descriptor;
  try {
    descriptor = fs6.openSync(lockPath, "wx", 384);
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error(`Another Claude plugin installation is in progress. If it was interrupted, remove ${lockPath} before retrying.`);
    }
    throw error;
  }
  try {
    fs6.writeFileSync(descriptor, `${process.pid}
`);
    return operation();
  } finally {
    try {
      fs6.closeSync(descriptor);
    } finally {
      fs6.rmSync(lockPath, { force: true });
    }
  }
}
function validateClaudeInstall(pluginRoot) {
  let rootStat;
  try {
    rootStat = fs6.lstatSync(pluginRoot);
  } catch (error) {
    if (error.code === "ENOENT")
      return false;
    throw error;
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite existing Claude plugin path: ${pluginRoot}`);
  }
  const markerPath = path5.join(pluginRoot, INSTALL_MARKER);
  let markerStat;
  try {
    markerStat = fs6.lstatSync(markerPath);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
    }
    throw error;
  }
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
  }
  const marker = JSON.parse(fs6.readFileSync(markerPath, "utf8"));
  const markerFiles = marker.files;
  if (marker.managedBy !== PLUGIN_NAME || typeof marker.package !== "string" || markerFiles === null || typeof markerFiles !== "object" || Array.isArray(markerFiles)) {
    throw new Error(`Refusing to overwrite unmanaged Claude plugin directory: ${pluginRoot}`);
  }
  const expectedFiles = markerFiles;
  const expectedPaths = Object.keys(expectedFiles).sort();
  const actualPaths = filesIn(pluginRoot).map((file) => relativePath(pluginRoot, file)).filter((file) => file !== INSTALL_MARKER).sort();
  if (expectedPaths.length !== actualPaths.length || expectedPaths.some((file, index) => file !== actualPaths[index])) {
    throw new Error(`Refusing to replace modified Claude plugin files: ${pluginRoot}`);
  }
  for (const relative of expectedPaths) {
    const expectedHash = expectedFiles[relative];
    const file = resolveRelative(pluginRoot, relative);
    const stat = fs6.lstatSync(file);
    if (typeof expectedHash !== "string" || !stat.isFile() || stat.isSymbolicLink() || hash(fs6.readFileSync(file, "utf8")) !== expectedHash) {
      throw new Error(`Refusing to replace modified Claude plugin file: ${file}`);
    }
  }
  return true;
}
function planClaudeAssets(packageRoot, homeDirectory = os.homedir(), configDirectory = process.env.CLAUDE_CONFIG_DIR || path5.join(homeDirectory, ".claude")) {
  const sourceRoot = path5.join(packageRoot, "adapters", "claude");
  const metadata = packageMetadata(packageRoot);
  const manifestPath = path5.join(sourceRoot, ".claude-plugin", "plugin.json");
  if (!fs6.existsSync(manifestPath)) {
    throw new Error(`Claude plugin manifest is missing: ${manifestPath}; run npm run build.`);
  }
  const pluginManifest = JSON.parse(fs6.readFileSync(manifestPath, "utf8"));
  if (pluginManifest.name !== PLUGIN_NAME) {
    throw new Error(`Claude plugin manifest must name "${PLUGIN_NAME}".`);
  }
  const pluginRoot = path5.join(path5.resolve(configDirectory), "skills", PLUGIN_NAME);
  const plan = [
    {
      path: path5.join(pluginRoot, ".claude-plugin", "plugin.json"),
      content: `${JSON.stringify({ ...pluginManifest, version: metadata.version }, null, 2)}
`
    }
  ];
  for (const [source, relative] of [
    [path5.join(sourceRoot, "config.json"), "config.json"],
    [path5.join(sourceRoot, "dist", "cli.js"), path5.join("dist", "cli.js")]
  ]) {
    if (!fs6.existsSync(source)) {
      throw new Error(`Claude CLI bundle file is missing: ${source}; run npm run build.`);
    }
    plan.push({
      path: path5.join(pluginRoot, relative),
      content: fs6.readFileSync(source, "utf8")
    });
  }
  for (const directory of ["agents", "commands", "skills", "hooks"]) {
    const sourceDirectory = path5.join(sourceRoot, directory);
    if (!fs6.existsSync(sourceDirectory)) {
      throw new Error(`Claude adapter files are missing: ${sourceDirectory}; run npm run build.`);
    }
    for (const source of filesIn(sourceDirectory)) {
      const relative = path5.relative(sourceDirectory, source);
      plan.push({
        path: path5.join(pluginRoot, directory, relative),
        content: fs6.readFileSync(source, "utf8")
      });
    }
  }
  const files = Object.fromEntries(plan.map((file) => [relativePath(pluginRoot, file.path), hash(file.content)]));
  const marker = {
    managedBy: PLUGIN_NAME,
    package: `${metadata.name}@${metadata.version}`,
    files
  };
  return [
    ...plan,
    {
      path: path5.join(pluginRoot, INSTALL_MARKER),
      content: `${JSON.stringify(marker, null, 2)}
`
    }
  ];
}
function installClaudeAssetsLocked(plan) {
  const pluginRoot = pluginRootFromPlan(plan);
  const updated = validateClaudeInstall(pluginRoot);
  const parent = path5.dirname(pluginRoot);
  fs6.mkdirSync(parent, { recursive: true, mode: 448 });
  const stagingRoot = fs6.mkdtempSync(path5.join(parent, ".decisiontrail-install-"));
  const incomingRoot = path5.join(stagingRoot, "incoming");
  const backupRoot = path5.join(parent, `.decisiontrail-backup-${path5.basename(stagingRoot)}`);
  let movedExisting = false;
  try {
    for (const { path: destination, content } of plan) {
      const stagedFile = path5.join(incomingRoot, ...relativePath(pluginRoot, destination).split("/"));
      fs6.mkdirSync(path5.dirname(stagedFile), { recursive: true, mode: 448 });
      fs6.writeFileSync(stagedFile, content, { encoding: "utf8", flag: "wx", mode: 384 });
    }
    if (updated) {
      fs6.renameSync(pluginRoot, backupRoot);
      movedExisting = true;
      try {
        if (!validateClaudeInstall(backupRoot)) {
          throw new Error(`Previous Claude plugin is missing from ${backupRoot}`);
        }
      } catch (error) {
        try {
          fs6.renameSync(backupRoot, pluginRoot);
          movedExisting = false;
        } catch (restoreError) {
          throw new Error(`Claude plugin changed during update; the previous plugin is preserved at ${backupRoot}: ${restoreError.message}`);
        }
        throw new Error(`Claude plugin changed during update; the previous version was restored: ${error.message}`);
      }
    }
    try {
      fs6.renameSync(incomingRoot, pluginRoot);
    } catch (error) {
      if (movedExisting) {
        try {
          fs6.renameSync(backupRoot, pluginRoot);
          movedExisting = false;
        } catch (restoreError) {
          throw new Error(`Claude plugin install failed; the previous plugin is preserved at ${backupRoot}: ${restoreError.message}`);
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
        throw new Error(`Claude plugin changed during update; the previous files are preserved at ${backupRoot}: ${error.message}`);
      }
      fs6.rmSync(backupRoot, { recursive: true, force: true });
    }
    return { installed: plan.length - 1, updated };
  } finally {
    fs6.rmSync(stagingRoot, { recursive: true, force: true });
  }
}
function windowsShellArgument(argument) {
  if (!/^[A-Za-z0-9_+./:@#=-]+$/.test(argument)) {
    throw new Error("Installer argument cannot be represented safely by cmd.exe.");
  }
  return `"${argument}"`;
}
function run(command, args) {
  const windows = process.platform === "win32";
  const result = spawnSync(command, windows ? args.map(windowsShellArgument) : args, {
    stdio: "inherit",
    shell: windows
  });
  if (result.error)
    throw new Error(`Could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? "unknown"}.`);
  }
}
function installTarget(target, packageRoot, options = {}) {
  if (target !== "claude" && target !== "opencode") {
    throw new Error("Usage: decisiontrail connect <opencode|claude> [--dry-run].");
  }
  const dryRun = options.dryRun ?? false;
  const runCommand = options.runCommand ?? run;
  const metadata = packageMetadata(packageRoot);
  if (target === "opencode") {
    const command = ["plugin", "add", `${metadata.name}@latest`];
    if (dryRun)
      return [`Would run: opencode ${command.join(" ")}`];
    runCommand("opencode", command);
    return [`OpenCode plugin installed from npm package ${metadata.name}@latest.`];
  }
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const configDirectory = options.claudeConfigDirectory ?? process.env.CLAUDE_CONFIG_DIR ?? path5.join(homeDirectory, ".claude");
  const plan = planClaudeAssets(packageRoot, homeDirectory, configDirectory);
  const pluginRoot = pluginRootFromPlan(plan);
  if (dryRun) {
    const updated = validateClaudeInstall(pluginRoot);
    return [
      `Would ${updated ? "update" : "install"} the Claude Code plugin and local CLI under ${pluginRoot}.`
    ];
  }
  return withClaudeInstallLock(pluginRoot, () => {
    validateClaudeInstall(pluginRoot);
    const result = installClaudeAssetsLocked(plan);
    return [
      "Claude Code plugin and local CLI installed.",
      `${result.updated ? "Updated" : "Installed"} ${result.installed} plugin files under ${pluginRoot}.`
    ];
  });
}

// adapters/claude/src/cli.ts
var USAGE = `usage: decisiontrail <command> [options]

connect <opencode|claude> [--dry-run]
install <opencode|claude> [--dry-run] (alias)
status
  search <query> [--section id] [--limit n]
  read <section/slug | section/slug.md>
  list [--section id] [--tag t] [--status s] [--limit n]
  write --section id --title "t" [--mode create|overwrite|append] [--status s]
        [--tags a,b] [--sources a,b] [--related a,b] [--slug s]    body on stdin
  index [--section id]
  delete <path.md> [more paths...] [--dry-run] [--yes]
    without --yes, lists what would be deleted and deletes nothing;
    --dry-run always previews, even alongside --yes
  audit
  doctor
  stop-hook (invoked by the Claude Code Stop hook; reads hook JSON on stdin)`;
var CLI_INVOCATION = 'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/decisiontrail/dist/cli.js"';

class UsageError extends Error {
}
function packageRoot() {
  let directory = path6.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0;depth < 6; depth++) {
    if (fs7.existsSync(path6.join(directory, "package.json")) && fs7.existsSync(path6.join(directory, "adapters", "claude"))) {
      return directory;
    }
    const parent = path6.dirname(directory);
    if (parent === directory)
      break;
    directory = parent;
  }
  throw new UsageError("connect and install must be run through npx decisiontrail from the npm package.");
}
function parseArgs(argv, booleanFlags = new Set) {
  const positional = [];
  const flags = new Map;
  for (let index = 0;index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (booleanFlags.has(name)) {
      flags.set(name, "true");
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new UsageError(`option ${arg} needs a value.`);
    flags.set(name, value);
    index++;
  }
  return { positional, flags };
}
var BOOLEAN_FLAGS = {
  delete: new Set(["dry-run", "yes"])
};
function list(value) {
  return value === undefined ? undefined : value.split(",").map((item) => item.trim()).filter(Boolean);
}
function required(flags, key) {
  const value = flags.get(key);
  if (!value)
    throw new UsageError(`--${key} is required.`);
  return value;
}
function parseLimit(flags, max) {
  const value = flags.get("limit");
  if (value === undefined)
    return;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw new UsageError(`--limit must be an integer between 1 and ${max}.`);
  }
  return limit;
}
function readStdin() {
  if (process.stdin.isTTY)
    throw new UsageError("write expects the page body on stdin (heredoc or pipe).");
  const body = fs7.readFileSync(0, "utf8");
  if (body.trim() === "")
    throw new UsageError("write got an empty body on stdin.");
  return body;
}
function json(value) {
  return JSON.stringify(value);
}
function pageLine(page) {
  const tags = page.tags.length ? ` [${page.tags.join(",")}]` : "";
  return `${page.path} | ${page.status} | ${page.title}${tags}`;
}
function install(args) {
  const [target, ...flags] = args;
  const unknown = flags.find((flag) => flag !== "--dry-run");
  if (unknown)
    throw new UsageError(`unknown install option "${unknown}".`);
  for (const line of installTarget(target, packageRoot(), {
    dryRun: flags.includes("--dry-run")
  })) {
    console.log(line);
  }
}
function run2(config, command, positional, flags) {
  switch (command) {
    case "status":
      return json(statusSummary(config));
    case "search": {
      const query = positional.join(" ");
      if (!query)
        throw new UsageError("search needs a query.");
      return searchWiki(config, {
        query,
        section: flags.get("section"),
        limit: parseLimit(flags, 50)
      }).map((hit) => json(hit)).join(`
`);
    }
    case "read": {
      if (!positional[0])
        throw new UsageError("read needs a section/slug reference.");
      const page = readPage(config, positional[0]);
      return `${pageLine(page)}

${page.body}`;
    }
    case "list": {
      const limit = parseLimit(flags, 100) ?? 100;
      const tag = flags.get("tag");
      const status = flags.get("status");
      return listPages(config, flags.get("section")).filter((page) => tag === undefined || page.tags.includes(tag)).filter((page) => status === undefined || page.status === status).slice(0, limit).map(({ body: _body, ...page }) => pageLine(page)).join(`
`);
    }
    case "write": {
      const result = writePage(config, {
        section: required(flags, "section"),
        title: required(flags, "title"),
        body: readStdin(),
        mode: flags.get("mode"),
        status: flags.get("status"),
        tags: list(flags.get("tags")),
        sources: list(flags.get("sources")),
        related: list(flags.get("related")),
        slug: flags.get("slug")
      });
      return json(result);
    }
    case "index": {
      const section = flags.get("section");
      regenerateIndexes(config, section);
      return json({ regenerated: section ?? "all", root: config.directory });
    }
    case "delete": {
      if (positional.length === 0)
        throw new UsageError("delete needs at least one wiki-relative path.");
      const dryRun = flags.get("dry-run") === "true";
      const confirmed = flags.get("yes") === "true";
      if (dryRun || !confirmed) {
        const preview = previewDeletePages(config, positional);
        return json({ ...preview, confirmed: false });
      }
      return json({ ...deletePages(config, positional), confirmed: true });
    }
    case "audit":
      return json(auditWiki(config));
    case "doctor":
      return json(diagnoseWiki(config));
    default:
      throw new UsageError(`unknown command "${command}".`);
  }
}
function stopHook() {
  let raw = "";
  try {
    raw = fs7.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  let input = {};
  try {
    input = raw ? JSON.parse(raw) : {};
  } catch {
    return;
  }
  if (input.stop_hook_active)
    return;
  const reason = [
    "Before finishing, check whether this turn produced durable project knowledge worth",
    "recording in the wiki: a decision with rationale (ADR), a concept worth explaining,",
    "an architecture change, or a durable feedback/preference.",
    `If so, run \`${CLI_INVOCATION} status\` for the configured sections, search first with`,
    `\`${CLI_INVOCATION} search "<topic>"\` to avoid duplicating an existing page, then capture`,
    `it concisely with \`${CLI_INVOCATION} write --section <id> --title "<title>" --mode create\``,
    "(page body on stdin). Never write wiki files directly.",
    "If nothing durable happened this turn, do nothing and invent nothing."
  ].join(" ");
  console.log(JSON.stringify({ decision: "block", reason }));
}
function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    return;
  }
  let config;
  try {
    if (command === "install" || command === "connect") {
      install(rest);
      return;
    }
    if (command === "stop-hook") {
      stopHook();
      return;
    }
    const { positional, flags } = parseArgs(rest, BOOLEAN_FLAGS[command] ?? new Set);
    config = resolveConfig(undefined, process.env.CLAUDE_PROJECT_DIR ?? process.cwd(), path6.join(path6.dirname(fileURLToPath(import.meta.url)), "..", "config.json"));
    const output = run2(config, command, positional, flags);
    if (output)
      console.log(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`decisiontrail: ${message}`);
    if (error instanceof UsageError)
      console.error(USAGE);
    process.exitCode = 1;
  } finally {
    if (config)
      flushWikiIndexPersistence(config);
  }
}
main();
