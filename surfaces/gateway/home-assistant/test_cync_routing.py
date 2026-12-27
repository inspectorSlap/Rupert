"""The routing and availability patch, against the pinned pycync 0.6.1 and a fake connection.
Needs the unpatched library importable, so it runs inside the Home Assistant image as a
separate process. No sockets, no login, no bulb commands.

    python3 -m unittest test_cync_routing
"""
import asyncio,hashlib,inspect,re,struct,types,unittest
from pathlib import Path
import pycync.cync as installed_cync
import pycync.tcp.command_client as installed_client
import pycync.tcp.tcp_manager as installed_manager
from pycync.devices import create_device,device_storage
from pycync.devices.capabilities import CyncCapability,DEVICE_CAPABILITIES
from pycync.devices.groups import CyncGroup,CyncHome,CyncRoom
from pycync.exceptions import NoHubConnectedError
from pycync.tcp import packet_parser
from pycync.tcp.packet import MessageType,ParsedMessage,PipeCommandCode
import cync_routing as routing
from cync_frame_buffer import patch_source as patch_frame_buffer

HERE=Path(__file__).resolve().parent
HOME=900000
BULB=155                                    # a light that can carry commands, as in the house
# mesh id -> the account's device id. Mesh id 6 is in the home's record only.
MASTER_A,MASTER_B,LIVING,FAMILY_A,FAMILY_B,STUDY_A,STUDY_B=7,4,3,1,2,5,6
CLOUD={MASTER_A:107,MASTER_B:104,LIVING:103,FAMILY_A:101,FAMILY_B:102,STUDY_A:105}
STUDY_B_CLOUD_ID=106
GROUPS={'master':(32774,[MASTER_A,MASTER_B]),'living':(32770,[LIVING]),'study':(32773,[STUDY_A,STUDY_B]),'family':(32775,[FAMILY_A,FAMILY_B])}

def load(patched=True):
    source=inspect.getsource(installed_client)
    ns={'__name__':'pycync.tcp.command_client','__package__':'pycync.tcp'}
    exec(routing.patch_command_client(source) if patched else source,ns)
    return ns

class Wire:
    """Stands in for the connection: one entry per packet the client asks to be sent."""
    def __init__(self):self.sent=[];self.hold=None
    async def probe_devices(self,devices):self.sent.append(('probe',sorted(d.device_id for d in devices)))
    async def update_mesh_devices(self,hubs):
        if self.hold is not None:await self.hold.wait()
        self.sent.append(('query',sorted(d.device_id for d in hubs)))
    async def set_power_state(self,hub,mesh,group,on):self.sent.append(('power',hub.device_id,mesh,group,on))
    async def set_brightness(self,hub,mesh,v):self.sent.append(('level',hub.device_id,mesh,v))
    async def set_color_temp(self,hub,mesh,v):self.sent.append(('tone',hub.device_id,mesh,v))
    async def set_rgb(self,hub,mesh,v):self.sent.append(('rgb',hub.device_id,mesh,v))
    async def set_combo(self,hub,mesh,on,level,tone,rgb):self.sent.append(('combo',hub.device_id,mesh,on,level,tone,rgb))

