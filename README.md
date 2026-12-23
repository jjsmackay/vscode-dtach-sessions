<p align="center">
  <img src="media/logo.png" alt="dtach Sessions" width="96">
</p>

<h1 align="center">dtach Sessions</h1>

<p align="center">
  <b>Terminal sessions that survive the disconnect.</b><br>
  Run your shells under <a href="https://github.com/crigler/dtach">dtach</a>, list them in the sidebar, reattach in a click.
</p>

---

Your SSH link drops or you reload the window, and the shell you had running is
gone along with whatever it was doing. dtach Sessions keeps it alive: every
terminal runs under dtach, shows up in the sidebar, and reattaches right where
you left off. The program inside never notices you were gone, which makes this a
good home for a long-running coding agent like Claude.

## Why dtach

dtach does one thing: it holds a program on a detachable pty and gets out of the
way. No status bar, no window manager, no config language. This extension leans
on that restraint.

Attaching a session runs `dtach -a` in an ordinary integrated terminal, so
selection, copy, scroll, and search behave like any other VS Code terminal.
Nothing is redrawn through a webview or a PTY proxy. The extension runs on the
**remote** extension host, next to your sockets and the dtach binary, so nothing
about the terminal round-trips a UI over the wire.

## Quick start

1. Install dtach on the remote host (`apt install dtach`, `brew install dtach`,
   or build from source).
