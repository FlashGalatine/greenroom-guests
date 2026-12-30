# Greenroom remediation plan

Reviewed **29 December 2026** against [main at e907114](https://github.com/FlashGalatine/greenroom-guests/commit/e907114f15979802a5271b6a5d418dfe53301c0d). This plan covers Greenroom, both Streamer.bot installations and NFC StreamKit’s Interview scenes. The original review proposed Sprints 22–30. Checked items record subsequent verification in isolated copies. See Sprint 30 for deployment status.

**Keep Galatine’s voice bridge disabled.** Its voice action currently runs the wheel replay code. See [Sprint 30](#sprint-30--verify-each-profile-off-air) for the reproduction and acceptance test.

**Before switching profiles with Greenroom open**, patch both dependency trees and protect the dock and director. Until those changes ship, close both control pages, unload the guest sources and stop any optional bridge before handing the endpoint to another bot. Confirm the target and saved state before reopening. Keep a separate recovery copy for each profile.

The December review adds **20 findings** to the register. Nine are high, eight medium and three low. High priority covers potential loss or transfer of saved data, showing the wrong guest, an incompatible deployment and a high-severity dependency advisory. The other findings include test gaps and one performance measurement. Each ID has one owning sprint below.

## Work sequence

| Sprint | Focus | Completion check or decision |
| --- | --- | --- |
| [22](#sprint-22--patch-both-dependency-trees) | Patch both dependency trees | Both production installs resolve a patched version. No live access is needed. |
| [23](#sprint-23--protect-the-dock-and-the-director) | Protect the dock and the director | Old callbacks and edits cannot cross profiles. Protect open rows and drafts. |
| [24](#sprint-24--keep-guest-video-and-nameplates-in-sync) | Keep guest video and nameplates in sync | Greenroom and a separate StreamKit PR pass the same nine-page tests. |
| [25](#sprint-25--make-recovery-verifiable) | Make recovery verifiable | Require an intended owner and proof of saved state. Require both names and a verified destination copy for a transfer. |
| [26](#sprint-26--guard-the-optional-bridge-and-schedule) | Guard the optional bridge and schedule | Use the first real minute and the first occurrence. Keep startup disabled during synthetic tests. |
| [27](#sprint-27--explain-seat-assignment) | Explain seat assignment | Show who can be seated. Verify identity, eligibility and ordering. |
| [28](#sprint-28--make-test-failures-trustworthy) | Make test failures trustworthy | Make each test prove its claim. Keep a record of outstanding historical checks. |
| [29](#sprint-29--prepare-a-reproducible-release) | Prepare a reproducible release | Verify the downloadable archive, matching vendor file and a reversible upgrade. |
| [30](#sprint-30--verify-each-profile-off-air) | Verify each profile off air | Obtain rollout approval and confirm the audio route. Validate both installations independently. |

## What is running

| Surface | Verified on 29 December | Implication |
| --- | --- | --- |
| Both Streamer.bot 1.0.7 installations | Checked one at a time. Their `Hello` messages identify different instances at the same local endpoint. Each returned five matching action registrations, four enabled, and served the 16 audited Greenroom files from the current code. | A socket address cannot identify the owner. Neither installation had a direct Greenroom chat command. Both bridge launchers are disabled with a startup trigger still configured. |
| NFC | All five action sources match after accounting for the local launcher path. `VDO Push`, `VDO Sync` and `Discord Voice Push` share a dedicated blocking queue. The saved schema is 3 with `director-min`, four role seats and four numbered Discord fallbacks. | Preserve the seat map, single director and independent state. The other two actions stay on the default queue. |
| Galatine | Five different action bodies, all on the default non-blocking queue. The dock is designated. The saved data has no schema marker or role seats. It has one numbered webcam and three numbered Discord slots. | Review the embedded code and keep the numbered layout, saved data and director choice independent of NFC. |
| OBS 33.0.3 | The active collection has four 1280 × 720 guest sources, five 1920 × 1080 Interview pages and the designated director. All nine display pages loaded and stay loaded while hidden. The second saved collection had no corresponding sources. | Verify hidden pages on reconnect too. A loaded page does not establish guest media quality. |
| NFC StreamKit | The [shared nameplate reader](../overlay/nameplate-shared.js) matches the vendor copy at the reviewed StreamKit revision `29ebe95`. The configuration, generated routes and enabled OBS placements agree. | Maintain the shared reader and the kit’s separate event handling together. |

### Interview contract

`Broadcast/config.js` supplies `interview.roleSeats`. `scripts/obs-build-interview.mjs` builds the guest routes. The generated `Broadcast/interview-*.html` pages draw the names, so the guest sources use `nameplate=0`. Keep the following mapping in the generator, OBS builder and tests.

| Source | Role | Seat | Discord fallback | Interview layouts |
| --- | --- | ---: | ---: | --- |
| 1 | commentator | 1 | 1 | 1, 2, 3, 4, 5 |
| 2 | commentator | 2 | 2 | 1, 2, 3, 4, 5 |
| 3 | commentator | 3 | 3 | 4, 5 |
| 4 | winner | 1 | 4 | 3, 5 |

In Chromium-based Edge and Chrome, the test waited for nine VDO sync requests and five scoreboard requests. All four guests and all 14 nameplate positions agreed on camera priority, a blank held seat, fallback to a present Discord member only after vacancy, expiry, legacy objects, current string payloads and recovery. The failure cases below used the same pages and synthetic guests.

The [documented voice replay limit](PROTOCOL.md) also reproduced. After three missed five-second heartbeats the Discord guests disappeared. Replaying the same cached voice message without an age brought them back. An expired age or a stopped frame cleared them. Keep this limitation visible until the producer supplies reliable age information.

## What changed since November

The October and November inventory contained 236 IDs. The November plan assigned 220 to work, closed ten without changes, superseded four and retained two intentionally. The maintainer archive preserves the original ID assignments and 15 decisions. These figures describe the historical inventory.

- Sprints 1–20 and the Sprint 21 review fixes landed with PRs #1–24 at [b92e71d](https://github.com/FlashGalatine/greenroom-guests/commit/b92e71d). [PR #24](https://github.com/FlashGalatine/greenroom-guests/pull/24) addressed the six prioritized review issues. The [November spare-installation trial](STREAMERBOT-SETUP.md) covered only part of the live checklist.
- Sprint 0 has residual operator work. The historical tags exist. Queue configuration was verified on NFC. Actual execution order, backups, recovery and the remaining live checks must be verified per installation. Keep the separate maintainer follow-up private.
- [PR #25](https://github.com/FlashGalatine/greenroom-guests/pull/25) introduced the schedule. [PR #26](https://github.com/FlashGalatine/greenroom-guests/pull/26) added role seats after [v1.0.114](https://github.com/FlashGalatine/greenroom-guests/tree/v1.0.114). Both package versions still read 1.0.114. The [changelog](../CHANGELOG.md#unreleased) distinguishes the unreleased behavior.

## Test baseline

These are local checks on isolated copies of the audited commit. The second copy changes only the two locked `ws` entries. The trial leaves both deployed installations unchanged.

| Check | Audited main | Dependency trial |
| --- | ---: | ---: |
| Node verification | 619 passed | 619 passed |
| Browser rendering | 581 passed | 581 passed |
| C# harness with Newtonsoft.Json | 48 passed | 48 passed |
| npm audit, root and sidecar, full and production | 1 high per tree | 0 in both trees |

The separate NFC StreamKit Interview suite passed all 184 checks. The first dependency trial recorded a test-directory conflict in the Node suite (618 passed, one failed). The full repeat used the same lockfiles in a fresh directory. See GRN-251.

Repeating the mock backup and bridge trials with the production-only dependency update reproduced the same application failures. Those cases need separate fixes.

Production inspection covered registrations, saved code and settings, loaded OBS pages and served assets. Fault injection, profile handoff, restore and voice behavior used synthetic fixtures. The audit made no live Greenroom writes, joined no call and changed no audio routing.

## Proposed sprints

Use one Greenroom PR per sprint and a companion StreamKit PR in Sprint 24. Each PR should identify its exact revisions, new regression tests, remaining live checks and any files to copy, actions to compile or pages to refresh. Record a completion date and release reference only after verification.

### Sprint 22 · Patch both dependency trees

Keep the root and sidecar changes together. Record the exact resolved versions and rebuild both production trees.

#### GRN-237 · Update both WebSocket dependencies · High

[`package-lock.json`](../package-lock.json) and [`sidecar/package-lock.json`](../sidecar/package-lock.json)

At review time the backup CLI resolved `ws` 8.21.0 and the bridge resolved 8.22.2. Each clean install reported the same [high-severity advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr). Both installations contain these versions.

Both manifests now require `^8.23.4`. Each lockfile resolves `8.23.4`. Follow the [upgrade note](../CHANGELOG.md#unreleased) for both installs. This change leaves the two running installations untouched.

- [x] Rebuild development and production installs, check both dependency trees and run full and production npm audits in each. Exercise reconnect, bridge shutdown and backup with the new locks.

Verified 30 December 2026 in clean copies. Both development and production-only trees in each folder resolved `ws` 8.23.4. All four npm audits reported zero vulnerabilities. The suites passed 48 C# checks with the actual serializer, 619 Node checks and 581 browser checks. The production-only smoke test used a tokenless mock. The recovery and bridge identity findings remain open in Sprints 25 and 26.

### Sprint 23 · Protect the dock and the director

Use the same expected-instance check for both pages. In a multi-profile setup a missing, delayed or mismatched Hello must leave the session read-only. Preserve single-instance compatibility explicitly. An instance name prevents mistakes. Authentication is a separate control. Include the C22 and C30 editor regressions in the [earlier review items](#earlier-review-items).

#### GRN-238 · Keep dock edits with their profile · High

[Original dock](https://github.com/FlashGalatine/greenroom-guests/blob/e907114f15979802a5271b6a5d418dfe53301c0d/control/control.html#L996-L1044) (also lines 1183 and 1630) and [broadcast ownership](../control/role-session.js#L32-L43)

During a reconnect, an unsent edit from bot A sent A’s room and directory to bot B, even after B supplied a newer revision. A separate test displayed A’s unfinished draft on B without sending it. Drafts use one browser key and role ownership uses the socket URL.

Check the configured instance on each connection before subscribing or sending. Separate pending edits, drafts, overrides and revision state by verified profile. Keep unmatched older drafts available for manual recovery.

- [x] Change a reconnect timer while offline. Verify B receives no actions or data from A. Returning to A must require fresh sync and deliver the intended edit once.

#### GRN-239 · Suspend the director until a fresh sync · High

[Original director](https://github.com/FlashGalatine/greenroom-guests/blob/e907114f15979802a5271b6a5d418dfe53301c0d/control/director-min.html#L645-L724) and the director lifecycle in [`control/control.html`](../control/control.html)

With a new peer and an empty, silent or lower-revision replay, the designated director kept the old room. A subsequent synthetic roster update pushed A’s state to B without an operator edit.

Stop sending updates on disconnect. Ignore callbacks and pending work from earlier connections. Cancel old timers. Release the frame on a mismatch. Only the verified owner may start after a usable sync. Treat explicit empty separately from silence.

- [x] Repeat all three replies, a newer reply and a legacy numbered reply. Verify the wrong instance receives no actions and the old camera frame closes. Recovery on the intended instance must leave one director.

**Verified 30 December 2026** in [the profile regression suite](../tools/verify-profile-render.mjs). The controls use an exact `instance` match against `Hello.info.name` on each socket. The dock delivered the offline change once on return to A. B received no subscription, credential reply or action. A cleared store kept the director idle. The same-profile legacy replay recovered without a reload. [Setup and manual draft recovery](STREAMERBOT-SETUP.md#using-the-same-address-for-more-than-one-bot) cover the single-bot option.

C22 and C30 passed with empty replies, cross-profile reloads, reversed case twins and identical labels with distinct IDs. Ambiguous edits remain available for manual review. C23 still belongs to Sprint 27. Sprint 24 covers the guest displays and the StreamKit bus.

### Sprint 24 · Keep guest video and nameplates in sync

Land the Greenroom reader contract first. Open a separate NFC StreamKit PR for the shared bus, Interview renderer, vendor sync and generator checks. Run the same sequence against both revisions before deployment.

#### GRN-240 · Clear stale pictures and names together · High

[`overlay/panel-client-sb.js`](../overlay/panel-client-sb.js), [original reader](https://github.com/FlashGalatine/greenroom-guests/blob/e907114f15979802a5271b6a5d418dfe53301c0d/overlay/nameplate-shared.js#L266-L279) and Interview consumers

The guest, standalone nameplate and Interview page received `vdo:sync:empty` and kept prior state. In the full matrix all four camera URLs and 14 names survived the empty reply.

Reset the displayed VDO state and remove obsolete frames on authoritative empty. Clear all feeds and pending renders on identity change. Keep the documented brief hold during an ordinary outage distinct from both cases.

- [x] Start occupied, disconnect briefly, recover, then send empty. Check the guest, standalone plate and every Interview placement. A valid replacement must render without a reload. Never carry voice across peers.

#### GRN-241 · Order display updates by revision · Medium

[`control/vdo-rev.js`](../control/vdo-rev.js), [`overlay/nameplate-shared.js`](../overlay/nameplate-shared.js) and the Interview state reducer

After revision 107 cleared the cameras, 106 restored all four. At equal revisions the smaller writer ID displaced the larger one. Control pages already specify the tie rule in the [protocol](PROTOCOL.md).

Share the revision comparison with readers. Reset it for a verified new session and define how an empty reply, a legacy message and a restore affect the comparison.

- [x] Deliver 107 then 106, both tie orders, duplicate frames and a legitimate lower starting revision after a reset. All surfaces must agree. Preserve the documented legacy path.

#### GRN-242 · Honor subscription refusal in StreamKit · Medium

StreamKit `Broadcast/shared/wiring/nfc-bus.js` lines 20–66

On explicit subscription refusal the bus reported connected, requested both `VDO Sync` and `Scoreboard Push` and kept the previous name.

Validate the intended peer. Distinguish an open transport from an accepted subscription. Cancel the sync timer on refusal, mark offline, suppress actions and reconnect with bounded retries.

- [x] Try refusal, late denial, a missing acknowledgement, a delayed Hello and a successful retry. Check every consumer of the shared bus, including scoreboard. Preserve supported legacy behavior only for a verified peer.

#### GRN-243 · Keep Interview plates aligned on malformed input · Medium

StreamKit `Broadcast/shared/wiring/nfc-bus.js` and `Broadcast/shared/nfc/bundle.js` lines 1638–1660

Malformed `vdoninjaJson` blanked all 14 Interview names while the four guest URLs remained. The standalone plate retained its last valid name.

Validate each payload before replacing state. Ignore invalid data consistently and handle deliberate clearing separately. Update the shared source, vendor copy and generated pages together where applicable.

- [x] Mix old objects, escaped JSON strings, invalid JSON, invalid shapes, explicit empty and recovery. Verify names, socials and pictures stay paired through all five layouts.

**Verified 30 December 2026** in [the Greenroom display tests](../tools/verify-display-render.mjs) and a separate StreamKit build based on `29ebe95`. The Edge and Chrome runs each covered four guest URLs and five Interview layouts with 14 plate positions. Each browser completed four accepted sessions with 36 `VDO Sync` and 20 `Scoreboard Push` requests. The wrong profile and the refused subscription received none. A normal reconnect retained the revision floor. Empty and a profile reset allowed a lower starting revision.

A further test removed all role definitions while leaving numbered webcams populated. The four cameras went blank but all 14 names stayed visible. With the paired change, both readers use the same selector and all 14 names clear. An explicitly numbered source still works. A vacant role can still show a configured Discord user in voice.

C3, C46, C47 and C61 were rechecked. Disconnect clears Discord presence even without a heartbeat. Clearing a guest also releases the avatar URL, speaking state and delayed picture retry. Departed roster members leave no pending retries. A replay with a heartbeat expires after three periods, measured from receipt when no age was sent. An old roster can briefly reappear during that interval. The current guest reader already uses a one-shot expiry timer. The [setup guide](STREAMERBOT-SETUP.md#using-the-same-address-for-more-than-one-bot) covers the source options and distinguishes console warnings from visible ones. See [display sessions](PROTOCOL.md#display-sessions) for ordering, malformed data and reset rules.

The browser runs used synthetic media and state. Keep the blocking queue. Deploy the paired reader, generated pages and configured guest URLs together, then refresh hidden sources as well. The rollout, saved profile data and audio path remain in Sprint 30.

### Sprint 25 · Make recovery verifiable

Use the Sprint 23 identity rules. Test the backup CLI against a fake store that can acknowledge, broadcast and persist independently. If the wire format changes, update readers before actions.

#### GRN-244 · Verify a restore reached storage · High

[Original restore](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/backup.mjs#L418-L438) and [push action](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/actions/vdo-push.cs#L57-L65)

The CLI reported success and exited 0 when a mock broadcast the matching update and then reported a failed save. The previous state was still stored. No read-back followed the echo.

Require correlated confirmation of persistence or a fresh validated read-back on the intended peer. Keep broadcast-before-save protection for failed broadcasts. Preserve the recovery copy on every uncertain outcome.

- [x] Inject a late storage error, lost echo, unrelated update, timeout and legitimate director re-resolution. Require a nonzero, unambiguous result for a failed or unconfirmed save. Verify successful recovery after reconnect.

#### GRN-245 · Bind backups to their intended instance · High

[Original backup format](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/backup.mjs#L142-L218) (also lines 277 and 362–418)

A backup created on A restored on B with the ordinary confirmation flag. The old envelope contained a timestamp and state but no source profile. The CLI displayed the peer.

Record non-secret source identity and require a verified destination. Separate intentional transfer from ordinary restore, raw input and a waived recovery copy. Make legacy import explicit.

- [x] A mismatch, a missing identity and an old snapshot must stop before a write unless an explicit migration policy covers that case. Retain dry run, schema guards, assignment scrubbing and the pre-restore copy.

**Verified 30 December 2026** with [the recovery suite](../tools/verify-recovery.mjs), [compiled actions](../verify-cs.mjs) and [the dock](../tools/verify-profile-render.mjs). The CLI requires an acknowledgement and a matching receipt after a persisted read-back. A failed or ignored write, lost receipt or wrong digest gave no success. Losing the display echo or letting the director resolve cameras after the save did not invalidate a genuine receipt.

The approved transfer policy requires a separate `migrate` command. The exact source must match the file and the distinct destination must match the peer. `import-legacy` requires a named destination and a separate flag for raw state. Both commands require an existing readable configuration and a verified recovery copy owned by the destination. A competing edit stopped the write. The retained copy restored the original settings after reconnect.

C9–C12 and C32 were rechecked. The [examples](../README.md#backups) use the normal loopback endpoint. `--force` applies only to local file replacement. Without it, a second profile’s file created during sync survived a competing save. An uncertain restore exits 2, keeps the copy and never retries automatically. Unrelated broadcasts cannot confirm a write. Decision 14 still includes the selected director in the configuration. The preview and import prompt show that choice.

See the [wire contract](PROTOCOL.md#backup-reads-and-restores) and [upgrade order](STREAMERBOT-SETUP.md#verified-recovery). The CLI, simulated store, compiled actions and browser tests used disposable data. All nine guest and Interview pages ignored the new backup replies in Edge and Chrome. No live transfer or installation change was part of this test. Sprint 30 still needs a spare-instance recovery and restart check.

### Sprint 26 · Guard the optional bridge and schedule

Keep both startup actions disabled. Test with a tokenless process, temporary configuration, a separate guard and a simulated clock. A real voice trial requires separate permission.

#### GRN-246 · Keep an optional bridge on its own profile · Medium

[`sidecar/discord-bridge.mjs`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/sidecar/discord-bridge.mjs#L1351-L1455) (also lines 1593–1606) and [`actions/discord-bridge-start.cs`](../actions/discord-bridge-start.cs)

A tokenless bridge reconnected to the second mock and sent a favorite from the first profile. Both production launchers are disabled. This is a risk on activation.

Pin the expected instance before commands or publication. Separate configuration, credentials, process guards and launcher settings per profile. Reject cross-profile takeover and bound the handshake.

- [x] With two isolated mocks, verify wrong, silent and refused peers receive no state. A correct reconnect restores one heartbeat stream. A second launch must leave the correct process and settings intact.

**Verified 30 December 2026** with [two local peers and separate profiles](../tools/verify-bridge-profile.mjs).
A silent peer, a wrong or blank name, a changed Hello, an unanswered handshake and a refused or incomplete acknowledgement received no state. Only a confirmed subscription started the simulated Discord client. A correct return produced a single heartbeat stream. A competing profile could neither replace the process nor change its files. See the [setup steps](STREAMERBOT-SETUP.md#5-the-discord-bridge-sidecar-optional).

The [lifecycle tests](../verify.mjs) cover a final-attempt reconnect, simultaneous launches and takeover during a queued save. The old process holds the guard through its stopped frame. A silent legacy holder blocks installation. Version-only upgrades and matching manual installs keep their packages. The hidden action requires a local profile. The guide records forced exit status and which saved picks retry. The command list includes `quit` and the old accent example is corrected. This covers C33–35, C39, C43–44, C48, C62–64 and review #14.

The [simulated gateway checks](../tools/verify-voice-policy.mjs) cover C36–37, C40–41 and review #15. Delayed USE results cannot reverse Leave, favorite removal or replacement of the Discord client. A timed-out bot retries after expiry. Stage rosters stay empty on re-identification. Guest lookups drain beyond 25 while skipping departures. Both production launch actions stayed disabled. No real token, channel or voice call was used.

#### GRN-247 · Make the advertised join time match the schedule · Medium

[`sidecar/schedule.mjs`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/sidecar/schedule.mjs#L40-L73) and [`sidecar/discord-bridge.mjs`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/sidecar/discord-bridge.mjs#L852-L862)

In `America/New_York` on 8 March 2026, a 02:30–04:00 window opened at 03:00 but advertised 03:30. A 02:30–02:45 window advertised an opening it never had. On 1 November a 01:15–01:45 window opened twice.

Define how missing and repeated wall times should behave. Use one rule for the displayed next opening and automatic eligibility. Keep manual leave and an operator hold effective.

- [x] Test both transitions, an ordinary day, an overnight span and adjacent windows with a fake clock. Assert the displayed time, opening count and join requests against the agreed rule.

**Approved rule, 30 December 2026.** Both eligibility and the displayed next start use the same local calendar interval. A missing start moves to the first remaining minute. A completely missing interval is skipped. Each repeated boundary uses its first occurrence. A join already held survives the close. Leave survives the repeated hour and a delayed first tick.

The [calendar tests](../tools/verify-schedule.mjs) cover one-hour and half-hour changes. The [bridge tests](../tools/verify-voice-policy.mjs) compare the advertised epoch with actual gateway join requests across both changes, a wholly missing interval and adjacent overnight windows. The feed format is unchanged.

### Sprint 27 · Explain seat assignment

Use the same fixtures for the allocator, dock and designated director. Protect case-sensitive directory rows and incomplete drafts when a new snapshot arrives.

#### GRN-248 · Tell the operator who can take the next seat · Medium

[`control/control.html`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/control/control.html#L2870-L2893) and [`control/role-slots.js`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/control/role-slots.js#L84-L166)

Reversing two arrivals changed the next seated guest but left the displayed order unchanged at both 0 and 10 seconds. Guests blocked by a manually used stream ID or a shared ID appeared to be waiting normally.

Derive reasons from the same eligibility rules as the allocator. Use the designated director’s order where known. Label a non-authoritative list as unordered. Never invent an expected next guest.

- [x] Reverse arrivals, retry a blocked ID, exercise duplicate labels, pinned IDs, manual reservations, release, handoff and rejoin. The next eligible guest must match the display and existing occupants must stay put.

#### GRN-249 · Specify how role-only stream changes converge · Low

[`control/vdo-rev.js`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/control/vdo-rev.js#L62-L76) and both director clients

A stream-ID-only change classified as `ids` for numbered slots and `other` for role seats. The difference is confirmed. A real two-director oscillation remains unproven.

Describe the intended guard for each change. Cover fill, replacement, departure and handoff before changing the comparison. Keep genuine departures prompt.

- [x] Run two simulated observers with different roster timing. Require a single designated writer, bounded sends, immediate valid fills and no stale camera during grace.

#### GRN-250 · Avoid repeated waiting-list searches · Low

[`control/control.html`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/control/control.html#L2870-L2893)

Fixture sizes of 10, 50 and 100 generated 100, 2,500 and 10,000 roster comparisons respectively, plus as many directory comparisons. No on-air latency was measured.

Reuse per-update indexes for exact labels, folded labels, IDs and collisions if profiling justifies the change. Share the result with the eligibility display.

- [x] Compare operation counts and render time at normal and stress sizes. Preserve exact-case selection, all collision reasons and stable seating. Defer caching if it adds complexity without measurable benefit.

**Verified in Sprint 27.** The [allocator and preview](../control/role-slots.js) share the roster index, manual reservations, pin checks and collision rules. Only a designated director with a known arrival order numbers eligible guests, separately for each role. A standby lists local guests without ranking them. A blocked camera has a reason and no position. The [timeline tests](../tools/verify-role-slots.mjs) cover reversed arrivals, retry, release, handoff, rejoin and both reconnect settings.

The [two-page simulation](../tools/verify-role-render.mjs) varied the observer timing and roster. The designated page sent one update per replacement, confirmed departure and return, with none on repeated observations. A confirmed departure blanked the camera throughout grace. The new director took over after handoff. A role-only ID change stays classified as `other`. The two-poll guard on numbered corrections still applies to `ids`.

A local Edge run compared the waiting-list block before and after the change. Each sample included the text update, without layout or network. Times are medians of seven sets of 100 updates after warm-up.

| Guests | Roster label reads before → after | Milliseconds per update before → after |
| ---: | ---: | ---: |
| 10 | 100 → 10 | 0.013 → 0.022 |
| 50 | 2,500 → 50 | 0.116 → 0.101 |
| 100 | 10,000 → 100 | 0.213 → 0.196 |

The extra checks cost a few microseconds at ten guests. The new test counts 30, 150 and 300 reads including directory labels. Indexes live for one update. These timings cannot predict OBS latency.

**Earlier review.** C20–C29, C53 and the comments on PRs #7, #9 and #12 now have checks or clarifications. Numbered slots confirm their own feeds. Open choices survive roster updates. A conflicting local draft survives reload and has a separate discard action. Exact-case voice matches take priority and a pending match survives cap eviction. Long labels cannot borrow a shorter guest’s plate. The [setup guide](STREAMERBOT-SETUP.md) covers pins, link-only changes and view flag escaping.

### Sprint 28 · Make test failures trustworthy

Resolve or record a decision for the remaining historical review items against the current tree. Reproduce a failing behavior before fixing it. Keep the original evidence when a run is inconclusive.

#### GRN-251 · Separate test output from the tree under inspection · Low

[`verify-render.mjs`](../verify-render.mjs) (lines 316, 548 and 570) and [`verify.mjs`](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/verify.mjs#L4290-L4462)

With two suites sharing a checkout, a render screenshot appeared during the backup test’s root inventory. The file assertion failed even though the screenshot came from the other suite. Repeating the Node suite from a separate tree with the same locks passed all 619 checks.

Run serially in a clean tree or use independent workspaces. Give screenshots and temporary files a dedicated output path. Keep the backup write assertion.

- [x] Run both suites from clean, independent trees and prove that an unintended backup in the project root still fails the check. Report errors and skips separately.

**Verified in Sprint 28.** [Node, browser and C# results](../tools/verification.mjs) separate assertions, caught errors and incomplete coverage. The browser creates an output folder outside the tree. Node uses private scratch files. With the real backup checks in a disposable copy, an injected root backup failed exactly the inventory check. Pointing the CLI at a mismatched mock failed exactly the unique-save check. The matching case passed. An injected rename failure kept the previous snapshot intact.

The first Sprint 29 archive exposed an early read in the bridge recovery test. With a delayed disk the second write could clear the warning while the third was still in flight. Twice the test read two favorites, then all three appeared in order. The test now keeps the path blocked through both failures and checks the complete ordered list and selected channel after recovery.

Cold starts also affected two deadlines. The silent guard test now requires an actual connection and times exit from that contact. The password diagnostics wait for the corresponding refusal before checking the output or measuring silence. The quiet-peer checks require a real connection attempt from the test child, including a reconnect when the listener is down. These changes only affect the test harness.

The [process tests](../tools/verify-harness.mjs) exercise crashes, missing output, a bad working directory, skips and timeouts. The [mutation runner](../tools/mutation/README.md) requires the same assertion in the same suite for confirmation. It contains terminated processes’ temporary files within the run directory. The first run on Windows now starts from the same path as later runs. Ten stale patches were updated, including three after Sprint 27. All 90 active patches apply and parse. This count measures patch validity only.

**Earlier review.** C4–5, C7–8, C14, C16–17, C52, C68–70 and C72–74 are covered here. Both compile paths respect the selected compiler. Setup works from Windows PowerShell. The notes clarify the first Save, the poll target, the guest directory check and the versions needed. The mixed-case URL check from PR #5 verifies the redirect independently of filesystem case sensitivity.

### Sprint 29 · Prepare a reproducible release

Cut the coordinated release only after the reader, action, restore and StreamKit compatibility checks pass. Use the project’s commit-count version rule at release time. Publish an upgrade order and a tested rollback.

#### GRN-252 · Ship a version that identifies role support · High

[`CHANGELOG.md`](../CHANGELOG.md) Unreleased, [`package.json`](../package.json), [`control/vdo-rev.js`](../control/vdo-rev.js) and [`overlay/nameplate-shared.js`](../overlay/nameplate-shared.js)

The tagged 1.0.114 viewer selected numbered slot 1 for every role URL. With four Discord members present it showed the first avatar four times. With numbered cameras it loaded the first feed four times. Main resolved each role and correctly ignored numbered webcams. Both builds report 1.0.114.

Publish a distinct, traceable release containing role support and document the minimum compatible readers. Guard setup against an old selector before loading role URLs.

- [ ] From the exact release archive resolve three commentator seats and winner seat 1 independently. Check the legacy numbered path, a newer schema refusal, backup compatibility and the StreamKit vendor copy.

#### GRN-253 · Pin the complete installation for each bot · Medium

HTTP maps, [`actions/discord-bridge-start.cs`](../actions/discord-bridge-start.cs) and the [update procedure](../README.md#updating)

Both roots serve the audited tree. One has an older release label and the other follows a development checkout. Updating a checkout can change the delivered files without a coordinated action or OBS refresh.

Stage immutable, separate bundles and a manifest per profile. Match maps, launcher, dependencies, action sources and vendor revision to that manifest. Keep local data outside served directories.

- [ ] Compare served assets and compiled action fingerprints with each manifest, reload every reader and rehearse a return to the previous complete set with the original profile data.

**Sprint 29 candidate.** The [release procedure](RELEASE.md) and
[staging tool](../tools/release.mjs) keep each profile in its own directory.
The [dock check](../control/role-readers.js) verifies the served files before
copying a role link. The [browser fixture](../tools/verify-release-render.mjs)
covers three commentators, winner 1, a numbered camera, a mixed map and recovery.
The [package checks](../tools/verify-release.mjs) cover coordinated version
changes, stale locks, a misplaced voice action and unexpected files under the
HTTP maps. A disposable repository exercised both candidate and release modes.
The [theme notes](THEMING.md#preserving-a-theme-during-upgrades) address C77.

Both acceptance items remain open. Review and merge the stack before taking
the actual main commit count. Test the published archive and compare both
installed profiles with their manifests on a spare, then off air with approval.
Candidate rehearsals cannot establish a live bot’s compiled code, OBS cache
contents or the recoverability of a production backup.

### Sprint 30 · Verify each profile off air

Deployment needs operator approval. Rehearse on a spare first. Test the two bots in turn, using separate state and backups. Keep the existing director, voice and audio choices until approved changes are recorded.

#### GRN-254 · Migrate Galatine’s legacy actions and queue · High

`actions/` and [Streamer.bot setup](STREAMERBOT-SETUP.md#2-the-five-actions)

All five embedded actions differ from main and use the default queue. The matched legacy VDO pair omitted the empty reply, rewrote a date-shaped label and replaced the previous state before a failed broadcast in the C# harness.

Preserve and review local differences, including the voice action below. Refresh compatible readers first, then compile the five reviewed actions. Serialize only the three shared state actions in a dedicated blocking queue.

- [ ] On a spare and then off air verify empty and populated sync, exact labels, failed sends, back-to-back actions, persistence across restart and a full rollback. Preserve Galatine’s numbered layout unless a change is approved.

#### GRN-255 · Verify the NFC Interview audio route · Medium

NFC Interview design, StreamKit `scripts/obs-build-interview.mjs`, [`control/vdo-url.js`](../control/vdo-url.js) and [OBS setup](STREAMERBOT-SETUP.md#3-obs-sources)

All five layouts include Discord audio. The saved viewer settings omit [`noaudio`](https://docs.vdo.ninja/advanced-settings/audio-parameters/noaudio) despite the video-only camera design. This establishes a configuration mismatch. Actual duplicate audio has not been demonstrated.

Confirm the intended route for this profile. For Discord-only speech, suppress VDO playback in the profile’s viewer settings. Keep independent camera audio available for installations that need it.

- [ ] With permission, use a disposable call and an isolated recording. Check one audible copy, track assignment, monitoring, sync, scene transitions and silence after departure. Test the camera-only case separately.

#### GRN-256 · Separate Galatine voice updates from wheel replay · High

[`sidecar/discord-bridge.mjs`](../sidecar/discord-bridge.mjs#L1606-L1607) and [`actions/discord-voice-push.cs`](../actions/discord-voice-push.cs#L45-L58)

Galatine’s enabled `Discord Voice Push` contains the same implementation as its separate `Fortuna Push`. In the C# harness an ordinary voice input replayed the synthetic wheel, left its data intact and never updated voice. NFC produced the expected voice event. The bridge launcher is disabled.

Before enabling voice, back up both actions and correct the misassigned voice implementation. Keep the legitimate wheel action, its queue, settings and persisted data untouched.

- [ ] With empty and seeded synthetic wheel state, submit a voice update. Require one voice event, the correct temporary voice cache, no wheel event and unchanged wheel data. Check ordinary wheel replay independently.

## Earlier review items

Keep the earlier review numbers separate from the GRN inventory. These results affect the proposed work.

| Earlier item | December evidence | Required follow-up |
| --- | --- | --- |
| C13 | [The backup schema](../control/backup-format.js) comes from the shared revision module. | Verified in Sprint 25. Both paths reject a newer configuration. |
| C30 and the duplicate-key PR #9 comments | **High.** With an edit focused, reversing two case-only or identical labels sent the changed name to the other guest despite distinct Discord IDs. The ordinary-label control passed. | Verified in Sprint 23. Reordered edits kept the guest ID and display name together. Ambiguous edits produced no write. |
| C22 and C23 | **Medium.** A typed draft survived a normal reload, appeared on another populated profile and disappeared on an empty replay. A duplicate-key draft also disappeared beside a curated entry after reload. | Sprint 23 verified per-profile draft storage and recovery after an empty sync. Sprint 27 keeps a conflicting draft separate. The operator can edit, complete or confirm discarding just the draft. Discarding it preserves the saved guest and ignore list without sending a push. |
| C4, C8, C17 | The C# harness exercised 26,042 inputs. The older changelog says 26,036. [One nudge assertion](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/verify.mjs#L784) passes a literal true. [The environment test](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/verify.mjs#L4267-L4284) checks a forbidden destination and a truthy process result. | Sprint 28 verifies a quiet and working director, the saved room and instance from the intended mock, and zero connections to the excluded listener. The count is corrected. |
| C68 | Replaying a caught suite exception twice through the [mutation runner](https://github.com/FlashGalatine/greenroom-guests/blob/8526f701eb591389caf059fa67de2139c43bb42a/tools/mutation/run.mjs#L130-L156) classified it as `KILLED` both times. | Sprint 28 separates these outcomes. Repeated exceptions are errors. M07, M13, M14, M17a, M17b, M18 and M52 were rechecked along with M28, M28b and M32. |

## Release and off-air checks

1. **Before implementation** preserve the 15 existing decisions. Sprints 23–25 record the identity, compatibility and deliberate transfer rules. Sprint 26 records the approved daylight-saving rule. Family-wide authentication, a real voice call and any change to Galatine’s layout are separate operator choices.
2. **For every code PR** reproduce the affected case with synthetic data. Run clean root and sidecar installs, both npm audits, `npm run verify`, `npm run verify:render` and `npm run verify:cs` with the actual serializer. Record compiler or library skips as incomplete. Use isolated mock ports and serial runs or independent directories. Run `node scripts/test-interview.mjs` and the nine-page matrix whenever the wire format, seat rules or kit change.
3. **Before a rollout** save a protected copy of configuration and exports for each profile, compare recovery files and prove a restore on a spare. Back up the actions, queues, HTTP maps, launcher options, OBS collection, customized assets and previous bundles. Keep sensitive material outside source control and web roots. Use a schema-compatible recovery tool.
4. **Upgrade one bot at a time** with outputs idle. Stop the optional bridge and unload the old controls. Stage the matching bundle, maps and launcher path. Refresh the dock, designated director, guest sources, plates and all third-party readers before changing producers. Compile each reviewed action. Check the three-action queue after restart and measure real execution order with back-to-back push and sync calls on the spare.
5. **Prove the result** with disposable data. Verify the correct peer, exactly one writer, occupied and vacant slots, same-profile reconnect, a refused wrong profile, persisted recovery and scene transitions. Review picture, social rotation, cropping and audio off air. Keep optional voice and real guest checks open until performed or explicitly waived. Remove test sources and restore the initial program scene.
6. **Stop and roll back** on a wrong peer, unexpected write, unconfirmed restore, duplicate director, incorrect seat, queue failure or routing problem. Unload writers, restore that profile’s matched bundle, dependencies, mappings, actions, OBS configuration and compatible data. Recheck identities, counts and saved state before reopening controls. Never load a role snapshot into the old tagged selector.
