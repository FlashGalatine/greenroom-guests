// Independent models for delivery, broadcast, persisted state and confirmation.
// The endpoint and the token path always belong to this fixture.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

// Exercise the same reader as the guest source and Interview, independently
// of the implementation of the backup format.
const viewer = { window: {} };
runInNewContext(await readFile(new URL('../overlay/nameplate-shared.js', import.meta.url), 'utf8'), viewer);
const { validVdo } = viewer.window.GRNameplate;
const hash = (s) => createHash('sha256').update(s).digest('base64');
const config = (room) => ({
  schemaVersion: 3, room, password: 'fixture-room-key', rev: 106, writer: 'dock',
  directory: [{ displayName: 'One', vdoLabel: 'one', broadcastRole: 'host' }],
  roleSlots: [{ role: 'host', seat: 1, label: 'one', streamID: 'expired' }],
  slots: [{ slot: 1, label: 'one', streamID: 'expired' }], roleSession: 'temp',
});
const original = JSON.stringify(config('prior'));
const source = { ...config('new'), alwaysOnDirector: 'director-min' };
const legacy = { kind: 'greenroom-vdo-backup', vdoninja: source };
const file = { ...legacy, formatVersion: 2, instance: 'Studio A' };
const frame = (vdoninjaJson) => ({ type: 'vdoninja:update', vdoninjaJson });
const tag = (s) => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);

