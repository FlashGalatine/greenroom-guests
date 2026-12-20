// The two directors share the same rules for a broadcast. Only sync fresh
// assignments from the designated director. An editor may always release a
// camera that is no longer eligible, even when VDO has stopped responding.
(function () {
  'use strict';

  function directory(raw) {
    const entries = GRDir.sanitizeDirectory(raw);
    for (const e of entries) {
      if (!GRRoles.role(e.role)) delete e.role;
      if (e.broadcastRole !== '-' && !GRRoles.role(e.broadcastRole)) delete e.broadcastRole;
      if (typeof e.rolePushID === 'string') e.rolePushID = e.rolePushID.trim();
      if (e.rolePushID === '' || e.rolePushID == null) delete e.rolePushID;
      // Assigning a role is a curation decision. Auto-add must never attach a
      // VDO label to such a guest because somebody typed their Discord name.
      if (e.role || e.broadcastRole || e.rolePushID != null) e.auto = false;
    }
    return entries;
  }

  function clearOverrides(cfg) {
    let changed = false;
    for (const e of cfg.directory) {
      if (!e.broadcastRole) continue;
      delete e.broadcastRole;
      changed = true;
    }
    return changed;
  }

  // Streamer.bot persists the entire live state. Remember which director
  // claimed these overrides in sessionStorage (survives a refresh but not
  // closing the tab/source). A new director can then recover from a missed
  // stop, without an arbitrary time limit on a long broadcast.
  function broadcast(writer, socketUrl) {
    const key = 'greenroom.roleSession.' + socketUrl;
    let id;
    try { id = sessionStorage.getItem(key); } catch (_) {}
    let generation = 0;
    function renew() {
      id = writer + '.' + (++generation);
      try { sessionStorage.setItem(key, id); } catch (_) {}
    }
    if (!id) renew();
    let stoppedBeforeSync = false;
    const ended = new Set();
    return {
      stop(synced) {
        stoppedBeforeSync = !synced;
        ended.add(id);
        renew();
      },
      expired(cfg, firstSync) {
        const owner = cfg.roleSession;
        return (firstSync && (stoppedBeforeSync || (owner && owner !== id))) || ended.has(owner);
      },
      fields(cfg, claim) {
        if (!cfg.directory.some((e) => e.broadcastRole)) {
          cfg.roleSession = '';
          return {};
        }
        // An editor beside director-min can prepare overrides before the
        // source opens. The source claims them on its next roster push.
        if (claim) cfg.roleSession = id;
        return cfg.roleSession ? { roleSession: cfg.roleSession } : {};
      },
    };
  }

  // Shared with backup.mjs. A snapshot may restore the seat definitions,
  // never the people who happened to be on air or a one-show assignment.
  function snapshot(state) {
    const out = { ...state };
    delete out.roleSession;
    if ('roleReconnectSeconds' in out) out.roleReconnectSeconds = GRRoles.reconnectSeconds(out.roleReconnectSeconds);
    if (Array.isArray(out.directory)) out.directory = out.directory.map((e) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
      const { broadcastRole, ...saved } = e;
      return saved;
    });
    if (Array.isArray(out.roleSlots)) out.roleSlots = GRRoles.sanitize(out.roleSlots)
      .map(({ role, seat }) => ({ role, seat, label: '', streamID: '' }));
    return out;
  }

  // The previous director may have seen a different queue and different
  // departures. A handoff starts fresh without restarting a warm iframe's
  // settle window. The next roster establishes the order and any new holds.
  function handoff(sess) {
    sess.roles = { startedAt: sess.startedAt };
    sess.rolePreview = { startedAt: sess.startedAt };
  }

  function update(cfg, roster, sess) {
    if (!cfg.roleSlots.length) { delete sess.roles; return; }
    if (!cfg.enabled || !cfg.room) {
      for (const s of cfg.roleSlots) s.label = s.streamID = '';
      return;
    }
    // Drafts belong to the editor. They cannot grant or deny a camera.
    const input = { slots: cfg.slots, roleSlots: cfg.roleSlots, roleReconnectSeconds: cfg.roleReconnectSeconds,
      directory: directory(cfg.directory) };
    cfg.roleSlots = roster
      ? GRRoles.reconcile(input, roster, sess.roles ||= {}, Date.now())
      : GRRoles.prune(input);
  }

  globalThis.GRRoleSession = { directory, clearOverrides, broadcast, snapshot, handoff, update };
})();