2. Install the extension on that host (see [Installing](#installing)).
3. Open the **dtach Sessions** view in the activity bar and press **+**. Name the
   session; a terminal opens running your shell under dtach.
4. Close the window, drop your SSH connection, reload VS Code. The sessions you
   had attached reattach on their own; any other session is a click away.

Point `dtachSessions.startupCommand` at `claude` (or any program) to launch it
automatically in every new session.

> The extension host does not source your `.bashrc`, so dtach may not be on its
> `PATH`. If sessions fail to open, set `dtachSessions.dtachPath` to an absolute
> path like `/home/you/.local/bin/dtach`.

## The session list

The sidebar lists every `.dtach` socket in `dtachSessions.socketDir` (default
`~/.dtach-sessions`), most recently active first. Each row shows how long ago the
session last did something. A session with a terminal open in the current window
is marked **attached** and gets a green icon; detached rows are dimmed so you can
tell at a glance which sessions this window is actually driving.

Clicking a row attaches the session. If a terminal for it is already open, VS
Code focuses that one instead of stacking a second client on the socket. The list
refreshes when you create a session, when the view becomes visible, and on the
title-bar refresh button.

### Reattach on startup

When a window opens, after a reload or a full restart, it reattaches the sessions
that were attached in it when it closed. Detaching a session or closing its tab
takes it off that list. A session whose dtach process is gone is not restarted;
click it to restart it in place. Set `dtachSessions.reattachOnStartup` to `false`
to start every session detached instead.

VS Code never restores session terminals itself. Left to it, a full restart
brings back the tab and its old output but runs a plain shell in it, not dtach.

### Sessions that outlived their dtach process

A socket file survives a dtach process that dies without cleaning up — most
often a host reboot, but also an OOM kill or a `kill -9`. Those rows stay in the
list, and clicking one **restarts the session in place**: a fresh dtach server on
the same socket, under the same name and id, re-running `startupCommand`. The
previous session's output is gone (it lived in the process that died); you get
told once. The new shell opens in the folder the old one was last seen in
(recorded on create, attach, window open, and by the Claude status hook), or at
the default if that folder no longer exists. Everything else about the row is
unchanged. Rows like these also
stop reporting a stale Claude status, so a session cannot sit in the sidebar
showing an amber "waiting" bell that nothing is waiting on. Linux hosts only.

## Commands

Available from a row's inline icons, its right-click menu, the view's `…` menu,
or the command palette (search "dtach Sessions").

| Command | What it does |
| --- | --- |
| **New Session** (`+`) | Prompt for a name and open a fresh shell under dtach. |
| **Attach** | Open (or focus) a terminal for the session. A session whose dtach process is gone (host reboot, OOM kill) is restarted in place instead. |
| **Switch Session** | Fuzzy-find and attach a session without leaving the keyboard. |
| **Open in Detach Session** | Right-click a folder in the Explorer: pick a listed session to attach, or type a name (defaults to the folder) and create a new one rooted there. Multiple sessions per folder are numbered like **+**. |
| **New Session Here** | Right-click a session row: create a fresh sibling rooted in that session's current working directory (resolved the same way as Restart), joining its name family. |
| **Rename** | Move the socket and relabel the row and its terminal. The live session survives. |
| **Detach** | Close this window's terminal but leave the dtach server running. **Detach All** in the `…` menu does it for every attached session. |
| **Restart** | Terminate the server and open a fresh shell under the same name, re-running `startupCommand`. Scrollback does not survive. Confirmed inline: the row turns into `Restart?` with ✓ and ✕ buttons. |
| **Reap Stale Clients** | Clear orphaned dtach clients wedged on a socket (see below). |
| **Copy Socket Path** / **Copy Attach Command** | Grab either for scripting or a plain SSH session. |
| **Kill** | Terminate the server and remove its socket. Confirmed inline: the row turns into `Kill?` with ✓ and ✕ buttons, and reverts by itself after 5 seconds. Select several rows to kill them together, or use **Kill All Sessions**; both of those confirm in a dialog. |
| **Show Claude Status** | `…` menu toggle for `dtachSessions.showClaudeStatus`; ticked when on. |
| **Open Socket Folder** | `…` menu: open the socket directory (sockets, `status/`, `cwd/`) in a new window. |

Sockets are named `<prefix><name>_<hash>.dtach`. The trailing `_<hash>` is a
stable id, so a rename moves the socket without losing track of the process, and
a kill resolves the process by id rather than by name. Renamed sessions never
end up orphaned.

### Reaping stale clients

A dtach client that outlives its terminal (you closed the window, the SSH link
dropped) can wedge on the socket. Two clients then share one pty with no redraw
buffer, and the wedged one ignores `SIGTERM`, so your next attach lands on a live
cursor over a blank screen. By default an attach reaps these orphans first
(`dtachSessions.reapStaleClientsOnAttach`) so the new client owns the socket
cleanly. Reaping only ever kills clients; the session and whatever it runs keep
going. Linux hosts only.

## Coding agents and live Claude status

Running an agent CLI under dtach means it survives the disconnects that would
otherwise kill a foreground process. dtach Sessions adds a status channel on top
of that for [Claude Code](https://claude.com/claude-code).

Run **dtach Sessions: Install Hooks** once (from the view's `…`
menu, the Command Palette, or the one-time prompt). It wires a small forwarder
into `~/.claude/settings.json`, merging alongside any hooks you already have;
**Uninstall Hooks** removes only its entries. Each session row
then reflects what its Claude is doing:

| State | Row shows | Meaning |
| --- | --- | --- |
| working / tool | spinner + `working` or `tool: <name>` | Claude is processing your turn. |
| waiting | amber bell (grey when detached) + `waiting` | Claude needs you: it is blocked on a tool-permission decision, or its turn ended on a marked ask (see below). |
| done | green check + `done` | Claude finished its turn. Your move. |
| idle | plain row, age only | A fresh or quiet session. |

The bell means Claude is genuinely blocked on you, so the
**activity-bar badge** counting waiting sessions stays trustworthy even with the
view collapsed. An idle prompt (Claude waiting ~60s after a finished turn) leaves
the row on `done` rather than ringing. On a detached row both the
`done` check and the `waiting` bell mute to grey with the dimmed label. A
detached waiting session still counts in the activity-bar badge.

### Terminal tab colours

An attached session's terminal tab takes the same state: its text is amber while
the session is waiting, green when it is done, and the default colour otherwise.
It updates with the sidebar hidden. Set `dtachSessions.colorTerminalTabs` to
`false` to turn it off; that applies straight away.

The colour follows `dtachSessions.showClaudeStatus`. Turning that on takes a
window reload before rows and tabs update live.

Only the text is coloured, so there is nothing to see where VS Code shows no
text:

- A lone terminal, because VS Code hides the tab list until there are two
  (`terminal.integrated.tabs.hideCondition`).
- A tab list narrowed to icons.

The selected tab shows VS Code's own selection colour while the tab list has
keyboard focus. Terminals in the editor area follow
`workbench.editor.decorations.colors`. A tab the extension can't tie to its
session for certain keeps the default colour.

### Ask markers

A turn that ends on a question is a block on you too, but Claude Code's default
output doesn't mark one, so by default it shows as `done`. If your output style
flags a question with a fixed marker at the start of a line, list that marker in
`dtachSessions.claudeAskMarkers` (for example `["🟨"]`). A finished turn whose
final message has a line starting with a marker (after optional indentation)
then shows the bell until your next prompt. A marker after other text on the
line, or after a list bullet (`- 🟨`), doesn't count. An emoji's variation
selector (U+FE0F) is ignored, so `⚠️` and `⚠` match each other.

The extension mirrors the list to `status/ask-markers.json` in the socket
directory, where the forwarder reads it, so a change applies to the next turn
without reinstalling the hooks. After upgrading the extension, re-run **Install
Claude Status Hooks** to pick up the new forwarder.

The row's relative time becomes activity-relative while status is available
(time in state, or how long since Claude last acted) instead of the socket's
mtime. Sessions already running Claude pick up status after a restart, since
Claude reads its hooks at session start.

Linux hosts only, and the forwarder needs `python3` on the host. See the
[status note](#status-showclaudestatus) for how correlation works.

## Configuration

**Open Settings** in the view's `…` menu jumps straight to these.

| Setting | Default | Description |
| --- | --- | --- |
| `dtachSessions.socketDir` | `~/.dtach-sessions` | Directory holding the sockets (`~` expands to home). Created on first session. |
| `dtachSessions.socketPrefix` | *(empty)* | Filename prefix; files are `<prefix><name>_<hash>.dtach`. See the migration note below. |
| `dtachSessions.startupCommand` | *(empty)* | Command run inside a session's shell on create (not reattach), e.g. `claude`. |
| `dtachSessions.redrawMethod` | `winch` | `-r` value on attach and create. One of `winch`, `ctrl_l`, `none`. See note below. |
| `dtachSessions.dtachPath` | `dtach` | Path to the dtach binary; set an absolute path if it is not on `PATH`. |
| `dtachSessions.reflectProcessTitle` | `true` | Let the running program's title drive the terminal tab (e.g. an agent CLI's live status). The session name still labels the sidebar row. Set `false` to pin the session name on the tab. |
| `dtachSessions.showClaudeStatus` | `true` | Show a Claude instance's live run-state (working / tool / waiting / done / idle) on each row. Needs the status hooks. Linux only. |
| `dtachSessions.colorTerminalTabs` | `true` | Colour an attached session's terminal tab text by its Claude run-state: amber when waiting, green when done. Needs `showClaudeStatus`. See [Terminal tab colours](#terminal-tab-colours). |
| `dtachSessions.claudeAskMarkers` | `[]` | Line-start markers that flag a finished Claude turn as an ask, showing `waiting` instead of `done` (e.g. `["🟨"]`). Empty is off. Machine-scoped. See [Ask markers](#ask-markers). |
| `dtachSessions.reapStaleClientsOnAttach` | `true` | Reap orphaned dtach clients before attaching so the new client redraws cleanly. Disable if you deliberately attach one session from several windows. Never touches the session itself. Linux only. |
| `dtachSessions.reattachOnStartup` | `true` | Reattach, when the window opens, the sessions that were attached in it when it closed. Sessions whose dtach process is gone are left for you to click. |

## Requirements

- **dtach** on the remote host.
- For **Kill**: `lsof` (preferred) or `pgrep`. Kill finds the owning process with
  `lsof -t <socket>`, falls back to `pgrep -f`, then removes the socket. With
  neither available it removes the socket without confirming the process is gone,
  so a live session could be left orphaned; on any Linux host that has dtach at
  least one of these is effectively always present.
- For **live Claude status** (optional): `python3` and a Linux host, since the
  forwarder reads `/proc`. Other hosts show no status and everything else works.

## Installing

Build the `.vsix`:

```sh
npm install
npm run compile          # tsc -p ./  ->  out/
npx @vscode/vsce package # -> dtach-sessions-<version>.vsix
```

Then, in a Remote-SSH window, open the Command Palette, run **Extensions:
Install from VSIX…**, and pick the file. VS Code uploads and installs it on the
remote host. Reload the remote window. Tagged builds are also attached to the
[GitHub releases](https://github.com/jjsmackay/vscode-dtach-sessions/releases).

## Notes and trade-offs

Some behaviour is inherent to running programs under a detached pty. None of it
harms the program itself.

### Redraw (`redrawMethod`)

`winch` repaints on reattach only when the terminal size differs from the size at
detach, so reattaching at the same size can leave a TUI blank until the next
resize. `ctrl_l` forces a redraw regardless of size, but it sends a literal
Ctrl-L, which some TUIs (Claude among them) read as a clear-screen keystroke.
Pick the trade-off that suits you.

### Reload and restart (`reattachOnStartup`)

A reload closes session terminals and reattaches them, rather than letting VS
Code keep them. The redraw repaints the current screen, which is all a TUI like
Claude needs, but VS Code's scrollback for the tab, the tab order and any splits
start fresh. dtach keeps no scrollback of its own.

### Terminal title (`reflectProcessTitle`)

VS Code only honours an escape-set tab title from a process it recognises as an
agent CLI (Claude Code, Copilot, Gemini), so the extension cannot seed the tab
itself. Resume an idle agent and the tab shows the session-name fallback until
the agent next changes state and re-emits its title.

Separately, an agent CLI running under dtach may log a VS Code IPC error and lose
editor integration after you reattach from a different window: dtach freezes the
program's environment at creation, so the `VSCODE_IPC_HOOK_CLI` socket it
inherited goes stale. Set `reflectProcessTitle: false` to just pin the session
name on the tab.

### Status (`showClaudeStatus`)

The forwarder maps each Claude session to its row by walking `/proc` from the
firing hook up to the dtach master, then reading the socket path and its
`_<hash>` id from that process's command line. Status follows a session across
rename and reattach, and works for sessions created outside the extension. It is
a no-op when nothing runs under dtach, so the host-global hook stays harmless to
your other Claude sessions. A session that exits without a clean stop (a crash, a
killed connection) decays from `working` back to its age after a couple of
minutes instead of sticking. Sessions whose socket predates the `_<hash>` scheme
show no status.

### Socket prefix migration

The default `socketPrefix` is now empty (it was `.claude-`). Sockets from older
versions are named `.claude-*.dtach` and will not appear under the new default.
Set `dtachSessions.socketPrefix` back to `.claude-` to keep seeing them, or kill
and recreate those sessions under the new naming.

## Verifying a build

### Automated

`npm test` launches a real VS Code under a virtual display, loads the extension
from `out/`, drives its commands and checks both the sidebar rows and the host
(dtach processes, sockets, `/proc/net/unix`, status files). It runs against a
throwaway `HOME`, so your own sessions and `~/.claude/settings.json` are never
touched. Linux only. It needs `dtach`, `python3`, `lsof` and `xvfb`, plus the
libraries Electron needs to start (package names for Debian 13 and Ubuntu
24.04; GitHub's runners already have the libraries):

```sh
sudo apt-get install dtach python3 xvfb libnss3 libatk-bridge2.0-0t64 libgtk-3-0t64 \
  libgbm1 libasound2t64 libxss1 libsecret-1-0 libxkbfile1
xvfb-run -a npm test                         # current stable VS Code
VSCODE_VERSION=1.90.0 xvfb-run -a npm test   # the engine floor
```

Or skip the host setup and run it in Docker, from the image in
`test/Dockerfile` (Debian 13, Node 24 and everything above):

```sh
npm run test:container                          # current stable VS Code
VSCODE_VERSION=1.90.0 npm run test:container    # the engine floor
```

The repo is mounted into the container, so either way the first run downloads
VS Code into `.vscode-test/` and later runs reuse it. CI runs the container on
every pull request against both versions. In the container, dtach and the
extension see the container's `/proc` and process tree rather than a real
Remote-SSH host's, which is one more reason the manual checks below stay.

It covers these checks:

- **1.** **+** → `web` creates `~/.dtach-sessions/web_<hash>.dtach`, opens a shell, and
  a `web` row appears with a relative age.
- **2.** Click the row: the terminal is a dtach `-a` client and the row reads as
  attached. Detach keeps the session alive.
- **3.** With `startupCommand` set, a freshly created session auto-runs it; a later
  attach does not.
- **4.** Rename `web` → `api`: the socket becomes `api_<hash>.dtach`, the row
  relabels, and the session stays live.
- **5.** Kill `api`: the process is gone (`pgrep -f _<hash>.dtach` finds nothing) and
  the socket is removed. Renaming did not orphan it.
- **7.** Select several rows → Kill, or Kill All from the `…` menu: a dialog
  confirms, then all gone; dismissing it kills nothing.
- **9.** Kill a session's dtach process without removing its socket
  (`pkill -9 -f _<hash>.dtach`): the row keeps listing, any Claude status badge
  on it clears, and clicking it opens a working shell on the same
  `_<hash>.dtach` socket with a one-line notice — no warning about
  `dtachSessions.dtachPath`.
- **10.** Right-click a folder with no session: the QuickPick shows only "New
  session"; accepting the prefilled name creates it, rooted there. Right-click
  again: an **Attach** row for it now appears above "New session"; picking
  "New session" a second time creates `<folder>-2`. Edit the input to a custom
  name before accepting "New session": the Attach row(s) stay visible and
  selectable throughout.
- **11.** Click Kill on a row: no dialog; the row reads `Kill?` with ✓ and ✕. ✕
  restores it, and so does waiting 5 seconds. Arm it again, then click Kill on
  another row: the first reverts and the second is armed. ✓ kills it. Restart
  arms the same way (`Restart?`); rename an armed row before confirming and ✓
  still acts on the renamed session.

Plus Install and Uninstall Hooks: install is idempotent and
uninstall leaves other hooks alone. And the bundled forwarder, run on Stop
under a real dtach master, records `waiting` only for a final message with a
line starting with a configured ask marker, and `done` otherwise.

And terminal tab colours: the colour each tab gets as status files change, that
only the session's own tab is coloured, and that the setting turns it off.

And Detach All (every terminal closes, every master survives) and the Show
Claude Status menu toggle.

### Manual

What a test can't see. Run these against a packaged build on a Remote-SSH host:

- **2.** Click a row: a live TUI renders immediately and the row's icon is green.
- **4.** Renaming an attached session relabels its terminal tab.
- **6.** With two sessions attached, reload the remote window: both reattach, each
  once, and focus stays put. Fully close and reopen VS Code: the same, with no
  plain-shell tab left behind for either session. Detach one first and only
  the other comes back.
- **8.** Drag-select and right-click copy work natively in the attached terminal.
- **Dimming.** Detached rows are dimmed; a detached row that is waiting shows
  a grey bell, which turns amber on attach.
- **12.** Set `dtachSessions.claudeAskMarkers` to `["🟨"]` and re-run Install
  Claude Status Hooks. A Claude turn ending in a line that starts with 🟨 shows
  the amber bell and bumps the activity-bar badge; a plain turn shows `done`;
  the next prompt clears the bell.
- **13.** Attach two sessions running Claude and hide the Sessions view. A
  permission prompt in one turns its terminal tab text amber; answering it
  returns the tab to the default colour; a finished turn turns it green. Other
  terminals stay uncoloured. Turn `dtachSessions.colorTerminalTabs` off and the
  colours clear; turn it back on and they return.
- **14.** Run Claude in a session whose shell is in a project folder (not the
  workspace root), with `startupCommand` set to `claude`. Reboot the Remote-SSH
  host, reconnect and click the session's row: it restarts with Claude running
  in that project folder.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT
