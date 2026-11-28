## Context

The extension and a shell companion share no process, only a filesystem:

```
 phone (Termux) ──ssh──▶ host
                          │
            ┌─────────────┴──────────────┐
            │  dts (python)   VS Code ext │   ← two front ends, no IPC
            └──────┬──────────────┬───────┘
                   ▼              ▼
        <socketDir>/<prefix><name>_<hash>.dtach    ← naming contract
        <socketDir>/status/<hash>.json             ← written by the hook
        /proc/net/unix, /proc/<pid>/{cmdline,fd}   ← liveness, clients
                   ▲
          claude  (hook walks /proc ancestors to the dtach master)
```

Facts from the current code that constrain the design:

- `find_socket` in `scripts/claude-status-hook.py` walks **every** ancestor until
  one has a `*.dtach` argument, so any process tree under the dtach master is
  correlated. It doesn't matter how the master was launched.
- `launchMaster` runs `dtach -A <socket> [-r m] $SHELL` and then types
  `startupCommand` into the terminal with `sendText`. A headless creator has no
  terminal to type into.
- `staleClientPids` classifies every `-a` client except `findTerminalForSocket`'s
  `processId` as stale. A second front end breaks that assumption.
- `HOOK_PATH` is fixed at `~/.dtach-sessions/hook` regardless of `socketDir`;
  the companion follows the same convention.
- Remote control for Claude is enabled in the user's Claude settings, so the
  startup command needs no extra flag.

## Goals / Non-Goals

**Goals:**
- From an SSH shell, create a Claude session in one command and leave it running
  detached.
- Sessions created by either front end look identical to the other.
- Attaching from one device never kills a live client on another.

**Non-Goals:**
- Rename or restart in `dts`.
- A web front end.
- Keeping `dts` in sync with VS Code settings that override per workspace. The
  config file carries user-level values.
- Non-Linux hosts.

## Decisions

### D1: Python, one file, stdlib only

`python3` is already a dependency (the hook). Python handles JSON, `/proc`
parsing and a numbered menu without extra tools; bash would need `python -c` or
`jq` for the status files anyway. `scripts/dts.py` ships in the `.vsix` and
`scripts/` is not excluded by `.vscodeignore`.

### D2: Startup command via `dtach -n` then `dtach -p`

`dts new` runs `dtach -n <socket> [-r m] $SHELL`, then pushes
`<startupCommand>\n` into the session with `dtach -p <socket>`. This matches the
extension exactly: the command is typed into an interactive shell, lands in its
history, and Ctrl+C in Claude returns to that shell. The pty buffers the input
if the shell isn't reading yet.

Alternative: `dtach -n <socket> bash -c '<startup>; exec $SHELL'`. Simpler, and
the hook would still correlate (ancestor walk). Rejected for parity: the command
isn't in history and the outer shell is a different process from what the
extension creates.

### D3: Settings reach `dts` through a config file the extension maintains

`$XDG_CONFIG_HOME/dtach-sessions/config` (default `~/.config/dtach-sessions/
config`) is a flat `key=value` file (`socketDir`, `socketPrefix`, `dtachPath`,
`redrawMethod`, `startupCommand`). Install writes it. While the companion is
installed, the extension rewrites it on
`onDidChangeConfiguration` for those keys, so it doesn't go stale after a
settings change. Precedence: `DTS_*` environment variable → file → built-in
default (the `package.json` defaults).

Alternatives considered: parsing VS Code's remote `settings.json` (JSONC,
several locations, workspace overrides — brittle); environment variables only
(two sources of truth the user keeps in step by hand).

### D4: Install is its own command, not part of Install Claude Hooks

The companion is useful without Claude status and the hooks are useful without
the companion. Coupling them would make Uninstall Claude Hooks remove a tool the
user still wants. Install Shell Companion is idempotent and puts the tool at
`~/.local/bin/dts`, which a stock `~/.profile` already has on `PATH` (the
extension doesn't edit shell rc files).

The tool and its config go in the XDG places, not under `~/.dtach-sessions`.
That directory is the default `socketDir`, for sockets and status; mixing in
a `bin/` and a config file blurs it, and `~/.dtach-sessions/bin` would need its
own `PATH` line. The Claude hook stays at `~/.dtach-sessions/hook`: moving it
means rewriting `~/.claude/settings.json` on every host, which is a separate
change. Because `~/.local/bin` is shared, the extension recognises its own `dts`
by a marker line in the file. Install refuses to overwrite any other `dts`, and
Uninstall won't delete one.

### D5: A client is stale when its terminal is gone or no longer drained

The rule changes from "not this window's terminal" to "its terminal can no
longer take its output". Who owns the client doesn't matter. Task 1 (findings
below) showed two ways a client wedges, and the rule covers both:

- **Gone**: `readlink /proc/<pid>/fd/0` is `/dev/pts/N (deleted)`. devpts drops
  the node on hangup, and the index can't be reused while the orphan holds the
  slave open, so reuse can't mask it.
- **Stuck**: `/proc/<pid>/wchan` is `wait_woken` (blocked in the tty write
  path) with `wchar` in `/proc/<pid>/io` unchanged at every one of 5 samples
  500 ms apart. A single 500 ms window was too short: VS Code's ptyHost stops
  reading a pty while a renderer is behind on a large burst, so a live terminal
  can sit blocked briefly. Sampling continues only while some candidate is
  still blocked with no progress, so the common attach pays no delay. The
  extension also spares clients that are live terminals in its own window.

