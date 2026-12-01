import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Center } from "../src/center.js";
import {
  computeStatus,
  initializeSeen,
  loadState,
} from "../src/status.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function session(now, overrides = {}) {
  const replyAt = now - HOUR;
  return {
    id: "s1",
    updatedAt: replyAt,
    lastAssistant: "done",
    lastAssistantAt: replyAt,
    lastMessageAt: replyAt,
    lastRole: "assistant",
    lastStopReason: "stop",
    messageCount: 2,
    ...overrides,
  };
}

test("first-seen uses the last reply time, not the file mtime", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const state = { seen: {}, initializedAt: 0, pinned: [] };
  const fresh = session(now, {
    id: "fresh",
    lastAssistantAt: now - 12 * HOUR + 60_000,
    lastMessageAt: now - 12 * HOUR + 60_000,
    updatedAt: now, // a rename touched the file now
  });
  const old = session(now, {
    id: "old",
    lastAssistantAt: now - 12 * HOUR - 60_000,
    lastMessageAt: now - 12 * HOUR - 60_000,
    updatedAt: now,
  });
  initializeSeen(state, [fresh, old], now);
  assert.equal(state.seen.fresh, 0);
  assert.equal(state.seen.old, now);
  assert.equal(computeStatus(fresh, null, state, now).status, "ready");
  assert.equal(computeStatus(old, null, state, now).status, "inactive");
});

test("Ready has a three-day window measured from the reply", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const state = { seen: {}, initializedAt: now, pinned: [] };
  const justInside = session(now, {
    id: "inside",
    lastAssistantAt: now - 3 * DAY + 60_000,
    lastMessageAt: now - 3 * DAY + 60_000,
    updatedAt: now,
  });
  const justOutside = session(now, {
    id: "outside",
    lastAssistantAt: now - 3 * DAY - 60_000,
    lastMessageAt: now - 3 * DAY - 60_000,
    updatedAt: now,
  });
  assert.equal(computeStatus(justInside, null, state, now).status, "ready");
  assert.equal(computeStatus(justOutside, null, state, now).status, "inactive");
  assert.equal(computeStatus(justOutside, null, state, now).source, "unseen-old");
});

test("renaming or appending session_info does not make old work Ready", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const replyAt = now - 5 * DAY;
  const state = { seen: { s1: now - 4 * DAY }, initializedAt: now - 10 * DAY, pinned: [] };
  const renamed = session(now, { updatedAt: now, lastAssistantAt: replyAt, lastMessageAt: replyAt });
  assert.equal(computeStatus(renamed, null, state, now).status, "inactive");
  const renamedAgain = { ...renamed, updatedAt: now + 10_000, lastEntryType: "session_info" };
  assert.equal(computeStatus(renamedAgain, null, state, now).status, "inactive");
});

test("a genuinely new reply becomes Ready while old seen data stays compatible", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const state = { seen: { s1: now - 5 * DAY }, initializedAt: now - 10 * DAY, pinned: [] };
  const newReply = session(now, {
    lastAssistantAt: now - 30_000,
    lastMessageAt: now - 30_000,
    updatedAt: now,
  });
  assert.equal(computeStatus(newReply, null, state, now).status, "ready");
});

test("Working and Needs you use active message times", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const state = { seen: { s1: now }, initializedAt: now - DAY, pinned: [] };
  const tool = session(now, {
    lastRole: "toolResult",
    lastStopReason: "",
    lastAssistantAt: 0,
    lastMessageAt: now - 2_000,
    lastAssistant: "",
    updatedAt: now,
  });
  assert.equal(computeStatus(tool, null, state, now).status, "working");

  const midRun = session(now, {
    lastRole: "user",
    lastStopReason: "",
    lastAssistantAt: 0,
    lastMessageAt: now - 5 * 60_000,
    lastAssistant: "",
    updatedAt: now,
  });
  assert.equal(computeStatus(midRun, null, state, now).status, "needs");

  const abandoned = { ...midRun, lastMessageAt: now - 2 * HOUR, updatedAt: now };
  assert.equal(computeStatus(abandoned, null, state, now).status, "inactive");

  const failed = session(now, {
    lastStopReason: "error",
    lastAssistantAt: now - HOUR,
    lastMessageAt: now - HOUR,
    updatedAt: now,
  });
  assert.equal(computeStatus(failed, null, state, now).status, "needs");
  const failedOld = { ...failed, lastAssistantAt: now - 4 * DAY, lastMessageAt: now - 4 * DAY };
  assert.equal(computeStatus(failedOld, null, state, now).status, "inactive");
});

test("first refresh of old state preserves an existing seen timestamp and pin", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-state-"));
  try {
    const file = path.join(dir, "state.json");
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const seenAt = now - 30_000;
    const entries = [
      { type: "session", id: "old", version: 3, cwd: dir },
      { type: "message", id: "reply", parentId: null, message: { role: "assistant", content: "seen reply", timestamp: now - HOUR } },
    ];
    fs.writeFileSync(path.join(dir, "session.jsonl"), entries.map(JSON.stringify).join("\n") + "\n");
    fs.writeFileSync(file, JSON.stringify({ version: 1, seen: { old: seenAt }, pinned: ["old"] }));
    const center = new Center({ dirs: { sessionDir: dir, centerDir: dir }, now: () => now });
    center.refresh();
    assert.equal(center.sessions[0].status, "inactive");
    assert.equal(center.sessions[0].pinned, true);
    const { state } = loadState(dir);
    assert.equal(state.seen.old, seenAt);
    assert.equal(state.initializedAt, now);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty recent error uses its own timestamp while a later system entry does not revive an old error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-error-time-"));
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  try {
    for (const [id, errorAt] of [["recent", now - 60_000], ["old", now - 4 * DAY]]) {
      const entries = [
        { type: "session", id, version: 3, cwd: dir },
        { type: "message", id: "reply", parentId: null, message: { role: "assistant", content: "older text", timestamp: now - 5 * DAY } },
        { type: "message", id: "error", parentId: "reply", message: { role: "assistant", content: [], stopReason: "error", timestamp: errorAt } },
        { type: "message", id: "system", parentId: "error", message: { role: "system", content: "context", timestamp: now } },
      ];
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), entries.map(JSON.stringify).join("\n") + "\n");
    }
    const center = new Center({ dirs: { sessionDir: dir, centerDir: dir }, now: () => now });
    center.refresh({ save: false });
    const results = Object.fromEntries(center.sessions.map(({ id, status }) => [id, status]));
    assert.deepEqual(results, { old: "inactive", recent: "needs" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
