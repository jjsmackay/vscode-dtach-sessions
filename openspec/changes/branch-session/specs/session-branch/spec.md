# Spec Delta

## Purpose

Forking the Claude conversation running in one dtach session into a new dtach
session, so the branch and the original run side by side as independent rows.

## ADDED Requirements

### Requirement: Branch Session row command

The extension SHALL contribute a "Branch Session" command on the session row
context menu. When the row's status records a Claude conversation id, it SHALL
create a new dtach session that runs `claude --resume <id> --fork-session` and
SHALL leave the source session, its terminal and its status file unchanged.

#### Scenario: Branch a session running Claude

- **WHEN** the user runs Branch Session on `api`, whose status records conversation id `abc123`
- **THEN** a new session is created and opened whose shell runs `claude --resume abc123 --fork-session`, and `api` keeps running untouched

#### Scenario: Branch a detached session

- **WHEN** the user runs Branch Session on a detached row whose status records a conversation id
- **THEN** the branch is created the same way, and the source row stays detached

### Requirement: Branch replaces the startup command

A branch session SHALL run the fork command in place of the configured
`startupCommand`. It SHALL NOT also run `startupCommand`.

#### Scenario: startupCommand is claude

- **WHEN** `startupCommand` is `claude` and the user branches a session
- **THEN** the new session's shell receives only the fork command, and no second `claude` starts

### Requirement: Branch session naming

A branch session SHALL be named `<source-name>-branch`. When that name is
taken, it SHALL use the existing numeric-suffix collision rule and take the
first free `-N` suffix.

#### Scenario: First branch

- **WHEN** the user branches `api` and no session `api-branch` exists
- **THEN** the new session is named `api-branch`

#### Scenario: Repeat branch

- **WHEN** the user branches `api` and `api-branch` already exists
- **THEN** the new session is named `api-branch-2`

### Requirement: Branch working directory

A branch session's shell SHALL start in the working directory recorded with
the conversation id. When none is recorded, it SHALL fall back to the source
session's working directory. When that also cannot be resolved, it SHALL use
the default directory.

#### Scenario: Recorded cwd used

- **WHEN** the status records cwd `/home/u/projects/api` and the user branches the session
- **THEN** the branch's shell starts in `/home/u/projects/api`

#### Scenario: Recorded cwd no longer exists

- **WHEN** the recorded cwd has been deleted since it was recorded and the user branches the session
- **THEN** the branch falls back to the source session's working directory, or the default, and still launches

### Requirement: Branch refused without a recorded conversation

When the row's status records no conversation id, Branch Session SHALL create
no session and SHALL show a message saying no Claude conversation is recorded
for that session. The message SHALL tell the user that Install Claude Status Hooks
must be re-run if the installed forwarder predates conversation-id recording.

#### Scenario: No Claude ever ran

- **WHEN** the user runs Branch Session on a session with no status file
- **THEN** no session is created and the message explains that no Claude conversation is recorded

#### Scenario: Old forwarder

- **WHEN** the status file has a state but no conversation id
- **THEN** no session is created and the message tells the user to re-run Install Claude Status Hooks

### Requirement: Branch refused before the first prompt

When the status records a transcript path and no file exists there, Branch
Session SHALL create no session and SHALL show a message telling the user to
send Claude a prompt first. Claude writes the transcript on the first prompt,
so a never-prompted conversation cannot be resumed.

#### Scenario: Claude started but never prompted

- **WHEN** Claude has started in `api` (status idle, transcript file absent) and the user runs Branch Session
- **THEN** no session is created and the message says to send a prompt first

### Requirement: Branch from a dead session

Branch Session SHALL use the recorded conversation id even when the source
session's dtach master is gone, because the conversation lives on disk and not
in the dead process. It SHALL NOT restart the source session.

#### Scenario: Source master killed

- **WHEN** a session's master was OOM-killed, its status file still records conversation id `abc123`, and the user branches it
- **THEN** a new session runs `claude --resume abc123 --fork-session`, and the dead source row is not restarted
