// The invented data a local run starts with. Every person, company and reading here is made up.
const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const stamp = (ms) => iso(ms).slice(0, 19);
const wave = (n, size) => Math.round(Math.sin(n * 1.7) * size);

const zone = 'America/New_York';
const localDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(ms);
/** `date` at `clock` ("22:45") in the household's own time zone. */
function at(date, clock) {
  const guess = Date.parse(`${date}T${clock}:00Z`);
  const shown = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(guess);
  return guess - (Date.parse(`${shown.replace(' ', 'T')}:00Z`) - guess);
}

const place = { lat: 41.5051, lon: -73.9696, label: 'Home', timeZone: zone };

const mail = [
  {
    from: 'Maya Lin <maya.lin@harbor.example>', subject: 'Store page shows the wrong opening hours',
    body: 'Hi Robin,\n\nThe Riverside store page on the customer website lists Sunday hours as 9 to 5. They changed to 10 to 4 last week. Could your team correct it?\n\nThanks,\nMaya',
  },
  {
    from: 'Jordan Reyes <jordan.reyes@harbor.example>', subject: 'Can we meet about the portal search?',
    body: 'Hi Robin,\n\nCould we find 30 minutes on Thursday afternoon to go over the portal search results? Any time after 1 works for me.\n\nJordan',
  },
];

const events = (now) => {
  const today = localDate(now), tomorrow = localDate(now + DAY);
  return {
    work: [
      { summary: 'Tideline weekly review', start: at(today, '10:00'), end: at(today, '10:45'), attendees: ['maya.lin@harbor.example'] },
      { summary: 'Portal planning', start: at(tomorrow, '14:00'), end: at(tomorrow, '15:00'), attendees: ['jordan.reyes@harbor.example'] },
    ],
    personal: [
      { summary: 'Dentist', start: at(tomorrow, '08:30'), end: at(tomorrow, '09:15'), attendees: [] },
      { summary: 'Dinner with Sam', start: at(today, '18:30'), end: at(today, '20:00'), attendees: [] },
    ],
  };
};

const tickets = {
  CLICKUP_LIST_TIDELINE_PRO_WEBSITE: { id: '300000001', name: 'Pro Website Management', tasks: [['Update the partner download page', 'in progress'], ['Broken image on the specifications page', 'validate']] },
  CLICKUP_LIST_TIDELINE_CUSTOMER_WEBSITE: { id: '300000002', name: 'Customer Website Management', tasks: [['Add the holiday banner', 'to do']] },
  CLICKUP_LIST_ATLAS: { id: '300000003', name: 'Atlas Portal', tasks: [['Search ignores hyphenated part numbers', 'to do']] },
};

const STARTED = Date.now();

/** One ring day, in the ring maker's own format. */
function ringDay(date) {
  const n = Math.round(Date.parse(`${date}T00:00:00Z`) / DAY);
  const before = localDate(at(date, '12:00') - DAY);
  let bed = at(before, '22:45') + wave(n, 25) * 60_000, up = at(date, '06:20') + wave(n + 3, 20) * 60_000;
  // Started in the small hours, the night is already over, or Wake up would have no sleep to go by until morning.
  const early = date === localDate(STARTED) ? up - (STARTED - 20 * 60_000) : 0;
  if (early > 0) { bed -= early; up -= early; }
  const s = (ms) => Math.floor(ms / 1000);
  const graph = [];
  for (let t = bed, i = 0; t < up; t += 30 * 60_000, i++) graph.push({ type: ['light_sleep', 'deep_sleep', 'light_sleep', 'rem_sleep'][i % 4], start: s(t), end: s(Math.min(t + 30 * 60_000, up)) });
  const minutes = (type) => graph.filter((g) => !type || g.type === type).reduce((sum, g) => sum + (g.end - g.start) / 60, 0);
  const readings = (value) => graph.map((g, i) => ({ timestamp: g.start, value: value + wave(i + n, 5) }));
  const steps = Array.from({ length: 12 }, (_, i) => ({ timestamp: s(up + (i + 1) * HOUR), value: 520 + wave(i + n, 260) })).filter((v) => v.timestamp * 1000 < Date.now());
  const hrv = 48 + wave(n, 9), pulse = 56 + wave(n + 1, 4);
  const data = {
    Sleep: {
      bedtime_start: s(bed), bedtime_end: s(up), sleep_graph: { data: graph }, sleep_score: { score: 80 + wave(n, 10) }, total_sleep: { minutes: minutes() },
      rem_sleep: { minutes: minutes('rem_sleep') }, deep_sleep: { minutes: minutes('deep_sleep') }, light_sleep: { minutes: minutes('light_sleep') },
      sleep_efficiency: { percentage: 91 }, average_body_temperature: { celsius: 36.4 }, time_in_bed: { minutes: minutes() + 12 },
    },
    hrv: { avg: hrv, values: readings(hrv) }, avg_sleep_hrv: { value: hrv }, sleep_rhr: { value: pulse }, hr: { values: readings(pulse) },
    steps: { total: steps.reduce((sum, v) => sum + v.value, 0), values: steps }, recovery_index: { value: 74 + wave(n, 12) }, movement_index: { value: 70 + wave(n + 2, 12) },
  };
  return { data: { metric_data: up > Date.now() ? [] : Object.entries(data).map(([type, object]) => ({ type, object })) } };
}

