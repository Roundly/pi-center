import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { SessionIndex } from "../src/sessions.js";
import { computeStatus } from "../src/status.js";

function writeJsonl(file, entries) {
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

function branchFixture(dir, version = 3) {
  const cwd = path.join(dir, "project");
  fs.mkdirSync(cwd, { recursive: true });
  const id = "01b00000-0000-7000-8000-000000000001";
  const file = path.join(dir, `${id}.jsonl`);
  const entries = [
    { type: "session", version, id, timestamp: "2026-11-25T10:00:00.000Z", cwd },
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-11-25T10:00:01.000Z",
      message: { role: "user", content: "root prompt", timestamp: 1764064801000 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-11-25T10:00:02.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ACTIVE base reply" }],
        stopReason: "stop",
        model: "active-model",
        provider: "active-provider",
        usage: { input: 100, output: 10 },
        timestamp: 1764064802000,
      },
    },
    {
      type: "message",
      id: "b1",
      parentId: "a1",
      timestamp: "2026-11-25T10:00:03.000Z",
      message: { role: "user", content: "abandoned prompt", timestamp: 1764064803000 },
    },
    {
      type: "message",
      id: "b2",
      parentId: "b1",
      timestamp: "2026-11-25T10:00:04.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ABANDONED branch reply" }],
        stopReason: "error",
        model: "abandoned-model",
        provider: "abandoned-provider",
        usage: { input: 200, output: 20 },
        timestamp: 1764064804000,
      },
    },
    {
      type: "branch_summary",
      id: "c1",
      parentId: "a1",
      timestamp: "2026-11-25T10:00:05.000Z",
      fromId: "b2",
      summary: "abandoned branch summarized",
    },
    {
      type: "session_info",
      id: "d1",
      parentId: "c1",
      timestamp: "2026-11-25T10:00:06.000Z",
      name: "Branch fixture",
    },
  ];
  writeJsonl(file, entries);
  return { cwd, file, entries };
}

