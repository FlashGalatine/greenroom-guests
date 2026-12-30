// Greenroom: where control.html and director-min.html open their Streamer.bot WebSocket (both load it from this folder).
//
// Why this is a file of its own: when a connect fails (Streamer.bot not running yet, restarting, closed), Chromium logs
// "WebSocket connection to '…' failed" by itself, at error level, and gives as the message's source the script that
// constructed the socket. For a socket built in a page's inline script that source is the page's own address, query
// included, and both pages can carry ?sbpass=<password>; obs-browser writes error-level console messages to the OBS log
// with their source. Built here, the source is this file's address, which has no query. The overlays get the same from
// overlay/panel-client-sb.js. verify.mjs fails if a page that can carry ?sbpass constructs a WebSocket in an inline
// script, and verify-render R22l checks the source of the real message.

(function () {
  'use strict';
  // Throws as `new WebSocket` does (a bad address, say): the callers catch it.
  globalThis.sbOpenSocket = function sbOpenSocket(url) { return new WebSocket(url); };

  // <sb-profile> Keep the transport behavior identical under the two
  // independent Streamer.bot folder maps. See the parity test in verify.mjs.
  // A page belongs to one instance for its entire lifetime. A shared loopback
  // address is not an identity. An unconfigured single-bot page learns the
  // first name, or stays in anonymous legacy mode if there is no Hello.
  function sbProfile(params, url) {
    const pins = params.getAll('instance');
    const pinned = pins.length !== 0;
    const invalid = pinned && (pins.length !== 1 || !pins[0].trim());
    let owner = pins[0]; // undefined until first contact, '' for legacy
    let current = null;
    // A peer that explicitly denied a subscription cannot regain the
    // no-ack legacy path simply by doing so again on a replacement socket.
    let requireAck = false;
    let sequence = 0;
    const nextId = () => String(++sequence);
    const open = () => current && !current.blocked && current.sock.readyState === WebSocket.OPEN;
    const refusal = (m) => typeof m.status === 'string' && m.status !== 'ok';

    function attach(sock, hooks) {
      const session = current = { sock, blocked: false, accepted: false, fresh: false };
      const live = () => session === current && open();
      const timers = new Set();
      function later(fn, ms) {
        const id = setTimeout(() => { timers.delete(id); if (live()) fn(); }, ms);
        timers.add(id);
        return id;
      }
      let sentAuth = false;
      let helloTimer, authTimer, fallback, authId, subId;
      let authHello = false, greeted = false, healthy = false, fault = '', slow = false;
      const pending = new Map();
      function fail(kind, text, password = false) {
        if (!live()) return;
        session.blocked = true;
        fault = kind;
        slow = password;
        hooks.fault(kind, text);
        sock.close();
      }
      function markHealthy() {
        if (healthy) return;
        healthy = true;
        hooks.healthy();
      }
      function beginSync() {
        if (session.accepted || !live()) return;
        session.accepted = true;
        clearTimeout(fallback);
        hooks.sync(JSON.stringify([url, owner]));
      }
      function subscribe() {
        if (!live() || subId) return;
        subId = nextId();
        sock.send(JSON.stringify({ request: 'Subscribe', id: subId, events: hooks.stopped ? { general: ['Custom'], obs: ['StreamingStopped'] } : { general: ['Custom'] } }));
        // Some old servers do not acknowledge subscriptions. A refusal,
        // including one received after this timeout, always ends the session.
        fallback = requireAck
          ? later(() => fail('subscribe', 'SB: waiting for subscription approval. Retrying.'), 5000)
          : later(beginSync, 400);
      }
      function greet(m) {
        const name = typeof m.info?.name === 'string' && m.info.name.trim() ? m.info.name : '';
        if (invalid || (owner !== undefined && name !== owner)) {
          fail('profile', 'SB: instance mismatch. Check the profile and ?instance. Retrying.');
          return;
        }
        if (greeted) return;
        greeted = true;
        owner = name;
        clearTimeout(helloTimer);
        hooks.hello(m);
        authHello = !!(m.authentication && typeof m.authentication === 'object');
        const block = hooks.authBlock(m);
        if (!hooks.password || !authHello) { subscribe(); return; }
        if (!block) { fail('auth', 'SB: incomplete authentication challenge. Retrying.'); return; }
        const id = authId = nextId();
        authTimer = later(() => fail('auth', 'SB did not answer the password: retrying'), 5000);
        hooks.authValue(hooks.password, block.salt, block.challenge).then((authentication) => {
          if (!live() || authId !== id) return;
          sentAuth = true;
          sock.send(JSON.stringify({ request: 'Authenticate', id, authentication }));
        }, () => fail('auth', hooks.noCrypto, true));
      }
      sock.onopen = () => {
        if (!live()) return;
        hooks.opened(later);
        if (invalid) { fail('profile', 'SB: supply one nonempty ?instance name.'); return; }
        const requireHello = !!owner || !!hooks.password;
        helloTimer = later(() => {
          if (requireHello) fail('profile', 'SB: waiting for the instance Hello. Retrying.');
          else greet({}); // explicitly unconfigured, passwordless legacy
        }, requireHello ? 5000 : hooks.legacyWait);
      };
      sock.onmessage = (evt) => {
        if (!live()) return;
        let m;
        try { m = JSON.parse(evt.data); } catch { return; }
        if (!m || typeof m !== 'object') return;
        if (m.request === 'Hello') { greet(m); return; }
        if (m.id && !m.event) {
          if (sentAuth && m.id === authId) {
            authId = null;
            clearTimeout(authTimer);
            if (m.status !== 'ok') fail('auth', hooks.badPassword, true);
            else subscribe();
          } else if (m.id === subId) {
            if (refusal(m)) {
              requireAck = true;
              if (authHello && !hooks.password) fail('auth', hooks.needPassword);
              else fail('subscribe', 'SB: Subscribe refused (' + String(m.error || m.message || m.status) + ')');
            } else if (m.status === 'ok') { requireAck = false; markHealthy(); beginSync(); }
          } else if (pending.has(m.id)) {
            const req = pending.get(m.id);
            pending.delete(m.id);
            hooks.reply(req, m, authHello && !healthy);
          }
          return;
        }
        if (!subId || requireAck || !m.event) return;
        const stopped = m.event.source === 'Obs' && m.event.type === 'StreamingStopped';
        if (!stopped && !(m.event.source === 'General' && m.event.type === 'Custom')) return;
        // A notification delivered on this subscription can precede its ack.
        markHealthy();
        beginSync();
        if (stopped) { hooks.stopped?.(); return; }
        let data = m.data;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
        if (data && typeof data === 'object' && data.type) hooks.data(data);
      };
      sock.onclose = () => {
        for (const id of timers) clearTimeout(id);
        pending.clear();
        if (session !== current) return;
        current = null;
        if (!fault && authHello && !healthy) {
          fault = 'auth';
          hooks.fault(fault, hooks.password ? 'SB: authentication interrupted. Retrying.' : hooks.needPassword);
        }
        hooks.closed(fault, slow);
      };
      sock.onerror = () => {};
      session.send = (name, args) => {
        const id = nextId();
        sock.send(JSON.stringify({ request: 'DoAction', id, action: { name }, args }));
        pending.set(id, { name, payload: args?.payload });
        if (pending.size > 200) pending.delete(pending.keys().next().value);
        return true;
      };
    }

    return {
      attach, pinned,
      get session() { return current; },
      get subscribed() { return !!(open() && current.accepted); },
      get fresh() { return !!(this.subscribed && current.fresh); },
      synced() { if (this.subscribed) current.fresh = true; },
      send(name, args, beforeSync = false) {
        return this.subscribed && (current.fresh || beforeSync) && current.send(name, args);
      },
    };
  }
  // </sb-profile>
  globalThis.sbProfile = sbProfile;
})();
