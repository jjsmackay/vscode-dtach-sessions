## MODIFIED Requirements

### Requirement: Stale client detection
The extension SHALL identify stale (orphaned) dtach client processes on a
session's socket. The candidate set SHALL be **every** dtach process whose
command line names that socket as a standalone argument and is a client of it,
and SHALL NOT depend on a resolution mechanism that
can miss connected clients. In particular, a candidate resolution that returns
only the process bound to the socket path (such as `lsof -t <socket>`, which on
Linux lists the listening master but not its connected peers) is insufficient
on its own: the extension SHALL resolve candidates by matching the socket in
process command lines (e.g. a hash-anchored or path `pgrep`), or by a union that
includes that match. Candidates SHALL then be filtered to clients by
inspecting each pid's `/proc/<pid>/cmdline`: a `-a` process is a client. A
`-A` or `-c` process is a client when its standard input is a
pseudo-terminal (live or deleted) and the master otherwise, because those modes
fork and both halves keep the same command line: the master detaches onto
`/dev/null` while the parent stays on the terminal as a client. A process that
can't be classified SHALL be treated as the master, so the master is never
included.

A candidate SHALL be classified as stale when its terminal can no longer take
its output: either the terminal is **gone** (the client's standard input is a
pseudo-terminal whose device node has been removed, `/proc/<pid>/fd/0` reading
`/dev/pts/N (deleted)`), or the client is **stuck** (blocked in the terminal
write path, `/proc/<pid>/wchan` reading `wait_woken`, with no change in its
written-bytes count, `wchar` in `/proc/<pid>/io`, at every sample across a
window of at least 2 seconds). Further samples SHALL be taken only while some
candidate is still in the write path with no progress. A client that is a live
terminal in the window performing the check SHALL NOT be stale: that window is
draining it, so a stall is flow control. Classification SHALL NOT depend on which front end,
window, or device created the client: a live client attached from another VS
Code window or from a shell (including the `dts` companion) SHALL NOT be stale.
The check SHALL distinguish a terminal that has gone from a different terminal
that has since been allocated the same device name. It SHALL read only `/proc`
entries that need no ptrace-attach rights, so it works under Yama's default
`ptrace_scope=1`. Detection SHALL be non-mutating.

The `dts` companion SHALL apply this same classification.

#### Scenario: A connected client is detected
- **WHEN** a socket has a live master and a connected `dtach -a` client whose terminal has been closed
- **THEN** detection returns that client's pid (it is not hidden by a master-only candidate resolution)

#### Scenario: The client of a session-creating terminal is a client
- **WHEN** a session was created with `dtach -A` in a terminal that is still attached
- **THEN** that terminal's `-A` process is a candidate client, and the forked master is not

#### Scenario: A briefly backed-up client is kept
- **WHEN** a client is blocked in the write path with no progress for under 2 seconds, then resumes
- **THEN** it is not classified as stale

#### Scenario: Ghost client alongside a live terminal
- **WHEN** a socket has two `-a` clients — one on a live terminal, one whose terminal has been closed
- **THEN** only the client whose terminal has been closed is classified as stale

#### Scenario: Client on an undrained terminal is stale
- **WHEN** a client's terminal still exists but its holder has stopped reading it (a closed VS Code window whose pty is kept for reconnection, or an SSH connection that has stalled), and the client is blocked writing output to it
- **THEN** the client is classified as stale, although its terminal device still exists

#### Scenario: Busy live client is not stale
- **WHEN** a client is writing output to a terminal that is being read
- **THEN** it is not classified as stale, even if it is caught in the write path at the first sample

#### Scenario: Live client from another device is not stale
- **WHEN** a socket has a live `-a` client attached from an SSH shell and the user attaches from VS Code
- **THEN** the SSH client is not classified as stale and survives the reap

#### Scenario: Reused terminal name does not hide an orphan
- **WHEN** a client's terminal has been closed and a new, unrelated terminal has been allocated the same device name
- **THEN** the client is still classified as stale

#### Scenario: Master is never stale
- **WHEN** the candidate resolution returns the `-A` master process for a socket
- **THEN** the master is excluded from the candidate set and never classified as stale

#### Scenario: Restored terminal after reload is not stale
- **WHEN** the window has been reloaded and the session reattached, and the reattached terminal's client is attached on a live terminal
- **THEN** that client is not classified as stale

#### Scenario: Client left behind by a closed window is stale
- **WHEN** the window was closed or reloaded, its transient attach terminal's client survived (e.g. the SSH link dropped before it could exit), and the session is reattached on startup
- **THEN** the surviving client's terminal is gone, it is classified as stale, and the reattach reaps it before creating the new terminal

### Requirement: Conservative handling of unresolved pids
The extension SHALL NOT reap a client whose terminal state it cannot determine:
when the terminal check for a candidate cannot be read (the process exited
mid-check, `/proc` is unreadable, or the signal is ambiguous), that candidate
SHALL be classified as live. It SHALL prefer leaving a client alive over risking
termination of a live one.

#### Scenario: Terminal state unreadable
- **WHEN** a candidate's terminal state cannot be determined
- **THEN** it is not reaped

#### Scenario: Just-created terminal pid still resolving
- **WHEN** a reap is evaluated while a client attach is still starting up on a live terminal
- **THEN** that client is not reaped
