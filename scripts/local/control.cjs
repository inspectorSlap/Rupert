// The control page: what the agents sent, their jobs and their logs, with buttons to make things happen.
const http = require('node:http');
const { questions } = require('./answers.cjs');
const { listen } = require('./ports.cjs');

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rupert, local run</title>
<style>
:root{color-scheme:light dark;--line:color-mix(in srgb,currentColor 18%,transparent);--soft:color-mix(in srgb,currentColor 65%,transparent)}
body{font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1000px;padding:24px 20px 80px}h1{font-size:22px;margin:0}h2{font-size:17px;margin:32px 0 8px}
p,ol{margin:6px 0;color:var(--soft)}ol{padding-left:20px}a{color:inherit}button,input,select,textarea{font:inherit;padding:7px 12px;border:1px solid var(--line);border-radius:7px;background:transparent;color:inherit}
button{cursor:pointer}button:disabled{opacity:.5}textarea{width:100%;box-sizing:border-box;min-height:80px}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}.row input{flex:1;min-width:220px}
details{border-top:1px solid var(--line);padding:9px 0}summary{cursor:pointer;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;margin:8px 0 0}
.k{display:inline-block;min-width:112px;color:var(--soft)}.t{margin-left:12px;white-space:nowrap;color:var(--soft)}[hidden]{display:none!important}.bad{color:light-dark(#b3261e,#ff8a80)}#said{min-height:22px}
</style>
<h1>Rupert, running on this computer</h1><p id="about"></p>
<h2>Start here</h2><ol data-for="life"><li>Press <b>Wake up</b>. The invented phone reports steps, Rupert sees the night is over, and the morning card goes out.</li><li>Open Rupert's app from the line above to read it. Its sign-in button needs no Google account here. The health light is red until just after you wake up: until then he has a night with no morning.</li><li>Ask him: <span id="ask"></span></li></ol><p data-for="pm">Send <b>a bug report</b> and it becomes a ticket. Move that ticket to "complete", and PM drafts the reply to the client.</p>
<h2>Make something happen</h2>
<div class="row"><button data-do="wake" data-for="life">Wake up</button><button data-do="mail" data-n="0" data-for="pm">Email: a bug report</button><button data-do="mail" data-n="1" data-for="pm">Email: a meeting request</button><button data-do="kiosk" data-for="otto">Get a setup code for the kiosk</button></div>
<details data-for="pm"><summary>Write your own email to the work mailbox</summary><div class="row"><input id="from" value="Maya Lin <maya.lin@harbor.example>" aria-label="From"><input id="subject" placeholder="Subject" aria-label="Subject"></div><textarea id="body" placeholder="Message" aria-label="Message"></textarea><div class="row"><button data-do="write">Deliver it</button></div></details>
<div class="row" data-for="pm"><select id="ticket" aria-label="Ticket"></select><select id="status" aria-label="New status"></select><button data-do="ticket">Move this ticket</button></div>
<div class="row"><select id="job" aria-label="Scheduled job"></select><button data-do="job">Run this job now</button></div><p id="said" role="status"></p>
<h2>What Rupert sent or changed</h2><p>None of this left the computer.</p><div id="out"></div>
<h2>Problems and refused calls</h2><div id="bad"></div>
<h2>Model calls</h2><div id="model"></div>
<h2>Logs</h2><div class="row"><select id="which" aria-label="Log"></select><button data-do="log">Show</button></div><pre id="log"></pre>
<script>
const $=id=>document.getElementById(id),el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
const drawn={};
function list(id,items,empty){const key=items.map(i=>i.key).join();if(drawn[id]===key)return;drawn[id]=key;const open=new Set([...$(id).querySelectorAll('details[open]')].map(d=>d.dataset.key));
 $(id).replaceChildren(...(items.length?items.map(i=>{const d=el('details'),s=el('summary');d.dataset.key=i.key;d.open=open.has(i.key);s.append(el('span','k',i.kind),el('span',i.bad?'bad':'',i.title),el('span','t',new Date(i.at).toLocaleTimeString()));d.append(s,el('pre','',i.detail||'Nothing more'));return d}):[el('p','',empty)]))}
async function refresh(){const s=await (await fetch('/state')).json();
 const link=(agent,text,href,after)=>s.agents.includes(agent)?[' ',Object.assign(el('a','',text),{href,target:'_blank'}),after]:[];
 $('about').replaceChildren('Model: '+s.model+'.',...link('life',"Open Rupert's app",s.web,' (sign in as '+s.personal+').'),...link('pm','Open the PM dashboard',s.pmWeb,' (sign in as '+s.work+').'),...link('otto',"Open Otto's kiosk",s.kiosk,' (it asks for a setup code).'));
 document.querySelectorAll('[data-for]').forEach(e=>{e.hidden=!e.dataset.for.split(' ').every(a=>s.agents.includes(a))});

 const t=s.tickets.map(x=>x.id+x.title).join();if(drawn.ticket!==t){drawn.ticket=t;const v=$('ticket').value;$('ticket').replaceChildren(...s.tickets.map(x=>new Option(x.title,x.id)));if(v&&s.tickets.some(x=>x.id===v))$('ticket').value=v}
 if(!$('status').options.length)$('status').replaceChildren(...s.statuses.map(n=>new Option(n)));
 $('ask').textContent=s.questions.map(q=>'"'+q+'"').join(', ');
 if($('job').options.length!==s.jobs.length)$('job').replaceChildren(...s.jobs.map(j=>new Option(j.agent+': '+j.name,j.agent+'/'+j.name)));
 if(!$('which').options.length)$('which').replaceChildren(...s.logs.map(n=>new Option(n)));
 list('out',s.out,'Nothing yet.');list('bad',s.bad,'None.');list('model',s.calls,'None yet.')}
document.addEventListener('click',async e=>{const b=e.target.closest('button[data-do]');if(!b)return;const what=b.dataset.do;
 if(what==='log'){$('log').textContent=await (await fetch('/log?name='+encodeURIComponent($('which').value))).text();return}
 b.disabled=true;$('said').textContent='Working…';
 try{const r=await fetch('/do',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({what,n:b.dataset.n,job:$('job').value,ticket:$('ticket').value,status:$('status').value,from:$('from').value,subject:$('subject').value,body:$('body').value})});const j=await r.json();$('said').textContent=j.said}catch(err){$('said').textContent=String(err)}
 b.disabled=false;refresh()});
refresh();setInterval(refresh,2000);
</script></html>`;

module.exports.serve = (local, port) => {
  const origin = `http://127.0.0.1:${port}`;
  const item = (r) => ({ key: String(r.id), at: r.at, kind: r.kind, title: `${r.agent}: ${r.title}`, detail: r.detail });
  async function state() {
    const newest = [...local.records].reverse(), bad = (r) => ['problem', 'refused'].includes(r.kind), pushes = await local.pushes().catch(() => []);
    const out = [...newest.filter((r) => !bad(r) && r.kind !== 'model call').map(item), ...pushes.map((p) => ({ key: `push-${p.at}`, at: p.at, kind: 'push', title: `life: ${p.title}`, detail: p.body }))];
    return {
      agents: Object.keys(local.agents), model: local.model.kind === 'pretend' ? 'none, so answers are scripted and nothing is billed' : `${local.model.kind}, so each answer costs money`,
      web: `http://127.0.0.1:${local.ports.web}`, pmWeb: `http://127.0.0.1:${local.ports.pmWeb}`, kiosk: `http://127.0.0.1:${local.ports.kiosk}`, ...local.operator, logs: Object.keys(local.logs),
      questions: questions.filter((q) => q !== local.day.SALES || local.world.bigquery), statuses: local.day.statuses, tickets: [...local.world.tasks.values()].reverse().map((t) => ({ id: t.id, title: `${t.name} (${t.status.status})` })),
      jobs: [...local.jobs.values()].filter((j) => j.kind === 'schedule').map(({ agent, name }) => ({ agent, name })),
      out: out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200), bad: newest.filter(bad).slice(0, 100).map((r) => ({ ...item(r), bad: true })), calls: newest.filter((r) => r.kind === 'model call').slice(0, 100).map(item),
    };
  }
  async function act({ what, n, job, ticket, status, from, subject, body }) {
    if (what === 'wake') { const { wakeupDetected } = await local.wake(); if (wakeupDetected) setTimeout(() => local.job('life', 'lifeStatusHeartbeat').catch(() => {}), 12_000); return wakeupDetected ? 'Rupert saw you wake up. The morning card takes a few seconds.' : 'Rupert already saw you wake up today, or has no sleep on record for last night.'; }
    if (what === 'kiosk') return `Type ${await local.kioskCode()} on the kiosk. It works once, for half an hour.`;
    if (what === 'mail') { await local.receive(local.day.mail[Number(n)]); return 'PM has read the email.'; }
    if (what === 'write') { if (!subject || !body) return 'Add a subject and a message first.'; await local.receive({ from, subject, body }); return 'PM has read the email.'; }
    if (what === 'ticket') { await local.world.moveTicket(ticket, status); return 'The ticket moved, and PM was told.'; }
    if (what === 'job') { const [agent, name] = job.split('/'); await local.job(agent, name); return `${name} finished.`; }
    return 'Unknown action.';
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin), send = (status, body, type = 'application/json') => res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(body);
    try {
      // Only this page may ask for something to be done, not another site open in the same browser.
      if (req.headers.host !== `127.0.0.1:${port}`) return send(403, '{}');
      if (url.pathname === '/state') return send(200, JSON.stringify(await state()));
      if (url.pathname === '/log') return send(200, (local.logs[url.searchParams.get('name')] ?? []).slice(-400).join('\n'), 'text/plain');
      if (url.pathname === '/do') {
        if (req.method !== 'POST' || req.headers.origin !== origin) return send(403, '{"said":"Refused"}');
        let text = '';
        for await (const chunk of req) text += chunk;
        return send(200, JSON.stringify({ said: await act(JSON.parse(text)) }));
      }
      return url.pathname === '/' ? send(200, page, 'text/html') : send(404, '{}');
    } catch (err) { return send(500, JSON.stringify({ said: `That failed: ${String(err?.message ?? err).slice(0, 400)}` })); }
  });
  return listen(server, port);
};