Candidates include `-A` clients. `dtach -A` (and `-c`) forks: the master
detaches onto `/dev/null` and the parent stays on the terminal as a client,
with the same argv. Every terminal the extension creates or restarts a session
in holds such a client, so a bare-`-a` filter missed exactly the clients it
most often needs to reap. `-A`/`-c` processes are split by stdin: a pts (live
or deleted) means client, anything else or unreadable means master.

`/proc/<pid>/syscall` would be more direct, but it needs ptrace-attach rights,
and Yama's default `ptrace_scope=1` refuses them to a non-ancestor (the
extension host and `dts` are never a client's ancestor). The `fd` links,
`wchan`, and `io` need read access only, which the same user has.

Trade-off: a phone on a stalled link (sshd not draining) reads as stuck and is
dropped. Its screen was frozen anyway, and `dts a` reattaches it.

A signal that can't be read (the process exited mid-check, `/proc` unreadable,
`wchan` reads `0`) means the client is live.

#### D5 findings (task 1, measured 2026-09-29, Linux 6.17, dtach 0.9)

The terminal was a process holding the pty master: a Python `pty` holder
(synthetic) or real `sshd` via `ssh -tt jmackay@localhost`. "Leader" is the
client's session leader: `dtach` itself (VS Code's `exec -a` launcher, or an ssh
remote command) or a shell (an interactive shell running `dtach -a`, which is
how `dts a` runs).

| Case | Leader | Outcome | `tty_nr` | `fd/0` | `wchan` |
|---|---|---|---|---|---|
| Live, idle (synthetic and sshd) | either | alive | pts dev | `/dev/pts/N` | `poll_schedule_timeout` |
| Holder killed (synthetic) | dtach | **exits by itself** (SIGHUP) | — | — | — |
| Holder killed (synthetic) | shell | usually exits; survived 1 in 8 runs, **wedged** | `0` | `/dev/pts/N (deleted)` | `futex_do_wait` |
| ssh client killed (real sshd) | either | exits by itself | — | — | — |
| Holder alive but not draining, after output (synthetic and sshd) | either | **wedged**, ignores SIGTERM | pts dev | `/dev/pts/N` | `wait_woken`, syscall `1` (write) |
| …then the holder closes | either | exits by itself | — | — | — |

**pts reuse can't hide an orphan.** A surviving orphan still holds the slave
open, so the kernel can't free its index: 200 fresh `openpty()` calls never
returned the orphan's `/dev/pts/N`, and it still read `tty_nr=0` / `(deleted)`
throughout. Signal 1 is sound, and task 1.2's reuse cannot happen.

**The premise doesn't hold.** A dead terminal rarely leaves a client behind.
When it does, the client deadlocks in its SIGHUP handler's `printf`. The wedge
that actually blocks SIGTERM is a terminal that is still alive but no longer
drained: the client blocks in `write()` to its tty, holds no signal the rule can
see, and is released the moment the holder closes. This is the likely VS Code
case. After a window closes or SSH drops, the remote ptyHost keeps the pty for
the reconnection grace period and, with flow control, stops reading it once no
renderer acks output (unverified: no VS Code client was attached to sample). A
"terminal gone" rule alone would stop the extension reaping these clients,
which the pid comparison reaps today.

### D6: `dts` reuses the extension's rules; it doesn't reinvent them

The rules are duplicated in `dts.py`, and the spec is what keeps them in sync:
- naming: `<prefix><name>_<secrets.token_hex(3)>.dtach`, regenerating when any
  socket in `socketDir` or a status file already uses the hash. Kill, liveness
  and status match on the hash alone, so it must be unique across the
  directory, not per name (the extension had the per-name check too; both now
  check the directory)
- liveness: `/proc/net/unix` rows with `St 01` whose file name ends in the
  socket's `_<hash>.dtach` (`socketIsBound`). The table records the bind-time
  path, which a rename doesn't update, and dtach binds the bare basename when
  the path exceeds `sun_path`'s 108 bytes. Hashless sockets fall back to
  absolute path or basename. Matching the current path instead would read a
  renamed session as dead and `dts a` would restart-in-place over a live one.
- status: `effectiveState` semantics — `working`/`tool` decay after 120 s,
  `waiting`/`done` don't, `idle` shows nothing, dead sessions show nothing
- restart in place: `dtach -A` on the existing path, same startup replay as D2
- kill: `SIGKILL` the master and clients, remove the socket and status file;
  exclude `dts`'s own pid and any child it spawned to resolve pids (the
  `f743abc` self-kill fix)

The rules are small and unlikely to change often. A shared helper that the
TypeScript calls into would be a larger restructure of the extension than this
change warrants.

## Risks / Trade-offs

- **The terminal check is wrong in one direction or the other.** If it's too
  loose, it kills a live client; if it's too strict, it leaves blank screens.
  Mitigation: settle it on a real host first (task 1) and bias every uncertain
  case towards "live".
- **Rule drift between TypeScript and Python.** Mitigation: the spec states the
  rules, and the acceptance checks exercise a session created by each front end
  and viewed from the other.
- **Shared winsize.** Attaching from the phone resizes a VS Code client on the
  same session. This is why `dts new` creates detached by default, and it's
  documented, not fixed.
- **`dtach -p` availability.** It exists in dtach 0.9. If a host's dtach lacks
  it, `dts new` reports that and falls back to D2's alternative.
