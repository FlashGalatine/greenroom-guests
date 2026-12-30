// Greenroom Streamer.bot transport — loaded by every Greenroom overlay page
// (vdoninja-guest.html, nameplate.html, discord-roster.html). Raw browser WebSocket, no
// @streamerbot/client and no CDN dependency, so it works offline inside OBS's CEF.
//
// It subscribes to General.Custom events and re-emits every broadcast whose
// `data.type` is set as the same window `svc:message` CustomEvent the overlays
// consume — the render code doesn't know which transport delivered it. A state
// field may arrive as the object the overlays read (`vdoninja`, `discordVoice`) or as
// an escaped string beside it (`vdoninjaJson`, `discordVoiceJson`); the string form
// is parsed here, and a frame whose string does not parse to a plain object is dropped
// rather than dispatched (the overlays would read the missing object as "clear").
//
// The socket is opened only once the DOM is ready, so the overlays' end-of-body
// `svc:message` listeners exist before the first state replay arrives.
//
// Streamer.bot has no state-on-connect replay, so after the Subscribe is
// acknowledged we fire a DoAction naming the sync action ("VDO Sync"), which
// re-broadcasts both cached state blobs (vdoninja + discordVoice) — an overlay
// added mid-stream paints immediately instead of staying blank. If no vdoninja state
// has arrived 2.5 s later the request is repeated once.
//
// A non-ok reply to the Subscribe puts the overlay in its offline state and warns on the
// console; a refused sync request does the same until live frames arrive. A Hello frame that
// carries an authentication block is only a hint (Streamer.bot sends it whenever Authentication
// is on, and serves requests anyway unless Enforce is on): if requests are then refused, or the
// socket is closed, the warning names authentication as the likely cause. On close the window
// gets a `svc:disconnect` event so an overlay can drop live-only state.
//
// Config knobs (set before this script loads, or — only when served over http://
// — via URL query; file:// OBS sources cannot take query params):
//   window.__SB_WS_URL      — Streamer.bot WebSocket Server URL (default ws://127.0.0.1:8080/)
//   ?sbport=<n>             — the port (1-65535) of ws://127.0.0.1:<n>/  (http:// sources only);
//                             anything else is refused: no connection, offline state, console error
//   ?instance=<name>        — exact Hello.info.name for a shared endpoint
//   ?sbpass=<password>      — URL-encoded WebSocket password, when required
//   window.__SB_SYNC_ACTION — SB action to DoAction on connect (default 'VDO Sync'; '' to skip)
//   window.__SB_DEBUG / ?sbdebug=1 — log the connection + message flow to the console.

