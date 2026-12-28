// Everything outside this computer, as the agents see it. Mail, calendars, tickets, the ring, weather and storage answer
// from invented data and keep what an agent changes. Whatever an agent sends is written to `record` and goes nowhere.
// A call this file has no answer for is refused and recorded.
const http = require('node:http');
const { createHash, createHmac, randomUUID, sign } = require('node:crypto');
const { answers } = require('./answers.cjs');
const day = require('./day.cjs');
const { listen } = require('./ports.cjs');
const { pretend } = require('./pretend-model.cjs');

const b64 = (value) => Buffer.from(value).toString('base64url');
const json = (body, status = 200) => ({ status, body: JSON.stringify(body), type: 'application/json' });
const missing = (what) => json({ error: { code: 404, message: `${what} not found`, status: 'NOT_FOUND' } }, 404);

/** The parts of a raw message an operator would want to see. */
function readMime(raw) {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const split = text.search(/\r?\n\r?\n/);
  const headers = {};
  for (const line of text.slice(0, split).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
      .replace(/=\?utf-8\?b\?([^?]*)\?=\s*/gi, (_, v) => Buffer.from(v, 'base64').toString('utf8'));
  }
  let body = text.slice(split).trim();
  const boundary = /boundary="?([^";]+)/i.exec(headers['content-type'] ?? '')?.[1];
  let encoding = headers['content-transfer-encoding'];
  if (boundary) {
    const part = body.split(`--${boundary}`).find((p) => /content-type:\s*text\/(plain|html)/i.test(p)) ?? '';
    encoding = /content-transfer-encoding:\s*(\S+)/i.exec(part)?.[1];
    body = part.slice(part.search(/\r?\n\r?\n/)).trim();
  }
  if (/base64/i.test(encoding ?? '')) body = Buffer.from(body, 'base64').toString('utf8');
  if (/quoted-printable/i.test(encoding ?? '')) body = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
  return { headers, body: body.replace(/<br\s*\/?>|<\/(p|div)>/gi, '\n').replace(/<[^>]+>/g, '').trim() };
}

class Mailbox {
  constructor(email) { this.email = email; this.messages = new Map(); this.history = []; this.labels = new Map(); this.cursor = 1000; }
  add({ from, to = this.email, cc, subject, body, threadId, labels = ['INBOX', 'UNREAD'], at = Date.now() }) {
    const id = randomUUID().replaceAll('-', '').slice(0, 16);
    const headers = Object.entries({ From: from, To: to, Cc: cc, Subject: subject, Date: new Date(at).toUTCString(), 'Message-ID': `<${id}@local.example>` })
      .filter(([, value]) => value).map(([name, value]) => ({ name, value }));
    const message = {
      id, threadId: threadId || id, labelIds: labels, snippet: body.slice(0, 120), historyId: String(++this.cursor), internalDate: String(at), sizeEstimate: body.length,
      payload: { mimeType: 'text/plain', headers, body: { size: body.length, data: b64(body) } },
    };
    this.messages.set(id, message);
    this.history.push({ id: message.historyId, messages: [{ id, threadId: message.threadId }], messagesAdded: [{ message: { id, threadId: message.threadId, labelIds: labels } }] });
    return message;
  }
  find(q = '', labelIds = []) {
    const words = q.toLowerCase();
    const days = /newer_than:(\d+)d/.exec(words)?.[1];
    const from = [...words.matchAll(/(?:^|[\s(])from:\(?([^\s)]+)/g)].map((m) => m[1]);
    const box = /\bin:(inbox|sent|spam|draft)/.exec(words)?.[1].toUpperCase();
    return [...this.messages.values()].reverse().filter((m) => {
      const sender = m.payload.headers.find((h) => h.name === 'From').value.toLowerCase();
      return labelIds.every((l) => m.labelIds.includes(l)) && (!box || m.labelIds.includes(box)) && (!days || Number(m.internalDate) > Date.now() - days * day.DAY) && (!from.length || from.some((f) => sender.includes(f)));
    });
  }
}

class World {
  /** `inside` maps an agent's host name to its local port. `operator` names the two accounts. */
  constructor({ operator, inside, privateKey, certificate, model, record, lensUrl, runTask, ticketSecret }) {
    Object.assign(this, { ticketSecret, inside, privateKey, certificate, model, record, lensUrl, runTask });
    this.mail = { work: new Mailbox(operator.work), personal: new Mailbox(operator.personal) };
    this.calendar = { work: new Map(), personal: new Map() };
    this.files = new Map();
    this.timers = new Set();
    this.hooks = [];
    this.secrets = new Map();
    this.lists = new Map();
    this.tasks = new Map();
    for (const [name, items] of Object.entries(day.events(Date.now()))) for (const e of items) this.addEvent(name, { summary: e.summary, start: { dateTime: day.iso(e.start) }, end: { dateTime: day.iso(e.end) }, attendees: e.attendees.map((email) => ({ email, responseStatus: 'accepted' })) });
    for (const list of Object.values(day.tickets)) {
      this.lists.set(list.id, { id: list.id, name: list.name });
      for (const [name, status] of list.tasks) this.addTask(list.id, { name, status });
    }
  }

