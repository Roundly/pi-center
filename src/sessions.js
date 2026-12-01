// Session discovery and parsing for pi (JSONL session files).
// Scans the pi session directory, keeps a cache keyed by mtime+size, and derives
// the fields the command center needs (title, model, tokens, last message, ...).

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { oneLine, cleanText } from "./text.js";

const MAX_FULL_PARSE_BYTES = 16 * 1024 * 1024;

export function centerConfigPath(env = process.env, home = env.HOME || os.homedir()) {
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "pi-center", "config.json");
}

function readSettings(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return {};
  }
}

function absoluteDir(dir, home) {
  if (dir === "~") return home;
  if (dir.startsWith("~/")) return path.join(home, dir.slice(2));
  return path.resolve(dir);
}

function defaultAgentDir(home) {
  const standard = path.join(home, ".pi", "agent");
  const managed = path.join(home, "Agent", "pi");
  const { sessionDir } = readSettings(path.join(standard, "settings.json"));
  if ((typeof sessionDir === "string" && sessionDir.trim()) || fs.existsSync(path.join(standard, "sessions"))) return standard;
  if (fs.existsSync(path.join(managed, "install", "current-version")) &&
      fs.existsSync(path.join(managed, "bin", "pi"))) return managed;
  return standard;
}

export function resolveDirs(env = process.env) {
  const home = env.HOME || os.homedir();
  const config = readSettings(centerConfigPath(env, home));
  const recordedAgent = typeof config.agentDir === "string" && config.agentDir.trim();
  const agentDir = absoluteDir(env.PI_CODING_AGENT_DIR || recordedAgent || defaultAgentDir(home), home);
  const settings = readSettings(path.join(agentDir, "settings.json"));
  const configuredSessions = typeof settings.sessionDir === "string" && settings.sessionDir.trim();
  const sessionDir = absoluteDir(env.PI_CODING_AGENT_SESSION_DIR || configuredSessions || path.join(agentDir, "sessions"), home);
  const centerDir = absoluteDir(env.PI_CENTER_DIR || path.join(agentDir, "center"), home);
  const paseoHome = absoluteDir(env.PASEO_HOME || path.join(home, ".paseo"), home);
  return { home, agentDir, sessionDir, centerDir, paseoHome };
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n");
}

function addUsage(target, usage) {
  if (!usage || typeof usage !== "object") return;
  target.input += Number(usage.input) || 0;
  target.output += Number(usage.output) || 0;
  target.cacheRead += Number(usage.cacheRead) || 0;
  target.cacheWrite += Number(usage.cacheWrite) || 0;
}

function listSessionFiles(root, maxDepth = 3) {
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        out.push(full);
      }
    }
  };
  walk(root, 0);
  return out;
}

function emptyStats() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function parseLines(text, { skipFirst = false } = {}) {
  const lines = text.split("\n");
  const out = [];
  for (let i = skipFirst ? 1 : 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A partially written final line is normal while pi is running.
    }
  }
  return out;
}

