import test from "node:test";
import assert from "node:assert/strict";

import { CenterUI } from "../src/ui.js";
import { Terminal } from "../src/terminal.js";
import { stripAnsi, visibleWidth } from "../src/text.js";

function session(overrides = {}) {
  const now = Date.now();
  return {
    id: "s1",
    file: `/tmp/sessions/${overrides.id || "s1"}.jsonl`,
    idShort: "s1",
    title: "检查 SSH 连接示例",
    name: "",
    cwd: "/workspaces/example-app",
    updatedAt: now - 2 * 60 * 60 * 1000,
    createdAt: now - 86_400_000,
    status: "ready",
    statusSource: "unseen",
    statusReason: "",
    pinned: false,
    live: null,
    model: "example-small",
    provider: "example-provider",
    thinking: "high",
    tokensIn: 412000,
    tokensOut: 7440,
    messageCount: 12,
    lastAssistant: "已检查示例连接配置。\n\n- 6 个别名\n- 全部通过",
    lastAssistantAt: now - 2 * 60 * 60 * 1000,
    lastUser: "检查 SSH 连接示例",
    lastRole: "assistant",
    lastStopReason: "stop",
    branch: "main",
    truncated: false,
    searchText: "检查 ssh 连接示例",
    ...overrides,
  };
}

function fakeCenter(sessions) {
  const counts = { all: sessions.length, needs: 0, working: 0, ready: 0, inactive: 0 };
  for (const s of sessions) counts[s.status]++;
  return {
    sessions,
    inboxCounts: counts,
    archivedCount: 0,
    inboxLiveCount: sessions.filter((s) => s.live).length,
    liveStatusMissing: false,
    dirs: { sessionDir: "/tmp/sessions" },
    state: { seen: {}, pinned: [] },
    togglePin() {
      return true;
    },
  };
}

function assertFrame(ui, width, height) {
  const lines = ui.buildFrame(Date.now());
  assert.equal(lines.length, height, `frame height at ${width}x${height}`);
  for (const line of lines) {
    assert.ok(
      visibleWidth(line) <= width,
      `line too wide at ${width}x${height}: ${visibleWidth(line)} > ${width} :: ${JSON.stringify(line.slice(0, 80))}`,
    );
  }
}

test("layout stays inside the terminal at every size", () => {
  const sessions = [
    session(),
    session({
      id: "s2",
      idShort: "s2",
      title: "整理示例服务的接口说明",
      cwd: "/workspaces/example-service",
      status: "working",
      live: { pid: 123, state: "working", tool: "bash" },
      updatedAt: Date.now() - 1000,
      pinned: true,
    }),
    session({
      id: "s3",
      idShort: "s3",
      title: "检查示例文档的链接与格式",
      cwd: "/workspaces/example-docs",
      status: "needs",
      live: { pid: 456, state: "waiting", prompt: { kind: "confirm", title: "Run tests?" } },
      lastAssistant: "",
    }),
  ];
  const center = fakeCenter(sessions);
  for (const width of [40, 55, 60, 80, 91, 92, 100, 120, 160]) {
    for (const height of [10, 12, 20, 30, 44]) {
      const ui = new CenterUI({ center, width, height, piVersion: "1.5.2" });
      assertFrame(ui, width, height);
      for (const group of ["project", "status", "date"]) {
        ui.groupMode = group;
        assertFrame(ui, width, height);
      }
      for (const filter of ["all", "needs", "working", "ready", "inactive", "archived"]) {
        ui.filter = filter;
        assertFrame(ui, width, height);
      }
      ui.filter = "all";
      ui.query = "ssh";
      assertFrame(ui, width, height);
      ui.query = "";
      ui.narrowView = "detail";
      assertFrame(ui, width, height);
      ui.help = true;
      assertFrame(ui, width, height);
      ui.help = false;
    }
  }
});

test("empty center renders a full frame", () => {
  const center = fakeCenter([]);
  for (const width of [40, 80, 120]) {
    for (const height of [10, 24]) {
      const ui = new CenterUI({ center, width, height });
      assertFrame(ui, width, height);
    }
  }
});
test("normal view ignores paste command keys; search mode inserts paste text", () => {
  const ui = new CenterUI({ center: fakeCenter([session()]), width: 120, height: 30 });
  const before = ui.selectedFile;
  const action = ui.handleKey({ name: "paste", text: "q\nk" });
  assert.equal(action, null);
  assert.equal(ui.selectedFile, before);

  ui.handleKey({ name: "char", ch: "/" });
  assert.equal(ui.search, true);
  ui.handleKey({ name: "paste", text: "ssh\nq" });
  assert.equal(ui.query, "ssh q");
  assert.equal(ui.search, true);
  ui.handleKey({ name: "enter" });
  assert.equal(ui.query, "ssh q");
});

test("narrow detail returns to the list on one Escape and keeps the query", () => {
  for (const width of [40, 60, 80, 91]) {
    const ui = new CenterUI({ center: fakeCenter([session()]), width, height: 30 });
    ui.buildRows();
    ui.query = "ssh";
    ui.search = false;
    ui.narrowView = "detail";
    ui.handleKey({ name: "escape" });
    assert.equal(ui.narrowView, "list", `width ${width}`);
    assert.equal(ui.query, "ssh", `width ${width}`);
  }
});