  addEvent(account, event) {
    const id = event.id ?? randomUUID().replaceAll('-', '');
    const { email } = this.mail[account];
    const full = { kind: 'calendar#event', id, status: 'confirmed', iCalUID: `${id}@local.example`, etag: '"1"', created: day.iso(Date.now()), updated: day.iso(Date.now()), htmlLink: `https://calendar.google.com/event?eid=${id}`, organizer: { email, self: true }, creator: { email, self: true }, ...event };
    this.calendar[account].set(id, full);
    return full;
  }

  addTask(listId, { name, status = 'to do', description = '', ...rest }) {
    const id = `loc${randomUUID().replaceAll('-', '').slice(0, 6)}`;
    const task = {
      id, name, description, text_content: description, status: { status, color: '#87909e', type: /closed|complete/.test(status) ? 'closed' : 'open' }, date_created: String(Date.now()), date_updated: String(Date.now()), date_closed: null, due_date: rest.due_date ? String(rest.due_date) : null,
      assignees: [], tags: (rest.tags ?? []).map((t) => (typeof t === 'string' ? { name: t } : t)), priority: rest.priority ? { id: String(rest.priority), priority: ['', 'urgent', 'high', 'normal', 'low'][rest.priority] } : null,
      creator: { id: 1, username: 'Robin Ellis', email: this.mail.work.email }, comments: [], attachments: [], custom_fields: [], linked_tasks: [], subtasks: [], checklists: [], list: { id: listId, name: this.lists.get(listId)?.name ?? listId }, folder: { id: '1', name: 'Tideline' }, space: { id: '1' }, url: `https://app.clickup.com/t/${id}`,
    };
    this.tasks.set(id, task);
    return task;
  }

  identityToken(email, aud) {
    const iat = Math.floor(Date.now() / 1000);
    const text = `${b64(JSON.stringify({ kid: 'local', alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify({ iss: 'https://accounts.google.com', sub: createHash('sha256').update(email).digest('hex').slice(0, 21), azp: email, email, email_verified: true, iat, exp: iat + 3600, aud }))}`;
    return `${text}.${sign('RSA-SHA256', Buffer.from(text), this.privateKey).toString('base64url')}`;
  }

