// One-shot restore confirmations for session opens.
//
// A session id alone is not proof that pi actually resumed that session: a
// missing cwd can lead to a fork prompt, a failed launch can exit 0, and a
// stale status heartbeat can belong to another process. Before spawning pi we
// create a unique token file; the status extension writes it from
// session_start. Only a matching token, session, file, PID and exit status
// allow the center to mark the session read.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const RESTORE_SCHEMA = 1;
export const RESTORE_REASONS = new Set(["startup", "resume"]);

export function restoreDir(centerDir) {
  return path.join(centerDir, "restore");
}

/** Remove old confirmation files so a crashed child cannot leave clutter forever. */
export function pruneRestoreFiles(centerDir, now = Date.now(), maxAgeMs = 24 * 60 * 60 * 1000) {
  const dir = restoreDir(centerDir);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      const stat = fs.statSync(file);
      if (now - stat.mtimeMs > maxAgeMs) fs.rmSync(file, { force: true });
    } catch {
      // best effort
    }
  }
}

/**
 * Prepare a unique confirmation file for one launch. Returns the token, the
 * absolute file path and the environment variables pi/the extension need.
 */
export function prepareRestore(centerDir, session, token = crypto.randomUUID()) {
  const dir = path.resolve(restoreDir(centerDir));
  fs.mkdirSync(dir, { recursive: true });
  pruneRestoreFiles(centerDir);
  const file = path.join(dir, `${token}.json`);
  fs.rmSync(file, { force: true });
  return {
    token,
    file,
    sessionId: String(session?.id || ""),
    sessionFile: path.resolve(String(session?.file || "")),
    env: {
      PI_CENTER_LAUNCH_TOKEN: token,
      PI_CENTER_RESTORE_FILE: file,
    },
  };
}

export function readRestoreConfirmation(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function sameFile(a, b) {
  if (!a || !b) return false;
  const left = path.resolve(String(a));
  const right = path.resolve(String(b));
  if (left === right) return true;
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return false;
  }
}

/**
 * The confirmation must describe this exact launch. In particular, a fork
 * (new session id/file), a stale token, or another process's PID is rejected.
 */
export function validateRestoreConfirmation(data, { token, sessionId, sessionFile, pid } = {}) {
  if (!data || typeof data !== "object") return { ok: false, reason: "missing" };
  if (data.schema !== RESTORE_SCHEMA) return { ok: false, reason: "schema" };
  if (!token || data.token !== token) return { ok: false, reason: "token" };
  if (!sessionId || data.sessionId !== sessionId) return { ok: false, reason: "session" };
  if (!sessionFile || !sameFile(data.sessionFile, sessionFile)) return { ok: false, reason: "file" };
  if (!RESTORE_REASONS.has(String(data.reason || ""))) return { ok: false, reason: "reason" };
  if (!Number.isFinite(Number(pid)) || Number(data.pid) !== Number(pid)) {
    return { ok: false, reason: "pid" };
  }
  return { ok: true };
}

/**
 * Decide whether a finished launch is a confirmed resume. The caller still
 * owns markSeen; this function only returns the decision and a reason.
 */
export function decideRestore({ result, confirmation, attempt, session, cwdExists }) {
  if (!cwdExists) {
    return {
      markSeen: false,
      reason: "cwd-missing",
      message: `Original working directory no longer exists: ${session?.cwd || "(unknown)"}`,
    };
  }
  if (!result || result.error) {
    return { markSeen: false, reason: "launch-error", message: String(result?.error?.message || "launch failed") };
  }
  if (result.signal) {
    return { markSeen: false, reason: "signal", message: `pi was terminated by ${result.signal}` };
  }
  if (result.status !== 0) {
    return { markSeen: false, reason: "exit", message: `pi exited with code ${result.status}` };
  }
  if (!confirmation) {
    return {
      markSeen: false,
      reason: "no-confirmation",
      message: "pi did not confirm the resume (is pi-center-status installed and current?)",
    };
  }
  const check = validateRestoreConfirmation(confirmation, {
    token: attempt?.token,
    sessionId: session?.id,
    sessionFile: session?.file,
    pid: result.pid,
  });
  if (!check.ok) {
    return {
      markSeen: false,
      reason: "mismatch",
      detail: check.reason,
      message: `Resume confirmation did not match this session (${check.reason})`,
    };
  }
  return { markSeen: true, reason: "confirmed", confirmation };
}

export function cleanupRestore(attempt) {
  if (!attempt?.file) return;
  try {
    fs.rmSync(attempt.file, { force: true });
  } catch {
    // best effort
  }
}
