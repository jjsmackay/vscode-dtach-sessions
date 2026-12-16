# Spec Delta

## ADDED Requirements

### Requirement: Terminal tab colour reflects run-state

The extension SHALL colour the tab text of a session's attached terminal by the session's effective (post-decay) run-state: an amber attention colour for **waiting**, green for **done**, and the default colour for every other state or no status. The colour SHALL derive from the same effective state as the session's row. Where VS Code gives a selected tab its own selection colour, that colour MAY win.

#### Scenario: Waiting session's tab is amber

- **WHEN** an attached session's effective state is waiting
- **THEN** its terminal tab text is amber

#### Scenario: Done session's tab is green

- **WHEN** an attached session's effective state is done
- **THEN** its terminal tab text is green

#### Scenario: Working session's tab is uncoloured

- **WHEN** an attached session is working, running a tool, idle, or has no status
- **THEN** its terminal tab text has the default colour

#### Scenario: Renamed session keeps its colour

- **WHEN** an attached waiting session is renamed
- **THEN** its terminal tab text stays amber

### Requirement: Terminal tab colour updates live

The tab colour SHALL update when the session's run-state changes, without a manual refresh and whether or not the Sessions view is visible.

#### Scenario: Answering clears the amber

- **WHEN** a waiting session's Claude receives the next prompt
- **THEN** its terminal tab text returns to the default colour

#### Scenario: Sessions view hidden

- **WHEN** the Sessions view is hidden and an attached session starts waiting
- **THEN** its terminal tab text turns amber

### Requirement: Only a session's own tab is coloured

The extension SHALL colour a tab only when it has positively identified the tab's terminal as that session's. A terminal that merely shares a session's name is not that session's. Any other tab, including one whose terminal can't be identified, SHALL keep its default colour, and a failed identification SHALL NOT show the user an error.

#### Scenario: Other terminals are untouched

- **WHEN** a session is waiting and the window also has ordinary, hidden or closed terminals, opened in any order
- **THEN** only that session's tab is amber

#### Scenario: Same-named terminal

- **WHEN** `dtachSessions.reflectProcessTitle` is off and an ordinary terminal has the same name as a waiting session
- **THEN** that terminal's tab keeps its default colour

#### Scenario: Unidentifiable tab

- **WHEN** VS Code gives no way to identify a tab's terminal
- **THEN** the tab keeps its default colour and no error is shown

### Requirement: Terminal tab colour can be turned off

The `dtachSessions.colorTerminalTabs` setting (default on) SHALL control tab colouring, and a change to it SHALL apply without a window reload. While it is off, the extension SHALL NOT try to identify tabs. No tab SHALL be coloured while the live-status feature is disabled.

#### Scenario: Setting turned off

- **WHEN** the user turns `dtachSessions.colorTerminalTabs` off while a tab is amber
- **THEN** the tab returns to the default colour and the session's row still shows waiting

#### Scenario: Setting turned back on

- **WHEN** the user turns `dtachSessions.colorTerminalTabs` back on while an attached session is waiting
- **THEN** its terminal tab text turns amber without a reload

#### Scenario: Live status disabled

- **WHEN** the live-status feature is off
- **THEN** no tab is coloured, whatever `dtachSessions.colorTerminalTabs` says
