// Run via verify.mjs. Always use explicit instants on a repeated local hour.
import { scheduleNextStart, scheduleOpen, scheduleWindow } from '../sidecar/schedule.mjs';

export function verifySchedule(check) {
  const zone = process.env.TZ;
  const schedule = (times) => ({ enabled: true, days: Array.from({ length: 7 }, (_, i) =>
    times[i] ? { on: true, start: times[i][0], end: times[i][1] } : { on: false }) });
  const test = (label, times, from, minutes, expected) => {
    const cfg = schedule(times);
    const t = Date.parse(from);
    const openings = [];
    let prev = -1;
    for (let i = 0; i <= minutes; ++i) {
      const at = new Date(t + i * 60000);
      const current = scheduleWindow(cfg, at);
      if (current !== prev && current >= 0) openings.push(at.toISOString());
      prev = current;
    }
    const wanted = expected.map((s) => new Date(s).toISOString());
    const next = scheduleNextStart(cfg, new Date(t));
    check('GRN-247: ' + label, JSON.stringify(openings) === JSON.stringify(wanted) &&
      next === Date.parse(wanted[0]) && wanted.every((s) => scheduleOpen(cfg, new Date(s))) &&
      wanted.slice(1).every((s, i) => scheduleNextStart(cfg, new Date(wanted[i])) === Date.parse(s)),
    JSON.stringify({ next: next && new Date(next), openings, wanted }));
  };
  try {
    process.env.TZ = 'America/New_York';
    test('spring gap opens at the first real minute', { 0: ['02:30', '04:00'] },
      '2026-03-08T06:45Z', 120, ['2026-03-08T07:00Z']);
    test('a window entirely in the gap rolls forward to the next valid week', { 0: ['02:30', '02:45'] },
      '2026-03-01T08:00Z', 14 * 1440, ['2026-03-15T06:30Z']);
    test('a gap ending at the closing boundary never opens', { 0: ['02:30', '03:00'], 1: ['10:00', '11:00'] },
      '2026-03-08T06:45Z', 2100, ['2026-03-09T14:00Z']);
    test('fall overlap opens once', { 0: ['01:15', '01:45'] },
      '2026-11-01T05:05Z', 150, ['2026-11-01T05:15Z']);
    test('an opening in the first hour stays continuous until a later closing boundary', { 0: ['01:30', '02:15'] },
      '2026-11-01T05:05Z', 160, ['2026-11-01T05:30Z']);
    const short = schedule({ 0: ['01:15', '01:45'] });
    check('GRN-247: restarting in the repeated hour cannot join a finished window',
      !scheduleOpen(short, new Date('2026-11-01T06:20Z')) &&
      scheduleNextStart(short, new Date('2026-11-01T05:16Z')) === Date.parse('2026-11-08T06:15Z'));
    test('an overnight start and its adjacent opening', { 6: ['23:00', '01:00'], 0: ['01:00', '02:00'] },
      '2026-01-04T03:40Z', 290, ['2026-01-04T04:00Z', '2026-01-04T06:00Z']);
    test('overnight end in the repeated hour never reopens', { 6: ['22:00', '01:30'] },
      '2026-11-01T01:00Z', 420, ['2026-11-01T02:00Z']);
    process.env.TZ = 'Australia/Lord_Howe';
    test('a thirty-minute gap also clamps to its first real minute', { 0: ['02:15', '03:00'] },
      '2026-10-03T15:10Z', 90, ['2026-10-03T15:30Z']);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}
