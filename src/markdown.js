// Small markdown renderer tuned for the detail pane. It returns ANSI lines
// already clipped to the requested width. Supports headings, paragraphs,
// lists, task lists, quotes, fenced code, rules, tables and common inline
// formatting.

import { cleanText, color, style, wrapRuns, visibleWidth, truncateToWidth, padToWidth, oneLine } from "./text.js";

const SGR = {
  bold: "\x1b[1m",
  italic: "\x1b[3m",
  strike: "\x1b[9m",
  underline: "\x1b[4m",
  code: "\x1b[36m",
  link: "\x1b[34m\x1b[4m",
  heading: "\x1b[1m\x1b[35m",
  codeBlock: "\x1b[38;5;180m",
  quote: "\x1b[90m",
  rule: "\x1b[90m",
  bullet: "\x1b[36m",
  dim: "\x1b[2m",
};

const LINK_RE = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/;

/** Split inline markdown into styled runs. */
export function inlineRuns(text) {
  const runs = [];
  const flags = { bold: false, italic: false, strike: false, link: false };
  let buf = "";

  const sgr = () => {
    let out = "";
    if (flags.bold) out += SGR.bold;
    if (flags.italic) out += SGR.italic;
    if (flags.strike) out += SGR.strike;
    if (flags.link) out += SGR.link;
    return out;
  };
  const flush = () => {
    if (buf) {
      runs.push({ text: buf, sgr: sgr() });
      buf = "";
    }
  };
  const toggle = (key) => {
    flush();
    flags[key] = !flags[key];
  };
  const emit = (value, extra = "") => {
    flush();
    runs.push({ text: value, sgr: sgr() + extra });
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (ch === "\\" && i + 1 < text.length) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        const value = text.slice(i + 1, end).replace(/\s+/g, " ");
        emit(value, SGR.code);
        i = end + 1;
        continue;
      }
    }

    if ((ch === "*" && text[i + 1] === "*") || (ch === "_" && text[i + 1] === "_")) {
      toggle("bold");
      i += 2;
      continue;
    }
    if (ch === "~" && text[i + 1] === "~") {
      toggle("strike");
      i += 2;
      continue;
    }
    if (ch === "*" || ch === "_") {
      const before = text[i - 1] || " ";
      const after = text[i + 1] || " ";
      if (ch === "*" || (!/\w/u.test(before) && !/\w/u.test(after))) {
        toggle("italic");
        i += 1;
        continue;
      }
    }

    if (ch === "[") {
      const m = LINK_RE.exec(text.slice(i));
      if (m) {
        emit(m[1] || m[2], SGR.link);
        i += m[0].length;
        continue;
      }
    }

    if (ch === "<") {
      const m = /^<(https?:\/\/[^>\s]+)>/.exec(text.slice(i));
      if (m) {
        emit(m[1], SGR.link);
        i += m[0].length;
        continue;
      }
      const tag = /^<\/?[a-zA-Z][^>]*>/.exec(text.slice(i));
      if (tag) {
        i += tag[0].length;
        continue;
      }
    }

    buf += ch;
    i++;
  }
  flush();
  return runs;
}

function endsWithCjk(text) {
  const m = /([\u3400-\u9fff\u3040-\u30ff\uff00-\uffef])\s*$/u.exec(text);
  return Boolean(m);
}

function joinParagraph(lines) {
  let out = "";
  for (const line of lines) {
    const piece = line.trim();
    if (!piece) continue;
    if (!out) out = piece;
    else if (endsWithCjk(out) || /^[\u3400-\u9fff\u3040-\u30ff\uff00-\uffef]/u.test(piece)) out += piece;
    else out += " " + piece;
  }
  return out;
}

function renderTable(rows, width) {
  if (!rows.length) return [];
  const cellsAll = rows.map((r) => r.map((c) => oneLine(c, 120)));
  const header = cellsAll[0];
  const body = cellsAll.slice(1);
  const cols = Math.max(...cellsAll.map((r) => r.length));
  const widths = new Array(cols).fill(0);
  for (const row of cellsAll) {
    for (let c = 0; c < cols; c++) {
      widths[c] = Math.max(widths[c], visibleWidth(row[c] || ""));
    }
  }
  const gap = "  ";
  const total = () => widths.reduce((a, b) => a + b, 0) + gap.length * (cols - 1);
  while (total() > width && Math.max(...widths) > 6) {
    const idx = widths.indexOf(Math.max(...widths));
    widths[idx] -= 1;
  }
  const lineFor = (row, isHeader) => {
    const pieces = [];
    for (let c = 0; c < cols; c++) {
      let cell = row[c] || "";
      cell = truncateToWidth(cell, widths[c]);
      if (isHeader) cell = style.bold(cell);
      pieces.push(padToWidth(cell, widths[c]));
    }
    return truncateToWidth(pieces.join(gap), width);
  };
  const out = [lineFor(header, true)];
  out.push(color.gray(widths.map((w) => "─".repeat(w)).join(gap)));
  for (const row of body) out.push(lineFor(row, false));
  return out;
}

