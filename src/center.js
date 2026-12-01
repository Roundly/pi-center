// Glue between session files, the status extension and persistent UI state.

import { SessionIndex, createBranchResolver, resolveDirs } from "./sessions.js";
import { findPaseoAgent, readPaseoAgents } from "./paseo.js";
import { archiveKey, readLocalArchive, setLocalArchived } from "./archive.js";
import {
  computeStatus,
  initializeSeen,
  isPinned,
  loadState,
  markSeen,
  readLiveStatuses,
  saveState,
  statusCounts,
  togglePinned,
} from "./status.js";

export class Center {
  constructor({ dirs = resolveDirs(), now = () => Date.now() } = {}) {
    this.dirs = dirs;
    this.now = now;
    this.index = new SessionIndex(dirs);
    this.branchFor = createBranchResolver();
    const loaded = loadState(dirs.centerDir);
    this.state = loaded.state;
    this.stateFile = loaded.file;
    this.stateExisted = loaded.existed;
    this.sessions = [];
    this.counts = statusCounts([]);
    this.inboxCounts = statusCounts([]);
    this.archivedCount = 0;
    this.inboxLiveCount = 0;
    this.localArchive = new Set();
    this.archiveError = null;
    this.lastScan = null;
    this.liveStatusMissing = true;
  }

  refresh({ save = true } = {}) {
    const scan = this.index.scan();
    const now = this.now();
    const liveResult = readLiveStatuses(this.dirs.centerDir);
    const live = liveResult.map;
    const paseo = readPaseoAgents(this.dirs.paseoHome);
    this.archiveError = null;
    try {
      this.localArchive = readLocalArchive(this.dirs.centerDir);
    } catch (error) {
      this.archiveError = error;
    }
    this.paseoIndexComplete = paseo.complete;
    this.liveStatusMissing = liveResult.dirMissing;
    let stateChanged = false;
    if (initializeSeen(this.state, scan.sessions, now)) stateChanged = true;

    for (const session of scan.sessions) {
      const liveInfo = live.get(session.id) || null;
      const result = computeStatus(session, liveInfo, this.state, now);
      session.live = liveInfo;
      session.paseo = findPaseoAgent(paseo, session);
      session.archivedLocally = this.localArchive.size > 0 && this.localArchive.has(archiveKey(session));
      session.archived = session.archivedLocally || Boolean(session.paseo?.archived);
      session.status = result.status;
      session.statusSource = result.source;
      session.statusReason = result.reason || "";
      session.pinned = isPinned(this.state, session.id);
      session.branch = this.branchFor(session.cwd);
      session.idShort = session.id.slice(0, 8);
    }

    this.sessions = scan.sessions;
    this.counts = statusCounts(scan.sessions);
    const inbox = scan.sessions.filter((s) => !s.archived);
    this.inboxCounts = statusCounts(inbox);
    this.archivedCount = scan.sessions.length - inbox.length;
    this.inboxLiveCount = inbox.filter((s) => s.live).length;
    this.lastScan = scan;
    this.stateExisted = true;
    if (stateChanged && save) this.save();
    return scan;
  }

  save() {
    saveState(this.stateFile, this.state);
  }

  markSeen(session) {
    if (!session) return;
    markSeen(this.state, session, this.now());
    this.save();
  }

  togglePin(session) {
    if (!session) return false;
    togglePinned(this.state, session.id);
    this.save();
    return isPinned(this.state, session.id);
  }

  setArchived(session, archived) {
    if (this.archiveError) throw this.archiveError;
    setLocalArchived(this.dirs.centerDir, session, archived);
  }
}
