import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  cleanupRestore,
  decideRestore,
  prepareRestore,
  readRestoreConfirmation,
  validateRestoreConfirmation,
} from "../src/restore.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-restore-"));
  const cwd = path.join(dir, "project");
  fs.mkdirSync(cwd);
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, '{"type":"session"}\n');
  const session = { id: "session-1", file, cwd, title: "fixture" };
  const attempt = prepareRestore(path.join(dir, "center"), session, "token-1");
  const pid = 4242;
  const confirmation = (overrides = {}) => ({
    schema: 1,
    token: attempt.token,
    sessionId: session.id,
    sessionFile: session.file,
    pid,
    reason: "resume",
    ...overrides,
  });
  return { dir, cwd, file, session, attempt, pid, confirmation };
}

test("a matching confirmation from a normal exit marks the session seen", () => {
  const f = fixture();
  try {
    const data = f.confirmation();
    fs.writeFileSync(f.attempt.file, JSON.stringify(data));
    const decision = decideRestore({
      result: { status: 0, pid: f.pid, signal: null },
      confirmation: readRestoreConfirmation(f.attempt.file),
      attempt: f.attempt,
      session: f.session,
      cwdExists: true,
    });
    assert.equal(decision.markSeen, true);
    assert.equal(decision.reason, "confirmed");
  } finally {
    cleanupRestore(f.attempt);
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("an exit 7, a signal, and a launch error never mark the session seen", () => {
  const f = fixture();
  try {
    const data = f.confirmation();
    for (const result of [
      { status: 7, pid: f.pid, signal: null },
      { status: null, pid: f.pid, signal: "SIGTERM" },
      { status: 1, pid: f.pid, signal: null, error: new Error("ENOENT") },
    ]) {
      const decision = decideRestore({
        result,
        confirmation: data,
        attempt: f.attempt,
        session: f.session,
        cwdExists: true,
      });
      assert.equal(decision.markSeen, false, JSON.stringify(result));
    }
  } finally {
    cleanupRestore(f.attempt);
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("exit 0 without a confirmation, or with a mismatched confirmation, stays unread", () => {
  const f = fixture();
  try {
    const base = {
      result: { status: 0, pid: f.pid, signal: null },
      attempt: f.attempt,
      session: f.session,
      cwdExists: true,
    };
    assert.equal(decideRestore({ ...base, confirmation: null }).markSeen, false);
    assert.equal(decideRestore({ ...base, confirmation: null }).reason, "no-confirmation");

    const wrongSession = f.confirmation({ sessionId: "someone-else" });
    assert.equal(decideRestore({ ...base, confirmation: wrongSession }).markSeen, false);
    assert.equal(decideRestore({ ...base, confirmation: wrongSession }).reason, "mismatch");

    const wrongFile = f.confirmation({ sessionFile: "/tmp/other.jsonl" });
    assert.equal(decideRestore({ ...base, confirmation: wrongFile }).markSeen, false);

    const oldToken = f.confirmation({ token: "stale-token" });
    assert.equal(decideRestore({ ...base, confirmation: oldToken }).markSeen, false);

    const otherPid = f.confirmation({ pid: f.pid + 1 });
    assert.equal(decideRestore({ ...base, confirmation: otherPid }).markSeen, false);

    const fork = f.confirmation({ reason: "fork", sessionId: "forked" });
    assert.equal(decideRestore({ ...base, confirmation: fork }).markSeen, false);

    assert.equal(validateRestoreConfirmation(f.confirmation(), {
      token: f.attempt.token,
      sessionId: f.session.id,
      sessionFile: f.session.file,
      pid: f.pid,
    }).ok, true);
  } finally {
    cleanupRestore(f.attempt);
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a missing original cwd keeps the session unread even with a confirmation", () => {
  const f = fixture();
  try {
    const decision = decideRestore({
      result: { status: 0, pid: f.pid, signal: null },
      confirmation: f.confirmation(),
      attempt: f.attempt,
      session: f.session,
      cwdExists: false,
    });
    assert.equal(decision.markSeen, false);
    assert.equal(decision.reason, "cwd-missing");
    assert.match(decision.message, /project/);
  } finally {
    cleanupRestore(f.attempt);
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test("prepareRestore uses a unique path and cleanup removes only its file", () => {
  const f = fixture();
  try {
    const center = path.relative(process.cwd(), path.dirname(path.dirname(f.attempt.file)));
    const second = prepareRestore(center, f.session, "token-2");
    assert.notEqual(second.file, f.attempt.file);
    assert.equal(path.isAbsolute(second.file), true);
    assert.match(second.env.PI_CENTER_RESTORE_FILE, /token-2\.json$/);
    fs.writeFileSync(second.file, "{}");
    cleanupRestore(second);
    assert.equal(fs.existsSync(second.file), false);
    cleanupRestore(f.attempt);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
