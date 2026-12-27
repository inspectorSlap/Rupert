"""What a gateway instance is: its room description (protocol/room-v1.md).

One internal description, from either of the two ways an instance is started:

  --room room.json     the room's capabilities and their non-secret settings, one file
                       (protocol/schemas/room-v1.json). Entity ids and tokens stay in the private
                       files it names (lights.json, tv.json, tvtext.json, tvtitles.json, doorbell.json,
                       adapter.json).
  the old options      --home-assistant-config, --light-group, --tv-config, --doorbell, ... as
                       the instances ran before room.json. Kept so that a gateway keeps running
                       unchanged until install_room_instance.sh --update moves it to room.json.

A room file is translated into exactly the options it stands for and then read by the same
code as the options (describe), so the two give the same description by construction: the
same capabilities, files, settings and checks, in the same order. What each capability builds
from it is gateway/capabilities.

The description, a dict with a key for each part the gateway was started with:
  room          the room word, or None (started from options)
  name          what the room is called on a tablet, or None: the interface file's title
  lights        {'config', 'ledger'}: the private Home Assistant configuration of the lights and
                the durable ledger (also what room lights use)
  pacing, second_attempt      the lamp adapter's pacing (seconds) and 'on'/'off'
  light-groups  {'id', 'entity', 'members', 'scenes', 'room_scenes', 'ceiling'}, parsed
  stray_entity  a --light-group-entity given without --light-group (refused when it is built)
  room-lights   {'room'}: the parsed room-lights file
  tv            {'config', 'extra_keys', 'recents', 'follow_front', 'direct_power', 'name'?}
  tv-text       {'config'}: the private keyboard path to the TV (tvtext.json, --tv-text)
  tv-titles     {'config', 'state'}: the private titles file (tvtitles.json, --tv-titles) and the
                file of this TV's recents in the state directory (--tv-titles-state)
  doorbell      {'config', 'call_window'}
  comms         {'client', 'socket'}: the messages service's client this instance is (--comms)
  home-data     {'config', 'state'}: the private file of RupertHome's endpoint (homedata.json, --home-data)
                and the last good copy in the state directory (--home-data-state)
  groceries     {'config', 'state'}: the same for the groceries (groceries.json, --groceries)
  house         {'config', 'ledger'}: every room's lights and TV (house.json, --house)
  saved-scenes  the path of the room's saved scenes (saved-scenes.json in the state directory, --saved-scenes)
  recipes       {'socket'}: the recipe service on this machine (--recipes)
  rupertlife    {'config', 'cache'}
Absent parts are None. Paths are absolute where the room file gave them; options are as given.
"""
import argparse, json, os, re, stat
from pathlib import Path
import protocol_validators as pv

ROOM_FILE_BYTES=16384
# In the description, the room entity of a room file: the private lights configuration names it
# (group_entity), never the room file. Resolved when that configuration is read (resolve_entity).
class InConfig:
    def __repr__(self):return 'IN_LIGHTS_CONFIG'
    def __eq__(self,other):return isinstance(other,InConfig)
    def __hash__(self):return 1
IN_LIGHTS_CONFIG=InConfig()
# The state directory's files, by the option they stand for.
LEDGER='light-actions.sqlite3';CACHE='display.json';RECENTS='tv-recents.json'
# The private keyboard path to the TV, beside the room file (tv-text-v1).
TV_TEXT='tvtext.json'
# The private titles file beside the room file, and this TV's recents in the state directory (tv-titles-v1).
TV_TITLES='tvtitles.json';TITLES_STATE='tv-titles.json'
# The last good copy of RupertHome's display data in the state directory (home-data-v1).
HOME_DATA_STATE='home-data.json'
# The last good copy of the groceries, and the changes RupertHome has not answered yet (groceries-v1).
GROCERIES_STATE='groceries-state.json'
# The room's scenes as the household saved them, and their history (scene-save-v1, saved_scenes.py).
SAVED_SCENES='saved-scenes.json'

