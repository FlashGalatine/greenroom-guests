// Exercise real guest and nameplate pages against one loopback address whose
// advertised profile changes. No real media, Discord connection or chat.
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

export async function verifyDisplayRender({ browser, base, newPage, check, sleep }) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  let name = 'Studio A', defer = false, refuse = false;
  const sessions = [], pages = [], errors = [];
  const state = (label, rev, writer = 'writer') => ({
    room: 'mock', enabled: true, rev, writer,
    slots: [{ slot: 1, mode: 'webcam', label, streamID: label }],
    directory: [{ displayName: label, vdoLabel: label, socials: [{ platform: 'twitch', handle: label }] }],
  });
  const update = (value) => ({ type: 'vdoninja:update', vdoninjaJson: JSON.stringify(value) });
  const empty = { type: 'vdo:sync:empty' };
  const send = (ws, data) => { if (ws.readyState === 1) ws.send(JSON.stringify(data)); };
  const hello = (ws) => send(ws, { request: 'Hello', info: { name, source: 'mock' } });
  const emit = (data) => {
    for (const ws of server.clients) send(ws, { event: { source: 'General', type: 'Custom' }, data });
  };
  const drop = () => { for (const ws of server.clients) ws.close(); };
  const until = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    do { if (await fn()) return true; await sleep(45); } while (Date.now() < end);
    return false;
  };
  // Observe only the one-minute avatar retry. A departed guest must not
  // retain a callback that can invalidate another profile's cached picture.
  const trackRetries = (page) => page.evaluate(() => {
    const ids = new Set();
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => {
      const id = schedule(fn, ms, ...args);
      if (ms === 60000) ids.add(id);
      return id;
    };
    window.clearTimeout = (id) => { ids.delete(id); cancel(id); };
    window.avatarRetries = () => ids.size;
  });
  const retries = (page) => page.evaluate(() => window.avatarRetries());
  const syncs = (from) => sessions.slice(from).filter((s) => s.requests.some((r) => r.action?.name === 'VDO Sync')).length;
  server.on('connection', (ws) => {
    const requests = [];
    sessions.push({ name, requests });
    if (!defer) hello(ws);
    ws.on('message', (buf) => {
      const r = JSON.parse(buf);
      requests.push(r);
      send(ws, { id: r.id, status: refuse && r.request === 'Subscribe' ? 'error' : 'ok' });
    });
  });
  try {
    const params = '?slot=1&instance=Studio%20A&sbport=' + server.address().port;
    for (const page of ['vdoninja-guest', 'nameplate']) {
      const p = await newPage(browser, { width: 1280, height: 720 });
      pages.push(p);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(base + '/overlay/' + page + '.html' + params);
    }
    const [guest, plate] = pages;
    const view = async () => {
      const src = await guest.locator('#frame').getAttribute('src');
      const id = src && src !== 'about:blank' ? new URL(src).searchParams.get('view') : '';
      const names = await Promise.all(pages.map((p) => p.evaluate(() => {
        const el = document.querySelector('.np-plate');
        return !el || el.hidden ? '' : el.querySelector('.np-name').textContent;
      })));
      return [id, ...names];
    };
    const matches = async (label) => (await view()).every((v) => v === label);
    const expect = async (title, label) => {
      await sleep(140);
      check(title, await matches(label), JSON.stringify(await view()));
    };
    check('GRN-240: the verified guest and plate each request VDO Sync', await until(() => syncs(0) === 2));
    emit(update(state('Alpha', 107)));
    await expect('GRN-240: camera, embedded plate and standalone name agree', 'Alpha');
    emit(update(state('Late', 106)));
    await expect('GRN-241: an older camera cannot replace a newer guest', 'Alpha');
    emit(update(state('Zulu', 108, 'z')));
    emit(update(state('Small', 108, 'a')));
    await expect('GRN-241: larger writer wins even when delivered first', 'Zulu');
    emit(update(state('Large', 109, 'a')));
    emit(update(state('Last', 109, 'z')));
    await expect('GRN-241: larger writer wins when delivered second', 'Last');
    emit(update(state('Duplicate', 109, 'z')));
    await expect('GRN-241: a duplicate revision and writer cannot repaint', 'Last');
    for (const invalid of ['not-json', null, 'null', '[]', '{}', '{"slots":"bad","rev":800}', '{"slots":[null]}']) {
      emit({ type: 'vdoninja:update', vdoninjaJson: invalid, vdoninja: state('Shadow', 900) });
    }
    await expect('GRN-243: malformed authoritative fields keep the last good picture and name', 'Last');
    for (const broken of [{ slots: [{}] }, { slots: [{ slot: 1, streamID: {} }] },
      { roleSlots: [{ role: 'commentator', seat: -1 }] }, { directory: [{ displayName: [] }] }]) {
      emit(update({ ...broken, rev: 999 }));
    }
    await expect('GRN-243: invalid nested rows cannot blank the display or advance the revision', 'Last');
    const sparse = state('Sparse', 110);
    sparse.slots.unshift(null);
    emit(update(sparse));
    await expect('GRN-243: a legacy null placeholder cannot hide a valid numbered slot', 'Sparse');
    emit({ type: 'vdoninja:update', vdoninja: state('Legacy') });
    await expect('GRN-241: a rev-less legacy object still renders', 'Legacy');
    emit(update(state('Older', 108)));
    await expect('GRN-241: a legacy write does not lower the ordering floor', 'Legacy');
    emit(update({ ...state('Stale', 111), enabled: false }));
    await expect('GRN-240: disabled numbered camera and both plates clear despite a held ID', '');
    emit(update(state('Enabled', 112)));
    await expect('GRN-240: re-enabling the room restores the numbered guest', 'Enabled');
    emit(update({ ...state('Stale', 113), room: '' }));
    await expect('GRN-240: clearing a room releases the numbered camera and both plates', '');
    const legacy = state('OldClient');
    delete legacy.enabled;
    delete legacy.room;
    emit(update(legacy));
    await expect('GRN-240: omitted legacy room fields still support numbered guests', 'OldClient');
    emit(update(state('Restore', 114, 'backup')));
    await expect('GRN-241: a newer restore still renders', 'Restore');
    drop();
    await expect('GRN-240: a brief outage holds the camera and name together', 'Restore');
    check('GRN-240: both pages reconnect', await until(() => syncs(2) === 2));
    emit(empty);
    await expect('GRN-240: authoritative empty tears down all three displays', '');
    emit(update(state('Restart', 1)));
    await expect('GRN-241: a lower revision is valid following empty', 'Restart');
    await trackRetries(guest);
    const voiceGuest = {
      enabled: false, slots: [{ slot: 1, mode: 'discord', discordUserId: '123' }],
      directory: [{ displayName: 'Speaker', discordUserId: '123' }], rev: 2, writer: 'voice',
    };
    emit(update(voiceGuest));
    emit({ type: 'discord:voice:update', discordVoice: {
      connected: true, hostInChannel: true, users: { 123: { username: 'Speaker', speaking: true,
        avatarUrl: 'https://cdn.discordapp.com/mock-missing.png' } },
    } });
    check('GRN-240: a speaking Discord guest and their plate both render',
      await until(async () => await guest.locator('#dpfp.speaking:not([hidden]) img[src]').count() === 1 &&
        await plate.locator('.np-plate:not([hidden]) .np-name').textContent() === 'Speaker'));
    const pendingAvatar = await until(async () => await retries(guest) > 0, 1600);
    emit(empty);
    await sleep(200);
    check('GRN-240: empty releases the avatar request and speaking state as well as the name',
      await matches('') && await guest.evaluate(() => {
        const avatar = document.querySelector('#dpfp');
        return avatar.hidden && !avatar.classList.contains('speaking') && !avatar.querySelector('img').hasAttribute('src');
      }));
    check('GRN-240: clearing a Discord avatar cancels its delayed retry', pendingAvatar && await retries(guest) === 0);
    emit(update(state('Restart', 1)));
    await expect('GRN-240: webcam can recover after clearing Discord', 'Restart');
    const mark = sessions.length;
    name = 'Studio B';
    drop();
    const switched = await until(() => sessions.length >= mark + 2);
    emit(update(state('Other', 200)));
    await sleep(560);
    check('GRN-240: the wrong profile clears both pages and receives no requests',
      switched && await matches('') && sessions.slice(mark).every((s) => !s.requests.length));
    name = 'Studio A';
    defer = true;
    const delayed = sessions.length;
    drop();
    const resumed = await until(() => sessions.length >= delayed + 2);
    await sleep(1300);
    check('GRN-240: a delayed Hello cannot trigger the anonymous fallback on pinned pages',
      resumed && sessions.slice(delayed).every((s) => !s.requests.length));
    defer = false;
    for (const ws of server.clients) hello(ws);
    const synced = await until(() => syncs(delayed) === 2);
    emit(update(state('Returned', 1)));
    check('GRN-240: matching Hello and valid replay recover without a reload',
      synced && await until(() => matches('Returned'), 1600));
    refuse = true;
    const denied = sessions.length;
    drop();
    await until(() => sessions.length >= denied + 2);
    await sleep(600);
    check('GRN-242: refused readers stay offline and do not request sync',
      syncs(denied) === 0 && await plate.evaluate(() => document.body.classList.contains('offline')));
    refuse = false;
    check('GRN-242: display readers retry after refusal', await until(() => syncs(denied) === 2, 6400));
    const roster = await newPage(browser, { width: 1100, height: 300 });
    pages.push(roster);
    roster.on('pageerror', (e) => errors.push(e.message));
    const rosterMark = sessions.length;
    await roster.goto(base + '/overlay/discord-roster.html' + params);
    await until(() => syncs(rosterMark) >= 1);
    await trackRetries(roster);
    emit({ type: 'discord:voice:update', discordVoice: {
      connected: true, hostInChannel: true, users: { 123: { username: 'Speaker', speaking: true } },
    } });
    const speaking = await until(async () => await roster.locator('#roster .member.speaking').count() === 1);
    const retry = await until(async () => await retries(roster) > 0, 1600);
    drop();
    await sleep(180);
    check('C3: a disconnect clears a speaking member even on a legacy feed without heartbeats',
      speaking && !await roster.locator('#roster .member').count());
    check('C3: the disconnected roster leaves no pending avatar retries', retry && await retries(roster) === 0);
    const dock = await newPage(browser, { width: 1100, height: 900 });
    pages.push(dock);
    dock.on('pageerror', (e) => errors.push(e.message));
    const expected = 'Studio A + &';
    name = expected;
    await dock.goto(base + '/control/control.html?instance=' + encodeURIComponent(expected)
      + '&sbport=' + server.address().port + '&sbpass=test%2Bvalue');
    const copied = await dock.evaluate(({ expected, port }) => {
      const urls = [1, { role: 'commentator', seat: 2 }].flatMap((selector) =>
        [window.__sourceUrls.guest(selector), window.__sourceUrls.nameplate(selector)]);
      return urls.every((url, i) => {
        const q = new URL(url).searchParams;
        return q.get('instance') === expected && q.getAll('instance').length === 1 &&
          q.get('sbpass') === 'test+value' && q.get('sbport') === String(port) &&
          (i < 2 ? q.get('slot') === '1' : q.get('role') === 'commentator' && q.get('seat') === '2');
      });
    }, { expected, port: server.address().port });
    check('GRN-240: both numbered and role URLs carry the exact encoded profile and connection options', copied);
    check('Display pages raised no uncaught errors', !errors.length, errors.join(', '));
  } finally {
    await Promise.all(pages.map((p) => p.close()));
    for (const ws of server.clients) ws.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}
