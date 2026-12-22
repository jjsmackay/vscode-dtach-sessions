## 1. Implementation

- [x] 1.1 Add `activity` to `SortBy` and `SORT_BY_VALUES` in `src/provider.ts`, and a `listSessions()` case sorting by `statusFor(...)?.ts ?? mtimeMs`, descending.
- [x] 1.2 Add `activity` to the `dtachSessions.sortBy` enum and `enumDescriptions` in `package.json`.
- [x] 1.3 Add a "Last Activity" entry to `SORT_ORDERS` in `src/extension.ts`.

## 2. Verify

- [x] 2.1 Integration test: under `activity`, a session with a newer status `ts` sorts above a more recently created session without one; a newer `ts` on another session moves that one to the top.
- [x] 2.2 `npm run compile` and `xvfb-run -a npm test` pass.
