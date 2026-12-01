// pi-center-status: a tiny, silent status reporter for pi-center.
//
// It writes one JSON file per running pi session so the dashboard can show
// accurate Working / Needs you / open states, including UI prompts that are
// waiting for the user. It never blocks pi and ignores all filesystem errors.
//
// Install: copy this directory to $PI_CODING_AGENT_DIR/extensions/pi-center-status

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const SCHEMA = 1;
const HEARTBEAT_MS = 6000;

function agentDir() {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

function centerDir() {
  return process.env.PI_CENTER_DIR || path.join(agentDir(), "center");
}

function statusFile(sessionId) {
  return path.join(centerDir(), "status", encodeURIComponent(sessionId) + ".json");
}

function atomicWrite(file, data, { once = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), once ? { mode: 0o600 } : undefined);
    if (once) fs.linkSync(tmp, file);
    else fs.renameSync(tmp, file);
  } finally {
    if (once) fs.rmSync(tmp, { force: true });
  }
}

export default function piCenterStatus(pi) {
  if (process.env.PI_CENTER_DISABLE === "1") return;

  let current = null;
  let heartbeat = null;
  let state = "idle";
  let promptDepth = 0;
  let prompt = null;
  let tool = null;
  let model = "";
  let provider = "";
  let thinking = "";
  let name = "";
  let startedAt = 0;
  function writeRestoreConfirmation(event, ctx) {
    const reason = event?.reason;
    if (reason !== "startup" && reason !== "resume") return;
    const token = process.env.PI_CENTER_LAUNCH_TOKEN || "";
    const file = process.env.PI_CENTER_RESTORE_FILE || "";
    if (!token || !file) return;
    const manager = ctx?.sessionManager;
    const sessionId = manager?.getSessionId?.() || "";
    const sessionFile = manager?.getSessionFile?.() || "";
    if (!sessionId || !sessionFile) return;
    try {
      // Publishing without replacement preserves the first proof even when Pi
      // recreates the extension or opens another session in this process.
      atomicWrite(file, {
        schema: 1,
        token,
        sessionId,
        sessionFile,
        cwd: manager.getCwd?.() || ctx?.cwd || "",
        pid: process.pid,
        reason,
        startedAt: Date.now(),
        timestamp: new Date().toISOString(),
      }, { once: true });
    } catch {
      // Confirmation is best-effort; the center simply keeps the session unread.
    }
  }

  function write() {
    if (!current) return;
    const data = {
      schema: SCHEMA,
      sessionId: current.sessionId,
      sessionFile: current.sessionFile,
      cwd: current.cwd,
      name: name || "",
      pid: process.pid,
      state,
      prompt: promptDepth > 0 ? prompt : null,
      tool,
      model,
      provider,
      thinking,
      startedAt,
      updatedAt: Date.now(),
    };
    try {
      atomicWrite(current.file, data);
    } catch {
      // Status is best-effort; never disturb the session.
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeat = setInterval(write, HEARTBEAT_MS);
    heartbeat.unref?.();
  }

  function stopHeartbeat() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  }

  function cleanup() {
    stopHeartbeat();
    if (current) {
      try {
        // Do not delete a status file another pi instance may have taken over.
        const raw = JSON.parse(fs.readFileSync(current.file, "utf8"));
        if (Number(raw.pid) === process.pid) fs.rmSync(current.file, { force: true });
      } catch {
        // ignore
      }
    }
    current = null;
    promptDepth = 0;
    prompt = null;
    tool = null;
    state = "idle";
  }

  function reset(ctx, event) {
    cleanup();
    const manager = ctx?.sessionManager;
    const sessionId = manager?.getSessionId?.();
    const sessionFile = manager?.getSessionFile?.() || "";
    if (!sessionId || !sessionFile) return;

    current = {
      sessionId,
      sessionFile,
      cwd: manager.getCwd?.() || ctx.cwd || "",
      file: statusFile(sessionId),
    };
    name = manager.getSessionName?.() || "";
    model = ctx.model?.id || "";
    provider = ctx.model?.provider || "";
    thinking = ctx.thinkingLevel || "";
    state = "idle";
    promptDepth = 0;
    prompt = null;
    tool = null;
    startedAt = Date.now();
    write();
    startHeartbeat();
  }

  pi.on("session_start", (event, ctx) => {
    reset(ctx, event);
    // Only session_start writes this one-shot proof. Heartbeats must never be
    // treated as proof that a particular --session launch resumed a session.
    writeRestoreConfirmation(event, ctx);
  });

  pi.on("agent_start", () => {
    state = promptDepth > 0 ? "waiting" : "working";
    tool = null;
    write();
  });

  pi.on("agent_settled", () => {
    state = promptDepth > 0 ? "waiting" : "idle";
    tool = null;
    write();
  });

  pi.on("tool_execution_start", (event) => {
    state = promptDepth > 0 ? "waiting" : "working";
    tool = event.toolName || "";
    write();
  });

  pi.on("tool_execution_end", () => {
    tool = null;
    write();
  });

  pi.on("ui_prompt_start", (event) => {
    promptDepth++;
    state = "waiting";
    prompt = {
      kind: event.kind || "custom",
      title: event.title || "",
    };
    write();
  });

  pi.on("ui_prompt_end", (_event, ctx) => {
    promptDepth = Math.max(0, promptDepth - 1);
    if (promptDepth === 0) {
      prompt = null;
      state = ctx?.isIdle?.() ? "idle" : "working";
    }
    write();
  });

  pi.on("model_select", (event) => {
    model = event.model?.id || model;
    provider = event.model?.provider || provider;
    write();
  });

  pi.on("thinking_level_select", (event) => {
    thinking = event.level || thinking;
    write();
  });

  pi.on("session_info_changed", (event) => {
    name = event.name || "";
    write();
  });

  pi.on("session_shutdown", () => {
    cleanup();
  });
}
