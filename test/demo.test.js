import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const LIVE_TITLE = "Personal session from the configured store";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-demo-test-"));
  const env = {
    ...process.env,
    HOME: path.join(root, "home"),
    TMPDIR: path.join(root, "tmp"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    PI_MANAGED_INSTALL_ROOT: path.join(root, "managed"),
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_CODING_AGENT_SESSION_DIR: path.join(root, "sessions"),
    PI_CENTER_DIR: path.join(root, "center"),
    PASEO_HOME: path.join(root, "paseo"),
    PI_CENTER_TEST_LAUNCH_LOG: path.join(root, "external-launches"),
    NO_COLOR: "1",
  };
  const bin = path.join(root, "bin");
  for (const dir of [env.HOME, env.TMPDIR, env.PI_CODING_AGENT_SESSION_DIR, env.PI_CENTER_DIR, bin]) {
    fs.mkdirSync(dir);
  }
  env.PATH = `${bin}${path.delimiter}${env.PATH || ""}`;
  env.PI_CENTER_PI_BIN = path.join(bin, "pi");
  env.PI_CENTER_PASEO_BIN = path.join(bin, "paseo");
  for (const executable of [env.PI_CENTER_PI_BIN, env.PI_CENTER_PASEO_BIN]) {
    fs.writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$0" >> "$PI_CENTER_TEST_LAUNCH_LOG"\n', { mode: 0o700 });
  }

  const timestamp = new Date().toISOString();
  const sessionFile = path.join(env.PI_CODING_AGENT_SESSION_DIR, "personal.jsonl");
  const session = [
    { type: "session", version: 3, id: "personal-session", cwd: env.HOME, timestamp },
    { type: "message", id: "u1", parentId: null, timestamp, message: { role: "user", content: LIVE_TITLE } },
  ].map((record) => JSON.stringify(record)).join("\n") + "\n";
  const stateFile = path.join(env.PI_CENTER_DIR, "state.json");
  const state = '{"version":1,"seen":{"personal-session":1234},"pinned":["personal-session"]}\n';
  fs.writeFileSync(sessionFile, session);
  fs.writeFileSync(stateFile, state);

  return {
    env,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
    assertIsolated() {
      assert.equal(fs.readFileSync(sessionFile, "utf8"), session);
      assert.equal(fs.readFileSync(stateFile, "utf8"), state);
      assert.deepEqual(fs.readdirSync(env.TMPDIR), []);
      assert.equal(fs.existsSync(env.PI_CENTER_TEST_LAUNCH_LOG), false);
    },
  };
}

function run(args, env) {
  const result = spawnSync(process.execPath, [MAIN, ...args], { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

test("demo help, snapshot and JSON expose synthetic sessions without touching configured stores", () => {
  const sandbox = fixture();
  try {
    assert.match(run(["--help"], sandbox.env), /--demo/);
    const output = run([
      "--demo", "--snapshot", "--plain", "--width", "120", "--height", "26", "--query", "installation guide",
    ], sandbox.env);
    assert.match(output, /\bDemo\b/);
    assert.match(output, /Update the installation guide/);
    assert.match(output, /Installation guide is ready/);
    assert.doesNotMatch(output, /Run the weather API tests/);
    assert.doesNotMatch(output, /\x1b/);
    assert.equal(output.includes(LIVE_TITLE), false);

    const json = run(["--demo", "--json"], sandbox.env);
    assert.equal(json.includes(LIVE_TITLE), false);
    const demo = JSON.parse(json);
    assert.equal(demo.demo, true);
    for (const status of ["needs", "working", "ready", "inactive"]) {
      assert.ok(demo.inboxCounts[status] > 0, `missing demo status ${status}`);
    }
    assert.ok(demo.sessions.some((session) => session.archivedLocally));
    assert.notEqual(demo.dirs.sessionDir, sandbox.env.PI_CODING_AGENT_SESSION_DIR);
    assert.equal(fs.existsSync(demo.dirs.sessionDir), false);
    sandbox.assertIsolated();
  } finally {
    sandbox.cleanup();
  }
});

const PTY_DEMO = `
import fcntl, os, pty, select, struct, subprocess, sys, termios, time

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 26, 120, 0, 0))
child = subprocess.Popen([sys.argv[1], sys.argv[2], '--demo', '--filter', 'ready'],
                         stdin=slave, stdout=slave, stderr=slave)
output = bytearray()

def wait_for(text):
    deadline = time.monotonic() + 6
    marker = text.encode()
    while marker not in output and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            output.extend(os.read(master, 8192))
    if marker not in output:
        raise RuntimeError(f'Missing {text!r}: {output[-3000:].decode(errors="replace")}')

try:
    wait_for('Demo')
    os.write(master, b'oPyn')
    wait_for('Enter to preview')
    os.write(master, b'a')
    wait_for('A to view')
    os.write(master, b'Aa')
    wait_for('Restored to inbox')
    os.write(master, b'q')
    assert child.wait(timeout=6) == 0
finally:
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=6)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
    os.close(slave)
    os.close(master)
`;

const hasPty = spawnSync("python3", ["-c", "import pty, termios"]).status === 0;

test("demo supports archiving without launching Pi or Paseo", { skip: !hasPty }, () => {
  const sandbox = fixture();
  try {
    const result = spawnSync("python3", ["-c", PTY_DEMO, process.execPath, MAIN], {
      env: sandbox.env, encoding: "utf8", timeout: 25_000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    sandbox.assertIsolated();
  } finally {
    sandbox.cleanup();
  }
});
