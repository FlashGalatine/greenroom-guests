# Releasing and installing Greenroom

## Choose a compatible reader

**The tagged v1.0.114 viewer reads role addresses as numbered slot 1.** Some later
development builds have the same version string. Until the first coordinated
role release ships, use numbered URLs on released installations. A candidate
is for a spare. Keep its full commit ID with the test report.

For role URLs, the minimum supported set is the first release containing
[the role check](../control/role-readers.js), its matching dock, director,
camera, standalone plate, shared reader, Streamer.bot client and VDO URL
helper. Use the archive and commit from that release together. Whenever you
copy a role address the dock checks both pages and all three scripts
(`nameplate-shared.js`, `panel-client-sb.js` and `vdo-url.js`). Open the
dock on loopback so Web Crypto is available.
A missing, old or mixed set stops the copy. Check the maps and reload all the
pages before retrying. Existing OBS URLs, custom integrations and cached
pages still need a manual refresh.

For a reader change, run `node tools/release.mjs pins`. It prints the expected
inputs’ current hashes and exits unsuccessfully if the pins differ. Review the
code and repeat the role, numbered and newer-schema tests before updating the
pins. The dock normalizes line endings and allows the standalone plate’s style
block to vary. The installation check compares every served byte, including CSS.
Neither check authenticates a server or replaces review of the source.

## Prepare a release

1. Finish review and merge the coordinated changes. Confirm the Interview copy
   of `nameplate-shared.js` matches the accepted Greenroom source. Use a clean,
   full Git checkout at the freshly fetched `origin/main`. Use Node 22.12 or
   newer, npm and tar. Keep tokens, saved settings, recordings, state and
   generated test files outside the checkout.
2. Read the Unreleased notes, then run `node tools/release.mjs prepare`.
   The patch number is `git rev-list --count HEAD` **before** the release
   commit. Review the changes to both package files, both lockfiles, the dock’s
   expected bridge version and the dated changelog. The command writes only
   those six files. It makes no commit, tag or upload.
3. Review and land just that change as the next single commit named
   `Release 1.0.N`. Here `N` is the count above. If the base changes, prepare
   again from the new base. Fetch and check the actual release commit on main.
   Stage with `--release`. The tool checks the parent count, subject, six paths,
   package versions, changelog and reader pins.
