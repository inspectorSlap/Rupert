// One agent in its own process: its real build, its own project, its own log. Only Google sign-in, BigQuery's
// address, the model, the report bucket and the Python worker's address are stand-ins. Any other outside call is refused and kept.
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { randomUUID, sign } = require('node:crypto');

const role = process.argv[2];
const { routes = {}, issuer, audience, privateKey, publicKey } = JSON.parse(process.env.CROSS_SETUP);
delete process.env.CROSS_SETUP;
const repo = join(__dirname, '../../../../..');
const home = { exchange: join(repo, 'agents/exchange/functions'), life: join(repo, 'agents/life'), pm: join(repo, 'agents/pm/functions') }[role];
const from = createRequire(join(home, 'package.json'));
const app = from('express')();
app.use(from('express').json({ verify: (req, _res, raw) => { req.rawBody = raw; } }));

const outside = [];
const network = globalThis.fetch;
let worker;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (url.startsWith('http://127.0.0.1:')) return network(input, init);
  if (routes[url]) return network(routes[url], init);
  if (worker && url === `${process.env.SANDBOX_URL}/runInline`) return worker(url, init);
  outside.push({ url, body: String(init?.body ?? '') });
  throw new Error('Outside call refused');
};

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function identityToken(aud) {
  const iat = Math.floor(Date.now() / 1000);
  const text = `${encode({ kid: 'test', alg: 'RS256' })}.${encode({
    iss: 'https://accounts.google.com', sub: 'fixture', email: issuer, email_verified: true, iat, exp: iat + 300, aud,
  })}`;
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url')}`;
}

async function everything(ref, found = {}) {
  for (const collection of await ref.listCollections()) {
    for (const doc of (await collection.get()).docs) {
      found[doc.ref.path] = doc.data();
      await everything(doc.ref, found);
    }
  }
  return found;
}

const signIn = () => {
  from('google-auth-library').GoogleAuth.prototype.getIdTokenClient = async () => ({
    idTokenProvider: { fetchIdToken: async aud => identityToken(aud) },
  });
};