function findPiSessionManager() {
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
  const installRoots = [];
  if (process.env.PI_MANAGED_INSTALL_ROOT) installRoots.push(process.env.PI_MANAGED_INSTALL_ROOT);
  installRoots.push(path.join(agentDir, "install"));
  for (const root of installRoots) {
    let version = "";
    try {
      version = fs.readFileSync(path.join(root, "current-version"), "utf8").trim();
    } catch {
      // try a known releases directory below
    }
    const candidates = [];
    if (version) {
      candidates.push(
        path.join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js"),
      );
    }
    candidates.push(path.join(root, "current/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js"));
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "";
}

test("detail, search and inference data come from the active branch", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-branch-"));
  try {
    const fixture = branchFixture(dir);
    const index = new SessionIndex({ sessionDir: dir, centerDir: path.join(dir, "center") });
    const { sessions } = index.scan();
    assert.equal(sessions.length, 1);
    const s = sessions[0];

    // The physically last assistant reply belongs to the abandoned branch.
    assert.match(fs.readFileSync(fixture.file, "utf8"), /ABANDONED branch reply/);
    assert.equal(s.lastAssistant, "ACTIVE base reply");
    assert.equal(s.lastAssistantAt, 1764064802000);
    assert.equal(s.lastUser, "root prompt");
    assert.equal(s.lastMessageAt, 1764064802000);
    assert.equal(s.lastRole, "assistant");
    assert.equal(s.activeLeafId, "d1");
    assert.equal(s.branchPartial, false);
    assert.equal(s.previewIncomplete, false);
    assert.equal(s.messageCount, 4);
    assert.equal(s.activeMessageCount, 2);
    assert.equal(s.assistantCount, 2);
    assert.equal(s.activeAssistantCount, 1);
    assert.equal(s.lastStopReason, "stop");
    assert.equal(s.model, "active-model");
    assert.equal(s.provider, "active-provider");
    assert.equal(
      computeStatus(s, null, { seen: {} }, s.lastAssistantAt + 5000).status,
      "ready",
    );
    assert.equal(s.tokens.input, 300);
    assert.doesNotMatch(s.searchText, /abandoned branch reply|abandoned-model|abandoned-provider/i);
    assert.match(s.searchText, /active base reply/);

    const managerPath = findPiSessionManager();
    if (!managerPath) {
      t.diagnostic("pi SessionManager not found; expected branch ids were asserted locally");
      return;
    }
    const { SessionManager } = await import(pathToFileURL(managerPath).href);
    // persist:false keeps this fixture read-only from pi's point of view.
    const manager = new SessionManager(fixture.cwd, dir, fixture.file, false);
    assert.deepEqual(
      manager.getBranch().map((entry) => entry.id),
      ["u1", "a1", "c1", "d1"],
    );
    const branchAssistant = manager.getBranch().filter((entry) => entry.type === "message").at(-1);
    assert.equal(branchAssistant.id, "a1");
    assert.equal(branchAssistant.message.content[0].text, "ACTIVE base reply");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("version 2 tree sessions still use the active parent chain", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-v2-"));
  try {
    const fixture = branchFixture(dir, 2);
    const index = new SessionIndex({ sessionDir: dir, centerDir: path.join(dir, "center") });
    const s = index.scan().sessions[0];
    assert.equal(s.lastAssistant, "ACTIVE base reply");
    assert.equal(s.activeLeafId, "d1");
    assert.equal(s.activeMessageCount, 2);
    assert.equal(s.branchPartial, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("version 1 linear sessions keep physical message order", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-linear-"));
  try {
    const id = "01b00000-0000-7000-8000-000000000002";
    const file = path.join(dir, `${id}.jsonl`);
    writeJsonl(file, [
      { type: "session", version: 1, id, timestamp: "2026-11-25T10:00:00.000Z", cwd: dir },
      { type: "message", timestamp: "2026-11-25T10:00:01.000Z", message: { role: "user", content: "old prompt" } },
      { type: "message", timestamp: "2026-11-25T10:00:02.000Z", message: { role: "assistant", content: "old reply", stopReason: "stop" } },
    ]);
    const index = new SessionIndex({ sessionDir: dir, centerDir: path.join(dir, "center") });
    const s = index.scan().sessions[0];
    assert.equal(s.lastAssistant, "old reply");
    assert.equal(s.lastUser, "old prompt");
    assert.equal(s.branchPartial, false);
    assert.equal(s.messageCount, 2);
    assert.equal(s.activeMessageCount, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("large partial scans mark an unresolvable active branch as incomplete", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-large-"));
  try {
    const id = "01b00000-0000-7000-8000-000000000003";
    const file = path.join(dir, `${id}.jsonl`);
    const huge = "x".repeat(17 * 1024 * 1024);
    writeJsonl(file, [
      { type: "session", version: 3, id, timestamp: "2026-11-25T10:00:00.000Z", cwd: dir },
      { type: "message", id: "root", parentId: null, timestamp: "2026-11-25T10:00:01.000Z", message: { role: "user", content: huge } },
      {
        type: "message",
        id: "a1",
        parentId: "root",
        timestamp: "2026-11-25T10:00:02.000Z",
        message: { role: "assistant", content: "tail reply", stopReason: "stop" },
      },
      { type: "session_info", id: "leaf", parentId: "a1", timestamp: "2026-11-25T10:00:03.000Z", name: "Large fixture" },
    ]);
    const index = new SessionIndex({ sessionDir: dir, centerDir: path.join(dir, "center") });
    const s = index.scan().sessions[0];
    assert.equal(s.truncated, true);
    assert.equal(s.branchPartial, true);
    assert.equal(s.previewIncomplete, true);
    assert.equal(s.lastAssistant, "tail reply");
    assert.equal(s.activeMessageCount, null);
    assert.equal(s.activeAssistantCount, null);
    assert.equal(s.messageCount, 1);
    assert.equal(computeStatus(s, null, { seen: {} }, s.lastAssistantAt + 1000).status, "ready");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unresolved active branch cannot borrow a preview or status from a discarded branch", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-partial-branch-"));
  try {
    const { file, entries } = branchFixture(dir);
    const [header, prompt, activeReply, sidePrompt, sideReply, summary] = entries;
    const missing = { type: "custom", id: "gap", parentId: activeReply.id, data: "x".repeat(17 * 1024 * 1024) };
    writeJsonl(file, [header, prompt, activeReply, missing, sidePrompt, sideReply, { ...summary, parentId: missing.id }]);

    const [session] = new SessionIndex({ sessionDir: dir }).scan().sessions;
    assert.equal(session.activeLeafId, summary.id);
    assert.equal(session.messageCount, 4);
    assert.equal(session.activeMessageCount, null);
    assert.equal(session.branchPartial, true);
    assert.equal(session.lastAssistant, "");
    assert.equal(session.lastRole, "");
    assert.equal(session.model, "");
    assert.doesNotMatch(session.searchText, /abandoned branch reply|abandoned-model|abandoned-provider/i);
    assert.deepEqual(computeStatus(session, null, { seen: {} }, sideReply.message.timestamp + 1000), {
      status: "inactive",
      source: "branch-incomplete",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a bounded scan can verify the full active path, but needs a readable tail leaf", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-large-leaf-"));
  try {
    const { file, entries } = branchFixture(dir);
    const [header, prompt, activeReply, sidePrompt, sideReply, summary, name] = entries;
    const huge = { type: "custom", id: "gap", parentId: sideReply.id, data: "x".repeat(17 * 1024 * 1024) };
    writeJsonl(file, [header, prompt, activeReply, sidePrompt, sideReply, huge, summary, name]);
    const [connected] = new SessionIndex({ sessionDir: dir }).scan().sessions;
    assert.equal(connected.truncated, true);
    assert.equal(connected.branchPartial, false);
    assert.equal(connected.lastAssistant, "ACTIVE base reply");
    assert.equal(connected.activeMessageCount, 2);

    writeJsonl(file, [...entries, { ...huge, parentId: name.id }]);
    const [noLeaf] = new SessionIndex({ sessionDir: dir }).scan().sessions;
    assert.equal(noLeaf.branchPartial, true);
    assert.equal(noLeaf.activeLeafId, "");
    assert.equal(noLeaf.activeMessageCount, null);
    assert.equal(noLeaf.lastAssistant, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
