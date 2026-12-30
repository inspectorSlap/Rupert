// What the local run says in a model's place, so a run with no key still reads like a day with Rupert. The answers are
// scripted; the numbers in them are worked out from the same invented data the agents read. Pure.
const { SALES, events, localDate, ringDay, zone } = require('./day.cjs');

const DAY = 24 * 3_600_000;
const text = (content) => (typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
/** What the person said last, whatever tools have run since. */
const lastSaid = (body) => text([...(body.messages ?? [])].reverse().find((m) => m.role === 'user' && text(m.content).trim())?.content).trim();
const length = (minutes) => { const all = Math.round(minutes), h = Math.floor(all / 60), m = all % 60; return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m} minutes`; };
const clock = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(ms);
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** Last night on the invented ring, beside the week before it. Null when that night isn't over. */
function night(now = Date.now()) {
  const of = (ms) => Object.fromEntries(ringDay(localDate(ms)).data.metric_data.map((m) => [m.type, m.object]));
  const last = of(now);
  if (!last.Sleep) return null;
  const week = Array.from({ length: 7 }, (_, i) => of(now - (i + 1) * DAY)), mean = (f) => Math.round(week.reduce((sum, d) => sum + f(d), 0) / week.length);
  return {
    slept: last.Sleep.total_sleep.minutes, deep: last.Sleep.deep_sleep.minutes, from: last.Sleep.bedtime_start * 1000, to: last.Sleep.bedtime_end * 1000, hrv: last.hrv.avg, pulse: last.sleep_rhr.value,
    usualSleep: mean((d) => d.Sleep.total_sleep.minutes), usualHrv: mean((d) => d.hrv.avg), usualPulse: mean((d) => d.sleep_rhr.value),
  };
}

const against = (value, usual, unit) => (Math.abs(value - usual) < 2 ? `${value} ${unit}, the same as your week` : `${value} ${unit}, ${value > usual ? 'above' : 'below'} your week's ${usual}`);
function sleptAnswer(now) {
  const n = night(now);
  if (!n) return "Last night isn't on your ring yet, so I have nothing to go by.";
  const more = n.slept - n.usualSleep;
  return `You slept ${length(n.slept)}, from ${clock(n.from)} to ${clock(n.to)}, with ${length(n.deep)} of it deep. ${Math.abs(more) < 10 ? "That's about your usual for the week." : `That's ${length(Math.abs(more))} ${more > 0 ? 'more' : 'less'} than your average for the week.`}\n\nYour HRV was ${against(n.hrv, n.usualHrv, 'ms')}, and your resting heart rate ${against(n.pulse, n.usualPulse, 'bpm')}.`;
}

/** Life keeps the operator's own calendar, and hears only how full the work day is. */
const planned = (now) => {
  const { personal } = events(now), on = (day) => personal.filter((e) => localDate(e.start) === day);
  return { today: on(localDate(now)).filter((e) => e.end > now), tomorrow: on(localDate(now + DAY)) };
};
const named = (list_) => list(list_.map((e) => `${e.summary} at ${clock(e.start)}`));
function tomorrowAnswer(now) {
  const { tomorrow } = planned(now);
  return tomorrow.length ? `${named(tomorrow)}. That's all your own calendar has for tomorrow. Work meetings stay with PM, so ask on the PM dashboard for those.` : 'Nothing is on your own calendar tomorrow. Work meetings stay with PM.';
}

/** The morning card. `system` is what Life gathered for it. */
function card(system, now) {
  const { today, tomorrow } = planned(now), n = night(now);
  const sky = /"today":\{"highF":(-?\d+),"lowF":(-?\d+)/.exec(system), steps = /Higher yesterday's steps goes with lower nightly HRV the next night \(rho -[\d.]+, n=(\d+)/.exec(system);
  const first = tomorrow[0] && `${tomorrow[0].summary} is at ${clock(tomorrow[0].start)} tomorrow`;
  const parts = [
    `**Your day**\n${today.length ? `${named(today)}.` : 'Your own calendar is clear today.'}${first ? ` ${first}.` : ''}${sky ? ` It gets to ${sky[1]}°F and drops to ${sky[2]}°F.` : ''}`,
    n && `**Your body**\n${sleptAnswer(now).split('\n\n').join(' ')}`,
    `**Worth knowing**\n${steps ? `- Over ${steps[1]} nights, your HRV has run lower after the days you walked most. I worked that out from the invented readings.\n` : ''}- This card is scripted, so no model wrote it. The numbers come from the invented data. With a model, I look into what changed before I write.`,
  ];
  return { opening_line: `${n ? `You slept ${length(n.slept)}` : 'Good morning'}${first ? `, and ${first}` : ''}.`, body_markdown: parts.filter(Boolean).join('\n\n'), questions: [] };
}

/** Life's week or month in words, from the trajectory he worked out in code. */
function summary(system) {
  const [, kind] = /writing their (weekly|monthly) summary/.exec(system) ?? [, 'weekly'], span = kind === 'monthly' ? 'month' : 'week';
  const moved = [...system.matchAll(/^- ([\w ]+): median ([\d.]+) ?([a-z]*) \(n=\d+\), ([+-][\d.]+) vs previous — (\w+)/gm)].map(([, what, value, unit, change, verdict]) => ({ what, change: Number(change), verdict, says: `${what}: ${unit === 'min' ? length(Number(value)) : `${value}${unit && unit !== 'steps' ? ` ${unit}` : ''}`}${Number(change) ? ` (${change}${unit === 'min' ? ' minutes' : ''})` : ''}` }));
  const odd = moved.filter((m) => m.verdict !== 'normal');
  return {
    title: moved.length ? (odd.length ? `Your ${span}: ${odd[0].what} moved` : `Your ${span} was a steady one`) : `Your ${span}`,
    sections: [
      { heading: 'What moved', body: moved.length ? `${odd.length ? `Outside your usual range: ${list(odd.map((m) => m.what))}.` : 'Everything stayed inside your usual range.'}\n\n${moved.map((m) => `- ${m.says}`).join('\n')}` : `There isn't enough on record for this ${span} yet.` },
      { heading: 'How this was written', body: 'The words are scripted for the local run. I worked out the numbers, from invented readings.' },
    ],
    script_proposal: { id: '', description: '', why: '', code: '', data_sources: '' },
  };
}

/** An email PM drafts in the operator's name. What it's for is in the request. */
function draft(asked) {
  const greeting = /^- First line: (.+)$/m.exec(asked)?.[1] ?? 'Hi,', close = /^- Sign-off lines: ([^\n]+)\n([^\n]+)/m.exec(asked);
  const title = /^Work (?:completed|in progress): (.+)$/m.exec(asked)?.[1], hours = /Sunday hours/.test(asked);
  const times = [...asked.matchAll(/^\s*(?:\d+\.|[-•])\s*((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]+)$/gm)].map((m) => m[1].trim());
  const said = /work is done|Work completed/.test(asked) ? (hours ? 'The Riverside store page now shows Sunday hours as 10 to 4. Take a look when you have a moment, and tell me if anything else on it needs correcting.' : `This is done: ${title ?? 'the change you asked for'}. Take a look when you have a moment, and tell me if anything needs adjusting.`)
    : /being worked on|Work in progress/.test(asked) ? (hours ? "We're correcting the Sunday hours on the Riverside store page now. I'll write again when the new times are up." : `We're working on this now: ${title ?? 'the change you asked for'}. I'll write again when it's done.`)
      : times.length ? `I could do ${list(times)}. If that suits you, send an invite and I'll confirm it.`
        : /request has been logged/.test(asked) ? (hours ? "Thanks for catching the Sunday hours on the Riverside store page. It's on our list, and I'll write again when the page is right." : "Thanks for sending this over. It's on our list, and I'll write again when there's news.")
          : "Thanks for the note. I have it, and I'll come back to you shortly.";
  return `${greeting}\n\n${said}\n\n${close ? `${close[1]}\n${close[2]}` : 'Best,\nRobin'}`;
}

/** How PM sorts an email. The two invented ones are known; one a visitor writes is sorted by its words. */
function sorted(asked) {
  // The newest message only: an answer in the same thread is no new request.
  const newest = asked.split('**Body:**').at(-1), subject = /\*\*Subject:\*\* *(.+)/.exec(asked)?.[1]?.trim();
  const hours = /Sunday hours/.test(newest), meeting = /30 minutes on Thursday/.test(newest), work = !hours && !meeting && /\b(fix|broken|wrong|missing|update|correct|replace|remove|add)\b/i.test(newest) && subject;
  const task = hours ? { title: 'Correct the Sunday hours on the Riverside store page', description: 'The page says 9 to 5. The hours are now 10 to 4.', priority: 3, tags: ['bug'] }
    : work ? { title: subject.replace(/^(re|fwd?): */i, ''), description: 'Asked for by email. The message is below.', priority: 3, tags: ['request'] } : null;
  return {
    action: task ? 'create' : 'monitor', label: task ? 'Rupert-Bug' : 'Rupert-Monitored', list: task ? 'customer_website' : null, task,
    reasoning: 'Scripted for the local run.', confidence: 'high', urgencyTier: 'low', thread_context: 'new-thread', references_resolved_ticket_id: null,
    meetingRequest: meeting ? { durationMinutes: 30, dateConstraints: 'Thursday afternoon', notes: 'Portal search results' } : null,
  };
}

const dollars = (n) => `$${Number(n).toLocaleString('en-US')}`;
/** Questions the run can answer. The sales one needs Docker: Life asks PM, PM asks the database, Python reads the rows. */
const questions = ['How did I sleep last night?', "What's on tomorrow?", SALES, "What's on the grocery list?"];

/** The answer to one model call, or undefined to have the tool it must use filled in. */
function answers(body, now = Date.now()) {
  const has = (name) => body.tools?.some((t) => t.name === name), system = text(body.system), said = lastSaid(body);
  if (has('write_card')) return { tool: 'write_card', input: card(system, now) };
  if (has('report_summary')) return { tool: 'report_summary', input: summary(system) };
  if (has('finish') && has('get_series')) return { tool: 'finish', input: { finding: 'Inside the usual range.', evidence: 'Scripted for the local run.', today: 'Nothing to change.', confidence: 'low', open_questions: '', ask_operator: null } };
  if (/^Email body \(NO/m.test(said)) return { text: draft(said) };
  if (!body.tools?.length && /meetingRequest/.test(JSON.stringify(body.system ?? ''))) return { text: JSON.stringify(sorted(said)) };
  if (!has('run_inline_python') && !has('find_available_slots')) return undefined;
  if (said.includes(SALES) && has('run_inline_python')) {
    const ran = (body.messages.at(-1)?.content ?? []).filter?.((b) => b.type === 'tool_result');
    if (!ran?.length) return { tool: 'run_inline_python', input: { code: "result = {'rows': inputs['pm']}", data_sources: { pm: 'SELECT client, SUM(total) AS total FROM `demo-rupert-pm.reports.sales` GROUP BY client ORDER BY total DESC' }, inputs: {}, timeout_sec: 30, reason: 'Sales by client' } };
    const rows = [...JSON.stringify(ran[0].content).matchAll(/client\W+(\w+)\W+total\W+(\d+)/g)];
    return { text: rows.length ? `${rows.map(([, client, total]) => `- **${client}:** ${dollars(total)}`).join('\n')}\n\nPM owns that data. I asked him through the Exchange, and I don't keep what he sends.` : "I couldn't get that from PM. Client data questions need Docker and two images: docs/install.md says which." };
  }
  if (has('home_groceries') && /\bgrocer/i.test(said)) {
    const told = (body.messages.at(-1)?.content ?? []).filter?.((b) => b.type === 'tool_result');
    if (!told?.length) return { tool: 'home_groceries', input: {} };
    try {
      const { list, cart } = JSON.parse(text(told[0].content)), names = (rows) => rows.map((r) => `- ${r.name}`).join('\n');
      return { text: `${list.length ? `On the grocery list:\n\n${names(list)}` : 'The grocery list is empty.'}${cart?.items.length ? `\n\nIn the cart:\n\n${names(cart.items)}` : ''}\n\nHome keeps it. I asked him through the Exchange.` };
    } catch { return { text: "I couldn't get the grocery list from Home." }; }
  }
  if (has('run_inline_python') && /\bsle(ep|pt)\b/i.test(said)) return { text: sleptAnswer(now) };
  if (has('run_inline_python') && /\btomorrow\b/i.test(said)) return { text: tomorrowAnswer(now) };
  return { text: has('run_inline_python')
    ? `No model is connected, so I only have scripted answers. Try one of these:\n\n${questions.map((q) => `- ${q}`).join('\n')}\n\nTo ask me anything else, start again with your own key: \`npm run demo -- --model claude\`. That costs money.`
    : 'No model is connected, so I only have scripted answers here. To take a meeting time I offered, answer with its number. To ask anything else, start again with your own key: `npm run demo -- --model claude`. That costs money.' };
}

module.exports = { answers, card, draft, night, questions, sleptAnswer, sorted, summary, tomorrowAnswer };
