import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const HELPER = path.join(ROOT, "test", "pty-helper.py");

function pythonAvailable() {
  const res = spawnSync("python3", ["--version"], { encoding: "utf8" });
  return res.status === 0;
}

function runPty(mode) {
  const res = spawnSync("python3", [HELPER, ROOT, mode], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, NODE_BIN: process.execPath },
  });
  assert.equal(res.status, 0, `${mode}: ${res.stderr || res.stdout}`);
  const line = String(res.stdout || "").trim().split("\n").at(-1);
  return JSON.parse(line);
}

test("PTY open/suspend/resume keeps Ready counts and restores the terminal", { skip: !pythonAvailable() }, () => {
  const modes = ["success", "exit7", "no-confirm", "other-session", "cwd-missing", "signal", "launch-fail"];
  for (const mode of modes) {
    const result = runPty(mode);
    assert.equal(result.mode, mode);
    assert.equal(result.exit, 0, `${mode}: center exit`);
    assert.equal(result.json_exit, 0, `${mode}: JSON status`);
    if (mode === "success") {
      assert.ok(result.seen > 0, `${mode}: seen persisted`);
      assert.equal(result.status, "inactive", `${mode}: status`);
    } else {
      assert.equal(result.seen, 0, `${mode}: seen stays unset`);
      assert.equal(result.status, "ready", `${mode}: status`);
    }
    const transitions = mode === "cwd-missing" ? 1 : 2;
    assert.equal(result.alt_enter, transitions, `${mode}: alternate screen enter`);
    assert.equal(result.alt_leave, transitions, `${mode}: alternate screen leave`);
    assert.equal(result.paste_on, transitions, `${mode}: bracketed paste enabled`);
    assert.equal(result.paste_off, transitions, `${mode}: bracketed paste disabled`);
    assert.equal(result.fake_started, !["cwd-missing", "launch-fail"].includes(mode), `${mode}: child started`);
    assert.equal(result.raw_before, true, `${mode}: original canonical mode`);
    assert.equal(result.raw_during, false, `${mode}: center uses raw mode`);
    assert.equal(result.raw_after, true, `${mode}: canonical mode restored`);
    assert.equal(result.echo_after, true, `${mode}: echo restored`);
  }
});

test("PTY previews locally and hands sessions to Paseo without spawning another Pi or marking read", { skip: !pythonAvailable() }, () => {
  for (const mode of ["paseo-open", "paseo-import", "paseo-import-error", "paseo-live"]) {
    const result = runPty(mode);
    assert.equal(result.exit, 0, mode);
    assert.equal(result.seen, 0, mode);
    assert.equal(result.fake_started, false, mode);
    assert.equal(result.alt_enter, 1, mode);
    assert.equal(result.alt_leave, 1, mode);
    const calls = {
      "paseo-open": [["agent", "open", "existing"]],
      "paseo-import": [
        ["import", "--provider", "pi", "--cwd", result.fixture_cwd, result.fixture_file],
        ["agent", "open", "imported"],
      ],
      "paseo-import-error": [["import", "--provider", "pi", "--cwd", result.fixture_cwd, result.fixture_file]],
      "paseo-live": [],
    };
    assert.deepEqual(result.paseo_calls, calls[mode]);
  }
});

test("PTY archives and restores Pi sessions, respects Paseo ownership, and keeps files intact on errors", { skip: !pythonAvailable() }, () => {
  for (const mode of ["archive-local", "archive-paseo", "archive-write-error"]) {
    const result = runPty(mode);
    assert.equal(result.exit, 0, mode);
    assert.equal(result.json_exit, 0, mode);
    assert.equal(result.seen, 0, mode);
    assert.equal(result.status, "ready", mode);
    assert.equal(result.fake_started, false, mode);
    assert.deepEqual(result.paseo_calls, [], mode);
  }
});

test("PTY finds managed Paseo without PATH and reports missing CLI or invalid override", { skip: !pythonAvailable() }, () => {
  for (const mode of ["paseo-managed-fallback", "paseo-cli-missing", "paseo-bad-override"]) {
    const result = runPty(mode);
    assert.equal(result.exit, 0, mode);
    assert.equal(result.seen, 0, mode);
    assert.equal(result.fake_started, false, mode);
    assert.deepEqual(result.paseo_calls, mode === "paseo-managed-fallback" ? [["agent", "open", "existing"]] : [], mode);
  }
});
