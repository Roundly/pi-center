import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SessionIndex } from "../src/sessions.js";
import { computeStatus } from "../src/status.js";

function writeSession(dir, id = "01b00000-0000-7000-8000-000000000004") {
  const project = path.join(dir, "--workspaces-example-app--");
  fs.mkdirSync(project, { recursive: true });
  const file = path.join(project, `${id}.jsonl`);
  const lines = [
    {
      type: "session",
      version: 3,
      id,
      timestamp: "2026-11-25T10:00:00.000Z",
      cwd: "/workspaces/example-app",
    },
    {
      type: "model_change",
      id: "m1",
      parentId: null,
      timestamp: "2026-11-25T10:00:01.000Z",
      provider: "example-provider",
      modelId: "example-small",
    },
    {
      type: "thinking_level_change",
      id: "t1",
      parentId: "m1",
      timestamp: "2026-11-25T10:00:01.100Z",
      thinkingLevel: "high",
    },
    {
      type: "message",
      id: "u1",
      parentId: "t1",
      timestamp: "2026-11-25T10:00:02.000Z",
      message: { role: "user", content: "帮我检查示例构建配置", timestamp: 1764064802000 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-11-25T10:00:05.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "我先读取示例配置。" },
          { type: "toolCall", name: "bash", arguments: {} },
        ],
        provider: "example-provider",
        model: "example-small",
        stopReason: "toolUse",
        usage: { input: 1000, output: 50, cacheRead: 200, cacheWrite: 0 },
        timestamp: 1764064805000,
      },
    },
    {
      type: "message",
      id: "r1",
      parentId: "a1",
      timestamp: "2026-11-25T10:00:06.000Z",
      message: { role: "toolResult", toolName: "bash", content: [], timestamp: 1764064806000 },
    },
    {
      type: "session_info",
      id: "s1",
      parentId: "r1",
      timestamp: "2026-11-25T10:00:07.000Z",
      name: "示例构建检查",
    },
    {
      type: "message",
      id: "a2",
      parentId: "s1",
      timestamp: "2026-11-25T10:00:09.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "示例配置检查完成。\n\n- 共 6 个构建目标\n- 全部通过" }],
        provider: "example-provider",
        model: "example-small",
        stopReason: "stop",
        usage: { input: 500, output: 120, cacheRead: 0, cacheWrite: 30 },
        timestamp: 1764064809000,
      },
    },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("scans a session and derives title, model, tokens and last message", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-scan-"));
  try {
    writeSession(dir);
    const index = new SessionIndex({ sessionDir: dir, centerDir: path.join(dir, "center") });
    const { sessions } = index.scan();
    assert.equal(sessions.length, 1);
    const s = sessions[0];
    assert.equal(s.id, "01b00000-0000-7000-8000-000000000004");
    assert.equal(s.cwd, "/workspaces/example-app");
    assert.equal(s.title, "示例构建检查");
    assert.equal(s.model, "example-small");
    assert.equal(s.thinking, "high");
    assert.equal(s.tokens.input, 1500);
    assert.equal(s.tokens.cacheRead, 200);
    assert.equal(s.tokens.cacheWrite, 30);
    assert.equal(s.tokensIn, 1730);
    assert.equal(s.tokensOut, 170);
    assert.equal(s.lastRole, "assistant");
    assert.equal(s.lastStopReason, "stop");
    assert.match(s.lastAssistant, /示例配置检查完成/);
    assert.equal(s.messageCount, 3);
    assert.equal(s.lastAssistantAt, 1764064809000);
    // A second scan with no changes should reuse the cache.
    const again = index.scan();
    assert.equal(again.sessions[0], s);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("status follows the extension and unread rules", () => {
  const now = Date.now();
  const base = {
    id: "s1",
    updatedAt: now - 1000,
    lastAssistant: "done",
    lastAssistantAt: now - 1000,
    lastMessageAt: now - 1000,
    lastRole: "assistant",
    lastStopReason: "stop",
  };
  const state = { seen: {} };
  assert.equal(computeStatus({ ...base, updatedAt: now }, { state: "working", pid: 1 }, state, now).status, "working");
  assert.equal(computeStatus(base, { state: "waiting", pid: 1 }, state, now).status, "needs");
  assert.equal(computeStatus(base, { state: "idle", pid: 1 }, state, now).status, "inactive");
  assert.equal(computeStatus(base, null, state, now).status, "ready");
  state.seen.s1 = now;
  assert.equal(computeStatus(base, null, state, now).status, "inactive");
  // an unanswered prompt that stopped recently needs attention
  const midRun = {
    ...base,
    lastRole: "user",
    updatedAt: now - 5 * 60 * 1000,
    lastAssistant: "",
    lastAssistantAt: 0,
    lastMessageAt: now - 5 * 60 * 1000,
  };
  assert.equal(computeStatus(midRun, null, state, now).status, "needs");
  const abandoned = { ...midRun, updatedAt: now - 3 * 24 * 60 * 60 * 1000, lastMessageAt: now - 3 * 24 * 60 * 60 * 1000 };
  assert.equal(computeStatus(abandoned, null, state, now).status, "inactive");
  // a file touched while a tool result is last counts as working without the extension
  const tool = {
    ...base,
    lastRole: "toolResult",
    lastStopReason: "",
    updatedAt: now - 2000,
    lastAssistantAt: 0,
    lastMessageAt: now - 2000,
    lastAssistant: "",
  };
  assert.equal(computeStatus(tool, null, state, now).status, "working");
});
