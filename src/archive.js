import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function archiveKey(session) {
  let file = path.resolve(session.file);
  try {
    file = fs.realpathSync(file);
  } catch {
    // Keep the indexed path if the file disappeared during the scan.
  }
  return createHash("sha256").update(file).update("\0").update(session.id).digest("hex");
}

export function readLocalArchive(centerDir) {
  try {
    const entries = fs.readdirSync(path.join(centerDir, "archive"), { withFileTypes: true });
    return new Set(entries.filter((entry) => entry.isFile() && /^[a-f0-9]{64}$/.test(entry.name)).map((entry) => entry.name));
  } catch (error) {
    if (error.code === "ENOENT") return new Set();
    throw error;
  }
}

export function setLocalArchived(centerDir, session, archived) {
  const dir = path.join(centerDir, "archive");
  const marker = path.join(dir, archiveKey(session));
  if (!archived) {
    fs.rmSync(marker, { force: true });
    return;
  }

  // One marker per session lets multiple centers archive independently.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST" || !fs.lstatSync(marker).isFile()) throw error;
  }
}
