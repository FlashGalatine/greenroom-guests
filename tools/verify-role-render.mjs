// RENDER_ONLY=roles node verify-render.mjs. Uses the same offline director,
// WebSocket server, HTTP maps and blocked external hosts as the numbered slots.
export async function verifyRoleRender({ browser, startExtra, newPage, slot, check, sleep }) {
  console.log('\n[R24] Guest Directory roles, broadcast overrides and OBS sources');
  const { api, ws, prod } = await startExtra({});
  const errors = [];
  const makePage = async () => {
    const p = await newPage(browser, { width: 960, height: 1120 }, api.base + '/mock/vdo-director.html?fixed=1');
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(9000);
    return p;
  };
  const state = async (description, matches, timeout = 11000) => {
    const deadline = Date.now() + timeout;
    let v;
    do {
      v = (await api.state()).vdo;
      if (v && matches(v)) {
        check(description, true);
        return;
      }
      await sleep(100);
    } while (Date.now() < deadline);
    throw new Error(description + ' timed out: ' + JSON.stringify({ directory: v?.directory, roleSlots: v?.roleSlots }));
  };
  const occupant = (v, role, seat = 1) => v.roleSlots?.find((s) => s.role === role && s.seat === seat)?.streamID;
  const saved = (v) => v.directory[0].role === 'commentator' && !v.directory[0].broadcastRole && occupant(v, 'commentator') === 'aaa111';

  // Start without role slots. Even though BRAVO is a commentator,
  // their numbered pin takes priority. ALPHA starts as an auto-added entry.
  const seed = {
    enabled: true, room: 'roles', password: 'test', directoryAutoAdd: false,
    slots: [slot(1, { label: 'BRAVO', pushID: 'bbb222', streamID: 'bbb222' }), slot(2), slot(3), slot(4)],
    directory: [
      { vdoLabel: 'ALPHA', displayName: 'ALPHA', auto: true },
      { vdoLabel: 'BRAVO', displayName: 'Bravo Prime', role: 'commentator' },
      { vdoLabel: 'CHARLIE', displayName: 'Charlie Prime', role: 'commentator' },
      { vdoLabel: 'DELTA', displayName: 'Delta Prime', role: 'commentator' },
    ],
  };
  // A different polling order does not confer permission to write. Test both
  // iframe clients in one room, with an unpinned legacy observer as well.
  {
    const room = 'role-order';
    prod.doAction('VDO Push', { payload: JSON.stringify({
      ...seed, room, slots: [slot(1, { label: 'MANUAL' }), slot(2), slot(3), slot(4)],
      roleSlots: [{ role: 'commentator', seat: 1 }],
      directory: [{ ...seed.directory[0], role: 'commentator' }, ...seed.directory.slice(1)],
    }) });
    await state('GRN-248: seeded a role queue', (v) => v.room === room);
    const panel = await makePage(), other = await makePage();
    const writer = (p) => p.evaluate(() => window.__GR_WRITER);
    const list = async (p, ...guests) => {
      const f = p.frames().find((x) => x.url().includes('/mock/vdo-director.html'));
      if (!f) throw new Error('Missing local director fixture');
      await f.evaluate((gl) => {
        window.__setRoster(gl);
        parent.postMessage({ guestList: gl }, location.origin);
      }, Object.fromEntries(guests.map(([label, streamID], i) => [i + 1, { label, streamID }])));
    };
    const a = ['ALPHA', 'aaa111'], d = ['DELTA', 'ddd444'], c = ['CHARLIE', 'ccc333'];
    const pushes = async () => (await api.actions()).filter((x) => x.name === 'VDO Push').map((x) => JSON.parse(x.args.payload));
    try {
      await panel.goto(api.base + '/control/control.html?sbport=' + ws + '&instance=greenroom-mock');
      await state('GRN-249: immediate first fill from the designated dock', saved);
      const dockId = await writer(panel);
      await list(panel, a, d, c);
      const line = panel.locator('#roleWait');
      await line.filter({ hasText: 'Delta Prime' }).waitFor();
      const order = await line.textContent();
      check('GRN-248: the first arrival leads the display despite reversed directory order',
        order.includes('Delta Prime') && order.indexOf('Delta Prime') < order.indexOf('Charlie Prime') &&
        order.includes('1. Delta Prime'), order);
      await list(panel, a, ['CHARLIE', 'same'], ['DELTA', 'same']);
      await sleep(350);
      const blocked = await line.textContent();
      check('GRN-248: two labels claiming one stream are both marked blocked',
        (blocked.match(/shared stream ID/g) || []).length === 2 && !blocked.includes('1. '), blocked);
      await list(panel, a, c, d);
      await sleep(350);
      check('GRN-248: conflict recovery retains arrival order', (await line.textContent()).includes('1. Delta Prime'));

      await api.clear();
      await other.goto(api.base + '/control/director-min.html?sbport=' + ws);
      const minId = await writer(other);
      await other.waitForFunction(() => [...document.querySelectorAll('iframe')].some((f) => f.src.includes('vdo-director.html')));
      for (let i = 0; i < 2; i++) {
        await list(other, ['ALPHA', 'other'], c, ['MANUAL', 'only-on-standby']);
        await sleep(250);
      }
      const foreign = await pushes();
      check('GRN-249: even an older unpinned standby cannot write its different camera',
        !foreign.some((v) => v.writer === minId) && saved((await api.state()).vdo) &&
          !(await api.state()).vdo.slots[0].streamID);
      await api.clear();
      await list(panel, ['ALPHA', 'new'], c, d);
      await state('GRN-249: current director replaces a confirmed stream promptly',
        (v) => v.writer === dockId && occupant(v, 'commentator') === 'new', 3500);
      await list(panel, c, d);
      await state('GRN-249: departure immediately blanks the stream during grace',
        (v) => v.writer === dockId && v.roleSlots[0].label === 'ALPHA' && !occupant(v, 'commentator'), 3500);
      await list(panel, ['ALPHA', 'back'], d, c);
      await state('GRN-249: the same guest immediately refills the held seat',
        (v) => v.writer === dockId && occupant(v, 'commentator') === 'back', 3500);
      const sent = await pushes();
      check('GRN-249: one transition each for replacement, departure and rejoin',
        sent.length === 3 && sent.every((v) => v.writer === dockId), String(sent.length));

      // A saved feed in a cold iframe keeps its startup grace. Hand off to a warm observer.
      await other.clock.setFixedTime(new Date(Date.now() + 20000));
      await panel.setChecked('#vdoAlwaysOn', true);
      await list(other, ['ALPHA', 'other'], c);
      await state('GRN-249: after handoff only the new director supplies its own camera',
        (v) => v.writer === minId && occupant(v, 'commentator') === 'other');
      await list(panel, a, d, c);
      await sleep(400);
      const local = await line.textContent();
      check('GRN-248: standby shows an unordered local list without position or predicted next guest',
        /unordered/i.test(local) && !local.includes('1. ') && !/next/i.test(local), local);
      await api.clear();
      await list(panel, ['ALPHA', 'stale'], d, c);
      await list(other, ['ALPHA', 'other'], c);
      await sleep(900);
      check('GRN-249: disagreeing repeats settle with no extra sends', !(await pushes()).length);

      const samples = await panel.evaluate(() => [10, 50, 100].map((size) => {
        const directory = Array.from({ length: size }, (_, i) => ({ vdoLabel: 'g' + i, displayName: 'Guest ' + i, role: 'desk' }));
        const roster = directory.map(({ vdoLabel: label }) => ({ label, streamID: label }));
        const cfg = { directory, slots: [], roleSlots: [{ role: 'desk', seat: 1 }] };
        const order = new Set(roster.map((g) => g.label));
        const node = document.createElement('div');
        const start = performance.now();
        for (let k = 0; k < 100; k++) {
          const result = GRRoles.waiting(cfg, roster, { order }, GRDir.fold);
          node.textContent = result.rows.map((r) => r.position + '. ' + r.name).join(', ');
        }
        return { size, meanMs: (performance.now() - start) / 100, last: node.textContent.endsWith(size + '. Guest ' + (size - 1)) };
      }));
      console.log('GRN-250 queue text rendering (100 updates per size)', JSON.stringify(samples));
      check('GRN-250: indexed queue text renders at 10, 50 and 100 guests', samples.every((s) => s.last));
    } finally { await Promise.all([panel.close(), other.close()]); }
  }

  // The two iframes keep polling across a handoff. The previous controller's
  // missing timestamp and waiting order must not survive its return to duty.
  {
    const room = 'role-handoff';
    prod.doAction('VDO Push', { payload: JSON.stringify({
      ...seed, room, slots: [slot(1), slot(2), slot(3), slot(4)],
      roleSlots: [{ role: 'commentator', seat: 1 }],
      directory: [{ ...seed.directory[0], role: 'commentator' }, ...seed.directory.slice(1)],
    }) });
    await state('R24handoff1: seeded a single seat', (v) => v.room === room);
    const panel = await makePage(), other = await makePage();
    await panel.goto(api.base + '/control/control.html?sbport=' + ws);
    await state('R24handoff2: ALPHA is on air with BRAVO waiting', saved);
    const source = panel.frames().find((f) => f.url().includes('/mock/vdo-director.html'));
    const bravo = { label: 'BRAVO', streamID: 'bbb222' };
    await source.evaluate((gl) => {
      window.__setRoster(gl);
      parent.postMessage({ guestList: gl }, location.origin);
    }, { 1: bravo });
    const held = (v) => v.roleSlots[0].label === 'ALPHA' && !v.roleSlots[0].streamID;
    await state('R24handoff3: the dock starts a hold', held);
    await panel.setChecked('#vdoAlwaysOn', true);
    await other.goto(api.base + '/control/director-min.html?sbport=' + ws);
    await state('R24handoff4: ALPHA rejoins under director-min', (v) => v.alwaysOnDirector && saved(v));
    await panel.locator('.role-seat .occupied').waitFor();
    // Age the first hold and the iframe past the ten-second startup window.
    await panel.clock.setFixedTime(new Date(Date.now() + 20000));
    await source.evaluate((gl) => window.__setRoster(gl), { 1: { label: 'CHARLIE', streamID: 'ccc333' }, 2: bravo });
    await panel.setChecked('#vdoAlwaysOn', false);
    await state('R24handoff5: a warm dock starts a new hold on the next departure',
      (v) => !v.alwaysOnDirector && held(v), 4000);
    await panel.fill('#roleReconnectSeconds', '0');
    await panel.locator('#roleReconnectSeconds').blur();
    await state('R24handoff6: the first waiter after handoff wins over the old queue',
      (v) => occupant(v, 'commentator') === 'ccc333', 4000);
    // Hand back once more, this time with no reconnect window. The always-on
    // director must drop its old BRAVO-first queue when it adopts the change.
    await other.clock.setFixedTime(new Date(Date.now() + 20000));
    const otherFrame = other.frames().find((f) => f.url().includes('/mock/vdo-director.html'));
    await otherFrame.evaluate((gl) => window.__setRoster(gl), { 1: { label: 'DELTA', streamID: 'ddd444' }, 2: bravo });
    await panel.setChecked('#vdoAlwaysOn', true);
    await state('R24handoff7: warm director-min uses the new roster order immediately',
      (v) => v.alwaysOnDirector && occupant(v, 'commentator') === 'ddd444', 4000);
    await Promise.all([panel.close(), other.close()]);
  }
  prod.doAction('VDO Push', { payload: JSON.stringify(seed) });
  await state('R24a: seeded the offline room', (v) => v.room === seed.room);
  const dock = await makePage();
  // The mock sends General.Custom only. Intercept its real socket to simulate
  // the separate Obs.StreamingStopped event and verify the subscription.
  let socket, subscribed = false;
  await dock.routeWebSocket('ws://127.0.0.1:' + ws + '/', (route) => {
    const server = route.connectToServer();
    socket = route;
    route.onMessage((data) => {
      const msg = JSON.parse(data);
      if (msg.request === 'Subscribe') {
        const events = msg.events?.obs || msg.events?.Obs || [];
        if (events.includes('StreamingStopped')) subscribed = true;
      }
      server.send(data);
    });
  });
  await dock.goto(api.base + '/greenroom-control/control.html?sbport=' + ws + '&sbpass=test%2Bpass');
  const alpha = dock.locator('.vdo-dir-row[data-base-label="ALPHA"]');
  await alpha.locator('.dir-dot.live').waitFor();
  const windowField = dock.getByLabel('Reconnect window', { exact: true });
  check('R24a4: a legacy room has the ten-second reconnect window', await windowField.inputValue() === '10');
  for (const value of ['-1', '61', '1.5', '']) {
    await windowField.fill(value);
    await windowField.blur();
    check('R24a5: rejecting ' + JSON.stringify(value) + ' keeps the previous window and explains the range',
      await windowField.inputValue() === '10' && await dock.locator('#roleReconnectError').isVisible()
      && (await api.state()).vdo.roleReconnectSeconds === undefined);
  }
  await windowField.fill('3');
  await windowField.press('Enter');
  await state('R24a6: Enter saves a custom window before any seats exist', (v) => v.roleReconnectSeconds === 3);
  await dock.fill('#roleName', 'Guest Caster');
  await dock.click('#roleAdd');
  await state('R24a2: a custom role becomes a reusable URL key', (v) => occupant(v, 'guest-caster') === '');
  await dock.locator('#roleSlots button.remove').click();
  await state('R24a3: removing the last role slot disables auto-placement', (v) => !v.roleSlots?.length);
  for (const name of ['commentator', 'commentator', 'winner']) {
    await dock.fill('#roleName', name);
    await dock.click('#roleAdd');
  }
  await alpha.locator('.dir-toggle').click();
  await alpha.locator('.dir-role').selectOption('commentator');
  await state('R24b: choosing a role curates an auto guest and fills seat 1, leaving a pinned guest in their numbered slot',
    (v) => saved(v) && !v.directory[0].auto && occupant(v, 'commentator', 2) === '' && occupant(v, 'winner') === ''
      && v.slots[0].streamID === 'bbb222' && v.slots[0].pushID === 'bbb222');

  const addresses = await dock.locator('#roleSlots button[data-url]').evaluateAll((buttons) => buttons.map((b) => b.dataset.url));
  const paths = ['vdoninja-guest', 'nameplate'];
  const correct = paths.every((page) => ['commentator:1', 'commentator:2', 'winner:1'].every((target) => addresses.some((value) => {
    const u = new URL(value), q = u.searchParams;
    return u.origin === api.base && u.pathname === '/greenroom-overlay/' + page + '.html'
      && !q.has('slot') && q.get('role') + ':' + q.get('seat') === target && q.get('sbport') === String(ws) && q.get('sbpass') === 'test+pass';
  })));
  check('R24c: each role seat offers both OBS source addresses with the mapped prefix, port and password', correct);
  const [camera, plate] = await Promise.all(paths.map(async (path) => {
    const p = await makePage();
    await p.addInitScript(() => window.addEventListener('svc:message', (e) => {
      if (e.detail?.vdoninja) window.roleSynced = true;
    }));
    await p.goto(api.base + '/overlay/' + path + '.html?role=commentator&seat=1&sbport=' + ws);
    return p;
  }));
  const expectSource = async (test, name, id) => {
    await Promise.all([camera, plate].map((p) => p.waitForFunction(([who, stream, isCamera]) => {
      const frame = document.querySelector('#frame');
      const plate = document.querySelector('.np-plate');
      if (!window.roleSynced || !plate || !!frame !== isCamera) return false;
      if (!who) return plate.hidden && (!frame || frame.src === 'about:blank');
      return !plate.hidden && plate.querySelector('.np-name')?.textContent === who &&
        (!frame || new URL(frame.src).searchParams.get('view') === stream);
    }, [name, id, p === camera])));
    check(test + ': camera, lower third and standalone nameplate agree on ' + (name || 'an empty seat'), true);
  };
  await expectSource('R24d', 'ALPHA', 'aaa111');

  const override = alpha.locator('.dir-broadcast-role');
  await override.selectOption('winner');
  check('R24e1: the guest summary leads with the active override in a narrow dock', (await alpha.locator('.dir-meta').textContent()).startsWith('Winner (this show)'));
  await state('R24e: the winner override moves the camera off commentary and preserves the saved role',
    (v) => v.directory[0].role === 'commentator' && v.directory[0].broadcastRole === 'winner'
      && occupant(v, 'winner') === 'aaa111' && occupant(v, 'commentator') === '');
  await expectSource('R24e2', '', '');
  await dock.evaluate(() => { window.obsstudio = {}; });
  await dock.click('#btnCfgExport');
  const backup = JSON.parse(await dock.inputValue('#cfgExportText')).vdoninja;
  check('R24f: export keeps the reconnect window, saved roles and seat definitions, excluding overrides and assigned streams',
    backup.roleReconnectSeconds === 3 && !backup.roleSession && backup.directory[0].role === 'commentator' && !backup.directory[0].broadcastRole && backup.roleSlots?.length === 3 &&
    backup.roleSlots.every((s) => !s.label && !s.streamID));
  await dock.click('#roleClear');
  await state('R24g: clearing overrides restores the saved role', saved);
  await expectSource('R24g2', 'ALPHA', 'aaa111');
  const pin = alpha.locator('.dir-role-push');
  await pin.fill('other');
  await alpha.locator('.vdo-dir-socials').click();
  check('R24g2a: saving a pin does not swallow the next click', await alpha.locator('.vdo-dir-socials').evaluate((e) => e === document.activeElement));
  await state('R24g3: a fixed role pin rejects a different ID even when the label is correct',
    (v) => v.directory[0].rolePushID === 'other' && occupant(v, 'commentator') === '');
  await pin.fill('aaa111');
  await pin.blur();
  await state('R24g4: the matching pin allows the camera back', (v) => v.directory[0].rolePushID === 'aaa111' && saved(v));
  await override.selectOption('-');
  await state('R24h: the temporary off-air choice leaves the saved role intact and all automatic seats empty',
    (v) => v.directory[0].broadcastRole === '-' && v.directory[0].role === 'commentator' && v.roleSlots.every((s) => !s.streamID));
  check('R24i: the dock subscribes to OBS stream stops', subscribed);
  socket.send(JSON.stringify({ event: { source: 'Obs', type: 'StreamingStopped' }, data: {} }));
  await state('R24j: Streamer.bot reporting a stopped stream ends the override', saved);

  await Promise.all([camera, plate].map((p, i) => p.goto(api.base + '/overlay/' + paths[i] +
    '.html?role=commentator&slot=1&sbport=' + ws)));
  await expectSource('R24j2', '', ''); // neither slot 1 (BRAVO) nor commentator 1 (ALPHA) may leak through
  const invalid = await camera.evaluate(() => ['seat=1', 'role=', 'role=bad%20name', 'role=host&seat=0', 'role=host&seat=01',
    'role=host&seat=100', 'role=host&seat=2&seat=1', 'role=host&role=winner'].every((q) => GRNameplate.parseSlot(new URLSearchParams(q)) === 0));
  check('R24k: invalid or repeated selectors never fall back to numbered slot 1', invalid);
  await camera.close();
  await plate.close();

  await override.selectOption('winner');
  await dock.setChecked('#vdoEnabled', false);
  await state('R24k2: disabling the director clears the override and occupants but preserves the saved role and pin',
    (v) => !v.enabled && v.directory[0].role === 'commentator' && v.directory[0].rolePushID === 'aaa111'
      && !v.directory[0].broadcastRole && v.roleSlots.every((s) => !s.label && !s.streamID));
  await dock.setChecked('#vdoEnabled', true);
  await state('R24k3: starting the director again uses saved roles', saved);

  // Hand over to director-min, whose room includes CHARLIE. The dock has
  // a different view of the roster and must never fill a seat on its own.
  await dock.setChecked('#vdoAlwaysOn', true);
  await state('R24l: director-min was designated', (v) => v.alwaysOnDirector === 'director-min');
  await override.selectOption('winner');
  await state('R24m: an editor can revoke a seat but leaves new placement to the designated director',
    (v) => v.directory[0].broadcastRole === 'winner' && !occupant(v, 'commentator') && !occupant(v, 'winner'));
  const min = await makePage();
  await min.goto(api.base + '/control/director-min.html?sbport=' + ws);
  const minWriter = await min.evaluate(() => window.__GR_WRITER);
  await state('R24n: director-min follows the temporary role', (v) => v.writer === minWriter && occupant(v, 'winner') === 'aaa111');
  const frame = min.frames().find((f) => f.url().includes('/mock/vdo-director.html'));
  await frame.evaluate(() => window.__setRoster({
    0: { label: '', streamID: 'director' }, 1: { label: 'ALPHA', streamID: 'aaa111' },
    2: { label: 'BRAVO', streamID: 'bbb222' }, 3: { label: 'CHARLIE', streamID: 'ccc333' },
  }));
  await state('R24o: director-min fills a role seat on a new arrival', (v) => occupant(v, 'commentator') === 'ccc333');
  await dock.close();
  await min.evaluate(() => window.dispatchEvent(new CustomEvent('obsStreamingStopped')));
  await state('R24p: OBS stopping with the dock closed restores ALPHA to the next free seat without displacing CHARLIE',
    (v) => !v.directory[0].broadcastRole && v.directory[0].role === 'commentator' && occupant(v, 'winner') === ''
      && occupant(v, 'commentator') === 'ccc333' && occupant(v, 'commentator', 2) === 'aaa111');
  await frame.evaluate(() => window.__setRoster({
    0: { label: '', streamID: 'director' }, 1: { label: 'ALPHA', streamID: 'aaa111' },
    2: { label: 'BRAVO', streamID: 'bbb222' }, 3: { label: 'DELTA', streamID: 'ddd444' },
  }));
  await state('R24q: a disconnected camera blanks immediately and reserves the seat despite a waiting commentator',
    (v) => v.roleSlots.some((s) => s.role === 'commentator' && s.seat === 1 && s.label === 'CHARLIE' && !s.streamID));
  await state('R24r: director-min honors the shorter window with the dock closed and keeps the second camera in place',
    (v) => v.roleReconnectSeconds === 3 && occupant(v, 'commentator') === 'ddd444' && occupant(v, 'commentator', 2) === 'aaa111', 8500);
  const editor = await makePage();
  await editor.goto(api.base + '/control/control.html?sbport=' + ws);
  await editor.locator('.role-seat').first().waitFor();
  const seconds = editor.locator('#roleReconnectSeconds');
  check('R24r2: a reopened dock shows the saved reconnect window', await seconds.inputValue() === '3');
  await seconds.fill('0');
  await seconds.blur();
  await state('R24r3: the editor sends an explicit zero to the always-on director', (v) => v.roleReconnectSeconds === 0);
  // Start right after a regular poll. Each notice should bring the next
  // roster forward, well before the next 2.5 s tick.
  const polls = () => frame.evaluate(() => Number(document.getElementById('n').textContent));
  const nextPoll = (n, timeout) => frame.waitForFunction(
    (prev) => Number(document.getElementById('n').textContent) > prev, n, { timeout });
  await nextPoll(await polls(), 5000);
  const beforeHint = await polls();
  await frame.evaluate(() => parent.postMessage({ action: 'view-connection', value: false, streamID: 'ddd444' }, location.origin));
  await nextPoll(beforeHint, 1200);
  check('R24r3a: a disconnect notice triggers a check and the still-present guest keeps the seat',
    occupant((await api.state()).vdo, 'commentator') === 'ddd444');
  await frame.evaluate(() => {
    window.__setRoster({
      0: { label: '', streamID: 'director' }, 1: { label: 'ALPHA', streamID: 'aaa111' },
      2: { label: 'BRAVO', streamID: 'bbb222' }, 3: { label: 'CHARLIE', streamID: 'ccc333' },
    });
    parent.postMessage({ action: 'view-connection', value: false, UUID: 'peer' }, location.origin);
  });
  await state('R24r4: a confirmed departure at zero fills the vacancy before the next scheduled poll',
    (v) => v.writer === minWriter && v.roleReconnectSeconds === 0 && occupant(v, 'commentator') !== 'ddd444', 1500);
  check('R24r5: the guest takes the seat without an intermediate hold', occupant((await api.state()).vdo, 'commentator') === 'ccc333');
  await editor.close();
  await min.close();

  // A new show must not inherit last night's winner after an abrupt close
  // that prevented the stream-stop event. A refresh in the same tab is OK.
  const newShow = await makePage();
  const url = api.base + '/control/control.html?sbport=' + ws;
  prod.doAction('VDO Push', { payload: JSON.stringify({ ...seed, roleSlots: [
    { role: 'winner', seat: 1 }, { role: 'commentator', seat: 1 },
  ], directory: [{ vdoLabel: 'ALPHA', displayName: 'Alpha', role: 'commentator' }] }) });
  await state('R24s: the next fixture is ready', (v) => !v.alwaysOnDirector && v.directory[0].displayName === 'Alpha');
  await newShow.goto(url);
  await newShow.locator('.dir-toggle').click();
  await newShow.selectOption('.dir-broadcast-role', 'winner');
  await state('R24t: the designated director owns the active override', (v) => !!v.roleSession && occupant(v, 'winner') === 'aaa111');
  await newShow.reload();
  await newShow.locator('.dir-dot.live').waitFor();
  await state('R24u: refreshing the same tab preserves an override', (v) => v.directory[0].broadcastRole === 'winner' && occupant(v, 'winner') === 'aaa111');
  await newShow.close();
  const reopened = await makePage();
  await reopened.goto(url);
  await state('R24v: a fresh director discards unclosed overrides but keeps saved roles', (v) => !v.roleSession && !occupant(v, 'winner') && saved(v));
  await reopened.locator('.dir-toggle').click();
  await reopened.fill('.vdo-dir-discord-id', '100000000000000001');
  await reopened.locator('.vdo-dir-discord-id').blur();
  await reopened.fill('.vdo-dir-label', '');
  await reopened.locator('.vdo-dir-label').blur();
  await state('R24w: unlinking VDO removes role permissions on a retained Discord entry',
    (v) => !v.directory[0].role && !v.directory[0].vdoLabel && v.directory[0].discordUserId && !occupant(v, 'commentator'));
  await reopened.close();
  check('R24x: no browser errors', !errors.length, errors.join(' / '));

  console.log('\n[R25] Release guest from an automatic role slot');
  errors.length = 0;
  for (const alwaysOn of [false, true]) {
    const test = alwaysOn ? 'R25b' : 'R25a';
    const room = 'release' + test;
    const config = {
      ...seed, room, alwaysOnDirector: alwaysOn ? 'director-min' : '', roleReconnectSeconds: 60,
      slots: [slot(1), slot(2), slot(3), slot(4)],
      roleSlots: [1, 2].map((seat) => ({ role: 'commentator', seat })),
      directory: [{ vdoLabel: 'ALPHA', displayName: 'Alpha', role: 'commentator', rolePushID: 'aaa111' }, ...seed.directory.slice(1)],
    };
    prod.doAction('VDO Push', { payload: JSON.stringify(config) });
    await state(test + '1: seeded two automatic seats and a one-minute reconnect window', (v) => v.room === room);
    const panel = await makePage();
    await panel.goto(url);
    const owner = alwaysOn ? await makePage() : panel;
    if (alwaysOn) await owner.goto(api.base + '/control/director-min.html?sbport=' + ws);
    const writer = await owner.evaluate(() => window.__GR_WRITER);
    const inSecond = (v) => occupant(v, 'commentator', 2) === 'bbb222';
    await state(test + '2: ALPHA and BRAVO occupy the two seats', (v) => saved(v) && inSecond(v));
    const seat = panel.locator('.role-seat').filter({ hasText: 'Commentator 1' });
    const release = seat.locator('.role-release');
    const links = () => seat.locator('button[data-url]').evaluateAll((buttons) => buttons.map((b) => b.dataset.url));
    const alphaRow = panel.locator('.vdo-dir-row[data-base-label="ALPHA"]');
    await alphaRow.locator('.dir-dot.live').waitFor();
    await release.waitFor();
    const before = await links();
    const live = {
      0: { label: '', streamID: 'director' }, 1: { label: 'ALPHA', streamID: 'aaa111' },
      2: { label: 'BRAVO', streamID: 'bbb222' },
    };
    const delta = { label: 'DELTA', streamID: 'ddd444' };
    const directorOf = (p) => p.frames().find((f) => f.url().includes('/mock/vdo-director.html'));
    const source = directorOf(owner);
    // Only director-min sees CHARLIE in the second fixture. The editor sees a
    // different waiter and must never seat DELTA on the strength of that view.
    if (alwaysOn) {
      await directorOf(panel).evaluate((gl) => window.__setRoster(gl), { ...live, 3: delta });
      await panel.locator('#roleWait').filter({ hasText: 'Delta Prime' }).waitFor();
    }
    await source.evaluate((gl) => window.__setRoster(gl), { ...live, 3: { label: 'CHARLIE', streamID: 'ccc333' } });
    // Click just after a regular poll. The replacement must arrive before
    // the next scheduled poll, while ALPHA is still in the room.
    await source.waitForFunction(() => document.getElementById('out').textContent.includes('ccc333'));
    await api.clear();
    await release.click();
    await state(test + '3: one click seats the designated director’s waiter while preserving the other camera and saved pin',
      (v) => v.writer === writer && occupant(v, 'commentator') === 'ccc333' && inSecond(v) && v.roleSlots.length === 2
        && v.directory[0].broadcastRole === '-' && v.directory[0].role === 'commentator' && v.directory[0].rolePushID === 'aaa111', 1600);
    await seat.locator('.occupant').filter({ hasText: 'Charlie Prime' }).waitFor();
    check(test + '4: the released guest remains live in VDO and both OBS source addresses stay intact',
      await alphaRow.locator('.dir-dot.live').isVisible() && before.length === 2 && JSON.stringify(await links()) === JSON.stringify(before));
    if (alwaysOn) {
      const pushes = (await api.actions()).filter((a) => a.name === 'VDO Push').map((a) => JSON.parse(a.args.payload));
      check(test + '4a: the editor never put its own waiter on air', pushes.length > 0 && !pushes.some((v) => occupant(v, 'commentator') === 'ddd444'));
      await source.evaluate((gl) => window.__setRoster(gl), { ...live, 3: delta });
      await state(test + '5: the disconnected commentator holds seat one while DELTA waits',
        (v) => v.roleSlots.some((s) => s.seat === 1 && s.label === 'CHARLIE' && !s.streamID));
      await seat.locator('.occupant').filter({ hasText: 'reconnecting' }).waitFor();
      await release.click();
      await state(test + '6: releasing the reservation skips the full hold and director-min seats DELTA',
        (v) => v.writer === writer && occupant(v, 'commentator') === 'ddd444' && inSecond(v)
          && v.roleReconnectSeconds === 60 && v.directory[2].broadcastRole === '-', 1600);
      await owner.close();
    } else {
      await release.click();
      await state(test + '5: releasing the last eligible guest opens the seat without removing it',
        (v) => v.roleSlots.some((s) => s.seat === 1 && !s.label && !s.streamID) && inSecond(v) && v.directory[2].broadcastRole === '-');
      const n = await source.evaluate(() => Number(document.getElementById('n').textContent));
      await source.waitForFunction((prev) => Number(document.getElementById('n').textContent) > prev, n);
      check(test + '6: a new poll leaves both released guests off air and the open seat disables release',
        !occupant((await api.state()).vdo, 'commentator') && await release.isDisabled());
      await alphaRow.locator('.dir-toggle').click();
      await alphaRow.locator('.dir-broadcast-role').selectOption('');
      await state(test + '7: choosing Use saved role brings ALPHA back without clearing CHARLIE’s override',
        (v) => saved(v) && inSecond(v) && v.directory[2].broadcastRole === '-');
    }
    await panel.close();
  }
  check('R25c: no browser errors during release', !errors.length, errors.join(' / '));

  console.log('\n[R26] Explicit Discord fallback for a vacant role seat');
  errors.length = 0;
  const discordUserId = '200000000000000002';
  const avatarUrl = 'https://cdn.discordapp.com/avatars/' + discordUserId + '/caster.png';
  const seat = { role: 'commentator', seat: 1, label: '', streamID: '' };
  const config = {
    ...seed, enabled: false, room: '', roleSlots: [seat],
    slots: [seed.slots[0], slot(2, { mode: 'discord', discordUserId }), slot(3), slot(4)],
    directory: [...seed.directory, { discordUserId, displayName: 'Voice Caster' }],
  };
  const pushConfig = () => prod.doAction('VDO Push', { payload: JSON.stringify(config) });
  const voice = (speaking) => ({
    channelId: '222', connected: true, hostInChannel: true, settings: { neonBlink: true },
    users: { [discordUserId]: { username: 'voice', speaking, avatarUrl, mute: false, deaf: false } },
  });
  const pushVoice = (feed) => prod.doAction('Discord Voice Push', { payload: JSON.stringify(feed) });
  pushConfig();
  pushVoice(voice(true));
  await state('R26a: seeded a voice-only show', (v) => !v.enabled && v.slots[1].discordUserId === discordUserId);
  const [guest, standalone] = await Promise.all(paths.map(async (path) => {
    const p = await makePage();
    // Decode a distinct image offline so the default embed avatar cannot satisfy the test.
    await p.route(avatarUrl, (r) => r.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16"/></svg>' }));
    await p.goto(api.base + '/overlay/' + path + '.html?role=commentator&seat=1&discordSlot=2&sbport=' + ws);
    return p;
  }));
  const expectPlates = (name) => Promise.all([guest, standalone].map((p) => p.waitForFunction((expected) => {
    const plate = document.querySelector('.np-plate');
    return plate && (expected ? !plate.hidden && plate.querySelector('.np-name')?.textContent === expected : plate.hidden);
  }, name)));
  const expectAvatar = async () => {
    await guest.waitForFunction((url) => {
      const img = document.querySelector('#dpfp:not([hidden]) img');
      return img?.src === url && img.naturalWidth > 0 && document.querySelector('#frame').src === 'about:blank';
    }, avatarUrl);
    await expectPlates('Voice Caster');
  };
  const expectAbsent = async () => {
    await expectPlates('');
    await guest.waitForFunction(() => document.querySelector('#dpfp[hidden]:not(.speaking)') &&
      document.querySelector('#frame').src === 'about:blank');
  };
  await expectAvatar();
  await guest.locator('#dpfp.speaking').waitFor();
  pushVoice(voice(false));
  await guest.locator('#dpfp:not(.speaking)').waitFor();
  check('R26b: with VDO off, the selected avatar, speaking glow and both directory plates follow Discord slot 2', true);

  // Another participant remains in the call. Only the selected ID should keep the seat visible.
  pushVoice({ ...voice(false), users: { '200000000000000003': {
    username: 'other', speaking: true, avatarUrl: '', mute: false, deaf: false,
  } } });
  await expectAbsent();
  pushVoice(voice(true));
  await expectAvatar();
  check('R26b2: voice departure and rejoin hide and restore the avatar and both nameplates without a slot edit', true);

  await api.broadcast({ type: 'discord:voice:update', discordVoice: { ...voice(true), hb: 1000 }, age: 2200 });
  await expectAbsent();
  pushVoice(voice(false));
  await expectAvatar();
  check('R26b3: heartbeat expiry hides the avatar and both plates until a fresh voice update', true);

  Object.assign(config, { enabled: true, room: 'roles' });
  Object.assign(seat, { label: 'CHARLIE', streamID: 'ccc333' });
  pushConfig();
  await expectPlates('Charlie Prime');
  await guest.locator('#frame[src*="view=ccc333"]').waitFor();
  check('R26c: a live role camera replaces the avatar and both plates', await guest.locator('#dpfp').isHidden());
  seat.streamID = '';
  pushConfig();
  await expectPlates('');
  check('R26d: a reconnect reservation keeps the camera and avatar blank',
    await guest.locator('#dpfp').isHidden() && await guest.locator('#frame').getAttribute('src') === 'about:blank');
  seat.label = '';
  pushConfig();
  await expectAvatar();
  check('R26e: a vacancy restores the selected Discord avatar and both plates without a new voice event', true);
  await Promise.all([guest.close(), standalone.close()]);
  check('R26f: no browser errors during Discord handoff', !errors.length, errors.join(' / '));
}
