// Offline roster timelines for both Greenroom directors. Run with node tools/verify-role-slots.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import '../control/role-slots.js';

const { role, effective, sanitize, prune, reconcile } = globalThis.GRRoles;
const seat = (n, label = '', streamID = '', role = 'commentator') => ({ role, seat: n, label, streamID });
const entry = (vdoLabel, role = 'commentator') => ({ vdoLabel, role });
const guest = (label, streamID = label.toLowerCase()) => ({ label, streamID });
const A = guest('ALPHA'), B = guest('BRAVO'), C = guest('CHARLIE'), D = guest('DELTA');
const desk = (...roleSlots) => ({ roleSlots, directory: [A, B, C, D].map((g) => entry(g.label)), slots: [] });

function director(cfg) {
  const session = {};
  return (now, ...roster) => {
    cfg.roleSlots = reconcile(cfg, roster, session, now);
    return cfg.roleSlots.map((s) => s.streamID);
  };
}

assert.equal(role('player-2'), 'player-2');
assert.equal(role('a'.repeat(40)), 'a'.repeat(40));
for (const bad of ['A', 'a'.repeat(41), '', 'user/1', ' guest ', '1a', 'a_b', '-', null, true, ['host']]) {
  assert.equal(role(bad), '');
}
assert.equal(effective(), '');
assert.equal(effective({ role: 'guest' }), 'guest');
assert.equal(effective({ role: 'guest', broadcastRole: 'winner' }), 'winner');
assert.equal(effective({ broadcastRole: 'host' }), 'host');
assert.equal(effective({ role: 'guest', broadcastRole: '-' }), '');
assert.equal(effective({ role: 'guest', broadcastRole: 'invalid role' }), 'guest');

{
  const rows = sanitize([
    null, {}, seat(0), seat(100), seat(false), seat('03'), seat(1.5), seat(9, '', '', 'Invalid'),
    seat('2', ' ALPHA ', ' a '), seat(2, 'BRAVO', 'b'), seat(2, '  ', 'orphan', 'guest'), seat(99),
  ]);
  assert.deepEqual(rows, [seat(2, 'ALPHA', 'a'), seat(2, '', '', 'guest'), seat(99)]);
  assert.deepEqual(sanitize(rows), rows);
  assert.deepEqual(sanitize({}), []);
  assert.deepEqual(prune({}), []);
  assert.deepEqual(reconcile({}, [A], {}, 0), []);
}

// Fill by ascending seat within each role. Neither the configured order nor
// existing assignments change when VDO shuffles its roster.
{
  const cfg = desk(seat(5), seat(1, '', '', 'winner'), seat(2));
  cfg.directory[0].broadcastRole = 'winner';
  const snapshot = structuredClone(cfg);
  const slots = reconcile(cfg, [B, C, D, A], {}, 0);
  assert.deepEqual(cfg, snapshot);
  assert.deepEqual(slots, [seat(5, 'CHARLIE', 'charlie'), seat(1, 'ALPHA', 'alpha', 'winner'), seat(2, 'BRAVO', 'bravo')]);
  assert.deepEqual(reconcile({ ...cfg, roleSlots: slots }, [D, A, C, B], {}, 10), slots);
}

// The first observed waiter has priority even when a later poll lists them
// last. A disconnect blanks the camera now but holds its seat for 10 seconds.
{
  const cfg = desk(seat(1), seat(2));
  const poll = director(cfg);
  assert.deepEqual(poll(0, A, B, C), ['alpha', 'bravo']);
  assert.deepEqual(poll(100, D, B, C), ['', 'bravo']);
  assert.deepEqual(cfg.roleSlots[0], seat(1, 'ALPHA'));
  assert.deepEqual(poll(10099, D, C, B), ['', 'bravo']);
  assert.deepEqual(poll(10100, B, D, C), ['charlie', 'bravo']);
  assert.deepEqual(poll(11000, A, D, B, C), ['charlie', 'bravo']);
  assert.deepEqual(poll(12000, A, D, C), ['charlie', '']);
  assert.deepEqual(poll(22000, A, C, D), ['charlie', 'delta']);
}

