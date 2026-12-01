#!/usr/bin/env python3
"""Isolated PTY tests for pi-center's open/suspend/resume/quit path.

Usage: pty-helper.py REPO_ROOT MODE
MODE: success | exit7 | no-confirm | other-session | cwd-missing | signal |
      launch-fail | real-reload | paseo-open | paseo-import | paseo-import-error |
      paseo-live | paseo-managed-fallback | paseo-cli-missing | paseo-bad-override |
      archive-local | archive-paseo | archive-write-error
Prints one JSON object. The real-reload mode uses an offline pi in a fresh home.
"""

import fcntl
import glob
import json
import os
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

REPO = os.path.abspath(sys.argv[1])
MODE = sys.argv[2] if len(sys.argv) > 2 else "success"
NODE = os.environ.get("NODE_BIN", "node")
ID = "01c00000-0000-7000-8000-000000000099"


def write_fixture(root):
    agent = os.path.join(root, "agent")
    sessions = os.path.join(root, "sessions")
    project = os.path.join(root, "project")
    center = os.path.join(root, "center")
    home = os.path.join(root, "home")
    for d in (agent, sessions, project, center, home):
        os.makedirs(d, exist_ok=True)
    os.makedirs(os.path.join(agent, "install"), exist_ok=True)
    with open(os.path.join(agent, "install", "current-version"), "w") as f:
        f.write("1.5.2\n")
    cwd = project if MODE != "cwd-missing" else os.path.join(root, "removed-project")
    now = int(time.time() * 1000)
    entries = [
        {
            "type": "session",
            "version": 3,
            "id": ID,
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
            "cwd": cwd,
        },
        {
            "type": "message",
            "id": "u1",
            "parentId": None,
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(now / 1000 - 1)),
            "message": {"role": "user", "content": "pty fixture prompt", "timestamp": now - 1000},
        },
        {
            "type": "message",
            "id": "a1",
            "parentId": "u1",
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(now / 1000)),
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "pty fixture reply"}],
                "stopReason": "stop",
                "timestamp": now,
                "api": "openai-completions",
                "provider": "openai",
                "model": "gpt-4o",
                "usage": {
                    "input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2,
                    "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
                },
            },
        },
    ]
    session_file = os.path.join(sessions, ID + ".jsonl")
    with open(session_file, "w") as f:
        for entry in entries:
            f.write(json.dumps(entry) + "\n")

    pi = os.path.join(root, "pi-launcher")
    if MODE == "real-reload":
        extension = os.path.join(agent, "extensions", "pi-center-status")
        os.makedirs(extension)
        shutil.copyfile(os.path.join(REPO, "extension", "index.js"), os.path.join(extension, "index.js"))
        with open(pi, "w") as f:
            f.write(
                '#!/bin/sh\nexec "$PI_CENTER_TEST_PI_BIN" --offline --no-tools --no-mcp --no-skills '
                '--no-context-files --no-prompt-templates --approve "$@"\n'
            )
        os.chmod(pi, 0o755)
        return agent, sessions, center, home, pi

    with open(pi, "w") as f:
        f.write(
            "#!/bin/sh\nexec \"$NODE_BIN\" \"$0.js\" \"$@\"\n"
        )
    os.chmod(pi, 0o755)
    with open(pi + ".js", "w") as f:
        f.write(
            """const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(process.env.PI_CENTER_DIR, 'child-started'), '');
const args = process.argv.slice(2);
const i = args.indexOf('--session');
const sessionFile = i >= 0 ? args[i + 1] : '';
const header = JSON.parse(fs.readFileSync(sessionFile, 'utf8').split('\\n')[0]);
const file = process.env.PI_CENTER_RESTORE_FILE;
const token = process.env.PI_CENTER_LAUNCH_TOKEN;
const mode = process.env.FAKE_MODE;
if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
if (file && token && mode !== 'exit7' && mode !== 'no-confirm' && mode !== 'signal') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    schema: 1,
    token,
    sessionId: mode === 'other-session' ? 'other-session-id' : header.id,
    sessionFile: mode === 'other-session' ? '/tmp/other-session.jsonl' : sessionFile,
    cwd: header.cwd,
    pid: process.pid,
    reason: 'resume',
    startedAt: Date.now(),
  }));
}
process.exit(mode === 'exit7' ? 7 : 0);
"""
        )
    if MODE == "launch-fail":
        pi = os.path.join(root, "missing-pi-binary")
    return agent, sessions, center, home, pi


def read_available(fd, out, seconds):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], min(0.05, max(0, end - time.time())))
        if not r:
            continue
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        out.extend(data)
        if len(out) > 2_000_000:
            del out[:1_000_000]


