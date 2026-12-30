// Compare a local installation with a trusted build. No commands are sent to a bot.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import '../control/role-readers.js';

const text = (p) => readFileSync(p, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const json = (p) => JSON.parse(text(p));
const versionFiles = ['package.json', 'package-lock.json', 'sidecar/package.json', 'sidecar/package-lock.json'];
const dock = 'control/control.html';
export const releaseFiles = [...versionFiles, dock, 'CHANGELOG.md'];
const bridgeVersion = /const EXPECTED_BRIDGE_VERSION = '(\d+\.\d+\.\d+)';/;
export const hash = (data) => createHash('sha256').update(data).digest('hex');
const maps = { control: 'greenroom-control', overlay: 'greenroom-overlay' };
const names = ['vdo-push', 'vdo-sync', 'discord-voice-push', 'discord-voice-command', 'discord-bridge-start'];

export function readVersion(root) {
  const version = json(join(root, 'package.json')).version;
  if (!/^1\.0\.\d+$/.test(version)) throw new Error('Invalid Greenroom version');
  for (const file of versionFiles) {
    const data = json(join(root, file));
    if (data.version !== version || (file.endsWith('-lock.json') && data.packages?.['']?.version !== version)) {
      throw new Error('Version mismatch in ' + file);
    }
  }
  if (text(join(root, dock)).match(bridgeVersion)?.[1] !== version) throw new Error('Dock version mismatch');
  return version;
}

// Called only in a clean release checkout. Validate everything before writing.
export function stampedFiles(root, count, day) {
  const oldVersion = readVersion(root);
  if (!Number.isSafeInteger(count) || count <= Number(oldVersion.split('.')[2])) throw new Error('Release version must increase');
  const version = '1.0.' + count;
  const files = {};
  for (const file of versionFiles) {
    const data = json(join(root, file));
    data.version = version;
    if (file.endsWith('-lock.json')) data.packages[''].version = version;
    files[file] = JSON.stringify(data, null, 2) + '\n';
  }
  files[dock] = text(join(root, dock)).replace(bridgeVersion, "const EXPECTED_BRIDGE_VERSION = '" + version + "';");
  const notes = text(join(root, 'CHANGELOG.md'));
  const marker = '## [Unreleased]\n';
  if (notes.split(marker).length !== 2 || notes.includes('## [' + version + ']') ||
      !notes.split(marker)[1].split('\n## ')[0].trim()) throw new Error('Check Unreleased notes before stamping');
  files['CHANGELOG.md'] = notes.replace(marker, marker + '\n## [' + version + '] — ' + day + '\n');
  return files;
}

export async function assertReaders(root, print = false) {
  const { pins, fingerprint } = globalThis.GRRoleReaders;
  const mismatches = [];
  for (const [file, pin] of Object.entries(pins)) {
    const digest = await fingerprint(file, text(join(root, 'overlay', file)));
    if (print) console.log(file, digest);
    if (digest !== pin) mismatches.push(file);
  }
  if (mismatches.length) throw new Error('Role reader mismatch: ' + mismatches.join(', '));
}

export function fileHashes(root, files) {
  const result = {};
  for (const file of files) {
    if (!/^[\w./-]+$/.test(file) || file.startsWith('/') || file.split('/').some((p) => !p || p === '.' || p === '..')) {
      throw new Error('Invalid bundle filename');
    }
    const path = join(root, file);
    if (!lstatSync(path).isFile()) throw new Error('Expected regular file: ' + file);
    result[file] = hash(readFileSync(path));
  }
  return result;
}

export function checkFiles(root, expected) {
  // Only the contents of these two folders can be served. Reject stray files,
  // subfolders and links even if every expected digest still matches.
  for (const folder of Object.keys(maps)) {
    const dir = join(root, folder);
    if (!lstatSync(dir).isDirectory()) throw new Error('Unexpected map link: ' + folder);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = folder + '/' + entry.name;
      if (!entry.isFile() || !Object.hasOwn(expected, file)) throw new Error('Unexpected mapped file: ' + file);
    }
  }
  const actual = fileHashes(root, Object.keys(expected));
  for (const [file, digest] of Object.entries(actual)) {
    if (digest !== expected[file]) throw new Error('Changed file: ' + file);
  }
}

export function checkPackages(root) {
  for (const prefix of ['', 'sidecar']) {
    const base = join(root, prefix);
    const lock = json(join(base, 'package-lock.json'));
    const installed = json(join(base, 'node_modules', '.package-lock.json'));
    if (installed.lockfileVersion !== lock.lockfileVersion ||
        Object.keys(installed.packages).some((name) => !Object.hasOwn(lock.packages, name))) {
      throw new Error('Unexpected dependencies in ' + (prefix || 'root'));
    }
    for (const [name, pkg] of Object.entries(lock.packages)) {
      if (!name || ((pkg.optional || pkg.dev) && !installed.packages[name])) continue;
      if (!isDeepStrictEqual(installed.packages[name], pkg) ||
          json(join(base, name, 'package.json')).version !== pkg.version) throw new Error('Run npm ci in ' + (prefix || 'root') + ' and check ' + name);
    }
  }
}

// The hidden launcher embeds the final sidecar path. Keep the original
// template in the extracted tree and put the ready-to-paste copies elsewhere.
export function actionSet(root, target) {
  mkdirSync(target);
  const actions = {};
  for (const name of names) {
    const file = name + '.cs';
    let source = text(join(root, 'actions', file));
    if (name === 'discord-bridge-start') {
      const line = /^    const string BUNDLE = @".*";$/gm;
      const bundle = resolve(root, 'sidecar');
      if (source.match(line)?.length !== 1 || /["\r\n]/.test(bundle)) throw new Error('Check launcher template and path');
      source = source.replace(line, () => '    const string BUNDLE = @"' + bundle + '";');
    }
    writeFileSync(join(target, file), source, { flag: 'wx' });
    actions[file] = hash(source);
  }
  return actions;
}

export function checkActions(dir, actions) {
  for (const name of names) {
    const file = name + '.cs';
    if (hash(text(join(dir, file))) !== actions[file]) throw new Error('Action mismatch: ' + file);
  }
}

export async function checkServed(files, httpPort, wsPort) {
  for (const port of [httpPort, wsPort]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Provide both local HTTP and WebSocket ports');
  }
  for (const [file, digest] of Object.entries(files)) {
    const [folder, name] = file.split('/');
    if (!Object.hasOwn(maps, folder)) continue;
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) throw new Error('Unexpected mapped path');
    const url = 'http://127.0.0.1:' + httpPort + '/' + maps[folder] + '/' + name + '?sbport=' + wsPort;
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!res.ok || hash(new Uint8Array(await res.arrayBuffer())) !== digest) throw new Error('Served asset mismatch: ' + file);
  }
}
