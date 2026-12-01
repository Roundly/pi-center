// Read the local Paseo registry to associate sessions. Use the public CLI for
// actions so Paseo remains in charge of its agents and workspaces.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const AGENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function fileKey(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.normalize(file);
  }
}

export function readPaseoAgents(home) {
  const index = { byFile: new Map(), bySession: new Map(), complete: true };
  if (!home) return index;
  const root = path.join(home, "agents");
  let projects;
  try {
    projects = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    index.complete = error.code === "ENOENT";
    return index;
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code !== "ENOENT") index.complete = false;
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      let agent;
      try {
        agent = JSON.parse(fs.readFileSync(path.join(dir, entry.name), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") index.complete = false;
        continue;
      }
      if (agent?.provider !== "pi" || !agent.persistence) continue;
      if (typeof agent.id !== "string" || !AGENT_ID.test(agent.id)) {
        index.complete = false;
        continue;
      }
      const { nativeHandle, sessionId } = agent.persistence;
      const absoluteFile = typeof nativeHandle === "string" && path.isAbsolute(nativeHandle);
      const key = absoluteFile ? fileKey(nativeHandle) : sessionId;
      if (typeof key !== "string" || !key) continue;
      const matches = absoluteFile ? index.byFile : index.bySession;
      if (!matches.has(key)) matches.set(key, new Map());
      matches.get(key).set(agent.id, { agentId: agent.id, archived: Boolean(agent.archivedAt) });
    }
  }
  return index;
}

export function findPaseoAgent(index, session) {
  const byFile = index.byFile.size ? index.byFile.get(fileKey(session.file)) : undefined;
  const matches = new Map([...(index.bySession.get(session.id) ?? []), ...(byFile ?? [])]);
  const active = [...matches.values()].filter((agent) => !agent.archived);
  if (active.length > 1) return { ambiguous: true };
  if (active.length === 1) return active[0];
  if (matches.size) return { archived: true };
  return null;
}

function cliErrorMessage(output = "") {
  // The packaged Electron CLI can write a native diagnostic before its JSON.
  const start = output.search(/^[ \t]*\{/m);
  if (start < 0) return "";
  try {
    const message = JSON.parse(output.slice(start)).error?.message;
    return typeof message === "string" ? message : "";
  } catch {
    return "";
  }
}

async function runPaseo(home, args, timeout) {
  const env = { ...process.env, PASEO_HOME: home };
  delete env.PASEO_HOST;
  const override = env.PI_CENTER_PASEO_BIN;
  const argv = ["--home", home, "--json", ...args];
  const options = { env, timeout, maxBuffer: 1024 * 1024 };
  try {
    const { stdout } = await exec(override || "paseo", argv, options).catch((error) => {
      // Retry only if no process started. An import may have taken effect even if the CLI exits with an error.
      if (override || error.code !== "ENOENT") throw error;
      const managed = path.join(env.HOME || os.homedir(), "Agent", "bin", "paseo");
      return exec(managed, argv, options);
    });
    return stdout;
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(override
        ? "Could not start PI_CENTER_PASEO_BIN. Check its path."
        : "Paseo CLI could not start from PATH or ~/Agent/bin. Set PI_CENTER_PASEO_BIN if installed elsewhere.");
    }
    if (error.killed) throw new Error("Paseo did not respond in time. Check the task in Paseo before retrying.");
    const message = cliErrorMessage(error.stdout) || cliErrorMessage(error.stderr);
    const diagnostic = error.stderr?.split(/\r?\n/).map((line) => line.trim()).find((line) =>
      line && !/^\[\d+\/[\d.]+:(?:ERROR|WARNING):electron\//.test(line));
    throw new Error(message || diagnostic || "Paseo command failed.");
  }
}

export async function importPaseoSession(home, session) {
  const output = await runPaseo(home, ["import", "--provider", "pi", "--cwd", session.cwd, path.resolve(session.file)], 120_000);
  let agentId;
  try {
    agentId = JSON.parse(output).agentId;
  } catch {
    // Keep the original session untouched if the response cannot be decoded.
  }
  if (typeof agentId !== "string" || !AGENT_ID.test(agentId)) {
    throw new Error("Paseo returned no agent ID. Check the task in Paseo before retrying.");
  }
  return agentId;
}

export async function openPaseoAgent(home, agentId, { platform = process.platform, launch = exec } = {}) {
  if (typeof agentId !== "string" || !AGENT_ID.test(agentId)) throw new Error("Invalid Paseo task ID.");
  try {
    await runPaseo(home, ["agent", "open", agentId], 20_000);
    return;
  } catch (error) {
    if (platform !== "darwin" || !/^paseo desktop app (?:was )?not found\b/i.test(error.message)) throw error;
  }

  const managedHome = path.join(process.env.HOME || os.homedir(), "Agent", "paseo");
  const app = [home, managedHome].map((root) => path.join(root, "app", "Paseo.app"))
    .find((bundle) => fs.existsSync(path.join(bundle, "Contents", "Info.plist")));
  if (!app) throw new Error("Paseo Desktop could not be located in Applications or the managed install.");

  let serverId;
  try {
    serverId = fs.readFileSync(path.join(home, "server-id"), "utf8").trim();
  } catch {
    throw new Error("Could not read the local Paseo server ID. Open the task in Paseo Desktop.");
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(serverId)) {
    throw new Error("The local Paseo server ID is invalid. Open the task in Paseo Desktop.");
  }

  // The CLI already found this agent. Use the same argv deep link as Desktop's
  // own CLI, with the known bundle path in place of its Applications lookup.
  const link = "paseo://h/" + encodeURIComponent(serverId) + "/agent/" + encodeURIComponent(agentId);
  try {
    await launch("/usr/bin/open", ["-n", "-a", fs.realpathSync(app), "--args", link], { timeout: 10_000 });
  } catch (error) {
    throw new Error("Could not launch Paseo Desktop. " + (error.stderr?.trim() || error.message));
  }
}
