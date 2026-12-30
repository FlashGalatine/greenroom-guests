# Mutation harness

`npm run mutation` checks the checks. It injects one small, deliberate bug at a time into a **copy** of the repository and runs the test
suites against it. A bug that makes a suite fail is *killed*; one that no suite notices *survived*, which means a missing test (or a
change that really does not matter: an *equivalent* or *redundant* mutant, to be recognised by reading it).

```
npm run mutation -- --check                 # do the patches still apply? (runs nothing, takes a second)
npm run mutation -- --only=M18 --jobs=1     # one mutant
npm run mutation -- --jobs=4                # all of them, four copies at a time (hours: each run is a full suite)
npm run mutation -- --only=M18 --repeat=5   # a kill has to be repeatable: five runs, five kills
```

- `mutants.mjs` holds the mutants. Each is a literal `from` → `to` patch of one file (`from` must occur exactly once), a
  `note` saying what bug it models, and a `suite`: `v` = `npm run verify`, `r` = `npm run verify:render` and then verify, `c` =
  `npm run verify:cs` and then verify. They started as the 85 mutants of the 2026-11 test audit (written against commit cf6b685) and were
  updated for the current code. Two additional probes cover atomic save and director nudge.
  The `status` field distinguishes original patches (`same`), updated patches
  (`reexpressed`), removed behaviour (`obsolete`, skipped) and added coverage (`new`).
- `run.mjs` copies the repository (without `.git`, `node_modules` and `backups`, and **without the per-install files**: the bot token, the
  saved voice config, room-password snapshots and atomic-write leftovers; the two `node_modules` folders are linked, not copied), applies a
  mutant to the copy, runs its suites there on ports of its own (24000 and up, each copy a block of 300; `--port-base=` picks another block, and
  the ports are checked free first; nothing near Streamer.bot's 7474 and 8080 or the bridge's 749x) with an allowlisted environment,
  stops at the first failing check, and appends one JSON line per mutant to the results file (default `<temp>/greenroom-mutation/results.jsonl`).
- By default confirmation is on. The runner first requires a clean baseline
  when confirming or running more than five mutations. An incomplete baseline
  stops the run. Use `--baseline=0` to diagnose harness issues or when a
  matching clean run is available separately.
- `KILLED` records a printed assertion. `text: true` flags a source comparison.
  A confirmed result requires the same named check in the same suite twice.
  A different result on retry is `FLAKY`. Only a complete pass through every
  requested suite can yield `SURVIVED`.
- An exception, startup failure or missing summary yields `ERROR`.
  `SKIPPED` records a required check that did not run. `TIMEOUT` and
  `BADPATCH` mean the run expired or the patch no longer matches.
  These results and `FLAKY` make the command exit nonzero. When testing C#
  set `GREENROOM_NEWTONSOFT_DLL` to the installed serializer path.
- Each slot owns its temporary files under the run directory. The runner
  removes this directory even after terminating a suite at its first failure,
  unless `--keep` is set.
- **Read a kill by an unrelated check with suspicion.** Several copies at once load the machine, and a timing-sensitive check can fail under load
  whatever the mutant does (R13e, GRN-22 and GRN-49 were seen to). Re-run such a mutant with fewer copies and `--confirm=1` before
  believing it.
- Nothing in this checkout is modified, and nothing connects to a live Streamer.bot, bridge or Discord: it is the same harness
  `npm run verify` and `npm run verify:render` are.

When code a mutant patches is rewritten, `--check` says so; re-express the mutant (same bug, new code) rather than deleting it.
