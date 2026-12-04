# Spec Delta

## MODIFIED Requirements

### Requirement: Confirmation before restart
The restart command SHALL require explicit user confirmation before terminating
the session, since restarting destroys whatever the session is running.
Confirmation SHALL be inline on the session's row, with no modal dialog: the
first activation arms the row, and a second, explicit Confirm action runs the
restart. Arming follows the same one-armed-row, refresh and 5-second timeout
rules as Kill.

#### Scenario: Restart arms the row
- **WHEN** the user activates Restart on a session row
- **THEN** no dialog is shown and nothing is terminated; the row's description reads `Restart?` and its normal inline actions are replaced by Confirm and Cancel icons

#### Scenario: User confirms
- **WHEN** a row is armed for restart and the user activates its Confirm icon
- **THEN** the restart proceeds

#### Scenario: User cancels
- **WHEN** a row is armed for restart and the user activates its Cancel icon, or 5 seconds pass with no action
- **THEN** no process is killed, no socket is removed or created, and the row returns to its normal state
