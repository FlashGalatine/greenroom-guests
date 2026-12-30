// Greenroom config backup — snapshot / restore the Streamer.bot `vdo.state` global
// to a JSON file. That global is the ENTIRE guest-dock config (room, password,
// viewFlags, slots, invite, and the guest **directory** / nameplates) and it
// otherwise lives only inside Streamer.bot's persisted store. This talks the same
// SB WebSocket the control page does (VDO Sync to read, VDO Push to write), so a
// restore persists exactly as an operator edit would.
//
// The Discord bot's favorites/settings are already file-based
// (sidecar/discord-voice-config.json — copy that file to back those up). The live
// voice roster (`discord.state`) is deliberately non-persisted and not snapshotted.
//
// Run node backup.mjs --help for syntax. See the README for same-profile
// restores, deliberate migrations and import of old files. Authentication
// uses GREENROOM_SB_PASSWORD or the sidecar's sbPassword on a verified peer.
// GREENROOM_BACKUP_DIR moves the snapshot folder (the tests use it).

// SECURITY: a snapshot contains your room PASSWORD (and resolved stream IDs).
// backups/ is gitignored — treat the files as secret.

import WebSocket from 'ws';
import './control/directory-core.js';
import './control/role-slots.js';
import './control/role-session.js';
import './control/vdo-rev.js';
import './control/backup-format.js';
import { readFile, mkdir, readdir, stat, rename, rm, open, link, copyFile } from 'node:fs/promises';
import { readFileSync, existsSync, constants } from 'node:fs';
import { resolve, dirname, isAbsolute, basename } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BACKUP_DIR = process.env.GREENROOM_BACKUP_DIR ? resolve(process.env.GREENROOM_BACKUP_DIR) : resolve(__dirname, 'backups');
const CONNECT_MS = 6000; // give up if SB isn't listening
const REPLY_MS = 5000;   // wait for both the action ack and its correlated result
const DEFAULT_VIEWFLAGS = '&solo&hidescreenshare&rounded=0&tallyoff&fadein&codec=h264&cleanish'; // the control page's default view flags
const SUPPORTED_SCHEMA = GRRev.SCHEMA_VERSION;

function die(msg, code = 1) { console.error('backup: ' + msg); process.exit(code); }
const USAGE = `usage:
  node backup.mjs [save [file]] [--instance NAME] [--force]
  node backup.mjs list
  node backup.mjs restore FILE [--instance NAME] [--without-recovery] [--yes]
  node backup.mjs migrate FILE --from SOURCE --to DESTINATION [--yes]
  node backup.mjs import-legacy FILE --to DESTINATION [--raw] [--yes]

  Use --url ws://host:port/ to select the endpoint. With npm put flags after --.
  The exact Hello name must match the backup or the named destination.
  Preview first. Only --yes authorizes a write to Streamer.bot.
  --force overwrites a local save file only. --without-recovery is limited
  to a same-profile restore over a confirmed invalid JSON store.
  Migration and legacy import both require a readable destination backup.
  --raw accepts a bare vdo.state only with import-legacy.`;
function usageDie(msg) { die(msg + '\n' + USAGE, 2); }

