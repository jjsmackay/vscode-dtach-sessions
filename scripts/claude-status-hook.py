#!/usr/bin/env python3
"""dtach-sessions Claude status forwarder.

Registered as a Claude Code hook under each lifecycle event. Correlates the
firing hook to a dtach session by walking /proc ancestors to the dtach master
process (whose argv carries the *.dtach socket path), then writes the session's
current run-state to <socket-dir>/status/<hash>.json. It derives the status
directory from the socket it finds, so it needs no configuration and stays
correct even when dtachSessions.socketDir is customised.

A no-op when the hook is not running inside a dtach session (the hook is
host-global and fires for every Claude on the machine) or when /proc is
unavailable (non-Linux host). Never raises — a hook must not disrupt Claude.

On Stop it also reads <socket-dir>/status/ask-markers.json ({"markers": [...]}),
which the extension mirrors from dtachSessions.claudeAskMarkers: a final
message with a line starting with one of those markers records waiting, not
done. A missing or malformed marker file means no markers (plain done).

Usage: claude-status-hook <EVENT_NAME>
"""
import json
import os
import re
import sys
import time

HASH_RE = re.compile(r"_([0-9a-f]{6})\.dtach$")

# Claude lifecycle event -> session run-state. SessionEnd is handled specially
# (it removes the status file), Notification is classified by subtype and Stop
# by its final message's ask markers (see resolve()); unlisted events are ignored.
STATE = {
    "SessionStart": "idle",
    "UserPromptSubmit": "working",
    "PreToolUse": "tool",
    "PostToolUse": "working",
}

ASK_MARKERS_FILE = "ask-markers.json"
VS16 = "\ufe0f"  # emoji variation selector; present or not, the glyph is the same


def is_ask(message, markers):
    """True when a line of ``message`` begins (after leading whitespace) with one
    of ``markers``. U+FE0F is ignored on both sides; blank markers are dropped so
    an empty string can't match every line."""
    if not isinstance(message, str) or not message:
        return False
    norm = [m.replace(VS16, "").strip() for m in markers if isinstance(m, str)]
    norm = [m for m in norm if m]
    if not norm:
        return False
    for line in message.replace(VS16, "").splitlines():
        if line.lstrip().startswith(tuple(norm)):
            return True
    return False


def load_markers(status_dir):
    """The mirrored ask-marker list, or [] when missing or malformed."""
    try:
        with open(os.path.join(status_dir, ASK_MARKERS_FILE), encoding="utf-8") as f:
            obj = json.load(f)
    except (OSError, ValueError):
        return []
    markers = obj.get("markers") if isinstance(obj, dict) else None
    if not isinstance(markers, list) or not all(isinstance(m, str) for m in markers):
        return []
    return markers


def resolve(event, payload, markers=()):
    """Map a lifecycle event (+ parsed stdin payload) to the status-file record
    to write (sans timestamp), or None to leave the status file untouched. The
    record's shape mirrors the output 1:1 — the ``tool`` key is present only for
    the tool state — so the write rule lives here, not split into main().

    Notification is classified by its ``notification_type``: only a genuine
    ``permission_prompt`` (Claude blocked awaiting a tool-permission decision)
    raises ``waiting`` (the amber bell). ``idle_prompt`` — which auto-fires ~60s
    after Stop when the user simply has not replied yet — and every other subtype
    leave the recorded state unchanged, so a finished session stays ``done`` and
    the bell keeps meaning "needs you".

    Stop records ``done``, or ``waiting`` when the final assistant message
    (``last_assistant_message``) has a line starting with an ask marker: a turn
    that ends on a flagged question is a block on the user too.
    """
    if event == "Notification":
        if payload.get("notification_type") == "permission_prompt":
            return {"state": "waiting"}
        return None
    if event == "Stop":
        if is_ask(payload.get("last_assistant_message"), markers):
            return {"state": "waiting"}
        return {"state": "done"}
    state = STATE.get(event)
    if state is None:
        return None
    if state == "tool":
        return {"state": "tool", "tool": payload.get("tool_name") or ""}
    return {"state": state}


def ppid_of(pid):
    with open("/proc/%d/status" % pid) as f:
        for line in f:
            if line.startswith("PPid:"):
                return int(line.split()[1])
    return 0


def find_socket():
    """Walk the process-ancestor chain for a dtach master; return its socket path."""
    pid = os.getpid()
    for _ in range(40):  # bound the walk; real chains are short
        if pid <= 1:
            break
        try:
            with open("/proc/%d/cmdline" % pid, "rb") as f:
                args = f.read().split(b"\x00")
        except OSError:
            return None
        for a in args:
            s = a.decode("utf-8", "replace")
            if s.endswith(".dtach"):
                return s
        try:
            pid = ppid_of(pid)
        except (OSError, ValueError):
            return None
    return None


def main():
    event = sys.argv[1] if len(sys.argv) > 1 else ""
    socket = find_socket()
    if not socket:
        return  # not inside a dtach session — no-op
    m = HASH_RE.search(os.path.basename(socket))
    if not m:
        return  # legacy hashless socket — no stable key
    status_dir = os.path.join(os.path.dirname(socket), "status")
    target = os.path.join(status_dir, m.group(1) + ".json")

    if event == "SessionEnd":
        try:
            os.remove(target)
        except OSError:
            pass
        return

    try:
        payload = json.load(sys.stdin) or {}
    except (ValueError, OSError):
        payload = {}
    if not isinstance(payload, dict):
        payload = {}

    markers = load_markers(status_dir) if event == "Stop" else []
    rec = resolve(event, payload, markers)
    if rec is None:
        return  # unmapped event, or a Notification subtype that must not escalate
    rec["ts"] = int(time.time() * 1000)

    try:
        os.makedirs(status_dir, exist_ok=True)
        tmp = "%s.tmp.%d" % (target, os.getpid())
        with open(tmp, "w") as f:
            f.write(json.dumps(rec))
        os.replace(tmp, target)  # atomic publish — readers never see a torn file
    except OSError:
        pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass  # a hook must never disrupt Claude
    sys.exit(0)