def wait_for(fd, out, needle, seconds):
    marker = needle.encode()
    end = time.time() + seconds
    while time.time() < end:
        if marker in bytes(out):
            return True
        read_available(fd, out, min(0.1, max(0, end - time.time())))
    return marker in bytes(out)


def read_json(file):
    with open(file) as f:
        return json.load(f)


def wait_for_json(fd, out, pattern, matches):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        read_available(fd, out, 0.05)
        if b"Returned from pi (exit" in out:
            startup = bytes(out).partition(b"\x1b[?1049l")[2].split(b"\x1b[?1049h")[0]
            raise RuntimeError(f"pi exited before {pattern}: {startup[-2000:].decode('utf-8', 'replace')}")
        for file in glob.glob(pattern):
            try:
                data = read_json(file)
            except (FileNotFoundError, json.JSONDecodeError):
                continue
            if matches(data):
                return data
    raise RuntimeError(f"timed out reading {pattern}: {bytes(out[-1400:]).decode('utf-8', 'replace')}")


def prepare_paseo(root, sessions, center, env):
    home = os.path.join(root, "paseo")
    project = os.path.join(home, "agents", "project")
    os.makedirs(project)
    lookup_mode = MODE in ("paseo-managed-fallback", "paseo-cli-missing", "paseo-bad-override")
    if MODE in ("paseo-open", "archive-paseo") or lookup_mode:
        with open(os.path.join(project, "existing.json"), "w") as f:
            record = {"id": "existing", "provider": "pi", "persistence": {
                "sessionId": ID, "nativeHandle": os.path.join(sessions, ID + ".jsonl"),
            }}
            if MODE == "archive-paseo":
                record["archivedAt"] = "2026-11-26T10:00:00Z"
            json.dump(record, f)
    if MODE == "paseo-live":
        status = os.path.join(center, "status")
        os.makedirs(status)
        with open(os.path.join(status, ID + ".json"), "w") as f:
            json.dump({"sessionId": ID, "pid": os.getpid(), "state": "idle"}, f)

    calls_file = os.path.join(home, "calls.jsonl")
    env["PASEO_HOME"] = home
    if lookup_mode:
        # The center and fake wrapper use absolute Node paths. No real Paseo
        # installation should be discoverable from this fixture.
        env["PATH"] = os.path.join(root, "empty-path")
        if MODE == "paseo-cli-missing":
            return calls_file
        cli = os.path.join(env["HOME"], "Agent", "bin", "paseo")
        os.makedirs(os.path.dirname(cli))
        if MODE == "paseo-bad-override":
            env["PI_CENTER_PASEO_BIN"] = os.path.join(root, "missing-override")
    else:
        cli = os.path.join(root, "fake-paseo")
        env["PI_CENTER_PASEO_BIN"] = cli
    with open(cli, "w") as f:
        f.write('#!/bin/sh\nexec "$NODE_BIN" "$0.js" "$@"\n')
    os.chmod(cli, 0o755)
    with open(cli + ".js", "w") as f:
        f.write("""const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] !== '--home' || args[1] !== process.env.PASEO_HOME || args[2] !== '--json') process.exit(2);
const action = args.slice(3);
fs.appendFileSync(path.join(process.env.PASEO_HOME, 'calls.jsonl'), JSON.stringify(action) + '\\n');
if (action[0] === 'import' && process.env.FAKE_MODE === 'paseo-import-error') {
  console.error(JSON.stringify({ error: { message: 'simulated import failure' } }));
  process.exit(1);
}
console.log(JSON.stringify({ agentId: 'imported' }));
""")
    return calls_file


def exercise_paseo(master, output, calls_file):
    def expect(text):
        if not wait_for(master, output, text, 8):
            raise RuntimeError(f"did not see {text!r}: {bytes(output[-2000:]).decode('utf-8', 'replace')}")

    os.write(master, b"\r")  # Preview should never start a process.
    if MODE == "paseo-open":
        os.write(master, b"a")
        expect("Archive this session in Paseo")
        os.write(master, b"o")
        expect("This session is managed by Paseo")
        os.write(master, b"P")
        expect("Opened in Paseo")
    elif MODE in ("paseo-managed-fallback", "paseo-cli-missing", "paseo-bad-override"):
        os.write(master, b"P")
        expect({
            "paseo-managed-fallback": "Opened in Paseo",
            "paseo-cli-missing": "Paseo CLI could not start from PATH or ~/Agent/bin",
            "paseo-bad-override": "Could not start PI_CENTER_PASEO_BIN",
        }[MODE])
    elif MODE == "paseo-live":
        os.write(master, b"a")
        expect("Close the running Pi before archiving")
        os.write(master, b"o")
        expect("Pi is already open")
        os.write(master, b"P")
        expect("Close the running Pi before importing")
    else:
        os.write(master, b"P")
        expect("Import into Paseo?")
        assert not os.path.exists(calls_file)
        os.write(master, b"n")
        expect("Import cancelled")
        assert not os.path.exists(calls_file)
        os.write(master, b"Py")
        expect("Paseo import failed. simulated import failure" if MODE == "paseo-import-error" else "Imported and opened in Paseo")


