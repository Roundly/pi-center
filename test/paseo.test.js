import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { findPaseoAgent, openPaseoAgent, readPaseoAgents } from "../src/paseo.js";

test("Paseo matches native files, uses legacy IDs, and reports ambiguous or archived tasks", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-paseo-"));
  try {
    const project = path.join(home, "agents/project");
    fs.mkdirSync(project, { recursive: true });
    const session = { id: "native", file: path.join(home, "native.jsonl") };
    fs.writeFileSync(session.file, "");
    const alias = path.join(home, "alias.jsonl");
    fs.symlinkSync(session.file, alias);
    const write = (id, persistence, archivedAt) => {
      fs.writeFileSync(path.join(project, `${id}.json`), JSON.stringify({ id, provider: "pi", persistence, archivedAt }));
    };
    const match = () => findPaseoAgent(readPaseoAgents(home), session);

    write("other-file", { nativeHandle: path.join(home, "other.jsonl"), sessionId: session.id });
    assert.equal(match(), null);
    write("archived", { nativeHandle: alias }, "2026-11-26T11:00:00Z");
    assert.deepEqual(match(), { archived: true });
    write("current", { nativeHandle: alias });
    assert.deepEqual(match(), { agentId: "current", archived: false });
    write("legacy", { sessionId: session.id });
    assert.deepEqual(match(), { ambiguous: true });
    fs.writeFileSync(path.join(project, "broken.json"), "{");
    assert.equal(readPaseoAgents(home).complete, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("macOS falls back to the managed app when the packaged CLI cannot find Desktop", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-paseo-desktop-"));
  const override = process.env.PI_CENTER_PASEO_BIN;
  t.after(() => {
    if (override === undefined) delete process.env.PI_CENTER_PASEO_BIN;
    else process.env.PI_CENTER_PASEO_BIN = override;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const app = path.join(home, "app", "Paseo.app");
  fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents", "Info.plist"), "");
  fs.writeFileSync(path.join(home, "server-id"), "local-test-server\n");

  const cli = path.join(home, "test-cli");
  process.env.PI_CENTER_PASEO_BIN = cli;
  const cliFailure = (error) => fs.writeFileSync(cli,
    "#!/bin/sh\n" +
    "printf '%s\\n' '[1127/013918.979144:ERROR:electron/shell/common/mac/codesign_util.cc:79] native diagnostic' >&2\n" +
    "cat >&2 <<'JSON'\n" + JSON.stringify({ error: { message: error } }, null, 2) + "\nJSON\nexit 1\n",
    { mode: 0o700 },
  );
  const calls = [];
  const launch = async (command, args) => { calls.push([command, args]); };
  const missingApp = "Paseo desktop app not found. Install it from the releases page.";
  cliFailure(missingApp);
  await openPaseoAgent(home, "existing", { platform: "darwin", launch });
  assert.deepEqual(calls, [["/usr/bin/open", ["-n", "-a", fs.realpathSync(app), "--args", "paseo://h/local-test-server/agent/existing"]]]);

  await assert.rejects(openPaseoAgent(home, "existing", { platform: "linux", launch }), /desktop app not found/i);
  fs.writeFileSync(path.join(home, "server-id"), "invalid/target");
  await assert.rejects(openPaseoAgent(home, "existing", { platform: "darwin", launch }), /server ID is invalid/);

  cliFailure("Daemon is unavailable.");
  await assert.rejects(openPaseoAgent(home, "existing", { platform: "darwin", launch }), /Daemon is unavailable/);
  assert.equal(calls.length, 1);
});
