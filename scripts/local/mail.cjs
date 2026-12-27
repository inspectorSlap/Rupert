// Gmail as Otto's mail libraries see it. What he sends is recorded and goes nowhere, and his inbox is always empty.
// wall.cjs brings his connections here. They would be encrypted, and here they aren't: they never leave the computer.
const net = require('node:net');
const { readMime } = require('./world.cjs');

const lines = (socket, each) => {
  let text = '';
  socket.setEncoding('latin1');
  socket.on('error', () => {}).on('data', (chunk) => {
    text += chunk;
    for (let end; (end = text.indexOf('\r\n')) >= 0;) { const line = text.slice(0, end); text = text.slice(end + 2); each(line); }
  });
};

function smtp(record) {
  return net.createServer((socket) => {
    const say = (text) => socket.write(`${text}\r\n`);
    let to = [], body = null;
    say('220 local');
    lines(socket, (line) => {
      if (body) {
        if (line !== '.') { body.push(line.replace(/^\./, '')); return; }
        const mail = readMime(Buffer.from(body.join('\r\n'), 'latin1').toString('base64url'));
        record({ agent: 'otto', kind: 'email sent', title: `To ${to.join(', ')}: ${mail.headers.subject}`, detail: mail.body });
        body = null;
        say('250 kept');
      } else if (/^EHLO/i.test(line)) say('250-local\r\n250 AUTH PLAIN');
      else if (/^AUTH/i.test(line)) say('235 signed in');
      else if (/^MAIL/i.test(line)) { to = []; say('250 ok'); } else if (/^RCPT/i.test(line)) { to.push(/<([^>]*)>/.exec(line)?.[1]); say('250 ok'); } else if (/^DATA/i.test(line)) { body = []; say('354 go on'); } else if (/^QUIT/i.test(line)) { say('221 bye'); socket.end(); } else say('250 ok');
    });
  });
}

function imap() {
  return net.createServer((socket) => {
    const say = (text) => socket.write(`${text}\r\n`);
    say('* OK [CAPABILITY IMAP4rev1] ready');
    lines(socket, (line) => {
      const [, tag, command = ''] = /^(\S+) (\w+)/.exec(line) ?? [];
      if (!tag) return;
      if (/^CAPABILITY$/i.test(command)) say('* CAPABILITY IMAP4rev1');
      if (/^(LIST|LSUB)$/i.test(command)) say(`* ${command.toUpperCase()} (\\HasNoChildren) "/" INBOX`);
      if (/^(SELECT|EXAMINE)$/i.test(command)) say('* FLAGS (\\Seen)\r\n* 0 EXISTS\r\n* OK [UIDVALIDITY 1] same mailbox\r\n* OK [UIDNEXT 1] nothing yet');
      if (/^LOGOUT$/i.test(command)) say('* BYE');
      say(`${tag} OK ${/^SELECT$/i.test(command) ? '[READ-WRITE] ' : ''}done`);
      if (/^LOGOUT$/i.test(command)) socket.end();
    });
  });
}

const listen = (server, port) => new Promise((ready) => server.listen(port, '127.0.0.1', () => ready(server)));
module.exports = { serveMail: (ports, record) => Promise.all([listen(smtp(record), ports.smtp), listen(imap(), ports.imap)]) };