const agents = {
  async exchange() {
    signIn();
    from('firebase-admin/app').initializeApp();
    const { postCommand } = from('./lib/coordinator');
    const { hashApiKey } = from('./lib/auth');
    const db = from('firebase-admin/firestore').getFirestore();
    app.post('/exchange/postCommand', postCommand);
    return {
      db,
      register: ({ id, key }) => db.doc(`agents/${id}`).set({ agentId: id, apiKeyHash: hashApiKey(key), accessScopes: ['commands:write'], trustLevel: 2 }),
    };
  },

  async life() {
    from('google-auth-library').OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({ certs: { test: publicKey } });
    const { db } = from('./lib/firestore/admin');
    const life = from('./lib/index');
    const reports = from('./lib/platform/pm-report');
    const { digest } = from('./lib/platform/sandbox-client');
    const approvals = from('./lib/platform/approved-scripts.json');
    const files = new Map(), queued = [], links = [];
    const bucket = {
      getMetadata: async () => [{ iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } } }],
      file: name => ({
        save: async bytes => { files.set(name, bytes.toString()); },
        delete: async () => { files.delete(name); },
        getSignedUrl: async ({ expires }) => { links.push(expires); return ['https://reports.example.invalid/report']; },
      }),
    };
    const save = reports.savePmReport;
    reports.savePmReport = html => save(html, Date.now(), bucket, async (name, expires) => { queued.push({ name, expires }); });
    let runs = () => 0;
    const patch = { mock: { method: (_target, _name, replacement) => { worker = replacement; } } };
    runs = from('./test/helpers/python.cjs')(patch);
    const calls = [];
    from('./lib/platform/lens-call').bindLifeModel(async (surface,req) => {
      calls.push(surface);
      const last = req.messages.at(-1).content;
      if(typeof last === 'string'){
        return {ok:true, usage:{},stop_reason:'tool_use',content:[{type:'tool_use',id:'work',name:'run_inline_python',
          input:{code:'result = inputs["pm"][0]',data_sources:{pm:'SELECT total, client FROM \x60demo-work.reports.sales\x60'}}}]};
      }
      const asked = req.messages.find(m => m.role === 'user' && typeof m.content === 'string').content;
      if(/report/i.test(asked) && last[0].tool_use_id === 'work'){
        return {ok:true,usage:{},stop_reason:'tool_use',content:[{type:'tool_use',id:'page',name:'save_report',
          input:{title:'Clients',html:`<!doctype html><h1>Clients</h1><p>${last[0].content}</p>`}}]};
      }
      return {ok:true,usage:{},stop_reason:'end_turn',content:[{type:'text',text:last[0].content}]};
    });
    app.post('/lifePmCompute', life.lifePmCompute);
    return {
      db,
      calls: () => calls,
      query: query => from('./lib/platform/pm-analytics').pmAnalytics(query),
      ask: ({ message, email }) => life.chatWithRupert.run({
        data: { message }, ...(email ? { auth: { token: { email, email_verified: true, firebase: { sign_in_provider: 'google.com' } } } } : {}),
      }),
      reports: () => ({ files: Object.fromEntries(files), queued, links }),
      expire: async at => { for (const { name } of queued) await reports.deleteExpiredReport(name, at, bucket); },
      script: async ({ id, code, grant, approve = true }) => {
        await db.doc(`sandboxScripts/${id}`).set({ status: 'active', code });
        if (approve) approvals[id] = { sha256: digest(code), dataSources: {}, ...(grant ? { pm: grant } : {}) };
      },
      runs: () => runs(),
    };
  },

  async pm() {
    const google = from('google-auth-library');
    const reads = [];
    google.GoogleAuth.prototype.getClient = async () => ({});
    google.Impersonated.prototype.request = async function ({ url, data }) {
      const path = url.replace(`https://bigquery.googleapis.com/bigquery/v2/projects/${audience.project}/`, '');
      reads.push({ path, reader: this.targetPrincipal });
      if (path.startsWith('datasets/')) return { data: { schema: { fields: [{ name: 'total', type: 'STRING' }, { name: 'client', type: 'STRING' }] } } };
      if (path === 'jobs') {
        const [projectId, datasetId, tableId] = /`([^`]+)`/.exec(data.configuration.query.query)[1].split('.');
        return { data: { statistics: { query: { statementType: 'SELECT', totalBytesProcessed: '55', referencedTables: [{ projectId, datasetId, tableId }] } } } };
      }
      const reply = await network(`${audience.bigquery}/bigquery/v2/projects/${audience.project}/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
      if (!reply.ok) throw new Error('BigQuery refused');
      return { data: await reply.json() };
    };
    const pm = from('./lib/index');
    const { db } = from('./lib/firestore/admin');
    const { requestPython } = from('./lib/exchange/python');
    app.post('/pmAnalytics', pm.pmAnalytics);
    return {
      db,
      python: ({ id, inputs, requestId, key }) => {
        const own = process.env.SWARM_API_KEY;
        if (key) process.env.SWARM_API_KEY = key;
        return requestPython(id, inputs, requestId).finally(() => { process.env.SWARM_API_KEY = own; });
      },
      reads: () => reads,
    };
  },
};

(async () => {
  const actions = await agents[role]();
  process.on('message', async ({ id, name, input }) => {
    try {
      const run = { store: () => everything(actions.db), outside: () => outside, token: aud => identityToken(aud), ...actions }[name];
      process.send({ id, value: await run(input) });
    } catch (error) {
      process.send({ id, error: String(error?.message ?? error) });
    }
  });
  app.listen(Number(process.env.CROSS_PORT), '127.0.0.1', () => process.send({ ready: true }));
})().catch(error => { console.error(error); process.exit(1); });
