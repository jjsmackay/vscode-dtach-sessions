## MODIFIED Requirements

### Requirement: Attach on click
The extension SHALL open an integrated terminal attached to a dtach session when the user clicks a tree item. The terminal SHALL be created using `vscode.window.createTerminal` with `shellPath: 'dtach'` and `shellArgs` derived from the socket path and configured redraw method.

Before creating a terminal, the extension SHALL determine whether the session's
socket still has a dtach master. When it does not — the socket outlived its
master, typically because the host restarted — the extension SHALL start a fresh
master on the **same** socket path rather than attaching to a socket that cannot
serve the connection.

The restart SHALL preserve the session's display name and its `_<hash>`
rename-invariant id, and SHALL run the configured startup command as session
creation does. It SHALL NOT mint a new socket path or hash.

The restart SHALL open the new shell in the session's recorded working
directory (see "Session working directory is recorded") when one is recorded
and it is still an existing directory. Otherwise it SHALL open at VS Code's
default working directory, without reporting the fallback.

The restart SHALL report itself once as information — naming the cause and
stating that the previous session's output is gone — and SHALL NOT ask for
confirmation, since the previous output is unrecoverable either way.

#### Scenario: Attach with winch redraw
- **WHEN** user clicks a session row and `redrawMethod` is `winch`
- **THEN** a terminal opens running `dtach -a <socket> -r winch` and is immediately focused

#### Scenario: Attach with ctrl_l redraw
- **WHEN** user clicks a session row and `redrawMethod` is `ctrl_l`
- **THEN** a terminal opens running `dtach -a <socket> -r ctrl_l`

#### Scenario: Attach with no redraw
- **WHEN** user clicks a session row and `redrawMethod` is `none`
- **THEN** a terminal opens running `dtach -a <socket>` with no `-r` flag

#### Scenario: Clicking a session whose master is gone restarts it in place
- **WHEN** the user clicks a session whose socket has no dtach master
- **THEN** a fresh master is started on the same socket path, a terminal opens attached to it, and the row keeps its name and hash

#### Scenario: An exited terminal is not reused instead of restarting
- **WHEN** the user clicks a session whose socket has no dtach master while a terminal for that session is still open but its process has exited
- **THEN** the exited terminal is not treated as an existing attachment, and the session is restarted in place

#### Scenario: The recorded working directory is restored
- **WHEN** a session whose shell was last recorded in `/work/api` is restarted in place, with no startup command configured
- **THEN** the restarted session's shell has `/work/api` as its working directory

#### Scenario: A renamed session's working directory is restored
- **WHEN** a session whose shell was recorded in `/work/api` is renamed, its master dies, and the user clicks it
- **THEN** the restarted session's shell has `/work/api` as its working directory

#### Scenario: The previous working directory is not recovered
- **WHEN** a session is restarted in place and its recorded directory no longer exists, or it has no record, or its socket has no hash
- **THEN** the shell opens at VS Code's default working directory, the restart succeeds, and no error or warning is shown

#### Scenario: The restart is reported once
- **WHEN** a session is restarted in place because its socket had no master
- **THEN** an information message states that the session was restarted and that the previous output is gone, with no confirmation prompt

#### Scenario: A restarted session runs the startup command
- **WHEN** a session is restarted in place and a startup command is configured
- **THEN** the startup command runs in the restarted session

#### Scenario: No doomed terminal is created
- **WHEN** the user clicks a session whose socket has no dtach master
- **THEN** no terminal is created that attaches to the dead socket, and no warning naming `dtachSessions.dtachPath` is shown

### Requirement: Attach opens in the session's working directory
When the extension creates a new terminal attaching (`dtach -a`) to a live
session, the terminal SHALL start in the current working directory of the
session's shell (the dtach master's child process). This SHALL apply to every
path that creates a fresh `-a` terminal, including reattach on startup and the
relaunch after a rename with `reflectProcessTitle` off. The shell SHALL be
identified correctly even while the `dtach -A` client that launched the
session is still running: that client's child is the master, not the shell,
and its working directory SHALL NOT be taken as the session's. Restart in
place is covered by "Attach on click" instead, since it has no live shell.

#### Scenario: Attach opens in the session's folder
- **WHEN** a session's shell is in `/work/api` and the user attaches to it with no terminal open for it
- **THEN** the attach client process's working directory is `/work/api`

#### Scenario: Reattach on startup opens in the session's folder
- **WHEN** a session whose shell is in `/work/api` is reattached on startup
- **THEN** its attach client's working directory is `/work/api`

#### Scenario: A live create client does not mislead the lookup
- **WHEN** a session was created in `/work`, its shell has since changed to `/work/api`, and the `dtach -A` client that created it is still running
- **THEN** the session's working directory resolves to `/work/api`, not `/work`

## ADDED Requirements

### Requirement: Session working directory is recorded
The extension SHALL persist each hashed session's last known shell working
directory in `<socketDir>/cwd/<hash>.json`, as a JSON object whose `cwd`
member is an absolute path, so it survives the session's master dying. The
file SHALL be published atomically, so a reader never sees a partial file.
Only an absolute path that is an existing directory SHALL be recorded by the
extension.

The record SHALL be written:
- when a session is created, once its socket is bound: the folder it was
  created in, or, when none was given, the shell's working directory as
  looked up then;
- whenever the extension resolves a live session's working directory, except
  for a session it is about to kill;
- on activation, for each live hashed session that has no record yet.
  Sessions that already have a record SHALL NOT be looked up by this sweep,
  and activation SHALL NOT delete any record.

Recording SHALL be best-effort: a failure SHALL NOT block the operation that
triggered it and SHALL NOT be shown to the user. Sockets without a hash SHALL
NOT be recorded.

#### Scenario: Create from a folder records it
- **WHEN** the user creates a session for folder `/work/api` from the Explorer
- **THEN** once the socket is bound, `cwd/<hash>.json` names `/work/api`

#### Scenario: Attach records the shell's folder
- **WHEN** a session's shell is in `/work/api` and the user attaches to it with no terminal open for it
- **THEN** `cwd/<hash>.json` names `/work/api`

#### Scenario: Activation records a session with no record
- **WHEN** the extension activates and a live session whose shell is in `/work/api` has no record
- **THEN** `cwd/<hash>.json` is written naming `/work/api`

#### Scenario: Activation leaves an existing record alone
- **WHEN** the extension activates and a live session already has a record
- **THEN** no working-directory lookup runs for that session and its record is unchanged
