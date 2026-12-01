import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Center } from "../src/center.js";
import { CenterUI } from "../src/ui.js";

test("archive markers survive independent centers and distinguish files with the same session ID", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-center-archive-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dirs = {
    home,
    agentDir: home,
    sessionDir: path.join(home, "sessions"),
    centerDir: path.join(home, "center"),
    paseoHome: path.join(home, "paseo"),
  };
  fs.mkdirSync(dirs.sessionDir);
  const files = ["original", "copy", "other"].map((name) => path.join(dirs.sessionDir, name + ".jsonl"));
  for (const [i, file] of files.entries()) {
    const header = { type: "session", version: 3, id: i < 2 ? "shared" : "other", cwd: home };
    const entry = { type: "message", message: { role: "user", content: path.basename(file) } };
    fs.writeFileSync(file, [header, entry].map((value) => JSON.stringify(value)).join("\n") + "\n");
  }

  const first = new Center({ dirs });
  const second = new Center({ dirs });
  first.refresh({ save: false });
  second.refresh({ save: false });
  const ui = new CenterUI({ center: first });
  ui.buildRows();
  ui.selectedFile = files[1];
  const action = ui.handleKey({ name: "char", ch: "a" });
  assert.equal(action.session.file, files[1]);
  first.setArchived(action.session, action.archived);
  second.setArchived(second.sessions.find((session) => session.file === files[2]), true);

  const reopened = new Center({ dirs });
  const refresh = () => reopened.refresh({ save: false });
  const archivedFiles = () => reopened.sessions.filter((session) => session.archivedLocally).map((session) => session.file).sort();
  refresh();
  assert.deepEqual(archivedFiles(), [files[1], files[2]]);
  reopened.setArchived(action.session, false);
  refresh();
  assert.deepEqual(archivedFiles(), [files[2]]);
});
