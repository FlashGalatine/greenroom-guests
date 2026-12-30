// Runs before package imports. Never let an install replace dependencies
// beneath a live bridge, including old builds that send no banner.
import { createServer } from 'node:net';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export async function reserve(port) {
  const server = createServer((s) => s.destroy());
  server.listen(port, '127.0.0.1');
  try { await once(server, 'listening'); }
  catch (err) { if (err.code === 'EADDRINUSE') return null; throw err; }
  return server;
}

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

// A release increments the bridge's own version in two places. Everything
// else in an install receipt, including every dependency version, must match.
function graph(lock) {
  const { version, packages, ...rest } = lock;
  const { version: rootVersion, ...root } = packages[''];
  return { ...rest, packages: { ...packages, '': root } };
}

export function installed(root) {
  const lock = read(resolve(root, 'package-lock.json'));
  if (!lock?.packages?.['']) return false;
  const modules = resolve(root, 'node_modules');
  const marker = read(resolve(modules, '.greenroom-package-lock.json'));
  if (marker?.packages?.[''] && !isDeepStrictEqual(graph(lock), graph(marker))) return false;
  // Manual npm ci (including a first hidden launch) has npm's own lock
  // but may have no launcher receipt. Account for platform-optional modules.
  const actual = read(resolve(modules, '.package-lock.json'));
  if (!actual?.packages || actual.lockfileVersion !== lock.lockfileVersion) return false;
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name || (pkg.optional && !actual.packages[name])) continue;
    if (!isDeepStrictEqual(pkg, actual.packages[name]) || !existsSync(resolve(root, name, 'package.json'))) return false;
  }
  return Object.keys(actual.packages).every((name) => Object.hasOwn(lock.packages, name));
}

export async function prepare(root, port, install) {
  if (installed(root)) return;
  const guard = await reserve(port);
  if (!guard) throw new Error('Guard port is busy. Close the bridge before updating its dependencies.');
  try {
    if (installed(root)) return;
    await install();
    copyFileSync(resolve(root, 'package-lock.json'), resolve(root, 'node_modules/.greenroom-package-lock.json'));
    if (!installed(root)) throw new Error('Installed packages do not match the sidecar lock. Check npm ci.');
  } finally { await new Promise((r) => guard.close(r)); }
}