function weather(now) {
  const sky = (rain) => [{ id: rain ? 500 : 802, main: rain ? 'Rain' : 'Clouds', description: rain ? 'light rain' : 'scattered clouds', icon: rain ? '10d' : '03d' }];
  const hour = (i) => ({ dt: Math.floor(now / 1000) + i * 3600, temp: 41 + wave(i, 5), feels_like: 38 + wave(i, 5), pressure: 1016, humidity: 62, dew_point: 30, uvi: 1, clouds: 45, visibility: 10000, wind_speed: 7, wind_deg: 250, wind_gust: 14, pop: i % 9 === 4 ? 0.6 : 0.1, weather: sky(i % 9 === 4), ...(i % 9 === 4 ? { rain: { '1h': 0.6 } } : {}) });
  const midnight = at(localDate(now), '12:00');
  const daily = Array.from({ length: 8 }, (_, i) => {
    const noon = midnight + i * DAY, low = 31 + wave(i, 4), high = 45 + wave(i, 6);
    return {
      dt: noon / 1000, sunrise: noon / 1000 - 17_000, sunset: noon / 1000 + 16_500, moonrise: noon / 1000, moonset: noon / 1000 + 30_000, moon_phase: 0.4, summary: 'A mild, mostly cloudy day',
      temp: { day: high - 2, min: low, max: high, night: low + 2, eve: high - 5, morn: low + 1 }, feels_like: { day: high - 5, night: low - 2, eve: high - 8, morn: low - 3 },
      pressure: 1015, humidity: 60, dew_point: 29, wind_speed: 8, wind_deg: 240, wind_gust: 16, weather: sky(i === 2), clouds: 50, pop: i === 2 ? 0.7 : 0.1, uvi: 1.4, ...(i === 2 ? { rain: 4.2 } : {}),
    };
  });
  const { pop, rain, ...current } = hour(0);
  return { lat: place.lat, lon: place.lon, timezone: zone, timezone_offset: -18000, current: { ...current, sunrise: daily[0].sunrise, sunset: daily[0].sunset }, hourly: Array.from({ length: 48 }, (_, i) => hour(i)), daily, alerts: [] };
}

