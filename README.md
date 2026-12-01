# pi-center

`pi-center` is a local terminal dashboard for Pi coding-agent sessions. Browse sessions across projects, preview the latest response, resume work in the current terminal, or hand a session off to Paseo.

- Group sessions by project, status, or date. Search titles, projects, models, and messages.
- See which sessions are working, waiting for input, or ready to review.
- Preview Markdown with session details, including the model, project, branch, and token usage.
- Pin sessions and archive them from the dashboard. Archiving keeps the session file available for later use.

## Try it

Run the demo from a checkout with Node.js 20 or later. It starts with temporary example sessions and resets each time you open it.

```sh
git clone https://github.com/Roundly/pi-center.git
cd pi-center
./bin/pi-center --demo
```

Press `Enter` to preview the installation guide. Press `/`, type `weather`, and press `Enter` to find the weather API sessions. Press `Esc` to clear the search. Press `A` to open the archive, then `a` to restore the selected example session. In the inbox, use `a` to archive an idle session, `p` to pin one, and `q` to quit.

Print the opening screen with `./bin/pi-center --demo --snapshot --plain --width 112 --height 26`.

```text
  Demo · Agent command center  Group: Project  g                                           tab ⇥ filter   ? help
 All 5   Needs you 1   Working 1   Ready 2   Inactive 1                                               Archived 1
────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Pinned                                                       1│ Update the installation guide
› ● Update the installation guide                 Ready      8m│ ● Ready
                                                               │ pinned
 ~/projects/docs-site                                         1│
  ● Confirm the docs link check                   Needs you  2m│ Model     example-small
                                                               │ Thinking  medium
 ~/projects/weather-api                                       2│ Project   ~/projects/docs-site
  ● Run the weather API tests                     Working    4m│ Branch    docs/install
  ● Normalize forecast units                      Inactive   2d│ Tokens    3.2K in · 418 out
                                                               │ Updated   8m ago · 12-01 23:24 · 2 msgs (all)
 ~/projects/design-system                                     1│ Last reply 8m ago · 12-01 23:24
  ● Review the button variants                    Ready      1h│
                                                               │ ────────────────────────────────────────────
                                                               │ Last message
                                                               │ Installation guide is ready
                                                               │
                                                               │ • Added a quick start for new contributors.
                                                               │ • Verified commands on a clean checkout.
                                                               │
                                                               │ Next step: review the wording before merging.
                                                               │
 ↵ preview  a archive  A archives  / search  Tab filter  p pin  q quit                                    ? keys
                                                                                             5 sessions · 2 live
```

## Install

