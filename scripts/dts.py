#!/usr/bin/env python3
"""dts: shell companion for the dtach Sessions VS Code extension.

Creates, lists, attaches to and kills the same dtach sessions the extension's
sidebar shows, from any shell on the host (e.g. Termux over SSH). There is no
IPC with VS Code: both front ends honour one on-disk contract.

- sockets are <socketDir>/<socketPrefix><name>_<6-hex>.dtach, where the hash
  is a rename-invariant id minted at create
- Claude run-state comes from <socketDir>/status/<hash>.json, written by the
  bundled status hook
- liveness comes from /proc/net/unix listening entries, matched on the
  socket's _<hash>.dtach suffix (the kernel records the bind-time path, which
  a rename doesn't update)
- a client is stale when its terminal is gone or no longer drained, whoever
  owns it

Settings come from ~/.config/dtach-sessions/config (written by the extension's
Install Shell Companion command), overridden by DTS_* environment variables.
Stand-alone, stdlib only, Linux /proc only.
"""
import argparse
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time

def _config_home():
    # XDG: an unset, empty or relative XDG_CONFIG_HOME means ~/.config. The
    # extension resolves the same path when it writes the file.
    xdg = os.environ.get("XDG_CONFIG_HOME", "")
    return xdg if os.path.isabs(xdg) else os.path.expanduser("~/.config")


CONFIG_PATH = os.path.join(_config_home(), "dtach-sessions", "config")

# key -> (environment override, default). Defaults mirror package.json.
CONFIG_KEYS = {
    "socketDir": ("DTS_SOCKET_DIR", "~/.dtach-sessions"),
    "socketPrefix": ("DTS_SOCKET_PREFIX", ""),
    "dtachPath": ("DTS_DTACH_PATH", "dtach"),
    "redrawMethod": ("DTS_REDRAW_METHOD", "winch"),
    "startupCommand": ("DTS_STARTUP_COMMAND", ""),
}

HASH_RE = re.compile(r"_([0-9a-f]{6})\.dtach$")
STALE_MS = 120_000  # working/tool decay, as the extension's effectiveState
# A client is stuck only if it sits in the tty write path with no write progress
# at every sample across the window, as the extension's STUCK_*: a live terminal
# whose reader pauses for a burst (VS Code flow control) recovers within it.
STUCK_SAMPLES = 5
STUCK_INTERVAL_S = 0.5
BIND_TIMEOUT_S = 3.0
SHELL = os.environ.get("SHELL") or "/bin/bash"


class DtsError(Exception):
    """A user-facing failure: printed as `dts: <message>`, exit status 1."""


# --- config -------------------------------------------------------------------


def expand_home(p):
    if p == "~" or p.startswith("~/"):
        return os.path.expanduser(p)
    return p


def load_config():
    """File, then DTS_* environment (set-but-empty counts), then defaults. An
    empty socketDir or dtachPath falls back to its default."""
    values = {}
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            for line in f:
                line = line.rstrip("\n")
                if not line or line.lstrip().startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                if key.strip() in CONFIG_KEYS:
                    values[key.strip()] = value
    except OSError:
        pass
    cfg = {}
    for key, (env, default) in CONFIG_KEYS.items():
        if env in os.environ:
            cfg[key] = os.environ[env]
        else:
            cfg[key] = values.get(key, default)
    for key in ("socketDir", "dtachPath"):  # empty can't mean anything here
        if not cfg[key].strip():
            cfg[key] = CONFIG_KEYS[key][1]
    cfg["socketDir"] = expand_home(cfg["socketDir"])
    return cfg


def redraw_args(method):
    return ["-r", method] if method and method != "none" else []


def require_dtach(cfg):
    path = cfg["dtachPath"]
    found = shutil.which(path) if os.sep not in path else (path if os.access(path, os.X_OK) else None)
    if not found:
        raise DtsError(
            f'dtach not found (dtachPath = "{path}"). Install dtach, or set dtachPath '
            f"in {CONFIG_PATH} or DTS_DTACH_PATH."
        )
    return found


