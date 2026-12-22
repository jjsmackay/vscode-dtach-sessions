## Why

Each row shows a relative time: the age of the session's last Claude hook event when a status exists, otherwise the socket's creation time. No order sorts on that time. `status` uses it only as a tiebreak inside its attention groups, and `lastAttached` follows socket `ctime`, which ignores Claude activity. There's no way to put "what moved most recently" at the top.

## What Changes

- Add a fifth `dtachSessions.sortBy` value, `activity`: by the row's shown age (live status `ts` when a status exists, socket `mtime` otherwise), most recent first.
- Add it to the Set Sort Order QuickPick as "Last Activity".

The default order is unchanged.

## Capabilities

### Modified Capabilities
- `session-list`: the configurable order gains `activity`.

## Impact

- `src/provider.ts`: `SortBy`, `SORT_BY_VALUES`, and a new `listSessions()` case. It joins statuses through `statusFor`, as `status` does, so a dead session's stale `ts` is ignored, as it is on the row.
- `src/extension.ts`: QuickPick entry.
- `package.json`: enum value and description.
- Integration test for the order.
