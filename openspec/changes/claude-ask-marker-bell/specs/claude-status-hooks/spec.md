## MODIFIED Requirements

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

## ADDED Requirements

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
