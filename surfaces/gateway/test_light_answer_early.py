"""answer_early: a room in which one lamp misses commands. The tablet is answered once the
other lamp did what was asked, and the one that missed it gets it again on its own, never over anything newer.

The fake lamps ignore requests, as such a bulb does; a model for the gateway's behaviour, not a measurement of one."""
import asyncio,time,unittest,uuid
from unittest.mock import patch
import light_groups,test_transport
from light_groups import LightGroups,parse_room_scenes
from lighting import Lighting
from test_light_groups import A,B,ROOM,CONFIG,FakeHome,ha,hang_up
from test_room_scenes import R

class HalfDeaf(FakeHome):
    """B ignores its next `misses` requests, the room's included; A always follows."""
    def __init__(self,misses):
        super().__init__();self.misses=misses
        for e in (A,B):self.lamps[e]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def apply(self,path,payload,lamp):
        if lamp is self.lamps[B] and self.misses>0:self.misses-=1;return []
        return super().apply(path,payload,lamp)
    def sent(self):return [p['entity_id'] for _,p in self.calls]

SCENES={'version':1,'scenes':[{'id':'homework','lamps':{'level':80,'tone':'neutral'}},{'id':'all_off','lamps':{'level':0}}]}

class Live(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    misses=1;early=True;scenes=None
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.fast=[patch.object(light_groups,'ANSWER_SECONDS',.1),patch.object(light_groups,'CHASE_SECONDS',.15)]
        for p in self.fast:p.start()
        self.home=HalfDeaf(self.misses);self.lighting=Lighting(CONFIG,self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'bedroom',ROOM) if self.scenes is None else LightGroups(self.lighting,'bedroom',ROOM,None,None,parse_room_scenes(self.scenes,False))
        self.groups.answer_early=self.early
        self.groups.confirmation_seconds=1.2;self.lighting.adapter.second.seconds=.3
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
        self.r,self.w=await self.connection()
        await self.gateway.write(self.w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':R})
        await self.until('light_groups')
    async def asyncTearDown(self):
        await hang_up(self.w);await self.over()
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
        for p in self.fast:p.stop()
    async def over(self):
        while self.gateway.light_tasks:await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
    async def until(self,kind):
        async def find():
            while True:
                frame=await self.gateway.read(self.r)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),5)
    async def ask(self,kind,value):
        start=time.monotonic()
        await self.gateway.write(self.w,{'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'bedroom','kind':kind,'value':value})
        return (await self.until('light_set_result'))['execution'],time.monotonic()-start
    def level(self,e):return round(self.home.lamps[e]['attributes']['brightness']/2.55)

class OneMiss(Live):
    async def test_answered_early_and_only_the_lamp_that_missed_it_gets_it_again(self):
        execution,took=await self.ask('level',30)
        self.assertEqual(execution,'unknown');self.assertLess(took,1.0)         # never called done while a lamp isn't
        await self.over()
        self.assertEqual(self.home.sent(),[ROOM,B]);self.assertEqual((self.level(A),self.level(B)),(30,30))
    async def test_the_next_tap_goes_out_at_once_and_ends_the_chase(self):
        self.home.misses=3
        await self.ask('level',30);await self.ask('level',70);await self.over()
        levels=[p['brightness_pct'] for _,p in self.home.calls]
        self.assertNotIn(30,levels[levels.index(70):]);self.assertEqual((self.level(A),self.level(B)),(70,70))

class NeverFollows(Live):
    misses=99
    async def test_it_gives_up_after_three(self):
        await self.ask('level',30);await self.over()
        self.assertEqual(self.home.sent(),[ROOM,B,B,B])
    async def test_a_room_switched_off_by_something_else_is_left_alone(self):
        await self.ask('level',30)
        for e in (A,B):self.home.lamps[e]=ha('off')
        before=len(self.home.calls);await self.over()
        self.assertLessEqual(len(self.home.calls)-before,0);self.assertEqual(self.home.lamps[B]['state'],'off')
    async def test_a_lamp_switched_off_at_the_wall_is_left_alone(self):
        await self.ask('level',30);self.home.lamps[B]=ha('unavailable');before=len(self.home.calls)
        await self.over();self.assertEqual(len(self.home.calls),before)

class Scene(Live):
    scenes=SCENES
    async def test_a_scene_and_all_off(self):
        self.assertEqual((await self.ask('scene','homework'))[0],'unknown');await self.over()
        self.assertEqual(self.home.sent(),[ROOM,B]);self.assertEqual((self.level(A),self.level(B)),(80,80))
        self.home.misses=1;await self.ask('scene','all_off');await self.over()
        self.assertEqual([self.home.lamps[e]['state'] for e in (A,B)],['off','off']);self.assertEqual(self.home.calls[-1],('turn_off',{'entity_id':B}))

class Saving(Live):
    """B changes and never reports it: Home Assistant goes on showing 50 % neutral for it."""
    scenes=SCENES;misses=99
    def now(self):return self.groups.current_room(self.groups.scene_now('homework'))
    async def test_what_was_asked_is_saved_not_the_lamp_that_did_not_report(self):
        await self.ask('level',90);self.assertEqual(self.now(),{'lamps':{'level':90,'tone':'neutral'}})
        await self.ask('tone','warm');self.assertEqual(self.now(),{'lamps':{'level':90,'tone':'warm'}})
        await self.ask('scene','homework');self.assertEqual(self.now(),{'lamps':{'level':80,'tone':'neutral'}})
        await self.ask('power',False);self.assertEqual(self.now(),{'lamps':{'level':0}})
    async def test_a_room_changed_by_something_else_is_saved_as_it_reports(self):
        await self.ask('level',90)
        self.home.lamps[A]=ha('on',brightness=26,color_mode='color_temp',color_temp_kelvin=4000)
        self.assertEqual(self.now(),{'lamps':{'level':30,'tone':'neutral'}})                  # 10 and 50: as in every room
    async def test_a_lamp_away_says_nothing(self):
        await self.ask('level',90);self.home.lamps[B]=ha('unavailable');self.assertEqual(self.now(),{'lamps':{'level':90,'tone':'neutral'}})
    async def test_every_other_room_saves_what_is_reported(self):
        self.groups.answer_early=False;await self.ask('level',90);self.assertEqual(self.now()['lamps']['level'],70)

class EveryOtherRoom(Live):
    early=False
    async def test_waits_for_both_as_before(self):
        execution,took=await self.ask('level',30);await self.over()
        self.assertGreater(took,1.0);self.assertEqual(self.home.sent(),[ROOM,ROOM]);self.assertEqual(execution,'state-confirmed')

class NoneFollowed(Live):
    async def test_is_as_in_every_room(self):
        self.home.ignore=True;execution,took=await self.ask('level',30);await self.over()
        self.assertGreater(took,1.0);self.assertEqual((execution,self.home.sent()),('unknown',[ROOM,ROOM]))

if __name__=='__main__':unittest.main()