# --- /proc readers ------------------------------------------------------------


def hash_of(basename):
    m = HASH_RE.search(basename)
    return m.group(1) if m else None


def display_name(basename, prefix):
    s = basename[len(prefix):] if basename.startswith(prefix) else re.sub(r"^\.", "", basename)
    s = re.sub(r"\.dtach$", "", s)
    return re.sub(r"_[0-9a-f]{6}$", "", s)


def read_bound_sockets():
    """Listening (St 01) unix-socket paths, or None if the table is unreadable
    (callers then treat every session as alive)."""
    try:
        with open("/proc/net/unix", encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return None
    out = set()
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 8 and parts[5] == "01":
            out.add(" ".join(parts[7:]))
    return out


def socket_is_bound(bound, socket):
    """A dtach master binds the bare basename when the path exceeds sun_path's
    108 bytes, and a rename doesn't update the recorded path: match on the
    _<hash>.dtach suffix. Hashless sockets fall back to path or basename."""
    base = os.path.basename(socket)
    h = hash_of(base)
    if not h:
        return socket in bound or base in bound
    suffix = f"_{h}.dtach"
    return any(os.path.basename(entry).endswith(suffix) for entry in bound)


def is_alive(socket):
    bound = read_bound_sockets()
    return bound is None or socket_is_bound(bound, socket)


def read_cmdline(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            raw = f.read()
    except OSError:
        return None
    return [a.decode("utf-8", "replace") for a in raw.split(b"\0") if a]


def socket_arg_matches(arg, socket):
    h = hash_of(os.path.basename(socket))
    if h:
        return arg.endswith(f"_{h}.dtach")
    return arg == socket


PTS_RE = re.compile(r"/dev/pts/\d+( \(deleted\))?")


def stdin_is_pts(pid):
    """True if the process's stdin is a pts (live or deleted); None if unreadable."""
    try:
        return PTS_RE.fullmatch(os.readlink(f"/proc/{pid}/fd/0")) is not None
    except OSError:
        return None


def classify_dtach(pid, args):
    """'client', 'master' or None for a dtach process. `-A` and `-c` fork: the
    master daemonises onto /dev/null while the parent stays on the terminal as a
    client with the same argv, so for those, stdin decides. Unreadable reads as
    master, so a client we can't classify is never killed as stale."""
    flags = set(args[1:])
    if "-a" in flags:
        return "client"
    if flags & {"-A", "-c"}:
        return "client" if stdin_is_pts(pid) else "master"
    if flags & {"-n", "-N"}:
        return "master"
    return None


def session_pids(socket):
    """(master pids, client pids) for a socket: dtach processes with a
    standalone socket argument, split by `classify_dtach`. Scanned in-process,
    so dts itself (whose argv never names a socket) can't match."""
    me = os.getpid()
    masters, clients = [], []
    for entry in os.listdir("/proc"):
        if not entry.isdigit() or int(entry) == me:
            continue
        args = read_cmdline(int(entry))
        if not args or not any(socket_arg_matches(a, socket) for a in args[1:]):
            continue
        kind = classify_dtach(int(entry), args)
        if kind == "client":
            clients.append(int(entry))
        elif kind == "master":
            masters.append(int(entry))
    return masters, clients


def sample_client_tty(pid):
    """(gone, writing, wchar) for a client, or None if unreadable. Reads only
    entries that need no ptrace-attach rights (Yama ptrace_scope=1)."""
    try:
        fd0 = os.readlink(f"/proc/{pid}/fd/0")
        with open(f"/proc/{pid}/wchan", encoding="utf-8") as f:
            wchan = f.read().strip()
        with open(f"/proc/{pid}/io", encoding="utf-8") as f:
            m = re.search(r"^wchar:\s*(\d+)", f.read(), re.M)
    except OSError:
        return None
    if not m:
        return None
    gone = re.fullmatch(r"/dev/pts/\d+ \(deleted\)", fd0) is not None
    return gone, wchan == "wait_woken", int(m.group(1))


def client_terminal_states(pids, second_sample=True):
    """pid -> live | gone | stuck | unknown, as the extension's
    clientTerminalStates. gone: stdin is a deleted pts node. stuck: blocked in
    the tty write path with no write progress at every one of STUCK_SAMPLES
    samples STUCK_INTERVAL_S apart. unknown means live. With second_sample
    False, suspects read live (for listing, which must not wait)."""
    out, suspects = {}, {}
    for pid in pids:
        s = sample_client_tty(pid)
        if s is None:
            out[pid] = "unknown"
        elif s[0]:
            out[pid] = "gone"
        elif s[1] and second_sample:
            suspects[pid] = s[2]
        else:
            out[pid] = "live"
    for _ in range(STUCK_SAMPLES - 1):
        if not suspects:
            break
        time.sleep(STUCK_INTERVAL_S)
        for pid, wchar in list(suspects.items()):
            s = sample_client_tty(pid)
            if s is None:
                out[pid] = "unknown"
            elif s[0]:
                out[pid] = "gone"
            elif not s[1] or s[2] != wchar:
                out[pid] = "live"
            else:
                continue
            del suspects[pid]
    for pid in suspects:
        out[pid] = "stuck"
    return out


def reap_stale_clients(socket):
    _, clients = session_pids(socket)
    states = client_terminal_states(clients)
    stale = [p for p in clients if states.get(p) in ("gone", "stuck")]
    for pid in stale:
        try:
            os.kill(pid, signal.SIGKILL)  # a wedged client ignores SIGTERM
        except OSError:
            pass
    return len(stale)


# --- sessions -----------------------------------------------------------------


def status_dir(cfg):
    return os.path.join(cfg["socketDir"], "status")


def read_status(cfg, h):
    if not h:
        return None
    try:
        with open(os.path.join(status_dir(cfg), f"{h}.json"), encoding="utf-8") as f:
            obj = json.load(f)
    except (OSError, ValueError):
        return None
    if isinstance(obj, dict) and isinstance(obj.get("state"), str) and isinstance(obj.get("ts"), (int, float)):
        return obj
    return None


def effective_state(status):
    """As the extension's effectiveState: working/tool decay, idle shows none."""
    if not status:
        return None
    state = status["state"]
    if state in ("working", "tool") and time.time() * 1000 - status["ts"] > STALE_MS:
        return None
    return None if state == "idle" else state


def state_label(status):
    state = effective_state(status)
    if state == "tool":
        return f"tool: {status['tool']}" if status.get("tool") else "tool"
    return state


def list_sessions(cfg):
    """Sessions newest first, each a dict: name, socket, hash, mtime, alive,
    status (None when dead, as the extension's statusFor)."""
    d, prefix = cfg["socketDir"], cfg["socketPrefix"]
    try:
        entries = os.listdir(d)
    except FileNotFoundError:
        return []
    except OSError as e:
        raise DtsError(f"cannot read socket directory {d}: {e.strerror}")
    bound = read_bound_sockets()
    out = []
    for f in entries:
        if not f.startswith(prefix) or not f.endswith(".dtach"):
            continue
        socket = os.path.join(d, f)
        try:
            st = os.stat(socket)
        except OSError:
            continue
        if not (st.st_mode & 0o170000 == 0o140000):  # S_ISSOCK
            continue
        h = hash_of(f)
        alive = bound is None or socket_is_bound(bound, socket)
        out.append({
            "name": display_name(f, prefix),
            "socket": socket,
            "hash": h,
            "mtime": st.st_mtime,
            "ino": st.st_ino,
            "alive": alive,
            "status": read_status(cfg, h) if alive else None,
        })
    out.sort(key=lambda s: s["mtime"], reverse=True)
    return out


def is_attached(session):
    """Any client on the session whose terminal isn't gone (single sample)."""
    if not session["alive"]:
        return False
    _, clients = session_pids(session["socket"])
    states = client_terminal_states(clients, second_sample=False)
    return any(states.get(p) != "gone" for p in clients)


def relative_age(epoch_s):
    secs = max(0, int(time.time() - epoch_s))
    if secs < 60:
        return f"{secs}s ago"
    mins = secs // 60
    if mins < 60:
        return f"{mins}m ago"
    hours = mins // 60
    if hours < 24:
        return f"{hours}h ago"
    return f"{hours // 24}d ago"


def session_age(session):
    # Activity-relative when a status exists, else the socket mtime (as the sidebar).
    status = session["status"]
    return relative_age(status["ts"] / 1000 if status else session["mtime"])


def describe(session):
    parts = ["live" if session["alive"] else "dead"]
    label = state_label(session["status"])
    if label:
        parts.append(label)
    parts.append(session_age(session))
    return " · ".join(parts)


def validate_name(name):
    if not name or not name.strip():
        raise DtsError("name cannot be empty")
    if re.search(r"[/\s]", name):
        raise DtsError("name cannot contain slashes or whitespace")


def ask(prompt):
    if not sys.stdin.isatty():
        raise DtsError("this needs an interactive terminal (try ssh -t)")
    try:
        return input(prompt)
    except EOFError:
        return ""


def choose(sessions, what):
    """Pick one of several same-named sessions."""
    print(f'More than one session is named "{sessions[0]["name"]}":')
    for i, s in enumerate(sessions, 1):
        print(f"  {i}) {s['name']}_{s['hash'] or '?'}  {describe(s)}")
    reply = ask(f"Which one to {what}? [1-{len(sessions)}] ").strip()
    if not reply.isdigit() or not 1 <= int(reply) <= len(sessions):
        raise DtsError("nothing chosen")
    return sessions[int(reply) - 1]


def resolve(cfg, name, what):
    sessions = list_sessions(cfg)
    if not sessions:
        raise DtsError(f"no sessions in {cfg['socketDir']}")
    matches = [s for s in sessions if s["name"] == name]
    if not matches:
        names = ", ".join(sorted({s["name"] for s in sessions}))
        raise DtsError(f'no session named "{name}" (have: {names})')
    return matches[0] if len(matches) == 1 else choose(matches, what)


# --- actions ------------------------------------------------------------------


def dtach_has_push(dtach):
    """dtach 0.9 has -p. Read from the usage text rather than assumed."""
    try:
        r = subprocess.run([dtach, "--help"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    return re.search(r"^\s*-p\b", r.stdout + r.stderr, re.M) is not None


def wait_bound(socket):
    deadline = time.monotonic() + BIND_TIMEOUT_S
    while time.monotonic() < deadline:
        bound = read_bound_sockets()
        if bound is None or socket_is_bound(bound, socket):
            return True
        time.sleep(0.05)
    return False


def session_env():
    """The environment a session's shell starts with. A session's TERM is fixed
    at creation and every later client inherits it, but a non-interactive SSH
    command has no tty, so sshd sets no TERM and everything in the session
    would render without colour. Default to what VS Code terminals use: both
    front ends that attach (VS Code, Termux) handle it."""
    env = dict(os.environ)
    if env.get("TERM", "dumb") == "dumb":
        env["TERM"] = "xterm-256color"
        env.setdefault("COLORTERM", "truecolor")
    return env


def launch_master(cfg, dtach, socket, cwd, restart_of=None):
    """Start a detached master on `socket` running an interactive shell, then
    type the startup command into it with `dtach -p`, as the extension does with
    sendText: it lands in the shell's history and Ctrl+C returns to the shell.
    Without -p, fall back to a shell that runs the command and then execs an
    interactive shell.

    The shell is a login shell (-l). A non-interactive SSH command (the Termux
    one-tap) hands dts a bare PATH, and a non-login shell reads only .bashrc,
    so anything .profile adds (commonly ~/.local/bin, where claude lives) would
    be missing. VS Code terminals don't need this: they inherit the server's
    full environment."""
    startup = cfg["startupCommand"]
    push = bool(startup) and dtach_has_push(dtach)
    if startup and not push:
        print("dts: this dtach has no -p; running the startup command via $SHELL -c", file=sys.stderr)
        cmd = [SHELL, "-lc", f'{startup}; exec "$0" -l', SHELL]
    else:
        cmd = [SHELL, "-l"]
    r = subprocess.run(
        [dtach, "-n", socket, *redraw_args(cfg["redrawMethod"]), *cmd], cwd=cwd, env=session_env()
    )
    if r.returncode != 0:
        if restart_of is not None and is_alive(socket):
            return False  # someone else (VS Code) restarted it first
        raise DtsError(f"dtach could not start a session on {socket}")
    if not wait_bound(socket):
        raise DtsError(f"the session on {socket} did not come up")
    if push:
        subprocess.run([dtach, "-p", socket], input=(startup + "\r").encode(), check=False)
    return True


def attach_exec(cfg, dtach, socket):
    if not sys.stdin.isatty():
        raise DtsError("attaching needs a terminal (use ssh -t, or create with dts new and no -a)")
    sys.stdout.flush()
    os.execv(dtach, [dtach, "-a", socket, *redraw_args(cfg["redrawMethod"])])


def fresh_hash(cfg):
    """A hash no socket or status file in socketDir already uses. Kill, liveness
    and status all match on the hash alone, so it must be unique across the
    directory, not just per name. As the extension's freshSessionHash."""
    d = cfg["socketDir"]
    try:
        used = {hash_of(f) for f in os.listdir(d)}
    except OSError:
        used = set()
    while True:
        h = secrets.token_hex(3)
        if h not in used and not os.path.exists(os.path.join(status_dir(cfg), f"{h}.json")):
            return h


def cmd_new(cfg, name, cwd, attach):
    validate_name(name)
    dtach = require_dtach(cfg)
    cwd = expand_home(cwd) if cwd else os.getcwd()
    if not os.path.isdir(cwd):
        raise DtsError(f"not a directory: {cwd}")
    os.makedirs(cfg["socketDir"], exist_ok=True)
    socket = os.path.join(cfg["socketDir"], f"{cfg['socketPrefix']}{name}_{fresh_hash(cfg)}.dtach")
    launch_master(cfg, dtach, socket, cwd)
    if attach:
        attach_exec(cfg, dtach, socket)
    print(f'dts: created "{name}" in {cwd}')


def attach_session(cfg, session):
    dtach = require_dtach(cfg)
    socket = session["socket"]
    if not is_alive(socket) and restart_in_place(cfg, dtach, socket, session["ino"]):
        print(
            f'dts: "{session["name"]}" was restarted: its dtach process was gone '
            "(the host restarted, or it was killed), so the previous output is lost."
        )
    else:
        reap_stale_clients(socket)
    attach_exec(cfg, dtach, socket)


def restart_in_place(cfg, dtach, socket, listed_ino):
    """Restart a dead session on its own path, so name and hash (and with them
    the status file) survive. dtach -n refuses an existing path, so the dead
    socket file goes first. VS Code may restart the same session concurrently
    (its dtach -A re-binds a stale path as a new inode): unlink only if the file
    is still the one listed as dead, and if dtach -n then finds the path taken
    by a live master, attach to that. Returns False when someone else restarted
    it."""
    try:
        if os.stat(socket).st_ino != listed_ino:
            return False  # replaced since it was listed: a fresh master's socket
        os.unlink(socket)
    except FileNotFoundError:
        pass
    return launch_master(cfg, dtach, socket, os.getcwd(), restart_of=socket)


def cmd_attach(cfg, name):
    attach_session(cfg, resolve(cfg, name, "attach"))


def cmd_kill(cfg, name, yes):
    session = resolve(cfg, name, "kill")
    if not yes:
        reply = ask(f'Kill session "{session["name"]}"? This ends it and removes its socket. [y/N] ')
        if reply.strip().lower() not in ("y", "yes"):
            print("dts: not killed")
            return
    masters, clients = session_pids(session["socket"])
    for pid in masters + clients:
        try:
            os.kill(pid, signal.SIGKILL)  # a wedged client ignores SIGTERM
        except OSError:
            pass
    for path in (session["socket"], os.path.join(status_dir(cfg), f"{session['hash']}.json") if session["hash"] else None):
        if path:
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass
    print(f'dts: killed "{session["name"]}"')


def cmd_ls(cfg):
    sessions = list_sessions(cfg)
    if not sessions:
        print(f"dts: no sessions in {cfg['socketDir']}")
        return
    rows = [(
        s["name"],
        "live" if s["alive"] else "dead",
        "attached" if is_attached(s) else "-",
        state_label(s["status"]) or "-",
        session_age(s),
    ) for s in sessions]
    header = ("NAME", "STATE", "CLIENTS", "CLAUDE", "AGE")
    widths = [max(len(r[i]) for r in rows + [header]) for i in range(len(header))]
    for r in [header] + rows:
        print("  ".join(c.ljust(w) for c, w in zip(r, widths)).rstrip())


def cmd_pick(cfg):
    sessions = list_sessions(cfg)
    for i, s in enumerate(sessions, 1):
        print(f"  {i}) {s['name']}  {describe(s)}")
    print("  n) + new session")
    reply = ask(f"Attach to [1-{len(sessions)}], n for new, Enter to quit: " if sessions else "n for new, Enter to quit: ").strip()
    if not reply or reply.lower() == "q":
        return
    if reply.lower() == "n":
        name = ask("Name: ").strip()
        cmd_new(cfg, name, None, True)
        return
    if not reply.isdigit() or not 1 <= int(reply) <= len(sessions):
        raise DtsError(f"no choice {reply}")
    attach_session(cfg, sessions[int(reply) - 1])


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="dts",
        description="Create, list, attach to and kill dtach Sessions from a shell. "
        "With no command, pick a session interactively.",
        epilog=f"Settings: {CONFIG_PATH} (written by the extension), overridden by "
        "DTS_SOCKET_DIR, DTS_SOCKET_PREFIX, DTS_DTACH_PATH, DTS_REDRAW_METHOD, DTS_STARTUP_COMMAND.",
    )
    sub = parser.add_subparsers(dest="cmd", metavar="command")
    sub.add_parser("ls", help="list sessions")
    p_new = sub.add_parser("new", help="create a session, detached")
    p_new.add_argument("name")
    p_new.add_argument("-C", "--cwd", metavar="DIR", help="start the shell in DIR (default: current directory)")
    p_new.add_argument("-a", "--attach", action="store_true", help="attach after creating")
    p_a = sub.add_parser("a", help="attach to a session (restarts it in place if its process is gone)")
    p_a.add_argument("name")
    p_kill = sub.add_parser("kill", help="end a session and remove its socket")
    p_kill.add_argument("name")
    p_kill.add_argument("-y", "--yes", action="store_true", help="don't ask for confirmation")
    args = parser.parse_args(argv)

    cfg = load_config()
    try:
        if args.cmd == "ls":
            cmd_ls(cfg)
        elif args.cmd == "new":
            cmd_new(cfg, args.name, args.cwd, args.attach)
        elif args.cmd == "a":
            cmd_attach(cfg, args.name)
        elif args.cmd == "kill":
            cmd_kill(cfg, args.name, args.yes)
        else:
            cmd_pick(cfg)
    except DtsError as e:
        print(f"dts: {e}", file=sys.stderr)
        return 1
    except OSError as e:
        where = f": {e.filename}" if e.filename else ""
        print(f"dts: {e.strerror or e}{where}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print()
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