class House:
    """Seven bulbs in four rooms, each room holding one group, as the vendor's record has it."""
    users=iter(range(5000,9000))
    def __init__(self,patched=True,with_mesh_only=True):
        self.ns=load(patched);self.now=1000.0
        self.ns['_clock']=lambda:self.now
        self.user=types.SimpleNamespace(user_id=next(House.users))
        self.client=self.ns['CommandClient'](self.user);self.wire=Wire();self.client._tcp_manager=self.wire
        self.bulbs={}
        for mesh,cloud in CLOUD.items():
            self.bulbs[mesh]=create_device({'id':cloud,'is_online':True},{'deviceID':HOME*3+mesh,'deviceType':BULB,'displayName':'b%d'%mesh},HOME,self.client)
        if with_mesh_only:
            ghost=create_device({'id':STUDY_B_CLOUD_ID,'is_online':False},{'deviceID':HOME*3+STUDY_B,'deviceType':BULB,'displayName':'b6'},HOME,self.client)
            ghost.mesh_only=True;self.bulbs[STUDY_B]=ghost
        self.groups={};rooms=[]
        for i,(name,(gid,members)) in enumerate(GROUPS.items()):
            group=CyncGroup(name,gid,HOME,[self.bulbs[m] for m in members if m in self.bulbs],self.client)
            self.groups[name]=group;rooms.append(CyncRoom(name+' room',32000+i,HOME,[group],[],self.client))
        self.rooms={r.name:r for r in rooms};self.home=CyncHome('home',HOME,rooms,[])
        device_storage.set_user_homes(self.user.user_id,[self.home])
        self.updates=[];device_storage.set_user_device_callback(self.user.user_id,self.updates.append)
    def close(self):device_storage._user_homes.pop(self.user.user_id,None)
    def message(self,m):asyncio.run(self.client.on_message_received(m))
    def probe_answers(self,*meshes):
        for mesh in meshes:self.message(ParsedMessage(MessageType.PROBE.value,True,CLOUD[mesh],b'',3))
    def status_answer(self,from_mesh,lists):
        self.message(ParsedMessage(MessageType.PIPE.value,True,CLOUD[from_mesh],{self.bulbs[m].unique_id:self.bulbs[m] for m in lists},3,PipeCommandCode.QUERY_DEVICE_STATUS_PAGES.value))
    def poll(self):asyncio.run(self.client.update_mesh_devices())
    def do(self,coroutine):
        self.wire.sent.clear();asyncio.run(coroutine);return list(self.wire.sent)
    def online(self):return sorted(m for m,b in self.bulbs.items() if b.is_online)

class Base(unittest.TestCase):
    def house(self,**kw):
        h=House(**kw);self.addCleanup(h.close);return h
    def all_linked(self,**kw):
        h=self.house(**kw);h.probe_answers(*CLOUD);return h

