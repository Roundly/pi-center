// Terminal text utilities: ANSI-aware width, wrapping, truncation and styles.
// No dependencies. Width handling covers CJK, emoji, combining marks and ANSI SGR.

const ANSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c)/g;

export const ESC = "\x1b[";
export const RESET = "\x1b[0m";

/** true when stdout should not receive color codes */
export function colorEnabled(stream = process.stdout) {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR === "0") return false;
  if (process.env.TERM === "dumb") return false;
  return Boolean(stream?.isTTY) || process.env.FORCE_COLOR === "1";
}

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "");
}

function isAsciiPlain(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7e || c === 0x1b || c === 0x09) return false;
  }
  return true;
}

function isWide(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1faff) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isZeroWidth(cp) {
  return (
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfe0e ||
    cp === 0xfe0f ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  );
}

export function charWidth(cp) {
  if (cp === 0) return 0;
  if (isZeroWidth(cp)) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isWide(cp)) return 2;
  return 1;
}

export function visibleWidth(text) {
  const s = String(text ?? "");
  if (isAsciiPlain(s)) return s.length;
  const plain = s.replace(ANSI_RE, "");
  let width = 0;
  for (const ch of plain) {
    if (ch === "\t") width += 4;
    else width += charWidth(ch.codePointAt(0));
  }
  return width;
}

function tokenizeAnsi(text) {
  const tokens = [];
  let last = 0;
  const s = String(text ?? "");
  ANSI_RE.lastIndex = 0;
  let m;
  while ((m = ANSI_RE.exec(s))) {
    if (m.index > last) tokens.push({ text: s.slice(last, m.index), ansi: false });
    tokens.push({ text: m[0], ansi: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) tokens.push({ text: s.slice(last), ansi: false });
  return tokens;
}

/** Truncate to a visible width, preserving ANSI codes and appending an ellipsis. */
export function truncateToWidth(text, width, ellipsis = "…") {
  const limit = Math.max(0, width);
  if (limit === 0) return "";
  if (visibleWidth(text) <= limit) return String(text);
  const ellW = visibleWidth(ellipsis);
  const target = Math.max(0, limit - ellW);
  let out = "";
  let used = 0;
  let cut = false;
  for (const tok of tokenizeAnsi(text)) {
    if (tok.ansi) {
      out += tok.text;
      continue;
    }
    for (const ch of tok.text) {
      const w = ch === "\t" ? 4 : charWidth(ch.codePointAt(0));
      if (used + w > target) {
        cut = true;
        break;
      }
      out += ch;
      used += w;
    }
    if (cut) break;
  }
  return out + ellipsis;
}

export function padToWidth(text, width) {
  const w = visibleWidth(text);
  if (w >= width) return text;
  return text + " ".repeat(width - w);
}

export function fitToWidth(text, width) {
  return padToWidth(truncateToWidth(text, width), width);
}

/** Runs are [{ text, sgr }] where sgr is an opening SGR sequence (or ""). */
export function runsFromText(text, sgr = "") {
  return [{ text: String(text ?? ""), sgr }];
}

function runsToChars(runs) {
  const chars = [];
  for (const run of runs) {
    const sgr = run.sgr || "";
    for (const ch of String(run.text ?? "")) {
      chars.push({ ch, sgr, w: ch === "\t" ? 4 : charWidth(ch.codePointAt(0)) });
    }
  }
  return chars;
}

function lineFromChars(chars) {
  let out = "";
  let lastSgr = null;
  for (const c of chars) {
    if (c.sgr !== lastSgr) {
      out += RESET + c.sgr;
      lastSgr = c.sgr;
    }
    out += c.ch === "\t" ? "    " : c.ch;
  }
  return out + RESET;
}

/**
 * Wrap styled runs to a width, breaking at spaces when possible.
 * Prefixes are counted toward the width; the rest prefix applies to following lines.
 */
export function wrapRuns(runs, width, { firstPrefix = "", restPrefix = "", trim = true } = {}) {
  const maxWidth = Math.max(1, width);
  const chars = runsToChars(runs);
  const lines = [];
  let current = [];
  let used = 0;
  let lastSpace = -1;
  let prefix = firstPrefix;
  let avail = Math.max(1, maxWidth - visibleWidth(firstPrefix));
  let pendingSpace = false;

  const emit = () => {
    let line = current;
    if (trim) {
      while (line.length && /\s/u.test(line[line.length - 1].ch)) line = line.slice(0, -1);
    }
    lines.push(prefix + lineFromChars(line));
    current = [];
    used = 0;
    lastSpace = -1;
    prefix = restPrefix;
    avail = Math.max(1, maxWidth - visibleWidth(restPrefix));
    pendingSpace = false;
  };

  const add = (c) => {
    if (c.ch === "\n") {
      emit();
      return;
    }
    if (c.ch === " ") {
      if (current.length === 0) return; // no leading space
      pendingSpace = true;
      lastSpace = current.length;
      current.push({ ...c, ch: " " });
      used += 1;
      return;
    }
    // Collapse a pending run of spaces to one when a word follows.
    if (used + c.w > avail && current.length > 0) {
      if (lastSpace >= 0 && lastSpace > 0) {
        const right = current.slice(lastSpace + 1);
        const left = current.slice(0, lastSpace);
        current = left;
        emit();
        for (const rc of right) {
          if (used + rc.w > avail && current.length > 0) emit();
          current.push(rc);
          used += rc.w;
        }
      } else {
        emit();
      }
    }
    if (used + c.w > avail && current.length > 0) emit();
    current.push(c);
    used += c.w;
    pendingSpace = false;
  };

  for (const c of chars) add(c);
  if (current.length > 0 || lines.length === 0) emit();
  return lines;
}

export function wrapText(text, width, opts = {}) {
  return wrapRuns(runsFromText(cleanText(text)), width, opts);
}

/** Replace tabs/control chars and normalize newlines. */
export function cleanText(text) {
  return String(text ?? "")
    .replace(ANSI_RE, "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
}

/** One-line summary for titles. Removes common markdown syntax. */
export function oneLine(text, max = 160) {
  let s = cleanText(text)
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[^\n]*\n?/g, " "))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-+*]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + "…";
  return s;
}

