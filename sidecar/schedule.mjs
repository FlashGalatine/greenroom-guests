// The join schedule: the windows in which the bridge joins the voice channel by itself. Dependency-free and with no side effects, like
// settings.mjs (which imports it), so the bridge, the mock bridge and the tests use the very same rule.
//
// One window per weekday (Sunday first): a tick, a start and an end as "HH:MM" on a 24-hour clock, in the PC's local time. An end at or
// before the start means the window ends the next day (20:00 to 01:00); an equal start and end means the same local time the next day. The start is inside the
// window, the end is not. The schedule only decides whether the bridge may START a join: nothing here ever makes the bot leave.

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = () => ({ on: false, start: '18:00', end: '23:00' });
export const DEFAULT_SCHEDULE = Object.freeze({ enabled: false, days: Object.freeze(Array.from({ length: 7 }, () => Object.freeze(DAY()))) });

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Merge `update` into `base`, each field by its own rule; anything of the wrong type keeps the value from `base` (or the default). Always a
// new object, so no caller shares a day entry with another.
export function sanitizeSchedule(base, update) {
  const out = { enabled: false, days: Array.from({ length: 7 }, DAY) };
  const take = (u) => {
    if (!isObject(u)) return;
    if (typeof u.enabled === 'boolean') out.enabled = u.enabled;
    if (!Array.isArray(u.days) || u.days.length !== 7) return;
    u.days.forEach((d, i) => {
      if (!isObject(d)) return;
      if (typeof d.on === 'boolean') out.days[i].on = d.on;
      if (typeof d.start === 'string' && TIME_RE.test(d.start)) out.days[i].start = d.start;
      if (typeof d.end === 'string' && TIME_RE.test(d.end)) out.days[i].end = d.end;
    });
  };
  take(base);
  take(update);
  return out;
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Work in local calendar days, then compare real instants. A Date made
// from local fields picks the first occurrence of a repeated minute.
// For a skipped minute it advances by the gap. Walk back to the first
// real minute after that gap, even when the shift is only half an hour.
const calendar = (date, offset) => new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() + offset));
function boundary(day, minute) {
  const at = new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, minute);
  const wall = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
  const target = day.getTime() + minute * 60000;
  if (wall(at) === target) return at.getTime();
  let first = at.getTime();
  while (wall(new Date(first - 60000)) >= target) first -= 60000;
  return first;
}

function interval(schedule, date, offset) {
  if (!Array.isArray(schedule?.days) || schedule.days.length !== 7) return null;
  const day = calendar(date, offset);
  const weekday = day.getUTCDay();
  const rule = schedule.days[weekday];
  if (!rule?.on) return null;
  const from = minutes(rule.start), to = minutes(rule.end);
  const start = boundary(day, from);
  const end = boundary(to > from ? day : calendar(date, offset + 1), to);
  // If both boundaries collapsed to the end of a gap there was no opening.
  return start < end ? { weekday, start, end } : null;
}

// Today's window takes priority over yesterday's overnight tail. Keep
// the start instant as well as the weekday so different weeks are distinct.
export function currentInterval(schedule, date) {
  for (const offset of [0, -1]) {
    const w = interval(schedule, date, offset);
    if (w && w.start <= date.getTime() && date.getTime() < w.end) return w;
  }
  return null;
}

export const scheduleWindow = (schedule, date) => currentInterval(schedule, date)?.weekday ?? -1;
export const scheduleOpen = (schedule, date) => !!currentInterval(schedule, date);

// Strictly after now. Allow a second week if the next window disappears.
export function scheduleNextStart(schedule, date) {
  for (let i = 0; i <= 14; i++) {
    const w = interval(schedule, date, i);
    if (w && w.start > date.getTime()) return w.start;
  }
  return null;
}
