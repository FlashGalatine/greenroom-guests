// Reuse one loopback address across two synthetic Streamer.bot profiles.
// Keep the producer and the real Streamer.bot installations out of this test.
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

const update = (v) => ({ type: 'vdoninja:update', vdoninjaJson: JSON.stringify(v) });
const empty = { type: 'vdo:sync:empty' };
const baseConfig = (extra = {}) => ({
  enabled: false, room: 'sampleA', directoryAutoAdd: false, schemaVersion: 3, writer: 'other', rev: 101,
  slots: [{ slot: 1, label: 'ALPHA', mode: 'webcam', streamID: '' }],
  directory: [{ vdoLabel: 'ALPHA', displayName: 'Upper', discordUserId: '901' }], ...extra,
});
const send = (ws, value) => { if (ws.readyState === 1) ws.send(JSON.stringify(value)); };
const emit = (ws, data) => send(ws, { event: { source: 'General', type: 'Custom' }, data });
const hello = (ws, name, auth) => send(ws, { request: 'Hello', info: { name, source: 'mock' }, authentication: auth });
const action = (requests, name) => requests.filter((r) => r.action?.name === name);
const pushes = (requests) => action(requests, 'VDO Push').map((r) => JSON.parse(r.args.payload));

export async function verifyProfileRender({ browser, base, newPage, check, sleep }) {
  const until = async (done, ms = 4800) => {
    const end = Date.now() + ms;
    do { if (await done()) return true; await sleep(40); } while (Date.now() < end);
    return false;
  };
  const frame = (p) => p.locator('#vdoDirector').getAttribute('src');
  const status = (p) => p.locator('#sbStatus, #status').textContent();
  const room = (p) => p.locator('#vdoRoom').inputValue();
  const names = (p) => p.locator('.vdo-dir-display').evaluateAll((els) => els.map((e) => e.value));
  const editWindow = async (p) => {
    await p.locator('#roleReconnectSeconds').fill('36');
    await p.keyboard.press('Tab');
  };

  async function withProfile(scenario, run, { min = false, pin = 'Bot A', initial = update(baseConfig()), defer = false, password = false, drop = false, fixed = false } = {}) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const page = await newPage(browser, { width: 1100, height: 920 }, fixed ? base + '/mock/vdo-director.html?fixed=1' : true);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const peer = { name: 'Bot A', reply: initial, defer, drop, refuse: false };
    const connections = [];
    server.on('connection', (ws) => {
      const requests = [];
      connections.push({ ws, requests });
      if (!peer.defer) hello(ws, peer.name);
      ws.on('message', (data) => {
        const r = JSON.parse(data);
        requests.push(r);
        if (r.request === 'Authenticate' && peer.holdAuth) return;
        if (r.request === 'Subscribe' && peer.refuse) { send(ws, { id: r.id, status: 'error' }); return; }
        send(ws, { id: r.id, status: 'ok' });
        if (r.action?.name === 'VDO Sync' && peer.reply) emit(ws, peer.reply);
        if (!peer.drop && r.action?.name === 'VDO Push') emit(ws, { type: 'vdoninja:update', vdoninjaJson: r.args.payload });
      });
    });
    const open = async (name = pin) => {
      const query = new URLSearchParams({ sbport: server.address().port });
      if (name !== null) query.set('instance', name);
      if (password) query.set('sbpass', 'mock-password');
      await page.goto(base + '/control/' + (min ? 'director-min' : 'control') + '.html?' + query);
    };
    try {
      await open();
      if (!await until(() => connections.length)) throw Error('Missing synthetic connection');
      await run(page, peer, connections, open);
      check('Profiles: no uncaught error on ' + (min ? 'director-min' : 'the dock'), errors.length === 0, errors.join(', '), scenario);
    } finally {
      await page.close();
      for (const ws of server.clients) ws.terminate();
      await new Promise((resolve) => server.close(resolve));
    }
  }

  // A backup travels outside localStorage. Check the file, and the socket
  // that is still current when an asynchronous file picker finishes.
  await withProfile('backup ownership', async (p, peer, sockets) => {
    await until(async () => await room(p) === 'sampleA');
    const dialogs = [];
    p.on('dialog', async (d) => { dialogs.push([d.type(), d.message()]); await d.accept(); });
    await p.evaluate(() => { window.obsstudio = { pluginVersion: 'test' }; });
    await p.click('#btnCfgExport');
    const saved = JSON.parse(await p.inputValue('#cfgExportText'));
    check('GRN-245: the OBS export binds the exact Hello name without endpoint or socket password',
      saved.formatVersion === 2 && saved.instance === 'Bot A' && !JSON.stringify(saved).includes('mock-password') &&
      !JSON.stringify(saved).includes('127.0.0.1'));
    const file = (v) => p.setInputFiles('#cfgImportFile', {
      name: 'config.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v)),
    });
    const state = baseConfig({ room: 'newroom' });
    const valid = { kind: 'greenroom-vdo-backup', formatVersion: 2, instance: 'Bot A', vdoninja: state };
    const wrong = [
      { ...valid, instance: 'Bot B' }, { ...valid, instance: 'bot a' }, { ...valid, instance: '' },
      { ...valid, formatVersion: 3 }, { ...valid, vdoninja: { ...state, slots: [null] } },
      { kind: valid.kind, vdoninja: state }, state,
    ];
    for (const v of wrong) {
      const n = dialogs.length;
      await file(v);
      await until(() => dialogs.length > n, 1000);
    }
    await sleep(120);
    check('GRN-245: wrong, missing, newer, malformed and raw imports cannot replace this profile',
      dialogs.length === wrong.length && dialogs.every(([kind]) => kind === 'alert') &&
      await room(p) === 'sampleA' && pushes(sockets[0].requests).length === 0);
    await file(valid);
    await until(() => pushes(sockets[0].requests).length > 0, 1500);
    check('GRN-245: named same-profile import asks once, shows the profile and sends once',
      dialogs.at(-1)?.[0] === 'confirm' && dialogs.at(-1)[1].includes('Bot A') &&
      pushes(sockets[0].requests).length === 1 && pushes(sockets[0].requests)[0].room === 'newroom');
    await p.evaluate(() => {
      const text = File.prototype.text;
      File.prototype.text = async function () {
        const value = await text.call(this);
        return new Promise((res) => { window.finishFile = () => res(value); });
      };
    });
    peer.reply = update(baseConfig({ room: 'after', rev: Date.now() + 60000 }));
    await file(valid);
    const reading = await until(() => p.evaluate(() => !!window.finishFile));
    sockets[0].ws.close();
    const back = await until(async () => sockets.length === 2 && await room(p) === 'after');
    await p.evaluate(() => window.finishFile?.());
    await until(() => dialogs.length > wrong.length + 1, 800);
    check('GRN-245: a file selected on an earlier socket cannot apply after a reconnect',
      reading && back && await room(p) === 'after' && !pushes(sockets[1]?.requests || []).length);
  }, { password: true });

  await withProfile('foreign profile', async (p, peer, sockets) => {
    await until(async () => await room(p) === 'sampleA');
    Object.assign(peer, { name: 'Bot B', reply: update(baseConfig({ room: 'sampleB', rev: 500 })) });
    sockets[0].ws.close();
    await until(async () => /offline/i.test(await status(p)));
    await editWindow(p);
    const switched = await until(() => sockets.length >= 2);
    await sleep(540);
    check('GRN-238: B cannot subscribe, receive the held edit or take over the form',
      switched && sockets[1].requests.length === 0 && /instance|profile/i.test(await status(p)) && await room(p) === 'sampleA');
    check('GRN-238: the wrong instance leaves the editor and import action read-only',
      await p.evaluate(() => document.querySelector('main').inert && document.querySelector('#btnCfgImport').disabled));
    Object.assign(peer, { name: 'Bot A', reply: null });
    sockets[1]?.ws.close();
    const ready = await until(() => sockets[2] && action(sockets[2].requests, 'VDO Sync').length, 6500);
    const a = sockets[2];
    if (ready) {
      emit(a.ws, update({ rev: 900, writer: 'junk' }));
      await sleep(180);
    }
    check('GRN-238: neither a subscription nor a malformed sync releases the edit', ready && !pushes(a.requests).length);
    if (ready) {
      emit(a.ws, update(baseConfig()));
      await until(() => pushes(a.requests).length);
      await sleep(240);
    }
    const saved = pushes(a?.requests || []);
    check('GRN-238: fresh A replay delivers the edit exactly once and clears the offline warning',
      saved.length === 1 && saved[0].room === 'sampleA' && saved[0].roleReconnectSeconds === 36 &&
      saved[0].directory[0]?.discordUserId === '901' && /SB: connected/.test(await status(p)));
  });

  // The first response on a new socket can be the confirmed state from
  // before an interrupted write. Only the next real roster may repair it.
  for (const persisted of [false, true]) {
    const seed = baseConfig({ enabled: true, alwaysOnDirector: 'director-min' });
    await withProfile('interrupted push ' + (persisted ? 'saved' : 'lost'), async (p, peer, sockets) => {
      const pushed = await until(() => pushes(sockets[0].requests).length, 13000);
      const first = pushes(sockets[0].requests)[0];
      if (!pushed || first.slots[0].streamID !== 'aaa111') throw Error('Missing first director push');
      Object.assign(peer, { reply: null, drop: false });
      sockets[0].ws.close();
      if (!await until(() => sockets[1] && action(sockets[1].requests, 'VDO Sync').length)) throw Error('Director did not reconnect');
      const next = sockets[1];
      emit(next.ws, update({ ...seed, rev: 100 }));
      emit(next.ws, update({ ...seed, writer: 'a' }));
      await sleep(180);
      const waited = await frame(p) === 'about:blank' && !pushes(next.requests).length;
      emit(next.ws, update(persisted ? first : seed));
      const running = await until(async () => (await frame(p)).includes('sampleA'));
      if (!persisted && running) await until(() => pushes(next.requests).length, 12000);
      await sleep(2900);
      const out = pushes(next.requests);
      check('GRN-239: director reconnect after ' + (persisted ? 'a missing echo' : 'a lost push'),
        waited && running && out.length === (persisted ? 0 : 1) &&
        (persisted || (out[0].rev > first.rev && out[0].slots[0].streamID === 'aaa111')));
    }, { min: true, initial: update(seed), drop: true, fixed: true });
  }

  for (const writer of ['other', 'backup']) {
    await withProfile('offline draft vs ' + writer, async (p, peer, sockets) => {
      await until(async () => await room(p) === 'sampleA');
      Object.assign(peer, { defer: true, reply: update(baseConfig({ writer, rev: 399, room: 'otherRoom',
        directory: [{ vdoLabel: 'BRAVO', displayName: 'NewGuest' }] })) });
      sockets[0].ws.close();
      await until(async () => /offline/i.test(await status(p)));
      await editWindow(p);
      if (!await until(() => sockets[1])) throw Error('No dock reconnect');
      hello(sockets[1].ws, peer.name);
      const changed = await until(async () => await room(p) === 'otherRoom', 1800);
      const review = p.locator('#showHeldRoom');
      const hidden = await p.locator('#heldEdit').inputValue() === '';
      if (await review.isVisible()) await review.click();
      check('GRN-238: an offline timer edit cannot undo a newer save by ' + writer,
        changed && hidden && !pushes(sockets[1].requests).length && (await names(p)).includes('NewGuest') &&
        (await p.locator('#heldEdit').inputValue()).includes('"roleReconnectSeconds": 36'));
    });
  }

  await withProfile('repeated empty sync', async (p, peer, sockets) => {
    await until(() => p.evaluate(() => !document.querySelector('main').inert));
    peer.defer = true;
    sockets[0].ws.close();
    await until(async () => /offline/i.test(await status(p)));
    await p.fill('#vdoRoom', 'offlineRoom');
    await p.check('#vdoEnabled');
    await p.click('#btnVdoSave');
    if (!await until(() => sockets[1])) throw Error('No dock reconnect after empty');
    hello(sockets[1].ws, peer.name);
    await until(() => action(sockets[1].requests, 'VDO Sync').length);
    emit(sockets[1].ws, empty);
    await sleep(600);
    if (await p.locator('#showHeldRoom').isVisible()) await p.click('#showHeldRoom');
    const held = await p.locator('#heldEdit').inputValue();
    check('GRN-238: consecutive empty syncs hold an offline room once without restarting the director',
      (held.match(/offlineRoom/g) || []).length === 1 && await room(p) === '' &&
      await frame(p) === 'about:blank' && !pushes(sockets[1].requests).length);
  }, { initial: empty, fixed: true });

  for (const min of [false, true]) {
    const title = min ? 'minimal director' : 'dock';
    await withProfile('delayed hello', async (p, peer, sockets) => {
      const a = sockets[0];
      await sleep(1220); // exceed the legacy no-Hello fallback
      emit(a.ws, update(baseConfig({ enabled: true })));
      await sleep(130);
      check('GRN-238: ' + title + ' waits for the named instance even with unsolicited events',
        !a.requests.length && await frame(p) === 'about:blank');
      peer.holdAuth = true;
      hello(a.ws, 'Bot A', { salt: 'salt', challenge: 'test' });
      await until(() => a.requests.some((r) => r.request === 'Authenticate'), 1200);
      const auth = a.requests.find((r) => r.request === 'Authenticate');
      if (!min) check('GRN-238: pending authentication leaves the form read-only', await p.evaluate(() => document.querySelector('main').inert));
      emit(a.ws, update(baseConfig({ enabled: true })));
      if (!min) await p.locator('#roleReconnectSeconds').evaluate((el) => {
        el.value = '36';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await sleep(140);
      check('C57/C60: ' + title + ' authenticates a late Hello before subscribing or acting', !!auth && a.requests.length === 1 && await frame(p) === 'about:blank');
      if (auth) send(a.ws, { id: auth.id, status: 'ok' });
      check('C57: ' + title + ' proceeds after the authentication reply',
        !!auth && await until(() => action(a.requests, 'VDO Sync').length === 1));
    }, { min, defer: true, password: true });

    const seed = baseConfig({ enabled: true, alwaysOnDirector: min ? 'director-min' : '' });
    await withProfile('interleaved replies', async (p, peer, sockets) => {
      const started = await until(async () => (await frame(p)).includes('sampleA'));
      Object.assign(peer, { name: 'Bot B', defer: true, reply: null });
      sockets[0].ws.close();
      await until(() => sockets.length >= 2);
      const b = sockets[1];
      if (!b) throw Error('Missing replacement connection');
      hello(b.ws, peer.name);
      const replies = [empty, update({ ...seed, rev: 20 }), update({ ...seed, rev: 500 }), { type: 'vdoninja:update', vdoninja: { ...seed, rev: undefined, roleSlots: undefined } }];
      for (const data of replies) emit(b.ws, data);
      emit(b.ws, { type: 'discord:voice:update', discordVoice: { users: { 145: { username: 'Guest' } } } });
      await sleep(550);
      check('GRN-239: ' + title + ' releases A and ignores B including silent, empty, older, newer and legacy state',
        started && !b.requests.length && await frame(p) === 'about:blank' && /instance|profile/i.test(await status(p)));
      Object.assign(peer, { name: 'Bot A', defer: false });
      b.ws.close();
      const ready = await until(() => sockets[2] && action(sockets[2].requests, 'VDO Sync').length, 6500);
      const a = sockets[2];
      if (ready) {
        emit(a.ws, update({ ...seed, rev: 20 }));
        await sleep(150);
      }
      check('GRN-239: ' + title + ' waits through silence and stale state', ready && await frame(p) === 'about:blank');
      if (ready) emit(a.ws, empty);
      await sleep(160);
      check('GRN-239: ' + title + ' keeps an explicit empty free of frames and writes', ready && await frame(p) === 'about:blank' && !pushes(a.requests).length);
      if (ready) emit(a.ws, { type: 'vdoninja:update', vdoninja: { ...seed, room: 'returned', rev: undefined } });
      check('GRN-239: ' + title + ' resumes with a fresh legacy snapshot on A',
        ready && await until(async () => (await frame(p)).includes('returned')) && await p.locator('#vdoDirector').count() === 1);
    }, { min, initial: update(seed) });
  }

  await withProfile('switch profile', async (p, peer, sockets, open) => {
    await until(async () => await room(p) === 'sampleA');
    await p.click('#btnDirAdd');
    await p.keyboard.type('PrivateDraft');
    await p.keyboard.press('Tab');
    await p.focus('#vdoRoom');
    await p.evaluate(() => localStorage.setItem('greenroom.directoryDrafts', JSON.stringify([{ displayName: 'Old unassigned' }])));
    peer.name = 'Bot B';
    peer.reply = update(baseConfig({ room: 'sampleB', rev: 3 }));
    await open('Bot B');
    const loaded = await until(async () => await room(p) === 'sampleB');
    const visible = await names(p);
    check('GRN-238: B loads its own lower revision without A or unassigned drafts', loaded && !visible.includes('PrivateDraft') && !visible.includes('Old unassigned'));
    peer.name = 'Bot A';
    peer.reply = empty;
    await open();
    const back = await until(async () => (await names(p)).includes('PrivateDraft'), 1800);
    check('C22: a draft survives empty on its own profile, with legacy drafts left for manual recovery',
      back && !(await names(p)).includes('Old unassigned') && await p.evaluate(() => localStorage.getItem('greenroom.directoryDrafts')?.includes('Old unassigned')) &&
      sockets.every((s) => !pushes(s.requests).length));
  });

  for (const kind of ['ordinary', 'case twins', 'duplicate labels', 'ambiguous']) {
    const ambiguous = kind === 'ambiguous';
    const directory = [
      { vdoLabel: 'ALPHA', displayName: 'Upper', discordUserId: ambiguous ? '' : '901' },
      { vdoLabel: kind === 'ordinary' ? 'Beta' : kind === 'case twins' ? 'alpha' : 'ALPHA',
        displayName: ambiguous ? 'Upper' : 'Lower', discordUserId: ambiguous ? '' : '902' },
    ];
    await withProfile('held room ' + kind, async (p, peer, sockets) => {
      const field = p.locator('.vdo-dir-display').first();
      await field.click();
      await field.fill('Updated');
      const a = sockets[0];
      emit(a.ws, update(baseConfig({ room: 'changed', rev: 500, directory: directory.slice().reverse() })));
      const adopted = await until(async () => await room(p) === 'changed');
      await p.keyboard.press('Tab');
      await p.focus('#vdoRoom');
      await sleep(260);
      const writes = pushes(a.requests);
      if (ambiguous) {
        const held = p.locator('#heldEdit');
        check('C30: an ambiguous edit stays available to copy without a guessed write',
          adopted && !writes.length && await held.isVisible() && (await held.inputValue()).includes('Updated'));
      } else {
        const book = writes[0]?.directory || [];
        check('C30: keyboard edit follows the right ID across reorder with ' + kind,
          adopted && writes.length === 1 && book.find((e) => e.discordUserId === '901')?.displayName === 'Updated' &&
          book.find((e) => e.discordUserId === '902')?.displayName === 'Lower');
      }
    }, { initial: update(baseConfig({ directory })) });
  }

  await withProfile('first peer', async (p, peer, sockets) => {
    await until(async () => await room(p) === 'sampleA');
    peer.name = 'Bot B';
    sockets[0].ws.close();
    const changed = await until(() => sockets.length > 1);
    await sleep(180);
    check('GRN-238: an unconfigured page remembers its first named peer across reconnects', changed && !sockets[1].requests.length);
  }, { pin: null });

  await withProfile('refused subscription', async (p, peer, sockets) => {
    peer.refuse = true;
    hello(sockets[0].ws, 'Bot A');
    await until(() => sockets[0].requests.length);
    await sleep(500);
    const warning = await status(p);
    peer.refuse = false;
    peer.defer = false;
    check('C2/C50: a refused Subscribe stops sync and retries on a fresh socket',
      /Subscribe refused/.test(warning) && !action(sockets[0].requests, 'VDO Sync').length &&
      await until(async () => sockets.length === 2 && await room(p) === 'sampleA'));
  }, { defer: true });

  await withProfile('declined mirror', async (p, peer, sockets) => {
    await until(() => action(sockets[0].requests, 'VDO Sync').length);
    await p.waitForTimeout(1350);
    const replies = [false, true];
    p.on('dialog', (d) => replies.shift() ? d.accept() : d.dismiss());
    await p.locator('.vdo-mirror-cb').first().evaluate((el) => el.click());
    await p.click('#btnVdoSave');
    const pushed = await until(() => pushes(sockets[0].requests).length);
    check('C1: a declined mirror change cannot ride on the next confirmed legacy save',
      pushed && !replies.length && !pushes(sockets[0].requests)[0].slots[0].mirror);
  }, { pin: null, initial: null });

  await withProfile('worker fallback', async (p) => {
    const result = await p.evaluate(async () => {
      const NativeWorker = window.Worker;
      let starts = 0, stops = 0;
      window.Worker = class {
        constructor() { starts++; setTimeout(() => this.onerror?.({ preventDefault() {} }), 0); }
        terminate() { stops++; }
      };
      try {
        let posts = 0;
        const jobs = [];
        const loop = GRDirector.create({
          iframe: { contentWindow: { postMessage: () => posts++ } }, base: location.origin,
          pollMs: 24, setTimeout: (fn) => jobs.push(fn),
        });
        loop.start('first');
        await new Promise((r) => setTimeout(r, 260));
        const fallback = posts > 0;
        loop.stop();
        loop.start('second');
        const before = posts;
        jobs[0]();
        const stale = posts !== before;
        loop.stop();
        await new Promise((r) => setTimeout(r, 160));
        return { fallback, stale, starts, stops, quiet: posts === before };
      } finally { window.Worker = NativeWorker; }
    });
    check('C18/GRN-239: a failed worker falls back, stopped loops and old probes stay quiet',
      result.fallback && !result.stale && result.starts === 2 && result.stops === 2 && result.quiet, JSON.stringify(result));
  });

  await withProfile('verified form', async (p, peer, sockets, open) => {
    await until(async () => await room(p) === 'sampleA');
    const owners = () => p.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('greenroom.roleSession.')).map((k) => sessionStorage.getItem(k)));
    const a = await owners();
    peer.name = 'Bot B';
    peer.reply = update(baseConfig({ room: 'sampleB', rev: 30 }));
    await open('Bot B');
    await until(async () => await room(p) === 'sampleB');
    const b = await owners();
    check('GRN-238: the verified form is editable again', await p.evaluate(() =>
      !document.querySelector('main').inert && !document.querySelector('#btnCfgImport').disabled));
    check('GRN-238: changing profiles in one tab cannot claim another broadcast override',
      a.length === 1 && new Set(b).size === 2 && b.includes(a[0]));
    await open('Bot A');
    await until(() => sockets.length === 3);
    await sleep(230);
    check('GRN-238: a mismatched reload exposes no prior room or draft controls',
      await room(p) === '' && !(await names(p)).length && !sockets[2].requests.length);
  });

  await withProfile('pending bridge setting', async (p, peer, sockets) => {
    await until(async () => await room(p) === 'sampleA');
    const voice = { type: 'discord:voice:update', discordVoice: { users: {}, settings: { accent: 'cyan' } } };
    emit(sockets[0].ws, voice);
    await until(() => p.locator('#dvoAccent').isEnabled());
    await p.locator('#dvoAccent').selectOption('magenta');
    sockets[0].ws.close();
    const ready = await until(() => sockets[1] && action(sockets[1].requests, 'VDO Sync').length);
    await sleep(380);
    const commands = () => action(sockets[1]?.requests || [], 'Discord Voice Command');
    check('C58: a connected dock waiting for the bridge holds the pending setting without reporting SB offline',
      ready && !commands().length && /connected.*bridge/.test(await status(p)));
    if (ready) emit(sockets[1].ws, voice);
    await until(() => commands().length, 1200);
    check('C58: the first same-profile voice update flushes the held setting once',
      commands().length === 1 && commands()[0].args.command === 'set-settings' &&
      JSON.parse(commands()[0].args.value).accent === 'magenta' && await status(p) === 'SB: connected');
  });

  await withProfile('private recovery', async (p, peer, sockets) => {
    await until(async () => await room(p) === 'sampleA');
    sockets[0].ws.close();
    await until(async () => /offline/i.test(await status(p)));
    peer.reply = empty;
    await editWindow(p);
    const returned = await until(() => sockets[1] && action(sockets[1].requests, 'VDO Sync').length);
    const held = p.locator('#heldEdit');
    const canRecover = await until(() => p.locator('#showHeldRoom').isVisible(), 1500);
    check('GRN-238: private config is hidden until an operator requests recovery',
      canRecover && !await held.isVisible() && await held.inputValue() === '');
    if (canRecover) await p.click('#showHeldRoom');
    check('GRN-238: a cleared store does not auto-restore an old room or lose an edit',
      returned && await until(() => held.isVisible(), 1600) && (await held.inputValue()).includes('36') &&
      await room(p) === '' && !pushes(sockets[1].requests).length);
    if (returned) emit(sockets[1].ws, update(baseConfig({ rev: 1, room: 'reset' })));
    check('GRN-238: a new, lower revision is valid after an authoritative empty', await until(async () => await room(p) === 'reset', 1300));
  });

  await withProfile('wrong name', async (p, peer, sockets) => {
    const a = sockets[0];
    const auth = { salt: 'salt', challenge: 'test' };
    hello(a.ws, 'Bot B', auth);
    await sleep(180);
    check('GRN-238: the wrong name receives no authentication response, subscription or sync',
      !a.requests.length && /instance|profile/i.test(await status(p)));
  }, { password: true, defer: true });

  await withProfile('late refusal', async (p, peer, sockets) => {
    const a = sockets[0];
    await until(() => action(a.requests, 'VDO Sync').length === 1);
    const sub = a.requests.find((r) => r.request === 'Subscribe');
    send(a.ws, { id: sub.id, status: 'error' });
    emit(a.ws, update(baseConfig({ room: 'too-late' })));
    await sleep(210);
    check('C2: a late Subscribe refusal closes this connection and ignores further events',
      a.ws.readyState === 3 && /refused/i.test(await status(p)) && await room(p) !== 'too-late');
  });

  await withProfile('director handoff', async (p, peer, sockets) => {
    const a = sockets[0];
    hello(a.ws, 'Bot A');
    await until(() => action(a.requests, 'VDO Sync').length);
    emit(a.ws, update(baseConfig({ enabled: true, alwaysOnDirector: 'director-min' })));
    const opened = await until(async () => (await frame(p)).includes('sampleA'));
    emit(a.ws, update(baseConfig({ enabled: true, rev: 120 })));
    await sleep(250);
    check('GRN-239: a pinned minimal director releases its frame when the dock takes over',
      opened && await frame(p) === 'about:blank' && !pushes(a.requests).length);
  }, { min: true, defer: true, initial: null });
}
