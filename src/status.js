// Live status (written by the pi-center-status extension) and persistent
// center state (seen timestamps, pinned sessions).

import fs from "node:fs";
import path from "node:path";

export const STATUS_ORDER = ["needs", "working", "ready", "inactive"];
export const STATUS_LABEL = {
  needs: "Needs you",
  working: "Working",
  ready: "Ready",
  inactive: "Inactive",
};

export function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function readLiveStatuses(centerDir) {
  const dir = path.join(centerDir, "status");
  const map = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return { map, dirMissing: true };
  }
  for (const name of names) {
    const data = readJson(path.join(dir, name));
    if (!data || typeof data !== "object") continue;
    if (!data.sessionId || !pidAlive(Number(data.pid))) continue;
    const previous = map.get(data.sessionId);
    if (!previous || (Number(data.updatedAt) || 0) >= (Number(previous.updatedAt) || 0)) {
      map.set(data.sessionId, data);
    }
  }
  return { map, dirMissing: false };
}

export function loadState(centerDir) {
  const file = path.join(centerDir, "state.json");
  const raw = readJson(file);
  const state = {
    version: 1,
    seen: {},
    pinned: [],
    initializedAt: 0,
    ...(raw && typeof raw === "object" ? raw : {}),
  };
  if (!state.seen || typeof state.seen !== "object") state.seen = {};
  if (!Array.isArray(state.pinned)) state.pinned = [];
  return { state, file, existed: Boolean(raw) };
}

export function saveState(file, state) {
  try {
    atomicWrite(file, state);
  } catch {
    // The center still works without persistence.
  }
}

export function markSeen(state, session, now = Date.now()) {
  if (!state || !session) return;
  state.seen[session.id] = now;
}

export function isPinned(state, id) {
  return Boolean(state?.pinned?.includes(id));
}

export function togglePinned(state, id) {
  const set = new Set(state.pinned || []);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  state.pinned = [...set];
}

function lastAssistantIsFresh(session, now) {
  const replyAt = Number(session.lastAssistantAt) || 0;
  return Boolean(session.lastAssistant) && replyAt > 0 && now - replyAt < 12 * 60 * 60 * 1000;
}

/**
 * First run: don't mark the whole archive as unread; recent finished work stays
 * ready. The 12-hour freshness window is based on the last assistant reply, not
 * on the file mtime, so renaming a session does not resurrect old work.
 */
export function initializeSeen(state, sessions, now = Date.now()) {
  if (state.initializedAt) return false;
  for (const session of sessions) {
    if (Object.hasOwn(state.seen, session.id)) continue;
    if (session.previewIncomplete && !(session.lastAssistantAt > 0)) continue;
    state.seen[session.id] = lastAssistantIsFresh(session, now) ? 0 : now;
  }
  state.initializedAt = now;
  return true;
}

/**
 * Derive the dashboard status for one session.
 * - extension reports waiting → needs
 * - extension reports working → working
 * - extension reports idle (pi open, at prompt) → inactive
 * - closed with unread final output → ready
 * - closed mid-run / failed → needs
 * - recently touched without heartbeat (extension disabled/old pi) → working
 */
export function computeStatus(session, live, state, now = Date.now()) {
  if (live) {
    if (live.state === "waiting") return { status: "needs", source: "extension", live };
    if (live.state === "working") return { status: "working", source: "extension", live };
    return { status: "inactive", source: "extension", live };
  }

  const replyAt = Number(session.lastAssistantAt) || 0;
  const messageAt = Number(session.lastMessageAt ?? replyAt) || 0;
  const sinceActivity = messageAt > 0 ? Math.max(0, now - messageAt) : Number.POSITIVE_INFINITY;
  const sinceReply = replyAt > 0 ? Math.max(0, now - replyAt) : Number.POSITIVE_INFINITY;
  const seenAt = Number(state?.seen?.[session.id]) || 0;
  // Seen timestamps remain compatible with older state files. Compare them to
  // the active branch's reply, never to the file mtime (a rename is not a reply).
  const unseen = replyAt > 0 && seenAt < replyAt;

  // A prompt with no reply is only actionable when it stopped recently;
  // ancient unanswered prompts are just abandoned sessions.
  if (session.lastRole === "user" && sinceActivity > 90_000 && sinceActivity < 60 * 60 * 1000) {
    return { status: "needs", source: "inferred", reason: "prompt stopped mid-run" };
  }
  if (session.lastRole === "assistant" && session.lastStopReason === "error" && sinceActivity < 3 * 24 * 60 * 60 * 1000) {
    return { status: "needs", source: "inferred", reason: "last run failed" };
  }
  if (
    sinceActivity < 20_000 &&
    (session.lastRole === "toolResult" ||
      session.lastRole === "user" ||
      session.lastStopReason === "toolUse")
  ) {
    return { status: "working", source: "inferred" };
  }
  if (unseen && session.lastAssistant && sinceReply < 3 * 24 * 60 * 60 * 1000) {
    return { status: "ready", source: "unseen" };
  }
  if (session.previewIncomplete && !replyAt) {
    return { status: "inactive", source: "branch-incomplete" };
  }
  return { status: "inactive", source: unseen ? "unseen-old" : "seen" };
}

export function statusCounts(sessions) {
  const counts = { all: sessions.length, needs: 0, working: 0, ready: 0, inactive: 0 };
  for (const s of sessions) {
    if (counts[s.status] !== undefined) counts[s.status]++;
  }
  return counts;
}

export function liveSummary(sessions) {
  let live = 0;
  let waiting = 0;
  for (const s of sessions) {
    if (s.live) {
      live++;
      if (s.live.state === "waiting") waiting++;
    }
  }
  return { live, waiting };
}
