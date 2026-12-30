// The dock and backup.mjs use the same file format and exact profile names.
// Identity is an operator guard. It does not authenticate a peer or a file.
(function () {
  'use strict';
  const KIND = 'greenroom-vdo-backup';
  const VERSION = 2; // the original files have neither formatVersion nor instance
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const named = (s) => typeof s === 'string' && !!s.trim() && !/[\u0000-\u001f\u007f]/.test(s);

  function envelope(instance, state) {
    if (!named(instance)) throw Error('A backup needs a named Streamer.bot instance.');
    return { kind: KIND, formatVersion: VERSION, instance, savedAt: new Date().toISOString(),
      vdoninja: GRRoleSession.snapshot(state) };
  }

  // A restore needs the room and both collections the dock depends on (role seats
  // are optional). Keep fields the display consumes in validVdo's domain.
  // Never include values in diagnostics: a backup can contain credentials.
  function textProblem(row, prefix, keys) {
    const key = keys.find((k) => k in row && typeof row[k] !== 'string');
    return key ? prefix + key + ' must be text.' : '';
  }

  function stateProblem(v) {
    if (!record(v)) return 'The backup holds no vdo.state object.';
    if (v.schemaVersion !== undefined) {
      if (!['string', 'number'].includes(typeof v.schemaVersion)) return 'Invalid configuration schema version.';
      const sv = Number(v.schemaVersion);
      if (!Number.isSafeInteger(sv) || sv < 0 || !/^\d+$/.test(String(v.schemaVersion))) return 'Invalid configuration schema version.';
      if (sv > GRRev.SCHEMA_VERSION) return 'This configuration comes from a newer Greenroom. Update Greenroom first.';
    }
    if (typeof v.room !== 'string') return 'The room must be text.';
    const top = textProblem(v, '', ['password', 'viewFlags', 'writer']);
    if (top) return top;
    if ('enabled' in v && typeof v.enabled !== 'boolean') return 'enabled must be a boolean.';
    if ('rev' in v && (!Number.isSafeInteger(v.rev) || v.rev < 0)) return 'Invalid rev.';
    if (!Array.isArray(v.slots)) return 'This configuration has no slots list.';
    if (!Array.isArray(v.directory)) return 'This configuration has no directory list.';
    if (!v.slots.every(record) || !v.directory.every(record)) return 'Each slot and guest must be a JSON object.';
    if ([...v.slots, ...v.directory].some((row) => typeof row.discordUserId === 'number')) {
      return 'A Discord user ID was saved as a number and may have lost digits. Use IDs in quotes.';
    }
    if ('roleSlots' in v && (!Array.isArray(v.roleSlots) || !v.roleSlots.every(record))) return 'Invalid role slots.';
    const numbers = new Set(), seats = new Set();
    for (const [i, row] of v.slots.entries()) {
      const path = 'slots[' + i + '].';
      if (!['number', 'string'].includes(typeof row.slot) || !/^[1-4]$/.test(String(row.slot)) ||
          numbers.has(Number(row.slot))) return path + 'slot must be a unique number from 1 to 4.';
      numbers.add(Number(row.slot));
      const problem = textProblem(row, path, ['mode', 'label', 'streamID', 'discordUserId']);
      if (problem) return problem;
    }
    for (const [i, row] of (v.roleSlots || []).entries()) {
      const path = 'roleSlots[' + i + '].';
      if (typeof row.role !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(row.role)) return path + 'role is invalid.';
      if (!Number.isInteger(row.seat) || row.seat < 1 || row.seat > 99) return path + 'seat must be a number from 1 to 99.';
      const key = row.role + '/' + row.seat;
      if (seats.has(key)) return path + 'seat is repeated.';
      seats.add(key);
      const problem = textProblem(row, path, ['mode', 'label', 'streamID']);
      if (problem) return problem;
    }
    for (const [i, row] of v.directory.entries()) {
      const path = 'directory[' + i + '].';
      const problem = textProblem(row, path, ['vdoLabel', 'displayName', 'discordUserId']);
      if (problem) return problem;
      if (!('socials' in row)) continue;
      if (!Array.isArray(row.socials)) return path + 'socials must be a list.';
      for (const [j, social] of row.socials.entries()) {
        const key = path + 'socials[' + j + ']';
        if (!record(social)) return key + ' must be an object.';
        const invalid = textProblem(social, key + '.', ['platform', 'handle']);
        if (invalid) return invalid;
      }
    }
    return '';
  }

  // There is no inference from an address, the filename or the destination.
  // Only import-legacy explicitly opts in to a file without ownership metadata.
  function inspect(file, { legacy = false, raw = false } = {}) {
    if (!record(file)) return { problem: 'Expected a Greenroom JSON object.' };
    const marked = 'instance' in file || 'formatVersion' in file;
    if (legacy && marked) return { problem: 'A versioned or named file cannot be imported as legacy.' };
    if (raw && (!legacy || 'kind' in file || 'vdoninja' in file)) {
      return { problem: 'Use --raw only for a bare, unversioned vdo.state object.' };
    }
    if (!raw && file.kind !== KIND) return { problem: 'Expected a Greenroom backup. For an old raw state use import-legacy with --raw.' };
    if (!legacy) {
      if (!marked) return { problem: 'This older backup has no owner. Use import-legacy with an explicit destination.' };
      if (file.formatVersion !== VERSION || !named(file.instance)) return { problem: 'Unsupported backup format or missing instance name.' };
    }
    const payload = raw ? file : file.vdoninja;
    const problem = stateProblem(payload);
    return problem ? { problem } : { instance: file.instance, payload };
  }

  function restoreState(payload) {
    const clean = GRRoleSession.snapshot(payload);
    clean.slots = clean.slots.map((s) => ({ ...s, streamID: '' }));
    return clean;
  }

  globalThis.GRBackup = { named, envelope, inspect, stateProblem, restoreState };
})();
