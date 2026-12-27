"""light-groups: room level, tone, scenes and power for the lamps as one group, and with
whole-room scenes a ceiling group (light-groups-v1, room-scenes-v1). Read right after every lamp
read; every request shares the tablet's one lamp slot (lights.LampRequests)."""
import asyncio,json
from light_trace import trace
from capabilities import Capability,register

@register
class LightGroups(Capability):
    NAME='light-groups'
    CONTRACTS=('light-groups-v1','room-scenes-v1')
    MESSAGES={'light_set':('light-groups-v1','light_set')}
    FOLLOWS_LAMP_READ=True
    def __init__(self,gateway,adapter):
        super().__init__(gateway,adapter)
        self.frame=None;self.words=None;self.begun=0;self.applied=0
    def check(self):
        if self.gateway.lighting is None:raise ValueError('light groups need the lighting adapter')
    @staticmethod
    def build(description,built,interface):
        group=description['light-groups']
        if group is None:
            if description['stray_entity']:raise ValueError('--light-group-entity needs --light-group')
            return None
        from light_groups import LightGroups as Groups
        lighting=built.get('lights')
        if lighting is None:raise ValueError('--light-group needs --home-assistant-config')
        entity=built.get('entity')
        if group['room_scenes'] is None:return Groups(lighting,group['id'],entity,group['scenes'],group['members'])
        groups=Groups(lighting,group['id'],entity,group['scenes'],group['members'],group['room_scenes'],group['ceiling'],saved=description.get('saved-scenes'))
        groups.answer_early=group.get('answer_early') is True
        return groups
    def context(self,ident,context):
        g=self.adapter
        context['groups']={'lamp':g.id,'ceiling':g.ceiling_id,'room_entity':g.entity is not None,
                           'scenes':g.scenes_today() if g.room is not None else list(g.scenes)}
    def allowed(self,ident):return ident in self.gateway.lighting.actions.devices
    async def announce(self,ident,writer):
        if self.frame is not None and self.allowed(ident) and self.gateway.can(ident,'light-group-v1'):
            frame=self.frame
            if not self.gateway.can(ident,'light-room-v1'):
                # A tablet that did not ask for the room fields takes rows of exactly the first eight.
                frame={**frame,'groups':[{k:v for k,v in row.items() if k not in ('switchable','all_on')} for row in frame['groups']]}
            if self.words is not None and self.gateway.can(ident,'room-names-v1'):
                frame={part:[{**row,**self.words[part].get(row['id'],{})} for row in frame[part]] for part in ('groups','scenes')}
            await self.gateway.write(writer,{'v':1,'type':'light_groups',**frame})
    async def refresh(self):
        """Read the room's state; tell every capable tablet if what they are shown changed."""
        self.begun+=1;mine=self.begun
        frame=await self.adapter.states()
        # Reads run in order on one worker; a result from a read begun before one already
        # shown is the older view of the room and is dropped.
        if mine<self.applied:return
        self.applied=mine
        words=getattr(self.adapter,'words_now',None)
        if frame==self.frame and words==self.words:return
        # Only the names changed (a scene was saved): news for the tablets that are shown them.
        named=frame==self.frame
        self.frame=frame;self.words=words
        for ident,writer in list(self.gateway.writers.items()):
            if named and not self.gateway.can(ident,'room-names-v1'):continue
            try:await self.announce(ident,writer)
            except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    async def handle(self,kind,ident,writer,message,state):
        # Room level, tone or scene. Shares the one-at-a-time budget with on/off.
        g=self.gateway;lamps=g.lamp_requests
        if not self.allowed(ident): raise ValueError('light group authorization')
        if ident in lamps.busy: raise ValueError('lighting busy')
        eid=message['event_id']
        trace('gateway_received',event_id=eid,control='group:'+message['kind'])
        lamps.note(ident,writer,eid)
        await g.write(writer,{'v':1,'type':'ack','event_id':eid,'outcome':'received','execution':'pending'})
        lamps.task(ident,self.action(ident,writer,message))
    async def action(self,ident,writer,message):
        g=self.gateway;lamps=g.lamp_requests
        try:
            if not await lamps.hold(ident,writer,message['event_id'],'group:'+message['kind']):return
            try:result=await self.adapter.execute(ident,message['event_id'],message['kind'],message['value'],message['group'])
            except ValueError:
                writer.close();return
            except Exception:result={'execution':'unknown'}
            # The request is over before the tablet is told: a tablet may send its next one the
            # moment it reads this result, while the room is still being read again below.
            # What a lamp still owes is taken now, with the number of this command: any later one ends the chase.
            owed,number=self.adapter.owed,self.number(message['event_id']);self.adapter.owed=None
            lamps.done(ident,message['event_id'])
            if g.writers.get(ident) is writer:
                await g.write(writer,{'v':1,'type':'light_set_result','event_id':message['event_id'],**lamps.receipt(ident,result)})
                trace('result_sent',event_id=message['event_id'],control='group:'+message['kind'],**result)
            print(json.dumps({'event':'light_set_result','execution':result['execution'],**({'attempts':2} if result.get('attempts')==2 else {})}),flush=True)
            if owed is not None and number is not None:
                chase=asyncio.create_task(self.chase(owed,number));lamps.tasks.add(chase);chase.add_done_callback(lamps.tasks.discard)
            try:await self.refresh()
            except Exception:pass
        except (ConnectionError,asyncio.TimeoutError):pass
        finally:
            lamps.done(ident,message['event_id'])
    def number(self,event):
        second=self.gateway.lamp_requests.second_attempt()
        return None if second is None else second.noted.get(event,(None,None))[0]
    async def chase(self,owed,number):
        try:
            await self.adapter.chase(owed,number)
            await self.refresh()
        except Exception as exc:trace('chase_failed',error=type(exc).__name__)      # nobody waits for it
