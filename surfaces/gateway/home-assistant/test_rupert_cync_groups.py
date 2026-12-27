"""The group light's logic, with fake Cync objects. Needs Home Assistant importable, so it
runs inside the Home Assistant container as a separate process (it touches nothing there):

    python3 -m unittest test_rupert_cync_groups        # with custom_components beside it
"""
import asyncio,enum,sys,types,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from homeassistant.components.light import ATTR_BRIGHTNESS,ATTR_COLOR_TEMP_KELVIN,ATTR_RGB_COLOR,ColorMode
from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import HomeAssistantError
import custom_components.rupert_cync_groups.light as m

class Cap(enum.Enum):ON_OFF=1;DIMMING=2;CCT_COLOR=3;RGB_COLOR=4
class Lamp:
    def __init__(self,home,number,on=True,online=True,brightness=50,color_mode=14,rgb=(0,0,0)):
        self.parent_home_id=home;self.device_id=number;self.is_on=on;self.is_online=online
        self.brightness=brightness;self.color_mode=color_mode;self.rgb=rgb
        self.unique_id='library-%s-%s'%(home,number)      # deliberately not the registry's form
        self.capabilities=frozenset(Cap)
class Client:
    """Stands in for the integration's command client: one entry per command sent."""
    def __init__(self,calls):self.calls=calls
    async def set_power_state(self,target,on):
        self.calls.append(('on' if on else 'off',target.name));self.power=(target.parent_home_id,target.mesh_reference_id,target.mesh_group_id)
    async def set_combo(self,target,on,level,tone=None,rgb=None):self.calls.append(('combo',target.name,on,level,tone,rgb))
    async def set_color_temp(self,target,v):self.calls.append(('tone',target.name,v))
    async def set_rgb(self,target,v):self.calls.append(('rgb',target.name,v))
    async def set_brightness(self,target,v):self.calls.append(('level',target.name,v))
class Group:
    """As the library's groups are: their own capabilities come out empty and their own
    methods refuse, so the light must not use either."""
    capabilities=frozenset();parent_home_id=7;mesh_reference_id=40000;mesh_group_id=0
    def __init__(self,name,devices,calls):self.name=name;self.devices=devices;self.calls=calls;self._command_client=Client(calls)
    async def turn_on(self):raise AssertionError('the group method refuses every group')
    turn_off=set_color_temp=set_rgb=set_brightness=turn_on
class Room(Group):
    def __init__(self,name,devices,groups,calls):super().__init__(name,devices,calls);self.groups=groups
class Home:
    def __init__(self,rooms):self.rooms=rooms
class Hass:
    def __init__(self,entries):self.entries=entries;self.config_entries=types.SimpleNamespace(async_entries=lambda domain:self.entries if domain=='cync' else [])
def entry(homes,data=None,state=ConfigEntryState.LOADED):
    return types.SimpleNamespace(state=state,runtime_data=types.SimpleNamespace(cync=types.SimpleNamespace(get_homes=lambda:homes),data=data))
def run(c):return asyncio.run(c)

