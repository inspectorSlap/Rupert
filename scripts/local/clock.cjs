// When a scheduled function runs: cron ("*/2 * * * *") or the short form ("every 15 minutes", "every monday 14:00").
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function matches(field, value, low, high) {
  return field.split(',').some((part) => {
    const [range, step = '1'] = part.split('/');
    const [from, to] = range === '*' ? [low, high] : range.includes('-') ? range.split('-').map(Number) : [Number(range), part.includes('/') ? high : Number(range)];
    return value >= from && value <= to && (value - from) % Number(step) === 0;
  });
}

/** Whether `schedule` runs in the minute that starts at `ms`. */
function due(schedule, zone, ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone || 'America/Los_Angeles', hourCycle: 'h23', weekday: 'long', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms).map((p) => [p.type, p.value]));
  const minute = Number(parts.minute), hour = Number(parts.hour), weekday = DAYS.indexOf(parts.weekday.toLowerCase());
  const every = /^every (\d+) (minutes?|mins?|hours?)$/i.exec(schedule);
  if (every) return Math.floor(ms / 60_000) % (Number(every[1]) * (/^h/i.test(every[2]) ? 60 : 1)) === 0;
  const weekly = /^every (\w+) (\d\d):(\d\d)$/i.exec(schedule);
  if (weekly) return [weekday, -1].includes(weekly[1].toLowerCase() === 'day' ? -1 : DAYS.indexOf(weekly[1].toLowerCase())) && hour === Number(weekly[2]) && minute === Number(weekly[3]);
  const cron = schedule.trim().split(/\s+/);
  if (cron.length !== 5) throw new Error(`Unknown schedule: ${schedule}`);
  const [m, h, d, month, w] = cron;
  const onDate = matches(d, Number(parts.day), 1, 31), onDay = matches(w.replace(/7/g, '0'), weekday, 0, 6);
  return matches(m, minute, 0, 59) && matches(h, hour, 0, 23) && matches(month, Number(parts.month), 1, 12) && (d === '*' || w === '*' ? onDate && onDay : onDate || onDay);
}
module.exports = { due };
