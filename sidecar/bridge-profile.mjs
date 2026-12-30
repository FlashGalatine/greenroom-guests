// No package dependencies. The launcher must be able to check the guard before npm ci.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pathKey = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
const option = (argv, key) => {
  const prefix = '--' + key + '=';
  const matches = argv.filter((a) => a.startsWith(prefix));
  if (matches.length > 1) throw new Error('Duplicate --' + key + ' option');
  return matches[0]?.slice(prefix.length);
};
export function guardNumber(port) {
  if (!/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Invalid guard port (guardPort or --guard-port / GREENROOM_GUARD_PORT), expected 1–65535');
  }
  return Number(port);
}

export function bridgeOptions(argv = process.argv.slice(2), env = process.env) {
  const arg = (key) => option(argv, key);
  const dir = arg('profile-dir');
  const direct = dir === undefined && (env.DISCORD_BRIDGE_CONFIG !== undefined || env.DISCORD_BRIDGE_TOKENS !== undefined);
  let config, tokens, instance, sbWsUrl, guardPort, exitOnSbClose;
  if (direct) {
    // An explicit pair is required for managed installations that supply their own files.
    if (!env.DISCORD_BRIDGE_CONFIG?.trim() || !env.DISCORD_BRIDGE_TOKENS?.trim()) {
      throw new Error('Set both DISCORD_BRIDGE_CONFIG and DISCORD_BRIDGE_TOKENS for this profile');
    }
    config = resolve(env.DISCORD_BRIDGE_CONFIG);
    tokens = resolve(env.DISCORD_BRIDGE_TOKENS);
    if (pathKey(config) === pathKey(tokens)) throw new Error('Config and tokens must be separate files');
    instance = arg('instance') ?? env.GREENROOM_INSTANCE;
    sbWsUrl = arg('sb-ws-url') ?? env.SB_WS_URL ?? ('ws://127.0.0.1:' + (env.SB_WS_PORT || 8080) + '/');
    guardPort = guardNumber(arg('guard-port') ?? env.GREENROOM_GUARD_PORT);
    const flag = arg('exit-on-sb-close') ?? env.GREENROOM_EXIT_ON_SB_CLOSE;
    if (flag) exitOnSbClose = /^(1|true|yes|on)$/i.test(flag.trim());
  } else {
    if (dir !== undefined && !dir.trim()) throw new Error('Empty --profile-dir');
    const root = resolve(dir ?? here);
    let profile;
    try {
      profile = JSON.parse(readFileSync(resolve(root, 'bridge-profile.json'), 'utf8').replace(/^\uFEFF/, ''));
    } catch { throw new Error('Missing or invalid bridge-profile.json. Copy bridge-profile.example.json and configure this installation.'); }
    if (['instance', 'guard-port', 'sb-ws-url', 'exit-on-sb-close'].some((key) => arg(key) !== undefined)) {
      throw new Error('Set instance, guardPort, sbWsUrl and exitOnSbClose in bridge-profile.json');
    }
    ({ instance, sbWsUrl, guardPort, exitOnSbClose } = profile || {});
    if (!Number.isInteger(guardPort)) throw new Error('An integer guard port is required in bridge-profile.json');
    guardPort = guardNumber(guardPort);
    if (exitOnSbClose !== undefined && typeof exitOnSbClose !== 'boolean') throw new Error('exitOnSbClose must be a boolean');
    config = resolve(root, 'discord-voice-config.json');
    tokens = resolve(root, 'discord-tokens.json');
  }
  if (typeof instance !== 'string' || !instance.trim()) throw new Error('Set the exact Streamer.bot instance name for this profile');
  let url;
  try { url = new URL(sbWsUrl); } catch { /* report without echoing input */ }
  if (!url || !['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new Error('Expected a ws:// or wss:// Streamer.bot URL without credentials, query or fragment');
  }
  // Collision protection for cooperating launches, not an authentication token.
  const scope = createHash('sha256').update(JSON.stringify([instance, url.href, pathKey(config), pathKey(tokens)])).digest('hex');
  return { instance, config, tokens, sbWsUrl: url.href, guardPort, exitOnSbClose, scope };
}
