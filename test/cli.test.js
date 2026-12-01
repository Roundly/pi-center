import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { visibleWidth } from "../src/text.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function run(args, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, "src/main.js"), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-cli-"));
  const sessions = path.join(dir, "sessions");
  const project = path.join(dir, "project");
  fs.mkdirSync(sessions);
  fs.mkdirSync(project);
  const id = "01b00000-0000-7000-8000-000000000010";
  const file = path.join(sessions, `${id}.jsonl`);
  const entries = [
    { type: "session", version: 3, id, timestamp: "2026-11-26T10:00:00.000Z", cwd: project },
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "2026-11-26T10:00:01.000Z",
      message: { role: "user", content: "CLI fixture prompt", timestamp: 1764151201000 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "2026-11-26T10:00:02.000Z",
      message: {
        role: "assistant",
        content: "CLI fixture reply",
        stopReason: "stop",
        timestamp: 1764151202000,
      },
    },
  ];
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return {
    dir,
    env: {
      PI_CODING_AGENT_DIR: dir,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      PI_CENTER_DIR: path.join(dir, "center"),
      PASEO_HOME: path.join(dir, "paseo"),
    },
  };
}

test("CLI help and version expose -h and -v", () => {
  const help = run(["-h"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /-h, --help/);
  assert.match(help.stdout, /-v, --version/);
  const version = run(["-v"]);
  assert.equal(version.status, 0);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(version.stdout.trim(), `pi-center ${pkg.version}`);
});

test("invalid CLI options fail with exit 2", () => {
  const badFilter = run(["--filter", "nope"]);
  assert.equal(badFilter.status, 2);
  assert.match(badFilter.stderr, /--filter must be one of/);
  const unknown = run(["--wat"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown option/);
});

test("plain snapshots have the requested row count and width", () => {
  const f = fixture();
  try {
    for (const width of [40, 60, 80, 100, 150]) {
      const res = run(["--snapshot", "--plain", "--width", String(width), "--height", "12"], f.env);
      assert.equal(res.status, 0, res.stderr);
      const lines = res.stdout.replace(/\n$/, "").split("\n");
      assert.equal(lines.length, 12, `rows at ${width}`);
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `width at ${width}: ${visibleWidth(line)}`);
      }
    }
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("bare CLI discovers a managed Pi and honors a recorded profile and explicit overrides", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-profile-"));
  try {
    const managed = path.join(home, "Agent/pi");
    const env = {
      HOME: home, XDG_CONFIG_HOME: path.join(home, "config"),
      PI_CODING_AGENT_DIR: "", PI_CODING_AGENT_SESSION_DIR: "", PI_CENTER_DIR: "", PASEO_HOME: "",
    };
    for (const dir of ["install", "bin", "sessions"]) fs.mkdirSync(path.join(managed, dir), { recursive: true });
    fs.writeFileSync(path.join(managed, "install/current-version"), "1.5.2\n");
    fs.writeFileSync(path.join(managed, "bin/pi"), "");
    fs.writeFileSync(path.join(managed, "sessions/one.jsonl"), JSON.stringify({ type: "session", id: "one", cwd: home }));

    const snapshot = (overrides = {}) => {
      const result = run(["--json"], { ...env, ...overrides });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    assert.equal(snapshot().counts.all, 1);
    const standard = path.join(home, ".pi/agent");
    fs.mkdirSync(path.join(standard, "sessions"), { recursive: true });
    assert.equal(snapshot().dirs.agentDir, standard);

    const config = path.join(env.XDG_CONFIG_HOME, "pi-center");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ agentDir: "~/Agent/pi" }));
    assert.equal(snapshot().dirs.agentDir, managed);
    assert.equal(snapshot({ PI_CODING_AGENT_DIR: standard }).dirs.agentDir, standard);
    assert.equal(snapshot({ PI_CODING_AGENT_SESSION_DIR: "~/other" }).dirs.sessionDir, path.join(home, "other"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