Use Node.js 20 or later and an ANSI terminal such as Ghostty. The installer runs in a POSIX shell. To resume sessions from the dashboard, install Pi and make its `pi` command available on `PATH`. The dashboard has no npm dependencies. [Pi installation options](https://pi.dev/)

```sh
git clone https://github.com/Roundly/pi-center.git
cd pi-center
./install.sh
pi-center
```

The installer links `pi-center` into `~/.local/bin`, copies the status extension into your Pi agent directory, and records that directory in `~/.config/pi-center/config.json` or the corresponding directory under `$XDG_CONFIG_HOME`. Set `PI_CENTER_BIN_DIR` to choose a different command directory. Add that directory to `PATH` or run `./bin/pi-center` from the checkout.

Restart an open Pi session or run `/reload` to load the extension.

Run `./install.sh --uninstall` from the checkout to remove the command link and the extension. Use the same `PI_CENTER_BIN_DIR` and `PI_CODING_AGENT_DIR` values if you specified them for installation. Dashboard state is kept for future use.

## Use the dashboard

| Key | Action |
| --- | --- |
| `↑` / `↓` or `j` / `k` | Move through sessions |
| `Enter` | Preview the selected session |
| `o` | Resume a standalone Pi session in this terminal |
| `P` | Open a Paseo task or offer to import a standalone session |
| `n` | Start a new Pi session in the selected project |
| `Tab` / `Shift+Tab` | Switch status or archive filters |
| `/` | Search. Press `Enter` to keep the query or `Esc` to cancel or clear it |
| `g` | Cycle through project, status, and date grouping |
| `p` | Pin or unpin |
| `a` / `A` | Archive or restore the selected standalone session. Use `A` to toggle the archive view |
| `v` / `[` / `]` | Toggle details or scroll the response |
| `r` / `?` / `q` | Rescan, show help, or quit |

On narrow terminals, `v` or `Enter` opens a full-width preview and `Esc` returns to the list. When you quit Pi after resuming a session with `o`, the dashboard opens again. It marks a session as read after Pi confirms the expected session was restored and exits successfully.

The Pi extension supplies live activity through a local heartbeat. **Needs you** flags a prompt that needs input or a recent unresolved run error. **Working** indicates activity, **Ready** indicates a fresh response to review, and **Inactive** covers idle or previously reviewed sessions. Session timestamps provide a fallback when the extension is unavailable.

### Paseo handoff

With the `paseo` CLI and Paseo Desktop installed, press `P` to continue a recognized task. For a standalone Pi session, review the project directory shown in the prompt and press `y` to import and open it, or `Esc` to cancel. Use Paseo itself to archive and restore its tasks. Set `PI_CENTER_PASEO_BIN` if your CLI is outside `PATH`.

## Command-line options

```sh
pi-center --snapshot --plain --width 120 --height 24
pi-center --filter ready --group status
pi-center --query "docs update"
pi-center --json
pi-center --help
```

`--snapshot` prints one frame and exits. `--plain` strips ANSI escapes, and non-TTY snapshot output is plain by default. `--json` prints the session index with status and archive counts. Snapshot and JSON output can contain local session information and should be reviewed before sharing.

## Configuration

| Environment variable | Purpose |
| --- | --- |
| `PI_CODING_AGENT_DIR` | Override the recorded or default Pi agent directory, typically `~/.pi/agent` |
| `PI_CODING_AGENT_SESSION_DIR` | Override the Pi `sessionDir` setting or the agent directory’s `sessions` folder |
| `PI_CENTER_DIR` | Set the dashboard state directory, which defaults to `center` under the Pi agent directory |
| `PI_CENTER_PI_BIN` | Set the command used to launch Pi. `--pi` is also available |
| `PI_CENTER_BIN_DIR` | Set the installer’s command directory |
| `PASEO_HOME` | Set the local Paseo registry directory, which defaults to `~/.paseo` |
| `PI_CENTER_PASEO_BIN` | Set the optional Paseo executable |
| `PI_CENTER_DISABLE=1` | Disable the Pi status extension |
| `NO_COLOR=1` | Disable color |

The dashboard reads local Pi JSONL files and Paseo registrations. Its own writes go to local state, including read and pin status, archive entries, restore confirmations, and extension heartbeats. Large session files may display a partial preview. Paseo handles the import and open operations you select.

## Development

```sh
npm test
npm run snapshot
```

The test fixtures use synthetic sessions. PTY integration tests use Python 3 and a compatible system terminal. The real Pi integration checks run when the reference Pi version is available. Point `PI_CENTER_TEST_PI_BIN` to a compatible executable to test a specific installation.

## 简体中文

`pi-center` 是本地 Pi 会话的终端面板。它可以跨项目查看会话和运行状态，预览回复，搜索、置顶或归档会话，并在当前终端恢复 Pi。

- 克隆仓库后运行 `./bin/pi-center --demo`，即可用示例会话试用预览、搜索、置顶和归档。
- 克隆仓库，在 Node.js 20 或更新版本的环境中运行 `./install.sh`，然后执行 `pi-center`。
- 按 `Enter` 预览，小写 `o` 恢复独立会话，大写 `P` 打开或导入到已安装的 Paseo，按 `?` 查看快捷键。
- 安装后重启已打开的 Pi 会话，或执行 `/reload`，以加载实时状态扩展。

## License

[MIT](LICENSE)
