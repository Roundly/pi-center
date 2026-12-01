// Minimal full-screen terminal driver for the center: alternate screen, raw
// input, synchronized frame updates and a small key-sequence parser.

import fs from "node:fs";
import { colorEnabled, stripAnsi, truncateToWidth } from "./text.js";

const ENTER_ALT = "\x1b[?1049h";
const LEAVE_ALT = "\x1b[?1049l";
const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const CLEAR = "\x1b[2J\x1b[H";
const BRACKETED_PASTE_ON = "\x1b[?2004h";
const BRACKETED_PASTE_OFF = "\x1b[?2004l";
const SYNC_ON = "\x1b[?2026h";
const SYNC_OFF = "\x1b[?2026l";

const CSI_KEYS = {
  "A": "up",
  "B": "down",
  "C": "right",
  "D": "left",
  "H": "home",
  "F": "end",
  "Z": "shift+tab",
  "1~": "home",
  "2~": "insert",
  "3~": "delete",
  "4~": "end",
  "5~": "pageup",
  "6~": "pagedown",
  "7~": "home",
  "8~": "end",
};

function keyNameForCsi(body) {
  if (!body) return null;
  if (CSI_KEYS[body]) return CSI_KEYS[body];
  // Modified arrows: 1;5A, 1;2B, ...
  const m = /^(?:1;)?[0-9]+(?:;[0-9]+)?([A-H~])$/.exec(body);
  if (m) {
    const base = body.endsWith("~") ? body.replace(/^.*;/, "") : m[1];
    if (CSI_KEYS[base]) return CSI_KEYS[base];
  }
  if (body.endsWith("~")) {
    const base = body.replace(/^[0-9;]*/, "");
    if (CSI_KEYS[base]) return CSI_KEYS[base];
  }
  return null;
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

function partialPrefix(prefix, value) {
  return value.length > 0 && value.length < prefix.length && prefix.startsWith(value);
}

/**
 * Stateful terminal input parser. It keeps incomplete CSI/SS3 sequences and
 * bracketed-paste delimiters across data chunks. A lone ESC is held briefly
 * and released by flush(), so it remains usable as a key without turning a
 * split arrow into Escape + "[".
 *
 * Bracketed paste is emitted as one { name: "paste", text } event; command keys
 * inside a paste are never interpreted as keys.
 */
export class InputParser {
  constructor() {
    this.buffer = "";
    this.pasteBuffer = null;
  }

  get pending() {
    // A paste can arrive slowly; do not flush it on the ESC timer.
    return this.pasteBuffer === null && this.buffer.length > 0;
  }

  feed(data) {
    this.buffer += String(data ?? "");
    const events = [];
    this.parse(events, false);
    return events;
  }

  flush() {
    const events = [];
    if (this.pasteBuffer !== null) {
      // An unterminated paste (for example a terminal that died mid-paste) is
      // still delivered as text, never as command keys.
      this.pasteBuffer += this.buffer;
      this.buffer = "";
      if (this.pasteBuffer) events.push({ name: "paste", text: this.pasteBuffer });
      this.pasteBuffer = null;
      return events;
    }
    this.parse(events, true);
    return events;
  }

  parse(events, final) {
    while (this.buffer.length) {
      if (this.pasteBuffer !== null) {
        const end = this.buffer.indexOf(PASTE_END);
        if (end >= 0) {
          this.pasteBuffer += this.buffer.slice(0, end);
          this.buffer = this.buffer.slice(end + PASTE_END.length);
          events.push({ name: "paste", text: this.pasteBuffer });
          this.pasteBuffer = null;
          continue;
        }
        // Keep a possible split delimiter at the front of the buffer.
        const keep = Math.min(PASTE_END.length - 1, this.buffer.length);
        this.pasteBuffer += this.buffer.slice(0, this.buffer.length - keep);
        this.buffer = this.buffer.slice(this.buffer.length - keep);
        return;
      }

      if (this.buffer.startsWith(PASTE_START)) {
        this.buffer = this.buffer.slice(PASTE_START.length);
        this.pasteBuffer = "";
        continue;
      }
      if (partialPrefix(PASTE_START, this.buffer)) {
        if (!final) return;
        // Not actually a paste start; fall through to normal Escape handling.
      }

      const ch = this.buffer[0];
      if (ch === "\x1b") {
        if (this.buffer.length === 1) {
          if (!final) return;
          events.push({ name: "escape" });
          this.buffer = "";
          return;
        }
        if (this.buffer[1] === "[") {
          let j = 2;
          while (j < this.buffer.length) {
            const code = this.buffer.charCodeAt(j);
            if (code >= 0x40 && code <= 0x7e) break;
            j++;
          }
          if (j >= this.buffer.length) {
            if (!final) return;
            // A lone ESC followed by a separate "[" should remain Escape; the
            // "[" is ordinary text from the user's point of view.
            events.push({ name: "escape" });
            this.buffer = this.buffer.slice(1);
            continue;
          }
          const body = this.buffer.slice(2, j);
          const finalByte = this.buffer[j];
          const name = keyNameForCsi(body + finalByte);
          if (name) events.push({ name });
          else if (body.startsWith("<") || body.startsWith("M")) {
            // mouse report: ignore
          } else if (finalByte === "u" && /^[0-9;:]+$/.test(body)) {
            const cp = Number(body.split(";")[0].split(":")[0]);
            if (Number.isFinite(cp) && cp >= 32 && cp !== 127) {
              try {
                events.push({ name: "char", ch: String.fromCodePoint(cp) });
              } catch {
                // ignore
              }
            }
          }
          this.buffer = this.buffer.slice(j + 1);
          continue;
        }
        if (this.buffer[1] === "O") {
          if (this.buffer.length < 3) {
            if (!final) return;
            events.push({ name: "escape" });
            this.buffer = this.buffer.slice(1);
            continue;
          }
          const name = CSI_KEYS[this.buffer[2]];
          if (name) events.push({ name });
          this.buffer = this.buffer.slice(3);
          continue;
        }
        // Alt+printable: treat as Escape and consume the paired character, so
        // Alt+q cannot trigger the q command.
        const next = this.buffer[1];
        if (next >= " " && next !== "\x7f") {
          events.push({ name: "escape" });
          this.buffer = this.buffer.slice(2);
          continue;
        }
        events.push({ name: "escape" });
        this.buffer = this.buffer.slice(1);
        continue;
      }

      if (ch === "\r" || ch === "\n") {
        events.push({ name: "enter" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\t") {
        events.push({ name: "tab" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\x7f" || ch === "\x08") {
        events.push({ name: "backspace" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\x03") {
        events.push({ name: "ctrl+c" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\x0c") {
        events.push({ name: "ctrl+l" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\x15") {
        events.push({ name: "ctrl+u" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch === "\x04") {
        events.push({ name: "ctrl+d" });
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (ch < " ") {
        this.buffer = this.buffer.slice(1);
        continue;
      }

      const cp = this.buffer.codePointAt(0);
      const char = String.fromCodePoint(cp);
      events.push({ name: "char", ch: char });
      this.buffer = this.buffer.slice(char.length);
    }
  }
}

/** Parse one complete chunk. Split chunks should use InputParser + flush(). */
export function parseInput(data) {
  const parser = new InputParser();
  const events = parser.feed(data);
  events.push(...parser.flush());
  return events;
}

export class Terminal {
  constructor({ onInput, onResize, title = "Agent command center" } = {}) {
    this.onInput = onInput;
    this.onResize = onResize;
    this.title = title;
    this.started = false;
    this.suspended = false;
    this.rawWasSet = false;
    this.dataHandler = null;
    this.resizeHandler = null;
    this.wroteFrame = false;
    this.useColor = colorEnabled();
    this.parser = new InputParser();
    this.escapeTimer = null;
  }

  get columns() {
    return process.stdout.columns || 100;
  }

  get rows() {
    return process.stdout.rows || 30;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.rawWasSet = Boolean(process.stdin.isRaw);
    process.stdin.setEncoding("utf8");
    process.stdin.setRawMode?.(true);
    process.stdin.resume();

    this.dataHandler = (data) => {
      if (this.suspended) return;
      this.dispatch(this.parser.feed(data));
      this.scheduleFlush();
    };
    process.stdin.on("data", this.dataHandler);
    if (process.stdout.isTTY) {
      this.resizeHandler = () => this.onResize?.();
      process.stdout.on("resize", this.resizeHandler);
    }

    this.writeSync(ENTER_ALT + BRACKETED_PASTE_ON + HIDE_CURSOR + CLEAR + this.titleSequence());
  }

  dispatch(keys) {
    for (const key of keys) this.onInput?.(key);
  }

  scheduleFlush() {
    if (this.escapeTimer) clearTimeout(this.escapeTimer);
    this.escapeTimer = null;
    if (!this.parser.pending) return;
    this.escapeTimer = setTimeout(() => {
      this.escapeTimer = null;
      if (!this.suspended) this.dispatch(this.parser.flush());
    }, 35);
    this.escapeTimer.unref?.();
  }

  suspend() {
    if (!this.started || this.suspended) return;
    this.suspended = true;
    if (this.escapeTimer) clearTimeout(this.escapeTimer);
    this.escapeTimer = null;
    this.parser = new InputParser();
    // Leave the alternate screen and give the terminal back to the child.
    this.writeSync(SYNC_OFF + RESET + LEAVE_ALT + BRACKETED_PASTE_OFF + SHOW_CURSOR + "\x1b[0m");
    try {
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
    } catch {
      // ignore
    }
  }

  resume() {
    if (!this.started) return;
    this.suspended = false;
    try {
      process.stdin.setRawMode?.(true);
      process.stdin.resume();
    } catch {
      // ignore
    }
    this.writeSync(ENTER_ALT + BRACKETED_PASTE_ON + CLEAR + HIDE_CURSOR + this.titleSequence());
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    if (this.escapeTimer) clearTimeout(this.escapeTimer);
    this.escapeTimer = null;
    this.parser = new InputParser();
    try {
      process.stdin.off("data", this.dataHandler);
      if (this.resizeHandler) process.stdout.off("resize", this.resizeHandler);
    } catch {
      // ignore
    }
    this.writeSync(SYNC_OFF + RESET + LEAVE_ALT + BRACKETED_PASTE_OFF + SHOW_CURSOR + "\x1b[0m" + "\x1b]2;\x07");
    try {
      process.stdin.setRawMode?.(this.rawWasSet);
      process.stdin.pause();
    } catch {
      // ignore
    }
  }

  titleSequence() {
    return `\x1b]2;${this.title}\x07`;
  }

  setTitle(title) {
    this.title = title;
    if (this.started && !this.suspended) this.write(this.titleSequence());
  }

  render(lines) {
    if (!this.started || this.suspended) return;
    const cols = Math.max(1, this.columns);
    const rows = Math.max(1, this.rows);
    const frame = [];
    for (let i = 0; i < rows; i++) {
      let line = lines[i] || "";
      line = truncateToWidth(line, cols);
      if (!this.useColor) line = stripAnsi(line);
      frame.push(line + RESET);
    }
    let out = SYNC_ON + "\x1b[H";
    for (let i = 0; i < frame.length; i++) {
      out += "\x1b[2K" + frame[i];
      if (i < frame.length - 1) out += "\r\n";
    }
    out += "\x1b[J" + SYNC_OFF;
    this.write(out);
    this.wroteFrame = true;
  }

  write(data) {
    try {
      process.stdout.write(data);
    } catch {
      // stdout closed
    }
  }

  // Critical screen-mode changes must reach the terminal before spawnSync or
  // process.exit; stdout.write can still be buffered on a PTY.
  writeSync(data) {
    try {
      fs.writeSync(process.stdout.fd ?? 1, data);
    } catch {
      this.write(data);
    }
  }
}

const RESET = "\x1b[0m";