import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  charWidth,
  formatTokens,
  stripAnsi,
  truncateToWidth,
  visibleWidth,
  wrapText,
} from "../src/text.js";
import { renderMarkdown } from "../src/markdown.js";

test("display width handles ANSI, CJK and emoji", () => {
  assert.equal(visibleWidth("hello"), 5);
  assert.equal(visibleWidth("你好"), 4);
  assert.equal(visibleWidth("\x1b[31m红色\x1b[39m"), 4);
  assert.equal(visibleWidth("🙂x"), 3);
  assert.equal(visibleWidth("e\u0301"), 1);
  assert.equal(charWidth(0x4f60), 2);
  assert.equal(charWidth("a".codePointAt(0)), 1);
});

test("truncate keeps ANSI and fits the width", () => {
  const input = "\x1b[1m你好世界abcdef\x1b[0m";
  const out = truncateToWidth(input, 8);
  assert.ok(visibleWidth(out) <= 8);
  assert.ok(out.includes("你好"));
  assert.ok(out.includes("\x1b"));
});

test("wrap breaks English at spaces and CJK by character", () => {
  const en = wrapText("The quick brown fox jumps over the lazy dog", 16).map(stripAnsi);
  assert.deepEqual(en, ["The quick brown", "fox jumps over", "the lazy dog"]);
  const zh = wrapText("这是一段需要换行的中文文本", 8).map(stripAnsi);
  assert.ok(zh.every((line) => visibleWidth(line) <= 8));
  assert.equal(zh.join(""), "这是一段需要换行的中文文本");
});

test("token formatting", () => {
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(7440), "7.4K");
  assert.equal(formatTokens(412000), "412K");
  assert.equal(formatTokens(1234567), "1.2M");
});

test("markdown renders headings, lists, code and aligned tables", () => {
  const md = [
    "# Title",
    "",
    "- one",
    "- two",
    "",
    "| name | state |",
    "| --- | --- |",
    "| **`pi-center`** | Ready |",
    "",
    "```js",
    "const x = 1;",
    "```",
  ].join("\n");
  const lines = renderMarkdown(md, 60).map(stripAnsi);
  const text = lines.join("\n");
  assert.match(text, /Title/);
  assert.match(text, /• one/);
  assert.match(text, /pi-center/);
  assert.doesNotMatch(text, /\*\*|`/);
  assert.match(text, /const x = 1;/);
  const tableHeader = lines.find((l) => l.includes("name") && l.includes("state"));
  const tableRow = lines.find((l) => l.includes("pi-center") && l.includes("Ready"));
  assert.ok(tableHeader.indexOf("state") === tableRow.indexOf("Ready"));
});

test("temporary directories are writable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-"));
  assert.ok(fs.existsSync(dir));
  fs.rmSync(dir, { recursive: true, force: true });
});