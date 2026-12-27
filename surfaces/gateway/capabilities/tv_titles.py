"""tv-titles: finding a title and opening it on the room's TV, its recents and what was opened
from here (tv-titles-v1; gateway/tv_titles.py is the engine).

Built from the room description: room.json `"titles": true` under the TV with the private
tvtitles.json beside it, or --tv-titles FILE with --tv-titles-state FILE. The private file is
tv_titles.parse_config's: the TV's address and family, the helper's key and port, the services
searched and the catalogue. Missing or not valid (the file, the launch table, the recents file),
the gateway logs {"event": "tv_titles", "state": "off"} and runs exactly as it did without it: it
takes no tv-titles-v1, so a tablet that advertises it is refused, as before. Nothing of the file
is ever logged.

The helper app on the TV reaches the gateway through one small HTTP listener of this capability
(gateway/tv_helper_endpoint.py), on the gateway's own address and the private file's port,
answering only the TV. If it cannot be bound the gateway says {"event": "tv_titles", "state":
"no_listener"} and runs on: titles are searched, and an open ends not-sent before anything is
asked of the TV.

Every search, open and thumbnail runs in a task of its own, never in the session's read loop (a
catalogue may take seconds, an open up to half a minute). tv_title_results and tv_title_result
go to the session that asked, tv_titles to every session of the TV's tablets that advertised the
capability, and nothing to a session that has ended.
"""
import asyncio, base64, collections, json
from pathlib import Path
from capabilities import Capability, register, private_json

THUMBS_OUTSTANDING = 16         # constants.json tv_title_thumbs_outstanding_most


def event(state, reason=None):
    record = {'event': 'tv_titles', 'state': state}
    if reason:
        record['reason'] = reason
    print(json.dumps(record), flush=True)


def make(description, tv):
    """The engine for a room's titles settings, or ValueError / OSError."""
    import catalogue, tv_launch, tv_titles
    config = tv_titles.parse_config(private_json(description['config']))
    table = tv_launch.load()
    # A family the table names with no row enabled searches, and every offer opens the app only.
    # Naming a family, or enabling a row for it, changes no other family's helper tag.
    if config['family'] not in table.families:
        raise ValueError('TV titles file: a family the launch table does not name')
    state = description['state']
    if not isinstance(state, str) or not state.startswith('/') or state.endswith('/') or '\x00' in state:
        raise ValueError('TV titles state: an absolute path')
    store = tv_titles.Store(state, tv.id)
    source = catalogue.build(config['catalogue'], table, config['services'], str(Path(state).with_name(Path(state).stem + '-cache')))
    return tv_titles.Titles(tv, config, table, source, store)