4. Test a fresh extraction of the staged tar using the [verification procedure](../README.md#verification-no-streamerbot-discord-or-camera-needed).
   Verify all three suites including the real serializer, both lockfiles and
   audits with and without development dependencies. A skip leaves the run
   incomplete. Run the paired Interview suite and all nine pages in Edge and
   Chrome. Check three different commentators, winner 1, numbered slot 1, a
   missing role, refusal of a newer schema and backup recovery.
5. Only after approval, tag that exact commit `v1.0.N` and attach the tested
   `greenroom-v1.0.N.tar`. Record the full commit, archive SHA-256 and paired
   reader revision. Download the published asset, verify its digest, extract
   it afresh and repeat the acceptance checks before rollout. Stop if its
   bytes differ. Keep private installation manifests and paste files local.

## Stage each profile separately

Run from a clean checkout. Create the private parent directory first. These
examples stage a **candidate** with one Interview checkout. For an approved
release append `--release` to `stage` and compare its archive digest to the
published digest. Replace the paths and profile name. Use the final absolute
destination on the target computer because the launcher embeds that path.

```sh
node tools/release.mjs stage ../staging/studio-a --profile "Studio A" --kit ../interview
npm --prefix ../staging/studio-a/app ci --omit=dev --ignore-scripts
npm --prefix ../staging/studio-a/app/sidecar ci --omit=dev --ignore-scripts
node tools/release.mjs check ../staging/studio-a --profile "Studio A" --kit ../interview
```

Repeat with a new folder and its own identity. Omit `--kit` on both commands
for a profile without Interview. Use a clean, pinned Interview checkout and
verify its generated pages and local branding assets separately. The kit check
records its commit and compares the vendored reader after newline normalization.

| Private output | How to use it |
| --- | --- |
| `greenroom-*.tar` | Git archive of a single commit. A candidate’s filename contains its abbreviated commit. |
| `app/` | Keep the extracted code unchanged. Map only `app/control` to `greenroom-control` and `app/overlay` to `greenroom-overlay`. |
| `paste/` | Five C# sources. Only the launcher’s `BUNDLE` line differs from the normalized templates. |
| `manifest.json` | Store a separate trusted copy. It records the profile, commit, build, hashes, maps, launcher path and optional Interview revision. |

Keep the bridge’s private files in that profile’s `app/sidecar` only. Review
`bridge-profile.json`, `discord-tokens.json` and `discord-voice-config.json`
separately. A unique guard port and exact bot name are required for the
[optional bridge](STREAMERBOT-SETUP.md#5-the-discord-bridge-sidecar-optional).
Keep backups, exported actions and both the archive and manifest outside
the HTTP maps. Use a new folder for every upgrade. If a build or check fails,
keep the old installation in service and investigate the failure.

## Rehearse, switch and recover

1. **Back up the existing profile first.** Confirm the intended bot identity
   and endpoint. With the old actions available, save and inspect a
   [private recovery copy](STREAMERBOT-SETUP.md#verified-recovery). Preserve
   the old data independently if Sync is missing or unreliable. Keep the
   previous complete bundle and installed dependencies, maps, queue and action
   exports, enabled states, launch options, private bridge files, OBS collection,
   custom CSS, Interview pages and local graphics. Save any edits to roster
   and plate `:root` blocks as [theme overrides](THEMING.md). Test recovery
   on a spare before switching anything in production.
2. **Work off air, one profile at a time.** Stop the bridge, disable startup
   during the switch and unload writers. Keep the original director choice.
   Change both maps together. Refresh every reader first, including hidden
   sources, custom readers of `vdoninjaJson` and `discordVoiceJson`, all
   Interview pages, the dock and `director-min`. Keep automatic writes paused.
3. **Compile and check all five installed actions.** Use the [setup order](STREAMERBOT-SETUP.md#2-the-five-actions).
   Only VDO Push, VDO Sync and Discord Voice Push belong on the dedicated
   blocking queue. Leave Discord Voice Command and Discord Bridge Start on
   Default. Keep optional triggers disabled until separately approved. Export
   each compiled action’s source as UTF-8 under its original `.cs` filename
   to a private directory. Supply the actual local ports. For example, run

   ```sh
   node tools/release.mjs check ../staging/studio-a --profile "Studio A" --kit ../interview --http 7474 --ws 8080 --actions ../exports/studio-a
   ```

   This checks the local archive, files, installed package versions and npm
   metadata, generated paste copies, exported source and static HTTP responses.
   It ignores a UTF-8 BOM and line ending differences in exported action text.
   It opens no WebSocket and cannot establish the active bot’s identity,
   successful compilation, execution order or the contents of an OBS cache.
   Confirm those separately. Compare the trusted manifest and archive digest
   before relying on the result.
4. **Verify on a spare, then off air with approval.** Test empty and populated
   sync, exact labels, rapid saves and replay, voice followed by disable,
   restart persistence and no wheel events. Confirm the intended peer and a
   single director. Check occupied, vacant, returning and wrong-profile cases,
   old numbered URLs, transitions, plates, framing and audio. Check the
   matching saved data again after restart. Use disposable inputs and obtain
   separate permission for calls or recordings.
5. **Roll back on any mismatch.** Stop writers first. Restore the entire
   previous set including dependencies, maps, actions, queues, triggers, launch
   settings, OBS sources, Interview assets and the original compatible data.
   Use the recovery tool that understands that copy. Never feed a role snapshot
   to the old numbered selector. Reload all readers and confirm identities,
   saved state, slots and routes before resuming the original director.
   Keep the failed bundle isolated for diagnosis.