(function () {
  'use strict';

  // <sb-conn> — the connection helpers. The SAME text is in overlay/panel-client-sb.js,
  // control/control.html and control/director-min.html (they sit behind different Streamer.bot
  // folder maps and cannot share a file); verify.mjs fails if the three copies differ.
  const SB_DEFAULT_PORT = 8080;
  // ?sbport -> the WebSocket URL. Only a port can come from the page URL: the host is always
  // 127.0.0.1. Returns null when ?sbport is present but is not a whole number from 1 to 65535.
  function sbWsUrl(search) {
    const raw = new URLSearchParams(search).get('sbport');
    const u = new URL('ws://127.0.0.1:' + SB_DEFAULT_PORT + '/');
    if (raw === null) return u.href;
    if (!/^\d{1,5}$/.test(raw)) return null;
    const port = Number(raw);
    if (port < 1 || port > 65535) return null;
    u.port = String(port);
    return u.href;
  }
  // The ?sbport to copy into an OBS source URL: the validated port, or '' when absent or invalid.
  function sbPortParam(search) {
    const raw = new URLSearchParams(search).get('sbport');
    return raw !== null && sbWsUrl(search) !== null ? String(Number(raw)) : '';
  }
  // Reconnect delay: 1 s, then x1.5 up to 4 s. Call reset() only after a healthy session (a valid
  // Subscribe ack or a General.Custom message), not on open, so a server that accepts and then
  // drops still reaches the cap.
  function sbBackoff() {
    const BASE_MS = 1000, MAX_MS = 4000, FACTOR = 1.5;
    let delay = BASE_MS;
    return {
      next() { const d = delay; delay = Math.min(delay * FACTOR, MAX_MS); return d; },
      reset() { delay = BASE_MS; },
    };
  }
  // ?sbpass -> the Streamer.bot WebSocket password for Authentication ('' when absent). It lives in the page URL (OBS keeps a source's address in
  // the scene collection and a dock's in its own settings) and nowhere else: it is never logged, sent on the bus, or copied into any address
  // except an OBS source or dock URL. The value is read as URL-encoded text: '+' is a space, '%2B' is '+'.
  function sbPassParam(search) {
    const raw = new URLSearchParams(search).get('sbpass');
    return raw === null ? '' : raw;
  }
  // base64(sha256(text)) with subtle crypto (a page served from 127.0.0.1 is a secure context). Rejects where subtle crypto is missing.
  async function sbB64Sha256(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    let bin = '';
    for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
    return btoa(bin);
  }
  // The value of an Authenticate request: b64(sha256(b64(sha256(password + salt)) + challenge)).
  async function sbAuthValue(password, salt, challenge) {
    return sbB64Sha256((await sbB64Sha256(password + salt)) + challenge);
  }
  // The authentication block of a Hello (salt and challenge), or null when there is none.
  function sbHelloAuth(m) {
    const a = m && m.authentication;
    return a && typeof a === 'object' && typeof a.salt === 'string' && typeof a.challenge === 'string' ? a : null;
  }
  const SB_HELLO_WAIT_MS = 1000; // how long a page waits for Streamer.bot's Hello before it carries on as it always has
  // </sb-conn>
  const WS_URL = window.__SB_WS_URL || sbWsUrl(location.search);
  const SYNC_ACTION = (typeof window.__SB_SYNC_ACTION === 'string')
    ? window.__SB_SYNC_ACTION
    : 'VDO Sync';
  const DEBUG = /[?&]sbdebug=1/.test(location.search) || !!window.__SB_DEBUG;
  const RESYNC_MS = 2500;       // one repeat if no vdoninja state has arrived by then
  const SB_PASS = sbPassParam(location.search);
  const MSG_AUTH = "SB auth enforced — turn Enforce off, or add ?sbpass=<password> to this source's address";
  const MSG_BADPASS = "SB password refused — check ?sbpass in this source's address";
  const MSG_NOCRYPTO = 'SB password cannot be used here: open the page via http://127.0.0.1 (subtle crypto is unavailable)';
  let reconnectTimer = null;
  const backoff = sbBackoff();

  function log(...args) { if (DEBUG) console.log('[panel-client-sb]', ...args); }
  function warn(...args) { console.warn('[panel-client-sb]', ...args); }

  function setOffline(isOffline) {
    if (document.body) document.body.classList.toggle('offline', isOffline);
    const root = document.querySelector('#stage, .panel');
    if (root) root.classList.toggle('offline', isOffline);
  }

  // State fields that may arrive as an escaped string: [string field, object field].
  const STATE_FIELDS = [['vdoninjaJson', 'vdoninja'], ['discordVoiceJson', 'discordVoice']];
  // The frame to dispatch, or null to drop it. A string field that is not a string, throws in
  // JSON.parse, or does not parse to a plain object drops the whole frame.
  function readFrame(d) {
    const out = {};
    for (const k of Object.keys(d)) if (k !== '__proto__') out[k] = d[k];
    for (const [jsonKey, objKey] of STATE_FIELDS) {
      if (!(jsonKey in out)) continue;
      let v = null;
      if (typeof out[jsonKey] === 'string') { try { v = JSON.parse(out[jsonKey]); } catch { v = null; } }
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        warn(d.type + ': ' + jsonKey + ' is not a JSON object — frame dropped');
        return null;
      }
      out[objKey] = v;
      delete out[jsonKey];
    }
    return out;
  }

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

  const profile = sbProfile(new URLSearchParams(location.search), WS_URL);
  function scheduleReconnect(slow) {
    if (!reconnectTimer) reconnectTimer = setTimeout(connect, slow ? 30000 : backoff.next());
  }

  function connect() {
    reconnectTimer = null;
    let sock;
    try { sock = new WebSocket(WS_URL); }
    catch {
      warn('cannot open the configured WebSocket');
      setOffline(true);
      scheduleReconnect();
      return;
    }
    let resyncTimer, sawVdo = false, refused = false;
    profile.attach(sock, {
      password: SB_PASS, authBlock: sbHelloAuth, authValue: sbAuthValue, legacyWait: SB_HELLO_WAIT_MS,
      needPassword: MSG_AUTH, badPassword: MSG_BADPASS, noCrypto: MSG_NOCRYPTO,
      opened() { log('socket open, waiting for Hello'); },
      hello() {},
      healthy() { backoff.reset(); setOffline(false); },
      sync() {
        setOffline(false);
        if (!SYNC_ACTION) return;
        profile.send(SYNC_ACTION, { reason: 'overlay-connect' }, true);
        const session = profile.session;
        resyncTimer = setTimeout(() => {
          if (sawVdo || refused || session !== profile.session) return;
          profile.send(SYNC_ACTION, { reason: 'overlay-resync' }, true);
        }, RESYNC_MS);
      },
      fault(kind, text) {
        warn(text);
        setOffline(true);
        clearTimeout(resyncTimer);
        // Never keep a previous guest on screen behind an identity or
        // subscription warning. Ordinary outages retain the camera.
        window.dispatchEvent(new CustomEvent('svc:reset'));
      },
      reply(req, m, needsAuth) {
        if (sawVdo || req.name !== SYNC_ACTION || typeof m.status !== 'string' || m.status === 'ok') return;
        warn(needsAuth ? MSG_AUTH : 'DoAction "' + SYNC_ACTION + '" refused: ' + String(m.error || m.message || m.status));
        refused = true;
        clearTimeout(resyncTimer);
        setOffline(true);
      },
      data(d) {
        if (typeof d.type !== 'string' || Array.isArray(d)) return;
        const frame = readFrame(d);
        if (!frame) return;
        const hasVdo = frame.type === 'vdoninja:update' || (frame.type === 'sync' && frame.vdoninja !== undefined);
        if (hasVdo && window.GRNameplate && !window.GRNameplate.validVdo(frame.vdoninja)) return;
        if (refused) setOffline(false);
        if (hasVdo || frame.type === 'vdo:sync:empty') {
          sawVdo = true;
          clearTimeout(resyncTimer);
        }
        log('General.Custom →', frame.type);
        window.dispatchEvent(new CustomEvent('svc:message', { detail: frame }));
      },
      closed(fault, slow) {
        clearTimeout(resyncTimer);
        setOffline(true);
        window.dispatchEvent(new CustomEvent('svc:disconnect'));
        scheduleReconnect(slow);
      },
    });
  }

  // Connect only once the DOM is ready: the overlays attach their `svc:message` listeners in an
  // end-of-body script, and a replay that arrives before that would be lost. setOffline(true) is
  // part of boot, so it can never run after (and undo) the socket's own setOffline(false).
  function boot() {
    setOffline(true);
    if (!WS_URL) {
      console.error('[panel-client-sb] invalid ?sbport ' + JSON.stringify(q.get('sbport'))
        + ': use a port number from 1 to 65535. Not connecting.');
      return;
    }
    connect();
  }
  const q = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(''); } })();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
