import test from "node:test";
import assert from "node:assert/strict";

import { InputParser, parseInput } from "../src/terminal.js";

test("arrow keys survive split data chunks", () => {
  const parser = new InputParser();
  assert.deepEqual(parser.feed("\x1b"), []);
  assert.equal(parser.pending, true);
  assert.deepEqual(parser.feed("[A"), [{ name: "up" }]);
  assert.equal(parser.pending, false);

  const parser2 = new InputParser();
  assert.deepEqual(parser2.feed("\x1b["), []);
  assert.deepEqual(parser2.feed("B"), [{ name: "down" }]);
});

test("a lone escape is held briefly and then released", () => {
  const parser = new InputParser();
  assert.deepEqual(parser.feed("\x1b"), []);
  assert.equal(parser.pending, true);
  assert.deepEqual(parser.flush(), [{ name: "escape" }]);
  assert.equal(parser.pending, false);
  assert.deepEqual(parseInput("\x1b"), [{ name: "escape" }]);
});

test("bracketed paste is one event, even with split delimiters", () => {
  const parser = new InputParser();
  assert.deepEqual(parser.feed("\x1b[20"), []);
  parser.feed("0~hello");
  assert.equal(parser.pending, false);
  assert.deepEqual(parser.feed("\x1b[201~"), [{ name: "paste", text: "hello" }]);

  const parser2 = new InputParser();
  assert.deepEqual(parser2.feed("\x1b[200~abc\x1b[20"), []);
  assert.deepEqual(parser2.feed("1~"), [{ name: "paste", text: "abc" }]);

  const parser3 = new InputParser();
  assert.deepEqual(parser3.feed("\x1b[200~line1\nline2\x1b[201~"), [
    { name: "paste", text: "line1\nline2" },
  ]);
});

test("paste content is never parsed as command keys", () => {
  const keys = parseInput("\x1b[200~q\x1b[201~");
  assert.deepEqual(keys, [{ name: "paste", text: "q" }]);
  assert.equal(keys.some((key) => key.name === "char" && key.ch === "q"), false);
});

test("complete CSI and SS3 sequences still parse", () => {
  assert.deepEqual(parseInput("\x1b[A"), [{ name: "up" }]);
  assert.deepEqual(parseInput("\x1bOH"), [{ name: "home" }]);
  assert.deepEqual(parseInput("\x1b[1;5C"), [{ name: "right" }]);
});