function isTableRow(line) {
  return /\|/.test(line) && !/^\s*\|?\s*:?-{3,}/.test(line);
}

function parseCells(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

/** Render markdown to clipped ANSI lines. */
export function renderMarkdown(text, width, { maxLines = 4000 } = {}) {
  const w = Math.max(8, width);
  const src = cleanText(text).split("\n");
  const out = [];
  let pendingBlank = false;

  const push = (lines) => {
    if (pendingBlank && out.length) out.push("");
    pendingBlank = false;
    for (const line of lines) out.push(line);
  };

  let i = 0;
  while (i < src.length && out.length < maxLines) {
    const line = src[i];
    const trimmed = line.trim();

    if (!trimmed) {
      pendingBlank = true;
      i++;
      continue;
    }

    // fenced code
    const fence = /^(```+|~~~+)(.*)$/.exec(trimmed);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2].trim();
      i++;
      const code = [];
      while (i < src.length && !src[i].trim().startsWith(marker)) {
        code.push(src[i]);
        i++;
      }
      if (i < src.length) i++;
      const lines = [];
      if (lang) lines.push(color.gray("  " + lang));
      if (!code.length) lines.push(color.gray("  (empty)"));
      for (const codeLine of code) {
        const body = "  " + codeLine;
        lines.push(
          truncateToWidth(visibleWidth(body) > w ? body + "…" : body, w).replace(/^(\s*)(.*)$/s, (m, pad, rest) =>
            pad + SGR.codeBlock + rest + "\x1b[39m",
          ),
        );
      }
      push(lines);
      pendingBlank = false;
      continue;
    }

    // heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const runs = inlineRuns(heading[2]);
      const lines = wrapRuns(
        runs.map((r) => ({ ...r, sgr: (level <= 2 ? SGR.heading : SGR.bold) + r.sgr })),
        w,
      );
      if (out.length) out.push("");
      pendingBlank = false;
      out.push(...lines);
      i++;
      continue;
    }

    // horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      push([color.gray("─".repeat(w))]);
      i++;
      continue;
    }

    // blockquote
    if (/^>\s?/.test(trimmed)) {
      const quote = [];
      while (i < src.length && /^>\s?/.test(src[i].trim())) {
        quote.push(src[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      push(wrapRuns(inlineRuns(joinParagraph(quote)), w, { firstPrefix: color.gray("│ "), restPrefix: color.gray("│ ") }));
      continue;
    }

    // table
    if (isTableRow(line) && i + 1 < src.length && /^\s*\|?\s*:?-{3,}/.test(src[i + 1])) {
      const rows = [parseCells(line)];
      i += 2;
      while (i < src.length && isTableRow(src[i])) {
        rows.push(parseCells(src[i]));
        i++;
      }
      push(renderTable(rows, w));
      continue;
    }

    // list item
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const indent = Math.min(6, Math.floor(item[1].replace(/\t/g, "  ").length / 2));
      let marker = item[2];
      let body = item[3];
      let task = "";
      const check = /^\[([ xX])\]\s+(.*)$/.exec(body);
      if (check) {
        task = check[1].toLowerCase() === "x" ? "☑" : "☐";
        body = check[2];
      }
      if (/^[-*+]$/.test(marker)) marker = task || "•";
      const prefix = "  ".repeat(indent) + color.cyan(marker) + " ";
      const rest = " ".repeat(visibleWidth(prefix));
      const parts = [body];
      i++;
      // Continuation lines that are indented and not a new item.
      while (i < src.length) {
        const next = src[i];
        if (!next.trim()) break;
        if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break;
        if (!/^\s{2,}/.test(next)) break;
        parts.push(next.trim());
        i++;
      }
      push(wrapRuns(inlineRuns(joinParagraph(parts)), w, { firstPrefix: prefix, restPrefix: rest }));
      continue;
    }

    // paragraph
    const para = [line];
    i++;
    while (i < src.length) {
      const next = src[i];
      if (!next.trim()) break;
      if (/^(#{1,6})\s+/.test(next.trim())) break;
      if (/^(```+|~~~+)/.test(next.trim())) break;
      if (/^>\s?/.test(next.trim())) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break;
      if (/^([-*_])\1{2,}$/.test(next.trim())) break;
      if (isTableRow(next) && i + 1 < src.length && /^\s*\|?\s*:?-{3,}/.test(src[i + 1])) break;
      para.push(next);
      i++;
    }
    push(wrapRuns(inlineRuns(joinParagraph(para)), w));
  }

  while (out.length && !out[out.length - 1].trim()) out.pop();
  if (out.length >= maxLines) out.push(color.gray("… (message truncated)"));
  return out;
}

/** Compact single-line markdown for list/preview contexts. */
export function markdownPreview(text, width) {
  return truncateToWidth(oneLine(text, 500), width);
}