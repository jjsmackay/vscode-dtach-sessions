# session-kill Specification

## Purpose

Killing a dtach session: terminating the owning server process and cleaning up its socket file, with explicit confirmation and safe process matching.

## Requirements

### Requirement: Kill command
The extension SHALL provide a "Kill" command in the tree item right-click context menu. Activating it SHALL terminate the dtach server process holding the socket and remove the socket file.

#### Scenario: Kill a session
- **WHEN** user right-clicks a session row, selects Kill, and confirms
- **THEN** the dtach process whose arguments contain the socket path is killed, the socket file is removed, and the tree refreshes

### Requirement: Confirmation before kill
The kill command SHALL require explicit user confirmation before terminating the session.
For a single session (inline icon, or context menu on one row), confirmation SHALL be inline
on that row, with no modal dialog. The first activation arms the row; a second, explicit
Confirm action runs the kill. A multi-selection and Kill All SHALL keep a modal confirmation.

#### Scenario: Kill arms the row
- **WHEN** the user activates Kill on a single session row
- **THEN** no dialog is shown and nothing is killed; the row's description reads `Kill?`, its normal inline actions are replaced by Confirm and Cancel icons, and clicking the row body does not attach

#### Scenario: User confirms
- **WHEN** a row is armed for kill and the user activates its Confirm icon
- **THEN** the kill proceeds and the tree refreshes

#### Scenario: User cancels
- **WHEN** a row is armed for kill and the user activates its Cancel icon
- **THEN** no process is killed, no socket is removed, and the row returns to its normal state

#### Scenario: Armed row times out
- **WHEN** a row is armed for kill and the user does nothing for 5 seconds
- **THEN** the row disarms and returns to its normal state with nothing killed

#### Scenario: Multi-selection keeps the modal
- **WHEN** the user invokes Kill with several rows selected
- **THEN** a single modal confirmation is shown, as before, and no row is armed

### Requirement: One armed row at a time
At most one session row SHALL be armed for confirmation at any time, across Kill and Restart.
Arming a row SHALL disarm any other armed row without running its action. A row SHALL stay
armed across a tree refresh until it is confirmed, cancelled, timed out or displaced.

#### Scenario: Arming another row disarms the first
- **WHEN** row A is armed for kill and the user activates Kill on row B
- **THEN** row A returns to its normal state with nothing killed, and row B is armed

#### Scenario: Armed state survives a refresh
- **WHEN** a row is armed and the tree refreshes before the timeout (status change, manual refresh)
- **THEN** the row is still armed after the refresh

#### Scenario: Armed session disappears
- **WHEN** a row is armed and its session is removed by another means before confirmation
- **THEN** the armed state is dropped and no kill runs

### Requirement: Process termination and socket cleanup
The kill SHALL resolve the owning process via `lsof -t <socket>` on the session's current socket path. If `lsof` is unavailable or returns nothing (e.g. the socket was renamed, so its path no longer matches the dtach process argv), it SHALL fall back to `pgrep -f '_<hash>\.dtach'` using the hash extracted from the current filename — a rename-invariant anchor present in the process argv. For a legacy socket with no hash, it SHALL fall back to `pgrep -f <pattern>` where `<pattern>` is the socket path with regex metacharacters escaped. Termination SHALL use `SIGKILL` for every resolved process, so that a wedged attach client — which blocks `SIGTERM` and would otherwise survive — is reliably terminated along with the master. After terminating any resolved process, it SHALL remove the socket with `rm -f <socket>`. Socket removal SHALL proceed even if no process is found (stale socket cleanup).
The resolved set SHALL NOT include the shell running the kill: its own command
line carries the socket path, so the `pgrep` fallback matches it, and killing it
would abort the kill before the socket is removed.

The kill SHALL also remove the session's per-hash status file
(`<socketDir>/status/<hash>.json`) when the socket basename carries a hash, so
that an extension-driven kill — which never fires Claude's `SessionEnd` hook —
leaves no orphan status file behind. Removal SHALL be best-effort: a missing
status file (the common case, when no Claude ran in the session) SHALL NOT be an
error, and a legacy socket with no hash SHALL simply skip status-file removal.

