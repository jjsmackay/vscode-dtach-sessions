# dtach Sessions

Minimal VS Code extension: lists [dtach](https://github.com/crigler/dtach)
sockets in a sidebar and attaches to them in native integrated terminals (no
webview/PTY proxy). Runs on the **remote** extension host (Remote-SSH), where
the sockets and binary live. See `README.md` for features, config, and
acceptance checks.

## Commands
```sh
npm run compile   # tsc -p ./  ->  out/   (also runs on vscode:prepublish)
npm run watch     # tsc -watch
npx @vscode/vsce package   # -> dtach-sessions-<version>.vsix
```
No test suite; verify against the acceptance checks in `README.md`.

## Architecture
- `src/extension.ts` — command handlers + orchestration (create/attach/rename/
  kill/detach/copy), terminal creation, `activate()` command registration.
- `src/provider.ts` — `DtachTreeProvider` (tree rendering), `config()`, and the
  socket/name utilities: `displayName`, `hashOf`, `findTerminalForSocket`,
  `socketFromTerminal`, `relativeAge`. Also the Claude-status read side:
  `readStatuses` and `statusLabel` (with staleness decay).
- `scripts/claude-status-hook.py` — the bundled Claude hook forwarder (shipped in
  the `.vsix`; copied to `~/.dtach-sessions/hook` on install). Stand-alone; no
  knowledge of VS Code config.
Shared helpers belong in `provider.ts`; command flow stays in `extension.ts`.

## Workflow
- Feature work is spec-first via **OpenSpec**: proposals/specs/tasks live in
  `openspec/changes/<change>/`. Use the `opsx:*` skills (propose/apply/archive).
- Git: branch session work, squash-merge onto the feature branch before upstream.
- **One commit per change on `main`.** Each archived OpenSpec change lands as a
  single squashed commit (subject = the change's headline, `openspec: <change>`
  footer folding in its propose/impl/refactor/archive steps). `chore(release)`
  bumps stay as standalone commits so version boundaries remain legible.
- Branching, PR titles and bodies, releases: see `CONTRIBUTING.md`. Open the PR
  with `gh pr create`; merge with `gh pr merge --squash`. The PR body becomes
  the squash commit message: keep it to what `git log` needs and put extra
  context in a follow-up PR comment.

## Gotchas
- The extension host does **not** source `.bashrc` — `dtach` may not be on PATH;
  that's why `dtachSessions.dtachPath` exists.
- Socket names are `<prefix><name>_<hash>.dtach`. The `_<hash>` is a
  rename-invariant id: rename moves the socket keeping the hash; kill resolves
  the process by hash so renamed sessions aren't orphaned.
- Session terminals are **`isTransient: true`** (set once, in
  `showOrCreateTerminal`): VS Code neither revives them after a full restart nor
  reconnects them after a reload. Left persistent, a restart revives each one as
  a **plain shell** in the old tab with its scrollback replayed. It has a new pid,
  no `shellArgs`, and no API name under `reflectProcessTitle`, so nothing can
  identify it. Instead, `workspaceState` holds an ordered **attached-sockets
  list**, and `reattachOnStartup` (setting of the same name, default on)
  reattaches each entry on activate through the normal fresh-attach path (reap
  included, `show` false so focus isn't stolen). Live sessions only: a dead entry
  is pruned, never restarted, because a restart would replay `startupCommand`
  unasked on every reboot. The list must survive the window closing, so
  `onDidCloseTerminal` removes an entry only when `exitStatus.reason !==
  TerminalExitReason.Shutdown`. That's the API's own marker for "the window went
  away" versus a tab close, Detach, or the client exiting. Trade-off: a reload
  loses VS Code's scrollback, tab order and splits; the `-r` redraw repaints.
  This replaced a `socket→pid` map plus reload reconciliation (reload used to
  keep the pty but strip `shellArgs`); `migrateLegacyPidMap` seeds the list from
  that old key once.
- `findTerminalForSocket` queries `vscode.window.terminals` live, then falls back
  to the in-memory registry, which only covers **rename-while-attached**: the
  live terminal's args still name the old socket.
- `dtachSessions.reflectProcessTitle` (default on) creates attach terminals
  **without** a fixed name so the program's title drives the tab; an API name's
  title source would otherwise override it. VS Code only honours an escape-set
  title from a detected agent CLI, so we can't seed the tab — instead dtach is
  launched via `bash -c 'exec -a "$0" "$@"' <name> <dtachPath> <args…>` so its
  `argv[0]` is the session name (VS Code reads `argv[0]` for the pre-title
  fallback). The socket stays a standalone `.dtach` arg so `socketFromTerminal`
  still matches.
- VS Code has no terminal-rename API. With `reflectProcessTitle` on, rename only
  re-keys the registry (the live attach survives the socket move by inode); with
  it off, rename disposes and recreates the terminal under the new name.
- Attached rows use a baked-green SVG (`media/terminal-green.svg`), not a
  recoloured codicon: VS Code washes codicon colour out on row selection. The
  blue detach/pause inline icon (`media/pause-blue.svg`) is baked for the same
  reason — inline action icons aren't per-command themeable.
- `SessionItem.contextValue` encodes attach state (`dtachSession-attached` /
  `dtachSession-detached`) so the per-row inline icons can swap: play (attach)
  on detached rows, pause (detach) on attached rows. Restart and Kill show on
  both via a `viewItem =~ /^dtachSession-/` clause. Existing context-menu
  entries gate on `view ==` (not `viewItem`), so they're unaffected by the split.
- Restart = confirm → `killOne` → `createSession(name)`: it composes the kill
  and create paths (fresh hash, fresh terminal, re-runs `startupCommand`); the
  dtach server and its scrollback do not survive.
- Stale-client reaping (`reapStaleClientsOnAttach`, default on): a dtach master
  tees its pty to **every** client under one shared winsize with no retained
  buffer, so a wedged client leaves a later attach on a cursor over a blank
  screen. The wedge is almost never a *dead* terminal: when the pty master
  closes, the client gets SIGHUP and exits by itself (rarely it deadlocks in its
  SIGHUP handler's `printf`). The common case is a terminal that still exists
  but **isn't drained** (ptyHost keeping a closed window's pty for reconnection,
  sshd on a stalled link), so the client blocks in `write()` to its tty. Kills
  must be **`SIGKILL`** because that blocked client ignores `SIGTERM`; this is
  why `killOne` uses `kill -9`. Detection is by **terminal state, not
  ownership**: `staleClientPids` takes the socket's clients (via
  `pgrepSocketCommand`, then `isDtachClient`) and keeps those
  `clientTerminalStates` (`provider.ts`) reads as `gone` (`fd/0` →
  `/dev/pts/N (deleted)`) or `stuck` (`wchan` = `wait_woken` with `wchar` in
  `io` unchanged at **every** one of 5 samples 500 ms apart; sampling stops
  early once no candidate is still blocked). One short window isn't enough:
  ptyHost stops reading a pty while a renderer is behind on a burst, which looks
  the same briefly. Clients that are a live terminal in **this** window are
  always spared (this window is draining them). Unreadable ⇒ live.
  **`-A` forks, and both halves keep the argv**: the master daemonises onto
  `/dev/null`, the parent stays on the terminal as a client. So a terminal
  that created or restarted a session holds an `-A` client, and a bare-`-a`
  filter misses it; `isDtachClient` / `classify_dtach` decide `-A`/`-c` by
  stdin (pts ⇒ client, else or unreadable ⇒ master, so never reaped). The old rule (every client except this window's
  `term.processId`) went because a second front end exists: it would
  `SIGKILL` a live Termux client on every VS Code attach. pts reuse can't mask a
  `gone` orphan: it holds the slave open, so the kernel can't free the index.
  Don't reach for `/proc/<pid>/syscall`: Yama's default `ptrace_scope=1`
  refuses it to a non-ancestor, which the extension host always is. Trade-off:
  a phone on a stalled link reads as stuck and gets dropped (its screen was
  frozen anyway). Reap fires only on the create-fresh branch of
  `showOrCreateTerminal` (making it and the attach path async), never on
  reuse; `createSession` passes `reapOnCreate` false since a new socket can't
  have clients. Reaping only kills clients — master and socket survive. Manual
  `Reap Stale Clients` (row) / `Reap All Stale Clients` (view title) cover the
  already-attached blind spot. Linux `/proc` only.
- **Shell companion `dts`** (`scripts/dts.py`, stdlib Python, installed to
  `~/.local/bin/dts` by Install Shell Companion) is a second front end
  with **no IPC**: both sides honour one on-disk contract, and the rules are
  duplicated in Python, not shared, so a change to any of them must land in
  both. The contract is: socket naming `<prefix><name>_<6-hex>.dtach`, with the hash
  **unique across `socketDir`**, not per name (kill, liveness and status all
  match on the hash alone, so a reused hash makes `kill` take out both
  sessions; `freshSessionHash` / `fresh_hash` also skip a leftover status
  file); status
  from `status/<hash>.json` with `effectiveState` decay and dead ⇒ none;
  liveness via `/proc/net/unix` `St 01` rows matched on the `_<hash>.dtach`
  suffix (`socketIsBound`); the gone-or-stuck stale rule above; and kill =
  `SIGKILL` master + clients, then remove socket + status file. `dts` resolves
  pids by scanning `/proc/*/cmdline` in-process, so it can't self-match the way
  a `pgrep -f` in a shell does. Settings reach it through
  `$XDG_CONFIG_HOME/dtach-sessions/config` (default `~/.config/…`; flat
  `key=value`, user-level values only), which `onCompanionSettingsChanged`
  rewrites while our `dts` is installed; `DTS_*` env overrides the file. Both
  files live in the XDG places, **not** under `~/.dtach-sessions` (that's the
  default `socketDir`, for sockets and status only — the hook there predates
  this). `~/.local/bin` is shared, so ours is recognised by `DTS_MARKER` (the
  first docstring line of `dts.py`; keep them in step): Install refuses to
  overwrite a foreign `dts` and Uninstall won't delete one. `dts new` runs `dtach -n` then **types** `startupCommand`
  with `dtach -p`, rather than `$SHELL -c '<cmd>; exec $SHELL'`, for parity with
  `sendText`: the command lands in an interactive shell's history, and Ctrl+C
  returns to that shell rather than to a different outer process. The `-c` form
  is only a fallback for a dtach without `-p`. The session shell is a **login
  shell** (`$SHELL -l`): a non-interactive `ssh host 'dts new …'` hands `dts` a
  bare PATH, and a non-login shell reads only `.bashrc`, so `claude` (commonly in
  `~/.local/bin`, added by `.profile`) was "command not found". VS Code terminals
  inherit the server's full env, so the extension doesn't need this. For the
  same reason (no tty ⇒ sshd sets no `TERM`) `session_env` defaults a missing or
  `dumb` `TERM` to `xterm-256color` + `COLORTERM=truecolor`, VS Code's values:
  a session's TERM is fixed at creation, so without it the session never has
  colour, whoever attaches. `dts a`'s restart in place unlinks the
  dead socket first, because `dtach -n` (unlike `-A`) refuses an existing path.
  Upgrading the extension needs **Install Shell Companion re-run** to copy the
  new `dts`, same as the hook.
- Live Claude status (`showClaudeStatus`, default on) is hook-driven, not from
  PTY/transcript scraping. The bundled `scripts/claude-status-hook.py` forwarder
  is merged into every lifecycle event in `~/.claude/settings.json` by the
  Install command (idempotent; ours is recognised by the `HOOK_PATH` substring,
  so Uninstall is surgical). It runs host-global for **every** Claude on the box;
  it correlates to a session by walking `/proc` ppids to the dtach master and
  reading the `*.dtach` socket from its cmdline (the same standalone-arg the
  `exec -a` launcher preserves — `argv[0]` relabelling doesn't hide it), then
  writes `<socketDir>/status/<hash>.json` atomically. No `.dtach` ancestor ⇒
  cheap no-op. Status is carried in the row **description**, separate from the
  `contextValue` attach-state split above — run-state and attach-state compose
  on a row without either suppressing the other. Provider decays stale
  `working`/`tool` (not `waiting`/`done`) to age so a crashed Claude doesn't
  stick. The install **nudge** is gated on `~/.claude/` existing (the "runs
  Claude" signal — PATH is unreliable on the extension host) + not-installed + a
  `globalState` dismissal flag.
- The forwarder's event→state decision lives in one pure `resolve(event,
  payload)` (testable without `/proc`): `Stop`→`done`, `SessionStart`→`idle`,
  prompts/tool as before. **`Notification` is classified by its stdin
  `notification_type`** — only `permission_prompt` raises `waiting` (the amber
  bell); `idle_prompt` (auto-fires ~60s after a finished turn) and every other
  subtype return `None`, leaving the recorded state untouched so a finished
  session stays `done`. This keeps the bell = "genuinely blocked", so the
  activity-bar waiting count is trustworthy. Reads the subtype from the stdin
  payload (single hook registration — no per-matcher entries, so install/
  uninstall are unchanged). An extension upgrade needs **Install Claude Hooks
  re-run** to copy the new forwarder to `~/.dtach-sessions/hook`.
- Status presentation derives from one `effectiveState(status)` (decay applied
  once) so the badge, icon, and time can't disagree. Icon: `loading~spin`
  codicon for working/tool (motion is the cue, so the codicon-colour wash on
  selection is moot — that's *why* a spinner works where a coloured codicon
  wouldn't); baked amber bell `media/state-waiting.svg` for waiting (colour IS
  the signal, so it must be a baked SVG like `terminal-green.svg`); `$(check)`
  themed codicon for `done` — here colour is *not* load-bearing (a check's
  meaning rides on its shape), so a themed codicon is fine despite the selection
  wash, keeping `media/` lean; it is `charts.green` when attached and
  `disabledForeground` when **detached**, so a finished-and-dormant row recedes
  with its dimmed label — whereas the urgent waiting bell stays full-strength
  when detached; the attached/plain terminal icon at rest. `waiting` and `done` don't decay (both are legitimate resting states —
  `done` persists until the next prompt). The row's relative time is
  `relativeAge(status.ts)` when a status exists (activity-relative — tracks the
  agent), falling back to socket `mtimeMs` otherwise; the tooltip keeps the
  honest mtime "last modified".
- Session **liveness** (`alive` on `DtachSession`) comes from one in-process read
  of `/proc/net/unix` (`readBoundSockets`), joined per row in `listSessions`:
  `st.isSocket()` only asks whether the file is a socket, and a master that dies
  abnormally (host reboot, OOM, `kill -9`) leaves it behind — a clean exit
  unlinks. Only listening rows (`St 01`) count, since a path is also recorded for
  each accepted connection and a client wedged on a dead socket would otherwise
  read as alive. It is read per-refresh, not once at activate, or it goes stale
  the moment a master dies mid-session. An unreadable table ⇒ everything alive,
  collapsing to pre-liveness behaviour (Linux `/proc` only, like the reaper).
  Rejected: a `connect()` probe (touches a live master, which tees one pty to
  every client under a shared winsize, on every refresh); `pgrep -f` (matches any
  cmdline mentioning the path — including the shell doing the match); `ss -lx`
  (an exec and an iproute2 dep for what `/proc` hands over); `/proc/stat` `btime`
  vs socket mtime (catches only reboot-stale, not a mid-session OOM kill).
  A path is **not** always recorded as dtach was given it: `sun_path` caps a unix
  address at 108 bytes, so dtach `chdir`s to the socket's directory and binds the
  bare basename when the path is longer. Short paths (the default socketDir) show
  absolute, long ones show basename-only. The recorded path is also the one at
  **`bind()` time**: a rename moves the file but not the kernel entry, so a
  current-path match read every renamed session as dead (and clicking it ran a
  bogus restart-in-place that typed `startupCommand` into the live session).
  Hence `socketIsBound` matches any entry whose file name ends in the socket's
  `_<hash>.dtach`, covering both forms and any rename; only hashless sockets fall
  back to absolute path or basename. Safe because the hash is per session and
  kept across rename, and it errs toward "alive" (pre-liveness behaviour).
  Related: `lsof -t <socketpath>` returns **empty for a live unix socket** (a
  path arg doesn't match one — that needs `-U`), so the `lsof -t … || pgrep …` in
  `resolvePidsCommand` always falls through to pgrep; the comment there claiming
  lsof is primary is wrong, behaviour is not.
- A dead socket is **restarted in place** on attach, not reported: `dtach -A`
  re-binds a stale path, so the session keeps its name and `_<hash>` — and with
  them its status file and pid-registry key. Deliberately not routed through
  `restart`, which mints a fresh hash and socket and would orphan the status
  file; and cwd is *not* preserved, because `sessionCwd` reads it off a live
  process (the master's shell child, via `lsof`) and there isn't one. Branching
  **before** the terminal is created is also what fixes the
  `dtachSessions.dtachPath` misdiagnosis: `dtach -a` on a dead socket exits in
  milliseconds with `Connection refused` *and* status 0, so it fell inside
  `maybeWarnLaunchFailure`'s exit-code-blind fast-close window. With no doomed
  terminal, that warning needs no change to mean what it says. There is
  deliberately **no** dead row state, Revive command, or Remove Dead command:
  the distinction stopped being load-bearing once clicking worked, `Kill` already
  removes a stale socket, and a reboot adds no rows.
- The `-A` master launch is sole-sourced in **`launchMaster`** (arg vector +
  `startupCommand` replay), shared by `createSession` and attach's restart
  branch; neither reaps (a new socket has no clients, a masterless one can't
  either). `refreshWhenReady` polls **`socketIsBound`**, not `fs.existsSync` —
  on the restart path the socket file is what *survived*, so an existence probe
  passes instantly and refreshes before dtach re-binds.
- `attach` is not the only `-a` launch: **`rename`** with `reflectProcessTitle`
  off disposes and relaunches `-a`, and a terminal matched by
  `findTerminalForSocket` does **not** prove a live master — so it skips the
  relaunch when the session is dead (a rename must not start a process). Those
  two, plus `createSession`, are every path reaching `trackTerminal`, i.e. every
  path that can trip the fast-close warning. `copyAttachCommand` still hands out
  `-a` for a dead socket on purpose: it copies an *attach* command, and a `-A`
  would silently create a session instead.
- `findTerminalForSocket` ignores terminals whose **process has exited**
  (`exitStatus !== undefined`) — VS Code keeps those in `window.terminals` until
  the tab is closed. A dtach client cannot outlive its master, so a session
  OOM-killed mid-session is guaranteed to have an exited terminal still matching
  its socket, and reusing it would `show()` a dead tab and skip the
  restart-in-place. Every other caller wants this too: an exited terminal isn't
  "attached", holds no reapable client pid, and can't be renamed into.
- Status suppression for a dead session happens in **`statusFor`** — the one join
  every consumer passes through — so the row badge, row icon, `countWaiting`
  badge, and `status` sort order cannot disagree, and a pre-reboot `waiting` can't
  leave a bell nothing is waiting on. It leaves the status *file* alone
  (`removeStatus` fires on kill, where intent is explicit), so the deliberate
  no-decay rule for `waiting`/`done` is untouched.
- Detached rows are dimmed via a `FileDecorationProvider`
  (`DetachedRowDecorations`), **not** a `TreeItem` treatment (VS Code has none):
  it tints the row **label** only and leaves `iconPath` untouched — so a detached
  session that needs you keeps its full-strength amber bell on a dimmed name.
  Decorations key off `TreeItem.resourceUri`, so each row gets a **synthetic**
  `dtach-session://<hash>` URI (`sessionResourceUri`) used purely as a key — a
  real socket path would hijack label/icon derivation (file-icon theme +
  filename). The provider holds a uri→session map re-keyed in `getChildren` via
  `sync()`, which fires `onDidChangeFileDecorations` for every row so dimming
  tracks attach-state on the same refresh signal as the icons; attach detection
  reuses `findTerminalForSocket`, so it tracks the same attach state as the icons.
