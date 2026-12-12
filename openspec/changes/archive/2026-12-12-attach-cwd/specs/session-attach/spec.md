## ADDED Requirements

### Requirement: Attach opens in the session's working directory
When the extension creates a new terminal attaching (`dtach -a`) to a live
session, the terminal SHALL start in the current working directory of the
session's shell (the dtach master's child process). This SHALL apply to every
path that creates a fresh `-a` terminal, including reattach on startup and the
relaunch after a rename with `reflectProcessTitle` off. Restart in place is not
covered.

#### Scenario: Attach opens in the session's folder
- **WHEN** a session's shell is in `/work/api` and the user attaches to it with no terminal open for it
- **THEN** the attach client process's working directory is `/work/api`

#### Scenario: Reattach on startup opens in the session's folder
- **WHEN** a session whose shell is in `/work/api` is reattached on startup
- **THEN** its attach client's working directory is `/work/api`

### Requirement: Attach working directory is resolved lazily and safely
The session's working directory SHALL be resolved only when a new attach
terminal is about to be created, never when an open terminal is reused. When it
cannot be resolved, the terminal SHALL open at VS Code's default working
directory and the attach SHALL proceed normally.

#### Scenario: Unresolvable working directory falls back
- **WHEN** the session's shell cannot be found and the user attaches to it
- **THEN** the terminal opens at VS Code's default working directory and the attach succeeds

#### Scenario: Reuse does not resolve the working directory
- **WHEN** the user clicks a session that already has a live terminal in this window
- **THEN** the existing terminal is focused and no working-directory lookup runs
