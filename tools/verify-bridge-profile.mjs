// Two fake Streamer.bot instances on one address. These tests use disposable
// directories and no Discord bot token. Even a previous build sees only the fixtures.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { bridgeOptions } from '../sidecar/bridge-profile.mjs';
import { installed, prepare, reserve } from '../sidecar/bridge-install.mjs';

const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await delay(40); }
  return !!fn();
};
const host = '127.0.0.1';
const freePort = async () => {
  const s = tcpServer();
  s.listen(0, host); await once(s, 'listening');
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
};
const voice = (command, value = '') => ({ event: { source: 'General', type: 'Custom' },
  data: { type: 'discord:voice:command', command, value } });
const favorite = (name) => voice('favorite-add', JSON.stringify({ name, serverId: '900', channelId: '919' }));
const greeting = (name, auth) => ({ request: 'Hello', info: { source: 'mock', name },
  authentication: auth ? { salt: 'salt', challenge: 'sample' } : undefined });

export async function verifyBridgeProfile(check) {
  const root = await mkdtemp(join(tmpdir(), 'greenroom-profile-'));
  const listener = createServer();
  const peers = [new WebSocketServer({ noServer: true }), new WebSocketServer({ noServer: true })];
  const children = [], pushes = [], connections = [];
  let mode = 'ready', active = 0;
  listener.on('upgrade', (req, socket, head) => {
    const peer = peers[active];
    peer.handleUpgrade(req, socket, head, (ws) => peer.emit('connection', ws));
  });
  listener.listen(0, host); await once(listener, 'listening');
  const url = 'ws://' + host + ':' + listener.address().port + '/';
  const guard = await freePort();
  const config = (dir) => join(dir, 'discord-voice-config.json');
  const tokens = (dir) => join(dir, 'discord-tokens.json');
  const dirA = join(root, 'Studio A'), dirB = join(root, 'Studio B');
  const send = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const writeProfile = async (dir, instance, port = guard) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'bridge-profile.json'), JSON.stringify({ instance, sbWsUrl: url, guardPort: port }));
    await writeFile(config(dir), JSON.stringify({ favorites: [{ id: 'f', name: 'private-' + instance,
      serverId: '900', channelId: '910' }], settings: {} }));
    await writeFile(tokens(dir), JSON.stringify({ sbPassword: 'fixture-' + instance }));
  };
  const start = (dir, version, extra = {}) => {
    const env = {};
    for (const key of ['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const p = spawn(process.execPath, ['sidecar/discord-bridge.mjs', '--profile-dir=' + dir], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...env, SB_WS_URL: url, GREENROOM_BRIDGE_VERSION: version, GREENROOM_GUARD_PORT: String(guard),
        DISCORD_BRIDGE_CONFIG: config(dir), DISCORD_BRIDGE_TOKENS: tokens(dir),
        GREENROOM_TEST_HOOKS: '1', GREENROOM_LOOSE_IDS: '1', GREENROOM_ALLOW_MOCK: '1',
        GREENROOM_TIMING: JSON.stringify({ sbHelloMs: 500, sbAuthAckMs: 500, sbSubscribeMs: 500, sbRetryMs: 100, sbRefusalMs: 100 }),
        ...extra,
      },
    });
    const child = { p, out: '', ended: once(p, 'exit') };
    for (const stream of [p.stdout, p.stderr]) stream.on('data', (b) => { child.out += b; });
    children.push(child);
    return child;
  };
  for (const [index, peer] of peers.entries()) peer.on('connection', (ws) => {
    const phase = mode;
    const name = index ? 'Studio B' : phase === 'case' ? 'studio a' : phase === 'unnamed' ? '' : 'Studio A';
    const entry = { ws, phase, index, calls: [], frames: [] };
    connections.push(entry);
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      entry.calls.push(m.request);
      if (m.request === 'Authenticate' && phase === 'auth-timeout') return;
      if (m.request === 'Subscribe' && ['subscribe-timeout', 'refuse', 'missing-status'].includes(phase)) {
        send(ws, favorite('pre-ack'));
        if (phase === 'subscribe-timeout') return;
        send(ws, { id: m.id, status: phase === 'refuse' ? 'error' : undefined });
        return;
      }
      send(ws, { id: m.id, status: 'ok' });
      if (m.request === 'Subscribe') entry.sub = m.id;
      if (m.request === 'DoAction') {
        const value = JSON.parse(m.args.payload);
        pushes.push({ phase, index, value });
        entry.frames.push(value);
      }
    });
    if (phase === 'outage') {
      mode = 'last-attempt';
      ws.close();
      return;
    }
    if (phase !== 'silent') send(ws, greeting(name, phase === 'auth-timeout' || index === 1));
    if (index || phase === 'silent') send(ws, favorite('early'));
  });
  const next = async (phase, index = 0) => {
    mode = phase; active = index;
    const n = connections.length;
    connections.at(-1)?.ws.terminate();
    await until(() => connections.length > n, 4500);
    return connections[n];
  };
  try {
    await writeProfile(dirA, 'Studio A'); await writeProfile(dirB, 'Studio B');
    const bound = bridgeOptions(['--profile-dir=' + dirA], {
      DISCORD_BRIDGE_CONFIG: config(dirB), DISCORD_BRIDGE_TOKENS: tokens(dirB),
      GREENROOM_INSTANCE: 'Studio B', SB_WS_URL: 'ws://127.0.0.1:1/', GREENROOM_GUARD_PORT: '1', GREENROOM_EXIT_ON_SB_CLOSE: '1',
    });
    check('GRN-246: manifest binds paths, URL, name, exit policy and guard despite inherited settings',
      bound.config === config(dirA) && bound.tokens === tokens(dirA) && bound.instance === 'Studio A' &&
      bound.guardPort === guard && bound.sbWsUrl === url && bound.exitOnSbClose === undefined);
    const refuses = (args, env) => { try { bridgeOptions(args, env); return false; } catch { return true; } };
    const env = { DISCORD_BRIDGE_CONFIG: config(dirA), DISCORD_BRIDGE_TOKENS: tokens(dirA),
      GREENROOM_INSTANCE: 'Studio A', GREENROOM_GUARD_PORT: String(guard), SB_WS_URL: url };
    check('GRN-246: incomplete, ambiguous or invalid profile overrides are refused',
      refuses(['--profile-dir=' + dirA, '--guard-port=1'], env) && refuses([], { ...env, GREENROOM_INSTANCE: ' ' }) &&
      refuses([], { ...env, DISCORD_BRIDGE_TOKENS: '' }) && refuses([], { ...env, DISCORD_BRIDGE_TOKENS: config(dirA) }) &&
      refuses([], { ...env, SB_WS_URL: 'ws://user:secret@localhost/' }) && refuses(['--guard-port=0'], env));
    const original = await readFile(config(dirA), 'utf8');
    const first = start(dirA, '1.0.10');
    await until(() => pushes.length || first.p.exitCode !== null, 8500);
    check('GRN-246: a named profile sends its own initial state', pushes.length === 1 &&
      pushes[0].value.favorites[0]?.name === 'private-Studio A' && pushes[0].value.hb === 5000);
    const wrong = await next('wrong', 1);
    await delay(850);
    check('GRN-246: a different bot on the same port gets no credentials, actions or state',
      !!wrong && !wrong.calls.length && connections.filter((e) => e.index).every((e) => !e.calls.length));
    for (const phase of ['case', 'unnamed', 'silent', 'auth-timeout', 'subscribe-timeout', 'refuse', 'missing-status']) {
      const current = await next(phase);
      const closed = current && await until(() => current.ws.readyState === 3, 1600);
      check('GRN-246: ' + phase + ' closes before state or commands', closed && !current.frames.length &&
        (['case', 'unnamed', 'silent'].includes(phase) ? !current.calls.length :
          current.calls.join() === (phase === 'auth-timeout' ? 'Authenticate' : 'Subscribe')) &&
        !first.out.includes('pre-ack') && !first.out.includes('early'));
    }
    const back = await next('recovered');
    await until(() => back?.frames.length >= 2, 7000);
    await delay(250);
    check('GRN-246: the intended peer recovers one subscription and heartbeat stream',
      back?.frames.length === 2 && back.calls.filter((r) => r === 'Subscribe').length === 1 &&
      back.frames.every((v) => v.favorites.length === 1 && v.hb === 5000) && await readFile(config(dirA), 'utf8') === original);
    if (back) {
      send(back.ws, greeting('Studio B')); send(back.ws, favorite('switched'));
      check('GRN-246: a changed Hello retires an established socket', await until(() => back.ws.readyState === 3, 1500) &&
        !first.out.includes('switched'));
    }
    const returned = await next('returned');
    await until(() => returned?.frames.length);
    if (returned) {
      send(returned.ws, { id: returned.sub, status: 'error' }); send(returned.ws, favorite('denied'));
      check('GRN-246: late subscription denial revokes commands and delivery',
        await until(() => returned.ws.readyState === 3, 1500) && !first.out.includes('denied'));
    }
    const last = await next('final');
    await until(() => last?.frames.length);
    const savedB = await readFile(config(dirB), 'utf8');
    const other = start(dirB, '9.0.0');
    await until(() => other.p.exitCode !== null || first.p.exitCode !== null, 6000);
    check('GRN-246: a newer competing profile cannot close the first bridge or edit either file',
      other.p.exitCode === 1 && first.p.exitCode === null && await readFile(config(dirB), 'utf8') === savedB &&
      await readFile(config(dirA), 'utf8') === original && !pushes.some((p) => p.value.favorites[0]?.name === 'private-Studio B'));
    const duplicate = start(dirA, '1.0.10');
    await until(() => duplicate.p.exitCode !== null);
    check('GRN-246: a second launch of this profile exits cleanly', duplicate.p.exitCode === 0 && first.p.exitCode === null);
    if (last) send(last.ws, voice('quit'));
    await until(() => first.p.exitCode !== null);
    // First retry at 750 ms fails. A final retry at 1200 ms returns,
    // followed immediately by a second loss and a stream of wrong Hellos.
    await writeFile(join(dirA, 'bridge-profile.json'), JSON.stringify({
      instance: 'Studio A', guardPort: guard, sbWsUrl: url, exitOnSbClose: true,
    }));
    mode = 'initial';
    const flap = start(dirA, '1.0.10', { GREENROOM_SB_EXIT_GRACE_MS: '1200' });
    await until(() => pushes.some((p) => p.phase === 'initial'));
    mode = 'outage'; connections.at(-1)?.ws.terminate();
    const finalReturn = await until(() => pushes.some((p) => p.phase === 'last-attempt'), 3600);
    const lostAt = Date.now();
    mode = 'other'; active = 1; connections.at(-1)?.ws.terminate();
    const exited = await until(() => flap.p.exitCode !== null, 5100);
    check('Review 14: recovery on the final retry cancels its timeout and the next loss has a full grace period',
      finalReturn && exited && flap.p.exitCode === 0 && Date.now() - lostAt >= 2100 &&
      (flap.out.match(/will leave voice and exit/g) || []).length === 2 && !pushes.some((p) => p.phase === 'other'));
    const missing = join(root, 'missing');
    await mkdir(missing);
    const bad = start(missing, '1.0.10');
    await until(() => bad.p.exitCode !== null, 3000);
    check('GRN-246: a missing profile refuses startup before seeding a file',
      bad.p.exitCode === 1 && await readFile(config(missing), 'utf8').then(() => false, () => true));
    await verifyInstall(check, root, guard);
    check('GRN-246: connection secrets stay out of the logs and pushes', children.every((c) => !c.out.includes('fixture-')) &&
      !JSON.stringify(pushes).includes('fixture-'));
  } finally {
    for (const { p } of children) if (p.exitCode === null && !p.signalCode) p.kill();
    await Promise.all(children.map((c) => c.ended));
    for (const peer of peers) { for (const ws of peer.clients) ws.terminate(); peer.close(); }
    await new Promise((r) => listener.close(r));
    await rm(root, { recursive: true, force: true });
  }
}