const options = new Map();
const positional = [];
const valued = new Set(['--url', '--instance', '--from', '--to']);
const allowed = {
  save: ['--url', '--instance', '--force'],
  list: [],
  restore: ['--url', '--instance', '--yes', '--without-recovery'],
  migrate: ['--url', '--from', '--to', '--yes'],
  'import-legacy': ['--url', '--to', '--raw', '--yes'],
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (['--help', '-h', 'help'].includes(a)) { console.log(USAGE); process.exit(0); }
  if (!a.startsWith('-')) { positional.push(a); continue; }
  const eq = a.indexOf('=');
  const key = eq === -1 ? a : a.slice(0, eq);
  if (options.has(key)) usageDie('Repeated option ' + key);
  if (valued.has(key)) {
    const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (!GRBackup.named(value) || (eq === -1 && value.startsWith('-'))) usageDie(key + ' needs a value.');
    options.set(key, value);
  } else {
    if (eq !== -1) usageDie('Unexpected value for ' + key);
    options.set(key, true);
  }
}
const cmd = positional.shift() ?? 'save';
if (cmd !== 'list' && process.env.npm_config_url !== undefined) {
  usageDie('npm swallowed --url. Put flags after --, for example npm run backup -- --url ws://127.0.0.1:8080/');
}
if (!Object.hasOwn(allowed, cmd)) usageDie('Choose a command first. File names go after the command.');
for (const key of options.keys()) if (!allowed[cmd].includes(key)) usageDie(key + ' is not valid for ' + cmd + '.');
if (cmd === 'list' && positional.length) usageDie('list takes no arguments.');
if (cmd === 'save' && positional.length > 1) usageDie('save takes at most one file.');
if (cmd !== 'save' && cmd !== 'list' && positional.length !== 1) usageDie(cmd + ' takes exactly one file.');
if (/^wss?:\/\//i.test(positional[0])) usageDie('Expected a file. Put --url before the endpoint.');
const FROM = options.get('--from'), TO = options.get('--to'), INSTANCE = options.get('--instance');
if (cmd === 'migrate' && (!FROM || !TO || FROM === TO)) usageDie('migrate needs different --from and --to names.');
if (cmd === 'import-legacy' && !TO) usageDie('import-legacy requires --to.');
if (cmd !== 'list' && process.env.npm_config_instance !== undefined) usageDie('npm swallowed --instance. Put flags after --.');
const URL_ARG = options.get('--url') || process.env.SB_WS_URL || `ws://127.0.0.1:${process.env.SB_WS_PORT || 8080}/`;
const YES = options.has('--yes'), FORCE = options.has('--force');

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────
function tsName() {
  // Local time, filesystem-safe, to the millisecond: 2026-07-12T18-40-05-123
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// The vdo.state object inside a `vdoninja:update` frame, or null. Both wire shapes are read:
// the current escaped string field `vdoninjaJson`, and the nested `vdoninja` object an older
// "VDO Push" / "VDO Sync" paste still broadcasts (this tool is run BEFORE the actions are updated).
function stateOf(d) {
  if (!d || d.type !== 'vdoninja:update') return null;
  let v = d.vdoninja;
  if ('vdoninjaJson' in d) {
    if (typeof d.vdoninjaJson !== 'string') return null;
    try { v = JSON.parse(d.vdoninjaJson); } catch { return null; }
  }
  return isPlain(v) ? v : null;
}

// One-line summary of a vdoninja payload for operator feedback.
function summarize(v, directory = v.directory) {
  const slots = Array.isArray(v.slots) ? v.slots.filter((s) => s && (s.label || s.streamID || s.discordUserId)).length : 0;
  const dir = Array.isArray(directory) ? directory.length : 0;
  return `room ${v.room ? `"${v.room}"` : '(unset)'}, ${slots} bound slot(s), ${dir} directory entr${dir === 1 ? 'y' : 'ies'}`;
}

// The Streamer.bot password, if one is configured: GREENROOM_SB_PASSWORD, else sbPassword in the bridge's token file (DISCORD_BRIDGE_TOKENS
// moves that file, as it does for the bridge). Never printed.
function sbPassword() {
  const env = process.env.GREENROOM_SB_PASSWORD;
  if (env) return env;
  try {
    const p = process.env.DISCORD_BRIDGE_TOKENS || resolve(__dirname, 'sidecar', 'discord-tokens.json');
    // The bridge reads this file as UTF-8 (a BOM is stripped) or UTF-16 with a BOM (what PowerShell's > writes): so does this.
    const buf = readFileSync(p);
    let text;
    if (buf[0] === 0xFF && buf[1] === 0xFE) text = buf.subarray(2).toString('utf16le');
    else if (buf[0] === 0xFE && buf[1] === 0xFF) text = Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
    else text = buf.toString('utf8').replace(/^\uFEFF/, '');
    const t = JSON.parse(text);
    return t && typeof t.sbPassword === 'string' ? t.sbPassword : '';
  } catch { return ''; }
}
const b64sha256 = (t) => createHash('sha256').update(t).digest('base64');
// What the Hello said about its sender, in one line.
function describePeer(peer) {
  if (peer.source === 'mock') return 'the Greenroom mock Streamer.bot (not the real one)';
  return `${String(peer.name || 'Streamer.bot').slice(0, 40)}${peer.version ? ' ' + String(peer.version).slice(0, 20) : ''}`;
}

// One named peer, one socket, and at most one action awaiting its own
// acknowledgement and correlated result. Never replay a write on reconnect.
function connect(expected) {
  let target;
  try { target = new URL(URL_ARG); } catch { throw Error('Invalid Streamer.bot WebSocket URL.'); }
  if (!['ws:', 'wss:'].includes(target.protocol)) throw Error('Expected ws:// or wss://.');
  console.log('target: ' + target.origin + '/');
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(target);
    let peer, authId, subId, pending, closed;
    let sequence = 0;
    const timeout = setTimeout(() => stop('Timed out waiting for a named Streamer.bot Hello and subscription.'), CONNECT_MS);
    function stop(message) {
      if (closed) return;
      closed = new Error(message);
      clearTimeout(timeout);
      rejectConn(closed);
      pending?.finish(closed);
      ws.terminate();
    }
    function send(request, args) {
      const id = 'req' + (++sequence);
      ws.send(JSON.stringify({ request, id, ...args }));
      return id;
    }
    function subscribe() {
      subId = send('Subscribe', { events: { general: ['Custom'] } });
    }
    function action(name, args, matches, oldSave = false) {
      return new Promise((res, rej) => {
        if (closed || ws.readyState !== WebSocket.OPEN) return rej(closed || Error('Connection closed.'));
        if (pending) return rej(Error('An earlier action is still pending.'));
        const id = send('DoAction', { action: { name }, args });
        let acknowledged = false, result, fallback, ambiguous = false;
        const timer = setTimeout(() => {
          // Only a pre-upgrade save may use a single untagged old replay.
          // Never use it as a recovery copy or as proof of a write.
          if (acknowledged && fallback && !ambiguous && !result) finish(null, fallback);
          else finish(Error('No confirmed response to ' + name + '. Check the installed Greenroom actions and blocking queue.'));
        }, REPLY_MS);
        function finish(error, data) {
          clearTimeout(timer);
          pending = null;
          if (error) rej(error);
          else res(data);
        }
        pending = {
          finish,
          ack(m) {
            if (m.id !== id) return;
            if (m.status !== 'ok') { finish(Error('Streamer.bot refused the ' + name + ' action.')); return; }
            acknowledged = true;
            if (result) finish(null, result);
          },
          event(d) {
            if (matches(d)) {
              result = d;
              if (acknowledged) finish(null, d);
            } else if (oldSave && ['vdoninja:update', 'vdo:sync:empty', 'vdo:error'].includes(d.type)) {
              if (fallback) ambiguous = true;
              fallback = d;
            }
          },
        };
      });
    }
    ws.on('error', () => stop('Streamer.bot connection failed. Check the endpoint and WebSocket Server.'));
    ws.on('close', () => stop('Streamer.bot closed the connection. Check the instance and password.'));
    ws.on('message', (raw) => {
      if (closed) return;
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!isPlain(m)) return;
      if (m.request === 'Hello') {
        const name = m.info?.name;
        if (!GRBackup.named(name) || (expected !== undefined && name !== expected) || (peer && name !== peer.name)) {
          stop('Missing or mismatched Streamer.bot instance. Verify Hello.info.name and the selected endpoint.');
          return;
        }
        if (peer) return;
        peer = { name, source: m.info.source, version: m.info.version };
        console.log('peer:   ' + describePeer(peer) + ' (instance ' + JSON.stringify(name) + ')');
        const a = m.authentication;
        const pw = a && sbPassword();
        if (pw) {
          if (typeof a.salt !== 'string' || typeof a.challenge !== 'string') {
            stop('Incomplete Streamer.bot authentication challenge.');
            return;
          }
          authId = send('Authenticate', { authentication: b64sha256(b64sha256(pw + a.salt) + a.challenge) });
        } else subscribe();
        return;
      }
      if (!peer) return;
      if (m.id && !m.event) {
        if (m.id === authId) {
          if (m.status !== 'ok') { stop('Streamer.bot refused the password. Check GREENROOM_SB_PASSWORD.'); return; }
          authId = null;
          subscribe();
        } else if (m.id === subId) {
          if (m.status !== 'ok') { stop('Streamer.bot refused the Subscribe. Check GREENROOM_SB_PASSWORD or sbPassword.'); return; }
          clearTimeout(timeout);
          resolveConn({ peer, action, close() { ws.close(); } });
        } else pending?.ack(m);
        return;
      }
      if (m.event?.source !== 'General' || m.event.type !== 'Custom') return;
      let d = m.data;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
      if (isPlain(d)) pending?.event(d);
    });
  });
}