export async function verifyRecovery({ runNode, check }) {
  console.log('\n[13] Stored restores and deliberate migrations');
  const root = await mkdtemp(join(tmpdir(), 'greenroom-recovery-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port + '/';
  const put = (name, data) => writeFile(join(root, name), JSON.stringify(data));
  let current;
  server.on('connection', (ws) => {
    const t = current;
    const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
    const emit = (data) => send({ event: { source: 'General', type: 'Custom' }, data });
    const hello = (name) => send({ request: 'Hello', info: { name, source: 'mock' },
      authentication: t.challenge ? { challenge: 'hello', salt: 'salt' } : undefined });
    if (!t.silent) hello(t.peer);
    ws.on('message', (data) => {
      const req = JSON.parse(data);
      t.requests.push(req);
      const ack = (status = 'ok') => send({ id: req.id, status });
      if (req.request !== 'DoAction') { ack(t.refuse ? 'error' : 'ok'); return; }
      const args = req.args || {};
      if (req.action.name === 'VDO Sync') {
        ack();
        if (t.switch) { hello('Other'); return; }
        if (t.closeRead) { ws.close(); return; }
        if (!args.backupReadId || t.old) { emit(frame(t.store)); return; }
        t.read = args.backupReadId;
        // A second profile can finish saving to the same path while we wait.
        if (t.otherSave) writeFileSync(join(root, 'shared.json'), t.otherSave, { flag: 'wx' });
        const result = t.store === '' ? 'empty' : t.store === 'corrupt' ? 'invalid' : 'state';
        const reply = { type: 'vdo:backup:read', backupReadId: t.read, result, stateHash: hash(t.store),
          vdoninjaJson: result === 'state' ? t.store : undefined };
        // Not every VDO frame in the subscription belongs to our request.
        emit({ ...reply, backupReadId: 'a'.repeat(32), vdoninjaJson: '{}', stateHash: hash('{}') });
        emit(frame(JSON.stringify(config('unrelated'))));
        emit(t.badRead ? { ...reply, stateHash: hash('other') } : reply);
        return;
      }
      if (req.action.name !== 'VDO Push') { ack('error'); return; }
      t.writes++;
      const payload = args.restorePayload || args.payload;
      t.input = payload && JSON.parse(payload);
      const receipt = (result, extra) => emit({ type: 'vdo:backup:result', restoreId: args.restoreId,
        result, stateHash: hash(payload || ''), ...extra });
      if (!t.ackLast) ack();
      if (t.change) t.store = JSON.stringify(config('raced'));
      if (args.expectedHash && args.expectedHash !== hash(t.store)) { receipt('changed'); return; }
      t.bound = tag(args.restoreId) && tag(t.read) && args.restoreId !== t.read &&
        args.expectedHash === hash(t.store) && !('payload' in args);
      if (t.late) {
        emit(frame(payload)); // A premature echo from an older action is not proof.
        setTimeout(() => {
          emit({ type: 'vdo:error', message: 'store failed after broadcast' });
          receipt('failed');
        }, 100);
        return;
      }
      t.store = payload;
      if (!t.lostEcho && !t.notifyFailed) emit(frame(payload));
      if (t.noise) {
        emit({ type: 'vdo:error', message: 'another action' });
        receipt('failed', { restoreId: 'b'.repeat(32) });
        emit(frame(original));
      }
      if (t.director && t.input?.slots?.[0]) {
        const v = JSON.parse(payload);
        v.rev++; v.writer = 'director'; v.slots[0].streamID = 'live';
        t.store = JSON.stringify(v);
        emit(frame(t.store));
      }
      if (t.drop) { receipt('stored', { restoreId: 'c'.repeat(32) }); return; }
      if (t.close) { ws.close(); return; }
      receipt('stored', t.badHash ? { stateHash: hash('other') } : t.notifyFailed ? { notified: false } : {});
      if (t.ackLast) ack(t.ackLast);
    });
  });

  const run = async (args, options = {}) => {
    const t = current = { peer: 'Studio A', store: original, requests: [], writes: 0, ...options };
    const copies = async () => (await readdir(root)).filter((f) => f.startsWith('pre-restore-'));
    const old = new Set(await copies());
    const r = await runNode(['backup.mjs', ...args], {
      SB_WS_URL: url, GREENROOM_BACKUP_DIR: t.badDir ? join(root, 'source.json') : root,
      DISCORD_BRIDGE_TOKENS: join(root, 'no-tokens.json'), INIT_CWD: root,
      GREENROOM_SB_PASSWORD: 'fixture-socket-key',
    });
    const paths = (await copies()).filter((p) => !old.has(p));
    let recovery;
    if (paths.length === 1) recovery = JSON.parse(await readFile(join(root, paths[0]), 'utf8'));
    return { ...r, ...t, paths, recovery };
  };
  const quiet = (r) => r.code !== 0 && !r.writes && !r.paths.length;
  const noLeak = (r) => !/fixture-(room|socket)-key/.test(r.out);
  const restore = ['restore', 'source.json', '--yes'];
  const migrate = ['migrate', 'source.json', '--from', 'Studio A', '--to', 'Studio B'];
  const older = ['import-legacy', 'old.json', '--to', 'Studio B'];
  const b = { peer: 'Studio B' };
  const prior = (r) => r.recovery?.instance === r.peer && r.recovery.formatVersion === 2 &&
    r.recovery.vdoninja?.room === 'prior' && r.recovery.vdoninja.password === 'fixture-room-key' &&
    !r.recovery.vdoninja.roleSession && r.recovery.vdoninja.directory?.[0]?.displayName === 'One' &&
    !r.recovery.vdoninja.directory[0].broadcastRole && validVdo(r.recovery.vdoninja);
  const applied = (r) => r.code === 0 && r.bound && r.writes === 1 && r.input?.room === 'new' &&
    r.input.password === 'fixture-room-key' && r.input.directory?.[0]?.displayName === 'One' &&
    !r.input.directory[0].broadcastRole && r.input.slots?.[0]?.streamID === '' &&
    r.input.roleSlots?.[0]?.streamID === '' && !r.input.roleSession &&
    r.input.alwaysOnDirector === 'director-min' && validVdo(r.input) && prior(r) && noLeak(r);

  try {
    await put('source.json', file);
    for (const [field, patch] of [
      ['enabled', { enabled: 'false' }], ['password', { password: null }], ['viewFlags', { viewFlags: {} }],
      ['slots[0].slot', { slots: [{ slot: 5 }] }], ['slots[0].mode', { slots: [{ slot: 1, mode: 1 }] }],
      ['slots[0].label', { slots: [{ slot: 1, label: 1 }] }], ['slots[0].streamID', { slots: [{ slot: 1, streamID: {} }] }],
      ['slots[1].slot', { slots: [{ slot: 1 }, { slot: '1' }] }],
      ['roleSlots[0].seat', { roleSlots: [{ role: 'host', seat: 0 }] }],
      ['directory[0].socials', { directory: [{ socials: [{ platform: 4 }] }] }],
    ]) {
      await put('bad.json', { ...file, vdoninja: { ...source, ...patch } });
      const bad = await run(['restore', 'bad.json', '--yes']);
      check('GRN-244: reject unreadable ' + field + ' before contacting the destination',
        quiet(bad) && !bad.requests.length && noLeak(bad) && bad.out.includes(field));
    }
    const missing = { ...source, slots: [{ label: 'missing number' }] };
    await put('bad.json', { ...file, vdoninja: missing });
    await put('legacy-bad.json', { ...legacy, vdoninja: missing });
    for (const [cmd, args] of [['migrate', ['bad.json', '--from', 'Studio A']], ['import-legacy', ['legacy-bad.json']]]) {
      const bad = await run([cmd, ...args, '--to', 'Studio B', '--yes'], b);
      check('GRN-245: reject a missing slot number on ' + cmd,
        quiet(bad) && !bad.requests.length && noLeak(bad) && bad.out.includes('slots[0].slot'));
    }
    await put('old.json', legacy);
    await put('no-slots.json', { ...file, vdoninja: { ...source, slots: undefined } });
    await put('raw.json', source);
    await put('future.json', { ...file, formatVersion: 3 });
    await put('missing.json', { ...file, instance: undefined });
    await put('blank.json', { ...file, instance: ' ' });
    const saved = await run(['save', 'saved.json']);
    const exported = saved.code === 0 && JSON.parse(await readFile(join(root, 'saved.json'), 'utf8'));
    check('GRN-245: save records the exact named peer, no connection credentials or endpoint, and the requested store',
      exported?.formatVersion === 2 && exported.instance === 'Studio A' && exported.vdoninja?.room === 'prior' &&
      exported.vdoninja.password === 'fixture-room-key' && tag(saved.read) && noLeak(saved) && !/fixture-socket-key|127\.0\.0\.1/.test(JSON.stringify(exported)));

    const otherSave = JSON.stringify({ ...file, instance: 'Studio B' });
    const collision = await run(['save', 'shared.json'], { otherSave });
    check('GRN-245: a local file created during Sync survives a competing save without --force',
      collision.code !== 0 && tag(collision.read) && (await readFile(join(root, 'shared.json'), 'utf8')) === otherSave &&
      !(await readdir(root)).some((name) => name.startsWith('shared.json.tmp-')));

    for (const [label, args, settings] of [
      ['missing slots', ['restore', 'no-slots.json', '--yes']],
      ['pinned source mismatch', [...restore, '--instance', 'Studio B']],
      ['wrong peer before authentication', restore, { ...b, challenge: true }],
      ['wrong peer even with force', [...restore, '--force'], b],
      ['wrong pinned save', ['save', 'wrong.json', '--instance', 'Studio B'], { challenge: true }],
      ['different case', restore, { peer: 'studio a' }],
      ['no name', restore, { peer: '' }], ['no greeting', restore, { silent: true }],
      ['unnamed save', ['save', 'unnamed.json'], { peer: ' ' }],
      ['owner missing from a versioned envelope', ['restore', 'missing.json', '--yes']],
      ['old backup through restore', ['restore', 'old.json', '--yes']],
      ['raw through restore', ['restore', 'raw.json', '--yes', '--force']],
      ['unknown format', ['restore', 'future.json', '--yes']],
      ['missing from', ['migrate', 'source.json', '--to', 'Studio B', '--yes'], b],
      ['wrong from', ['migrate', 'source.json', '--from', 'Other', '--to', 'Studio B', '--yes'], b],
      ['missing to', ['migrate', 'source.json', '--from', 'Studio A', '--yes'], b],
      ['same owner', ['migrate', 'source.json', '--from', 'Studio A', '--to', 'Studio A', '--yes']],
      ['wrong destination', [...migrate, '--yes'], { challenge: true }],
      ['repeated destination', [...migrate, '--to', 'Other', '--yes'], b],
      ['waiver on a legacy import', [...older, '--without-recovery', '--yes'], b],
      ['waiver on migration', [...migrate, '--without-recovery', '--yes'], b],
      ['force on migration', [...migrate, '--force', '--yes'], b],
      ['raw migration', [...migrate, '--raw', '--yes'], b],
      ['tagged file through legacy', ['import-legacy', 'source.json', '--to', 'Studio B', '--yes'], b],
      ['broken identity through legacy', ['import-legacy', 'blank.json', '--to', 'Studio B', '--yes'], b],
      ['a raw flag on an envelope', [...older, '--raw', '--yes'], b],
      ['legacy without target', ['import-legacy', 'old.json', '--yes'], b],
    ]) {
      const test = await run(args, settings);
      check('GRN-245: reject ' + label + ' before sending anything', quiet(test) && !test.requests.length && noLeak(test));
    }
    for (const [label, args, settings] of [
      ['profile change mid-read', restore, { switch: true }],
      ['subscription refused', restore, { refuse: true }],
      ['closed connection', restore, { closeRead: true }],
      ['uncorrelated old action', restore, { old: true }],
      ['digest mismatch', restore, { badRead: true }],
      ['waiver on valid state', [...restore, '--without-recovery']],
      ['waiver on empty state', [...restore, '--without-recovery'], { store: '' }],
      ['no recovery directory', [...migrate, '--yes'], { ...b, badDir: true }],
      ['empty transfer target', [...migrate, '--yes'], { ...b, store: '' }],
      ['invalid transfer target', [...migrate, '--yes'], { ...b, store: 'corrupt' }],
      ['unreadable legacy target', [...older, '--yes'], { ...b, store: 'corrupt' }],
      ['incomplete destination', [...migrate, '--yes'], { ...b, store: '{}' }],
      ['newer destination', [...migrate, '--yes'], { ...b, store: JSON.stringify({ ...source, schemaVersion: 4 }) }],
    ]) {
      const test = await run(args, settings);
      check('GRN-245: stop before writing on ' + label, quiet(test) && noLeak(test));
    }
    for (const [label, args] of [['migration', migrate], ['legacy import', older]]) {
      const dry = await run(args, b);
      check('GRN-245: ' + label + ' preview identifies the destination and director change without writing',
        dry.code === 2 && quiet(dry) && /Studio B/.test(dry.out) && /director-min/.test(dry.out) &&
        /--yes/.test(dry.out) && (label !== 'migration' || /Studio A/.test(dry.out)));
      const ok = await run([...args, '--yes'], b);
      check('GRN-245: confirmed ' + label + ' requires the prior destination copy and scrubs transient assignments', applied(ok));
      const back = ok.recovery && await run(['restore', ok.paths[0], '--yes'], { ...b, store: ok.store });
      check('GRN-245: the ' + label + ' recovery copy restores on its own profile',
        back?.code === 0 && back.input?.room === 'prior' && back.input.password === 'fixture-room-key');
    }
    const raw = await run(['import-legacy', 'raw.json', '--raw', '--to', 'Studio B', '--yes'], b);
    check('GRN-245: an explicit raw legacy import still saves recovery', applied(raw));
    for (const [label, options] of [
      ['late save failure', { late: true }], ['lost receipt', { drop: true }],
      ['wrong persisted digest', { badHash: true }], ['transport lost after write', { close: true }],
      ['negative action response', { ackLast: 'error' }], ['destination changed after the read', { change: true }],
    ]) {
      const test = await run(restore, options);
      check('GRN-244: ' + label + ' gives exit 2 and keeps the copy, with no automatic retry',
        test.code === 2 && test.writes === 1 && prior(test) && /NOT confirmed restored/.test(test.out) &&
        !/^restored /m.test(test.out) && (!options.late || test.store === original) &&
        (!options.change || JSON.parse(test.store).room === 'raced'));
    }
    for (const [label, options] of [
      ['lost echo', { lostEcho: true }], ['unrelated updates and failures', { noise: true }],
      ['director re-resolution', { director: true, lostEcho: true }], ['receipt before action acknowledgement', { ackLast: 'ok' }],
    ]) {
      const test = await run(restore, options);
      check('GRN-244: proof of storage survives ' + label, applied(test) && (!options.director || JSON.parse(test.store).writer === 'director'));
    }
    const silent = await run(restore, { notifyFailed: true });
    check('GRN-244: a saved restore with failed notification advises Sync without retrying',
      applied(silent) && /VDO Sync/.test(silent.out) && /do not retry/i.test(silent.out));
    const failed = await run(restore, { close: true });
    if (failed.recovery) {
      const recovered = await run(['restore', failed.paths[0], '--yes'], { store: failed.store });
      check('GRN-244: after reconnect the retained copy recovers the original room',
        failed.code === 2 && recovered.code === 0 && recovered.input?.room === 'prior' && validVdo(recovered.input));
    } else check('GRN-244: recovery after disconnect requires the copy', false);
  } finally {
    for (const ws of server.clients) ws.terminate();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
