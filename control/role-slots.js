// Shared by the dock and the always-on director. Only the designated director
// calls reconcile(), once per fresh roster. Any editor can prune() after a
// configuration change, even when the director has gone quiet.
(function () {
  'use strict';

  const DEFAULT_RECONNECT_SECONDS = 10;
  const STARTUP_SETTLE_MS = 10000;

  function reconnectSeconds(value) {
    return Number.isInteger(value) && value >= 0 && value <= 60 ? value : DEFAULT_RECONNECT_SECONDS;
  }

  function role(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value) ? value : '';
  }

  function effective(entry) {
    if (!entry || entry.broadcastRole === '-') return '';
    return role(entry.broadcastRole) || role(entry.role);
  }

  const text = (v) => typeof v === 'string' ? v.trim() : '';
  const list = (v) => Array.isArray(v) ? v : [];

  function sanitize(raw) {
    const seen = new Set();
    const out = [];
    for (const s of list(raw)) {
      if (!s || !role(s.role)) continue;
      const seat = typeof s.seat === 'string' && /^[1-9][0-9]?$/.test(s.seat) ? Number(s.seat) : s.seat;
      if (!Number.isInteger(seat) || seat < 1 || seat > 99) continue;
      const key = s.role + '/' + seat;
      if (seen.has(key)) continue;
      seen.add(key);
      const label = text(s.label);
      out.push({ role: s.role, seat, label, streamID: label ? text(s.streamID) : '' });
    }
    return out;
  }

  // Names and socials are for display. Airing a camera requires one exact
  // directory label, including case, with a director-assigned role.
  function prepare(cfg) {
    const slots = sanitize(cfg.roleSlots);
    const entries = new Map();
    const manualIDs = new Set(), manualLabels = new Set(), duplicates = new Set();
    for (const entry of list(cfg.directory)) {
      const label = text(entry?.vdoLabel);
      if (!label) continue;
      if (entries.has(label)) duplicates.add(label);
      const pin = text(entry.rolePushID);
      // An invalid pin must never become permission to follow any stream.
      const invalid = entry.rolePushID != null && typeof entry.rolePushID !== 'string';
      entries.set(label, invalid || entries.has(label) ? null : { role: effective(entry), pin });
    }
    for (const s of list(cfg.slots)) {
      if (!s || s.mode === 'discord') continue;
      manualLabels.add(text(s.label));
      entries.delete(text(s.label));
      if (text(s.pushID)) manualIDs.add(text(s.pushID));
      if (text(s.streamID)) manualIDs.add(text(s.streamID));
    }

    const heldLabels = new Set();
    const heldIDs = new Set();
    for (const s of slots) {
      const e = entries.get(s.label);
      if (!e || e.role !== s.role || heldLabels.has(s.label) || manualIDs.has(e.pin) ||
          (s.streamID && (heldIDs.has(s.streamID) || manualIDs.has(s.streamID) || (e.pin && e.pin !== s.streamID)))) {
        s.label = s.streamID = '';
        continue;
      }
      heldLabels.add(s.label);
      if (s.streamID) heldIDs.add(s.streamID);
    }
    return { slots, entries, manualIDs, manualLabels, duplicates };
  }

  function prune(cfg) {
    return prepare(cfg).slots;
  }

  // Build this snapshot's indexes once. Callers without a display do
  // not pay to normalize labels. Only an exact label may grant a seat.
  function indexRoster(roster, entries, fold) {
    const streams = new Map(), owners = new Map();
    const labels = new Set(), folded = new Set();
    for (const guest of list(roster)) {
      const label = text(guest?.label), id = text(guest?.streamID);
      if (!label || !id) continue;
      labels.add(label);
      if (fold) folded.add(fold(label));
      // Count all claims, even when a pin excludes one of the feeds.
      owners.set(id, owners.has(id) && owners.get(id) !== label ? null : label);
      const pin = entries.get(label)?.pin;
      if (pin && id !== pin) continue;
      if (!streams.has(label)) streams.set(label, new Set());
      streams.get(label).add(id);
    }
    return { streams, owners, labels, folded };
  }

  function candidate(room, label, pin, held, manualIDs, usedIDs) {
    const ids = room.streams.get(label);
    if (!ids) return { reason: pin ? 'pin mismatch' : 'offline' };
    const id = pin || (ids.has(held) ? held : ids.size === 1 ? ids.values().next().value : '');
    if (!id) return { reason: 'shared VDO label' };
    if (room.owners.get(id) !== label) return { reason: 'shared stream ID' };
    if (manualIDs.has(id)) return { reason: 'ID reserved by numbered slot' };
    if (usedIDs.has(id)) return { reason: 'ID held by another seat' };
    return { id, reason: '' };
  }

  // Read-only view of the actual waiters. Never initialize, reorder or advance
  // a director's session here. The standby can see membership, not arrival order.
  function waiting(cfg, roster, session, fold) {
    const { slots, entries, manualIDs, manualLabels, duplicates } = prepare(cfg);
    const room = indexRoster(roster, entries, fold);
    const assigned = new Map(slots.filter((s) => s.label).map((s) => [s.label, s]));
    const usedIDs = new Set(slots.map((s) => s.streamID).filter(Boolean));
    const roles = new Set(slots.map((s) => s.role));
    const eligible = new Map(), blocked = [];
    let ordered = !!session?.order;
    for (const e of list(cfg.directory)) {
      const label = text(e?.vdoLabel), role = effective(e);
      if (!label || !role || assigned.get(label)?.streamID) continue;
      const row = { label, name: text(e.displayName) || label, role, reason: '', position: null };
      if (!room.labels.has(label)) {
        if (!fold || !room.folded.has(fold(label))) continue;
        row.reason = 'pick the exact VDO label';
      } else if (duplicates.has(label)) row.reason = 'shared directory label';
      else if (manualLabels.has(label)) row.reason = 'numbered slot label';
      else if (!entries.get(label)) row.reason = 'invalid pin';
      else if (!roles.has(role)) row.reason = 'no ' + role + ' slot';
      else row.reason = candidate(room, label, entries.get(label).pin, '', manualIDs, usedIDs).reason;
      if (row.reason) blocked.push(row);
      else if (!assigned.has(label)) {
        if (!session?.order?.has(label)) ordered = false;
        eligible.set(label, row);
      }
    }
    if (!ordered) return { ordered, rows: [...eligible.values(), ...blocked] };
    const rows = [], positions = new Map();
    for (const label of session.order) {
      const row = eligible.get(label);
      if (!row) continue;
      row.position = (positions.get(row.role) || 0) + 1;
      positions.set(row.role, row.position);
      rows.push(row);
    }
    return { ordered, rows: rows.concat(blocked) };
  }

  // session lives for one load of the director iframe. Queue order and
  // disconnect timers stay local so a clock tick alone never causes a push.
  function reconcile(cfg, roster, session, now) {
    const graceMs = reconnectSeconds(cfg.roleReconnectSeconds) * 1000;
    const { slots, entries, manualIDs } = prepare(cfg);
    const room = indexRoster(roster, entries);
    const { streams, owners } = room;
    // VDO can reorder its list on every reply. Only arrivals take their
    // order from this reply. A waiter who left and returned joins the tail.
    const order = session.order || new Set();
    for (const label of order) if (!streams.has(label)) order.delete(label);
    for (const label of streams.keys()) order.add(label);
    session.order = order;

    const taken = new Set();
    const usedIDs = new Set(manualIDs);
    function resolve(label, pin, held) {
      return candidate(room, label, pin, held, manualIDs, usedIDs).id || '';
    }

    // Keep eligible occupants in place. A cold director may see an empty
    // room or a different stream under a held label first. Once confirmed,
    // a departure blanks the camera immediately but reserves its seat.
    if (session.startedAt == null) session.startedAt = now;
    // A partial first roster is not a departure, even with a zero-second hold.
    const settling = now - session.startedAt < STARTUP_SETTLE_MS;
    const confirmed = new Set();
    const missing = new Map();
    for (const s of slots) {
      if (!s.label) continue;
      const held = s.streamID;
      const since = session.missing?.get(s.label) ?? now;
      // After grace a returning guest queues with the other arrivals. A
      // cold director's held feed still gets a chance to resolve below.
      if (!held && now - since >= graceMs) {
        s.label = '';
        continue;
      }
      const cold = settling && held && !session.confirmed?.has(s.label) && !owners.has(held);
      const id = cold ? '' : resolve(s.label, entries.get(s.label).pin, held);
      if (id) {
        s.streamID = id;
        confirmed.add(s.label);
      } else {
        if (!cold && now - since >= graceMs) {
          s.label = s.streamID = '';
          continue;
        }
        missing.set(s.label, since);
        if (!cold) s.streamID = '';
      }
      taken.add(s.label);
      if (s.streamID) usedIDs.add(s.streamID);
    }

    // Fill the lowest-numbered vacancy of each role first, without moving
    // guests already in later seats or reordering the saved configuration.
    const vacancies = new Map();
    for (const s of slots.filter((x) => !x.label).sort((a, b) => b.seat - a.seat)) {
      if (!vacancies.has(s.role)) vacancies.set(s.role, []);
      vacancies.get(s.role).push(s);
    }
    for (const label of order) {
      const entry = entries.get(label);
      const open = entry && vacancies.get(entry.role);
      if (!open?.length || taken.has(label)) continue;
      const id = resolve(label, entry.pin, '');
      if (!id) continue;
      const s = open.pop();
      s.label = label;
      s.streamID = id;
      confirmed.add(label);
      usedIDs.add(id);
    }
    session.confirmed = confirmed;
    session.missing = missing;
    return slots;
  }

  globalThis.GRRoles = { role, effective, sanitize, prune, reconcile, waiting, reconnectSeconds, DEFAULT_RECONNECT_SECONDS };
})();
