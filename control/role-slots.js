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
    const manualIDs = new Set();
    for (const entry of list(cfg.directory)) {
      const label = text(entry?.vdoLabel);
      if (!label) continue;
      const pin = text(entry.rolePushID);
      // An invalid pin must never become permission to follow any stream.
      const invalid = entry.rolePushID != null && typeof entry.rolePushID !== 'string';
      entries.set(label, invalid || entries.has(label) ? null : { role: effective(entry), pin });
    }
    for (const s of list(cfg.slots)) {
      if (!s || s.mode === 'discord') continue;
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
    return { slots, entries, manualIDs };
  }

  function prune(cfg) {
    return prepare(cfg).slots;
  }

  // session lives for one load of the director iframe. Queue order and
  // disconnect timers stay local so a clock tick alone never causes a push.
  function reconcile(cfg, roster, session, now) {
    const graceMs = reconnectSeconds(cfg.roleReconnectSeconds) * 1000;
    const { slots, entries, manualIDs } = prepare(cfg);
    const streams = new Map();
    const owners = new Map();
    for (const guest of list(roster)) {
      const label = text(guest?.label), id = text(guest?.streamID);
      if (!label || !id) continue;
      // An ID claimed by two labels is ambiguous too.
      owners.set(id, owners.has(id) && owners.get(id) !== label ? null : label);
      // Count every ID claim above, but only the pinned feed can establish
      // or keep that guest's place in the queue.
      const pin = entries.get(label)?.pin;
      if (pin && id !== pin) continue;
      if (!streams.has(label)) streams.set(label, new Set());
      streams.get(label).add(id);
    }
    // VDO can reorder its list on every reply. Only arrivals take their
    // order from this reply. A waiter who left and returned joins the tail.
    const order = session.order || new Set();
    for (const label of order) if (!streams.has(label)) order.delete(label);
    for (const label of streams.keys()) order.add(label);
    session.order = order;

    const taken = new Set();
    const usedIDs = new Set(manualIDs);
    function resolve(label, pin, held) {
      const ids = streams.get(label);
      if (!ids) return '';
      const id = pin || (ids.has(held) ? held : ids.size === 1 ? ids.values().next().value : '');
      return owners.get(id) === label && !usedIDs.has(id) ? id : '';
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

  globalThis.GRRoles = { role, effective, sanitize, prune, reconcile, reconnectSeconds, DEFAULT_RECONNECT_SECONDS };
})();