class GroupLightTests(unittest.TestCase):
    def setUp(self):
        self.calls=[];self.left=Lamp(7,1);self.right=Lamp(7,2);self.other=Lamp(7,3)
        self.pair=Group('pair',[self.left,self.right],self.calls)
        self.bedroom=Room('bedroom',[],[self.pair],self.calls)
        self.elsewhere=Room('elsewhere',[self.other],[],self.calls)
        self.homes=[Home([self.elsewhere,self.bedroom])]
        self.hass=Hass([entry(self.homes)])
        self.light=m.CyncGroupLight(self.hass,'Test lamps',frozenset({'7-1','7-2'}))
    def test_only_the_group_with_exactly_these_lamps_is_found(self):
        self.assertIs(m.find_target(self.homes,frozenset({'7-1','7-2'})),self.pair)
        self.assertIsNone(m.find_target(self.homes,frozenset({'7-1'})))
        self.assertIsNone(m.find_target(self.homes,frozenset({'7-1','7-2','7-3'})))
        self.assertIsNone(m.find_target(self.homes,frozenset({'7-1','7-3'})))
        self.assertIs(m.find_target(self.homes,frozenset({'7-3'})),self.elsewhere)     # a room, when no group matches
        self.bedroom.groups=[];self.bedroom.devices=[self.left,self.right]
        self.assertIs(m.find_target(self.homes,frozenset({'7-1','7-2'})),self.bedroom)
    def test_every_request_is_one_group_command(self):
        for kwargs,expected in (
            ({},('on','pair')),
            ({ATTR_BRIGHTNESS:77},('combo','pair',True,30,14,None)),             # the tone both lamps hold goes with it
            ({ATTR_BRIGHTNESS:179},('combo','pair',True,70,14,None)),            # 70% asked for is 70 sent
            ({ATTR_BRIGHTNESS:179,ATTR_COLOR_TEMP_KELVIN:2700},('combo','pair',True,70,14,None)),
            ({ATTR_BRIGHTNESS:13,ATTR_RGB_COLOR:(160,0,255)},('combo','pair',True,5,None,(160,0,255))),
            ({ATTR_COLOR_TEMP_KELVIN:2700},('tone','pair',14)),
            ({ATTR_COLOR_TEMP_KELVIN:2000},('tone','pair',1)),
            ({ATTR_COLOR_TEMP_KELVIN:6500},('tone','pair',90)),
            ({ATTR_RGB_COLOR:[160,0,255]},('rgb','pair',(160,0,255))),
        ):
            self.calls.clear();run(self.light.async_turn_on(**kwargs))
            self.assertEqual(self.calls,[expected],kwargs)
        self.calls.clear();run(self.light.async_turn_off());self.assertEqual(self.calls,[('off','pair')])
    def test_on_and_off_address_the_group_by_both_bytes_of_its_mesh_id(self):
        # Found on the lamps' Home Assistant: the first room-off request failed unsent with
        # OverflowError. The library writes a group's id into one byte for on/off only.
        from pycync.tcp import inner_packet_builder as packets
        with self.assertRaises(OverflowError):packets.build_power_state_inner_packet(1,40000,0,True)   # the library fault
        for on in (True,False):
            run(self.light.async_turn_on() if on else self.light.async_turn_off())
            home,low,high=self.pair._command_client.power
            self.assertEqual((home,low,high),(7,40000&0xFF,40000>>8))
            # The two bytes land where every other command carries the two-byte id.
            power=bytes(packets.build_power_state_inner_packet(1,low,high,on));level=bytes(packets.build_brightness_inner_packet(1,40000,50))
            where=level.index((40000).to_bytes(2,'little'))
            self.assertEqual(power[where:where+2],(40000).to_bytes(2,'little'))
        # A single lamp's id fits one byte and is unchanged by this.
        self.assertEqual((m.PowerAddress(types.SimpleNamespace(mesh_reference_id=9,parent_home_id=7)).mesh_reference_id,
                          m.PowerAddress(types.SimpleNamespace(mesh_reference_id=9,parent_home_id=7)).mesh_group_id),(9,0))
        for bad in (0,-1,70000,None,'40000'):
            self.pair.mesh_reference_id=bad;self.calls.clear()
            with self.assertRaises(HomeAssistantError):run(self.light.async_turn_off())
            self.assertEqual(self.calls,[])
    def test_a_level_alone_never_writes_the_no_tone_value_when_it_can_be_avoided(self):
        # With no tone the combined command writes "none", and these lamps then report no
        # brightness: the state they were found in, in which nothing could be confirmed.
        level={ATTR_BRIGHTNESS:77}
        def sent():
            self.calls.clear();run(self.light.async_turn_on(**level));return list(self.calls)
        # Both hold the same colour: it is sent again with the level, on or off.
        for lamp in (self.left,self.right):lamp.color_mode=254;lamp.rgb=[0,0,240]
        self.assertEqual(sent(),[('combo','pair',True,30,None,(0,0,240))])
        self.right.is_on=False;self.assertEqual(sent(),[('combo','pair',True,30,None,(0,0,240))])
        # Different tones, both on: brightness alone, so each lamp keeps its own.
        self.right.is_on=True;self.right.color_mode=90
        self.assertEqual(sent(),[('level','pair',30)])
        self.right.color_mode=254;self.right.rgb=(160,0,255);self.assertEqual(sent(),[('level','pair',30)])
        self.left.color_mode=14;self.right.color_mode=90;self.assertEqual(sent(),[('level','pair',30)])
        # Neither reports a tone, both on: brightness alone again.
        self.left.color_mode=255;self.right.color_mode=0;self.assertEqual(sent(),[('level','pair',30)])
        # Different tones and one lamp off: the one case left to the command with no tone.
        self.left.color_mode=14;self.right.color_mode=90;self.right.is_on=False
        self.assertEqual(sent(),[('combo','pair',True,30,None,None)])
        # Whatever the case, it is one command.
        self.assertEqual(len(sent()),1)
        # The newest states the integration has are the ones used.
        fresh=Lamp(7,2,color_mode=14);self.hass.entries[0].runtime_data.data={self.right.unique_id:fresh}
        self.assertEqual(sent(),[('combo','pair',True,30,14,None)])
    def test_the_real_library_group_is_driven_through_the_client_in_one_command(self):
        # The library's own group refuses every request because its capabilities are always
        # empty. Found on the lamps' Home Assistant: the first live request failed unsent.
        from pycync.devices.groups import CyncGroup,CyncRoom
        from pycync.devices.capabilities import CyncCapability as C
        calls=[];client=Client(calls)
        def lamp(number,caps):
            d=Lamp(7,number);d.capabilities=frozenset(caps);return d
        full=(C.ON_OFF,C.DIMMING,C.CCT_COLOR,C.RGB_COLOR)
        group=CyncGroup('pair',40000,7,[lamp(1,full),lamp(2,full)],client)
        self.assertEqual(group.capabilities,frozenset())                      # the library fault this works around
        self.assertEqual(m.capabilities_of(group),{'ON_OFF','DIMMING','CCT_COLOR','RGB_COLOR'})
        self.hass.entries=[entry([Home([CyncRoom('bedroom',900,7,[group],[],client)])])]
        run(self.light.async_turn_on(**{ATTR_RGB_COLOR:(0,0,255)}));run(self.light.async_turn_off());run(self.light.async_turn_on())
        run(self.light.async_turn_on(**{ATTR_BRIGHTNESS:179}))
        self.assertEqual(calls,[('rgb','pair',(0,0,255)),('off','pair'),('on','pair'),('combo','pair',True,70,14,None)])
        self.assertEqual((group.mesh_reference_id,group.mesh_group_id,group.parent_home_id),(40000,0,7))
        run(self.light.async_update())
        self.assertEqual(self.light.supported_color_modes,{ColorMode.COLOR_TEMP,ColorMode.RGB})
        # A lamp that cannot do colour: colour is refused unsent, and not offered.
        calls.clear();group.devices[1].capabilities=frozenset((C.ON_OFF,C.DIMMING,C.CCT_COLOR))
        with self.assertRaises(HomeAssistantError):run(self.light.async_turn_on(**{ATTR_RGB_COLOR:(0,0,255)}))
        self.assertEqual(calls,[]);run(self.light.async_update())
        self.assertEqual(self.light.supported_color_modes,{ColorMode.COLOR_TEMP})
    def test_a_library_error_is_reported_and_not_retried(self):
        async def broken(target,on):self.calls.append('tried');raise RuntimeError('socket')
        self.pair._command_client.set_power_state=broken
        with self.assertRaises(HomeAssistantError):run(self.light.async_turn_on())
        self.assertEqual(self.calls,['tried'])
    def test_a_white_tone_and_a_colour_together_are_refused_and_nothing_is_sent(self):
        with self.assertRaises(HomeAssistantError):run(self.light.async_turn_on(**{ATTR_COLOR_TEMP_KELVIN:2700,ATTR_RGB_COLOR:(1,2,3)}))
        self.assertEqual(self.calls,[])
    def test_nothing_is_sent_when_the_integration_or_the_group_is_missing(self):
        for entries in ([],[entry(self.homes,state=ConfigEntryState.SETUP_RETRY)],[entry([Home([self.elsewhere])])]):
            self.hass.entries=entries
            with self.assertRaises(HomeAssistantError):run(self.light.async_turn_on())
            with self.assertRaises(HomeAssistantError):run(self.light.async_turn_off())
            run(self.light.async_update());self.assertFalse(self.light.available)
        self.assertEqual(self.calls,[])
    def test_it_follows_the_integration_through_a_reload(self):
        run(self.light.async_turn_on());calls=[]
        fresh=Group('pair-after-reload',[Lamp(7,1),Lamp(7,2)],calls)
        self.hass.entries=[entry([Home([Room('bedroom',[],[fresh],calls)])])]
        run(self.light.async_turn_off())
        self.assertEqual(calls,[('off','pair-after-reload')]);self.assertEqual(self.calls,[('on','pair')])
    def test_it_reports_only_what_every_lit_lamp_agrees_on(self):
        run(self.light.async_update())
        self.assertTrue(self.light.available);self.assertTrue(self.light.is_on)
        self.assertEqual((self.light.color_mode,self.light.brightness,self.light.color_temp_kelvin),(ColorMode.COLOR_TEMP,128,2699))
        self.assertEqual(self.light.extra_state_attributes,{'cync_target':'group','member_count':2})
        self.right.brightness=25;run(self.light.async_update());self.assertIsNone(self.light.brightness)       # levels differ
        self.right.brightness=50;self.right.color_mode=254;self.right.rgb=(160,0,240);run(self.light.async_update())
        self.assertEqual(self.light.color_mode,ColorMode.UNKNOWN);self.assertIsNone(self.light.brightness)       # modes differ
        self.left.color_mode=254;self.left.rgb=(160,0,240);run(self.light.async_update())
        self.assertEqual((self.light.color_mode,self.light.rgb_color),(ColorMode.RGB,(160,0,240)))
        self.left.is_on=False;run(self.light.async_update());self.assertTrue(self.light.is_on)                   # one lit lamp: on
        self.right.is_on=False;run(self.light.async_update());self.assertFalse(self.light.is_on)
        self.right.is_online=False;run(self.light.async_update());self.assertFalse(self.light.available)
    def test_it_uses_the_integrations_newest_lamp_states(self):
        newer=Lamp(7,2,on=False)
        self.hass.entries=[entry(self.homes,data={self.right.unique_id:newer,self.left.unique_id:Lamp(7,1,on=False)})]
        run(self.light.async_update());self.assertFalse(self.light.is_on)
    def test_setup_makes_one_light_only_for_cync_lamps(self):
        import homeassistant.helpers.entity_registry as er
        known={'light.l':types.SimpleNamespace(platform='cync',unique_id='7-1'),'light.r':types.SimpleNamespace(platform='cync',unique_id='7-2'),
               'light.hue':types.SimpleNamespace(platform='hue',unique_id='x')}
        original=er.async_get;er.async_get=lambda hass:types.SimpleNamespace(async_get=known.get)
        try:
            made=[]
            def add(entities,update=False):made.extend(entities)
            run(m.async_setup_platform(self.hass,{'members':['light.l','light.r'],'name':'Lamps'},add))
            self.assertEqual(len(made),1);self.assertEqual(made[0]._members,frozenset({'7-1','7-2'}))
            for members in (['light.l','light.hue'],['light.l','light.missing']):
                made.clear();run(m.async_setup_platform(self.hass,{'members':members,'name':'Lamps'},add));self.assertEqual(made,[])
        finally:er.async_get=original
    def test_the_platform_schema(self):
        import voluptuous as vol
        ok=m.PLATFORM_SCHEMA({'platform':'rupert_cync_groups','name':'Lamps','members':['light.a','light.b']})
        self.assertEqual(ok['members'],['light.a','light.b'])
        for bad in ({'platform':'rupert_cync_groups','name':'Lamps','members':['light.a']},{'platform':'rupert_cync_groups','members':['light.a','light.b']},
                    {'platform':'rupert_cync_groups','name':'Lamps','members':['not an entity','light.b']}):
            with self.assertRaises(vol.Invalid):m.PLATFORM_SCHEMA(bad)
    def test_a_group_named_by_cync_is_found_only_alone_and_with_the_right_count(self):
        self.assertIs(m.find_named(self.homes,'pair',2),self.pair)
        for name,count in (('pair',1),('pair',3),('Pair',2),('nobody',2),('',2)):self.assertIsNone(m.find_named(self.homes,name,count))
        self.assertIs(m.find_named(self.homes,'bedroom',2),self.bedroom)             # a room, when no group has the name
        self.assertIs(m.find_named(self.homes,'elsewhere',1),self.elsewhere)
        self.elsewhere.groups=[Group('pair',[self.other],self.calls)]                # a second group of the same name
        self.assertIsNone(m.find_named(self.homes,'pair',2));self.assertIsNone(m.find_named(self.homes,'pair',1))
        self.elsewhere.groups=[Group('bedroom',[self.other],self.calls)]             # a group outranks a room of the same name
        self.assertIsNone(m.find_named(self.homes,'bedroom',2));self.assertIs(m.find_named(self.homes,'bedroom',1),self.elsewhere.groups[0])
    def test_a_named_group_light_needs_no_entities_and_sends_one_group_command(self):
        light=m.CyncGroupLight(self.hass,'Named lamps',frozenset(),('pair',2))
        self.assertEqual(light.unique_id,'rupert_cync_group_named_pair');self.assertNotEqual(light.unique_id,self.light.unique_id)
        self.assertEqual(m.CyncGroupLight(self.hass,'x',frozenset(),('Study Ceiling #2',2)).unique_id,'rupert_cync_group_named_study_ceiling__2')
        run(light.async_update());self.assertTrue(light.available)
        self.assertEqual(light.extra_state_attributes,{'cync_target':'group','member_count':2})
        run(light.async_turn_off());run(light.async_turn_on(**{ATTR_BRIGHTNESS:77}))
        self.assertEqual(self.calls,[('off','pair'),('combo','pair',True,30,14,None)])
        home,low,high=self.pair._command_client.power;self.assertEqual((home,low,high),(7,40000&0xFF,40000>>8))
        # A lamp unreachable to the integration makes the light unavailable, as for members.
        self.right.is_online=False;run(light.async_update());self.assertFalse(light.available);self.right.is_online=True
        # The group no longer holds the stated number of lamps: unavailable, and nothing is sent.
        self.calls.clear();self.pair.devices=[self.left];run(light.async_update());self.assertFalse(light.available)
        with self.assertRaises(HomeAssistantError):run(light.async_turn_off())
        with self.assertRaises(HomeAssistantError):run(light.async_turn_on())
        self.assertEqual(self.calls,[])
        # The member form is as strict as before: the same change loses its group too.
        with self.assertRaises(HomeAssistantError):run(self.light.async_turn_off())
        self.assertEqual(self.calls,[])
    def test_setup_by_cync_group_name_asks_the_registry_nothing(self):
        import homeassistant.helpers.entity_registry as er
        original=er.async_get
        def never(hass):raise AssertionError('the entity registry is not needed for a named group')
        er.async_get=never
        try:
            made=[]
            def add(entities,update=False):made.extend(entities)
            run(m.async_setup_platform(self.hass,{'cync_group':'pair','member_count':2,'name':'Lamps'},add))
            self.assertEqual(len(made),1);self.assertEqual((made[0]._named,made[0]._members,made[0].name),(('pair',2),frozenset(),'Lamps'))
        finally:er.async_get=original
    def test_the_platform_schema_takes_one_form_or_the_other(self):
        import voluptuous as vol
        base={'platform':'rupert_cync_groups','name':'Lamps'}
        ok=m.PLATFORM_SCHEMA({**base,'cync_group':'Study Ceiling','member_count':'2'})
        self.assertEqual((ok['cync_group'],ok['member_count']),('Study Ceiling',2));self.assertNotIn('members',ok)
        for bad in ({**base},{**base,'cync_group':'x'},{**base,'member_count':2},{**base,'cync_group':'x','member_count':0},{**base,'cync_group':'x','member_count':9},
                    {**base,'cync_group':'','member_count':2},{**base,'cync_group':'x','member_count':2,'members':['light.a','light.b']},
                    {**base,'members':['light.a','light.b'],'member_count':2}):
            with self.assertRaises(vol.Invalid):m.PLATFORM_SCHEMA(bad)
if __name__=='__main__':unittest.main()