const requestId = () => randomBytes(16).toString('hex');
async function readForBackup(sb, oldSave = false) {
  const id = requestId();
  const d = await sb.action('VDO Sync', { reason: 'backup', backupReadId: id },
    (m) => m.type === 'vdo:backup:read' && m.backupReadId === id, oldSave);
  if (d.type !== 'vdo:backup:read') {
    if (d.type === 'vdo:sync:empty') return { kind: 'empty' };
    if (d.type === 'vdo:error') return { kind: 'error', message: /DateTime/i.test(d.message) ? 'DateTime error' : 'replay failed' };
    const state = stateOf(d);
    const problem = GRBackup.stateProblem(state);
    if (problem) throw Error(problem);
    console.log('  Older VDO Sync. This save used an uncorrelated replay. Verify it after upgrading the actions.');
    return { kind: 'state', state, oldWire: d.vdoninjaJson === undefined };
  }
  const { stateHash, result } = d;
  if (typeof stateHash !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(stateHash)) throw Error('Invalid backup digest.');
  if (result === 'empty' && stateHash === b64sha256('') && !('vdoninjaJson' in d)) return { kind: 'empty', stateHash };
  if (result === 'invalid' && !('vdoninjaJson' in d)) return { kind: 'invalid', stateHash };
  if (result !== 'state' || typeof d.vdoninjaJson !== 'string' || b64sha256(d.vdoninjaJson) !== stateHash) {
    throw Error('Could not verify the saved configuration. Nothing was changed.');
  }
  let state;
  try { state = JSON.parse(d.vdoninjaJson); } catch { throw Error('Malformed backup reply.'); }
  const problem = GRBackup.stateProblem(state);
  if (problem) throw Error('Cannot safely copy the saved configuration. ' + problem);
  return { kind: 'state', state, stateHash };
}

