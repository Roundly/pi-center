import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { setLocalArchived } from "./archive.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PROJECTS = {
  "docs-site": "docs/install",
  "weather-api": "main",
  "design-system": "review/buttons",
};

const SESSIONS = [
  {
    id: "demo-guide",
    project: "docs-site",
    title: "Update the installation guide",
    age: 8 * MINUTE,
    prompt: "Update the installation guide and check the examples.",
    reply: [
      "## Installation guide is ready",
      "",
      "- Added a quick start for new contributors.",
      "- Verified commands on a clean checkout.",
      "",
      "Next step: review the wording before merging.",
    ].join("\n"),
    input: 3_240,
    output: 418,
    pinned: true,
  },
  {
    id: "demo-links",
    project: "docs-site",
    title: "Confirm the docs link check",
    age: 2 * MINUTE,
    prompt: "Identify links to verify before the docs release.",
    reply: "I found three links to check. The link checker is ready to run.",
    input: 1_160,
    output: 204,
    live: { state: "waiting", prompt: { kind: "confirm", title: "Run the link checker?" } },
  },
  {
    id: "demo-tests",
    project: "weather-api",
    title: "Run the weather API tests",
    age: 4 * MINUTE,
    prompt: "Run the weather API integration tests.",
    reply: "Unit tests passed. The forecast endpoint checks are in progress.",
    input: 2_410,
    output: 326,
    live: { state: "working", tool: "bash" },
  },
  {
    id: "demo-units",
    project: "weather-api",
    title: "Normalize forecast units",
    age: 2 * DAY,
    prompt: "Use a consistent temperature unit in forecast responses.",
    reply: "Forecast responses now use Celsius. The API reference lists the unit explicitly.",
    input: 1_730,
    output: 260,
  },
  {
    id: "demo-kit",
    project: "design-system",
    title: "Review the button variants",
    age: 60 * MINUTE,
    prompt: "Review accessibility for the new button variants.",
    reply: "Primary and secondary buttons pass the contrast check. The compact icon button needs a label.",
    input: 2_060,
    output: 295,
  },
  {
    id: "demo-theme",
    project: "design-system",
    title: "Compare dashboard palettes",
    age: 5 * DAY,
    prompt: "Compare two palettes for the dashboard.",
    reply: "The review favored the neutral palette. The comparison is saved for reference.",
    input: 1_320,
    output: 268,
    archived: true,
  },
];

function seedSession(dirs, session, now) {
  const updatedAt = now - session.age;
  const startedAt = updatedAt - MINUTE;
  const cwd = path.join(dirs.home, "projects", session.project);
  const file = path.join(dirs.sessionDir, `${session.id}.jsonl`);
  const entries = [
    { type: "session", version: 3, id: session.id, timestamp: new Date(startedAt).toISOString(), cwd },
    {
      type: "session_info", id: "name", parentId: null, timestamp: new Date(startedAt).toISOString(),
      name: session.title,
    },
    {
      type: "message", id: "question", parentId: "name", timestamp: new Date(startedAt).toISOString(),
      message: { role: "user", content: session.prompt },
    },
    {
      type: "message", id: "reply", parentId: "question", timestamp: new Date(updatedAt).toISOString(),
      message: {
        role: "assistant",
        content: session.reply,
        stopReason: "stop",
        provider: "demo",
        model: "example-small",
        thinkingLevel: "medium",
        usage: { input: session.input, output: session.output },
      },
    },
  ];
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  fs.utimesSync(file, updatedAt / 1000, updatedAt / 1000);
  if (session.live) {
    const status = { sessionId: session.id, sessionFile: file, pid: process.pid, updatedAt, ...session.live };
    fs.writeFileSync(path.join(dirs.centerDir, "status", `${session.id}.json`), JSON.stringify(status));
  }
  if (session.archived) setLocalArchived(dirs.centerDir, { id: session.id, file }, true);
}

export function createDemo() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-demo-"));
  const agentDir = path.join(home, "agent");
  const dirs = {
    home,
    agentDir,
    sessionDir: path.join(agentDir, "sessions"),
    centerDir: path.join(agentDir, "center"),
    paseoHome: path.join(home, "paseo"),
  };
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  try {
    fs.mkdirSync(dirs.sessionDir, { recursive: true });
    fs.mkdirSync(path.join(dirs.centerDir, "status"), { recursive: true });
    for (const [project, branch] of Object.entries(PROJECTS)) {
      const gitDir = path.join(home, "projects", project, ".git");
      fs.mkdirSync(gitDir, { recursive: true });
      fs.writeFileSync(path.join(gitDir, "HEAD"), `ref: refs/heads/${branch}\n`);
    }
    const now = Date.now();
    for (const session of SESSIONS) seedSession(dirs, session, now);
    const state = { version: 1, seen: {}, pinned: SESSIONS.filter(({ pinned }) => pinned).map(({ id }) => id) };
    fs.writeFileSync(path.join(dirs.centerDir, "state.json"), JSON.stringify(state));
    return { dirs, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
