import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { decideRestore, prepareRestore, readRestoreConfirmation } from "../src/restore.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function findPi() {
  if (process.env.PI_CENTER_TEST_PI_BIN) return process.env.PI_CENTER_TEST_PI_BIN;
  const roots = [process.env.PI_MANAGED_INSTALL_ROOT, path.join(os.homedir(), "Agent/pi/install")];
  if (process.env.PI_CODING_AGENT_DIR) roots.unshift(path.join(process.env.PI_CODING_AGENT_DIR, "install"));
  for (const root of roots.filter(Boolean)) {
    try {
      const version = fs.readFileSync(path.join(root, "current-version"), "utf8").trim();
      if (!/^\d[\w.+-]*$/.test(version)) continue;
      const binary = path.join(root, "releases", version, "node_modules/.bin/pi");
      fs.accessSync(binary, fs.constants.X_OK);
      // The managed launcher can reset HOME-relative settings and clean staging.
      return binary;
    } catch {
      // Try the next root or a standalone pi on PATH.
    }
  }
  return "pi";
}

const PI = findPi();

function isolatedEnv(dir, home = dir) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: dir,
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    PI_OFFLINE: "1",
    NO_COLOR: "1",
  };
}

function isReferencePi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-probe-"));
  try {
    const res = spawnSync(PI, ["--offline", "--version"], {
      cwd: dir, env: isolatedEnv(dir), encoding: "utf8", timeout: 5000,
    });
    return res.status === 0 && res.stdout.trim().split(/\s+/).at(-1) === "1.5.2";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const REFERENCE_PI = isReferencePi();

test("real pi 1.5.2 offline resume writes the expected confirmation", { skip: !REFERENCE_PI }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-real-pi-"));
  try {
    const agent = path.join(dir, "agent");
    const sessions = path.join(dir, "sessions");
    const project = path.join(dir, "project");
    const home = path.join(dir, "home");
    const center = path.join(dir, "center");
    for (const d of [agent, sessions, project, home, center]) fs.mkdirSync(d, { recursive: true });
    fs.mkdirSync(path.join(agent, "extensions", "pi-center-status"), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, "extension", "index.js"),
      path.join(agent, "extensions", "pi-center-status", "index.js"),
    );
    const id = "01c00000-0000-7000-8000-0000000000aa";
    const file = path.join(sessions, `${id}.jsonl`);
    const entries = [
      { type: "session", version: 3, id, timestamp: "2026-11-26T10:00:00.000Z", cwd: project },
      {
        type: "message",
        id: "u1",
        parentId: null,
        timestamp: "2026-11-26T10:00:01.000Z",
        message: { role: "user", content: "real pi fixture", timestamp: 1764151201000 },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-11-26T10:00:02.000Z",
        message: { role: "assistant", content: "fixture reply", stopReason: "stop", timestamp: 1764151202000 },
      },
    ];
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const session = { id, file, cwd: project, title: "real pi fixture" };
    const attempt = prepareRestore(center, session, "real-pi-token");

    const env = {
      ...isolatedEnv(dir, home),
      PI_CODING_AGENT_DIR: agent,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      PI_CENTER_DIR: center,
      ...attempt.env,
    };
    const result = spawnSync(
      PI,
      ["--session", file, "--offline", "--no-tools", "--no-mcp", "--no-context-files", "--approve"],
      { cwd: project, env, encoding: "utf8", timeout: 20_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const confirmation = readRestoreConfirmation(attempt.file);
    assert.ok(confirmation, "pi did not write a restore confirmation");
    assert.equal(confirmation.schema, 1);
    assert.equal(confirmation.token, "real-pi-token");
    assert.equal(confirmation.sessionId, id);
    assert.equal(confirmation.sessionFile, file);
    assert.equal(confirmation.pid, result.pid);
    assert.ok(["startup", "resume"].includes(confirmation.reason));
    const decision = decideRestore({
      result,
      confirmation,
      attempt,
      session,
      cwdExists: true,
    });
    assert.equal(decision.markSeen, true, decision.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real pi 1.5.2 reload preserves the original confirmation and marks the session read", {
  skip: !REFERENCE_PI || spawnSync("python3", ["--version"]).status !== 0,
}, () => {
  const result = spawnSync("python3", [path.join(ROOT, "test/pty-helper.py"), ROOT, "real-reload"], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), NODE_BIN: process.execPath, PI_CENTER_TEST_PI_BIN: PI },
    encoding: "utf8",
    timeout: 50_000,
  });
  assert.equal(result.status, 0, result.stdout || result.stderr || result.error?.message);
  const data = JSON.parse(result.stdout);
  assert.equal(data.proof_preserved, true);
  assert.equal(data.exit, 0);
  assert.equal(data.status, "inactive");
  assert.ok(data.seen > 0);
});
