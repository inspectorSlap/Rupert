"""lights: one to three lamps, each its own on/off (light-actions-v1), and what every lamp request
of the gateway shares: one request at a time per tablet, the optional pacing, the one bounded
second attempt (LampRequests)."""
import asyncio,json,time
import protocol_validators as pv
from light_trace import trace
from capabilities import Capability,register,private_json

# Longest interval the pacing option takes. A held room command to two lamps can wait this
# long twice and then twelve seconds to confirm; that must end inside the thirty seconds a
# tablet waits before it gives the result up as unknown. With a second attempt the longest
# wait is one hold, the wait for the first request and the wait for the second.
LIGHT_PACE_MAX=5.0
def light_pace(value):
    if type(value) not in (int,float) or not 0<=value<=LIGHT_PACE_MAX:raise ValueError('--light-min-interval is 0 to %g seconds'%LIGHT_PACE_MAX)
    return float(value)
def light_second_attempt(lighting,setting):
    """--light-second-attempt. 'on', the default, leaves the lighting adapter as it comes: a lamp
    request that was accepted and not followed is sent once more. 'off' sends every request
    exactly once, as the gateway did before there was a second attempt."""
    if setting not in ('on','off'):raise ValueError('--light-second-attempt is on or off')
    if setting=='off':
        if lighting is None:raise ValueError('--light-second-attempt off needs --home-assistant-config')
        second=getattr(lighting.adapter,'second',None)       # an adapter without one never repeats
        if second is not None:second.enabled=False

class LampRequests:
    """Every lamp request of the gateway, whichever capability carries it (a lamp, the lamp
    group, room lights): each tablet has one at a time, held in its slot until it is over; the
    least time between two lamp requests reaching Home Assistant (pacing, 0 is off); and the
    notes the lamp adapter's second attempt needs. Per tablet: two tablets of one room each
    have their own slot, and a request from one never frees the other's."""
    def __init__(self,gateway):
        self.gateway=gateway
        self.busy={}            # tablet -> its one light request, until it is over
        self.tasks=set()        # every light request's task, until it has ended
        # Optional pacing: the least time between two lamp requests reaching Home Assistant.
        # 0 is off. The one outstanding request is held, visibly pending on the tablet, for
        # at most this long; it is never queued behind another and never sent twice.
        self.pace=0.0;self.sent=None
    def task(self,ident,work):
        """Start a tablet's one light request: it holds the tablet's slot until done."""
        task=asyncio.create_task(work);self.busy[ident]=task
        self.tasks.add(task);task.add_done_callback(self.tasks.discard)
    def done(self,ident,event=None):
        """This tablet's one light request is over: the next one it sends is taken. Only the
        request this task carries is released, never a newer one the tablet has sent since, and
        its second-attempt note is forgotten. Called before the result is written and again on the
        way out; the second call changes nothing."""
        if self.busy.get(ident) is asyncio.current_task():self.busy.pop(ident)
        if event is not None:self.forget(event)
    def second_attempt(self):
        """The lighting adapter's second-attempt policy, or None where there is none."""
        return getattr(getattr(self.gateway.lighting,'adapter',None),'second',None)
    def note(self,ident,writer,event):
        """Every lamp command is noted as it arrives, before anything is sent for it. A
        request that was not followed is sent once more only while it is still the last one
        noted and the tablet that asked is still on this session."""
        second=self.second_attempt()
        if second is not None:second.received(event,lambda:self.gateway.writers.get(ident) is writer)
    def forget(self,event):
        second=self.second_attempt()
        if second is not None:second.finished(event)
    def receipt(self,ident,result):
        """A lamp result as this client reads it. `attempts` goes only to a client that
        asked for it; to any other the result is exactly what it always was."""
        wire={k:v for k,v in result.items() if k!='attempts'}
        if self.gateway.can(ident,'light-attempts-v1'):wire['attempts']=2 if result.get('attempts')==2 else 1
        return wire
    def pace_lights(self,seconds):
        """Turn pacing on. The interval is measured from when a lamp service request really
        leaves for Home Assistant on the worker, not from when it was handed over: on a
        busy host the worker can start late, and two requests would otherwise arrive closer
        together than the interval."""
        g=self.gateway
        self.pace=light_pace(seconds)
        if g.groups is not None:g.groups.spacing=self.pace
        if self.second_attempt() is not None:self.second_attempt().spacing=self.pace
        adapter=g.lighting.adapter
        if self.pace and not getattr(adapter,'paced',False):
            inner=adapter.request
            def request(path,*args,**kwargs):
                if path.startswith('/api/services/'):self.sent=time.monotonic()
                return inner(path,*args,**kwargs)
            adapter.request=request;adapter.paced=True
    async def hold(self,ident,writer,event,control):
        """Wait out what is left of the pacing interval. False: the tablet's session ended
        while waiting, so the request must not be carried out for nobody."""
        loop=asyncio.get_running_loop()
        if self.pace>0 and self.sent is not None:
            wait=self.sent+self.pace-loop.time()
            if wait>0:
                trace('gateway_paced',event_id=event,control=control,queue_ms=round(wait*1000))
                await asyncio.sleep(wait)
                if self.gateway.writers.get(ident) is not writer:
                    trace('gateway_pace_abandoned',event_id=event,control=control);return False
        self.sent=loop.time()      # until the worker notes the real request, a little later
        return True

