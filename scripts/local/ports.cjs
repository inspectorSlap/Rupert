// The local run's ports, all on this computer.
const net = require('node:net');

/** `server`, listening. A port that is taken rejects, so the run can stop what it already started. */
const listen = (server, port) => new Promise((ready, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => { server.off('error', fail); ready(server); }); });

const free = async (port) => { const s = net.createServer(); try { await listen(s, port); } catch { return false; } return new Promise((done) => s.close(() => done(true))); };
/** Throws when something else has one of these ports, before anything is started. */
async function claim(ports) {
  const all = Object.values(ports), taken = [];
  for (const port of all) if (!(await free(port))) taken.push(port);
  if (taken.length) throw new Error(`Something else is using ${taken.length > 3 ? `${taken.length} of the ports from ${Math.min(...all)} to ${Math.max(...all)}` : `port ${taken.join(', ')}`}. If that is another local run, stop it. Or start this one elsewhere: add --port ${Math.min(...all) + 600}`);
}
module.exports = { claim, listen };