#### Scenario: Live session killed via lsof
- **WHEN** a dtach process holds the socket at its launch path and `lsof` is available
- **THEN** the PID returned by `lsof -t <socket>` is killed with `SIGKILL` and the socket file is removed

#### Scenario: Renamed session killed via hash anchor
- **WHEN** the socket was renamed so `lsof -t <socket>` and a full-path `pgrep` return nothing
- **THEN** the kill resolves the PID via `pgrep -f '_<hash>\.dtach'`, terminates it with `SIGKILL`, and removes the socket

#### Scenario: Legacy socket without a hash
- **WHEN** the socket has no `_<hash>` segment and `lsof` returns nothing
- **THEN** the kill falls back to `pgrep -f` with the regex-escaped socket path, kills the matches with `SIGKILL`, and removes the socket file

#### Scenario: Wedged client is force-killed
- **WHEN** the resolved processes include an attach client that blocks `SIGTERM`
- **THEN** that client is terminated by `SIGKILL` and does not survive the kill

#### Scenario: Stale socket with no process
- **WHEN** the socket file exists but no process holds it
- **THEN** the socket file is still removed and no error is shown

#### Scenario: Status file removed alongside the socket
- **WHEN** a session with a hashed socket and a `status/<hash>.json` file is killed
- **THEN** both the socket and that session's `status/<hash>.json` file are removed, while other sessions' status files are untouched

#### Scenario: Kill with no status file present
- **WHEN** a session is killed but has no `status/<hash>.json` file (no Claude ran in it)
- **THEN** the kill removes the socket and reports no error over the absent status file

#### Scenario: Killing a dead session removes its socket
- **WHEN** the user kills a session whose master is gone, so the `pgrep` fallback's only match is the shell running the kill
- **THEN** that shell is not terminated, and the socket file is removed

### Requirement: Safe pattern matching
The fallback `pgrep` pattern SHALL have regex metacharacters in the socket path escaped, so that path characters such as `.` match literally and do not match unrelated processes.

#### Scenario: Metacharacters escaped
- **WHEN** the socket path contains `.` characters and the kill falls back to `pgrep`
- **THEN** the `.` characters are matched literally and processes whose command lines merely resemble the path under regex wildcards are not killed

### Requirement: Kill multiple selected sessions
When the tree view has multiple items selected, the kill command SHALL operate on every selected session. A single confirmation SHALL cover the whole selection, and the same termination-and-cleanup behaviour SHALL apply to each session.

#### Scenario: Kill a multi-selection
- **WHEN** the user selects three sessions, invokes Kill, and confirms once
- **THEN** all three dtach servers are terminated, their sockets removed, their terminals closed, and the tree refreshes

#### Scenario: Cancel a multi-selection kill
- **WHEN** the user selects several sessions, invokes Kill, and declines the confirmation
- **THEN** no session is killed and the tree is unchanged

### Requirement: Kill all sessions
The extension SHALL provide a "Kill All" command in the view title bar overflow. Activating it SHALL, after a single confirmation that states how many sessions will be killed, terminate every listed session and remove its socket.

#### Scenario: Kill all
- **WHEN** the user invokes Kill All with three sessions present and confirms
- **THEN** all three sessions are terminated, their sockets removed, and the tree is empty

#### Scenario: Kill all with no sessions
- **WHEN** the user invokes Kill All and no sessions exist
- **THEN** the command reports there is nothing to kill and does nothing

### Requirement: Kill removes the working-directory record
The kill SHALL also remove the session's working-directory record
(`<socketDir>/cwd/<hash>.json`) when the socket basename carries a hash.
Removal SHALL be best-effort: a missing record SHALL NOT be an error, and a
legacy socket with no hash SHALL skip it. This SHALL hold for single, multi-select
and Kill All, and for the kill that precedes a Restart.

#### Scenario: Record removed alongside the socket
- **WHEN** a session with a hashed socket and a `cwd/<hash>.json` record is killed
- **THEN** the socket and that record are removed, while other sessions' records are untouched

#### Scenario: Kill with no record present
- **WHEN** a session with no `cwd/<hash>.json` record is killed
- **THEN** the kill removes the socket and reports no error over the absent record