class Guards(unittest.TestCase):
    def test_the_bulb_type_can_carry_commands(self):
        for kind in (137,155):self.assertIn(CyncCapability.CAN_ACT_AS_WIFI_PROXY,DEVICE_CAPABILITIES[kind])
    def test_unknown_source_is_refused(self):
        for patch in (routing.patch_command_client,routing.patch_cync):
            with self.assertRaises(ValueError):patch('different version')
        with self.assertRaises(ValueError):routing.patch_command_client(inspect.getsource(installed_client)+'\n')
    def test_inputs_are_the_pinned_files_and_outputs_are_the_recorded_ones(self):
        sources={'tcp/command_client.py':inspect.getsource(installed_client),'cync.py':inspect.getsource(installed_cync)}
        recorded=dict(re.findall(r"^want_(\w+)=([0-9a-f]{64})$",(HERE/'install_cync_routing.sh').read_text(),re.M))
        for name,source in sources.items():
            self.assertEqual(hashlib.sha256(source.encode()).hexdigest(),routing.FILES[name])
            out=routing.PATCHES[name](source);key=name.rsplit('/',1)[-1][:-3]
            self.assertEqual(hashlib.sha256(out.encode()).hexdigest(),recorded[key+'_out'],name)
            self.assertEqual(routing.FILES[name],recorded[key+'_in'],name)
            self.assertEqual(routing.PATCHES[name](source),out)          # the same every time
        # The installer that recreates the container carries the same three files.
        carried=dict(re.findall(r"^known_(\w+)=([0-9a-f]{64})$",(HERE/'open_home_assistant_lan.sh').read_text(),re.M))
        self.assertEqual(carried,{'command_client':recorded['command_client_out'],'cync':recorded['cync_out'],'tcp_manager':recorded['tcp_manager']})
    def test_the_stage_the_generator_writes_is_what_the_installer_expects(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            originals=Path(tmp)/'originals';(originals/'tcp').mkdir(parents=True)
            (originals/'tcp/command_client.py').write_text(inspect.getsource(installed_client));(originals/'cync.py').write_text(inspect.getsource(installed_cync))
            routing.build(originals,Path(tmp)/'stage')
            sums=dict(line.split('  ')[::-1] for line in (Path(tmp)/'stage/SHA256SUMS').read_text().splitlines())
            recorded=dict(re.findall(r"^want_(\w+)=([0-9a-f]{64})$",(HERE/'install_cync_routing.sh').read_text(),re.M))
            self.assertEqual(sums,{'tcp/command_client.py':recorded['command_client_out'],'cync.py':recorded['cync_out']})
            for name,digest in sums.items():self.assertEqual(hashlib.sha256((Path(tmp)/'stage'/name).read_bytes()).hexdigest(),digest)
            (originals/'cync.py').write_text('something else')
            with self.assertRaises(ValueError):routing.build(originals,Path(tmp)/'other')
    def test_the_frame_buffer_repair_is_not_touched(self):
        self.assertNotIn('tcp/tcp_manager.py',routing.FILES)
        repaired=patch_frame_buffer(inspect.getsource(installed_manager))
        self.assertEqual(hashlib.sha256(repaired.encode()).hexdigest(),'ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16')
        self.assertIn('want_tcp_manager=ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16',(HERE/'install_cync_routing.sh').read_text())

class Routing(Base):
    def test_a_bulb_with_its_own_link_carries_its_own_command(self):
        h=self.all_linked()
        for mesh in CLOUD:
            bulb=h.bulbs[mesh]
            self.assertEqual(h.do(h.client.set_power_state(bulb,False)),[('power',CLOUD[mesh],mesh,0,False)])
            self.assertEqual(h.do(h.client.set_combo(bulb,True,40,14,None)),[('combo',CLOUD[mesh],mesh,True,40,14,None)])
            self.assertEqual(h.do(h.client.set_brightness(bulb,40)),[('level',CLOUD[mesh],mesh,40)])
            self.assertEqual(h.do(h.client.set_color_temp(bulb,14)),[('tone',CLOUD[mesh],mesh,14)])
            self.assertEqual(h.do(h.client.set_rgb(bulb,(1,2,3))),[('rgb',CLOUD[mesh],mesh,(1,2,3))])
    def test_the_command_and_its_target_are_what_the_library_sends_and_only_the_carrier_differs(self):
        new=self.all_linked();old=self.house(patched=False,with_mesh_only=False);old.probe_answers(*CLOUD)
        def both(call):
            return [h.do(call(h)) for h in (new,old)]
        for mesh in CLOUD:
            for call in (lambda h:h.client.set_power_state(h.bulbs[mesh],True),lambda h:h.client.set_combo(h.bulbs[mesh],True,70,None,(9,8,7)),
                         lambda h:h.client.set_brightness(h.bulbs[mesh],5),lambda h:h.client.set_color_temp(h.bulbs[mesh],90),lambda h:h.client.set_rgb(h.bulbs[mesh],(0,0,255))):
                a,b=both(call)
                self.assertEqual(len(a),1);self.assertEqual(len(b),1)
                self.assertEqual(a[0][:1]+a[0][2:],b[0][:1]+b[0][2:])            # all but the carrier
        for name in GROUPS:
            a,b=both(lambda h:h.client.set_combo(h.groups[name],True,70,14,None))
            self.assertEqual(a[0][:1]+a[0][2:],b[0][:1]+b[0][2:])
        # The unpatched library sends everything through one device, whatever the target.
        carriers={old.do(old.client.set_brightness(old.bulbs[m],5))[0][1] for m in CLOUD}
        self.assertEqual(len(carriers),1)
    def test_a_group_or_room_command_goes_through_a_member_as_one_command(self):
        h=self.all_linked()
        for name,(gid,members) in GROUPS.items():
            linked=[CLOUD[m] for m in members if m in CLOUD]
            sent=h.do(h.client.set_combo(h.groups[name],True,30,14,None))
            self.assertEqual(len(sent),1);self.assertIn(sent[0][1],linked);self.assertEqual(sent[0][2],gid)
            # On and off arrive as an address whose two bytes are the group id.
            address=types.SimpleNamespace(name=name,parent_home_id=HOME,mesh_reference_id=gid&0xFF,mesh_group_id=gid>>8)
            sent=h.do(h.client.set_power_state(address,False))
            self.assertEqual(sent,[('power',sent[0][1],gid&0xFF,gid>>8,False)]);self.assertIn(sent[0][1],linked)
            room=h.rooms[name+' room'];sent=h.do(h.client.set_brightness(room,30))
            self.assertEqual(len(sent),1);self.assertIn(sent[0][1],linked);self.assertEqual(sent[0][2],room.room_id)
    def test_a_bulb_with_no_link_of_its_own_goes_through_its_group_neighbour(self):
        h=self.all_linked()
        self.assertEqual(h.do(h.client.set_power_state(h.bulbs[STUDY_B],False)),[('power',CLOUD[STUDY_A],STUDY_B,0,False)])
        self.assertEqual(h.do(h.client.set_combo(h.groups['study'],True,30,14,None))[0][1],CLOUD[STUDY_A])
        # Even if someone sets its Wi-Fi flag, it never carries a command.
        h.bulbs[STUDY_B].set_wifi_connected(True);h.client._link_answered[STUDY_B_CLOUD_ID]=h.now
        self.assertEqual(h.do(h.client.set_power_state(h.bulbs[STUDY_B],False))[0][1],CLOUD[STUDY_A])
    def test_fallback_is_another_device_that_answers_and_is_listed_online(self):
        h=self.house();h.probe_answers(MASTER_A,MASTER_B,FAMILY_A)          # the living room lamp never answered a probe
        self.assertFalse(h.bulbs[LIVING].wifi_connected)
        h.bulbs[MASTER_A].is_online=False                                    # first in the home's list, but listed nowhere
        sent=h.do(h.client.set_power_state(h.bulbs[LIVING],True))
        self.assertEqual(sent,[('power',CLOUD[MASTER_B],LIVING,0,True)])
        # With nothing listed online, one that at least answers.
        for m in (MASTER_A,MASTER_B,FAMILY_A):h.bulbs[m].is_online=False
        self.assertEqual(h.do(h.client.set_power_state(h.bulbs[LIVING],True))[0][1],CLOUD[MASTER_A])
    def test_a_wifi_flag_alone_never_makes_a_carrier(self):
        h=self.all_linked();lamp=h.bulbs[LIVING]
        h.now+=routing.LINK_FRESH_SECONDS+1                                  # nobody has answered for a long time
        h.probe_answers(MASTER_A)                                            # one device answers again
        lamp.is_online=False                                                 # the lamp: flag still set, silent, listed nowhere
        self.assertTrue(lamp.wifi_connected)
        self.assertEqual(h.do(h.client.set_power_state(lamp,True)),[('power',CLOUD[MASTER_A],LIVING,0,True)])
        # Silent but still listed, with another device answering: the one that answers.
        lamp.is_online=True
        self.assertEqual(h.do(h.client.set_power_state(lamp,True))[0][1],CLOUD[MASTER_A])
        # Nothing answers, the lamp is still listed online: itself, as before the patch would allow.
        h.now+=routing.LINK_FRESH_SECONDS+1
        self.assertEqual(h.do(h.client.set_power_state(lamp,True))[0][1],CLOUD[LIVING])
        # Nothing answers and nothing is listed: refused, and nothing is sent.
        for bulb in h.bulbs.values():bulb.is_online=False
        h.wire.sent.clear()
        with self.assertRaises(NoHubConnectedError):asyncio.run(h.client.set_power_state(lamp,True))
        with self.assertRaises(NoHubConnectedError):asyncio.run(h.client.set_combo(h.groups['master'],True,30,14,None))
        self.assertEqual(h.wire.sent,[])
    def test_a_command_sends_exactly_one_packet_and_no_probe_or_query(self):
        h=self.all_linked()
        for call in (h.client.set_power_state(h.bulbs[MASTER_A],True),h.client.set_combo(h.groups['family'],True,5,None,None),h.client.set_rgb(h.bulbs[STUDY_B],(1,1,1))):
            sent=h.do(call);self.assertEqual(len(sent),1);self.assertNotIn(sent[0][0],('probe','query'))
    def test_input_limits_are_still_refused_before_anything_is_sent(self):
        h=self.all_linked();h.wire.sent.clear()
        for bad in (h.client.set_brightness(h.bulbs[LIVING],101),h.client.set_color_temp(h.bulbs[LIVING],0),h.client.set_rgb(h.bulbs[LIVING],(256,0,0)),h.client.set_combo(h.bulbs[LIVING],True,101)):
            with self.assertRaises(Exception):asyncio.run(bad)
        self.assertEqual(h.wire.sent,[])
    def test_the_bytes_on_the_wire_name_the_target_as_carrier_through_the_repaired_connection(self):
        ns={'__name__':'pycync.tcp.tcp_manager','__package__':'pycync.tcp'}
        exec(patch_frame_buffer(inspect.getsource(installed_manager)),ns)
        h=self.all_linked();manager=object.__new__(ns['TcpManager']);written=[]
        async def send(packet):written.append(bytes(packet))
        manager._send_request=send;h.client._tcp_manager=manager
        asyncio.run(h.client.set_power_state(h.bulbs[LIVING],True))
        self.assertEqual(len(written),1)
        self.assertEqual(written[0][0]>>4,MessageType.PIPE.value)
        self.assertEqual(struct.unpack('>I',written[0][5:9])[0],CLOUD[LIVING])
        written.clear();asyncio.run(h.client.update_mesh_devices())
        self.assertEqual(sorted(struct.unpack('>I',p[5:9])[0] for p in written),sorted(CLOUD.values()))

class Status(Base):
    def test_the_query_goes_to_every_device_with_its_own_link_and_no_other(self):
        h=self.house();h.probe_answers(MASTER_A,MASTER_B,FAMILY_A,FAMILY_B,STUDY_A)   # the living room lamp has not answered
        h.wire.sent.clear();h.poll()
        linked=sorted(CLOUD[m] for m in (MASTER_A,MASTER_B,FAMILY_A,FAMILY_B,STUDY_A))
        self.assertEqual(h.wire.sent,[('probe',[CLOUD[LIVING]]),('query',linked)])   # the absent one is probed, not queried
        self.assertNotIn(STUDY_B_CLOUD_ID,[i for kind,ids in h.wire.sent for i in ids])
        h.probe_answers(LIVING)
        for m in CLOUD:h.status_answer(m,[m])
        h.wire.sent.clear();h.poll()
        self.assertEqual(h.wire.sent,[('query',sorted(CLOUD.values()))])             # one small query each, nothing else
    def test_a_device_that_did_not_answer_is_probed_with_the_next_poll(self):
        h=self.all_linked();h.poll()
        for m in CLOUD:
            if m!=LIVING:h.status_answer(m,[m])
        h.wire.sent.clear();h.poll()
        self.assertEqual(h.wire.sent,[('probe',[CLOUD[LIVING]]),('query',sorted(CLOUD.values()))])
    def test_login_probes_the_accounts_own_devices_only(self):
        h=self.house();h.wire.sent.clear()
        h.message(ParsedMessage(MessageType.LOGIN.value,True,None,None,3))
        self.assertEqual(h.wire.sent,[('probe',sorted(CLOUD.values()))])
    def test_one_answer_does_not_mark_another_device_offline(self):
        h=self.all_linked();h.poll()
        h.status_answer(MASTER_A,[MASTER_A,MASTER_B,FAMILY_A,FAMILY_B])
        self.assertEqual(h.online(),sorted(CLOUD))                                    # nobody dropped by one answer
        h.status_answer(LIVING,[LIVING]);h.status_answer(STUDY_A,[STUDY_A,STUDY_B])
        self.assertEqual(h.online(),sorted(h.bulbs))                                  # the mesh-only bulb comes online by being listed
        # The unpatched library: the same first answer turns the living room lamp off line.
        old=self.house(patched=False,with_mesh_only=False);old.probe_answers(*CLOUD)
        old.status_answer(MASTER_A,[MASTER_A,MASTER_B,FAMILY_A,FAMILY_B])
        self.assertNotIn(LIVING,old.online())
    def test_offline_only_after_two_answered_polls_list_it_nowhere_and_online_again_at_once(self):
        h=self.all_linked();everyone=sorted(CLOUD)
        def round_without_living():
            h.poll()
            for m in CLOUD:
                if m!=LIVING:h.status_answer(m,[x for x in CLOUD if x!=LIVING])
        round_without_living();self.assertEqual(h.online(),everyone)
        round_without_living();self.assertEqual(h.online(),everyone)                 # one full poll missed: still online
        h.poll();self.assertEqual(h.online(),[m for m in everyone if m!=LIVING])     # two: offline
        h.status_answer(MASTER_A,[LIVING]);self.assertEqual(h.online(),everyone)     # listed once: back at once
        round_without_living();h.poll();self.assertEqual(h.online(),everyone)        # and the count started again
    def test_a_poll_nobody_answered_changes_nothing(self):
        h=self.all_linked();h.poll()
        for m in CLOUD:h.status_answer(m,[x for x in CLOUD if x!=LIVING])
        for _ in range(5):h.poll()
        self.assertEqual(h.online(),sorted(CLOUD))                                   # one missed poll, then silence
    def test_the_device_that_answers_is_present_even_if_its_own_page_omits_it(self):
        h=self.all_linked()
        for _ in range(3):
            h.poll();h.status_answer(LIVING,[])
        self.assertIn(LIVING,h.online());self.assertNotIn(MASTER_A,h.online())
    def test_polls_do_not_stack_while_the_connection_is_down(self):
        h=self.all_linked()
        async def scenario():
            h.wire.hold=asyncio.Event();h.wire.sent.clear()
            first=asyncio.create_task(h.client.update_mesh_devices());await asyncio.sleep(0)
            for _ in range(4):await asyncio.wait_for(h.client.update_mesh_devices(),1)   # each returns at once
            self.assertEqual(h.wire.sent,[])
            h.wire.hold.set();await first
        asyncio.run(scenario())
        self.assertEqual(h.wire.sent,[('query',sorted(CLOUD.values()))])
        h.wire.hold=None;h.wire.sent.clear();h.poll();self.assertEqual(len(h.wire.sent),2)   # and the next one goes out
    def test_updates_still_reach_the_listener_unchanged(self):
        h=self.all_linked();h.updates.clear()
        h.status_answer(MASTER_A,[MASTER_A]);data={'x':object()}
        h.message(ParsedMessage(MessageType.SYNC.value,False,CLOUD[STUDY_A],data,3))
        self.assertEqual(len(h.updates),2);self.assertIs(h.updates[1],data)
        self.assertEqual(h.updates[0],{h.bulbs[MASTER_A].unique_id:h.bulbs[MASTER_A]})
    def test_a_state_report_keeps_the_senders_link_fresh(self):
        h=self.all_linked();h.now+=routing.LINK_FRESH_SECONDS+1
        self.assertFalse(h.client._link_is_fresh(h.bulbs[STUDY_A]))
        h.message(ParsedMessage(MessageType.SYNC.value,False,CLOUD[STUDY_A],{},3))
        self.assertTrue(h.client._link_is_fresh(h.bulbs[STUDY_A]))
    def test_no_home_device_with_a_link_is_still_an_error(self):
        h=self.house();h.client._device_statuses_updated=True
        with self.assertRaises(NoHubConnectedError):h.poll()
        with self.assertRaises(NoHubConnectedError):asyncio.run(h.client.set_power_state(h.bulbs[LIVING],True))

class MeshOnly(unittest.TestCase):
    def homes(self,patched,record):
        source=inspect.getsource(installed_cync)
        ns={'__name__':'pycync.cync','__package__':'pycync'}
        exec(routing.patch_cync(source) if patched else source,ns)
        user=types.SimpleNamespace(user_id=next(House.users))
        account=[{'id':HOME,'product_id':'p','name':'home','source':5}]+[{'id':c,'product_id':'q','mac':'m','is_online':True,'source':1} for c in CLOUD.values()]
        async def request(url):return account if url.endswith('/subscribe/devices') else record
        cync=ns['Cync'](types.SimpleNamespace(user=user,_send_user_request=request))
        asyncio.run(cync.refresh_home_info())
        self.addCleanup(device_storage._user_homes.pop,user.user_id,None)
        return device_storage.get_user_homes(user.user_id)
    def record(self,extra=None):
        bulbs=[{'deviceID':HOME*3+m,'deviceType':BULB,'displayName':'b%d'%m,'switchID':c} for m,c in CLOUD.items()]
        bulbs.append({'deviceID':HOME*3+STUDY_B,'deviceType':BULB,'displayName':'b6','switchID':STUDY_B_CLOUD_ID})
        bulbs+=extra or []
        groups=[{'displayName':n,'groupID':g,'isSubgroup':True,'deviceIDArray':m} for n,(g,m) in GROUPS.items()]
        rooms=[{'displayName':n+' room','groupID':32000+i,'isSubgroup':False,'deviceIDArray':[],'subgroupIDArray':[g]} for i,(n,(g,m)) in enumerate(GROUPS.items())]
        return {'bulbsArray':bulbs,'groupsArray':groups+rooms}
    def test_a_bulb_in_the_homes_record_only_becomes_a_device_in_its_group(self):
        before=self.homes(False,self.record())[0];after=self.homes(True,self.record())[0]
        self.assertEqual(len(before.get_flattened_device_list()),6);self.assertEqual(len(after.get_flattened_device_list()),7)
        ghost=[d for d in after.get_flattened_device_list() if getattr(d,'mesh_only',False)]
        self.assertEqual(len(ghost),1)
        self.assertEqual((ghost[0].device_id,ghost[0].isolated_mesh_id,ghost[0].is_online,ghost[0].wifi_connected),(STUDY_B_CLOUD_ID,STUDY_B,False,False))
        study=[g for r in after.rooms for g in r.groups if g.name=='study'][0]
        self.assertEqual(sorted(d.isolated_mesh_id for d in study.devices),[STUDY_A,STUDY_B])
        # Everything the account does hold is created exactly as before.
        shape=lambda home:sorted((d.device_id,d.unique_id,type(d).__name__,d.is_online) for d in home.get_flattened_device_list() if not getattr(d,'mesh_only',False))
        self.assertEqual(shape(before),shape(after))
        self.assertEqual(len({d.unique_id for d in after.get_flattened_device_list()}),7)
    def test_a_record_without_a_usable_cloud_id_is_left_out_as_before(self):
        odd=[{'deviceID':HOME*3+8,'deviceType':BULB,'displayName':'x','switchID':0},{'deviceID':HOME*3+9,'deviceType':BULB,'displayName':'y'},
             {'deviceID':HOME*3+10,'deviceType':BULB,'displayName':'z','switchID':CLOUD[LIVING]},{'deviceID':HOME*3+11,'deviceType':BULB,'displayName':'w','switchID':'106'}]
        home=self.homes(True,self.record(odd))[0]
        self.assertEqual(sorted(d.isolated_mesh_id for d in home.get_flattened_device_list()),sorted(list(CLOUD)+[STUDY_B,10]))   # 10 is a second record of a device the account holds, as before
    def test_a_status_page_naming_it_is_no_longer_discarded(self):
        def page(meshes):
            body=b'\x00'*4+struct.pack('<H',len(meshes))
            for mesh in meshes:
                entry=bytearray(24);entry[0:2]=struct.pack('<H',mesh);entry[3]=1;entry[8]=1;entry[12]=50;entry[16]=14;body+=bytes(entry)
            return bytearray(body)
        before=self.homes(False,self.record())[0].get_flattened_device_list();after=self.homes(True,self.record())[0].get_flattened_device_list()
        with self.assertRaises(ValueError):packet_parser._parse_device_status_pages_command(page([STUDY_A,STUDY_B]),before)     # the library fault
        listed=packet_parser._parse_device_status_pages_command(page([STUDY_A,STUDY_B]),after)
        self.assertEqual(len(listed),2)

if __name__=='__main__':unittest.main()