function parseSession(file, stat) {
  let entries;
  let tailEntries;
  const truncated = stat.size > MAX_FULL_PARSE_BYTES;
  if (truncated) {
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(64 * 1024);
      const headRead = fs.readSync(fd, head, 0, head.length, 0);
      const headEnd = head.subarray(0, headRead).lastIndexOf(0x0a);
      // Include the preceding byte to keep the first line when the tail
      // window happens to start exactly on a JSONL record boundary.
      const tail = Buffer.alloc(4 * 1024 * 1024 + 1);
      const tailRead = fs.readSync(fd, tail, 0, tail.length, stat.size - tail.length);
      const tailStart = tail.subarray(0, tailRead).indexOf(0x0a);
      tailEntries = tailStart < 0 ? [] : parseLines(tail.toString("utf8", tailStart + 1, tailRead));
      entries = [...parseLines(head.toString("utf8", 0, headEnd + 1)), ...tailEntries];
    } finally {
      fs.closeSync(fd);
    }
  } else {
    entries = parseLines(fs.readFileSync(file, "utf8"));
  }

  let header = null;
  for (const entry of entries) {
    if (entry && entry.type === "session") {
      header = entry;
      break;
    }
  }
  if (!header) return null;

  const stats = emptyStats();
  let name = "";
  let model = "";
  let provider = "";
  let thinking = "";
  let lastEntryAt = 0;
  let lastEntryType = "";
  let messageCount = 0;
  let assistantCount = 0;

  // Whole-file fields: name, cumulative usage and physical message counts.
  // The active branch is allowed to differ from the physical tail, so none of
  // the final-message fields below are taken from this loop.
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const ts = Date.parse(entry.timestamp || "") || 0;
    if (ts > lastEntryAt) lastEntryAt = ts;
    lastEntryType = String(entry.type || "");

    if (entry.type === "session_info") {
      name = typeof entry.name === "string" ? entry.name : "";
      continue;
    }
    if (entry.type === "usage") {
      addUsage(stats, entry.usage);
      continue;
    }
    if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
    const role = String(entry.message.role || "");
    if (role === "user" || role === "assistant") messageCount++;
    if (role === "assistant") {
      assistantCount++;
      addUsage(stats, entry.message.usage);
    }
  }

  // pi stores sessions as an append-only tree. The active leaf is the last
  // entry physically written; follow parentId back to the root for the branch
  // that the next model request would use. Version 1 sessions are linear and
  // entries without ids are treated as linear too.
  const hasEntryId = (entry) => entry && entry.type !== "session" && typeof entry.id === "string" && entry.id;
  const treeEntries = entries.filter(hasEntryId);
  const version = Number(header.version) || 0;
  const hasTreeLinks = treeEntries.some((entry) =>
    Object.prototype.hasOwnProperty.call(entry, "parentId"),
  );
  const usesTree = version >= 2 && (hasTreeLinks || truncated);
  let activeEntries = tailEntries ?? entries;
  let branchPartial = false;
  let activeLeafId = "";
  if (usesTree) {
    const byId = new Map();
    for (const entry of treeEntries) byId.set(entry.id, entry);
    const leaf = tailEntries ? tailEntries.findLast(hasEntryId) : treeEntries.at(-1);
    branchPartial = !leaf;
    activeLeafId = leaf?.id || "";
    const path = [];
    const seen = new Set();
    let current = leaf;
    while (current) {
      const id = String(current.id || "");
      if (!id || seen.has(id)) {
        branchPartial = true;
        break;
      }
      seen.add(id);
      path.push(current);
      if (!current.parentId) break;
      const parent = byId.get(String(current.parentId));
      if (!parent) {
        // The active path starts before the scanned head/tail window, or the
        // file is malformed. The preview will be labelled incomplete.
        branchPartial = true;
        break;
      }
      current = parent;
    }
    path.reverse();
    activeEntries = path;
  }

  // A disconnected tree still has a verified path from the leaf up to the
  // missing ancestor. Only that path can provide recent messages and status.
  const previewIncomplete = branchPartial || (truncated && !usesTree);

  let firstUser = "";
  let lastUser = "";
  let lastAssistant = "";
  let lastAssistantAt = 0;
  let lastAssistantStop = "";
  let lastRole = "";
  let lastStopReason = "";
  let lastMessageAt = 0;
  let activeMessageCount = 0;
  let activeAssistantCount = 0;

  for (const entry of activeEntries) {
    if (!entry) continue;
    if (entry.type === "model_change") {
      if (entry.provider) provider = String(entry.provider);
      if (entry.modelId) model = String(entry.modelId);
      continue;
    }
    if (entry.type === "thinking_level_change") {
      if (entry.thinkingLevel) thinking = String(entry.thinkingLevel);
      continue;
    }
    if (entry.type !== "message") continue;
    const msg = entry.message;
    if (!msg || typeof msg !== "object") continue;
    const ts = Date.parse(entry.timestamp || "") || 0;
    const role = String(msg.role || "");
    if (!["user", "assistant", "toolResult", "custom"].includes(role)) continue;
    const messageTs = Number(msg.timestamp) || ts;
    lastMessageAt = messageTs;
    lastRole = role;
    lastStopReason = "";

    if (role === "user") {
      const body = cleanText(contentText(msg.content));
      if (body.trim()) {
        if (!firstUser) firstUser = body.slice(0, 4000);
        lastUser = body.slice(0, 8000);
      }
      activeMessageCount++;
    } else if (role === "assistant") {
      activeMessageCount++;
      activeAssistantCount++;
      const body = cleanText(contentText(msg.content)).trim();
      if (body) {
        lastAssistant = body.slice(0, 24000);
        lastAssistantAt = messageTs;
      }
      lastAssistantStop = String(msg.stopReason || "");
      lastStopReason = lastAssistantStop;
      if (msg.model) model = String(msg.model);
      if (msg.provider) provider = String(msg.provider);
      if (msg.thinkingLevel) thinking = String(msg.thinkingLevel);
    }
  }

  const headerTs = Date.parse(header.timestamp || "") || 0;
  const createdAt = headerTs || stat.birthtimeMs || stat.mtimeMs;
  const updatedAt = Math.max(stat.mtimeMs || 0, lastEntryAt, lastMessageAt || 0);
  const title = name || oneLine(firstUser || lastUser || "", 200) || "Untitled session";
  const searchText = [
    title,
    name,
    String(header.cwd || ""),
    model,
    provider,
    firstUser.slice(0, 4000),
    lastUser.slice(0, 4000),
    lastAssistant.slice(0, 8000),
  ]
    .join("\n")
    .toLowerCase();

  return {
    id: String(header.id || path.basename(file, ".jsonl")),
    file,
    cwd: String(header.cwd || ""),
    createdAt,
    updatedAt,
    name: name || "",
    title,
    firstUser,
    lastUser,
    lastAssistant,
    lastAssistantAt,
    lastAssistantStop,
    model,
    provider,
    thinking,
    tokens: stats,
    tokensIn: stats.input + stats.cacheRead + stats.cacheWrite,
    tokensOut: stats.output,
    // messageCount is whole-file user+assistant messages (tool results are not
    // counted). activeMessageCount is the same count restricted to the branch
    // that pi would resume.
    messageCount,
    activeMessageCount: previewIncomplete ? null : activeMessageCount,
    assistantCount,
    activeAssistantCount: previewIncomplete ? null : activeAssistantCount,
    lastEntryAt,
    lastEntryType,
    lastRole,
    lastStopReason,
    lastMessageAt,
    // Kept for older consumers; lastMessageAt is the active-branch value.
    lastMessageTs: lastMessageAt,
    parentSession: header.parentSession || "",
    activeLeafId,
    branchPartial,
    previewIncomplete,
    truncated,
    countsPartial: Boolean(truncated),
    tokensPartial: Boolean(truncated),
    size: stat.size,
    searchText,
  };
}

