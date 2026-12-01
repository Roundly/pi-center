import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import piCenterStatus from "../extension/index.js";

test("status extension reports waiting, working and removes its file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-ext-"));
  const previous = process.env.PI_CENTER_DIR;
  process.env.PI_CENTER_DIR = dir;
  try {
    const handlers = {};
    const pi = { on: (name, fn) => (handlers[name] = fn) };
    piCenterStatus(pi);

    let idle = true;
    const ctx = {
      mode: "tui",
      cwd: "/workspaces/example-app",
      model: { id: "example-small", provider: "example-provider" },
      thinkingLevel: "high",
      isIdle: () => idle,
      sessionManager: {
        getSessionId: () => "session-1",
        getSessionFile: () => "/tmp/session-1.jsonl",
        getCwd: () => "/workspaces/example-app",
        getSessionName: () => "Demo",
      },
    };
    const file = path.join(dir, "status", "session-1.json");
    const read = () => JSON.parse(fs.readFileSync(file, "utf8"));

    await handlers.session_start({}, ctx);
    assert.equal(read().state, "idle");
    assert.equal(read().name, "Demo");
    assert.equal(read().model, "example-small");

    await handlers.agent_start({}, ctx);
    assert.equal(read().state, "working");

    await handlers.tool_execution_start({ toolName: "bash" }, ctx);
    assert.equal(read().tool, "bash");

    await handlers.ui_prompt_start({ kind: "confirm", title: "Run tests?" }, ctx);
    assert.equal(read().state, "waiting");
    assert.deepEqual(read().prompt, { kind: "confirm", title: "Run tests?" });

    idle = false;
    await handlers.ui_prompt_end({}, ctx);
    assert.equal(read().state, "working");

    idle = true;
    await handlers.agent_settled({}, ctx);
    assert.equal(read().state, "idle");

    await handlers.session_info_changed({ name: "Renamed" }, ctx);
    assert.equal(read().name, "Renamed");

    await handlers.session_shutdown({}, ctx);
    assert.equal(fs.existsSync(file), false);
  } finally {
    if (previous === undefined) delete process.env.PI_CENTER_DIR;
    else process.env.PI_CENTER_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("the first restore confirmation survives fresh extension instances and later session starts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-restore-ext-"));
  const previous = {
    PI_CENTER_DIR: process.env.PI_CENTER_DIR,
    PI_CENTER_LAUNCH_TOKEN: process.env.PI_CENTER_LAUNCH_TOKEN,
    PI_CENTER_RESTORE_FILE: process.env.PI_CENTER_RESTORE_FILE,
  };
  const token = "restore-token-1";
  const restoreFile = path.join(dir, "restore", `${token}.json`);
  process.env.PI_CENTER_DIR = dir;
  process.env.PI_CENTER_LAUNCH_TOKEN = token;
  process.env.PI_CENTER_RESTORE_FILE = restoreFile;
  try {
    const handlers = {};
    const pi = { on: (name, fn) => (handlers[name] = fn) };
    piCenterStatus(pi);
    const ctx = {
      cwd: dir,
      model: { id: "m", provider: "p" },
      thinkingLevel: "off",
      isIdle: () => true,
      sessionManager: {
        getSessionId: () => "session-restore",
        getSessionFile: () => path.join(dir, "session-restore.jsonl"),
        getCwd: () => dir,
        getSessionName: () => "Restore",
      },
    };
    await handlers.session_start({ reason: "resume" }, ctx);
    const first = JSON.parse(fs.readFileSync(restoreFile, "utf8"));
    assert.deepEqual(
      {
        schema: first.schema,
        token: first.token,
        sessionId: first.sessionId,
        sessionFile: first.sessionFile,
        pid: first.pid,
        reason: first.reason,
      },
      {
        schema: 1,
        token,
        sessionId: "session-restore",
        sessionFile: path.join(dir, "session-restore.jsonl"),
        pid: process.pid,
        reason: "resume",
      },
    );
    await handlers.agent_start({}, ctx);
    assert.deepEqual(JSON.parse(fs.readFileSync(restoreFile, "utf8")), first);
    await handlers.session_shutdown({}, ctx);
    piCenterStatus(pi);
    try {
      for (const reason of ["reload", "fork", "new", "startup", "resume"]) {
        await handlers.session_start({ reason }, ctx);
        assert.deepEqual(JSON.parse(fs.readFileSync(restoreFile, "utf8")), first, reason);
      }
      const freshFile = path.join(dir, "restore", "fresh.json");
      process.env.PI_CENTER_RESTORE_FILE = freshFile;
      await handlers.session_start({ reason: "reload" }, ctx);
      assert.equal(fs.existsSync(freshFile), false);
    } finally {
      await handlers.session_shutdown({}, ctx);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
