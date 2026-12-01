// The command-center screen: header tabs, grouped session list, details pane,
// search, help and keyboard handling. Rendering is synchronous and pure.

import {
  RESET,
  cleanText,
  color,
  fitToWidth,
  formatAgo,
  formatDateTime,
  formatTokens,
  oneLine,
  padToWidth,
  shortenHome,
  truncateToWidth,
  visibleWidth,
  wrapRuns,
  wrapText,
} from "./text.js";
import { renderMarkdown } from "./markdown.js";
import { STATUS_LABEL, STATUS_ORDER } from "./status.js";

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const UNDERLINE = "\x1b[4m";
const CLOSE_BOLD = "\x1b[22m";
const CLOSE_DIM = "\x1b[22m";
const CLOSE_UNDERLINE = "\x1b[24m";

const SEL_BG = "\x1b[48;2;37;66;96m";
const SEL_FG = "\x1b[97m";
const SEL_MUTED = "\x1b[38;2;188;205;226m";

export const FILTERS = [
  { key: "all", label: "All" },
  { key: "needs", label: "Needs you" },
  { key: "working", label: "Working" },
  { key: "ready", label: "Ready" },
  { key: "inactive", label: "Inactive" },
  { key: "archived", label: "Archived" },
];

const STATUS_CODE = { needs: 33, working: 36, ready: 32, inactive: 90 };
const STATUS_SEL_CODE = { needs: 93, working: 96, ready: 92, inactive: 97 };
const STATUS_WORD = { needs: "Needs you", working: "Working", ready: "Ready", inactive: "Inactive" };

// External strings are single-line UI fields. cleanText strips ANSI/control
// bytes; collapse any remaining line breaks so a malicious path or notice
// cannot inject extra frame rows.
function inlineText(value) {
  return cleanText(value).replace(/\s*\n\s*/g, " ").trim();
}

function twoSides(left, right, width) {
  const rw = visibleWidth(right);
  if (rw >= width) return truncateToWidth(right, width);
  const lw = Math.max(0, width - rw - 1);
  return fitToWidth(left, lw) + " " + right;
}

function statusDot(status) {
  return "●";
}

function padStartAnsi(text, width) {
  const w = visibleWidth(text);
  return w >= width ? text : " ".repeat(width - w) + text;
}