@register
class TvTitles(Capability):
    NAME = 'tv-titles'
    CONTRACTS = ('tv-titles-v1',)
    MESSAGES = {'tv_title_search': ('tv-titles-v1', 'tv_title_search'), 'tv_title_open': ('tv-titles-v1', 'tv_title_open'),
                'tv_title_remove': ('tv-titles-v1', 'tv_title_remove'), 'tv_title_keep': ('tv-titles-v1', 'tv_title_keep'),
                'tv_title_thumb_get': ('tv-titles-v1', 'tv_title_thumb_get'), 'tv_title_resume': ('tv-titles-v1', 'tv_title_resume')}

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.running = set()            # this capability's tasks: searches, opens, thumbnails, broadcasts
        self.endpoint = None            # the helper's listener, once the gateway listens

    def check(self):
        tv = self.gateway.caps.get('tv')
        if tv is None or tv.adapter is not self.adapter.tv:
            raise ValueError('TV titles need their TV')

    def attached(self):
        self.adapter.changed = lambda: self.spawn(self.broadcast())
        # The TV's key lane tells this capability of keys and of the TV's reported state; it is
        # told nothing back and its queue is never touched.
        self.adapter.tv.key_seen = self.adapter.key_seen
        self.adapter.tv.state_seen = self.adapter.state_seen

    def detached(self):
        self.adapter.changed = None
        self.adapter.tv.key_seen = None
        self.adapter.tv.state_seen = None

    @staticmethod
    def build(description, built, interface):
        titles = description.get('tv-titles')
        if titles is None:
            return None
        tv = built.get('tv')
        if tv is None:
            raise ValueError('--tv-titles needs --tv-config')
        try:
            engine = make(titles, tv)
        except FileNotFoundError:
            event('off', 'no titles file')
            return None
        except (OSError, ValueError, TypeError, KeyError):
            event('off', 'the titles file, the launch table or the recents file is not one the gateway takes')
            return None
        event('on')
        return engine

    def context(self, ident, context):
        if 'tv' in context:
            context['tv']['titles'] = True

    # ---- frames ----------------------------------------------------------------------------------
    def takes(self, ident):
        return ident in self.adapter.devices and self.gateway.can(ident, 'tv-titles-v1')

    async def announce(self, ident, writer):
        if self.takes(ident):
            await self.gateway.write(writer, self.adapter.frame(ident))

    async def broadcast(self):
        for ident, writer in list(self.gateway.writers.items()):
            try:
                await self.announce(ident, writer)
            except (ConnectionError, asyncio.TimeoutError, ValueError):
                writer.close()

    async def write(self, owner, frame):
        ident, writer = owner
        # Only to that session while it lasts: a reconnected tablet gets nothing of the old one.
        if self.gateway.writers.get(ident) is not writer:
            return
        try:
            await self.gateway.write(writer, frame)
        except (ConnectionError, asyncio.TimeoutError, ValueError):
            writer.close()

    # ---- a session -------------------------------------------------------------------------------
    def session(self):
        return {'seen': collections.OrderedDict(),      # this session's action and search ids, the last 256
                'thumbs': collections.deque(), 'sending': None}

    async def handle(self, kind, ident, writer, message, state):
        # Only a tablet the TV allows; the validators have checked the TV, the shapes and that the
        # session advertised tv-titles-v1.
        if ident not in self.adapter.devices:
            raise ValueError('tv titles authorization')
        owner = (ident, writer)
        if kind == 'tv_title_search':
            self.once(state, message['search_id'])
            self.spawn(self.search(owner, message['search_id'], message['text']))
        elif kind == 'tv_title_open':
            self.once(state, message['action_id'])
            self.spawn(self.open(owner, message['action_id'], message['ref']))
        elif kind == 'tv_title_remove':
            if self.adapter.remove(message['ref']):
                await self.broadcast()
        elif kind == 'tv_title_keep':
            if self.adapter.keep(message['ref'], message['keep']):
                await self.broadcast()
        elif kind == 'tv_title_resume':
            pass                                # nothing is ever held since 2026-12-12: taken, and nothing to do
        else:
            # Thumbnails: answered one at a time, in the order asked, by this session's one task.
            if len(state['thumbs']) >= THUMBS_OUTSTANDING:
                raise ValueError('tv title thumbnails outstanding')
            state['thumbs'].append(message['thumb'])
            if state['sending'] is None or state['sending'].done():
                state['sending'] = self.spawn(self.thumbs(owner, state['thumbs']))

    @staticmethod
    def once(state, ident):
        """An action or search id used twice ends the session."""
        seen = state['seen']
        if ident in seen:
            raise ValueError('tv titles id used twice')
        seen[ident] = None
        if len(seen) > 256:
            seen.popitem(last=False)

    async def search(self, owner, search_id, text):
        outcome, titles = await self.adapter.search(text)
        await self.write(owner, {'v': 1, 'type': 'tv_title_results', 'search_id': search_id, 'state': outcome, 'titles': titles})

    async def open(self, owner, action_id, ref):
        outcome, reason = await self.adapter.open(owner[0], ref)
        frame = {'v': 1, 'type': 'tv_title_result', 'action_id': action_id, 'outcome': outcome}
        if reason is not None:
            frame['reason'] = reason
        await self.write(owner, frame)

    async def thumbs(self, owner, wanted):
        while wanted:
            thumb = wanted[0]
            picture = await self.adapter.thumb(thumb)
            await self.write(owner, {'v': 1, 'type': 'tv_title_thumb', 'tv': self.adapter.tv.id, 'thumb': thumb,
                                     'data': base64.b64encode(picture).decode('ascii')})
            if wanted:
                wanted.popleft()

    def spawn(self, work):
        # Tasks start in the order they are made, so frames are written in that order.
        task = asyncio.ensure_future(work)
        self.running.add(task)
        task.add_done_callback(self.done)
        return task

    def done(self, task):
        self.running.discard(task)
        if not task.cancelled() and task.exception() is not None:
            print(json.dumps({'event': 'tv_titles_trace', 'stage': 'task_failed', 'error': type(task.exception()).__name__}), flush=True)

    def ended(self, ident, writer, state):
        # The session ended: its thumbnails are forgotten. An open already on its way is not
        # recalled (its result is written to nobody); nothing is written here.
        if state is not None:
            state['thumbs'].clear()

    # ---- the gateway's life ------------------------------------------------------------------------
    async def listen(self):
        """The helper's endpoint, on the address the gateway itself listens on. Runs until cancelled;
        a port that cannot be bound never ends the gateway."""
        import tv_helper_endpoint
        engine = self.adapter
        self.endpoint = tv_helper_endpoint.Endpoint(engine.channel, engine.host, engine.port, getattr(self.gateway, 'bind', None) or '127.0.0.1')
        try:
            await self.endpoint.serve()
        except OSError:
            engine.listening = False
            event('no_listener')
            await asyncio.Event().wait()

    def tasks(self):
        return [self.listen()]

    async def close(self):
        for task in list(self.running):
            task.cancel()
        await asyncio.gather(*list(self.running), return_exceptions=True)
        self.adapter.close()