def exercise_archive(master, output, env, center, sessions):
    def press(keys, expected):
        frame = bytearray()
        os.write(master, keys)
        found = wait_for(master, frame, expected, 8)
        output.extend(frame)
        if not found:
            raise RuntimeError(f"did not see {expected!r}: {bytes(frame[-2200:]).decode('utf-8', 'replace')}")

    def cli(*args):
        return subprocess.check_output(
            [NODE, os.path.join(REPO, "src", "main.js"), *args],
            cwd=REPO, env=env, text=True, timeout=10,
        )

    def check_counts(archived, local):
        data = json.loads(cli("--json"))
        assert data["counts"]["all"] == 1
        assert data["inboxCounts"]["all"] == 1 - archived
        assert data["archivedCount"] == archived
        assert data["sessions"][0]["archived"] is bool(archived)
        assert data["sessions"][0]["archivedLocally"] is bool(local)

    with open(os.path.join(sessions, ID + ".jsonl"), "rb") as f:
        original = f.read()
    state_file = os.path.join(center, "state.json")
    if MODE == "archive-local":
        press(b"p", "Pinned")
    with open(state_file, "rb") as f:
        state = f.read()

    if MODE == "archive-write-error":
        press(b"a", "Could not archive")
        check_counts(0, 0)
    else:
        local = MODE == "archive-local"
        if local:
            press(b"a", "Archived · A to view")
        check_counts(1, local)
        snapshot = ["--snapshot", "--plain", "--width", "80"]
        assert "pty fixture prompt" not in cli(*snapshot)
        assert "pty fixture prompt" in cli(*snapshot, "--filter", "archived", "--query", "fixture prompt")
        assert "No matches." in cli(*snapshot, "--filter", "archived", "--query", "missing")
        press(b"A", "pty fixture prompt")
        press(b"/fixture prompt", "1 match")
        os.write(master, b"\r")
        press(b"\r", "pty fixture reply")
        if local:
            press(b"o", "Press a to restore")
            press(b"a", "Restored to inbox")
            check_counts(0, 0)
            press(b"A", "pty fixture prompt")
        else:
            press(b"a", "Restore this session in Paseo")
            check_counts(1, 0)
            record_file = os.path.join(env["PASEO_HOME"], "agents", "project", "existing.json")
            record = read_json(record_file)
            assert record["archivedAt"]
            del record["archivedAt"]
            with open(record_file, "w") as f:
                json.dump(record, f)  # Simulate a restore performed in Paseo.
            press(b"r", "Archived 0")
            check_counts(0, 0)
            press(b"A", "pty fixture prompt")

    with open(os.path.join(sessions, ID + ".jsonl"), "rb") as f:
        assert f.read() == original
    with open(state_file, "rb") as f:
        assert f.read() == state


