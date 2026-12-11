# Spec Delta

## ADDED Requirements

### Requirement: Forwarder records the Claude conversation id and cwd

Whenever the forwarder writes a status file, it SHALL also record the hook
payload's `session_id`, `transcript_path` and `cwd` when the payload carries them, and SHALL omit
either field when absent. Events that leave the status file untouched SHALL
leave these fields untouched too.

#### Scenario: Conversation id and cwd recorded

- **WHEN** a Stop event fires under a resolved session hash with payload `session_id` `abc123` and `cwd` `/home/u/projects/api`
- **THEN** the hash's status file records state "done", session id `abc123` and cwd `/home/u/projects/api`

#### Scenario: Conversation id follows /branch and /clear

- **WHEN** the user runs `/branch` inside a session, and the next event's payload carries a new `session_id`
- **THEN** the status file records the new id, so a later Branch Session forks the conversation currently running there

#### Scenario: Payload without the fields

- **WHEN** an event's payload carries no `session_id` or `cwd`
- **THEN** the status file is written without those fields
