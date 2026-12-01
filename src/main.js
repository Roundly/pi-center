#!/usr/bin/env node
// pi-center: a command center for pi sessions, in the spirit of Codex's agent
// command center. Runs in Ghostty (or any ANSI terminal).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Center } from "./center.js";
import { createDemo } from "./demo.js";
import { importPaseoSession, openPaseoAgent } from "./paseo.js";
import { resolveDirs } from "./sessions.js";
import { CenterUI, FILTERS } from "./ui.js";
import { Terminal } from "./terminal.js";
import { cleanText, colorEnabled, oneLine, stripAnsi } from "./text.js";
import {
  cleanupRestore,
  decideRestore,
  prepareRestore,
  readRestoreConfirmation,
} from "./restore.js";

const VERSION = "0.2.2";

function isDirectory(dir) {
  try {
    return Boolean(dir && fs.statSync(dir).isDirectory());
  } catch {
    return false;
  }
}

function usage() {
  return `pi-center ${VERSION} — Agent command center for pi

Usage:
  pi-center [options]

Options:
  --demo                explore synthetic sessions in an isolated dashboard
  --snapshot            print one frame and exit
  --json                print the session index as JSON
  --plain               strip ANSI from --snapshot output
  --width <cols>        snapshot width (default: terminal width or 120)
  --height <rows>       snapshot height (default: terminal rows or 36)
  --filter <name>       ${FILTERS.map(({ key }) => key).join(" | ")}
  --group <mode>        project | status | date
  --query <text>        initial search query
  --select <id>         select a session id (full or prefix)
  --pi <path>           pi executable to launch (default: pi)
  -v, --version         print the version
  -h, --help            show this help

Keys (interactive):
  ↑ ↓ / j k   move          enter       preview here      n   new session
  o           resume Pi     P           open / import in Paseo
  a           archive/restore             A               toggle archives
  tab / ⇧tab  filter        /           search            g   group
  [ ]         scroll detail v           toggle detail     r   rescan
  ?           key guide     q           quit              p   pin

P opens an existing task in Paseo Desktop. For an independent Pi session,
press y to confirm the import or Esc to cancel. o resumes Pi in this terminal.

Sessions come from $PI_CODING_AGENT_SESSION_DIR, the sessionDir setting, or
$PI_CODING_AGENT_DIR/sessions. Live status comes from the pi-center-status
extension (see install.sh).`;
}

