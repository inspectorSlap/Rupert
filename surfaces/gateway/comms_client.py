"""This gateway's end of a service's socket on the Pi: the messages (a service that isn't in every copy of this repository) and the recipes (recipes/service.py). It keeps trying to be connected; while it is
not, every ask is answered None at once and `online` is False. Nothing is kept to be sent later."""
import asyncio, json

LINE_MOST = 65536
BYTES_MOST = 4 * 1024 * 1024


class Client:
    def __init__(self, path, name, told=lambda frame: None, retry=5):
        self.path, self.name, self.told, self.retry = path, name, told, retry
        self.online, self.writer = False, None
        self.waiting, self.number = {}, 0

    async def run(self):
        while True:
            try:
                reader, self.writer = await asyncio.open_unix_connection(self.path, limit=LINE_MOST)
                self.ask_now({'do': 'hello', 'client': self.name}, lambda answer, data: None)
                await self.reading(reader)
            except (OSError, ValueError, asyncio.IncompleteReadError):
                pass
            finally:
                self.gone()
            await asyncio.sleep(self.retry)

    def gone(self):
        was, self.online = self.online, False
        if self.writer is not None:
            self.writer.close()
            self.writer = None
        waiting, self.waiting = self.waiting, {}
        for done in waiting.values():
            done(None, b'')
        if was:
            self.told({'told': 'offline'})

    async def reading(self, reader):
        while True:
            line = await reader.readline()
            if not line.endswith(b'\n'):
                return
            frame = json.loads(line)
            size = frame.pop('bytes', 0)
            if not 0 <= size <= BYTES_MOST:
                return
            data = await reader.readexactly(size) if size else b''
            if 'told' in frame:
                if frame['told'] in ('threads', 'recipes'):
                    self.online = True
                self.told(frame)
            else:
                done = self.waiting.pop(frame.get('n'), None)
                if done is not None:
                    done(frame, data)

    def ask_now(self, ask, done, data=b''):
        self.number += 1
        self.waiting[self.number] = done
        self.writer.write(json.dumps({'n': self.number, **ask, **({'bytes': len(data)} if data else {})}, ensure_ascii=False).encode() + b'\n' + data)

    async def ask(self, do, data=b'', seconds=90, **more):
        """(answer, bytes), or (None, b'') when the service is away or did not say. `answer['ok']`
        False: it does not do that."""
        if not self.online:
            return None, b''
        future = asyncio.get_running_loop().create_future()
        self.ask_now({'do': do, **more}, lambda answer, blob: future.done() or future.set_result((answer, blob)), data)
        try:
            await asyncio.wait_for(self.writer.drain(), 20)
            return await asyncio.wait_for(future, seconds)
        except (asyncio.TimeoutError, ConnectionError, AttributeError):
            return None, b''