@register
class Lights(Capability):
    NAME='lights'
    CONTRACTS=('light-actions-v1',)
    MESSAGES={}         # a lamp's on/off is a transport-v1 interaction this capability claims
    def __init__(self,gateway,adapter):
        super().__init__(gateway,adapter)
        self.states=[]          # the lamps as last read, the lighting frame's rows
        self.frame_seq=0
    def check(self):
        if not self.adapter.actions.devices.issubset(self.gateway.devices):raise ValueError("unknown lighting device")
    @staticmethod
    def build(description,built,interface):
        lights=description['lights']
        if lights is None or description['room-lights'] is not None:return None
        from lighting import Lighting
        import room
        if not lights['ledger']:raise ValueError('private durable light ledger required')
        config=private_json(lights['config'])
        built['entity']=room.resolve_entity(description,config)
        group=description['light-groups']
        if group is not None and isinstance(config,dict) and isinstance(config.get('bindings'),dict):
            # The lamp group against the configuration, before the ledger is opened: the
            # named lights are bound, and three lights are never a group by default.
            from light_groups import group_lamps,bind_room_scenes,ceiling_light
            try:lamps=group_lamps(config['bindings'],group['members'])
            except ValueError as error:raise ValueError('--light-group-members: '+str(error).removeprefix('light group members: ')) from None
            if group['room_scenes'] is not None:
                try:bind_room_scenes(group['room_scenes'],lamps)
                except ValueError as error:raise ValueError('--room-scenes: '+str(error).removeprefix('room scenes: ')) from None
            if group['ceiling'] is not None:
                try:ceiling_light(config['bindings'],lamps)
                except ValueError as error:raise ValueError('--light-ceiling-group: '+str(error).removeprefix('light ceiling group: ')) from None
        return Lighting(config,lights['ledger'])
    def context(self,ident,context):
        context['lamps']=list(self.adapter.adapter.bindings)
    def allowed(self,ident):return ident in self.adapter.actions.devices
    async def announce(self,ident,writer):
        if self.allowed(ident) and self.gateway.can(ident,'light-state-v1'):
            await self.gateway.write(writer,{'v':1,'type':'lighting','lights':self.states})
            self.frame_seq+=1
            for row in self.states:
                trace('lighting_sent',frame_seq=self.frame_seq,control=row['id'],observed=row['on'],available=row['available'])
    # ---- a lamp's on/off ------------------------------------------------------------------------------
    def claims(self,message):
        return message['control'] in self.adapter.adapter.bindings
    async def interaction(self,ident,writer,message):
        g=self.gateway;lamps=g.lamp_requests
        eid=message['event_id']
        pv.check('light-actions-v1','interaction',message,g.context(ident))
        if not self.allowed(ident) or ident in lamps.busy:raise ValueError('lighting authorization or busy')
        trace('gateway_received',event_id=eid,control=message['control'],requested=message['value'])
        lamps.note(ident,writer,eid)
        await g.write(writer,{'v':1,'type':'ack','event_id':eid,'outcome':'received','execution':'pending'})
        lamps.task(ident,self.action(ident,writer,message))
    async def action(self,ident,writer,message):
        g=self.gateway;lamps=g.lamp_requests
        try:
            if not await lamps.hold(ident,writer,message['event_id'],message['control']):return
            try:result=await self.adapter.execute(ident,message['event_id'],message['control'],message['value'])
            except ValueError:
                writer.close();return
            except Exception:result={'execution':'unknown','observed':None}
            # Over before the tablet is told, as for a room request (light-groups).
            lamps.done(ident,message['event_id'])
            if g.writers.get(ident) is writer:
                await g.write(writer,{'v':1,'type':'action_result','event_id':message['event_id'],**lamps.receipt(ident,result)})
                trace('result_sent',event_id=message['event_id'],control=message['control'],**result)
            print(json.dumps({'event':'light_action_result','execution':result['execution'],**({'attempts':2} if result.get('attempts')==2 else {})}),flush=True)
        except (ConnectionError,asyncio.TimeoutError):pass
        finally:
            lamps.done(ident,message['event_id'])
    # ---- Home Assistant -------------------------------------------------------------------------------
    async def poll(self,interval=3):
        """Read the lamps every few seconds and tell every capable tablet; then each capability
        whose read follows a lamp read (the lamp group's) reads, in turn."""
        g=self.gateway
        while True:
            self.states=await self.adapter.states()
            for ident,writer in list(g.writers.items()):
                try:await self.announce(ident,writer)
                except (ConnectionError,asyncio.TimeoutError):writer.close()
            for capability in g.capability_list():
                if capability.FOLLOWS_LAMP_READ:
                    try:await capability.refresh()
                    except Exception:pass       # a failed group read must never stop the lamp feed
            await asyncio.sleep(interval)
    def tasks(self):return [self.poll()]
    async def close(self):self.adapter.close()