  listen(port) {
    this.server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const agent = String(req.headers['x-local-agent'] ?? 'unknown'), full = String(req.headers['x-local-url'] ?? '');
      let reply;
      try {
        const raw = Buffer.concat(chunks);
        reply = await this.answer({ agent, url: new URL(full), method: req.method, headers: req.headers, raw, text: raw.toString('utf8') });
      } catch (err) {
        reply = json({ error: { message: `Local world failed: ${err?.message ?? err}` } }, 500);
        this.record({ agent, kind: 'problem', title: `The stand-in for ${full.split('?')[0]} failed`, detail: String(err?.stack ?? err) });
      }
      if (!reply) {
        const said = full.startsWith('socket:') ? full : `${req.method} ${full.split('?')[0]}`;
        this.record({ agent, kind: 'refused', title: said, detail: Buffer.concat(chunks).toString('utf8').slice(0, 2000) });
        reply = json({ error: { code: 503, message: 'Refused: the local run has no stand-in for this address' } }, 503);
      }
      res.writeHead(reply.status, { 'content-type': reply.type ?? 'application/json', ...reply.headers });
      res.end(reply.body ?? '');
    });
    return listen(this.server, port);
  }

  async pass(call, origin) {
    const headers = Object.fromEntries(Object.entries(call.headers).filter(([k]) => !/^(host|connection|content-length|transfer-encoding|accept-encoding|x-local-)/.test(k)));
    const res = await fetch(new URL(call.url.pathname + call.url.search, origin), { method: call.method, headers, body: ['GET', 'HEAD'].includes(call.method) ? undefined : call.raw, redirect: 'manual' });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') ?? undefined };
  }

  account(call) { return /personal/.test(String(call.headers.authorization)) ? 'personal' : 'work'; }

  async answer(call) {
    const { url, text } = call;
    const host = url.hostname, path = url.pathname;
    const body = () => (text ? JSON.parse(text) : {});
    if (this.inside[host]) return this.pass(call, `http://127.0.0.1:${this.inside[host]}`);
    if (this.lensUrl && host === 'lens.rupert.test') return this.pass(call, this.lensUrl);
    if (host === 'api.anthropic.com') return this.claude(call, body());
    if (host === 'python.rupert.test') return this.python(call);
    if (host === 'metadata.google.internal' && path.endsWith('/default/identity')) return { status: 200, type: 'text/plain', body: this.identityToken(`runtime@demo-rupert-${call.agent}.iam.gserviceaccount.com`, call.url.searchParams.get('audience')) };
    if (host === 'oauth2.googleapis.com' || ['/oauth2/v4/token', '/o/oauth2/token'].includes(path)) return this.token(call);
    if (path === '/oauth2/v1/certs') return { ...json({ local: this.certificate }), headers: { 'cache-control': 'public, max-age=3600' } };
    if (host === 'iamcredentials.googleapis.com') {
      const email = decodeURIComponent(/serviceAccounts\/([^:]+):/.exec(path)[1]);
      if (path.endsWith(':generateIdToken')) return json({ token: this.identityToken(email, body().audience) });
      return json({ accessToken: `local.sa.${email}`, expireTime: day.iso(Date.now() + day.HOUR) });
    }
    if (path.startsWith('/gmail/v1/') || path.startsWith('/upload/gmail/v1/')) return this.gmail(call, body);
    if (path.startsWith('/calendar/v3/')) return this.calendars(call, body);
    if (host === 'people.googleapis.com') return json({ results: [] });
    if (host === 'secretmanager.googleapis.com') return this.secretManager(call, body);
    if (host === 'storage.googleapis.com' || path.startsWith('/storage/v1/')) return this.storage(call);
    if (host === 'api.clickup.com') return this.clickup(call, body);
    if (host === 'bigquery.googleapis.com' && this.bigquery) return this.warehouse(call, body);
    if (host === 'chat.googleapis.com') {
      this.record({ agent: call.agent, kind: 'chat message', title: `Chat message to ${path.split('/messages')[0].replace('/v1/', '')}`, detail: body().text ?? text });
      return json({ name: `${path.replace('/v1/', '')}/local-${Date.now()}` });
    }
    if (host === 'partner.ultrahuman.com') return json(day.ringDay(url.searchParams.get('date')));
    if (host === 'api.openweathermap.org') return json(day.weather(Date.now()));
    if (host === 'api.weather.gov') return json({ type: 'FeatureCollection', features: [] });
    if (host === 'services.swpc.noaa.gov' && day.solar[path]) return json(day.solar[path](Date.now()));
    if (host === 'telemetry.googleapis.com') return json({});
    if (host === 'cloudtasks.googleapis.com') return this.task(call, body);
    if (host.endsWith('aiplatform.googleapis.com') && path.endsWith(':predict')) return json({ predictions: body().instances.map(({ content }) => ({ embeddings: { values: this.embedding(content), statistics: { token_count: content.length / 4, truncated: false } } })) });
    return undefined;
  }

  async claude(call, body) {
    if (call.method === 'GET' && this.model.kind !== 'claude') return json({ data: [{ type: 'model', id: 'local', display_name: 'Local', created_at: day.iso(0) }], has_more: false, first_id: 'local', last_id: 'local' });
    if (this.model.kind === 'claude') {
      const reply = await this.pass({ ...call, headers: { ...call.headers, 'x-api-key': this.model.key } }, 'https://api.anthropic.com');
      const usage = reply.status === 200 ? JSON.parse(reply.body.toString('utf8')).usage : undefined;
      if (call.method === 'POST') this.record({ agent: call.agent, kind: 'model call', title: `${body.model}, answered by Claude`, detail: JSON.stringify(usage ?? reply.body.toString('utf8').slice(0, 500)) });
      return reply;
    }
    if (this.model.kind !== 'pretend') return undefined;
    const reply = pretend(body, this.model.scripted ?? answers);
    this.record({ agent: call.agent, kind: 'model call', title: `${body.model}, scripted answer`, detail: JSON.stringify(reply.content).slice(0, 4000) });
    return json(reply);
  }

  /** Same words, same numbers: enough to look up similar mail, with no meaning in it. */
  embedding(text) {
    const values = new Array(768).fill(0);
    for (const word of String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) values[createHash('md5').update(word).digest().readUInt16BE(0) % 768] += 1;
    const length = Math.hypot(...values) || 1;
    return values.map((v) => v / length);
  }

  /** A job for later. It runs here if it falls due while the local run is up. */
  task(call, body) {
    const queue = /\/queues\/([^/]+)/.exec(call.url.pathname)?.[1];
    if (call.method !== 'POST') return json({});
    const { task } = body(), due = Date.parse(task.scheduleTime ?? '') || Date.now(), wait = Math.max(0, due - Date.now());
    const payload = JSON.parse(Buffer.from(task.httpRequest.body, 'base64').toString('utf8')).data;
    this.record({ agent: call.agent, kind: 'job for later', title: `${queue} at ${new Date(due).toLocaleString()}`, detail: JSON.stringify(payload) });
    if (wait < day.DAY) this.timers.add(setTimeout(() => this.runTask(call.agent, queue, payload), wait));
    return json({ name: task.name ?? `${call.url.pathname.replace('/v2/', '')}/${randomUUID()}`, scheduleTime: day.iso(due), createTime: day.iso(Date.now()) });
  }

  token({ text }) {
    const form = text.startsWith('{') ? new Map(Object.entries(JSON.parse(text))) : new URLSearchParams(text);
    if (form.get('grant_type') === 'refresh_token') return json({ access_token: `local.${form.get('client_id')}`, token_type: 'Bearer', expires_in: 3600, scope: 'local' });
    const claims = JSON.parse(Buffer.from(String(form.get('assertion')).split('.')[1], 'base64url').toString('utf8'));
    if (claims.target_audience) return json({ id_token: this.identityToken(claims.iss, claims.target_audience) });
    return json({ access_token: `local.sa.${claims.iss}`, token_type: 'Bearer', expires_in: 3600 });
  }

  gmail(call, body) {
    const account = this.account(call), box = this.mail[account], q = call.url.searchParams;
    const [, kind = '', id, action, part] = /\/users\/[^/]+\/?([^/]*)\/?([^/]*)\/?([^/]*)\/?([^/]*)$/.exec(call.url.pathname) ?? [];
    const ref = ({ id: messageId, threadId }) => ({ id: messageId, threadId });
    const keep = (raw, labels, threadId) => {
      const { headers, body: words } = readMime(raw);
      return [box.add({ from: headers.from ?? box.email, to: headers.to, cc: headers.cc, subject: headers.subject ?? '', body: words, threadId, labels }), headers, words];
    };
    const rawOf = () => (call.headers['content-type']?.includes('message/rfc822') ? { raw: b64(call.raw) } : body());
    const note = (what, headers, words) => this.record({ agent: call.agent, kind: what, title: `To ${headers.to ?? 'nobody'}: ${headers.subject ?? '(no subject)'}`, detail: `${headers.cc ? `Cc ${headers.cc}\n` : ''}${words}` });
    if (kind === 'profile') return json({ emailAddress: box.email, messagesTotal: box.messages.size, threadsTotal: box.messages.size, historyId: String(box.cursor) });
    if (kind === 'watch') return json({ historyId: String(box.cursor), expiration: String(Date.now() + 7 * day.DAY) });
    if (kind === 'history') {
      const label = q.get('labelId');
      return json({ historyId: String(box.cursor), history: box.history.filter((h) => Number(h.id) > Number(q.get('startHistoryId')) && (!label || h.messagesAdded[0].message.labelIds.includes(label))) });
    }
    if (kind === 'labels') {
      if (call.method === 'POST') { const label = { id: `Label_${box.labels.size + 1}`, type: 'user', ...body() }; box.labels.set(label.id, label); return json(label); }
      return json({ labels: [...['INBOX', 'SENT', 'DRAFT', 'SPAM', 'UNREAD'].map((l) => ({ id: l, name: l, type: 'system' })), ...box.labels.values()] });
    }
    if (kind === 'drafts') {
      if (call.method === 'POST') {
        const { message } = body();
        const [saved, headers, words] = keep(message.raw, ['DRAFT'], message.threadId);
        note('email draft', headers, words);
        return json({ id: `draft-${saved.id}`, message: ref(saved) });
      }
      if (call.method === 'DELETE') { box.messages.delete(id.replace('draft-', '')); return { status: 204 }; }
      const drafts = box.find('', ['DRAFT']).map((m) => ({ id: `draft-${m.id}`, message: id ? m : ref(m) }));
      return id ? json(drafts.find((d) => d.id === id) ?? {}) : json({ drafts });
    }
    if (kind === 'messages' && id === 'send') {
      const { raw, threadId } = rawOf();
      const [saved, headers, words] = keep(raw, ['SENT'], threadId);
      note('email sent', headers, words);
      return json({ ...ref(saved), labelIds: ['SENT'] });
    }
    if (kind === 'messages' && !id) { const found = box.find(q.get('q') ?? '', q.getAll('labelIds')); return json({ messages: found.slice(0, Number(q.get('maxResults') ?? 100)).map(ref), resultSizeEstimate: found.length }); }
    if (kind === 'messages') {
      const message = box.messages.get(id);
      if (!message) return missing('Message');
      if (action === 'attachments') return json({ attachmentId: part, size: 0, data: '' });
      if (action === 'modify' || action === 'trash') {
        const { addLabelIds = [], removeLabelIds = [] } = action === 'trash' ? { addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] } : body();
        message.labelIds = [...new Set([...message.labelIds, ...addLabelIds])].filter((l) => !removeLabelIds.includes(l));
      }
      return json(message);
    }
    if (kind === 'threads') {
      const messages = [...box.messages.values()].filter((m) => m.threadId === id);
      return messages.length ? json({ id, historyId: String(box.cursor), messages }) : missing('Thread');
    }
    return undefined;
  }

  calendars(call, body) {
    const account = this.account(call), events = this.calendar[account], q = call.url.searchParams, path = call.url.pathname.replace('/calendar/v3', '');
    const { email } = this.mail[account];
    const when = (e, edge) => Date.parse(e[edge]?.dateTime ?? e[edge]?.date);
    const note = (title, e) => this.record({ agent: call.agent, kind: 'calendar', title: `${title}: ${e.summary ?? '(no title)'}`, detail: `${e.start?.dateTime ?? e.start?.date} to ${e.end?.dateTime ?? e.end?.date}\n${(e.attendees ?? []).map((a) => a.email).join(', ')}\n${e.description ?? ''}` });
    const withMeet = (e) => {
      const { createRequest } = e.conferenceData ?? {};
      if (!createRequest || createRequest.status) return;
      const uri = 'https://meet.google.com/loc-alru-npt';
      Object.assign(e, { hangoutLink: uri, conferenceData: { conferenceId: 'loc-alru-npt', conferenceSolution: { key: { type: 'hangoutsMeet' }, name: 'Google Meet' }, entryPoints: [{ entryPointType: 'video', uri }], createRequest: { ...createRequest, status: { statusCode: 'success' } } } });
    };
    if (path === '/users/me/settings/timezone') return json({ kind: 'calendar#setting', id: 'timezone', value: day.zone });
    if (path.startsWith('/users/me/calendarList')) return json({ items: [{ id: email, summary: `${account} calendar`, primary: true, accessRole: 'owner', selected: true, timeZone: day.zone }] });
    if (path === '/freeBusy') {
      const { timeMin, timeMax, items = [] } = body();
      const busy = [...events.values()].filter((e) => when(e, 'end') > Date.parse(timeMin) && when(e, 'start') < Date.parse(timeMax)).map((e) => ({ start: e.start.dateTime, end: e.end.dateTime }));
      return json({ timeMin, timeMax, calendars: Object.fromEntries(items.map(({ id }) => [id, { busy: [email, 'primary'].includes(id) ? busy : [] }])) });
    }
    if (path.endsWith('/watch')) return json({ id: body().id, resourceId: 'local', expiration: String(Date.now() + 7 * day.DAY) });
    if (path === '/channels/stop') return { status: 204 };
    const [, id] = /\/events\/?([^/]*)$/.exec(path) ?? [];
    if (id === undefined) return json({ id: email, summary: `${account} calendar`, timeZone: day.zone });
    if (!id && call.method === 'POST') {
      const made = this.addEvent(account, body());
      withMeet(made);
      note('Event added', made);
      return json(made);
    }
    if (!id) {
      const min = Date.parse(q.get('timeMin') ?? '1970-01-01'), max = Date.parse(q.get('timeMax') ?? '2100-01-01'), words = (q.get('q') ?? '').toLowerCase();
      const tagged = q.getAll('privateExtendedProperty').map((p) => p.split('='));
      const items = [...events.values()].filter((e) => when(e, 'end') > min && when(e, 'start') < max && (!words || JSON.stringify(e).toLowerCase().includes(words)) && tagged.every(([key, value]) => e.extendedProperties?.private?.[key] === value)).sort((a, b) => when(a, 'start') - when(b, 'start'));
      return json({ kind: 'calendar#events', summary: email, timeZone: day.zone, items: items.slice(0, Number(q.get('maxResults') ?? 250)), nextSyncToken: 'local' });
    }
    const event = events.get(id);
    if (!event) return missing('Event');
    if (call.method === 'DELETE') { events.delete(id); note('Event removed', event); return { status: 204 }; }
    if (['PATCH', 'PUT'].includes(call.method)) { Object.assign(event, body(), { updated: day.iso(Date.now()) }); withMeet(event); note('Event changed', event); }
    return json(event);
  }

  /** ClickUp tells PM that a ticket changed, signed the way ClickUp signs it. */
  async tell(event, taskId) {
    const hook = this.hooks.find((h) => h.events.includes(event));
    if (!hook) return;
    const text = JSON.stringify({ event, task_id: taskId, webhook_id: hook.id }), { hostname, pathname } = new URL(hook.endpoint);
    const reply = await fetch(`http://127.0.0.1:${this.inside[hostname]}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': createHmac('sha256', this.ticketSecret).update(text).digest('hex') }, body: text }).catch((err) => ({ ok: false, status: err.message }));
    if (!reply.ok) this.record({ agent: 'pm', kind: 'problem', title: 'PM refused a ticket event', detail: String(reply.status) });
  }

  /** Someone moves a ticket in ClickUp. */
  async moveTicket(id, status) {
    const task = this.tasks.get(id);
    if (!task) throw new Error('No such ticket');
    task.status = { ...task.status, status, type: /closed|complete/.test(status) ? 'closed' : 'open' };
    task.date_updated = String(Date.now());
    await this.tell('taskStatusUpdated', id);
  }

  clickup(call, body) {
    const path = call.url.pathname.replace('/api/v2', '');
    const note = (title, detail) => this.record({ agent: call.agent, kind: 'ticket', title, detail });
    let m;
    if (path === '/team') return json({ teams: [{ id: '100000001', name: 'Northstar Studio', members: [{ user: { id: 1, username: 'Robin Ellis', email: this.mail.work.email } }] }] });
    if (/^\/team\/[^/]+\/webhook$/.test(path)) {
      const team = path.split('/')[2];
      if (call.method !== 'POST') return json({ webhooks: this.hooks.filter((h) => h.team === team) });
      const hook = { id: randomUUID(), team, ...body(), health: { status: 'active', fail_count: 0 } };
      this.hooks.push(hook);
      return json({ id: hook.id, webhook: { ...hook, secret: this.ticketSecret } });
    }
    if (/^\/team\/[^/]+\/task$/.test(path)) return json({ tasks: [...this.tasks.values()], last_page: true });
    if ((m = /^\/list\/([^/]+)\/task$/.exec(path))) {
      if (call.method !== 'POST') return json({ tasks: Number(call.url.searchParams.get('page') ?? 0) ? [] : [...this.tasks.values()].filter((t) => t.list.id === m[1]), last_page: true });
      const asked = body(), task = this.addTask(m[1], { ...asked, description: asked.markdown_description ?? asked.description ?? '' });
      note(`Ticket created in ${task.list.name}: ${task.name}`, task.description);
      return json(task);
    }
    if ((m = /^\/list\/([^/]+)$/.exec(path))) return this.lists.has(m[1]) ? json({ ...this.lists.get(m[1]), statuses: day.listStatuses(m[1]) }) : missing('List');
    if ((m = /^\/task\/([^/]+)\/?(.*)$/.exec(path))) {
      const task = this.tasks.get(m[1]);
      if (!task) return missing('Task');
      if (m[2] === 'comment') {
        if (call.method !== 'POST') return json({ comments: task.comments });
        const comment = { id: String(Date.now()), comment_text: body().comment_text ?? '', date: String(Date.now()), user: { username: 'Robin Ellis' } };
        task.comments.push(comment);
        note(`Comment on ${task.name}`, comment.comment_text);
        this.tell('taskCommentPosted', task.id);
        return json(comment);
      }
      if (m[2] === 'attachment') { note(`File attached to ${task.name}`, `${call.raw.length} bytes`); return json({ id: randomUUID(), url: 'https://files.example/local' }); }
      if (m[2]) { note(`${call.method} ${m[2]} on ${task.name}`, call.text); return json({ task }); }
      if (call.method === 'DELETE') { this.tasks.delete(task.id); note(`Ticket deleted: ${task.name}`, ''); this.tell('taskDeleted', task.id); return { status: 204 }; }
      if (call.method === 'PUT') {
        const { status, ...changes } = body();
        Object.assign(task, changes, status ? { status: { ...task.status, status } } : {});
        note(`Ticket changed: ${task.name}`, call.text);
        this.tell(status ? 'taskStatusUpdated' : 'taskUpdated', task.id);
      }
      return json(task);
    }
    return undefined;
  }

  secretManager(call, body) {
    const path = call.url.pathname.replace('/v1/', '');
    const [, secret, rest = ''] = /^(projects\/[^/]+\/secrets\/[^/:]+)(.*)$/.exec(path) ?? [];
    if (!secret) return undefined;
    const versions = this.secrets.get(secret) ?? [];
    if (rest === ':addVersion') {
      const made = { name: `${secret}/versions/${versions.length + 1}`, createTime: day.iso(Date.now()), state: 'ENABLED', data: body().payload.data };
      this.secrets.set(secret, [...versions, made]);
      return json({ name: made.name, state: made.state });
    }
    if (rest === '/versions') return json({ versions: versions.filter((v) => v.state === 'ENABLED').map(({ data, ...v }) => v) });
    const [, number, action] = /^\/versions\/([^:]+):(\w+)$/.exec(rest) ?? [];
    const version = number === 'latest' ? versions.at(-1) : versions[Number(number) - 1];
    if (!version) return missing('Secret');
    if (action === 'disable') { version.state = 'DISABLED'; return json({ name: version.name, state: version.state }); }
    return json({ name: version.name, payload: { data: version.data } });
  }

  storage(call) {
    const { pathname: path, searchParams: q } = call.url;
    const describe = (key) => { const [bucket, ...name] = key.split('/'); const { bytes, type, at } = this.files.get(key); return { kind: 'storage#object', id: key, bucket, name: name.join('/'), contentType: type, size: String(bytes.length), updated: at, timeCreated: at, generation: '1', metageneration: '1' }; };
    const save = (key, bytes, type) => {
      this.files.set(key, { bytes, type, at: day.iso(Date.now()) });
      this.record({ agent: call.agent, kind: 'file saved', title: key, detail: bytes.toString('utf8').slice(0, 20_000) });
      return json(describe(key));
    };
    let m;
    if ((m = /^\/upload\/storage\/v1\/b\/([^/]+)\/o$/.exec(path))) {
      if (q.get('uploadType') !== 'multipart') return save(`${m[1]}/${q.get('name')}`, call.raw, call.headers['content-type']);
      const boundary = /boundary="?([^";]+)/.exec(call.headers['content-type'])[1];
      const [, about, content] = call.raw.toString('latin1').split(`--${boundary}`);
      const meta = JSON.parse(Buffer.from(about.slice(about.indexOf('\r\n\r\n') + 4), 'latin1').toString('utf8'));
      return save(`${m[1]}/${q.get('name') ?? meta.name}`, Buffer.from(content.slice(content.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''), 'latin1'), meta.contentType ?? 'application/octet-stream');
    }
    if ((m = /^\/(?:download\/)?storage\/v1\/b\/([^/]+)\/o\/(.+)$/.exec(path))) {
      const key = `${m[1]}/${decodeURIComponent(m[2])}`, file = this.files.get(key);
      if (!file) return missing('File');
      if (call.method === 'DELETE') { this.files.delete(key); return { status: 204 }; }
      return q.get('alt') === 'media' ? { status: 200, body: file.bytes, type: file.type } : json(describe(key));
    }
    if ((m = /^\/storage\/v1\/b\/([^/]+)\/o$/.exec(path))) return json({ kind: 'storage#objects', items: [...this.files.keys()].filter((k) => k.startsWith(`${m[1]}/${q.get('prefix') ?? ''}`)).map(describe) });
    if ((m = /^\/storage\/v1\/b\/([^/]+)$/.exec(path))) return json({ kind: 'storage#bucket', id: m[1], name: m[1], iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } } });
    return undefined;
  }

  /** Client data questions go to a BigQuery emulator. It can't price a query, so that step is answered here. */
  async warehouse(call, body) {
    const asked = call.method === 'POST' ? body() : {};
    const query = asked.configuration?.query?.query;
    if (!asked.configuration?.dryRun) {
      // The emulator reads parameter values as text only, which is how the real API documents them.
      const texts = (v) => (Array.isArray(v) ? v.map(texts) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'value' && typeof x === 'number' ? String(x) : texts(x)])) : v);
      return this.pass(call.text.includes('"queryParameters"') ? { ...call, text: JSON.stringify(texts(asked)), raw: Buffer.from(JSON.stringify(texts(asked))) } : call, this.bigquery);
    }
    const tables = [...query.matchAll(/`([\w-]+)\.(\w+)\.(\w+)`/g)].map(([, projectId, datasetId, tableId]) => ({ projectId, datasetId, tableId }));
    const first = query.replace(/--.*$/gm, '').trim().split(/\s+/)[0].toUpperCase();
    const statementType = /;\s*\S/.test(query) ? 'SCRIPT' : first === 'WITH' ? 'SELECT' : first;
    return json({ statistics: { totalBytesProcessed: '1000', query: { statementType, totalBytesProcessed: '1000', referencedTables: statementType === 'SCRIPT' ? [] : tables } } });
  }

  /** Runs in the same locked container as the other checks: no network, no privileges, thrown away after. */
  async python(call) {
    const { execFile } = require('node:child_process');
    const code = "import json,sys\nfrom runner import execute\nj=json.load(sys.stdin)\nprint(json.dumps(execute(j['code'],j['inputs'],j.get('mode','inline'),j['timeoutSec'])))";
    return new Promise((done) => {
      const child = execFile('docker', ['run', '--rm', '--pull=never', '-i', '--network=none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user', '65534:65534', '--memory=1g', '--cpus=1', '--pids-limit=64', '-e', 'OPENBLAS_NUM_THREADS=1', '-e', 'PYTHONDONTWRITEBYTECODE=1', 'rupert-life-compute:local', 'python', '-c', code], { maxBuffer: 50e6, timeout: 600_000 }, (err, stdout, stderr) => {
        if (!err) return done({ status: 200, body: stdout, type: 'application/json' });
        this.record({ agent: call.agent, kind: 'problem', title: 'The Python worker did not run', detail: String(stderr || err.message) });
        return done(json({ error: 'Python worker unavailable' }, 503));
      });
      child.stdin.on('error', () => {}).end(call.text); // it ended before it read this; the callback says why
    });
  }
}
module.exports = { World, readMime };