# ---- the options, read at start (moved here from server.py; server re-exports them) -----------
def start_options(args):
    """--light-scenes and --tv-extra-keys, checked before anything is read, opened or created.
    Returns (this gateway's own scene set or None, its opt-in TV keys). Both are absent on a
    gateway started without them, and it then behaves exactly as it did before they existed.
    A value that is not understood is a ValueError here, at start, never at first use."""
    scenes=None;extra=()
    text=getattr(args,'light_scenes',None)
    if text is not None:
        if not getattr(args,'light_group',None):raise ValueError('--light-scenes needs --light-group')
        from light_groups import parse_scenes
        try:scenes=parse_scenes(text)
        except ValueError as error:raise ValueError('--light-scenes: '+str(error).removeprefix('light scenes: ')) from None
    text=getattr(args,'tv_extra_keys',None)
    if text is not None:
        if not getattr(args,'tv_config',None):raise ValueError('--tv-extra-keys needs --tv-config')
        from tv import parse_extra_keys
        try:extra=parse_extra_keys(text)
        except ValueError as error:raise ValueError('--tv-extra-keys: '+str(error).removeprefix('TV extra keys: ')) from None
    return scenes,extra
def start_members(args):
    """--light-group-members, read as strictly as the other start options and at the same
    point. Returns the control ids of the room's lamp group, or None when it is absent: the
    group is then every bound light, exactly as before. Whether each id is a bound light, and
    that a configuration of three lights names its group, is checked against the lighting
    configuration when it is built, before the ledger is opened (light_groups.group_lamps)."""
    text=getattr(args,'light_group_members',None)
    if text is None:return None
    if not getattr(args,'light_group',None):raise ValueError('--light-group-members needs --light-group')
    from light_groups import parse_members
    try:return parse_members(text)
    except ValueError as error:raise ValueError('--light-group-members: '+str(error).removeprefix('light group members: ')) from None
def start_room(args):
    """--room-scenes and --light-ceiling-group, read as strictly as the other start options
    and at the same point; the scene file is read here, nothing else. Returns (the whole-room
    scenes or None, the ceiling group id or None). Both absent: the gateway it was. Whether
    the scenes' lamps and the ceiling's light are lights of the lighting configuration is
    checked when it is built, before the ledger is opened."""
    path=getattr(args,'room_scenes',None);ceiling=getattr(args,'light_ceiling_group',None)
    if path is None and ceiling is None:return None,None
    from light_groups import CONTROL,load_room_scenes
    if ceiling is not None:
        if not getattr(args,'light_group',None):raise ValueError('--light-ceiling-group needs --light-group')
        if path is None:raise ValueError('--light-ceiling-group needs --room-scenes: every scene is for the whole room')
        if not isinstance(ceiling,str) or not re.fullmatch(CONTROL,ceiling):raise ValueError('--light-ceiling-group: a lower-case letter, then up to 31 lower-case letters, digits, underscores or hyphens')
        if ceiling==args.light_group:raise ValueError('--light-ceiling-group: an id other than the lamp group\'s')
    if not getattr(args,'light_group',None):raise ValueError('--room-scenes needs --light-group')
    if getattr(args,'light_scenes',None) is not None:raise ValueError('--room-scenes replaces --light-scenes; give one of them')
    if not getattr(args,'light_group_entity',None):raise ValueError('--room-scenes needs --light-group-entity: the lamps of a scene are one request')
    try:return load_room_scenes(path,ceiling is not None),ceiling
    except ValueError as error:raise ValueError('--room-scenes: '+str(error).removeprefix('room scenes: ')) from None
# The options of the lamp group, none of which a room-lights gateway takes: it has no lamp group.
ROOM_LIGHTS_REFUSES=('light_group','light_group_entity','light_group_members','light_scenes','room_scenes','light_ceiling_group')
def start_comms(args):
    """--comms and --comms-socket: the client of the messages service this gateway is, or None."""
    name=getattr(args,'comms',None);socket=getattr(args,'comms_socket',None)
    if name is None:
        if socket is not None:raise ValueError('--comms-socket needs --comms')
        return None
    if not re.fullmatch('[a-z][a-z0-9_]{0,31}',name):raise ValueError('--comms: the name of a client of the messages service')
    if socket is not None and not socket.startswith('/'):raise ValueError('--comms-socket: an absolute path')
    return {'client':name,'socket':socket}
RECIPES='/run/rupert-recipes/recipes.sock'
def start_recipes(args):
    """--recipes: the socket of the recipe service, or None."""
    socket=getattr(args,'recipes',None)
    if socket is None:return None
    if not socket.startswith('/'):raise ValueError('--recipes: an absolute path')
    return {'socket':socket}