// Flush a private sibling before publishing it. Only an explicit save
// with --force may replace a file, even one created while Sync was running.
async function writeSnapshot(out, text, replace = false) {
  await mkdir(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${requestId()}`;
  const fh = await open(tmp, 'wx', 0o600);
  let moved = false;
  try {
    try { await fh.writeFile(text, 'utf-8'); await fh.sync(); } finally { await fh.close(); }
    if (replace) {
      await rename(tmp, out);
      moved = true;
    } else {
      try { await link(tmp, out); }
      catch (e) {
        // Some removable or network drives cannot link files. Keep the
        // no-overwrite rule there too. Recovery always checks the copy.
        if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(e.code)) throw e;
        await copyFile(tmp, out, constants.COPYFILE_EXCL);
      }
    }
  } finally {
    if (!moved) await rm(tmp, { force: true });
  }
}
const envelopeText = (instance, state) => JSON.stringify(GRBackup.envelope(instance, state), null, 2) + '\n';

// ── save ────────────────────────────────────────────────────────────────────────────────────────
async function save(file) {
  const out = file ? resolveOut(file) : resolve(BACKUP_DIR, `vdo-state-${tsName()}.json`);
  if (file && existsSync(out) && !FORCE) die(`${out} already exists; pass --force to overwrite it (through npm: npm run backup -- ${file} --force).${process.env.npm_config_force === 'true' ? ' npm took a --force for itself: flags go after the --.' : ''}`);
  const sb = await connect(INSTANCE);
  try {
    const cur = await readForBackup(sb, true);
    if (cur.kind === 'invalid') die('The persisted configuration is not valid JSON. No backup was written.');
    if (cur.kind === 'empty') die('Streamer.bot has no vdo.state saved yet — nothing to back up. Open the control page and set a room or add a guest first (it pushes on the first edit).');
    if (cur.kind === 'error') {
      // Streamer.bot's own date parse can refuse to broadcast a state (an old VDO Sync pastes it into the frame as an object).
      const dateHint = /DateTime/i.test(cur.message)
        ? ' This is the old broadcast format failing on a date-shaped name in your saved config; the saved config itself is intact. Carry on with the update, then back up again afterwards (the new actions send it unchanged).'
        : '';
      die(`the "VDO Sync" action reported an error: ${cur.message}.${dateHint}`);
    }
    await writeSnapshot(out, envelopeText(sb.peer.name, cur.state), FORCE);
    console.log(`saved ${out}`);
    console.log(`  ${summarize(cur.state)}`);
    console.log('  (contains the room password — keep this file private)');
    if (cur.oldWire) {
      console.log('  note: this copy came through the OLD broadcast format, in which Streamer.bot re-formats any guest label or name that looks like a date or time.');
      console.log('        If you have such names, take a fresh backup after re-pasting the three state actions: that one is exact.');
    }
  } finally { sb.close(); }
}

// ── restore ─────────────────────────────────────────────────────────────────────────────────────
function resolveOut(p) { return isAbsolute(p) ? p : resolve(process.env.INIT_CWD || process.cwd(), p); }
function resolveIn(p) {
  const direct = resolveOut(p);
  if (existsSync(direct) || isAbsolute(p)) return direct;
  // npm starts scripts in the package root but exports where you typed the command as INIT_CWD: a path relative to either works,
  // the README's backups/<file> form works from any folder, and a bare name is also looked up in the snapshot folder.
  const tries = [resolve(__dirname, p)];
  const m = /^backups[\\/](.+)$/.exec(p);
  if (m) tries.push(resolve(BACKUP_DIR, m[1]));
  if (!/[\\/]/.test(p)) tries.push(resolve(BACKUP_DIR, p));
  return tries.find((t) => existsSync(t)) || direct;
}

// Bytes → text: UTF-8 (BOM stripped), UTF-16 LE or BE by BOM (Notepad and PowerShell write these).
function decodeSnapshot(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf.subarray(3));
  return new TextDecoder('utf-8').decode(buf);
}

async function restore(file) {
  const path = resolveIn(file);
  let buf;
  try { buf = await readFile(path); } catch (e) { die('Cannot read backup file: ' + e.message); }
  let parsed;
  try { parsed = JSON.parse(decodeSnapshot(buf)); } catch {
    // V8's syntax error can quote private fields from the file.
    die('Could not parse the backup. Use valid UTF-8 or UTF-16 JSON with a BOM for UTF-16.');
  }
  const checked = GRBackup.inspect(parsed, { legacy: cmd === 'import-legacy', raw: options.has('--raw') });
  if (checked.problem) die(checked.problem + ' Nothing was changed.');
  if (FROM && checked.instance !== FROM) die('The source instance does not match --from.');
  if (INSTANCE && checked.instance !== INSTANCE) die('The backup belongs to another instance. Use migrate for a deliberate transfer.');
  const expected = TO || checked.instance;
  console.log('source: ' + (checked.instance ? JSON.stringify(checked.instance) : 'unverified legacy file'));
  console.log('destination: ' + JSON.stringify(expected));
  const sb = await connect(expected);
  try {
    const cur = await readForBackup(sb);
    const waive = options.has('--without-recovery');
    if (cur.kind === 'invalid') {
      console.log('  The persisted JSON is invalid. No copy can be saved.');
      if (cmd !== 'restore' || !waive) {
        die(cmd === 'restore' ? 'Only a same-profile restore can use --without-recovery. Nothing was changed.'
          : 'A transfer requires a readable recovery copy. Nothing was changed.', 2);
      }
    } else if (waive) die('--without-recovery is only for a confirmed invalid JSON store.', 2);
    if (cmd !== 'restore' && cur.kind !== 'state') {
      die('A migration or legacy import needs a readable destination config. Save an initial config on that profile first.', 2);
    }

    // A restore replaces the whole saved configuration, including the chosen
    // director. Give it a fresh revision higher than the destination's clock.
    const prior = cur.state;
    const rev = prior?.rev ?? 0;
    if (!Number.isSafeInteger(rev) || rev < 0 || rev >= Number.MAX_SAFE_INTEGER) die('Unsafe revision in the destination config.');
    const payload = GRBackup.restoreState(checked.payload);
    const before = payload.directory.length;
    payload.directory = GRRoleSession.directory(payload.directory);
    const dropped = before - payload.directory.length;
    if (typeof payload.viewFlags !== 'string') payload.viewFlags = DEFAULT_VIEWFLAGS;
    Object.assign(payload, { schemaVersion: SUPPORTED_SCHEMA, rev: Math.max(Date.now(), rev + 1), writer: 'backup' });
    const problem = GRBackup.stateProblem(payload);
    if (problem) die('Cannot restore the prepared configuration. ' + problem, 2);
    const director = (v) => v.alwaysOnDirector === 'director-min' ? 'director-min' : 'dock';
    console.log('  current: ' + (prior ? summarize(prior) : cur.kind === 'empty' ? 'nothing saved yet' : 'invalid JSON'));
    console.log('  file:    ' + summarize(payload) + (dropped ? ' (' + dropped + ' directory entries dropped)' : ''));
    console.log('  director: ' + (prior ? director(prior) : 'unknown') + ' -> ' + director(payload));
    if (!YES) {
      console.log('  Preview only. Nothing was changed. Repeat the same command with --yes to replace the saved configuration.');
      if (cmd === 'restore' && !waive) console.log('  npm run backup:restore -- <file> --yes  (keep your endpoint and instance flags)');
      if (process.env.npm_config_yes === 'true') console.log('  npm took --yes for itself. Put flags after --.');
      process.exit(2);
    }

    let recovery = 'No existing configuration to copy.';
    if (prior) {
      const path = resolve(BACKUP_DIR, `pre-restore-${tsName()}-${requestId()}.json`);
      const text = envelopeText(sb.peer.name, prior);
      await writeSnapshot(path, text);
      if (await readFile(path, 'utf8') !== text) die('Recovery copy verification failed. Nothing was changed.');
      recovery = 'Recovery copy: ' + path;
    } else if (waive) recovery = 'No copy was saved because you selected --without-recovery.';
    console.log('  ' + recovery);

    // The freshly read digest binds the write to the destination copy. Only
    // the reply after SetGlobalVar and its persisted read-back can confirm it.
    const restoreId = requestId();
    const restorePayload = JSON.stringify(payload);
    let notified;
    try {
      const receipt = await sb.action('VDO Push', { restoreId, expectedHash: cur.stateHash, restorePayload },
        (m) => m.type === 'vdo:backup:result' && m.restoreId === restoreId);
      if (receipt.result === 'changed') throw Error('The destination changed after the preview read. No replacement was made.');
      if (receipt.result !== 'stored' || receipt.stateHash !== b64sha256(restorePayload)) {
        throw Error('The action did not verify the requested persisted state.');
      }
      notified = receipt.notified !== false;
    } catch (e) {
      die('NOT confirmed restored. ' + e.message + ' ' + recovery +
        ' Check the saved state on this profile before trying again. Do not rely on an overlay or an echo.', 2);
    }
    console.log(`restored ${path} on ${JSON.stringify(sb.peer.name)}. The action verified the persisted value.`);
    if (!notified) console.warn('  Saved, but the live update failed. Do not retry the restore. Run VDO Sync and check the cameras.');
    else console.log('  Stream IDs were blanked. The designated director can now resolve the live cameras.');
  } finally { sb.close(); }
}

// ── list ────────────────────────────────────────────────────────────────────────────────────────
async function list() {
  const label = process.env.GREENROOM_BACKUP_DIR ? BACKUP_DIR.replace(/[\\/]+$/, '') : 'backups';
  let names;
  try { names = (await readdir(BACKUP_DIR)).filter((n) => n.endsWith('.json')); }
  catch { console.log(`no backups yet (${BACKUP_DIR} is empty or missing) — run "npm run backup".`); return; }
  if (!names.length) { console.log(`no backups yet in ${BACKUP_DIR} — run "npm run backup".`); return; }
  const rows = await Promise.all(names.map(async (n) => {
    const s = await stat(resolve(BACKUP_DIR, n));
    return { n, size: s.size, mtime: s.mtimeMs };
  }));
  rows.sort((a, b) => b.mtime - a.mtime);
  console.log(`${rows.length} backup(s) in ${BACKUP_DIR}:`);
  for (const r of rows) console.log(`  ${label}/${r.n}  (${r.size} bytes)`);
}

// ── Entry ───────────────────────────────────────────────────────────────────────────────────────
try {
  if (cmd === 'save') await save(positional[0]);
  else if (cmd === 'list') await list();
  else await restore(positional[0]);
  process.exit(0);
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
