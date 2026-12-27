"""tv: one TV's allowlisted keys through its ordered, rate-limited lane, its apps and recents
(tv-keys-v1). The TV is never polled for what is in front unless a room asks (it is not asked)."""
import asyncio,collections,json
from capabilities import Capability,register,private_json

@register
class Tv(Capability):
    NAME='tv'
    CONTRACTS=('tv-keys-v1',)
    MESSAGES={'tv_key':('tv-keys-v1','tv_key'),'tv_recent_remove':('tv-keys-v1','tv_recent_remove')}
    def check(self):
        if not self.adapter.devices.issubset(self.gateway.devices):raise ValueError('unknown TV device')
    def attached(self):
        self.adapter.deliver=self.result;self.adapter.changed=self.broadcast;self.adapter.apps_changed=self.broadcast_apps
    @staticmethod
    def build(description,built,interface):
        t=description['tv']
        if t is None:return None
        from tv import Tv as Lane
        power=None
        if t.get('direct_power'):
            # The gateway's own power key (tv_power.py), over the keyboard's pairing. A file
            # that is not one the gateway takes leaves power with Home Assistant, as before.
            try:
                import tv_power
                power=tv_power.from_file(private_json(t['direct_power'])).press
                print(json.dumps({'event':'tv_power','state':'direct'}),flush=True)
            except (OSError,ValueError,TypeError,KeyError):
                print(json.dumps({'event':'tv_power','state':'home_assistant','reason':'the keyboard file or its pairing is not one the gateway takes'}),flush=True)
        lane=Lane(private_json(t['config']),extra=t['extra_keys'],recents=t['recents'],follow_front=t['follow_front'],power_key=power)
        lane.name=t.get('name')         # what a tablet that asked for the room's names calls it
        return lane
    def context(self,ident,context):
        context['tv']={'id':self.adapter.id,'keys':list(self.adapter.keys),'apps':list(self.adapter.app_keys)}
    async def announce(self,ident,writer):
        if ident in self.adapter.devices and self.gateway.can(ident,'tv-key-v1'):
            row=self.adapter.row();name=getattr(self.adapter,'name',None)
            if name is not None and self.gateway.can(ident,'room-names-v1'):row['name']=name
            await self.gateway.write(writer,{'v':1,'type':'tv','tvs':[row]})
            await self.announce_apps(ident,writer)
    async def announce_apps(self,ident,writer):
        if self.adapter.app_keys and ident in self.adapter.devices and self.gateway.can(ident,'tv-app-v1'):
            await self.gateway.write(writer,self.adapter.apps_frame())
    async def broadcast(self):
        for ident,writer in list(self.gateway.writers.items()):
            try:await self.announce(ident,writer)
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def broadcast_apps(self):
        for ident,writer in list(self.gateway.writers.items()):
            try:await self.announce_apps(ident,writer)
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def result(self,ident,writer,action,outcome):
        # Only to the session that sent the key; a reconnected tablet gets no old results.
        if self.gateway.writers.get(ident) is writer:
            await self.gateway.write(writer,{'v':1,'type':'tv_result','action_id':action,'outcome':outcome})
    def session(self):
        return collections.OrderedDict()        # this session's action ids, the last 256
    async def handle(self,kind,ident,writer,message,seen):
        tv=self.adapter
        if kind=='tv_key':
            # One named key for the one configured TV; an action id used twice ends the session.
            aid=message['action_id']
            if ident not in tv.devices or aid in seen: raise ValueError('tv authorization or action id')
            seen[aid]=None
            if len(seen)>256: seen.popitem(last=False)
            if not tv.submit(ident,writer,aid,message['key']):
                await self.gateway.write(writer,{'v':1,'type':'tv_result','action_id':aid,'outcome':'refused'})
            return
        # Take one app out of the TV's recents. An app that is no longer listed (already
        # removed) changes nothing.
        if ident not in tv.devices: raise ValueError('tv recent authorization')
        if tv.remove_recent(message["app"]): await self.broadcast_apps()
    def ended(self,ident,writer,seen):
        self.adapter.drop(ident)
    async def poll(self,interval=5):
        """The TV's reported state (power, mute) on a timer, as before; which app is in front only
        when the room asks for it (follow_front), which no room does."""
        tv=self.adapter
        while True:
            if await tv.refresh():await self.broadcast()
            if await tv.refresh_apps():await self.broadcast_apps()
            await asyncio.sleep(interval)
    def tasks(self):return [self.adapter.run(),self.poll()]
    async def close(self):self.adapter.close()
