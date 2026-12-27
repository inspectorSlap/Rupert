// What a whole-swarm check did, in plain words: the flows, each agent's scheduled jobs, and what it never touched.
const { writeFileSync } = require('node:fs');
const { NAMES } = require('./installation.cjs');

const LABEL = { exchange: 'Exchange', life: 'Life', pm: 'PM', home: 'Home', otto: 'Otto' };
const WHAT = { web: 'called over the web', document: 'started by a change in the database', task: 'started from a queue', topic: 'started by a message', schedule: 'scheduled' };
const NEVER = [
  'A real model\'s answers. A stand-in replies, so nothing here says whether an answer is good.',
  'Real mail, calendars, tickets, ring, weather and storage. Stand-ins answer for them.',
  'Cloud permissions, keys and your own settings. The run uses an invented installation.',
  'The phone app, a real tablet, and how any page looks.',
];
const cell = (text) => String(text).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');

/**
 * `flows`: [{ name, passed, error }]. `local`: the run they used, or nothing when it never started. `unconfigured`: jobs that
 * stop because the invented installation leaves their settings out, each with the reason it gives.
 */
function report({ flows, local, unconfigured, error, seconds, commit }) {
  const failed = flows.filter((f) => !f.passed), passed = !error && flows.length > 0 && !failed.length;
  const out = [`# Whole swarm: ${passed ? 'passed' : 'FAILED'}`, '',
    `Every agent together, on invented data, with a stand-in for the model. ${[commit && `Commit ${commit.slice(0, 8)}`, `${Math.round(seconds)} seconds`].filter(Boolean).join(', ')}.`, ''];
  if (error) out.push('The run stopped:', '', '```text', String(error).slice(0, 4000), '```', '');
  if (failed.length) out.push('## What failed', '', ...failed.flatMap((f) => [`**${f.name}**`, '', '```text', String(f.error).slice(0, 4000), '```', '']));
  if (flows.length) out.push('## Flows', '', table(['Flow', 'Result'], flows.map((f) => [f.name, f.passed ? 'passed' : 'FAILED'])), '');
  if (!local) return `${out.join('\n')}\n`;

  const jobs = [...local.jobs.values()], called = new Set(local.calls.map((c) => `${c.agent}/${c.name}`));
  const state = (j) => (!j.runs ? `${j.name} (NOT RUN)` : !j.error ? j.name : unconfigured[j.name]?.test(j.error) ? `${j.name} (stopped, as expected: its setting is left out)` : `${j.name} (FAILED)`);
  out.push('## Scheduled jobs', '', table(['Agent', 'Jobs', 'Each one'], NAMES.map((agent) => {
    const own = jobs.filter((j) => j.agent === agent && j.kind === 'schedule');
    return [LABEL[agent], own.length, own.map(state).join(', ')];
  })), '');

  // Failures no flow looks for: a job the database or a queue started.
  const quiet = local.records.filter((r) => r.kind === 'problem' && !unconfigured[r.title.replace(/ failed$/, '')]?.test(r.detail));
  if (quiet.length) out.push('## Also went wrong', '', table(['Agent', 'What', 'Why'], quiet.map((r) => [LABEL[r.agent] ?? r.agent, r.title, String(r.detail).split('\n')[0]])), '');

  out.push('## Not covered', '', ...NEVER.map((x) => `- ${x}`), '');
  const unused = NAMES.map((agent) => {
    const all = local.agents[agent].functions, missed = all.filter((f) => (f.kind === 'web' ? !called.has(`${agent}/${f.name}`) : !local.jobs.get(`${agent}/${f.name}`)?.runs));
    const by = Object.keys(WHAT).map((kind) => [kind, missed.filter((f) => f.kind === kind).map((f) => f.name)]).filter(([, names]) => names.length);
    return { agent, all: all.length, used: all.length - missed.length, by };
  });
  out.push(`The run used ${unused.reduce((n, a) => n + a.used, 0)} of the agents' ${unused.reduce((n, a) => n + a.all, 0)} functions. Each agent's own tests cover more. Never used here:`, '');
  out.push(table(['Agent', 'Used', 'Never used'], unused.map((a) => [LABEL[a.agent], `${a.used} of ${a.all}`, a.by.map(([kind, names]) => `${WHAT[kind]}: ${names.join(', ')}`).join('; ') || 'none'])));
  return `${out.join('\n')}\n`;
}

const write = (file, what) => writeFileSync(file, report(what), { flag: 'a' });
module.exports = { report, write };
