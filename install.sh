#!/bin/sh
# Install pi-center: the dashboard command + the pi status reporter extension.
set -eu

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

case $#:${1:-} in
  0: | 1:--uninstall) ;;
  *) fail "Usage: $0 [--uninstall]" ;;
esac

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
agent_dir=$(cd "$repo_dir" && node --input-type=module -e 'import { resolveDirs } from "./src/sessions.js"; process.stdout.write(resolveDirs().agentDir)')
ext_dir=$agent_dir/extensions/pi-center-status
ext_file=$ext_dir/index.js
ext_source=$repo_dir/extension/index.js
bin_dir=${PI_CENTER_BIN_DIR:-$HOME/.local/bin}
bin_link=$bin_dir/pi-center
bin_source=$repo_dir/bin/pi-center

if [ -L "$bin_link" ]; then
  [ "$(readlink "$bin_link")" = "$bin_source" ] || fail "Existing command belongs to another installation: $bin_link"
elif [ -e "$bin_link" ]; then
  fail "Existing command is not a pi-center link: $bin_link"
fi

if [ -L "$ext_dir" ] || { [ -e "$ext_dir" ] && [ ! -d "$ext_dir" ]; }; then
  fail "Extension destination is not a regular directory: $ext_dir"
fi
if [ -L "$ext_file" ]; then
  fail "Extension entry is a symbolic link: $ext_file"
fi
if [ -e "$ext_file" ]; then
  [ -f "$ext_file" ] || fail "Extension entry is not a regular file: $ext_file"
  IFS= read -r current_header < "$ext_file" || fail "Cannot identify extension: $ext_file"
  IFS= read -r expected_header < "$ext_source"
  [ "$current_header" = "$expected_header" ] || fail "Existing extension belongs to another installation: $ext_file"
elif [ -d "$ext_dir" ] && [ -n "$(ls -A "$ext_dir")" ]; then
  fail "Existing directory contains another extension: $ext_dir"
fi

if [ "${1:-}" = "--uninstall" ]; then
  if [ -f "$ext_file" ]; then
    rm -- "$ext_file"
    rmdir -- "$ext_dir" 2>/dev/null || true
    printf 'removed %s\n' "$ext_file"
  fi
  if [ -L "$bin_link" ]; then
    rm -- "$bin_link"
    printf 'removed %s\n' "$bin_link"
  fi
  printf '%s\n' 'pi-center uninstalled. Local configuration and session state were kept.'
  exit 0
fi

[ -x "$bin_source" ] || fail "Command cannot be executed: $bin_source"
mkdir -p -- "$ext_dir" "$bin_dir"
extension_temp=$(mktemp "$ext_dir/.pi-center-index.XXXXXX")
trap 'rm -f -- "$extension_temp"' EXIT
trap 'exit 1' HUP INT TERM
cp -- "$ext_source" "$extension_temp"

(
  cd "$repo_dir"
  node --input-type=module - "$agent_dir" <<'NODE'
import fs from "node:fs";
import path from "node:path";
import { centerConfigPath } from "./src/sessions.js";

const file = centerConfigPath();
fs.mkdirSync(path.dirname(file), { recursive: true });
let config = {};
try {
  if (!fs.lstatSync(file).isFile()) throw new Error(`Configuration is not a regular file: ${file}`);
  config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`Invalid configuration: ${file}`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const stage = fs.mkdtempSync(path.join(path.dirname(file), ".pi-center-config-"));
const temp = path.join(stage, "config.json");
try {
  fs.writeFileSync(temp, JSON.stringify({ ...config, agentDir: process.argv[2] }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, file);
} finally {
  fs.rmSync(temp, { force: true });
  fs.rmdirSync(stage);
}
NODE
)

mv -- "$extension_temp" "$ext_file"
if [ ! -L "$bin_link" ]; then
  ln -s -- "$bin_source" "$bin_link"
fi
printf 'extension  %s\ncommand    %s\n' "$ext_file" "$bin_link"

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "note: $bin_dir is not on PATH; add it or run $repo_dir/bin/pi-center directly" ;;
esac

echo
echo "Run:  pi-center"
echo "The status extension loads in new pi sessions; restart an open pi once."