def start_room_lights(args):
    """--room-lights, read as strictly as the other start options and before them; the file is
    read here, nothing else. Returns the room (room_lights.parse_room_lights) or None, when the
    gateway is exactly what it was. The private bindings are checked against it when it is
    built, before the ledger is opened."""
    path=getattr(args,'room_lights',None)
    if path is None:return None
    for name in ROOM_LIGHTS_REFUSES:
        if getattr(args,name,None) is not None:raise ValueError('--room-lights is not taken with --'+name.replace('_','-'))
    if not getattr(args,'home_assistant_config',None):raise ValueError('--room-lights needs --home-assistant-config')
    # Pacing is the lamp adapter's: here every request is answered before the next one leaves.
    if getattr(args,'light_min_interval',0.0):raise ValueError('--room-lights is not taken with --light-min-interval')
    from room_lights import load_room_lights
    try:return load_room_lights(path)
    except ValueError as error:raise ValueError('--room-lights: '+str(error).removeprefix('room lights: ')) from None
def start_call_window(args):
    """--doorbell-call-window, checked at start: 0 to 3600 seconds, and only with --doorbell."""
    window=getattr(args,'doorbell_call_window',180)
    if window!=180 and not getattr(args,'doorbell',None):raise ValueError('--doorbell-call-window needs --doorbell')
    from doorbell_call import call_window
    return call_window(window)

def start_names(args):
    """--room-name and --tv-name: what the room and its TV are called on its tablets."""
    from light_groups import shown_name
    room_name=getattr(args,'room_name',None);tv_name=getattr(args,'tv_name',None)
    for option,value in (('--room-name',room_name),('--tv-name',tv_name)):
        if value is not None and not shown_name(value):raise ValueError(option+': 1 to 24 printable characters')
    if tv_name is not None and not getattr(args,'tv_config',None):raise ValueError('--tv-name needs --tv-config')
    if room_name is not None and getattr(args,'rupertlife_config',None):raise ValueError('--room-name is not taken with --rupertlife-config: the feed names what it shows')
    return room_name,tv_name

def start_titles(args):
    """--tv-titles and --tv-titles-state, checked at start: together, and only with --tv-config."""
    titles=getattr(args,'tv_titles',None);state=getattr(args,'tv_titles_state',None)
    if titles is None and state is None:return None
    if not getattr(args,'tv_config',None):raise ValueError('--tv-titles needs --tv-config')
    if titles is None:raise ValueError('--tv-titles-state needs --tv-titles')
    if state is None:raise ValueError('--tv-titles needs --tv-titles-state')
    return {'config':titles,'state':os.path.abspath(state)}

def start_home_data(args):
    """--home-data and --home-data-state, checked at start: together or not at all."""
    config=getattr(args,'home_data',None);state=getattr(args,'home_data_state',None)
    if config is None and state is None:return None
    if config is None:raise ValueError('--home-data-state needs --home-data')
    if state is None:raise ValueError('--home-data needs --home-data-state')
    return {'config':config,'state':os.path.abspath(state)}

def start_groceries(args):
    """--groceries and --groceries-state, checked at start: together or not at all."""
    config=getattr(args,'groceries',None);state=getattr(args,'groceries_state',None)
    if config is None and state is None:return None
    if config is None:raise ValueError('--groceries-state needs --groceries')
    if state is None:raise ValueError('--groceries needs --groceries-state')
    return {'config':config,'state':os.path.abspath(state)}

def start_house(args):
    """--house: the rooms' ledgers are named after the gateway's own."""
    config=getattr(args,'house',None)
    if config is None:return None
    if not getattr(args,'light_ledger',None):raise ValueError('--house needs --light-ledger')
    return {'config':config,'ledger':getattr(args,'light_ledger')}

def start_saved(args):
    """--saved-scenes: the room's saved scenes (scene-save-v1), in its state directory. Only for scenes that set
    the whole room: room lights, or whole-room scenes of a lamp group."""
    path=getattr(args,'saved_scenes',None)
    if path is None:return None
    if not getattr(args,'room_lights',None) and not getattr(args,'room_scenes',None):raise ValueError('--saved-scenes needs --room-lights or --room-scenes')
    if not isinstance(path,str) or not path.startswith('/'):raise ValueError('--saved-scenes: an absolute path')
    return path

def describe(args):
    """The description of a gateway started with these options: --room, or the old ones. Every
    start option is checked here, in the order the gateway always checked them; the private
    files are read later, when each part is built."""
    path=getattr(args,'room',None)
    if path is not None:
        given=[name for name in OPTIONS if getattr(args,name,None) not in (None,False,OPTION_DEFAULTS.get(name))]
        if given:raise ValueError('--room is not taken with --'+given[0].replace('_','-')+': the room file says what the instance has')
        return load_room(path)
    return from_options(args)

