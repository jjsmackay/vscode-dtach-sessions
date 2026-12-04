# Spec Delta

## MODIFIED Requirements

### Requirement: Confirmation before kill
The kill command SHALL require explicit user confirmation before terminating the session.
For a single session (inline icon, or context menu on one row), confirmation SHALL be inline
on that row, with no modal dialog. The first activation arms the row; a second, explicit
Confirm action runs the kill. A multi-selection and Kill All SHALL keep a modal confirmation.

#### Scenario: Kill arms the row
- **WHEN** the user activates Kill on a single session row
- **THEN** no dialog is shown and nothing is killed; the row's description reads `Kill?`, its normal inline actions are replaced by Confirm and Cancel icons, and clicking the row body does not attach

#### Scenario: User confirms
- **WHEN** a row is armed for kill and the user activates its Confirm icon
- **THEN** the kill proceeds and the tree refreshes

#### Scenario: User cancels
- **WHEN** a row is armed for kill and the user activates its Cancel icon
- **THEN** no process is killed, no socket is removed, and the row returns to its normal state

#### Scenario: Armed row times out
- **WHEN** a row is armed for kill and the user does nothing for 5 seconds
- **THEN** the row disarms and returns to its normal state with nothing killed

#### Scenario: Multi-selection keeps the modal
- **WHEN** the user invokes Kill with several rows selected
- **THEN** a single modal confirmation is shown, as before, and no row is armed

## ADDED Requirements

### Requirement: One armed row at a time
At most one session row SHALL be armed for confirmation at any time, across Kill and Restart.
Arming a row SHALL disarm any other armed row without running its action. A row SHALL stay
armed across a tree refresh until it is confirmed, cancelled, timed out or displaced.

#### Scenario: Arming another row disarms the first
- **WHEN** row A is armed for kill and the user activates Kill on row B
- **THEN** row A returns to its normal state with nothing killed, and row B is armed

#### Scenario: Armed state survives a refresh
- **WHEN** a row is armed and the tree refreshes before the timeout (status change, manual refresh)
- **THEN** the row is still armed after the refresh

#### Scenario: Armed session disappears
- **WHEN** a row is armed and its session is removed by another means before confirmation
- **THEN** the armed state is dropped and no kill runs
