# Rulings

1. Fold the `sessionCwd` skip-dtach-children fix into this change (Jono, 2026-12-22).
2. The forwarder records the session shell's folder; this adds a shared contract and needs Install Claude Status Hooks re-run (Jono, 2026-12-22).
3. Activate sweep covers only live sessions with no record; no pruning on activate (Jono, 2026-12-22).
4. Defaults accepted as listed in design.md decisions 1, 3, 5 and 6, and the accepted gaps (Jono, 2026-12-22).
5. This change reverses the attach-cwd change's non-goal on restart in place; that is intended.