function agoLabel(ts, now) {
  return formatAgo(ts, now);
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class CenterUI {
  constructor({ center, width = 100, height = 30, piVersion = "", home = process.env.HOME || "", demo = false }) {
    this.center = center;
    this.width = width;
    this.height = height;
    this.piVersion = piVersion;
    this.home = home;
    this.demo = demo;
    this.filter = "all";
    this.inboxFilter = "all";
    this.query = "";
    this.search = false;
    this.searchBackup = "";
    this.groupMode = "project";
    this.selectedFile = null;
    this.listScroll = 0;
    this.detailScroll = 0;
    this.help = false;
    this.helpScroll = 0;
    this.helpMaxScroll = 0;
    this.message = null;
    this.narrowView = "list";
    this.flatRows = [];
    this.bodyH = 1;
    this.paseoImport = null;
    this.visibleSessions = [];
  }

  setSize(width, height) {
    this.width = Math.max(30, width);
    this.height = Math.max(10, height);
  }

  notify(text, tone = "info", now = Date.now(), { sticky = false } = {}) {
    // Notices can contain paths or error strings from outside the renderer.
    this.message = { text: inlineText(text), tone, at: now, sticky };
  }

  // ---- data selection -------------------------------------------------

  filteredSessions(sessions = this.center.sessions) {
    const archived = this.filter === "archived";
    let list = sessions.filter((s) => Boolean(s.archived) === archived);
    if (!archived && this.filter !== "all") list = list.filter((s) => s.status === this.filter);
    const q = this.query.trim().toLowerCase();
    if (q) {
      const terms = q.split(/\s+/).filter(Boolean);
      list = list.filter((s) => {
        const haystack = s.searchText || [s.title, s.name, s.cwd, s.model, s.lastUser, s.lastAssistant].join("\n").toLowerCase();
        return terms.every((t) => haystack.includes(t));
      });
    }
    return list;
  }

  sections(list, now = Date.now()) {
    const pinned = list.filter((s) => s.pinned);
    const rest = list.filter((s) => !s.pinned);
    const sections = [];
    if (pinned.length) {
      sections.push({
        key: "pinned",
        title: "Pinned",
        tone: "pinned",
        sessions: [...pinned].sort((a, b) => b.updatedAt - a.updatedAt),
      });
    }

    const pushSection = (key, title, sessions, tone = "normal") => {
      if (!sessions.length) return;
      sections.push({
        key,
        title,
        tone,
        sessions: [...sessions].sort((a, b) => b.updatedAt - a.updatedAt),
      });
    };

    if (this.groupMode === "status") {
      for (const status of STATUS_ORDER) {
        pushSection(status, STATUS_WORD[status], rest.filter((s) => s.status === status), status);
      }
    } else if (this.groupMode === "date") {
      const now0 = Date.now();
      const today = startOfDay(now0);
      const yesterday = today - 86_400_000;
      const week = today - 6 * 86_400_000;
      pushSection("today", "Today", rest.filter((s) => s.updatedAt >= today));
      pushSection("yesterday", "Yesterday", rest.filter((s) => s.updatedAt >= yesterday && s.updatedAt < today));
      pushSection(
        "week",
        "Previous 7 days",
        rest.filter((s) => s.updatedAt >= week && s.updatedAt < yesterday),
      );
      pushSection("older", "Older", rest.filter((s) => s.updatedAt < week));
    } else {
      const groups = new Map();
      for (const s of rest) {
        const key = s.cwd || "(unknown directory)";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(s);
      }
      const ordered = [...groups.entries()].sort((a, b) => {
        const at = Math.max(...a[1].map((s) => s.updatedAt));
        const bt = Math.max(...b[1].map((s) => s.updatedAt));
        return bt - at;
      });
      for (const [cwd, sessions] of ordered) {
        pushSection(cwd, shortenHome(cwd, this.home) || cwd, sessions);
      }
    }
    return sections;
  }

  buildRows(now = Date.now()) {
    const list = this.filteredSessions();
    this.visibleSessions = list;
    const sections = this.sections(list, now);
    const rows = [];
    for (let i = 0; i < sections.length; i++) {
      if (i > 0) rows.push({ kind: "gap" });
      rows.push({ kind: "group", section: sections[i] });
      for (const session of sections[i].sessions) rows.push({ kind: "session", session });
    }
    this.flatRows = rows;
    this.ensureSelection();
    return rows;
  }

  ensureSelection() {
    if (!this.selectedSession()) {
      this.selectedFile = this.flatRows.find((r) => r.kind === "session")?.session.file ?? null;
      this.detailScroll = 0;
    }
  }

  selectedSession() {
    return this.flatRows.find((r) => r.kind === "session" && r.session.file === this.selectedFile)?.session || null;
  }

  moveSelection(delta) {
    const rows = this.buildRows();
    const files = rows.filter((r) => r.kind === "session").map((r) => r.session.file);
    if (!files.length) return;
    let index = files.indexOf(this.selectedFile);
    if (index < 0) index = 0;
    const next = Math.max(0, Math.min(files.length - 1, index + delta));
    if (files[next] !== this.selectedFile) {
      this.selectedFile = files[next];
      this.detailScroll = 0;
    }
  }

  moveToEdge(end) {
    const rows = this.buildRows();
    const sessions = rows.filter((r) => r.kind === "session");
    if (!sessions.length) return;
    this.selectedFile = sessions.at(end ? -1 : 0).session.file;
    this.detailScroll = 0;
  }

  setFilter(key) {
    if (key === "archived" || this.filter === "archived") this.narrowView = "list";
    if (key !== "archived") this.inboxFilter = key;
    this.filter = key;
    this.listScroll = 0;
    this.detailScroll = 0;
    this.buildRows();
  }

  cycleFilter(delta) {
    const idx = FILTERS.findIndex((f) => f.key === this.filter);
    const next = (idx + delta + FILTERS.length) % FILTERS.length;
    this.setFilter(FILTERS[next].key);
  }

  cycleGroup() {
    const modes = ["project", "status", "date"];
    const idx = modes.indexOf(this.groupMode);
    this.groupMode = modes[(idx + 1) % modes.length];
    this.listScroll = 0;
    this.detailScroll = 0;
    this.buildRows();
  }

  enterSearch() {
    this.search = true;
    this.searchBackup = this.query;
  }

  leaveSearch(apply) {
    this.search = false;
    if (!apply) this.query = this.searchBackup;
    this.listScroll = 0;
    this.detailScroll = 0;
    this.buildRows();
  }

  toggleDetail() {
    if (this.width >= 92) {
      this.showDetail = !(this.showDetail ?? true);
    } else {
      this.narrowView = this.narrowView === "list" ? "detail" : "list";
    }
    this.detailScroll = 0;
  }

  scrollDetail(delta) {
    const max = Math.max(0, this.detailMaxScroll || 0);
    this.detailScroll = Math.max(0, Math.min(max, this.detailScroll + delta));
  }

  // ---- rendering ------------------------------------------------------

  buildFrame(now = Date.now()) {
    const width = this.width;
    const height = this.height;
    if (this.help) return this.renderHelp();
    const rows = this.buildRows(now);
    const header = this.renderHeader(now);
    const footer = this.renderFooter(now);
    const bodyH = Math.max(1, height - header.length - footer.length);
    this.bodyH = bodyH;

    const wide = width >= 92;
    const showDetail = wide ? this.showDetail !== false : this.narrowView === "detail";
    let listW = width;
    let detailW = 0;
    if (wide && showDetail) {
      listW = Math.min(Math.max(52, Math.floor(width * 0.57)), width - 38);
      detailW = width - listW - 1;
    }

    const listLines = this.renderList(rows, listW, bodyH, now);
    const body = [];
    if (wide && showDetail) {
      const detailLines = this.renderDetail(this.selectedSession(), detailW, bodyH, now);
      for (let i = 0; i < bodyH; i++) {
        body.push((listLines[i] || " ".repeat(listW)) + color.gray("│") + (detailLines[i] || ""));
      }
    } else if (!wide && this.narrowView === "detail") {
      const detailLines = this.renderDetail(this.selectedSession(), width, bodyH, now);
      for (let i = 0; i < bodyH; i++) body.push(detailLines[i] || "");
    } else {
      for (let i = 0; i < bodyH; i++) body.push(listLines[i] || "");
    }

    return [...header, ...body, ...footer];
  }

  renderHeader(now) {
    const width = this.width;
    const counts = this.center.inboxCounts;
    const groupTitle = { project: "Project", status: "Status", date: "Date" }[this.groupMode];
    const left =
      "  " +
      BOLD +
      color.brightWhite(this.demo ? "Demo · Agent command center" : "Agent command center") +
      CLOSE_BOLD +
      "  " +
      DIM +
      "Group: " +
      groupTitle +
      "  " +
      CLOSE_DIM +
      "\x1b[36m" +
      "g" +
      "\x1b[39m";
    const hint = width >= 70 ? "tab ⇥ filter   ? help" : "? help";
    const title = twoSides(left, color.gray(hint), width);

    const tab = (key, label) => this.filter === key
      ? BOLD + UNDERLINE + color.brightWhite(label) + CLOSE_UNDERLINE + CLOSE_BOLD
      : color.gray(label);
    const parts = FILTERS.filter(({ key }) => key !== "archived")
      .map(({ key, label }) => tab(key, `${label} ${counts[key]}`));
    const archived = tab("archived", `Archived ${this.center.archivedCount}`);
    const tabs = twoSides(" " + parts.join(width < 70 ? " · " : "   "), archived, width);
    const rule = color.gray("─".repeat(width));
    return [title, tabs, rule];
  }

  renderList(rows, listW, bodyH, now) {
    const out = [];
    if (!rows.length) {
      const empty = this.emptyLines(listW).map((line) => fitToWidth(line, listW));
      const pad = Math.max(0, Math.floor((bodyH - empty.length) / 2));
      for (let i = 0; i < bodyH; i++) out.push(empty[i - pad] || " ".repeat(listW));
      return out;
    }

    const selectedRow = rows.findIndex((r) => r.kind === "session" && r.session.file === this.selectedFile);
    if (selectedRow >= 0) {
      if (selectedRow < this.listScroll) this.listScroll = selectedRow;
      if (selectedRow >= this.listScroll + bodyH) this.listScroll = selectedRow - bodyH + 1;
    }
    this.listScroll = Math.max(0, Math.min(this.listScroll, Math.max(0, rows.length - bodyH)));

    const slice = rows.slice(this.listScroll, this.listScroll + bodyH);
    for (const row of slice) {
      if (row.kind === "gap") out.push(" ".repeat(listW));
      else if (row.kind === "group") out.push(this.renderGroup(row.section, listW));
      else out.push(this.renderSessionRow(row.session, listW, now));
    }
    while (out.length < bodyH) out.push("");
    return out;
  }

  emptyLines(width) {
    if (!this.center.sessions.length) {
      return [
        "",
        "  " + color.brightWhite("No pi sessions found."),
        "",
        "  " + color.gray("Looked in " + inlineText(this.center.dirs.sessionDir)),
        "  " + color.gray("Check the Pi directory above, then press ") + color.cyan("r") + color.gray("."),
      ];
    }
    if (this.query.trim()) {
      return [
        "",
        "  " + color.brightWhite("No matches."),
        "",
        "  " + color.gray("Search: ") + color.cyan(inlineText(this.query.trim())),
        "  " + color.gray("esc to clear, tab to change filter"),
      ];
    }
    if (this.filter === "archived") {
      return ["", "  " + color.brightWhite("No archived sessions."), "  " + color.gray("Press A to return to the inbox.")];
    }
    if (this.center.inboxCounts.all === 0) {
      return ["", "  " + color.brightWhite("Inbox is empty."), "  " + color.gray("Press A to see archives.")];
    }
    const label = FILTERS.find((f) => f.key === this.filter)?.label || this.filter;
    return [
      "",
      "  " + color.brightWhite(`Nothing in ${label}.`),
      "",
      "  " + color.gray("tab switches filters, ") + color.cyan("/") + color.gray(" searches."),
    ];
  }

  renderGroup(section, width) {
    const count = String(section.sessions.length);
    let title;
    if (section.key === "pinned") {
      title = " " + BOLD + color.yellow("Pinned") + CLOSE_BOLD;
    } else if (section.tone === "needs" || section.tone === "working" || section.tone === "ready" || section.tone === "inactive") {
      title = " " + color[section.tone === "needs" ? "yellow" : section.tone === "working" ? "cyan" : section.tone === "ready" ? "green" : "gray"](section.title);
    } else {
      title = " " + color.blue(truncateToWidth(inlineText(section.title), Math.max(8, width - 8)));
    }
    return twoSides(title, color.gray(count), width);
  }

  renderSessionRow(session, width, now) {
    const selected = session.file === this.selectedFile;
    const showStatus = width >= 50;
    const statusW = showStatus ? 9 : 0;
    const time = agoLabel(session.updatedAt, now);
    const timeW = Math.max(3, visibleWidth(time));
    const titleW = Math.max(6, width - 6 - statusW - timeW);
    const label = session.paseo ? " [Paseo]" : "";
    const title = truncateToWidth(oneLine(session.name || session.title, 400), titleW - visibleWidth(label)) + label;

    const base = selected ? SEL_BG + SEL_FG : "";
    const muted = selected ? SEL_MUTED : "";
    const status = session.status || "inactive";
    const openIdle = Boolean(session.live && session.live.state === "idle");
    const code = openIdle ? (selected ? 96 : 36) : selected ? STATUS_SEL_CODE[status] : STATUS_CODE[status];
    const restore = selected ? SEL_FG : "\x1b[39m";

    let row = base;
    row += selected ? "\x1b[97m" : "\x1b[90m";
    row += selected ? "›" : " ";
    row += restore + " ";
    row += `\x1b[${code}m` + (openIdle ? "○" : statusDot(status)) + restore + " ";
    row += (selected ? BOLD : "") + fitToWidth(title, titleW) + (selected ? CLOSE_BOLD : "");
    if (showStatus) {
      row += restore + " ";
      row += `\x1b[${code}m` + padToWidth(STATUS_LABEL[status], statusW) + restore;
    }
    row += restore + " ";
    row += muted + padStartAnsi(time, timeW) + (selected ? "" : "\x1b[39m");
    row = padToWidth(truncateToWidth(row, width), width);
    if (selected) row += RESET;
    return row;
  }

  renderDetail(session, width, bodyH, now) {
    if (!session) {
      const lines = [
        "",
        "  " + color.gray("Select a session to see its details."),
      ];
      return this.padLines(lines, width, bodyH);
    }

    const w = Math.max(10, width - 2);
    const pad = " ";
    const lines = [];
    const title = oneLine(session.name || session.title || "Untitled session", 180);
    const titleLines = wrapRuns([{ text: title, sgr: BOLD + "\x1b[35m" }], w - 1, {
      firstPrefix: pad,
      restPrefix: pad,
    });
    if (titleLines.length > 2) {
      titleLines.length = 2;
      titleLines[1] = truncateToWidth(titleLines[1], w - 2);
    }
    lines.push(...titleLines);

    const status = session.status || "inactive";
    const code = session.live?.state === "idle" ? 36 : STATUS_CODE[status];
    let statusLine = pad + `\x1b[${code}m●\x1b[39m ` + color[status === "needs" ? "yellow" : status === "working" ? "cyan" : status === "ready" ? "green" : "gray"](STATUS_LABEL[status] || status);
    if (session.statusReason) statusLine += color.gray(" · " + inlineText(session.statusReason));
    else if (session.live) {
      const live = session.live;
      if (live.state === "waiting") {
        const promptTitle = inlineText(live.prompt?.title || "");
        const promptKind = inlineText(live.prompt?.kind || "");
        statusLine += color.gray(" · waiting" + (promptTitle ? `: ${promptTitle}` : promptKind ? ` for ${promptKind}` : ""));
      } else if (live.state === "working") {
        statusLine += color.gray(" · running" + (live.tool ? ` ${inlineText(live.tool)}` : ""));
      } else {
        statusLine += color.gray(" · open");
      }
      statusLine += color.gray(` · PID ${Number(live.pid) || "?"}`);
    }
    lines.push(truncateToWidth(statusLine, w));
    if (session.archivedLocally) lines.push(pad + color.yellow("Archived here · a to restore"));
    if (session.pinned) lines.push(pad + color.yellow("pinned") + (session.truncated ? color.gray(" · large file") : ""));
    if (session.previewIncomplete) {
      lines.push(pad + color.yellow("partial scan · active branch/preview may be incomplete"));
    }
    lines.push("");

    const meta = (label, value) => {
      if (!value) return;
      // model/thinking/branch come from session JSONL, so strip control
      // sequences before they reach wrapText or the frame.
      value = inlineText(value);
      if (!value) return;
      const prefix = pad + color.gray(padToWidth(label, 9) + " ");
      const wrapped = wrapText(value, w, {
        firstPrefix: prefix,
        restPrefix: pad + " ".repeat(10),
      });
      lines.push(...wrapped);
    };

    meta("Model", session.model || "—");
    meta("Thinking", session.thinking || "—");
    meta("Project", shortenHome(session.cwd, this.home));
    if (session.paseo) {
      const owner = session.paseo.ambiguous ? "Multiple Paseo tasks"
        : session.paseo.archived ? "Restore in Paseo" : "Paseo · P to open";
      meta("Managed", owner);
    }
    if (session.branch) meta("Branch", session.branch);
    meta(
      "Tokens",
      `${formatTokens(session.tokensIn)} in · ${formatTokens(session.tokensOut)} out${session.tokensPartial ? " · parsed" : ""}`,
    );
    const replyAt = Number(session.lastAssistantAt) || 0;
    const allLabel = session.countsPartial ? "parsed" : "all";
    const activeCount = session.activeMessageCount;
    const counts = [`${session.messageCount} msgs (${allLabel})`];
    if (activeCount === null) counts.push("active count unavailable");
    else if (Number.isInteger(activeCount) && activeCount !== session.messageCount) counts.push(`${activeCount} active`);
    meta(
      "Updated",
      `${formatAgo(session.updatedAt, now)}${agoLabel(session.updatedAt, now) === "now" ? "" : " ago"} · ${formatDateTime(session.updatedAt)} · ${counts.join(" · ")}`,
    );
    if (replyAt) {
      meta(
        "Last reply",
        `${formatAgo(replyAt, now)}${agoLabel(replyAt, now) === "now" ? "" : " ago"} · ${formatDateTime(replyAt)}`,
      );
    }

    lines.push("");
    lines.push(pad + color.gray("─".repeat(Math.max(4, w - 2))));

    const label = session.lastAssistant ? "Last message" : "Last prompt";
    lines.push(pad + BOLD + color.brightWhite(label) + CLOSE_BOLD);

    const message = session.lastAssistant || session.lastUser;
    let msgLines = [];
    if (message) {
      msgLines = renderMarkdown(message, w - 1).map((l) => pad + l);
    } else {
      msgLines = [pad + color.gray(session.previewIncomplete ? "(preview unavailable)" : "(no messages yet)")];
    }
    lines.push(...msgLines);

    const total = lines.length;
    const scrollable = total > bodyH;
    const avail = scrollable ? Math.max(1, bodyH - 1) : bodyH;
    this.detailMaxScroll = Math.max(0, total - avail);
    this.detailScroll = Math.max(0, Math.min(this.detailScroll, this.detailMaxScroll));
    const start = this.detailScroll;
    const slice = lines.slice(start, start + avail).map((l) => fitToWidth(l, width));
    while (slice.length < bodyH) {
      if (scrollable && slice.length === avail) {
        slice.push(
          fitToWidth(
            " " + color.gray(`↕ ${start + 1}–${start + avail}/${total}   [ ] scroll`),
            width,
          ),
        );
      } else {
        slice.push(" ".repeat(width));
      }
    }
    return slice.slice(0, bodyH);
  }

  padLines(lines, width, height) {
    const out = lines.map((l) => truncateToWidth(l, width));
    while (out.length < height) out.push("");
    return out.slice(0, height);
  }

  renderFooter(now) {
    const width = this.width;
    if (this.paseoImport) {
      const cwd = inlineText(shortenHome(this.paseoImport.cwd, this.home));
      return [
        truncateToWidth(color.yellow(" Import into Paseo?"), width),
        truncateToWidth(color.gray(` ${cwd}`), width),
        truncateToWidth(color.yellow(" y import + open   Esc cancel"), width),
      ];
    }
    let keys;
    if (this.search) {
      const matches = this.visibleSessions.length;
      const cursor = "\x1b[36m▏\x1b[39m";
      const tail = `  ${matches} match${matches === 1 ? "" : "es"} · enter keep · esc clear`;
      const room = Math.max(8, width - 12 - visibleWidth(tail));
      const shownQuery = truncateToWidth(inlineText(this.query), room);
      keys =
        " " +
        color.cyan("Search") +
        "  " +
        color.brightWhite(shownQuery) +
        cursor +
        color.gray(tail);
    } else {
      const session = this.selectedSession();
      const hints = session ? ["↵ preview"] : [];
      if (this.filter === "archived") {
        if (session?.archivedLocally) hints.push("a restore");
        else if (session?.paseo?.archived) hints.push("restore in Paseo");
        hints.push("A inbox");
      } else if (session) {
        if (this.demo) {
          if (!session.live && session.status !== "working") hints.push("a archive");
        } else if (session.paseo?.ambiguous) hints.push("choose in Paseo");
        else if (session.paseo) hints.push("P open Paseo");
        else if (session.live) hints.push("Pi already open");
        else {
          hints.push(width < 60 ? "P import" : "P import to Paseo", "o resume Pi");
          if (session.status !== "working") hints.push("a archive");
        }
      }
      if (this.filter !== "archived") hints.push("A archives");
      hints.push("/ search", "Tab filter", "p pin", "q quit");
      const help = "? keys";
      const visible = [];
      let used = visibleWidth(help) + 2;
      for (const hint of hints) {
        const size = visibleWidth(hint) + (visible.length ? 2 : 0);
        if (used + size > width) continue;
        visible.push(hint);
        used += size;
      }
      keys = twoSides(color.gray(" " + visible.join("  ")), color.cyan(help), width);
    }

    let message = "";
    if (this.message && now - this.message.at < 8000) {
      const tone = this.message.tone || "info";
      const fn = { good: color.green, warn: color.yellow, bad: color.red, info: color.cyan }[tone] || color.cyan;
      message = " " + fn(inlineText(this.message.text));
    } else if (this.search) {
      message = "";
    }

    const archived = this.filter === "archived";
    const total = archived ? this.center.archivedCount : this.center.inboxCounts.all;
    const countLabel = archived ? `${total} archived` : `${total} sessions · ${this.center.inboxLiveCount} live`;
    const meta = color.gray(
      ` ${this.piVersion ? `pi ${inlineText(this.piVersion)} · ` : ""}${countLabel}` +
        (!archived && this.center.liveStatusMissing ? " · no live status" : "") +
        (this.visibleSessions.length !== total ? ` · ${this.visibleSessions.length} shown` : ""),
    );
    const line1 = truncateToWidth(keys, width);
    if (this.message?.sticky) {
      const lines = wrapText(this.message.text, width, { firstPrefix: " ", restPrefix: " " });
      const limit = Math.max(1, Math.min(4, this.height - 6));
      if (lines.length > limit) lines.splice(limit - 1, Infinity, " Widen terminal to read the full error.");
      return [
        line1,
        ...lines.map((line) => truncateToWidth(color.yellow(line), width)),
        twoSides(color.gray(" Esc dismiss"), meta, width),
      ];
    }
    const line2 = message && visibleWidth(message) + visibleWidth(meta) + 1 > width
      ? fitToWidth(message, width)
      : twoSides(message, meta, width);
    return [line1, line2];
  }

  renderHelp() {
    const width = this.width;
    const height = this.height;
    const rows = [
      ["Enter", "Preview in the center."],
      ...(this.demo ? [] : [
        ["o", "Resume a Pi session in this terminal. Exit Pi to return."],
        ["P", "Open a linked task in Paseo Desktop. For an independent Pi session, press y to import and open, or Esc to cancel."],
      ]),
      ["↑ ↓ / j k", "Move the selection."],
      ["/", "Search titles, projects and messages. Enter keeps the query. Esc cancels or clears it."],
      ["Tab / ⇧Tab", "Next or previous view."],
      ["a / A", "Use a to archive or restore an independent Pi session. Use A to switch between the inbox and archives."],
      ["p", "Pin or unpin the selected session."],
      ...(this.demo ? [] : [["n", "Start a new Pi session in the selected project."]]),
      ["g", "Group by project, status or date."],
      ["[ ] / { }", "Scroll the preview by lines or pages."],
      ["v / Esc", "Toggle preview. Esc returns to the list on a narrow terminal."],
      ["r", "Rescan now."],
      ["q / Ctrl+C", "Quit the center."],
      ["pi-center -h", "Show CLI flags. Use -v for the version."],
    ];
    const lines = rows.flatMap(([key, description]) => wrapText(description, Math.min(width, 90), {
      firstPrefix: " " + color.cyan(padToWidth(key, 13)) + " ",
      restPrefix: " ".repeat(15),
    }));
    const bodyH = Math.max(1, height - 3);
    this.helpMaxScroll = Math.max(0, lines.length - bodyH);
    this.helpScroll = Math.max(0, Math.min(this.helpScroll, this.helpMaxScroll));
    const body = lines.slice(this.helpScroll, this.helpScroll + bodyH);
    while (body.length < bodyH) body.push("");
    return [
      "  " + BOLD + color.brightWhite(this.demo ? "Demo · Keyboard shortcuts" : "Keyboard shortcuts") + CLOSE_BOLD,
      color.gray("─".repeat(width)),
      ...body,
      " " + color.gray(this.helpMaxScroll ? "↑ ↓ scroll   Esc back" : "Esc back"),
    ]
      .slice(0, height)
      .map((line) => fitToWidth(line, width));
  }

  // ---- keyboard -------------------------------------------------------

  /** Returns an action object or null. */
  handleKey(key) {
    if (this.paseoImport) {
      if (key.name === "ctrl+c") return { type: "quit" };
      if (key.name === "char" && key.ch === "y") {
        const session = this.paseoImport;
        this.paseoImport = null;
        return { type: "paseo", session, confirmed: true };
      }
      if (key.name === "escape" || (key.name === "char" && key.ch === "n")) {
        this.paseoImport = null;
        this.notify("Import cancelled.");
      }
      return null;
    }
    if (key.name === "paste") {
      // Pasted text must never trigger q/j/k/etc. In search mode it is text;
      // in the normal view it is intentionally ignored.
      if (this.search) {
        const text = inlineText(key.text || "");
        if (text) {
          this.query += text;
          this.detailScroll = 0;
          this.buildRows();
        }
      }
      return null;
    }

    if (this.help) {
      if (key.name === "ctrl+c") return { type: "quit" };
      if (key.name === "escape" || (key.name === "char" && ["?", "q"].includes(key.ch))) this.help = false;
      else if (key.name === "down" || key.ch === "j") this.helpScroll += 1;
      else if (key.name === "up" || key.ch === "k") this.helpScroll -= 1;
      else if (key.name === "pagedown") this.helpScroll += Math.max(1, this.height - 4);
      else if (key.name === "pageup") this.helpScroll -= Math.max(1, this.height - 4);
      else if (key.name === "home") this.helpScroll = 0;
      else if (key.name === "end") this.helpScroll = this.helpMaxScroll;
      return null;
    }

    if (this.search) {
      if (key.name === "ctrl+c") return { type: "quit" };
      if (key.name === "escape") {
        this.leaveSearch(false);
        return null;
      }
      if (key.name === "enter") {
        this.leaveSearch(true);
        return null;
      }
      if (key.name === "backspace") {
        const chars = [...this.query];
        chars.pop();
        this.query = chars.join("");
        this.detailScroll = 0;
        this.buildRows();
        return null;
      }
      if (key.name === "ctrl+u") {
        this.query = "";
        this.detailScroll = 0;
        this.buildRows();
        return null;
      }
      if (key.name === "up") {
        this.moveSelection(-1);
        return null;
      }
      if (key.name === "down") {
        this.moveSelection(1);
        return null;
      }
      if (key.name === "pageup") {
        this.moveSelection(-Math.max(3, this.bodyH - 2));
        return null;
      }
      if (key.name === "pagedown") {
        this.moveSelection(Math.max(3, this.bodyH - 2));
        return null;
      }
      if (key.name === "char" && key.ch && key.ch >= " ") {
        this.query += key.ch;
        this.detailScroll = 0;
        this.buildRows();
        return null;
      }
      return null;
    }

    switch (key.name) {
      case "up":
        this.moveSelection(-1);
        return null;
      case "down":
        this.moveSelection(1);
        return null;
      case "pageup":
        this.moveSelection(-Math.max(3, this.bodyH - 2));
        return null;
      case "pagedown":
        this.moveSelection(Math.max(3, this.bodyH - 2));
        return null;
      case "home":
        this.moveToEdge(false);
        return null;
      case "end":
        this.moveToEdge(true);
        return null;
      case "tab":
        this.cycleFilter(1);
        return null;
      case "shift+tab":
        this.cycleFilter(-1);
        return null;
      case "enter":
        if (this.selectedSession()) {
          this.showDetail = true;
          this.narrowView = "detail";
          this.detailScroll = 0;
        }
        return null;
      case "escape":
        if (this.message?.sticky) {
          this.message = null;
          return null;
        }
        // In narrow detail view, one Escape returns to the list and keeps the
        // committed search query. Clearing the query is only for the list.
        if (this.width < 92 && this.narrowView === "detail") {
          this.narrowView = "list";
        } else if (this.query) {
          this.query = "";
          this.buildRows();
        }
        return null;
      case "char":
        return this.handleChar(key.ch);
      case "ctrl+c":
        return { type: "quit" };
      case "ctrl+l":
        return { type: "redraw" };
      default:
        return null;
    }
  }

  handleChar(ch) {
    switch (ch) {
      case "q":
        return { type: "quit" };
      case "j":
        this.moveSelection(1);
        return null;
      case "k":
        this.moveSelection(-1);
        return null;
      case "g":
        this.cycleGroup();
        return null;
      case "G":
        this.moveToEdge(true);
        return null;
      case "/":
        this.enterSearch();
        return null;
      case "A":
        this.setFilter(this.filter === "archived" ? this.inboxFilter : "archived");
        return null;
      case "a": {
        const session = this.selectedSession();
        return session ? { type: "archive", session, archived: !session.archived } : null;
      }
      case "p": {
        const session = this.selectedSession();
        if (session) {
          const pinned = this.center.togglePin(session);
          session.pinned = pinned;
          this.notify(`${pinned ? "Pinned" : "Unpinned"} · ${oneLine(session.title, 60)}`, pinned ? "good" : "info");
          this.buildRows();
        }
        return null;
      }
      case "r":
        return { type: "refresh" };
      case "v":
        this.toggleDetail();
        return null;
      case "[":
        this.scrollDetail(-4);
        return null;
      case "]":
        this.scrollDetail(4);
        return null;
      case "{":
        this.scrollDetail(-Math.max(3, this.bodyH - 2));
        return null;
      case "}":
        this.scrollDetail(Math.max(3, this.bodyH - 2));
        return null;
      case "o":
      case "P": {
        const session = this.selectedSession();
        return session ? { type: ch === "P" ? "paseo" : "open", session } : null;
      }
      case "n": {
        const session = this.selectedSession();
        return { type: "new", cwd: session?.cwd || process.cwd() };
      }
      case "?":
        this.help = true;
        this.helpScroll = 0;
        return null;
      default:
        return null;
    }
  }
}

export { FILTERS as FILTER_DEFS };
