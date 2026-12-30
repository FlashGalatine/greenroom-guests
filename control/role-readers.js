// A numbered-only reader interprets a role address as slot 1. Check the actual
// served files before copying a role link. This catches mixed installations,
// not a malicious HTTP server. See docs/RELEASE.md for refreshing the pins.
(() => {
  'use strict';
  const pins = Object.freeze({
    'vdoninja-guest.html': '485a2f925b8553e93cff7b9c41ff6a7bf7af558ac859e2df6b23cd21da63f242',
    'nameplate.html': '1e2be9509eaf0c1c3dc88b9abf939cf839559bfb712406efed8e86536f41cb21',
    'nameplate-shared.js': 'f9b20099c17511f03d13d10690ccb4f0c84707f42b3ee208955bfe43a3fd4c0a',
    'panel-client-sb.js': '73a7977e81f319e7a666b53be1097a2eeede03e00adf636a57fa0255ecc13bbb',
    'vdo-url.js': 'dcc99911c46c5d99ff5d3d55ef9376ed19e6e0b0ede43d429820ac1838b29614',
  });

  async function fingerprint(file, source) {
    let text = source.replace(/\r\n/g, '\n');
    // The documented nameplate theme can change without replacing its scripts.
    if (file === 'nameplate.html') text = text.replace(/<style>[\s\S]*?<\/style>/, '<style></style>');
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function compatible(base, port) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const matches = await Promise.all(Object.entries(pins).map(async ([file, expected]) => {
        // Never fetch the OBS URL itself. It can carry a Streamer.bot password.
        const url = new URL(file, base);
        if (port) url.searchParams.set('sbport', port);
        const response = await fetch(url, { signal: controller.signal, credentials: 'omit',
          referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
        return response.ok && await fingerprint(file, await response.text()) === expected;
      }));
      return matches.every(Boolean);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  globalThis.GRRoleReaders = { pins, fingerprint, compatible };
})();
