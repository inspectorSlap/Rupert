// Loaded before an agent's own code. Nothing reaches the internet: every call that isn't to this computer goes to the
// stand-in world (world.cjs), which answers it from invented data, passes it to another local agent, or refuses it.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const tls = require('node:tls');
const { syncBuiltinESMExports } = require('node:module');

const WORLD = Number(process.env.RUPERT_LOCAL_WORLD), AGENT = process.env.RUPERT_LOCAL_AGENT;
if (!WORLD || !AGENT) throw new Error('wall.cjs needs RUPERT_LOCAL_WORLD and RUPERT_LOCAL_AGENT');
const here = (host) => /^(127\.0\.0\.1|localhost|\[?::1\]?)$/.test(host);
const marks = (url) => ({ 'x-local-url': url, 'x-local-agent': AGENT });

const plainRequest = http.request;
function redirected(scheme, original) {
  return function request(...args) {
    let [input, options, done] = args;
    const at = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : null;
    if (!at) [options, done] = [input, options];
    if (typeof options === 'function') [options, done] = [{}, options];
    options = options ?? {};
    const host = options.hostname ?? options.host?.replace(/:\d+$/, '') ?? at?.hostname ?? 'localhost';
    if (options.socketPath || here(host)) return original.apply(this, args);
    const port = options.port ?? at?.port;
    const url = `${scheme}//${host}${port && ![80, 443].includes(Number(port)) ? `:${port}` : ''}${options.path ?? (at ? at.pathname + at.search : '/')}`;
    const headers = Array.isArray(options.headers) ? Object.fromEntries(options.headers) : { ...options.headers };
    for (const name of Object.keys(headers)) if (name.toLowerCase() === 'host') delete headers[name];
    return plainRequest({ method: options.method ?? 'GET', host: '127.0.0.1', port: WORLD, path: '/', headers: { ...headers, ...marks(url) }, signal: options.signal, timeout: options.timeout }, done);
  };
}
function patch(mod, scheme) {
  const request = redirected(scheme, mod.request);
  mod.request = request;
  mod.get = (...args) => { const r = request(...args); r.end(); return r; };
}
patch(https, 'https:');
patch(http, 'http:');

const plainFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (here(url.hostname) || !/^https?:$/.test(url.protocol)) return plainFetch(input, init);
  const asked = new Request(input, init);
  const headers = new Headers(asked.headers);
  for (const [name, value] of Object.entries(marks(url.href))) headers.set(name, value);
  const body = ['GET', 'HEAD'].includes(asked.method) ? undefined : await asked.arrayBuffer();
  return plainFetch(`http://127.0.0.1:${WORLD}/`, { method: asked.method, headers, body, signal: asked.signal, redirect: asked.redirect });
};

// Otto's mail doesn't go over HTTP. mail.cjs answers it, unencrypted, since it stays on this computer.
const MAIL = { 'smtp.gmail.com': Number(process.env.RUPERT_LOCAL_SMTP), 'imap.gmail.com': Number(process.env.RUPERT_LOCAL_IMAP) };
const secure = tls.connect;
tls.connect = function (...args) {
  const [options] = args, port = MAIL[options?.servername] || MAIL[options?.host];
  if (!port) return secure.apply(this, args);
  const socket = Object.assign(net.connect(port, '127.0.0.1'), { authorized: true, encrypted: true });
  const done = args.find((a) => typeof a === 'function');
  return socket.once('connect', () => { socket.emit('secureConnect'); done?.(); });
};
// No name is looked up either. This address is set aside for examples, and nobody has it.
for (const [lookup, answer] of [['resolve4', ['192.0.2.1']], ['resolve6', []]]) dns.Resolver.prototype[lookup] = (_host, ...rest) => process.nextTick(rest.at(-1), null, answer);

// The wall itself, for anything that opens its own connection.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first] = args;
  const options = Array.isArray(first) ? first[0] : typeof first === 'object' ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = options?.host ?? 'localhost';
  if (options?.path || here(host)) return connect.apply(this, args);
  plainFetch(`http://127.0.0.1:${WORLD}/`, { method: 'POST', headers: marks(`socket://${host}:${options.port}/`) }).catch(() => {});
  process.nextTick(() => this.destroy(new Error(`Local run: a direct connection to ${host} was refused`)));
  return this;
};
syncBuiltinESMExports();
