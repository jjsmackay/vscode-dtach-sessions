# Spec Delta

## Purpose

Forking the Claude conversation running in one dtach session into a new dtach
session, so the fork and the original run side by side as independent rows.

## ADDED Requirements

### Requirement: Fork Session row command

The extension SHALL contribute a "Fork Session" command on the session row
context menu. When the row's status records a Claude conversation id, it SHALL
create a new dtach session that runs `claude --resume <id> --fork-session` and
SHALL leave the source session, its terminal and its status file unchanged.

#### Scenario: Fork a session running Claude

- **WHEN** the user runs Fork Session on `api`, whose status records conversation id `abc123`, and accepts the name prompt
- **THEN** a new session is created and opened whose shell runs `claude --resume abc123 --fork-session`, and `api` keeps running untouched

#### Scenario: Fork a detached session

- **WHEN** the user runs Fork Session on a detached row whose status records a conversation id
- **THEN** the fork is created the same way, and the source row stays detached

### Requirement: Fork replaces the startup command

A forked session SHALL run the fork command in place of the configured
`startupCommand`. It SHALL NOT also run `startupCommand`.

#### Scenario: startupCommand is claude

- **WHEN** `startupCommand` is `claude` and the user forks a session
- **THEN** the new session's shell receives only the fork command, and no second `claude` starts

### Requirement: Fork session name prompt

Fork Session SHALL prompt for the new session's name, with the same validation
as creating a session, prefilled with the next free numeric sibling of the
source's family (`api` → `api-2`). A name that is taken by the time the prompt
is accepted SHALL be deduped by the numeric-suffix rule, with a notice.
Dismissing the prompt SHALL create nothing.

#### Scenario: Accept the default

- **WHEN** the user forks `api` and sessions `api` and `api-2` exist
- **THEN** the prompt is prefilled with `api-3`, and accepting it creates `api-3`

#### Scenario: Fork of a sibling stays in the family

- **WHEN** the user forks `api-2` and only `api` and `api-2` exist
- **THEN** the prompt is prefilled with `api-3`

#### Scenario: Dismiss the prompt

- **WHEN** the user dismisses the name prompt
- **THEN** no session is created

### Requirement: Fork lineage hint

A forked session's row SHALL show its parent's name in its description,
marked `⑂`, and a "forked from" line in its tooltip. The link SHALL follow
renames of either session and SHALL keep the parent's last known name after
the parent is killed. Killing or restarting the fork SHALL drop its link.

#### Scenario: Hint shown

- **WHEN** the user forks `api` into `api-2`
- **THEN** the `api-2` row's description ends `⑂ api` and its tooltip reads "forked from api"

#### Scenario: Parent renamed

- **WHEN** the parent `api` of fork `api-2` is renamed to `web`
- **THEN** the `api-2` row shows `⑂ web`

#### Scenario: Parent killed

- **WHEN** the parent `api` of fork `api-2` is killed
- **THEN** the `api-2` row still shows `⑂ api`

#### Scenario: Fork restarted

- **WHEN** the fork `api-2` is restarted
- **THEN** the restarted row shows no lineage hint

### Requirement: Fork working directory

A forked session's shell SHALL start in the working directory recorded with
the conversation id. When none is recorded, or it no longer exists, it SHALL
fall back to the source session's working directory. When that also cannot be
resolved, it SHALL use the default directory.

#### Scenario: Recorded cwd used

- **WHEN** the status records cwd `/home/u/projects/api` and the user forks the session
- **THEN** the fork's shell starts in `/home/u/projects/api`

#### Scenario: Recorded cwd no longer exists

- **WHEN** the recorded cwd has been deleted since it was recorded and the user forks the session
- **THEN** the fork falls back to the source session's working directory, or the default, and still launches

### Requirement: Fork refused without a recorded conversation

When the row's status records no conversation id, Fork Session SHALL create
no session and SHALL show a message saying no Claude conversation is recorded
for that session. The message SHALL tell the user that Install Claude Status
Hooks must be re-run if the installed forwarder predates conversation-id
recording.

#### Scenario: No Claude ever ran

- **WHEN** the user runs Fork Session on a session with no status file
- **THEN** no session is created and the message explains that no Claude conversation is recorded

#### Scenario: Old forwarder

- **WHEN** the status file has a state but no conversation id
- **THEN** no session is created and the message tells the user to re-run Install Claude Status Hooks

### Requirement: Fork refused before the first prompt

When the status records a transcript path and no file exists there, Fork
Session SHALL create no session and SHALL show a message telling the user to
send Claude a prompt first. Claude writes the transcript on the first prompt,
so a never-prompted conversation cannot be resumed.

#### Scenario: Claude started but never prompted

- **WHEN** Claude has started in `api` (status idle, transcript file absent) and the user runs Fork Session
- **THEN** no session is created and the message says to send a prompt first

### Requirement: Fork from a dead session

Fork Session SHALL use the recorded conversation id even when the source
session's dtach master is gone, because the conversation lives on disk and not
in the dead process. It SHALL NOT restart the source session.

#### Scenario: Source master killed

- **WHEN** a session's master was OOM-killed, its status file still records conversation id `abc123`, and the user forks it
- **THEN** a new session runs `claude --resume abc123 --fork-session`, and the dead source row is not restarted
