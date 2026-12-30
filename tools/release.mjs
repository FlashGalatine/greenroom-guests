// Build an offline, commit-pinned installation. Never publish, start a bridge,
// change Streamer.bot, contact OBS or write to an existing installation.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
  actionSet, assertReaders, checkActions, checkFiles, checkPackages, checkServed,
  fileHashes, hash, readVersion, releaseFiles, stampedFiles,
} from './distribution.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trimEnd();
const current = (...args) => git(root, ...args);
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };

function cleanRevision() {
  requireThat(!current('status', '--porcelain', '--untracked-files=no'), 'Commit or set aside tracked changes before staging.');
  return current('rev-parse', '--verify', 'HEAD');
}
function releaseBase() {
  const commit = cleanRevision();
  requireThat(current('rev-parse', '--is-shallow-repository') === 'false', 'Use a full checkout to calculate the release number.');
  requireThat(current('rev-parse', 'refs/remotes/origin/main') === commit, 'Start at the fetched origin/main commit.');
  return commit;
}

function vendor(kit, app) {
  const file = 'Broadcast/shared/greenroom/nameplate-shared.js';
  requireThat(!git(kit, 'status', '--porcelain', '--untracked-files=no'), 'Use a clean Interview checkout.');
  const revision = git(kit, 'rev-parse', '--verify', 'HEAD');
  const source = read(join(kit, file));
  requireThat(source === read(join(app, 'overlay/nameplate-shared.js')) &&
    git(kit, 'show', revision + ':' + file).replace(/\r\n/g, '\n') === source.trimEnd(),
  'The committed Interview reader and staged overlay must match.');
  return { revision, reader: hash(source) };
}

function newFolder(dest) {
  const parent = realpathSync(dirname(dest));
  const rel = relative(realpathSync(root), parent);
  requireThat(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'Stage outside the source checkout.');
  mkdirSync(dest); // never reuse a populated or empty installation directory
}

async function stage(dest, profile, kit, release) {
  const commit = release ? releaseBase() : cleanRevision();
  const version = readVersion(root);
  if (release) {
    requireThat(current('show', '-s', '--format=%P', 'HEAD').split(' ').length === 1 &&
      isDeepStrictEqual(current('diff', '--name-only', 'HEAD^', 'HEAD').split('\n').sort(), [...releaseFiles].sort()),
    'The release must be a single commit touching exactly the six version files.');
    const parentCount = current('rev-list', '--count', 'HEAD^');
    requireThat(version === '1.0.' + parentCount && current('log', '-1', '--format=%s') === 'Release ' + version,
      'The version and release commit must match the full parent history.');
    requireThat(read(join(root, 'CHANGELOG.md')).includes('## [' + version + ']'), 'Missing release notes.');
  }
  const build = release ? 'v' + version : 'candidate-' + commit.slice(0, 12);
  const archive = 'greenroom-' + build + '.tar';
  const tar = join(dest, archive);
  const app = join(dest, 'app');
  const entries = current('ls-tree', '-rz', commit).split('\0').filter(Boolean);
  const files = entries.map((row) => {
    const [meta, file] = row.split('\t');
    requireThat(/^100(644|755) blob /.test(meta) && /^[\w./-]+$/.test(file) &&
      !/(^|\/)(node_modules|backups|\.git|\.verify-[^/]+|vdo-state-[^/]+|bridge-profile\.json|discord-(tokens|voice-config)\.json|[^/]*\.(tmp|corrupt-[^/]*))(\/|$)/i.test(file),
      'Unexpected file or link in the Git tree. Review it before packaging.');
    return file;
  });
  newFolder(dest);
  current('-c', 'core.autocrlf=false', 'archive', '--format=tar', '--output=' + tar, commit);
  mkdirSync(app);
  execFileSync('tar', ['-xf', tar, '-C', app], { windowsHide: true });
  const digests = fileHashes(app, files);
  checkFiles(app, digests);
  requireThat(readVersion(app) === version, 'Archive version differs from checkout.');
  await assertReaders(app);
  const manifest = {
    format: 1, profile, build, version, commit, archive, archiveSha256: hash(readFileSync(tar)),
    maps: { 'greenroom-control': 'app/control', 'greenroom-overlay': 'app/overlay' },
    launcher: join(app, 'sidecar'), actions: actionSet(app, join(dest, 'paste')),
    kit: kit ? vendor(kit, app) : null, files: digests,
  };
  writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(build, commit, archive, manifest.archiveSha256);
  console.log('Staged. Install both locked dependency trees before checking this profile.');
}