const minutes = (now, n, every, row) => Array.from({ length: n }, (_, i) => row(stamp(now - (n - i) * every * 60_000), i));
const solar = {
  '/products/noaa-planetary-k-index.json': (now) => minutes(now, 24, 180, (time_tag, i) => ({ time_tag, Kp: 2 + (i % 3) * 0.33, a_running: 7, station_count: 8 })),
  '/products/noaa-planetary-k-index-forecast.json': (now) => minutes(now + 3 * DAY, 48, 180, (time_tag, i) => ({ time_tag, kp: 2 + (i % 4) * 0.33, observed: i < 24 ? 'observed' : 'predicted', noaa_scale: null })),
  '/json/rtsw/rtsw_mag_1m.json': (now) => minutes(now, 180, 1, (time_tag, i) => ({ time_tag, active: true, bx_gsm: 1.2, by_gsm: -2.1, bz_gsm: wave(i, 3), bt: 5.1 })),
  '/json/rtsw/rtsw_wind_1m.json': (now) => minutes(now, 180, 1, (time_tag, i) => ({ time_tag, active: true, proton_speed: 402 + wave(i, 15), proton_density: 4.4, proton_temperature: 91000 })),
  '/json/goes/primary/xrays-7-day.json': (now) => minutes(now, 180, 1, (time_tag, i) => ({ time_tag: `${time_tag}Z`, satellite: 18, flux: 4e-7 + (i % 5) * 1e-8, energy: '0.1-0.8nm' })),
};

/** Whole answers the pretend model gives where a placeholder would stop the work: sorting an email, and the morning card. */
function answers(body) {
  const said = JSON.stringify(body.messages ?? []);
  if (body.tools?.some((t) => t.name === 'write_card')) return { tool: 'write_card', input: { opening_line: 'A pretend morning card from the local run.', body_markdown: '**Your day**\n\nNo model wrote this card. It shows that waking up still builds and delivers one.', questions: [] } };
  if (body.tools?.some((t) => t.name === 'run_inline_python') && said.includes(question)) {
    const results = (body.messages.at(-1)?.content ?? []).filter?.((b) => b.type === 'tool_result');
    if (results?.length) return { text: `Pretend answer. The numbers came from PM through the Exchange: ${JSON.stringify(results[0].content).slice(0, 600)}` };
    return { tool: 'run_inline_python', input: { code: "result = {'rows': inputs['pm']}", data_sources: { pm: 'SELECT client, SUM(total) AS total FROM `demo-rupert-pm.reports.sales` GROUP BY client ORDER BY client' }, inputs: {}, timeout_sec: 30, reason: 'Pretend client data question' } };
  }
  if (body.tools?.length || !/meetingRequest/.test(JSON.stringify(body.system ?? ''))) return undefined;
  // The newest message only: an answer in the same thread is no new request.
  const newest = said.split('**Body:**').at(-1);
  const meeting = /30 minutes on Thursday/.test(newest), bug = /Sunday hours/.test(newest);
  return { text: JSON.stringify({
    action: bug ? 'create' : 'monitor', label: bug ? 'Rupert-Bug' : 'Rupert-Monitored', list: bug ? 'customer_website' : null,
    task: bug ? { title: 'Correct the Sunday hours on the Riverside store page', description: 'The page says 9 to 5. The hours are now 10 to 4.', priority: 3, tags: ['bug'] } : null,
    reasoning: 'Pretend sorting from the local run.', confidence: 'high', urgencyTier: 'low', thread_context: 'new-thread', references_resolved_ticket_id: null,
    meetingRequest: meeting ? { durationMinutes: 30, dateConstraints: 'Thursday after 1pm', notes: 'Portal search results' } : null,
  }) };
}

/** The one question the pretend model answers with real steps: Life asks PM, PM asks the database, Python reads the rows. */
const question = 'What are total sales by client?';
const statuses = ['to do', 'in progress', 'validate', 'complete'];
/** What ClickUp says about them, and one list with names of its own. */
const about = { 'to do': ['open', '#87909e'], 'in progress': ['custom', '#1090e0'], validate: ['custom', '#f8ae00'], complete: ['closed', '#008844'], 'awaiting sign-off': ['custom', '#b660e0'] };
const listStatuses = (id) => (id === '300000003' ? ['to do', 'in progress', 'awaiting sign-off', 'complete'] : statuses)
  .map((status, orderindex) => ({ status, orderindex, type: about[status][0], color: about[status][1] }));
const sales = [['Harbor', 'Riverside', 4200317], ['Harbor', 'Hilltop', 3100446], ['Compass', 'Lakeside', 5253197]];

module.exports = { DAY, HOUR, answers, at, events, iso, listStatuses, localDate, mail, place, question, ringDay, sales, solar, statuses, tickets, weather, zone };