// Zero releases a confirmed guest's seat on the first missing poll. A
// positive window runs from that poll and preserves the queue and other seat.
for (const seconds of [0, 3, 60]) {
  const cfg = desk(seat(1), seat(2));
  cfg.roleReconnectSeconds = seconds;
  const poll = director(cfg);
  assert.deepEqual(poll(0, A, B, C), ['alpha', 'bravo']);
  const deadline = 100 + seconds * 1000;
  if (seconds) {
    assert.deepEqual(poll(100, D, C, B), ['', 'bravo']);
    assert.deepEqual(poll(deadline - 1, D, B, C), ['', 'bravo']);
  }
  assert.deepEqual(poll(deadline, D, B, C), ['charlie', 'bravo']);
}

// A shorter window applies to an existing reservation without restarting it.
{
  const cfg = desk(seat(1));
  const poll = director(cfg);
  poll(0, A, B);
  assert.deepEqual(poll(100, B), ['']);
  assert.deepEqual(poll(3100, B), ['']);
  cfg.roleReconnectSeconds = 2;
  assert.deepEqual(poll(3200, B), ['bravo']);
}

// Legacy or malformed snapshots keep the ten-second default. In particular
// null, false and numeric strings must not silently turn off reservations.
for (const bad of [undefined, null, false, true, '', '0', '5', [0], -1, 0.5, 61, NaN, Infinity]) {
  const cfg = desk(seat(1));
  cfg.roleReconnectSeconds = bad;
  const poll = director(cfg);
  poll(0, A, B);
  assert.deepEqual(poll(100, B), ['']);
  assert.deepEqual(poll(10099, B), ['']);
  assert.deepEqual(poll(10100, B), ['bravo']);
}

// Rejoining within grace reacquires the seat with a new stream ID and resets
// its timer. A waiter who leaves loses their old queue position.
{
  const cfg = desk(seat(1));
  cfg.roleReconnectSeconds = 1;
  const poll = director(cfg);
  poll(0, A, B, C);
  poll(10, C);
  assert.deepEqual(poll(1009, B, C, guest('ALPHA', 'new')), ['new']);
  assert.deepEqual(poll(1010, B, C), ['']);
  assert.deepEqual(poll(2009, B, C), ['']);
  assert.deepEqual(poll(2010, B, C), ['charlie']);
}

// At the first poll past a reservation's deadline, a returning guest joins
// behind guests who were already waiting.
{
  const poll = director(desk(seat(1)));
  poll(0, A, B);
  poll(1, B);
  assert.deepEqual(poll(10001, A, B), ['bravo']);
}

// Another stream using a pinned guest's label cannot preserve their queue
// position through a departure or reserve it before the pinned feed arrives.
{
  const cfg = desk(seat(1));
  cfg.directory[0].rolePushID = 'alpha';
  cfg.roleReconnectSeconds = 1;
  const poll = director(cfg);
  const other = guest('ALPHA', 'other');
  assert.deepEqual(poll(0, A, B), ['alpha']);
  assert.deepEqual(poll(100, other, B), ['']);
  assert.deepEqual(poll(1100, other, A, B), ['bravo']);

  const fresh = director({ ...cfg, roleSlots: [seat(1)] });
  assert.deepEqual(fresh(0, other), ['']);
  assert.deepEqual(fresh(100, other, B, A), ['bravo']);
}

// A cold director may report an empty room or a newcomer first. Only a
// freshly confirmed guest should disappear immediately on a missing poll.
{
  const poll = director(desk(seat(1, 'ALPHA', 'alpha'), seat(2, 'BRAVO', 'bravo')));
  assert.deepEqual(poll(0), ['alpha', 'bravo']);
  const other = guest('ALPHA', 'other');
  assert.deepEqual(poll(100, other, B, C), ['alpha', 'bravo']);
  assert.deepEqual(poll(200, other, C), ['alpha', '']);
  assert.deepEqual(poll(9999, other, C), ['alpha', '']);
  assert.deepEqual(poll(10000, other, C), ['other', '']);
  assert.deepEqual(poll(10200, other, C), ['other', 'charlie']);
  const absent = director(desk(seat(1, 'ALPHA', 'alpha')));
  assert.deepEqual(absent(100, B), ['alpha']);
  assert.deepEqual(absent(10100, B), ['bravo']);
}

