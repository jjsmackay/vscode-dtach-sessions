## MODIFIED Requirements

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

## ADDED Requirements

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