export class SessionIndex {
  constructor(dirs = resolveDirs()) {
    this.dirs = dirs;
    this.cache = new Map();
    this.lastScanAt = 0;
    this.lastErrors = [];
  }

  scan() {
    const started = Date.now();
    const files = listSessionFiles(this.dirs.sessionDir);
    const nextCache = new Map();
    const sessions = [];
    const errors = [];

    for (const file of files) {
      let stat;
      try {
        stat = fs.statSync(file);
      } catch (err) {
        errors.push({ file, error: String(err?.message || err) });
        continue;
      }
      const cached = this.cache.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        nextCache.set(file, cached);
        if (cached.session) sessions.push(cached.session);
        continue;
      }
      try {
        const session = parseSession(file, stat, cached?.session);
        const record = { mtimeMs: stat.mtimeMs, size: stat.size, session };
        nextCache.set(file, record);
        if (session) {
          session.updatedAt = Math.max(session.updatedAt, stat.mtimeMs);
          sessions.push(session);
        }
      } catch (err) {
        errors.push({ file, error: String(err?.message || err) });
        if (cached) nextCache.set(file, cached);
      }
    }

    this.cache = nextCache;
    this.lastScanAt = Date.now();
    this.lastErrors = errors;
    sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    return { sessions, errors, durationMs: Date.now() - started, scannedAt: this.lastScanAt };
  }
}

/** Best-effort git branch for a working directory, cached by cwd. */
export function createBranchResolver() {
  const cache = new Map();
  return function branchFor(cwd) {
    if (!cwd) return "";
    if (cache.has(cwd)) return cache.get(cwd);
    let branch = "";
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < 20; depth++) {
      const dotGit = path.join(dir, ".git");
      if (fs.existsSync(dotGit)) {
        branch = readGitBranch(dotGit);
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    cache.set(cwd, branch);
    return branch;
  };
}

function readGitBranch(dotGit) {
  try {
    let gitDir = dotGit;
    const stat = fs.statSync(dotGit);
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, "utf8").trim();
      const m = content.match(/^gitdir:\s*(.+)$/);
      if (!m) return "";
      gitDir = path.resolve(path.dirname(dotGit), m[1].trim());
    } else if (!stat.isDirectory()) {
      return "";
    }
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    const m = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    return m ? m[1] : head.slice(0, 7);
  } catch {
    return "";
  }
}