// A zero window applies to a confirmed departure even during startup.
// The unconfirmed camera still gets ten seconds for the director to settle.
{
  const cfg = desk(seat(1, 'ALPHA', 'alpha'), seat(2, 'BRAVO', 'bravo'));
  cfg.roleReconnectSeconds = 0;
  const poll = director(cfg);
  assert.deepEqual(poll(0, B, C, D), ['alpha', 'bravo']);
  assert.deepEqual(poll(100, D, C), ['alpha', 'charlie']);
  assert.deepEqual(poll(9999, C, D), ['alpha', 'charlie']);
  assert.deepEqual(poll(10000, D, C), ['delta', 'charlie']);
}

// Never grant a role from a display name, Discord identity, a case or
// whitespace variant, or even a matching role on two directory entries.
{
  const cfg = desk(seat(1), seat(2));
  cfg.directory = [
    { displayName: 'ALPHA', discordUserId: '1', role: 'commentator' },
    entry('bravo'), entry(' CHARLIE '), entry('CHARLIE'), entry('One_Two'), entry(' DELTA '),
  ];
  const poll = director(cfg);
  assert.deepEqual(poll(0, A, B, C, guest('One Two'), D), ['delta', '']);
  cfg.directory.push(entry('DELTA', 'guest'));
  assert.deepEqual(prune(cfg), [seat(1), seat(2)]);
}

// Ambiguous labels cannot get a new seat. A still-present occupant or an
// explicit directory pin can identify one of several competing feeds.
{
  const cfg = desk(seat(1));
  const poll = director(cfg);
  const twin = guest('ALPHA', 'twin');
  assert.deepEqual(poll(0, A, twin), ['']);
  assert.deepEqual(poll(100, A), ['alpha']);
  assert.deepEqual(poll(200, twin, A), ['alpha']);
  cfg.directory[0].rolePushID = 'twin';
  assert.deepEqual(prune(cfg), [seat(1)]);
  assert.deepEqual(poll(300, A, twin), ['twin']);
  assert.deepEqual(poll(400, A), ['']);
  assert.deepEqual(poll(500, A, twin), ['twin']);
  cfg.directory[0].rolePushID = ['alpha'];
  assert.deepEqual(poll(600, A), ['']);
}

// The old stream appearing under a different label cannot keep playing even
// during a cold load. A stream under two labels is not eligible for either.
{
  const poll = director(desk(seat(1, 'ALPHA', 'alpha'), seat(2)));
  assert.deepEqual(poll(0, guest('UNKNOWN', 'alpha')), ['', '']);
  assert.deepEqual(poll(100, A, guest('BRAVO', 'alpha')), ['', '']);
  assert.deepEqual(poll(200, A, B), ['alpha', 'bravo']);
  const cfg = desk(seat(1, 'ALPHA', 'alpha'), seat(2, 'BRAVO', 'alpha'), seat(3, 'ALPHA', 'other'));
  assert.deepEqual(prune(cfg), [seat(1, 'ALPHA', 'alpha'), seat(2), seat(3)]);
}

// Changes to manual webcam slots, pins, and roles apply without the next
// roster event. A Discord avatar does not reserve a camera.
{
  const cfg = desk(seat(1), seat(2), seat(3), seat(4));
  const poll = director(cfg);
  poll(0, A, B, C, D);
  cfg.slots = [{ label: 'ALPHA' }, { streamID: 'bravo' }, { pushID: 'charlie' }, { mode: 'discord', label: 'DELTA', streamID: 'delta' }];
  assert.deepEqual(prune(cfg), [seat(1), seat(2), seat(3), seat(4, 'DELTA', 'delta')]);
  assert.deepEqual(poll(100, A, B, C, D), ['', '', '', 'delta']);
  cfg.slots = [];
  assert.deepEqual(poll(200, D, C, B, A), ['alpha', 'bravo', 'charlie', 'delta']);
}

