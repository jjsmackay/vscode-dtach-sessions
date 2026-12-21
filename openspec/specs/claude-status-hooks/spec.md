# claude-status-hooks Specification

## Purpose

Installing, uninstalling, and managing the Claude Code status hook integration: the forwarder's /proc correlation and no-op behaviour, the per-hash status files it writes atomically, idempotent merge into ~/.claude/settings.json, the stable forwarder install path, and the detection-gated install nudge.

## Requirements

### Requirement: Forwarder correlates a hook to a session via /proc

The forwarder SHALL determine which dtach session a firing Claude hook belongs
to by walking the process-ancestor chain through `/proc` to find the dtach
master process whose command line contains a `*.dtach` socket path, then
extracting the rename-invariant 6-hex hash from that socket's basename. When no
ancestor carrying a `.dtach` path is found, the forwarder SHALL exit successfully
without writing any file. The no-status path SHALL be cheap, since the hook is
host-global and fires for every Claude session on the machine.

#### Scenario: Claude running inside a dtach session

- **WHEN** the forwarder fires and a dtach master with a `*.dtach` socket is found among its ancestors
- **THEN** it resolves the session hash from that socket and records state for that hash

#### Scenario: Claude running outside any dtach session

- **WHEN** the forwarder fires and no ancestor command line contains a `.dtach` path
- **THEN** it exits successfully without writing any file

#### Scenario: Non-Linux host

- **WHEN** the forwarder runs where `/proc` ancestor data is unavailable
- **THEN** it exits successfully without writing any file

### Requirement: Forwarder writes current state to a per-hash status file

The forwarder SHALL record the current state as a single per-hash file under the
`status/` directory using an atomic write (write-then-rename), recording the
state, any tool name, and an event timestamp. It SHALL map Claude lifecycle
events to states as: SessionStart to idle; UserPromptSubmit and PostToolUse to
working; PreToolUse to tool with the tool name; Stop to done, or to waiting when
the turn's final assistant message contains a line that begins (after optional
leading whitespace) with a configured ask marker. The Notification
event SHALL be mapped by its subtype: a permission-request notification (Claude
blocked awaiting a tool-permission decision) to waiting; an idle-prompt
notification (fired when the user has simply not yet replied to a finished turn)
SHALL NOT set waiting and SHALL leave the recorded state unchanged. On SessionEnd
it SHALL remove the session's status file.

#### Scenario: Tool use recorded

- **WHEN** a PreToolUse event fires for tool `Bash` under a resolved session hash
- **THEN** the hash's status file records state "tool" with name "Bash" and a current timestamp

#### Scenario: Turn finished recorded as done

- **WHEN** a Stop event fires under a resolved session hash and the final message has no line starting with an ask marker
- **THEN** the hash's status file records state "done" with a current timestamp

#### Scenario: Turn ending on a marked ask recorded as waiting

- **WHEN** a Stop event fires, the ask markers are `["🟨"]`, and a line of the final message begins (after optional leading whitespace) with `🟨`
- **THEN** the hash's status file records state "waiting"

#### Scenario: Marker in a list item does not raise waiting

- **WHEN** a Stop event fires with markers `["🟨"]` and the final message's only `🟨` follows a list bullet (`- 🟨 x`)
- **THEN** the hash's status file records state "done"

#### Scenario: Marker mentioned mid-line does not raise waiting

- **WHEN** a Stop event fires and the final message contains `🟨` only after other text on its line
- **THEN** the hash's status file records state "done"

#### Scenario: Missing message falls back to done

- **WHEN** a Stop event fires and the payload carries no final message text
- **THEN** the hash's status file records state "done"

#### Scenario: Missing or malformed marker list falls back to done

- **WHEN** a Stop event fires and the mirrored marker list is missing, malformed, or holds no usable marker
- **THEN** the hash's status file records state "done"

#### Scenario: Blank markers are ignored

- **WHEN** the marker list is `["", "  "]` and a Stop event fires with any final message
- **THEN** the hash's status file records state "done"

#### Scenario: Variation selector does not affect matching

- **WHEN** the marker list is `["⚠️"]` (with U+FE0F) and a line of the final message begins with `⚠` (without it)
- **THEN** the hash's status file records state "waiting"

#### Scenario: Permission request recorded as waiting

- **WHEN** a Notification event of the permission-request subtype fires under a resolved session hash
- **THEN** the hash's status file records state "waiting"

#### Scenario: Idle-prompt does not raise waiting

- **WHEN** a Notification event of the idle-prompt subtype fires under a hash whose recorded state is "done" or "waiting"
- **THEN** the status file is not changed

#### Scenario: Session end cleans up

- **WHEN** a SessionEnd event fires under a resolved session hash
- **THEN** the hash's status file is removed

#### Scenario: Concurrent events resolve to current state

- **WHEN** two events for the same hash arrive in close succession
- **THEN** the status file reflects the later event (last-write-wins), with no partial/torn file observable by a reader

### Requirement: Install merges the forwarder into Claude settings idempotently

The Install command SHALL register the forwarder under each relevant Claude
lifecycle event in `~/.claude/settings.json` by merging into the existing
configuration without removing or altering the user's other hooks, and SHALL be
idempotent (re-running does not create duplicate entries). Install SHALL copy
the bundled forwarder to a stable path (`~/.dtach-sessions/hook`) and reference
that path, so an extension update does not break the wiring.

