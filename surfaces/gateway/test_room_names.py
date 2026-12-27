"""The room's names (protocol/room-names-v1.md): a scene's words and levels, a lamp's place and the TV's name, told
only to a tablet that asks, and the invented house of examples/ that uses them.

Every test here is local, with the fake homes of test_room_scenes and test_live_tv.
Run: python3 -m unittest test_room_names (from this directory)
"""
import argparse,asyncio,copy,json,unittest
from pathlib import Path
import light_groups,room,room_lights,server,test_live_tv,test_room_scenes
from light_groups import LightGroups,parse_room_scenes,shown_name
from test_room_options import R
from test_room_scenes import IN,OUT,LAMPS,THREE,scenes_file

EXAMPLES=Path(__file__).resolve().parent/'examples'
NAMES=R+['room-names-v1']

def labelled():
    """test_room_scenes' file with words for two of its scenes."""
    obj=scenes_file();obj['scenes'][0]['label']='Quiet hour';obj['scenes'][5]['label']='All white';return obj

def relabel(groups,obj):
    """Give the running adapter another room-scenes file."""
    groups.room=light_groups.bind_room_scenes(parse_room_scenes(obj,True),groups.lamps)
    groups.scene_ids={s['id']:s for s in groups.room['scenes']}

class WordsTests(unittest.TestCase):
    def test_words_a_tablet_can_show(self):
        for good in ('A','Film night','x'*24,'Été','Red · Green'):self.assertTrue(shown_name(good),good)
        for bad in ('',' ','x'*25,'a\nb','a\x00',7,None,['a'],'\U0001f3a8'*13):self.assertFalse(shown_name(bad),repr(bad))
    def test_a_scenes_label(self):
        parsed=parse_room_scenes(labelled(),True)['scenes']
        self.assertEqual(parsed[0]['label'],'Quiet hour');self.assertNotIn('label',parsed[1])
        for bad in ('','x'*25,None,3,'a\tb'):
            obj=labelled();obj['scenes'][0]['label']=bad
            with self.assertRaisesRegex(ValueError,'label is 1 to 24'):parse_room_scenes(obj,True)

class RoomWordsTests(test_room_scenes.RoomCase):
    def test_the_words_of_the_day(self):
        relabel(self.groups,labelled())
        words=self.groups.words()
        self.assertEqual(words['groups'],{'familyroom':{'lights':list(LAMPS)},'familyroom_ceiling':{'lights':['wall']}})
        self.assertEqual(words['scenes']['chill'],{'label':'Quiet hour','levels':[60,50]})
        self.assertEqual(words['scenes']['movie'],{'levels':[25,0]})
        self.assertEqual(words['scenes']['xmas_white'],{'label':'All white','season':'christmas','levels':[100,0]})
        self.groups.today=lambda:OUT;self.assertNotIn('xmas_white',self.groups.words()['scenes'])
        self.assertNotIn('light.',json.dumps(words))
    def test_the_lamps_are_placed_as_the_members_were_named(self):
        groups=LightGroups(self.lighting,'familyroom',self.entity,None,LAMPS[::-1])
        self.assertEqual(groups.words()['groups'],{'familyroom':{'lights':list(LAMPS[::-1])}})
        self.assertEqual(groups.words()['scenes']['all_off'],{'levels':[0]})

class LiveNamesTests(test_room_scenes.LiveRoomTests):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        relabel(self.groups,labelled());await self.gateway.refresh_groups()
    async def test_only_a_tablet_that_asks_is_told(self):
        r,w=await self.connection();plain=await self.capable(r,w)
        self.assertTrue(all(set(s)=={'id','available','active'} for s in plain['scenes']));await test_room_scenes.hang_up(w)
        r2,w2=await self.connection();named=await self.capable(r2,w2,NAMES)
        self.assertEqual(named['groups'][0]['lights'],list(LAMPS));self.assertEqual(named['groups'][1]['lights'],['wall'])
        self.assertEqual({k:named['scenes'][0][k] for k in ('id','label','levels')},{'id':'chill','label':'Quiet hour','levels':[60,50]})
        self.assertEqual(named['scenes'][5]['season'],'christmas')
        # Without the words it is the same frame.
        for row in named['groups']:row.pop('lights')
        for row in named['scenes']:
            for k in ('label','season','levels'):row.pop(k,None)
        self.assertEqual(named,plain)
        await test_room_scenes.hang_up(w2)
    async def test_changed_words_are_news_only_for_the_tablet_that_asked(self):
        for number,(actions,news) in enumerate(((R,False),(NAMES,True))):
            r,w=await self.connection();await self.capable(r,w,actions)
            obj=labelled();obj['scenes'][0]['label']='Reading %d'%number;relabel(self.groups,obj)
            await self.gateway.refresh_groups();await self.gateway.write(w,{'v':1,'type':'ping'})
            frame=await self.gateway.read(r);self.assertEqual(frame['type'],'light_groups' if news else 'pong')
            if news:self.assertEqual(frame['scenes'][0]['label'],'Reading 1')
            await test_room_scenes.hang_up(w)
