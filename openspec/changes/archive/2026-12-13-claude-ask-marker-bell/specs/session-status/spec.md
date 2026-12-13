## MODIFIED Requirements

### Requirement: Live run-state badge per session

The panel SHALL display the live run-state of a Claude Code instance running
inside each session, appended to that session's row description. The state
vocabulary SHALL be exactly: **working**, **tool:`<name>`** (a tool is running,
with its name), **waiting** (blocked awaiting a tool-permission decision, or a
finished turn whose final message is marked as an ask),
**done** (Claude finished its turn — the user's move), and **idle** (a fresh
session not yet prompted, or otherwise quiet). The **waiting** state SHALL denote
a genuine block only; a session that is merely finished-and-unanswered SHALL be
**done**, not **waiting**. The **done** state SHALL persist until the session
next leaves it (a new prompt, a tool, or session end) and SHALL NOT decay on age.
A session with no available status SHALL render no badge and read exactly as it
does today; an **idle** session SHALL likewise render no badge.

#### Scenario: Claude working

- **WHEN** the session's Claude is processing a turn
- **THEN** the row shows a "working" badge alongside the existing age/attached description

#### Scenario: Claude running a tool

- **WHEN** the session's Claude is executing a tool named `Bash`
- **THEN** the row shows a "tool: Bash" badge

#### Scenario: Claude waiting on a permission decision

- **WHEN** the session's Claude is blocked awaiting a tool-permission decision
- **THEN** the row shows a "waiting" badge

#### Scenario: Claude finished on a marked ask

- **WHEN** the session's Claude finished its turn with a final message carrying a configured ask marker
- **THEN** the row shows a "waiting" badge, which persists until the next prompt

#### Scenario: Claude finished its turn

- **WHEN** the session's Claude has finished its turn and handed control back to the user
- **THEN** the row shows a "done" badge (not "waiting"), which persists until the next prompt

#### Scenario: Finished-and-unanswered does not become waiting

- **WHEN** a finished (done) session remains unanswered by the user for a prolonged period
- **THEN** the row continues to show "done" and SHALL NOT switch to "waiting"

#### Scenario: No status available

- **WHEN** a session has no status file (e.g. no Claude inside, hooks not installed, or a non-Linux host)
- **THEN** the row shows no run-state badge and its description is unchanged from the no-status behaviour
