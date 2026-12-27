import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INBOX_RAW_MAX_BYTES, parseInboxMessage, pollMailbox, readInboxSender, stripQuotes } from '../src/lib/inbox';

const factory = vi.hoisted(() => vi.fn());
vi.mock('imapflow', () => ({ ImapFlow: factory }));

const cfg = { user: 'fixture@otto.test', pass: 'test-only' };
const signal = new AbortController().signal;

function imapClient() {
  return Object.assign(new EventEmitter(), {
    mailbox: { uidValidity: 100n, uidNext: 1043 },
    usable: true,
    connect: vi.fn(async () => {}),
    getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
    fetch: vi.fn(async function* () {
      yield { uid: 4, size: 23, flags: new Set(['\\Seen']) };
      yield { uid: 2, size: 25, flags: new Set() };
    }),
    fetchOne: vi.fn(),
    messageFlagsAdd: vi.fn(async () => true),
  });
}

describe('bounded IMAP transport', () => {
  let client: ReturnType<typeof imapClient>;
  beforeEach(() => {
    client = imapClient();
    factory.mockReset();
    factory.mockImplementation(function () { return client; });
  });

  it('opens verified TLS and fetches only UID/size/flags for a bounded snapshot window', async () => {
    const result = await pollMailbox(cfg, async (session) => {
      expect(session.uidValidity).toBe('100');
      expect(session.lastAvailableUid).toBe(1042);
      await expect(session.scan(1, 201)).rejects.toThrow('UID window');
      return session.scan(1, 200);
    });
    expect(result).toEqual([{ uid: 2, size: 25, seen: false }, { uid: 4, size: 23, seen: true }]);
    expect(client.fetch).toHaveBeenCalledExactlyOnceWith('1:200', { uid: true, size: true, flags: true }, { uid: true });
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ secure: true, tls: { rejectUnauthorized: true }, disableAutoIdle: true }));
    expect((await client.getMailboxLock.mock.results[0].value).release).toHaveBeenCalledOnce();
    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('skips oversized metadata and caps partially fetched MIME without setting Seen', async () => {
    client.fetchOne.mockResolvedValueOnce({ source: Buffer.alloc(INBOX_RAW_MAX_BYTES + 1), uid: 5 })
      .mockResolvedValueOnce({ source: Buffer.from('abc'), uid: 6 })
      .mockResolvedValueOnce({ source: Buffer.from('short'), uid: 7 });
    await pollMailbox(cfg, async (session) => {
      await expect(session.source({ uid: 4, size: INBOX_RAW_MAX_BYTES + 1, seen: false })).resolves.toBe('oversized');
      expect(client.fetchOne).not.toHaveBeenCalled();
      await expect(session.source({ uid: 5, size: 5, seen: false })).resolves.toBe('oversized');
      await expect(session.source({ uid: 6, size: 3, seen: false })).resolves.toEqual(Buffer.from('abc'));
      await expect(session.source({ uid: 7, size: 10, seen: false })).rejects.toThrow('incomplete');
      expect(client.messageFlagsAdd).not.toHaveBeenCalled();
      await session.acknowledge(6);
    });
    expect(client.fetchOne).toHaveBeenCalledWith('5', {
      uid: true, source: { start: 0, maxLength: 6 },
    }, { uid: true });
    expect(client.messageFlagsAdd).toHaveBeenCalledExactlyOnceWith('6', ['\\Seen'], { uid: true });
  });

  it.each(['connect', 'getMailboxLock'] as const)('closes even when %s fails', async (operation) => {
    client[operation].mockRejectedValue(new Error(operation));
    await expect(pollMailbox(cfg, async () => {})).rejects.toThrow(operation);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('refuses to acknowledge a UID after the selected mailbox epoch changes', async () => {
    await pollMailbox(cfg, async (session) => {
      client.mailbox.uidValidity = 101n;
      await expect(session.acknowledge(2)).rejects.toThrow('mailbox identity changed');
    });
    expect(client.messageFlagsAdd).not.toHaveBeenCalled();
  });

  it('preserves a processing failure when release, logout and force-close also fail', async () => {
    const release = vi.fn(() => { throw new Error('release'); });
    client.getMailboxLock.mockResolvedValue({ release });
    client.logout.mockRejectedValue(new Error('logout'));
    client.close.mockImplementation(() => { throw new Error('close'); });
    await expect(pollMailbox(cfg, async () => { throw new Error('primary failure'); })).rejects.toThrow('primary failure');
    expect(release).toHaveBeenCalledOnce();
    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('releases a held mailbox lock after processing fails', async () => {
    await expect(pollMailbox(cfg, async () => { throw new Error('store unavailable'); })).rejects.toThrow('store unavailable');
    expect((await client.getMailboxLock.mock.results[0].value).release).toHaveBeenCalledOnce();
    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('closes the session when a source read stalls', async () => {
    // Inject explicitly controlled aborts rather than waiting for a wall-clock timeout.
    const controllers: AbortController[] = [];
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      controllers.push(controller);
      return controller.signal;
    });
    client.fetchOne.mockReturnValue(new Promise(() => {}));
    const result = pollMailbox(cfg, session => session.source({ uid: 2, size: 1, seen: false }));
    const rejected = expect(result).rejects.toThrow('timed out');
    for (let i = 0; i < 12 && !client.fetchOne.mock.calls.length; i++) await Promise.resolve();
    controllers.at(-1)?.abort(new Error('timed out'));
    await rejected;
    expect(client.close).toHaveBeenCalled();
    expect((await client.getMailboxLock.mock.results[0].value).release).toHaveBeenCalledOnce();
    timeout.mockRestore();
  });
});

describe('inbox parser', () => {
  it('extracts one address, Message-ID and plain text while draining attachments', async () => {
    const raw = Buffer.from([
      'From: Dad <Dad@example.test>', 'Message-ID: <mail-1@example.test>', 'In-Reply-To: <sent-1@otto.test>',
      'Subject: Nice work', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=fixture', '',
      '--fixture', 'Content-Type: text/plain', '', 'Nice work!', '', 'On Fri, Otto wrote:', '> Hello!',
      '--fixture', 'Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=x.bin',
      'Content-Transfer-Encoding: base64', '', 'ZmFrZS1hdHRhY2htZW50', '--fixture--', '',
    ].join('\r\n'));
    await expect(parseInboxMessage(raw, signal)).resolves.toMatchObject({
      fromEmail: 'dad@example.test', messageId: '<mail-1@example.test>', inReplyTo: '<sent-1@otto.test>',
      subject: 'Nice work', text: 'Nice work!',
    });
  });

  it('prefilters only the bounded header and still converts small HTML in full parsing', async () => {
    const headers = 'From: Dad <dad@example.test>\r\nContent-Type: text/html\r\n\r\n';
    const raw = Buffer.from(headers + '<p>Hello.</p>');
    await expect(readInboxSender(raw, signal)).resolves.toBe('dad@example.test');
    await expect(parseInboxMessage(raw, signal)).resolves.toMatchObject({ text: 'Hello.' });
    await expect(readInboxSender(Buffer.from('X-Padding: ' + 'a'.repeat(33_000) + '\r\n\r\n'), signal))
      .rejects.toThrow('invalid mail header block');
  });

  it('honors cancellation without starting parsing', async () => {
    await expect(parseInboxMessage(Buffer.from('ignored'), AbortSignal.abort())).rejects.toThrow();
  });

  it('removes quoted lines and original messages', () => {
    expect(stripQuotes('Yes\n> quoted\n\n\nline')).toBe('Yes\n\nline');
    expect(stripQuotes('Sounds good!\n----- Original Message -----\nold')).toBe('Sounds good!');
  });
});
