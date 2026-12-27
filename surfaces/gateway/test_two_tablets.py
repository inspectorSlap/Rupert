"""Two tablets in one room instance: everything
the gateway keeps per tablet is per tablet, over the real TLS transport. Each tablet has its own
session state (its one light request at a time, its TV action ids, its interface), the room's
frames go to both, a result only to the tablet that asked, and a doorbell call belongs to the one
session that started it."""
import asyncio,contextlib,io,json,secrets,ssl,sys,uuid,unittest
import test_transport
import test_doorbell_call as tdc
from test_room_lights import Kitchen,kitchen,CONFIG as ROOM_CONFIG
from test_tv import FakeTv,config as tv_config
from room_lights import RoomLights
from tv import Tv
from server import Gateway
import doorbell_call as dc

A,C='test-tablet','tablet-c'
KITCHEN=['light-state-v1','tv-key-v1','room-lights-v1','doorbell-v1','doorbell-call-v1']
INTERFACE={'version':1,'title':'Two tablets','controls':[{'id':'relax','type':'toggle','label':'Relax','value':False}]}

async def hang_up(writer):
    writer.close()
    try:await writer.wait_closed()
    except (ssl.SSLError,ConnectionError):pass

class TwoTablets(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.out=contextlib.redirect_stdout(io.StringIO());self.out.__enter__()
        self.tokens={A:self.token,C:secrets.token_urlsafe(32)}
        self.home=Kitchen()
        self.room=RoomLights(kitchen(),{**ROOM_CONFIG,'allowed_devices':[A,C]},self.root/'ledger.db');self.room.adapter.request=self.home.request
        self.room.confirmation_seconds=.5
        self.fake=FakeTv();self.tv=Tv({**tv_config(),'allowed_devices':[A,C]},self.fake,interval=.02,expiry=.5,confirm=(.05,.05,.05))
        await self.tv.refresh()
        self.bell=tdc.StubDoorbell([A,C])
        self.calls=dc.DoorbellCalls('http://127.0.0.1:1','secret-token','camera.front_door',[A,C]);self.calls.stop_wait=.5
        self.notes=self.root/'notes.json';fake=self.root/'fake.py';fake.write_text(tdc.FAKE)
        self.calls.command=[sys.executable,str(fake),'live',str(self.notes)]
        # The kitchen as its room file builds it: room lights, the TV, the doorbell and its calls,
        # for both tablets. The test server hands every connection to self.gateway.
        self.gateway=Gateway(self.tokens,INTERFACE,tv=self.tv,room_lights=self.room,doorbell=self.bell,calls=self.calls)
        await self.gateway.refresh_room_lights()
        self.lane=asyncio.create_task(self.tv.run())
    async def asyncTearDown(self):
        self.lane.cancel();await asyncio.gather(self.lane,*list(self.tv.followers),return_exceptions=True)
        for task in list(self.gateway.light_tasks):task.cancel()        # one a failed case left held
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await self.calls.close()
        for _ in range(100):
            if not self.calls.workers:break
            await asyncio.sleep(.05)
        await test_transport.TransportTests.asyncTearDown(self)
        self.tv.close();self.room.close();self.out.__exit__(None,None,None)
    async def session(self,ident,actions=KITCHEN):
        context=ssl.create_default_context(cafile=str(self.ca))
        r,w=await asyncio.open_connection('127.0.0.1',self.port,ssl=context,server_hostname='localhost',limit=2*65536)
        await self.gateway.write(w,{'v':1,'type':'hello','device_id':ident,'token':self.tokens[ident]})
        snapshot=await tdc.tablet_read(r);self.assertEqual(snapshot['type'],'snapshot')
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        return r,w,snapshot
    async def frames_until_pong(self,r,w):
        """Everything a tablet is sent up to the answer to a ping sent now."""
        await self.gateway.write(w,{'v':1,'type':'ping'});seen=[]
        while (f:=await tdc.tablet_read(r))!={'v':1,'type':'pong'}:seen.append(f)
        return seen
    async def until(self,r,kind,**fields):
        async def find():
            while True:
                f=await tdc.tablet_read(r)
                if f['type']==kind and all(f.get(k)==v for k,v in fields.items()):return f
        return await asyncio.wait_for(find(),5)
    async def closed(self,r):
        async def eof():
            while await r.readline():pass
        await asyncio.wait_for(eof(),5)
    def ask(self,target,kind,value):return {'v':1,'type':'room_light_set','event_id':str(uuid.uuid4()),'target':target,'kind':kind,'value':value}

    async def test_each_tablet_has_its_own_one_request_slot(self):
        # A's request is held at the room lights; C's own request is taken meanwhile and carried
        # out, and its result goes to C only. A's second request while its first is outstanding
        # ends A's session, and C's is untouched by that.
        release=asyncio.Event();execute=self.room.execute
        async def held(ident,*args):
            if ident==A:await release.wait()
            return await execute(ident,*args)
        self.room.execute=held
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C)
        await self.until(ra,'room_lights');await self.until(rc,'room_lights')
        first=self.ask('counter','level',20);await self.gateway.write(wa,first)
        self.assertEqual(await self.until(ra,'ack'),{'v':1,'type':'ack','event_id':first['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(set(self.gateway.light_busy),{A})
        theirs=self.ask('table','level',40);await self.gateway.write(wc,theirs)
        self.assertEqual(await self.until(rc,'ack'),{'v':1,'type':'ack','event_id':theirs['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(await self.until(rc,'room_light_result'),{'v':1,'type':'room_light_result','event_id':theirs['event_id'],'execution':'state-confirmed'})
        while C in self.gateway.light_busy:await asyncio.sleep(.01)
        self.assertEqual(set(self.gateway.light_busy),{A})                  # C's result did not free A's slot
        seen=await self.frames_until_pong(ra,wa)                            # nothing of C's request went to A but the room
        self.assertEqual({f['type'] for f in seen}-{'room_lights'},set(),seen)
        await self.gateway.write(wa,self.ask('hall','power',True))         # a second while the first is outstanding
        await self.closed(ra)
        self.assertLessEqual({f['type'] for f in await self.frames_until_pong(rc,wc)},{'room_lights'})     # C's session goes on
        release.set();await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertEqual(self.gateway.light_busy,{})
        await hang_up(wa);await hang_up(wc)

    async def test_a_result_goes_to_the_tablet_that_asked_and_the_room_to_both(self):
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C)
        await self.until(ra,'room_lights');await self.until(rc,'room_lights')
        request=self.ask('room','scene','cooking');await self.gateway.write(wa,request)
        self.assertEqual((await self.until(ra,'room_light_result'))['execution'],'state-confirmed')
        for r in (ra,rc):
            frame=await self.until(r,'room_lights');self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['cooking'])
        while self.gateway.light_tasks:await asyncio.sleep(.01)
        self.assertFalse([f for f in await self.frames_until_pong(rc,wc) if f['type'] in ('ack','room_light_result')])
        # A third session of C (it reconnected) is told the room as it is now, from the
        # gateway's last read, without asking Home Assistant.
        await hang_up(wc);await asyncio.sleep(.1)
        reads=len(self.home.calls)
        rc,wc,_=await self.session(C)
        frame=await self.until(rc,'room_lights');self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['cooking'])
        self.assertEqual(len(self.home.calls),reads)
        await hang_up(wa);await hang_up(wc)

    async def test_a_tablet_that_did_not_ask_for_a_contract_is_not_sent_it(self):
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C,['light-state-v1','tv-key-v1','room-lights-v1'])
        types=lambda frames:{f['type'] for f in frames}
        self.assertIn('doorbell',types(await self.frames_until_pong(ra,wa)))
        self.assertEqual(types(await self.frames_until_pong(rc,wc)),{'room_lights','tv'})
        await self.gateway.broadcast_doorbell_event({'v':1,'type':'doorbell_event','event':{'id':'ring-1','kind':'ring','at':'2026-12-10T12:00:00Z','clip':False}})
        self.assertEqual((await self.until(ra,'doorbell_event'))['event']['id'],'ring-1')
        self.assertNotIn('doorbell_event',types(await self.frames_until_pong(rc,wc)))
        await hang_up(wa);await hang_up(wc)

    async def test_each_tablet_keeps_its_own_interface(self):
        # The interface each tablet is shown is its own copy: what one tablet changes the other
        # is not shown, and an event id is a duplicate only on the tablet that sent it.
        ra,wa,first=await self.session(A);rc,wc,_=await self.session(C)
        await self.frames_until_pong(ra,wa);await self.frames_until_pong(rc,wc)
        toggle={'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'relax','value':True}
        await self.gateway.write(wa,toggle)
        self.assertEqual((await self.until(ra,'ack'))['execution'],'mock-only')
        await self.gateway.write(wc,{**toggle,'value':False})                 # the same id from C: its own event
        self.assertEqual((await self.until(rc,'ack'))['event_id'],toggle['event_id'])
        self.assertEqual(self.gateway.states[A]['controls'][0]['value'],True)
        self.assertEqual(self.gateway.states[C]['controls'][0]['value'],False)
        await hang_up(wa);await hang_up(wc);await asyncio.sleep(.1)
        _,wa,again=await self.session(A);_,wc,theirs=await self.session(C)
        self.assertEqual(again['interface']['controls'][0]['value'],True)
        self.assertEqual(theirs['interface']['controls'][0]['value'],False)
        self.assertEqual(first['interface']['controls'][0]['value'],False)
        await hang_up(wa);await hang_up(wc)

    async def test_the_display_feed_replaces_both_tablets_interfaces(self):
        # The RupertLife display (one feed per instance) goes to every tablet of the room.
        shown={'version':1,'title':'Feed','controls':[{'id':'line-0','type':'text','label':'One'},{'id':'line-1','type':'text','label':'Two'}]}
        class Feed:
            def refresh(self):return shown,True
        self.gateway.replace('rupertlife',Feed())
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C)
        await self.frames_until_pong(ra,wa);await self.frames_until_pong(rc,wc)
        feed=asyncio.create_task(self.gateway.caps['rupertlife'].poll(3600))
        try:
            for r in (ra,rc):self.assertEqual((await self.until(r,'snapshot'))['interface'],shown)
            self.assertEqual(self.gateway.states[A],shown);self.assertEqual(self.gateway.states[C],shown)
            self.assertIsNot(self.gateway.states[A],self.gateway.states[C])
        finally:
            feed.cancel();await asyncio.gather(feed,return_exceptions=True)
        await hang_up(wa);await hang_up(wc)

    async def test_tv_results_and_action_ids_are_each_tablets_own(self):
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C)
        await self.frames_until_pong(ra,wa);await self.frames_until_pong(rc,wc)
        press={'v':1,'type':'tv_key','action_id':str(uuid.uuid4()),'tv':'test_tv','key':'up'}
        await self.gateway.write(wa,press)
        self.assertEqual(await self.until(ra,'tv_result'),{'v':1,'type':'tv_result','action_id':press['action_id'],'outcome':'sent'})
        await self.gateway.write(wc,press)                                    # the same action id on C's session: taken
        self.assertEqual(await self.until(rc,'tv_result'),{'v':1,'type':'tv_result','action_id':press['action_id'],'outcome':'sent'})
        self.assertFalse([f for f in await self.frames_until_pong(ra,wa) if f['type']=='tv_result'])
        self.assertEqual(self.fake.sent,['up','up'])
        await self.gateway.write(wa,press)                                    # A's own id twice: A's session ends
        await self.closed(ra)
        self.assertLessEqual({f['type'] for f in await self.frames_until_pong(rc,wc)},{'tv'})               # C's session goes on
        await hang_up(wa);await hang_up(wc)

    async def test_a_doorbell_call_belongs_to_the_session_that_started_it(self):
        self.calls.door_event('a-ring')
        ra,wa,_=await self.session(A);rc,wc,_=await self.session(C)
        await self.until(ra,'doorbell_call_ready');await self.until(rc,'doorbell_call_ready')
        call=str(uuid.uuid4());await self.gateway.write(wa,{'v':1,'type':'doorbell_call_start','call':call})
        await self.until(ra,'doorbell_call',state='live')
        self.assertFalse([f for f in await self.frames_until_pong(rc,wc) if f['type'].startswith('doorbell_call')])
        await self.gateway.write(wc,{'v':1,'type':'doorbell_call_end','call':call})   # not C's call: nothing changes
        await hang_up(wc)                                                       # nor does C going away
        await asyncio.sleep(.3)
        self.assertIsNotNone(self.calls.current);self.assertEqual(self.calls.current.ident,A)
        await self.until(ra,'doorbell_call_video')
        # C comes back while A's call is on: its start is busy, and it is told so only itself.
        rc,wc,_=await self.session(C);await self.until(rc,'doorbell_call_ready')
        mine=str(uuid.uuid4());await self.gateway.write(wc,{'v':1,'type':'doorbell_call_start','call':mine})
        self.assertEqual(await self.until(rc,'doorbell_call'),{'v':1,'type':'doorbell_call','call':mine,'state':'failed','reason':'busy'})
        # A's session ends: its call ends with it, and C may start one.
        await hang_up(wa)
        for _ in range(200):
            if self.calls.current is None and not self.calls.workers:break
            await asyncio.sleep(.02)
        self.assertIsNone(self.calls.current)
        again=str(uuid.uuid4());await self.gateway.write(wc,{'v':1,'type':'doorbell_call_start','call':again})
        await self.until(rc,'doorbell_call',state='live',call=again)
        await self.gateway.write(wc,{'v':1,'type':'doorbell_call_end','call':again});await self.until(rc,'doorbell_call',state='ended')
        await hang_up(wc)

if __name__=='__main__':unittest.main()
