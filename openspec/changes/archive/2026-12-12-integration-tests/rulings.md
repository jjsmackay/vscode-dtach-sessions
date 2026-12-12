# Rulings

1. 2026-12-11 Task 1.1 (xvfb on the dev host): done. xvfb and the Electron runtime libraries are installed; `xvfb-run -a true` exits 0.
2. 2026-12-11 Task 5.2 (fork tests): conditional by design. fork-session is not on main, so record checks 12-15 as a follow-up instead of building them.
3. 2026-12-12 Builder decision (mocha version): accepted. mocha stays on ^11 because VS Code 1.90's extension host runs Node 20.9; the dev-only `npm audit` findings via minimatch are accepted.
4. 2026-12-12 Builder decision (fixed waits): accepted. Check 3 waits 1.5 s to prove a negative, and check 9 waits 2 s before `pkill -9` to stay outside the fast-close warning window.
5. 2026-12-12 Builder decision (CI cache key): accepted. The key is per matrix version; `stable` re-downloads after a VS Code release.