async function verify(dest, profile, opts) {
  const manifest = JSON.parse(read(join(dest, 'manifest.json')));
  const app = join(dest, 'app');
  requireThat(manifest.format === 1 && manifest.profile === profile &&
    manifest.launcher === join(app, 'sidecar'), 'Wrong profile or moved installation.');
  requireThat(/^[a-f0-9]{40}$/.test(manifest.commit) &&
    [`candidate-${manifest.commit.slice(0, 12)}`, 'v' + readVersion(app)].includes(manifest.build) &&
    manifest.version === readVersion(app) && manifest.archive === 'greenroom-' + manifest.build + '.tar' &&
    manifest.archiveSha256 === hash(readFileSync(join(dest, manifest.archive))), 'Archive or build identity changed.');
  requireThat(isDeepStrictEqual(manifest.maps, { 'greenroom-control': 'app/control', 'greenroom-overlay': 'app/overlay' }),
    'Incorrect map destinations.');
  checkFiles(app, manifest.files);
  await assertReaders(app);
  checkPackages(app);
  checkActions(join(dest, 'paste'), manifest.actions);
  if (opts.actions) checkActions(opts.actions, manifest.actions);
  if (manifest.kit || opts.kit) {
    requireThat(opts.kit && isDeepStrictEqual(manifest.kit, vendor(opts.kit, app)), 'Supply the exact staged Interview checkout.');
  }
  if (opts.http || opts.ws) await checkServed(manifest.files, Number(opts.http), Number(opts.ws));
  console.log(manifest.build, 'archive, source, dependencies, reader pins and paste files match.');
  console.log('HTTP maps ' + (opts.http ? 'matched' : 'unchecked') + ', exported action sources ' +
    (opts.actions ? 'matched' : 'unchecked') + ', Interview ' + (manifest.kit ? 'matched' : 'not selected') + '.');
}

async function main() {
  const command = process.argv[2];
  if (command === 'pins' && process.argv.length === 3) return assertReaders(root, true);
  if (command === 'prepare' && process.argv.length === 3) {
    releaseBase();
    await assertReaders(root);
    const count = Number(current('rev-list', '--count', 'HEAD'));
    const files = stampedFiles(root, count, new Date().toISOString().slice(0, 10));
    for (const [file, data] of Object.entries(files)) writeFileSync(join(root, file), data);
    console.log('Review the six files for Release ' + readVersion(root) + '. No commit or tag was created.');
    return;
  }
  requireThat(command === 'stage' || command === 'check', 'See docs/RELEASE.md for prepare, pins, stage and check.');
  const str = { type: 'string' };
  const options = { profile: str, kit: str, ...(command === 'stage' ? { release: { type: 'boolean' } } :
    { http: str, ws: str, actions: str }) };
  const { values, positionals } = parseArgs({ args: process.argv.slice(3), allowPositionals: true, options });
  requireThat(positionals.length === 1 && positionals[0] && values.profile?.trim(), 'Give a directory and --profile NAME.');
  for (const value of Object.values(values)) {
    requireThat(typeof value !== 'string' || (value && value.trim() === value), 'Empty or padded option value.');
  }
  if (values.http || values.ws) {
    requireThat(/^\d+$/.test(values.http) && /^\d+$/.test(values.ws) && Number(values.http) !== Number(values.ws),
      'Give two distinct local ports using --http and --ws.');
  }
  const dest = resolve(positionals[0]);
  if (command === 'stage') await stage(dest, values.profile, values.kit, values.release);
  else await verify(dest, values.profile, values);
}

main().catch((err) => { console.error('Release check failed:', err.message); process.exitCode = 1; });