function parseArgs(argv) {
  const opts = {
    demo: false,
    snapshot: false,
    json: false,
    plain: false,
    width: 0,
    height: 0,
    filter: "all",
    group: "project",
    query: "",
    select: "",
    pi: process.env.PI_CENTER_PI_BIN || "pi",
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case "--demo":
        opts.demo = true;
        break;
      case "--snapshot":
        opts.snapshot = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--plain":
        opts.plain = true;
        break;
      case "--width":
        opts.width = Number(next());
        break;
      case "--height":
        opts.height = Number(next());
        break;
      case "--filter":
        opts.filter = next();
        break;
      case "--group":
        opts.group = next();
        break;
      case "--query":
        opts.query = next();
        break;
      case "--select":
        opts.select = next();
        break;
      case "--pi":
        opts.pi = next();
        break;
      case "--version":
      case "-v":
        opts.version = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
        throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return opts;
}

function piVersion(dirs) {
  const candidates = [];
  if (process.env.PI_MANAGED_INSTALL_ROOT) {
    candidates.push(path.join(process.env.PI_MANAGED_INSTALL_ROOT, "current-version"));
  }
  candidates.push(path.join(dirs.agentDir, "install", "current-version"));
  for (const file of candidates) {
    try {
      const value = fs.readFileSync(file, "utf8").trim();
      if (/^[0-9][0-9A-Za-z._+-]*$/.test(value)) return value;
    } catch {
      // try next
    }
  }
  try {
    const res = spawnSync("pi", ["--version"], { encoding: "utf8", timeout: 2500 });
    const value = String(res.stdout || "").trim().split(/\s+/).pop();
    if (res.status === 0 && value) return value;
  } catch {
    // ignore
  }
  return "";
}

function selectSession(ui, center, prefix) {
  if (!prefix) return;
  const q = prefix.toLowerCase();
  const visible = ui.filteredSessions(center.sessions);
  const match = visible.find((s) => s.id === prefix) || visible.find((s) => s.id.toLowerCase().startsWith(q));
  if (match) {
    ui.selectedFile = match.file;
    ui.listScroll = 0;
    ui.detailScroll = 0;
  }
}

function applyViewOptions(ui, opts) {
  if (opts.group) ui.groupMode = opts.group;
  if (opts.query) ui.query = cleanText(opts.query);
  ui.setFilter(opts.filter);
}

function jsonSessions(center) {
  return center.sessions.map((s) => ({
    id: s.id,
    shortId: s.idShort,
    file: s.file,
    cwd: s.cwd,
    title: s.title,
    name: s.name,
    status: s.status,
    statusSource: s.statusSource,
    statusReason: s.statusReason,
    pinned: s.pinned,
    archived: s.archived,
    archivedLocally: s.archivedLocally,
    live: s.live || null,
    paseo: s.paseo || null,
    model: s.model,
    provider: s.provider,
    thinking: s.thinking,
    tokensIn: s.tokensIn,
    tokensOut: s.tokensOut,
    messageCount: s.messageCount,
    activeMessageCount: s.activeMessageCount,
    assistantCount: s.assistantCount,
    activeAssistantCount: s.activeAssistantCount,
    lastMessageAt: s.lastMessageAt,
    branchPartial: s.branchPartial,
    previewIncomplete: s.previewIncomplete,
    truncated: s.truncated,
    countsPartial: s.countsPartial,
    tokensPartial: s.tokensPartial,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    lastAssistantAt: s.lastAssistantAt,
    lastRole: s.lastRole,
    lastStopReason: s.lastStopReason,
    branch: s.branch,
    preview: oneLine(s.lastAssistant || s.lastUser || "", 220),
  }));
}

function snapshot(opts, dirs) {
  if (!opts.plain && (!process.stdout.isTTY || !colorEnabled())) opts.plain = true;
  const center = new Center({ dirs });
  center.refresh({ save: false });
  const width = opts.width || process.stdout.columns || 120;
  const height = opts.height || process.stdout.rows || 36;
  const ui = new CenterUI({
    center,
    width,
    height,
    piVersion: opts.demo ? "" : piVersion(dirs),
    home: dirs.home,
    demo: opts.demo,
  });
  applyViewOptions(ui, opts);
  selectSession(ui, center, opts.select);
  const lines = ui.buildFrame();
  const out = lines.map((line) => (opts.plain ? stripAnsi(line) : line)).join("\n");
  process.stdout.write(out + "\n");
}

function runJson(opts, dirs) {
  const center = new Center({ dirs });
  center.refresh({ save: false });
  const output = {
    ...(opts.demo ? { demo: true } : {}),
    dirs,
    counts: center.counts,
    inboxCounts: center.inboxCounts,
    archivedCount: center.archivedCount,
    sessions: jsonSessions(center),
  };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
}

function interactive(opts, dirs) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(`pi-center: interactive mode needs a TTY. Try \`pi-center${opts.demo ? " --demo" : ""} --snapshot --plain\`.\n`);
    process.exit(2);
  }

  const center = new Center({ dirs });
  center.refresh();
  const ui = new CenterUI({
    center,
    width: process.stdout.columns || 100,
    height: process.stdout.rows || 30,
    piVersion: opts.demo ? "" : piVersion(dirs),
    home: dirs.home,
    demo: opts.demo,
  });
  applyViewOptions(ui, opts);
  selectSession(ui, center, opts.select);
  if (center.archiveError) {
    ui.notify("Could not read local archives.", "warn");
  } else if (center.liveStatusMissing) {
    ui.notify("No live status yet — restart an open pi (or run /reload) to load pi-center-status.", "warn");
  }

  let quitting = false;
  let timer = null;
  let pendingPaseoFile = null;

  const terminal = new Terminal({
    title: "Agent command center",
    onInput: (key) => {
      const action = ui.handleKey(key);
      if (!action) {
        terminal.render(ui.buildFrame());
        return;
      }
      if (action.type === "quit") {
        cleanup(0);
      } else if (action.type === "refresh") {
        center.refresh();
        ui.notify(`Rescanned ${center.sessions.length} sessions`, "info");
        terminal.render(ui.buildFrame());
      } else if (action.type === "redraw") {
        terminal.write("\x1b[2J");
        terminal.render(ui.buildFrame());
      } else if (opts.demo && ["open", "paseo", "new"].includes(action.type)) {
        report("Demo session · Enter to preview");
      } else if (action.type === "open") {
        openSession(action.session);
      } else if (action.type === "paseo") {
        void handoffToPaseo(action.session, action.confirmed);
      } else if (action.type === "archive") {
        changeArchive(action.session, action.archived);
      } else if (action.type === "new") {
        newSession(action.cwd);
      }
    },
    onResize: () => {
      ui.setSize(process.stdout.columns || 100, process.stdout.rows || 30);
      terminal.render(ui.buildFrame());
    },
  });

  function cleanup(code = 0) {
    if (quitting) return;
    quitting = true;
    if (timer) clearInterval(timer);
    terminal.stop();
    process.exit(code);
  }

  function render() {
    const counts = center.inboxCounts;
    const bits = opts.demo ? ["Demo"] : [];
    if (counts.needs) bits.push(`${counts.needs} needs you`);
    if (counts.working) bits.push(`${counts.working} working`);
    terminal.setTitle(bits.length ? `pi-center · ${bits.join(" · ")}` : "pi-center");
    terminal.render(ui.buildFrame());
  }

  function suspendAndRun(args, cwd, extraEnv = {}) {
    // A center started from inside pi inherits that session's environment.
    // Never let those variables override the session we are opening.
    const env = { ...process.env };
    delete env.PI_SESSION_FILE;
    delete env.PI_SESSION_ID;
    delete env.PI_CODING_AGENT;
    delete env.PI_CENTER_LAUNCH_TOKEN;
    delete env.PI_CENTER_RESTORE_FILE;
    Object.assign(env, {
      PI_CODING_AGENT_DIR: dirs.agentDir,
      PI_CODING_AGENT_SESSION_DIR: dirs.sessionDir,
      PI_CENTER_DIR: dirs.centerDir,
    });
    Object.assign(env, extraEnv);
    terminal.suspend();
    let result;
    try {
      result = spawnSync(opts.pi, args, {
        cwd,
        stdio: "inherit",
        env,
      });
    } catch (err) {
      result = { error: err, status: 1 };
    }
    terminal.resume();
    return result;
  }

  function currentSession(session) {
    center.refresh({ save: false });
    return center.sessions.find(({ id, file }) => id === session.id && file === session.file);
  }

  function report(message, tone = "info") {
    ui.notify(message, tone);
    render();
  }

  function changeArchive(session, archived) {
    const target = currentSession(session);
    if (!target) return report("Session is no longer in the index.", "warn");
    if (archived) {
      if (target.archived) return report("Session is already archived.");
      if (target.paseo) return report("Archive this session in Paseo.", "warn");
      if (!center.paseoIndexComplete) return report("Could not verify who manages this session.", "warn");
      if (pendingPaseoFile === target.file) return report("A Paseo action is in progress for this session.", "warn");
      if (target.live || target.status === "working") return report("Close the running Pi before archiving.", "warn");
    } else if (!target.archivedLocally) {
      if (target.paseo?.archived) return report("Restore this session in Paseo.", "warn");
      return report("Session is already in the inbox.");
    }

    try {
      center.setArchived(target, archived);
    } catch (error) {
      return report(`Could not ${archived ? "archive" : "restore"} (${error.code || "write error"}).`, "warn");
    }
    center.refresh({ save: false });
    ui.narrowView = "list";
    if (!archived && target.paseo?.archived) return report("Local archive removed. Restore in Paseo.", "warn");
    report(archived ? "Archived · A to view" : "Restored to inbox", "good");
  }

  async function handoffToPaseo(session, confirmed) {
    if (pendingPaseoFile) return report("A Paseo action is in progress.", "warn");
    const target = currentSession(session);
    if (!target) return report("Session is no longer in the index.", "warn");
    const match = target.paseo;
    if (target.archivedLocally) return report("Press a to restore before opening.", "warn");
    if (match?.archived) return report("Restore this session in Paseo.", "warn");
    if (match?.ambiguous) return report("Several Paseo tasks match. Choose one in Paseo.", "warn");
    if (!match) {
      if (!center.paseoIndexComplete) return report("Could not read the Paseo registry. Use Paseo to import.", "warn");
      if (target.live) return report("Close the running Pi before importing this session.", "warn");
      if (!isDirectory(target.cwd)) return report(`Original working directory is unavailable: ${target.cwd}`, "warn");
      if (!confirmed) {
        ui.paseoImport = target;
        render();
        return;
      }
    }

    pendingPaseoFile = target.file;
    report(match ? "Opening in Paseo…" : "Importing into Paseo…");
    let agentId = match?.agentId;
    let imported = false;
    try {
      if (!agentId) {
        agentId = await importPaseoSession(dirs.paseoHome, target);
        imported = true;
        if (!quitting) report("Imported. Opening Paseo Desktop…");
      }
      if (!quitting) await openPaseoAgent(dirs.paseoHome, agentId);
      if (!quitting) report(imported ? "Imported and opened in Paseo." : "Opened in Paseo.", "good");
    } catch (error) {
      if (!quitting) {
        const step = imported ? "Imported to Paseo. Desktop open failed." : match ? "Paseo open failed." : "Paseo import failed.";
        ui.notify(`${step} ${error.message}`, "warn", Date.now(), { sticky: true });
        if (!terminal.suspended) render();
      }
    } finally {
      pendingPaseoFile = null;
      if (!quitting) {
        center.refresh({ save: false });
        if (!terminal.suspended) render();
      }
    }
  }

  function openSession(session) {
    const target = currentSession(session);
    if (!target) return report("Session is no longer in the index.", "warn");
    if (pendingPaseoFile === target.file) return report("A Paseo action is in progress for this session.", "warn");
    if (target.archivedLocally) return report("Press a to restore before opening.", "warn");
    if (target.paseo?.archived) return report("Restore this session in Paseo.", "warn");
    if (target.paseo) return report("This session is managed by Paseo. Press P.", "warn");
    if (target.live) return report(`Pi is already open (PID ${target.live.pid}). Return to that window.`, "warn");
    const cwdExists = isDirectory(target.cwd);
    if (!cwdExists) {
      const { message } = decideRestore({ session: target, cwdExists });
      ui.notify(`${message} · kept unread`, "warn");
      render();
      return;
    }
    let attempt;
    try {
      attempt = prepareRestore(center.dirs.centerDir, target);
    } catch {
      // The open can still proceed; without a confirmation it stays unread.
    }
    // Use the absolute session file, not a partial id: the latter can be
    // resolved against another directory and offer a fork.
    const result = suspendAndRun(["--session", path.resolve(target.file)], target.cwd, attempt?.env);
    const confirmation = attempt ? readRestoreConfirmation(attempt.file) : null;
    cleanupRestore(attempt);
    const decision = decideRestore({ result, confirmation, attempt, session: target, cwdExists });
    if (decision.markSeen) center.markSeen(target);
    center.refresh();
    const code = result?.status ?? 1;
    const title = oneLine(session.title, 60);
    if (decision.markSeen) {
      ui.notify(`Resumed · marked read · ${title}`, "good");
    } else if (decision.reason === "launch-error") {
      ui.notify(`Could not start ${opts.pi}: ${decision.message}`, "bad");
    } else if (decision.reason === "signal") {
      ui.notify(`Returned from pi (signal ${result.signal}) · kept unread · ${title}`, "warn");
    } else if (decision.reason === "exit") {
      ui.notify(`Returned from pi (exit ${code}) · kept unread · ${title}`, "warn");
    } else {
      ui.notify(`Returned from pi (exit ${code}) · ${decision.message} · kept unread`, "warn");
    }
    render();
  }

  function newSession(cwd) {
    const requestedCwd = cwd || process.cwd();
    const effectiveCwd = isDirectory(requestedCwd) ? requestedCwd : process.env.HOME || os.homedir();
    const result = suspendAndRun([], effectiveCwd);
    center.refresh();
    const code = result?.status ?? 1;
    if (result?.error) ui.notify(`Could not start ${opts.pi}: ${result.error.message}`, "bad");
    else ui.notify(`New session finished (exit ${code})`, code === 0 ? "good" : "warn");
    render();
  }

  process.on("SIGTERM", () => cleanup(0));
  process.on("SIGHUP", () => cleanup(0));
  process.on("SIGINT", () => cleanup(0));
  process.on("exit", () => {
    try {
      terminal.stop();
    } catch {
      // ignore
    }
  });
  process.on("uncaughtException", (err) => {
    try {
      terminal.stop();
    } catch {
      // ignore
    }
    process.stderr.write(`pi-center crashed: ${err?.stack || err}\n`);
    process.exit(1);
  });

  terminal.start();
  render();
  timer = setInterval(() => {
    if (quitting) return;
    center.refresh();
    if (!terminal.suspended) render();
  }, 1200);
  timer.unref?.();
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`pi-center: ${err.message}\n\n${usage()}\n`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(usage() + "\n");
    return;
  }
  if (opts.version) {
    process.stdout.write(`pi-center ${VERSION}\n`);
    return;
  }
  const filters = FILTERS.map(({ key }) => key);
  const groups = ["project", "status", "date"];
  if (!filters.includes(opts.filter)) {
    process.stderr.write(`pi-center: --filter must be one of ${filters.join(", ")}\n`);
    process.exit(2);
  }
  if (!groups.includes(opts.group)) {
    process.stderr.write(`pi-center: --group must be one of ${groups.join(", ")}\n`);
    process.exit(2);
  }
  const demo = opts.demo ? createDemo() : null;
  if (demo) process.once("exit", demo.cleanup);
  const dirs = demo?.dirs ?? resolveDirs();
  if (opts.json) return runJson(opts, dirs);
  if (opts.snapshot) return snapshot(opts, dirs);
  return interactive(opts, dirs);
}

main();
