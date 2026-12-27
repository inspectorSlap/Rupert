"""doorbell: the front door's rings and people seen, and the clip of each (doorbell-v1), and
listening to and watching the door (doorbell-call-v1). Home Assistant's events over its
WebSocket; nothing is polled. Every tablet the doorbell allows is told; a call belongs to the
one session that started it."""
import asyncio,collections
import protocol_validators as pv
from capabilities import Capability,register,private_json

# A doorbell_clip frame carries 48 KiB as 65536 base64 characters, so it alone may be longer
# than MAX_LINE, by its few fields; it goes only to a tablet that advertised doorbell-v1, which
# takes lines of up to 70000 bytes. Every other frame, and everything read, keeps MAX_LINE.
DOORBELL_CLIP_LINE=pv.CONSTANTS['doorbell_clip_line_bytes_most']

class Session:
    """One session's clips: asked for, queued or being sent, in order, by its one clip task."""
    def __init__(self):self.wanted=collections.OrderedDict();self.task=None

@register
class Doorbell(Capability):
    NAME='doorbell'
    CONTRACTS=('doorbell-v1','doorbell-call-v1')
    MESSAGES={'doorbell_clip_get':('doorbell-v1','doorbell_clip_get'),'doorbell_call_start':('doorbell-call-v1','doorbell_call_start'),
              'doorbell_call_end':('doorbell-call-v1','doorbell_call_end')}
    def __init__(self,gateway,adapter,calls=None):
        super().__init__(gateway,adapter)
        self.calls=calls            # doorbell_call.DoorbellCalls, or None: only with the doorbell
    def check(self):
        if not self.adapter.devices.issubset(self.gateway.devices):raise ValueError('unknown doorbell device')
    def attached(self):
        self.adapter.changed=self.broadcast;self.adapter.deliver=self.broadcast_event
    @staticmethod
    def build(description,built,interface):
        bell=description['doorbell']
        if bell is None:return None
        from doorbell import Doorbell as Bell
        from doorbell_call import DoorbellCalls,take_camera
        config=private_json(bell['config'])
        # The camera (doorbell-call-v1) is optional and read here, so doorbell.py reads exactly its own fields.
        camera=take_camera(config)
        adapter=Bell(config)
        built['calls']=DoorbellCalls(adapter.base,adapter.token,camera,adapter.devices,window=bell['call_window'])
        return adapter
    def context(self,ident,context):
        context['doorbell']=True
        context['calls']=self.calls is not None
    def allowed(self,ident):
        """Only a tablet the doorbell configuration allows, and that advertised the contract."""
        return ident in self.adapter.devices and self.gateway.can(ident,'doorbell-v1')
    async def announce(self,ident,writer):
        if self.allowed(ident):
            await self.gateway.write(writer,{'v':1,'type':'doorbell','doorbell':self.adapter.row()})
            if self.calls is not None and self.gateway.can(ident,'doorbell-call-v1'):
                await self.gateway.write(writer,{'v':1,'type':'doorbell_call_ready','answerable':self.calls.answerable})
    async def broadcast(self):
        for ident,writer in list(self.gateway.writers.items()):
            try:
                if self.allowed(ident):await self.gateway.write(writer,{'v':1,'type':'doorbell','doorbell':self.adapter.row()})
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def broadcast_event(self,frame):
        # A ring or a person at the door opens the window in which a tablet may start a call
        # (doorbell-call-v1), before any tablet is told and could answer.
        event=frame.get('event') if isinstance(frame,dict) else None
        if self.calls is not None and isinstance(event,dict) and event.get('kind') in ('ring','person'):self.calls.door_event(event.get('id'))
        # Only to tablets connected now: an event is never kept back for a later session, where
        # a ring long past would ring again.
        for ident,writer in list(self.gateway.writers.items()):
            if not self.allowed(ident):continue
            try:await self.gateway.write(writer,frame)
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def call_frame(self,writer,frame):
        """A call's state, to its session only while that session lasts."""
        if writer.is_closing():return
        try:await self.gateway.write(writer,frame)
        except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    def session(self):return Session()
    async def handle(self,kind,ident,writer,message,session):
        if kind in ('doorbell_call_start','doorbell_call_end'):
            # Listen to and watch the door (doorbell-call-v1). A start while any call is in
            # progress is answered `failed`, `busy`; an end for anything but this session's
            # call in progress changes nothing.
            if self.calls is None or not self.allowed(ident): raise ValueError('doorbell call authorization')
            if kind=='doorbell_call_start': await self.calls.start(ident,writer,message['call'],self.call_frame)
            else: self.calls.end(ident,writer,message['call'])
            return
        # One event's clip, in parts, by this session's one clip task. The same id asked for
        # again while it is queued or being sent ends the session; so does a ninth outstanding
        # request, since the gateway keeps only eight events.
        if ident not in self.adapter.devices: raise ValueError('doorbell authorization')
        cid=message['id']
        if cid in session.wanted or len(session.wanted)>=8: raise ValueError('doorbell clip twice')
        session.wanted[cid]=None
        if session.task is None or session.task.done(): session.task=asyncio.create_task(self.send_clips(ident,writer,session.wanted))
    async def send_clips(self,ident,writer,wanted):
        """The clips one session asked for, each in its parts, in the order asked. An id stays
        wanted until its last part is written, so asking for it again meanwhile ends the session."""
        try:
            while wanted:
                cid=next(iter(wanted))
                for frame in self.adapter.clip_frames(cid):
                    if self.gateway.writers.get(ident) is not writer:return
                    await self.gateway.write(writer,frame,DOORBELL_CLIP_LINE)
                wanted.pop(cid,None)
        except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    def ended(self,ident,writer,session):
        if session is not None and session.task is not None: session.task.cancel()
        if self.calls is not None: self.calls.drop(ident,writer)
    # Listens to Home Assistant's events and never asks for anything on a timer.
    def tasks(self):return [self.adapter.run()]
    async def close(self):
        if self.calls is not None:await self.calls.close()
        self.adapter.close()