def from_options(args):
    if getattr(args,'tv_text',None) and not getattr(args,'tv_config',None):raise ValueError('--tv-text needs --tv-config')
    if getattr(args,'tv_direct_power',False) and not getattr(args,'tv_text',None):raise ValueError('--tv-direct-power needs --tv-text: the power key goes over the keyboard\'s pairing')
    titles=start_titles(args)
    room_name,tv_name=start_names(args)
    window=start_call_window(args)
    kitchen=start_room_lights(args)
    scenes,extra=start_options(args)
    members=start_members(args)
    room,ceiling=start_room(args)
    saved=start_saved(args)
    get=lambda name,default=None:getattr(args,name,default)
    config=get('home_assistant_config')
    group=get('light_group')
    description={
        'room':get('room_word'),'name':room_name,
        'lights':{'config':config,'ledger':get('light_ledger')} if config else None,
        'pacing':get('light_min_interval',0.0),'second_attempt':get('light_second_attempt','on'),
        'light-groups':{'id':group,'entity':get('light_group_entity'),'members':members,'scenes':scenes,'room_scenes':room,'ceiling':ceiling,**({'answer_early':True} if get('light_answer_early') else {})} if group else None,
        'stray_entity':get('light_group_entity') if not group else None,
        'room-lights':{'room':kitchen} if kitchen is not None else None,
        'tv':{'config':get('tv_config'),'extra_keys':extra,'recents':get('tv_recents'),'follow_front':bool(get('tv_follow_front',False)),
              'direct_power':get('tv_text') if get('tv_direct_power',False) else None,**({'name':tv_name} if tv_name is not None else {})} if get('tv_config') else None,
        'tv-text':{'config':get('tv_text')} if get('tv_text') else None,
        'tv-titles':titles,
        'doorbell':{'config':get('doorbell'),'call_window':window} if get('doorbell') else None,
        'comms':start_comms(args),
        'home-data':start_home_data(args),
        'groceries':start_groceries(args),
        'house':start_house(args),
        'saved-scenes':saved,
        'recipes':start_recipes(args),
        'rupertlife':{'config':get('rupertlife_config'),'cache':get('rupertlife_cache')} if get('rupertlife_config') else None,
    }
    return description

# ---- the room file ------------------------------------------------------------------------------
# The old options a room file replaces, with the defaults that mean "not given".
OPTIONS=('home_assistant_config','light_ledger','light_min_interval','light_second_attempt','light_group','light_group_entity',
         'light_group_members','light_scenes','room_scenes','light_ceiling_group','room_lights','tv_config','tv_recents',
         'tv_follow_front','tv_direct_power','tv_extra_keys','tv_text','tv_titles','tv_titles_state','tv_name','room_name','doorbell','doorbell_call_window','comms','comms_socket','home_data','home_data_state','groceries','groceries_state','house','saved_scenes','recipes','rupertlife_config','rupertlife_cache')
OPTION_DEFAULTS={'light_min_interval':0.0,'light_second_attempt':'on','doorbell_call_window':180}

def read_room(path):
    """The room file: a plain file, not a link, of at most 16384 bytes, that nobody but its owner
    may write. It is not secret. Returns its JSON, checked by the generated validators."""
    try:info=os.lstat(path)
    except OSError:raise ValueError('room: no such file') from None
    if not stat.S_ISREG(info.st_mode):raise ValueError('room: not a plain file')
    if info.st_mode&0o022:raise ValueError('room: the file may be written by others')
    if info.st_size>ROOM_FILE_BYTES:raise ValueError('room: more than %d bytes'%ROOM_FILE_BYTES)
    with open(path,'rb') as f:raw=f.read(ROOM_FILE_BYTES+1)
    def pairs(items):
        keys=[k for k,_ in items]
        if len(set(keys))!=len(keys):raise ValueError('room: a key is given twice')
        return dict(items)
    def constant(_):raise ValueError('room: not a number')
    try:obj=json.loads(raw.decode('utf-8'),object_pairs_hook=pairs,parse_constant=constant)
    except ValueError as error:
        if str(error).startswith('room: '):raise
        raise ValueError('room: not JSON') from None
    return parse_room(obj)

def parse_room(obj):
    """A room description, checked by the schema (protocol/schemas/room-v1.json)."""
    try:pv.check('room-v1','room',obj)
    except pv.Invalid as error:raise ValueError('room: '+str(error)) from None
    return obj