# The inherited live tests are test_room_scenes' own; only the ones above belong here.
for name in dir(test_room_scenes.LiveRoomTests):
    if name.startswith('test_'):setattr(LiveNamesTests,name,None)

class LiveTvNameTests(unittest.IsolatedAsyncioTestCase):
    connection=test_live_tv.LiveTvTests.connection
    asyncSetUp=test_live_tv.LiveTvTests.asyncSetUp
    asyncTearDown=test_live_tv.LiveTvTests.asyncTearDown
    capable=test_live_tv.LiveTvTests.capable
    async def test_the_tvs_name(self):
        for name,actions,expected in ((None,test_live_tv.BOTH+['room-names-v1'],None),('Projector',test_live_tv.BOTH,None),('Projector',test_live_tv.BOTH+['room-names-v1'],'Projector')):
            self.tv.name=name
            r,w=await self.connection();rows=await self.capable(r,w,actions)
            self.assertEqual(rows[0].get('name'),expected);self.assertEqual('name' in rows[0],expected is not None);await test_live_tv.hang_up(w)

class SettingsTests(unittest.TestCase):
    ROOM={'version':1,'room':'den','name':'Reading room','state':'/var/lib/x','capabilities':{'tv':{'config':'tv.json','name':'Projector'}}}
    def test_a_room_file_names_the_room_and_its_tv(self):
        described=room.from_options(room.options_of(room.parse_room(self.ROOM),'/etc/x'))
        self.assertEqual((described['name'],described['tv']['name']),('Reading room','Projector'))
        plain=copy.deepcopy(self.ROOM);del plain['name'],plain['capabilities']['tv']['name']
        described=room.from_options(room.options_of(room.parse_room(plain),'/etc/x'))
        self.assertIsNone(described['name']);self.assertNotIn('name',described['tv'])
    def test_the_options_and_the_room_file_made_of_them(self):
        args=server.parser().parse_args('--credentials d --interface i --cert c --key k --tv-config T --room-name Den --tv-name Projector'.split())
        obj,_,_,_=room.room_file_of(args,'den','/var/lib/x')
        self.assertEqual((obj['name'],obj['capabilities']['tv']['name']),('Den','Projector'))
    def test_what_is_refused(self):
        for changes in ({'name':''},{'name':'x'*25},{'name':None},{'capabilities':{'tv':{'config':'tv.json','name':'a\nb'}}},
                        {'capabilities':{'rupertlife':{'config':'adapter.json'}}}):
            with self.assertRaises(ValueError,msg=repr(changes)):room.parse_room({**self.ROOM,**changes})
        for given in ({'tv_name':'Projector'},{'room_name':'x'*25},{'room_name':'Den','rupertlife_config':'A'}):
            with self.assertRaises(ValueError,msg=repr(given)):room.start_names(argparse.Namespace(**given))

class InventedHouseTests(unittest.TestCase):
    """examples/den, studio and greatroom: each file is one the gateway takes, and they fit each other."""
    def read(self,name,file):return json.loads((EXAMPLES/name/file).read_text())
    def test_the_rooms(self):
        for name in ('den','studio','greatroom'):
            with self.subTest(room=name):
                described=room.parse_room(self.read(name,'room.json'));private=self.read(name,'lights.example.json')
                self.assertTrue(all('example' in e for e in private['bindings'].values()))
                caps=described['capabilities']
                if 'room-lights' in caps:
                    parsed=room_lights.parse_room_lights(self.read(name,caps['room-lights']['file']))
                    room_lights.bind_room_lights(parsed,private);continue
                group=caps['light-groups'];scenes=parse_room_scenes(self.read(name,group['room_scenes']),True)
                light_groups.bind_room_scenes(scenes,{k:private['bindings'][k] for k in group['members']})
                self.assertEqual(len(set(private['bindings'])-set(group['members'])),1)      # the ceiling
                self.assertEqual(private['allowed_devices'],[name+'-tablet'])

if __name__=='__main__':unittest.main()
