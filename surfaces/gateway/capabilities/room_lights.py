"""room-lights: every light of the room and its scenes, each request one Home Assistant request
at a time (room-lights-v1). In place of the lamps one by one and any lamp group; every request
shares the tablet's one lamp slot (lights.LampRequests)."""
import asyncio,json
from light_trace import trace
from capabilities import Capability,register,private_json

@register
class RoomLights(Capability):
    NAME='room-lights'
    CONTRACTS=('room-lights-v1',)
    MESSAGES={'room_light_set':('room-lights-v1','room_light_set')}
    def __init__(self,gateway,adapter):
        super().__init__(gateway,adapter)
        self.frame=None;self.begun=0;self.applied=0
    def check(self):
        # Room lights (room-lights-v1) replace the lighting adapter and the light group entirely.
        if self.gateway.lighting is not None or self.gateway.groups is not None:raise ValueError('room lights replace the lighting adapter and the light group')
        if not self.adapter.devices.issubset(self.gateway.devices):raise ValueError('unknown room lights device')
    @staticmethod
    def build(description,built,interface):
        lights=description['lights'];kitchen=description['room-lights']
        if lights is None or kitchen is None:return None
        # Room lights in place of the lighting adapter: no lighting frames, no light group.
        from room_lights import RoomLights as Lights
        import room
        if not lights['ledger']:raise ValueError('private durable light ledger required')
        config=private_json(lights['config'])
        room.resolve_entity(description,config)
        try:return Lights(kitchen['room'],config,lights['ledger'],saved=description.get('saved-scenes'))
        except ValueError as error:raise ValueError('--room-lights: '+str(error).removeprefix('room lights: ')) from None
    def context(self,ident,context):
        r=self.adapter
        context['room_lights']={'lights':{l['id']:{'tones':l['tones'],'modes':list(l['modes'])} for l in r.lights},'scenes':list(r.scene_ids)}
    async def announce(self,ident,writer):
        if self.frame is not None and ident in self.adapter.devices and self.gateway.can(ident,'room-lights-v1'):
            await self.gateway.write(writer,{'v':1,'type':'room_lights',**self.frame})
    async def refresh(self):
        """Read the room; tell every capable tablet if what they are shown changed."""
        self.begun+=1;mine=self.begun
        frame=await self.adapter.states()
        # Reads run in order on one worker; one begun before a view already shown is older.
        if mine<self.applied:return
        self.applied=mine
        if frame==self.frame:return
        self.frame=frame
        for ident,writer in list(self.gateway.writers.items()):
            try:await self.announce(ident,writer)
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def handle(self,kind,ident,writer,message,state):
        # One light or the whole room (room-lights-v1). One request at a time, as for
        # every light request.
        g=self.gateway;lamps=g.lamp_requests
        if ident not in self.adapter.devices: raise ValueError('room lights authorization')
        if ident in lamps.busy: raise ValueError('lighting busy')
        eid=message['event_id']
        trace('gateway_received',event_id=eid,control='%s:%s'%(message['target'],message['kind']))
        await g.write(writer,{'v':1,'type':'ack','event_id':eid,'outcome':'received','execution':'pending'})
        lamps.task(ident,self.action(ident,writer,message))
    async def action(self,ident,writer,message):
        g=self.gateway;lamps=g.lamp_requests
        eid=message['event_id'];control='%s:%s'%(message['target'],message['kind'])
        try:
            try:result=await self.adapter.execute(ident,eid,message['target'],message['kind'],message['value'])
            except ValueError:
                writer.close();return
            except Exception:result={'execution':'unknown'}
            # Over before the tablet is told, as for a room request (light-groups).
            lamps.done(ident)
            if g.writers.get(ident) is writer:
                await g.write(writer,{'v':1,'type':'room_light_result','event_id':eid,'execution':result['execution']})
                trace('result_sent',event_id=eid,control=control,execution=result['execution'])
            print(json.dumps({'event':'room_light_result','execution':result['execution']}),flush=True)
            try:await self.refresh()
            except Exception:pass
        except (ConnectionError,asyncio.TimeoutError):pass
        finally:
            lamps.done(ident)
    async def poll(self,interval=3):
        while True:
            try:await self.refresh()
            except Exception:pass       # a failed read must never stop the feed
            await asyncio.sleep(interval)
    def tasks(self):return [self.poll()]
    async def close(self):self.adapter.close()
