"""tv-text: typing into the room TV's open text box from a tablet's keyboard slider (tv-text-v1).

The gateway's own keyboard connection to the TV (gateway/tv_text.py), in its own lane: it never
touches the TV key lane (tv-keys-v1) or Home Assistant, never polls, and connects only while a
tablet has the keyboard open. Built from the room description (room.json: "tv_text": true under
the TV, the private tvtext.json beside it) or from --tv-text FILE. The private file is
{"host": the TV's IPv4, "pairing_file": an absolute path, in the instance's state directory,
of the owner-only file `tv_text.py pair` writes}. Missing or not valid, the gateway runs exactly
as it did without it: it takes no tv-text-v1, so a tablet that advertises it is refused, as
before. Nothing of the file (address, path, token) is ever logged.

Each tv_keyboard and tv_text runs in a task of its own, never in the session's read loop (a
connection may take seconds); tv_text_state goes to the session that holds the keyboard, each
tv_text_result to the session that asked, and nothing to a session that has ended.
"""
import asyncio,collections,json
from capabilities import Capability,register,private_json

def parse(config,tv_id):
    """The private keyboard file, read: a tv_text.Keyboard for the TV `tv_id`. ValueError
    (never naming a value) for anything but {"host": IPv4, "pairing_file": an absolute path}."""
    import tv_text
    if not isinstance(config,dict) or set(config)!={'host','pairing_file'}:raise ValueError('TV keyboard file: {"host", "pairing_file"}')
    path=config['pairing_file']
    if not isinstance(path,str) or not path.startswith('/') or len(path)>255 or '\x00' in path or path.endswith('/'):
        raise ValueError('TV keyboard file: pairing_file is an absolute path')
    return tv_text.Keyboard(tv_id,config['host'],path,lambda owner,frame:None)

def event(state,reason=None):
    record={'event':'tv_text','state':state}
    if reason:record['reason']=reason
    print(json.dumps(record),flush=True)

@register
class TvText(Capability):
    NAME='tv-text'
    CONTRACTS=('tv-text-v1',)
    MESSAGES={'tv_keyboard':('tv-text-v1','tv_keyboard'),'tv_text':('tv-text-v1','tv_text')}
    def __init__(self,gateway,adapter):
        super().__init__(gateway,adapter)
        self.running=set()          # this capability's tasks: opens, closes, requests, writes
    def check(self):
        tv=self.gateway.caps.get('tv')
        if tv is None or tv.adapter.id!=self.adapter.tv:raise ValueError('the TV keyboard needs its TV')
    def attached(self):self.adapter.notify=self.notify
    def detached(self):self.adapter.notify=lambda owner,frame:None
    @staticmethod
    def build(description,built,interface):
        text=description.get('tv-text')
        if text is None:return None
        tv=built.get('tv')
        if tv is None:raise ValueError('--tv-text needs --tv-config')
        try:keyboard=parse(private_json(text['config']),tv.id)
        except FileNotFoundError:
            event('off','no keyboard file');return None
        except (OSError,ValueError,TypeError):
            event('off','the keyboard file or its pairing file is not one the gateway takes');return None
        event('on')
        return keyboard
    def devices(self):
        tv=self.gateway.caps.get('tv')
        return tv.adapter.devices if tv is not None else frozenset()
    def context(self,ident,context):
        if 'tv' in context:context['tv']['text']=True
    # ---- a session ------------------------------------------------------------------------------
    def session(self):
        return collections.OrderedDict()        # this session's action ids, the last 256
    async def handle(self,kind,ident,writer,message,seen):
        # Only a tablet the TV allows; the validators have checked the TV, the text and that the
        # session advertised tv-text-v1.
        if ident not in self.devices():raise ValueError('tv text authorization')
        owner=(ident,writer)
        if kind=='tv_keyboard':
            self.spawn(self.adapter.open(owner) if message['open'] else self.adapter.close(owner))
            return
        aid=message['action_id']
        if aid in seen:raise ValueError('tv text action id')
        seen[aid]=None
        if len(seen)>256:seen.popitem(last=False)
        self.spawn(self.request(owner,aid,message['action'],message.get('text')))
    async def request(self,owner,aid,action,text):
        """One tv_text: its one result, to the session that sent it."""
        try:outcome=await self.adapter.request(owner,action,text)
        except ValueError:outcome='refused'
        await self.write(owner,{'v':1,'type':'tv_text_result','action_id':aid,'outcome':outcome})
    def notify(self,owner,frame):
        """tv_text_state for the session holding the keyboard (Keyboard calls this, not async)."""
        self.spawn(self.write(owner,frame))
    async def write(self,owner,frame):
        ident,writer=owner
        # Only to that session while it lasts: a reconnected tablet gets nothing of the old one.
        if self.gateway.writers.get(ident) is not writer:return
        try:await self.gateway.write(writer,frame)
        except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    def spawn(self,work):
        # Tasks start in the order they are made, so frames are written in that order.
        task=asyncio.ensure_future(work)
        self.running.add(task)
        task.add_done_callback(self.done)
    def done(self,task):
        self.running.discard(task)
        if not task.cancelled() and task.exception() is not None:
            print(json.dumps({'event':'tv_text_trace','stage':'task_failed','error':type(task.exception()).__name__}),flush=True)
    def ended(self,ident,writer,state):
        # The session ended: the keyboard closes if it held it. Nothing is written to it.
        self.spawn(self.adapter.session_ended((ident,writer)))
    # ---- the gateway's life ---------------------------------------------------------------------
    async def close(self):
        await self.adapter.shutdown()
        for task in list(self.running):task.cancel()
        await asyncio.gather(*list(self.running),return_exceptions=True)