// Overrides change who's eligible immediately. Clearing them restores the
// persistent role, and a previously held reservation must not block a change.
{
  const cfg = desk(seat(1), seat(1, '', '', 'winner'));
  const poll = director(cfg);
  poll(0, A, B, C);
  cfg.directory[0].broadcastRole = 'winner';
  assert.deepEqual(prune(cfg), [seat(1), seat(1, '', '', 'winner')]);
  assert.deepEqual(poll(1, A, B, C), ['bravo', 'alpha']);
  assert.deepEqual(poll(2, B, C), ['bravo', '']);
  cfg.directory[0].broadcastRole = '-';
  cfg.directory[2].role = 'winner';
  assert.deepEqual(poll(3, A, B, C), ['bravo', 'charlie']);
  delete cfg.directory[0].broadcastRole;
  cfg.directory[1].role = '';
  assert.deepEqual(poll(4, A, B, C), ['alpha', 'charlie']);
  cfg.directory = [];
  assert.deepEqual(prune(cfg), [seat(1), seat(1, '', '', 'winner')]);
}

// A camera and both nameplate surfaces must agree on the guest. Winner 1
// uses Guest 4, not Guest 1, and the old webcam label is still stored.
{
  const window = {};
  runInNewContext(readFileSync(new URL('../overlay/nameplate-shared.js', import.meta.url), 'utf8'), { window });
  const { parseSlot, slotFor, resolvePlateEntry } = window.GRNameplate;
  const parse = (q) => parseSlot(new URLSearchParams(q));
  const binding = parse('role=winner&seat=1&discordSlot=4');
  const vacant = seat(1, '', '', 'winner');
  const discord = { slot: 4, mode: 'discord', discordUserId: '404', label: 'OLD', streamID: '' };
  const cfg = {
    enabled: true, room: 'test', roleSlots: [vacant],
    slots: [{ slot: 1, mode: 'discord', discordUserId: '101' }, discord],
    directory: [{ vdoLabel: 'OLD', displayName: 'Previous' }, { discordUserId: '404', displayName: 'Voice' },
      { vdoLabel: 'CAM', displayName: 'Camera' }],
  };
  assert.equal(slotFor(cfg, binding), discord, 'a vacant winner seat can show the explicitly mapped Discord slot');
  const voice = { connected: true, hostInChannel: true, users: { '404': { speaking: false, mute: true } } };
  for (const selector of [binding, 4]) {
    assert.equal(resolvePlateEntry(cfg, selector), null, 'a saved binding is not proof of voice presence');
    for (const change of [{ users: { '101': {} } }, { users: { '404': null } }, { users: { '404': [] } },
      { users: [] }, { stopped: true }, { connected: false }, { hostInChannel: false }]) {
      assert.equal(resolvePlateEntry(cfg, selector, { ...voice, ...change }), null);
    }
    assert.equal(resolvePlateEntry(cfg, selector, voice)?.displayName, 'Voice', 'a muted member is present');
  }
  assert.equal(slotFor(cfg, parse('role=winner')), null, 'ordinary role URLs remain camera-only');
  assert.equal(slotFor({ ...cfg, enabled: false, room: '' }, binding), discord);
  assert.equal(slotFor({ ...cfg, roleSlots: [] }, binding), discord);
  assert.equal(slotFor({ ...cfg, roleSlots: [vacant, vacant] }, binding), null);
  assert.equal(slotFor({ ...cfg, slots: [discord, discord] }, binding), null);
  for (const change of [{ mode: 'webcam', streamID: 'old' }, { discordUserId: '' }, { discordUserId: '4x04' }]) {
    assert.equal(slotFor({ ...cfg, slots: [{ ...discord, ...change }] }, binding), null);
  }
  cfg.roleSlots = [seat(1, 'CAM', 'live', 'winner')];
  assert.equal(slotFor(cfg, binding).streamID, 'live');
  assert.equal(resolvePlateEntry(cfg, binding)?.displayName, 'Camera');
  assert.equal(resolvePlateEntry(cfg, binding, voice)?.displayName, 'Camera');
  cfg.roleSlots[0].streamID = '';
  assert.equal(slotFor(cfg, binding), null, 'a reconnect hold must not show another guest');
  assert.equal(resolvePlateEntry(cfg, binding), null);
  for (const query of ['discordSlot=1', 'slot=1&discordSlot=2', 'role=winner&discordSlot=',
    'role=winner&discordSlot=5', 'role=winner&discordSlot=01', 'role=winner&discordSlot=1&discordSlot=2',
    'role=winner&slot=1&discordSlot=4']) assert.equal(parse(query), 0, query);
}

console.log('Role slots: validation, FIFO, reconnects, duplicate labels, pins, manual conflicts, overrides and Discord fallback passed.');
