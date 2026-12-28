// What npm run demo checks and what the local run says in a model's place, with nothing started.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { answers, night, questions, sleptAnswer, sorted } = require('./answers.cjs');
const { missing } = require('./demo.cjs');
const { claim, listen } = require('./ports.cjs');

const NOON = Date.parse('2026-03-04T17:00:00Z');
const chat = (...said) => ({ system: '', tools: [{ name: 'run_inline_python' }], messages: said.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) });

test('every missing program is named at once, with where to get it', () => {
  assert.deepEqual(missing({ node: 'v22.1.0', java: 'openjdk version "21.0.2" 2024-01-16', firebase: '15.0.0' }), []);
  const need = missing({ node: 'v20.9.0', java: null, firebase: null });
  assert.equal(need.length, 3);
  assert.match(need.join('\n'), /This is v20\.9\.0[^]*adoptium[^]*npm install -g firebase-tools/);
  assert.match(missing({ node: 'v24.0.0', java: 'java version "1.8.0_401"', firebase: '15.0.0' })[0], /Java 21/);
});

test('a taken port is named before anything starts', async () => {
  const other = await listen(net.createServer(), 0), { port } = other.address();
  await assert.rejects(claim({ control: port }), new RegExp(`port ${port}.*--port ${port + 600}`));
  await assert.rejects(listen(net.createServer(), port), /EADDRINUSE/);
  other.close();
});

test('the question asked last is the one answered', () => {
  const slept = sleptAnswer(NOON);
  assert.match(slept, new RegExp(`${night(NOON).hrv} ms`));
  assert.equal(answers(chat(questions[2], 'Harbor: $1', questions[0]), NOON).text, slept);
  assert.equal(answers(chat(questions[0], slept, questions[2]), NOON).tool, 'run_inline_python');
  assert.match(answers(chat('What is the capital of France?'), NOON).text, /only have scripted answers/);
});

test('a draft answers the client and repeats nothing of the request it was made from', () => {
  const asked = 'Write a brief email reply letting the client know their work is done and ready to review.\n\nRules:\n- First line: Hi Lee,\n- Sign-off lines: Best,\nRobin\n---\nWork completed: Swap the banner\n---\n\nEmail body (NO "Subject:" line):';
  const { text } = answers({ system: '', messages: [{ role: 'user', content: asked }] }, NOON);
  assert.match(text, /^Hi Lee,\n\nThis is done: Swap the banner\.[^]*Best,\nRobin$/);
  assert.doesNotMatch(text, /Rules|Subject|Email body/);
});

test('an email a visitor writes becomes a ticket when it asks for work, and an answer never does', () => {
  assert.equal(sorted('**Subject:** Re: Broken map\n**Body:** The map on the contact page is broken').task.title, 'Broken map');
  assert.equal(sorted('**Subject:** Hello\n**Body:** That time works!').task, null);
});
