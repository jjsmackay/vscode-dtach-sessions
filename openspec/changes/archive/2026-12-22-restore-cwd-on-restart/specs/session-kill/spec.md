## ADDED Requirements

### Requirement: Kill removes the working-directory record
The kill SHALL also remove the session's working-directory record
(`<socketDir>/cwd/<hash>.json`) when the socket basename carries a hash.
Removal SHALL be best-effort: a missing record SHALL NOT be an error, and a
legacy socket with no hash SHALL skip it. This SHALL hold for single, multi-select
and Kill All, and for the kill that precedes a Restart.

#### Scenario: Record removed alongside the socket
- **WHEN** a session with a hashed socket and a `cwd/<hash>.json` record is killed
- **THEN** the socket and that record are removed, while other sessions' records are untouched

#### Scenario: Kill with no record present
- **WHEN** a session with no `cwd/<hash>.json` record is killed
- **THEN** the kill removes the socket and reports no error over the absent record