def main():
    root = tempfile.mkdtemp(prefix="pi-center-pty-")
    master = slave = None
    proc = None
    try:
        agent, sessions, center, home, pi = write_fixture(root)
        master, slave = pty.openpty()
        archive_mode = MODE.startswith("archive-")
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 80 if archive_mode else 100, 0, 0))
        before = termios.tcgetattr(slave)

        env = {key: os.environ[key] for key in ("PATH", "PI_CENTER_TEST_PI_BIN") if key in os.environ}
        env.update(
            {
                "HOME": home,
                "PI_CODING_AGENT_DIR": agent,
                "PI_CODING_AGENT_SESSION_DIR": sessions,
                "PI_CENTER_DIR": center,
                "PI_CENTER_PI_BIN": pi,
                "NODE_BIN": NODE,
                "FAKE_MODE": MODE,
                "NO_COLOR": "1",
                "TERM": "xterm-256color",
                "TMPDIR": root,
                "XDG_CACHE_HOME": os.path.join(home, "cache"),
                "XDG_CONFIG_HOME": os.path.join(home, "config"),
                "XDG_DATA_HOME": os.path.join(home, "data"),
                "XDG_STATE_HOME": os.path.join(home, "state"),
            }
        )
        paseo_mode = MODE.startswith("paseo-")
        calls_file = prepare_paseo(root, sessions, center, env) if paseo_mode or MODE == "archive-paseo" else None
        if MODE == "archive-write-error":
            with open(os.path.join(center, "archive"), "w"):
                pass
        proc = subprocess.Popen(
            [NODE, os.path.join(REPO, "src", "main.js")],
            cwd=REPO,
            stdin=slave,
            stdout=slave,
            stderr=slave,
            env=env,
            start_new_session=True,
            close_fds=True,
        )
        os.close(slave)
        slave = None
        output = bytearray()
        if not wait_for(master, output, "Agent command center", 8):
            raise RuntimeError("center did not render: " + bytes(output[-2000:]).decode("utf-8", "replace"))
        time.sleep(0.15)
        if not (paseo_mode or archive_mode):
            os.write(master, b"o")
        proof_preserved = None
        state_file = os.path.join(center, "state.json")
        if paseo_mode:
            exercise_paseo(master, output, calls_file)
        elif archive_mode:
            exercise_archive(master, output, env, center, sessions)
        elif MODE == "real-reload":
            proof = os.path.join(center, "restore", "*.json")
            heartbeat = os.path.join(center, "status", ID + ".json")
            first = wait_for_json(master, output, proof, lambda data: data.get("reason") in ("startup", "resume"))
            status = wait_for_json(master, output, heartbeat, lambda data: data["pid"] == first["pid"])
            os.write(master, b"/reload\r")
            wait_for_json(master, output, heartbeat, lambda data: data["startedAt"] > status["startedAt"])
            proof_preserved = read_json(glob.glob(proof)[0]) == first
            # /reload restores the editor asynchronously after emitting session_start.
            if not wait_for(master, output, "Reloaded", 8):
                raise RuntimeError("pi did not finish /reload")
            os.write(master, b"/quit\r")
        if paseo_mode or archive_mode:
            pass
        elif MODE in ("success", "real-reload"):
            wait_for_json(master, output, state_file, lambda data: data.get("seen", {}).get(ID, 0) > 0)
        elif MODE == "cwd-missing":
            if not wait_for(master, output, "Original working directory", 8):
                raise RuntimeError("missing cwd warning did not render")
        else:
            if not wait_for(master, output, "Could not start" if MODE == "launch-fail" else "Returned from pi", 8):
                raise RuntimeError("pi did not return to the center")
        during = termios.tcgetattr(master)
        os.write(master, b"q")
        deadline = time.time() + 6
        while proc.poll() is None and time.time() < deadline:
            read_available(master, output, 0.05)
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
        read_available(master, output, 0.2)
        after = termios.tcgetattr(master)
        state = {}
        if os.path.exists(state_file):
            with open(state_file) as f:
                state = json.load(f)
        seen = state.get("seen", {}).get(ID, 0)
        # Ask the real CLI to compute the status from the persisted state.
        res = subprocess.run(
            [NODE, os.path.join(REPO, "src", "main.js"), "--json"],
            cwd=REPO,
            env=env,
            text=True,
            capture_output=True,
            timeout=10,
        )
        status = None
        if res.returncode == 0:
            data = json.loads(res.stdout)
            for s in data.get("sessions", []):
                if s.get("id") == ID:
                    status = s.get("status")
                    break
        text = bytes(output)
        paseo_calls = []
        if calls_file and os.path.exists(calls_file):
            with open(calls_file) as f:
                paseo_calls = [json.loads(line) for line in f]
        result = {
            "mode": MODE,
            "seen": seen,
            "status": status,
            "exit": proc.returncode,
            "alt_enter": text.count(b"\x1b[?1049h"),
            "alt_leave": text.count(b"\x1b[?1049l"),
            "paste_on": text.count(b"\x1b[?2004h"),
            "paste_off": text.count(b"\x1b[?2004l"),
            "fake_started": os.path.exists(os.path.join(center, "child-started")),
            "paseo_calls": paseo_calls,
            "fixture_cwd": os.path.join(root, "project"),
            "fixture_file": os.path.join(sessions, ID + ".jsonl"),
            "proof_preserved": proof_preserved,
            "raw_before": bool(before[3] & termios.ICANON),
            "raw_after": bool(after[3] & termios.ICANON),
            "raw_during": bool(during[3] & termios.ICANON),
            "echo_after": bool(after[3] & termios.ECHO),
            "json_exit": res.returncode,
        }
        print(json.dumps(result))
    finally:
        if proc and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except Exception:
                proc.terminate()
            try:
                proc.wait(timeout=2)
            except Exception:
                proc.kill()
        if master is not None:
            try:
                os.close(master)
            except OSError:
                pass
        if slave is not None:
            try:
                os.close(slave)
            except OSError:
                pass
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)