def options_of(obj,directory):
    """The old options a room description stands for, as an argparse namespace: every file by
    its path beside the room file, every state file in its state directory."""
    here=Path(directory);state=Path(obj['state']);caps=obj['capabilities']
    ns=argparse.Namespace(**{name:OPTION_DEFAULTS.get(name) for name in OPTIONS});ns.tv_follow_front=False;ns.tv_direct_power=False
    ns.room_word=obj['room'];ns.room_name=obj.get('name')
    if 'lights' in caps:
        lights=caps['lights']
        ns.home_assistant_config=str(here/lights['config']);ns.light_ledger=str(state/LEDGER)
        pacing=lights.get('pacing',0)
        ns.light_min_interval=float(pacing)
        ns.light_second_attempt='on' if lights.get('second_attempt',True) else 'off'
    if 'light-groups' in caps:
        group=caps['light-groups']
        ns.light_group=group['id']
        if group.get('room_entity'):ns.light_group_entity=IN_LIGHTS_CONFIG
        if 'members' in group:ns.light_group_members=','.join(group['members'])
        if 'scenes' in group:ns.light_scenes=','.join('%s=%d'%item for item in group['scenes'].items())
        if 'room_scenes' in group:ns.room_scenes=str(here/group['room_scenes'])
        if 'ceiling' in group:ns.light_ceiling_group=group['ceiling']
        if group.get('saved_scenes'):ns.saved_scenes=str(state/SAVED_SCENES)
        ns.light_answer_early=group.get('answer_early') is True      # has no option: only a room file says it
    if 'room-lights' in caps:
        rooms=caps['room-lights']
        ns.home_assistant_config=str(here/rooms['config']);ns.light_ledger=str(state/LEDGER);ns.room_lights=str(here/rooms['file'])
        if rooms.get('saved_scenes'):ns.saved_scenes=str(state/SAVED_SCENES)
    if 'tv' in caps:
        tv=caps['tv']
        ns.tv_config=str(here/tv['config'])
        if 'extra_keys' in tv:ns.tv_extra_keys=','.join(tv['extra_keys'])
        if tv.get('recents'):ns.tv_recents=str(state/RECENTS)
        ns.tv_follow_front=bool(tv.get('follow_front',False))
        ns.tv_direct_power=bool(tv.get('direct_power',False))
        ns.tv_name=tv.get('name')
        if tv.get('tv_text'):ns.tv_text=str(here/TV_TEXT)
        if tv.get('titles'):ns.tv_titles=str(here/TV_TITLES);ns.tv_titles_state=str(state/TITLES_STATE)
    if 'doorbell' in caps:
        bell=caps['doorbell']
        ns.doorbell=str(here/bell['config']);ns.doorbell_call_window=bell.get('call_window',180)
    if 'comms' in caps:ns.comms=caps['comms']['client']
    if 'home-data' in caps:ns.home_data=str(here/caps['home-data']['config']);ns.home_data_state=str(state/HOME_DATA_STATE)
    if 'groceries' in caps:ns.groceries=str(here/caps['groceries']['config']);ns.groceries_state=str(state/GROCERIES_STATE)
    if 'house' in caps:ns.house=str(here/caps['house']['config'])
    if 'recipes' in caps:ns.recipes=RECIPES
    if 'rupertlife' in caps:
        life=caps['rupertlife']
        ns.rupertlife_config=str(here/life['config'])
        if life.get('cache'):ns.rupertlife_cache=str(state/CACHE)
    return ns