export function formatTokens(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1000) return String(Math.round(v));
  if (v < 10000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  if (v < 1_000_000) return Math.round(v / 1000) + "K";
  if (v < 10_000_000) return (v / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  return Math.round(v / 1_000_000) + "M";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatAgo(ts, now = Date.now()) {
  const diff = now - ts;
  if (!Number.isFinite(diff)) return "—";
  if (diff < 0) return "now";
  if (diff < MINUTE) return "now";
  if (diff < HOUR) return Math.max(1, Math.floor(diff / MINUTE)) + "m";
  if (diff < DAY) return Math.floor(diff / HOUR) + "h";
  if (diff < 7 * DAY) return Math.floor(diff / DAY) + "d";
  if (diff < 30 * DAY) return Math.floor(diff / (7 * DAY)) + "w";
  if (diff < 365 * DAY) return Math.floor(diff / (30 * DAY)) + "mo";
  return Math.floor(diff / (365 * DAY)) + "y";
}

export function formatDateTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameYear ? `${date} ${time}` : `${d.getFullYear()}-${date} ${time}`;
}

export function shortenHome(path, home = process.env.HOME || "") {
  if (!path) return "";
  const value = home && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path;
  return cleanText(value);
}

/** Style helpers. They close only what they open, so a row background survives. */
export const style = {
  bold: (s) => `\x1b[1m${s}\x1b[22m`,
  dim: (s) => `\x1b[2m${s}\x1b[22m`,
  italic: (s) => `\x1b[3m${s}\x1b[23m`,
  underline: (s) => `\x1b[4m${s}\x1b[24m`,
  strike: (s) => `\x1b[9m${s}\x1b[29m`,
  fg: (n) => `\x1b[${n}m`,
  bgRgb: (r, g, b) => `\x1b[48;2;${r};${g};${b}m`,
  fgRgb: (r, g, b) => `\x1b[38;2;${r};${g};${b}m`,
  reset: RESET,
};

export const color = {
  red: (s) => `\x1b[31m${s}\x1b[39m`,
  green: (s) => `\x1b[32m${s}\x1b[39m`,
  yellow: (s) => `\x1b[33m${s}\x1b[39m`,
  blue: (s) => `\x1b[34m${s}\x1b[39m`,
  magenta: (s) => `\x1b[35m${s}\x1b[39m`,
  cyan: (s) => `\x1b[36m${s}\x1b[39m`,
  white: (s) => `\x1b[37m${s}\x1b[39m`,
  gray: (s) => `\x1b[90m${s}\x1b[39m`,
  brightWhite: (s) => `\x1b[97m${s}\x1b[39m`,
};