async function verifyInstall(check, parent, port) {
  const root = join(parent, 'Example (test)');
  const mods = join(root, 'node_modules');
  const marker = join(mods, '.greenroom-package-lock.json');
  const dep = { version: '2.0.0', integrity: 'fixture' };
  const lock = (version) => ({ version, lockfileVersion: 3,
    packages: { '': { version, dependencies: { dep: '^2' } }, 'node_modules/dep': dep } });
  await mkdir(join(mods, 'dep'), { recursive: true });
  await writeFile(join(mods, 'dep/package.json'), JSON.stringify(dep));
  await writeFile(join(root, 'package-lock.json'), JSON.stringify(lock('1.0.2')));
  await writeFile(join(mods, '.package-lock.json'), JSON.stringify({
    lockfileVersion: 3, packages: { 'node_modules/dep': dep },
  }));
  const manual = installed(root);
  await writeFile(marker, JSON.stringify(lock('1.0.1')));
  const holder = await reserve(port);
  const changed = lock('1.0.2');
  let installs = 0;
  try {
    await prepare(root, port, () => { installs++; });
    check('C44/62: a manual install and a release-only bump need no reinstall under a running bridge',
      manual && installed(root) && installs === 0);
    changed.packages['node_modules/dep'] = { ...dep, version: '2.0.1' };
    await writeFile(marker, JSON.stringify(changed));
    const blocked = await prepare(root, port, () => { installs++; }).then(() => false, () => true);
    check('C43: any busy port protects an outdated installation from npm ci', blocked && installs === 0);
  } finally { if (holder) await new Promise((r) => holder.close(r)); }
  let held = false;
  const failed = await prepare(root, port, async () => {
    const second = await reserve(port);
    held = !second;
    second?.close();
    throw new Error('simulated npm failure');
  }).then(() => false, () => true);
  const unchanged = await readFile(marker, 'utf8') === JSON.stringify(changed);
  await prepare(root, port, () => { installs++; });
  check('GRN-190: guard is held during install, a failure preserves the receipt and success replaces it',
    failed && held && unchanged && installed(root) && installs === 1);
}