def room_file_of(args,room,state):
    """The room file a gateway started with these options would have, as a room instance named
    `room` with its state in `state` (install_room_instance.sh --adopt-existing): the inverse of
    options_of. Returns (the room description, the files it names by their fixed names with the
    paths the options gave, the state files likewise, the room entity or None). The entity goes
    into lights.json as group_entity, never into the room file. Refuses what a room file does
    not carry the same way: a lamp group under another id, a state file by another name."""
    get=lambda name,default=None:getattr(args,name,default)
    caps={};files={};states={}
    config=get('home_assistant_config')
    if get('room_lights'):
        caps['room-lights']={'config':'lights.json','file':'room-lights.json'}
        files['lights.json']=config;files['room-lights.json']=get('room_lights')
    elif config:
        lights={'config':'lights.json'}
        if get('light_min_interval',0.0):lights['pacing']=get('light_min_interval')
        if get('light_second_attempt','on')=='off':lights['second_attempt']=False
        caps['lights']=lights;files['lights.json']=config
    if config:
        if not get('light_ledger'):raise ValueError('room: the lights have no ledger')
        states[LEDGER]=get('light_ledger')
    entity=None
    if get('light_group'):
        if get('light_group')!=room:raise ValueError('room: the lamp group\'s id is not the room word')
        group={'id':room}
        entity=get('light_group_entity')
        if entity:group['room_entity']=True
        if get('light_group_members'):group['members']=get('light_group_members').split(',')
        if get('light_scenes'):group['scenes']={name:int(level) for name,level in (item.split('=') for item in get('light_scenes').split(','))}
        if get('room_scenes'):group['room_scenes']='room-scenes.json';files['room-scenes.json']=get('room_scenes')
        if get('light_ceiling_group'):group['ceiling']=get('light_ceiling_group')
        if get('light_answer_early'):group['answer_early']=True
        caps['light-groups']=group
    if get('saved_scenes'):
        holder=caps.get('room-lights') or caps.get('light-groups')
        if holder is None or not (get('room_lights') or get('room_scenes')):raise ValueError('room: saved scenes without scenes of the whole room')
        holder['saved_scenes']=True;states[SAVED_SCENES]=get('saved_scenes')
    if get('tv_config'):
        tv={'config':'tv.json'};files['tv.json']=get('tv_config')
        if get('tv_extra_keys'):tv['extra_keys']=get('tv_extra_keys').split(',')
        if get('tv_recents'):tv['recents']=True;states[RECENTS]=get('tv_recents')
        if get('tv_follow_front'):tv['follow_front']=True
        if get('tv_direct_power'):tv['direct_power']=True
        if get('tv_name'):tv['name']=get('tv_name')
        if get('tv_text'):tv['tv_text']=True;files[TV_TEXT]=get('tv_text')
        if get('tv_titles'):tv['titles']=True;files[TV_TITLES]=get('tv_titles');states[TITLES_STATE]=get('tv_titles_state')
        caps['tv']=tv
    if get('doorbell'):
        bell={'config':'doorbell.json'};files['doorbell.json']=get('doorbell')
        if get('doorbell_call_window',180)!=180:bell['call_window']=get('doorbell_call_window')
        caps['doorbell']=bell
    if get('comms'):
        if get('comms_socket'):raise ValueError('room: the messages service at another socket')
        caps['comms']={'client':get('comms')}
    if get('home_data'):caps['home-data']={'config':'homedata.json'};files['homedata.json']=get('home_data');states[HOME_DATA_STATE]=get('home_data_state')
    if get('groceries'):caps['groceries']={'config':'groceries.json'};files['groceries.json']=get('groceries');states[GROCERIES_STATE]=get('groceries_state')
    if get('house'):caps['house']={'config':'house.json'};files['house.json']=get('house')
    if get('recipes'):
        if get('recipes')!=RECIPES:raise ValueError('room: the recipe service at another socket')
        caps['recipes']={}
    if get('rupertlife_config'):
        life={'config':'adapter.json'};files['adapter.json']=get('rupertlife_config')
        if get('rupertlife_cache'):life['cache']=True;states[CACHE]=get('rupertlife_cache')
        caps['rupertlife']=life
    return parse_room({'version':1,'room':room,**({'name':get('room_name')} if get('room_name') else {}),'state':state,'capabilities':caps}),files,states,entity

def load_room(path):
    """The description of a room file: its options, read by the same code as options are."""
    obj=read_room(path)
    try:return from_options(options_of(obj,Path(os.path.abspath(path)).parent))
    except ValueError as error:raise ValueError('room: '+str(error)) from None

def resolve_entity(description,config):
    """The room entity, once the private lights configuration is read. A room file says only
    that the configuration names it (group_entity), which is taken out of the configuration
    here so the lamp adapter reads exactly its own fields. Started from the options, the
    option names it; a configuration that names another one is refused."""
    named=config.pop('group_entity',None) if isinstance(config,dict) else None
    if named is not None and (not isinstance(named,str) or not re.fullmatch(r'light\.[a-z0-9_]{1,64}',named)):
        raise ValueError('room: the lights configuration\'s group_entity is not a Home Assistant light')
    group=description.get('light-groups')
    if group is None:return None
    if group['entity'] is IN_LIGHTS_CONFIG or group['entity']==IN_LIGHTS_CONFIG:
        if named is None:raise ValueError('room: light-groups has room_entity, and the lights configuration names no group_entity')
        return named
    if named is not None and group['entity'] is not None and named!=group['entity']:
        raise ValueError('--light-group-entity: the lights configuration names another group_entity')
    return group['entity']