Install SHALL additionally self-test for `python3` on the extension host. The
result SHALL NOT block or alter the wiring — installation always completes — but
when `python3` cannot be found, Install SHALL append a non-blocking advisory to
its success message so that a "hooks installed but no status ever appears"
outcome is explained rather than silent. The advisory SHALL acknowledge that the
check runs on the extension host, whose `PATH` may differ from the host that
runs Claude.

#### Scenario: Install preserves existing user hooks

- **WHEN** the user already has their own hooks configured and runs Install
- **THEN** the forwarder entries are added and all pre-existing user hooks remain intact

#### Scenario: Install is idempotent

- **WHEN** Install is run a second time
- **THEN** no duplicate forwarder entries are added and the stable forwarder copy is refreshed

#### Scenario: Install notes a restart is needed

- **WHEN** Install completes
- **THEN** the user is told that already-running Claude sessions will not show status until restarted, because Claude reads hooks at session start

#### Scenario: Install warns when python3 is absent

- **WHEN** Install completes on a host where `python3` is not found by the extension-host self-test
- **THEN** the forwarder is still installed and wired, and the success message additionally advises that `python3` was not found and that status will not appear until it is available

#### Scenario: Install does not warn when python3 is present

- **WHEN** Install completes on a host where the self-test finds `python3`
- **THEN** no python3 advisory is appended to the success message

### Requirement: Uninstall removes only the forwarder's entries

The Uninstall command SHALL remove the forwarder entries from
`~/.claude/settings.json`, identified by the forwarder path, leaving all other
hooks untouched.

#### Scenario: Uninstall is surgical

- **WHEN** Uninstall is run
- **THEN** only entries referencing the forwarder path are removed and the user's other hooks remain

### Requirement: Install nudge is detection-gated and dismissible

The extension SHALL offer a one-time install prompt only when all hold: Claude
is detected on the host (the `~/.claude/` directory exists), the forwarder hooks
are not already installed, and the user has not previously dismissed the prompt.
Dismissal SHALL persist per-host in global state so "Don't ask again" survives
across windows. PATH SHALL NOT be used to detect Claude.

#### Scenario: Nudge offered once

- **WHEN** `~/.claude/` exists, hooks are not installed, and no prior dismissal is recorded
- **THEN** the extension offers Install / Not now / Don't ask again

#### Scenario: Dismissal sticks across windows

- **WHEN** the user chose "Don't ask again"
- **THEN** the nudge is not shown again in this or any other window on the host

#### Scenario: No nudge without Claude

- **WHEN** `~/.claude/` does not exist on the host
- **THEN** no install nudge is shown

### Requirement: Ask markers are configurable and reach the forwarder without a reinstall

The extension SHALL expose a machine-scoped setting `dtachSessions.claudeAskMarkers`,
a list of non-empty strings defaulting to `[]` (detection off). The extension
SHALL write the current list to a file in the status directory on activation and
whenever the setting or the socket directory changes, regardless of whether
status display is enabled, so the forwarder uses the new list on its next Stop
event without a reinstall.

#### Scenario: Default leaves detection off

- **WHEN** the extension activates with the default setting and a Stop fires whose final message has a line starting with `🟨`
- **THEN** the hash's status file records state "done"

#### Scenario: Setting change takes effect without reinstall

- **WHEN** the user sets `dtachSessions.claudeAskMarkers` to `["❓"]`
- **THEN** the mirrored marker file lists `❓`, and a later Stop whose final message has a line starting with `❓` records "waiting"

#### Scenario: Written while status display is off

- **WHEN** `dtachSessions.showClaudeStatus` is false and the marker setting changes
- **THEN** the mirrored marker file is still rewritten

### Requirement: Forwarder records the session shell's working directory

On every hook event except `SessionEnd`, when the forwarder has resolved a
hashed session, it SHALL read the working directory of the session's shell
(the dtach master's child on the forwarder's ancestor chain) and write it to
`<socket-dir>/cwd/<hash>.json` as `{"cwd": "<abs path>", "ts": <epoch ms>}`,
where `<socket-dir>` is the directory of the socket it found. It SHALL do this
regardless of whether the event changes the recorded run-state (including
Notification subtypes that leave the status untouched). It SHALL publish the
file atomically, and MAY skip the write when the recorded folder is unchanged.
Any failure SHALL leave the hook's exit status and the status-file behaviour
unaffected. `SessionEnd` SHALL NOT remove the record.

#### Scenario: Forwarder records the shell's folder

- **WHEN** the forwarder fires inside a session whose shell's working directory is `/work/api`
- **THEN** `cwd/<hash>.json` names `/work/api`

#### Scenario: An ignored notification still records the folder

- **WHEN** a `Notification` with a subtype that leaves the status unchanged fires inside a session whose shell is in `/work/api`
- **THEN** the status file is untouched and `cwd/<hash>.json` names `/work/api`

#### Scenario: SessionEnd keeps the record

- **WHEN** `SessionEnd` fires inside a session with a `cwd/<hash>.json` record
- **THEN** the status file is removed and the record remains