test("external control characters are stripped before rendering", () => {
  const now = Date.now();
  const evil = "\x1b[38;2;1;2;3mEVIL\x1b[0m\nnext";
  const ui = new CenterUI({
    center: fakeCenter([
      session({
        name: evil,
        title: evil,
        status: "needs",
        statusReason: evil,
        model: "\x1b[38;2;4;5;6mMETA\x1b[0m",
        thinking: "\x1b]0;THINK\x07",
        live: { pid: 1, state: "waiting", prompt: { kind: evil, title: evil }, tool: evil },
        cwd: "/tmp/\x1b]8;;https://evil\x07project",
      }),
    ]),
    width: 100,
    height: 30,
  });
  ui.query = evil;
  ui.notify(evil);
  const frame = ui.buildFrame(now);
  const text = frame.join("\n");
  assert.doesNotMatch(text, /\x1b\[38;2;1;2;3m/);
  assert.doesNotMatch(text, /\x1b\]8;;/);
  assert.doesNotMatch(text, /\x07/);
  assert.match(text, /EVIL/);

  // The first frame has no match, so metadata is only rendered after clearing
  // the query. This also verifies model/thinking go through the same sanitizer.
  ui.query = "";
  ui.buildRows();
  const detail = ui.buildFrame(now).join("\n");
  assert.match(detail, /META/);
  assert.doesNotMatch(detail, /\x1b\[38;2;4;5;6m/);
  assert.doesNotMatch(detail, /THINK/);
});

test("short help is scrollable and explains the Paseo confirmation and CLI flags", () => {
  const ui = new CenterUI({ center: fakeCenter([session()]), width: 80, height: 12 });
  ui.handleKey({ name: "char", ch: "?" });
  const help = stripAnsi(ui.buildFrame().join("\n"));
  assert.match(help, /Keyboard shortcuts/);
  assert.match(help, /Open a linked task in Paseo Desktop/);
  assert.match(help, /press y to import and open/);
  ui.handleKey({ name: "end" });
  const tail = stripAnsi(ui.buildFrame().join("\n"));
  assert.match(tail, /pi-center -h/);
  assert.match(tail, /-v for the version/);
  ui.handleKey({ name: "escape" });
  assert.equal(ui.help, false);
  for (const width of [40, 60, 80, 100, 150]) {
    const frameUi = new CenterUI({ center: fakeCenter([session()]), width, height: 12 });
    const lines = frameUi.buildFrame();
    assert.equal(lines.length, 12, `height at ${width}`);
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width, `12-row width at ${width}: ${visibleWidth(line)}`);
    }
  }
});

test("the shortcut bar follows the selected task and keeps Paseo errors until dismissed", () => {
  const ui = new CenterUI({ center: fakeCenter([session()]), width: 80, height: 12 });
  const plain = () => stripAnsi(ui.buildFrame().join("\n"));
  assert.match(plain(), /P import to Paseo/);
  assert.match(plain(), /o resume Pi/);
  assert.match(plain(), /\? keys/);
  ui.center.sessions[0].paseo = { agentId: "existing" };
  assert.match(plain(), /P open Paseo/);
  assert.doesNotMatch(plain(), /o resume Pi/);
  ui.notify("Paseo open failed. The app could not be started.", "warn", 0, { sticky: true });
  assert.match(plain(), /Paseo open failed/);
  assert.match(plain(), /Esc dismiss/);
  ui.handleKey({ name: "escape" });
  assert.doesNotMatch(plain(), /Paseo open failed/);
});


test("terminal rendering does not emit external style control sequences", () => {
  const now = Date.now();
  const evil = "\x1b[38;2;9;8;7mE\u0085VIL\x1b]0;pwn\x07";
  const ui = new CenterUI({
    center: fakeCenter([session({ name: evil, title: evil, statusReason: evil })]),
    width: 100,
    height: 30,
  });
  ui.query = evil;
  ui.notify(evil);
  const frame = ui.buildFrame(now);
  const terminal = new Terminal();
  terminal.started = true;
  terminal.useColor = true;
  let output = "";
  terminal.write = (data) => {
    output += data;
  };
  terminal.render(frame);
  assert.doesNotMatch(output, /\x1b\[38;2;9;8;7m/);
  assert.doesNotMatch(output, /\x1b\]0;pwn/);
  assert.doesNotMatch(output, /\x07/);
  assert.doesNotMatch(output, /[\u0080-\u009f]/);
  assert.match(output, /EVIL/);
  assert.match(output, /\x1b\[/);
});

test("detail makes message-count scope explicit and shows the reply time", () => {
  const now = Date.now();
  const ui = new CenterUI({
    center: fakeCenter([
      session({
        messageCount: 12,
        activeMessageCount: 8,
        lastAssistantAt: now - 2 * 60 * 60 * 1000,
        updatedAt: now,
      }),
    ]),
    width: 120,
    height: 40,
    now,
  });
  ui.buildRows(now);
  ui.narrowView = "detail";
  const text = stripAnsi(ui.buildFrame(now).join("\n")).replace(/\n/g, " ");
  assert.match(text, /12 msgs \(all\) · 8[│\s]+active/);
  assert.match(text, /Last reply/);
});

test("large partial sessions show partial and parsed labels", () => {
  const ui = new CenterUI({
    center: fakeCenter([
      session({
        truncated: true,
        countsPartial: true,
        tokensPartial: true,
        previewIncomplete: true,
        activeMessageCount: null,
        lastAssistant: "",
        lastUser: "",
      }),
    ]),
    width: 120,
    height: 40,
  });
  ui.buildRows();
  ui.narrowView = "detail";
  const text = stripAnsi(ui.buildFrame().join("\n")).replace(/\n/g, " ").replace(/│/g, " ");
  assert.match(text, /partial scan · active branch\/preview may be incom/);
  assert.match(text, /msgs\s+\(parsed\)/);
  assert.match(text, /active count\s+unavailable/);
  assert.match(text, /\(preview unavailable\)/);
  assert.match(text, /Tokens\s+\S+ in · \S+ out · parsed/);
});
