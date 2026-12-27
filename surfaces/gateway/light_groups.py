"""Opt-in room level, tone and scenes for the lamps the lighting adapter already controls.

Nothing here adds a lamp: it works only on the bindings of the existing private lighting
configuration, through the same Home Assistant connection, the same single worker and the
same durable ledger, so on/off, level, tone and scene share one command budget.

A tablet names a level (1 to 100), one tone from TONES, one scene of this gateway's scene
set (SCENES unless it was started with its own, --light-scenes) or, where a room entity is
configured, power on or off for the room. It cannot name an entity, a colour
value or a service. Level and tone are sent only to lamps that report on; they never turn a
lamp on. See protocol/light-groups-v1.md.

Every request here is absolute (this level, this tone, this scene, on, off), never a toggle
or a step. One that Home Assistant accepted and the lamps did not follow in time is sent
once more, and never a third time, while it is still the last thing asked of the lamps; see
SecondAttempt in light_actions.py. A request that Home Assistant refused or that failed is
not sent again, and neither is anything across a restart.

With a room entity (one Home Assistant light that addresses all of the lamps as a single
group) a request for every lamp is ONE service request to that entity, and a request for one
lamp is one request to that lamp. There are then never two requests close together in the
same command (a second attempt comes only after the whole wait for the first): on one
bridge's mesh two requests close together lose one. Without a room entity each target lamp
gets its own request, as before, and room power is not offered.

"The lamps" are the room's lamp group. Without --light-group-members that is every light of
the lighting configuration, as it always was, which is allowed only while it binds at most
two. With the option it is the lights it names (group_lamps): a third light of the room, such
as a wall dimmer, is then never read, sent to, waited on or recorded by anything here. It
keeps only its own on/off, through light_actions.py, with that path's one second attempt,
unless the gateway is also started with --light-ceiling-group (below).

Whole-room scenes (--room-scenes FILE, protocol/room-scenes-v1.md) replace the lamp-only
scenes: each sets the lamps (one level, and a tone, or one tone per lamp) and, with a ceiling
group, the room's other light, from a non-secret JSON file read once at start. A scene may
belong to a season, a window of dates, and is offered only inside it. With them the room's
one other light may be its own group row (--light-ceiling-group ID): a level while it is on,
and on or off, sent to that one light. A scene is carried out one part at a time: the lamps
(one request to the room entity, or one per lamp when each gets its own tone, one lamp after
the other), each waited for, then the ceiling, waited for. Each part may be sent once more,
once (SecondAttempt with a part name).
"""
import asyncio,calendar,datetime,json,os,re,stat,time
from light_trace import trace,failure
from light_actions import record_intent
import protocol_validators as pv

# name -> the one Home Assistant field it sets. Whites are colour temperatures; the rest RGB.
TONES={
    'candle':{'color_temp_kelvin':2000},'warm':{'color_temp_kelvin':2700},
    'neutral':{'color_temp_kelvin':4000},'daylight':{'color_temp_kelvin':6500},
    'red':{'rgb_color':[255,0,0]},'green':{'rgb_color':[0,255,0]},
    'blue':{'rgb_color':[0,0,255]},'purple':{'rgb_color':[160,0,255]},
}
# Tones a whole-room scene may set that a tablet is not offered as a room tone: the room row's
# list stays TONES, exactly as it was. Same shape, names and tolerances as TONES.
SCENE_TONES={'white':{'color_temp_kelvin':5000}}
# name -> level in percent for both lamps; 0 is off. A scene sets no tone (signal 0006 N1).
# This is the scene set of a gateway that was not given one of its own.
SCENES={'morning':30,'evening':70,'night':5,'all_off':0}
# A gateway may be started with its own scene set (--light-scenes): the same kind of thing,
# a name and one level for the whole room, in the order they are shown. The bounds are the
# ones the tablet runtime already enforces on a light_groups frame (runtime/transport.cpp):
# at most eight scenes, and a name of at most 24 characters. A longer name would be taken
# here and then end every tablet's session, so it is refused here.
SCENE_NAME='[a-z][a-z0-9_]{0,23}'
SCENES_MAX=8
LEVEL_TOLERANCE=3      # percent
KELVIN_TOLERANCE=150
RGB_TOLERANCE=16
# How long every target lamp has to report what was asked. Of the 33 lamp commands confirmed
# on 2026-12-07 the slowest took 1.7 seconds; the 16 that were not confirmed had not been
# reported after twelve. Waiting longer than this only delays the answer and the next tap.
CONFIRMATION_SECONDS=5.0
# A room with a lamp that misses commands (light-groups `answer_early`; one bulb was silent for 32 seconds
# after two commands of three, while the other reported in half a second). Once this time is up and some of the lamps, not
# all, report what was asked, the tablet gets its answer and can send the next thing; the lamps that missed it are then sent
# it again on their own, with nobody waiting: see chase.
ANSWER_SECONDS=1.5
CHASE_SENDS=3
CHASE_SECONDS=3.0      # between two of them
UNAVAILABLE={'available':False,'on':None,'level':None,'kelvin':None,'rgb':None}

def lamp_state(data,entity):
    """One lamp from a Home Assistant state object. Anything not reported is None, never a guess."""
    if not isinstance(data,dict) or data.get('entity_id')!=entity:raise ValueError('state identity')
    if data.get('state') not in ('on','off'):return dict(UNAVAILABLE)
    on=data['state']=='on'
    a=data.get('attributes') if isinstance(data.get('attributes'),dict) else {}
    level=kelvin=rgb=None
    if on:
        b=a.get('brightness')
        if type(b) in (int,float) and 0<b<=255:level=max(1,round(b*100/255))
        mode=a.get('color_mode')
        k=a.get('color_temp_kelvin')
        if mode=='color_temp' and type(k) in (int,float) and 1000<=k<=20000:kelvin=round(k)
        c=a.get('rgb_color')
        if mode=='rgb' and isinstance(c,(list,tuple)) and len(c)==3 and all(type(v) in (int,float) and 0<=v<=255 for v in c):rgb=[round(v) for v in c]
    return {'available':True,'on':on,'level':level,'kelvin':kelvin,'rgb':rgb}

def tone_of(state):
    """The named tone a lamp reports, or None. A colour between two names is not rounded to one."""
    for name,fields in TONES.items():
        if 'color_temp_kelvin' in fields:
            if state['kelvin'] is not None and abs(state['kelvin']-fields['color_temp_kelvin'])<=KELVIN_TOLERANCE:return name
        elif state['rgb'] is not None and all(abs(a-b)<=RGB_TOLERANCE for a,b in zip(state['rgb'],fields['rgb_color'])):return name
    return None

def valid_scenes(scenes):
    """A gateway's own scene set, checked: 1 to 8 names, each with one whole level from 0
    (off) to 100. Returns a copy in the same order. Anything else is a ValueError."""
    if not isinstance(scenes,dict) or not 1<=len(scenes)<=SCENES_MAX:raise ValueError('light scenes: 1 to %d scenes'%SCENES_MAX)
    for name,level in scenes.items():
        if not isinstance(name,str) or not re.fullmatch(SCENE_NAME,name):raise ValueError('light scenes: a name is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
        if type(level) is not int or not 0<=level<=100:raise ValueError('light scenes: a level is a whole number from 0 (off) to 100')
    return dict(scenes)

def parse_scenes(text):
    """The --light-scenes value, 'name=level,name=level', as a scene set. Strict: no spaces,
    no empty item, no sign or leading zero on a level, no name twice."""
    if not isinstance(text,str) or not text:raise ValueError('light scenes: name=level,name=level')
    scenes={}
    for item in text.split(','):
        found=re.fullmatch('(%s)=(0|[1-9][0-9]?|100)'%SCENE_NAME,item)
        if not found:raise ValueError('light scenes: each item is name=level, a lower-case name of at most 24 characters and a whole level from 0 (off) to 100')
        if found.group(1) in scenes:raise ValueError('light scenes: a scene is named twice')
        scenes[found.group(1)]=int(found.group(2))
    return valid_scenes(scenes)

CONTROL='[a-z][a-z0-9_-]{0,31}'        # a control id, as the lighting adapter takes one
LABEL_MOST=24          # a scene's label, as a room-lights file's

def shown_name(value,most=LABEL_MOST):
    """Words for a tablet's screen: 1 to `most` characters as the tablet counts them (UTF-16 units),
    printable, not only spaces."""
    return isinstance(value,str) and value.isprintable() and bool(value.strip()) and len(value.encode('utf-16-le'))//2<=most

def parse_members(text):
    """The --light-group-members value, 'id,id': the control ids of the lights that are the
    room's lamp group. Strict: no spaces, no empty item, no id twice. Whether each one is a
    light of the lighting configuration is checked by group_lamps, once that is read."""
    if not isinstance(text,str) or not text:raise ValueError('light group members: id,id')
    ids=text.split(',')
    for item in ids:
        if not re.fullmatch(CONTROL,item):raise ValueError('light group members: each item is a control id of the lighting configuration (a lower-case letter, then up to 31 lower-case letters, digits, underscores or hyphens)')
    if len(set(ids))!=len(ids):raise ValueError('light group members: a light is named twice')
    return tuple(ids)

def group_lamps(bindings,members=None):
    """The lights that are the room's lamp group, {control: entity} in the configuration's
    order. members None: every bound light, as before, and only while there are at most two,
    so that a third light is never pulled into a group command unless it is named. Otherwise
    the named ones: at least one, none twice, each a bound light."""
    if not isinstance(bindings,dict):raise ValueError('light group members')
    if members is None:
        if len(bindings)>2:raise ValueError('light group members: a configuration with three lights needs --light-group-members, the lights that are the lamp group')
        return dict(bindings)
    if not isinstance(members,(list,tuple)) or not members or any(not isinstance(m,str) for m in members) or len(set(members))!=len(members):
        raise ValueError('light group members: one or more control ids, none twice')
    if any(m not in bindings for m in members):raise ValueError('light group members: not a light of the lighting configuration')
    return {c:e for c,e in bindings.items() if c in members}

def matches(state,kind,value,scenes=None):
    """Does one lamp report what was asked for? `scenes` is the gateway's scene set."""
    if not state['available']:return False
    if kind=='power':return state['on'] is value
    if kind=='scene':
        target=(SCENES if scenes is None else scenes)[value]
        if target==0:return state['on'] is False
        return state['on'] is True and state['level'] is not None and abs(state['level']-target)<=LEVEL_TOLERANCE
    if state['on'] is not True:return False
    if kind=='level':return state['level'] is not None and abs(state['level']-value)<=LEVEL_TOLERANCE
    return tone_of(state)==value

def valid_request(kind,value,scenes=None):
    if kind=='level':return type(value) is int and 1<=value<=100
    if kind=='tone':return isinstance(value,str) and value in TONES
    if kind=='scene':return isinstance(value,str) and value in (SCENES if scenes is None else scenes)
    if kind=='power':return type(value) is bool
    return False

def summarize(group,states,room=None,scenes=None):
    """The group row and scene rows a tablet is shown, from the lamps' reported states.
    The scene rows are the gateway's scene set, in its order: this is how a tablet learns
    which scenes there are.

    room: None when no room entity is configured; otherwise whether that entity is there to
    take a request. A room whose entity is missing is unavailable as a whole, and the row
    then carries two more fields for a tablet that asked for them (light-room-v1).
    """
    # A lamp switched off at the wall does not hold the room: the row is available while any
    # lamp is there, and on, all on and a scene's state are judged on the lamps that are.
    lamps=[s for s in states.values() if s['available']]
    available=bool(lamps) and room is not False
    on=[s for s in lamps if s['on'] is True] if available else []
    levels=[s['level'] for s in on]
    known=bool(on) and all(v is not None for v in levels)
    agree=known and max(levels)-min(levels)<=LEVEL_TOLERANCE
    tones={tone_of(s) for s in on}
    row={'id':group,'available':available,'dimmable':True,'any_on':bool(on),
         # One level is claimed only when every lit lamp reports one and they agree.
         'level':round(sum(levels)/len(levels)) if agree else None,'mixed':known and not agree,
         'tone':next(iter(tones)) if len(tones)==1 else None,'tones':list(TONES)}
    if room is not None:row.update(switchable=available,all_on=available and len(on)==len(lamps))
    if scenes is None:scenes=SCENES
    rows=[{'id':name,'available':available,'active':available and all(matches(s,'scene',name,scenes) for s in lamps)} for name in scenes]
    return {'groups':[row],'scenes':rows}

# ---- whole-room scenes and seasons (--room-scenes) -------------------------------------------
ROOM_SCENES_VERSION=1
ROOM_SCENES_BYTES=16384     # the most read of the file, like a private configuration file
ROOM_SCENES_MAX=32          # in the file; at most SCENES_MAX of them are offered on any one day
SEASONS_MAX=8
OFFSET_MAX=90               # days before or after a date
WEEKDAYS=('mon','tue','wed','thu','fri','sat','sun')
# A date of a season, in a given year: month-day ("12-25"), the nth or last weekday of a month
# ("11-thu-4", "05-mon-last"), or "thanksgiving" (the US one: the fourth Thursday of
# November), each with an optional offset in days ("thanksgiving+1", "12-25+7").
DATE_SPEC=re.compile(r'(?:(?P<month>0[1-9]|1[0-2])-(?:(?P<day>0[1-9]|[12][0-9]|3[01])|(?P<weekday>mon|tue|wed|thu|fri|sat|sun)-(?P<nth>[1-4]|last))|(?P<thanksgiving>thanksgiving))(?P<offset>[+-](?:0|[1-9][0-9]?))?')

def parse_date(text):
    """A season date, checked. Returns (month, day or None, weekday or None, nth, offset)."""
    found=DATE_SPEC.fullmatch(text) if isinstance(text,str) else None
    if not found:raise ValueError('room scenes: a season date is MM-DD, MM-ddd-N, MM-ddd-last or thanksgiving, with an optional +days or -days')
    offset=int(found.group('offset') or 0)
    if abs(offset)>OFFSET_MAX:raise ValueError('room scenes: a season date is moved by at most %d days'%OFFSET_MAX)
    if found.group('thanksgiving'):return (11,None,3,4,offset)
    month=int(found.group('month'))
    if found.group('day'):
        day=int(found.group('day'))
        # Every year has this date: no 02-29, no 04-31.
        if day>calendar.monthrange(2027,month)[1]:raise ValueError('room scenes: not a date of every year')
        return (month,day,None,None,offset)
    nth=found.group('nth')
    return (month,None,WEEKDAYS.index(found.group('weekday')),5 if nth=='last' else int(nth),offset)

def resolve_date(spec,year):
    month,day,weekday,nth,offset=spec
    if day is None:
        days=[d for d in range(1,calendar.monthrange(year,month)[1]+1) if datetime.date(year,month,d).weekday()==weekday]
        day=days[-1] if nth==5 else days[nth-1]
    return datetime.date(year,month,day)+datetime.timedelta(days=offset)

def thanksgiving(year):
    """The US Thanksgiving of a year: the fourth Thursday of November."""
    return resolve_date((11,None,3,4,0),year)

def season_window(season,year):
    """The season's dates that begin in this year: (first day, last day), both included. A
    window whose last date falls before its first in the same year ends the next year."""
    first=resolve_date(season[0],year);last=resolve_date(season[1],year)
    if last<first:last=resolve_date(season[1],year+1)
    return first,last

def in_season(season,today):
    return any(first<=today<=last for first,last in (season_window(season,year) for year in (today.year-1,today.year,today.year+1)))

def scenes_on(room,today):
    """The scene ids offered on this date, in the file's order."""
    return [s['id'] for s in room['scenes'] if s['season'] is None or in_season(room['seasons'][s['season']],today)]

def strict_json(raw,what='room scenes'):
    """JSON with no key given twice and no NaN or Infinity. `what` starts each message."""
    def pairs(items):
        keys=[k for k,_ in items]
        if len(set(keys))!=len(keys):raise ValueError(what+': a key is given twice')
        return dict(items)
    def constant(_):raise ValueError(what+': not a number')
    return json.loads(raw,object_pairs_hook=pairs,parse_constant=constant)

def parse_room_scenes(obj,ceiling):
    """A whole-room scene file, checked, as far as it can be without the lighting
    configuration. `ceiling`: whether the gateway has a ceiling group, in which case every
    scene sets it and otherwise none may. Returns {'seasons':{name:(first,last)}, 'scenes':
    [{'id','season','level','tone','tones','ceiling'}]}: `tone` one tone for every lamp or
    None (leave it), `tones` {control: tone} when the lamps differ, else None. The lamp
    names in `tones` are checked against the lamp group by bind_room_scenes. Anything not
    understood is a ValueError."""
    def need(ok,why):
        if not ok:raise ValueError('room scenes: '+why)
    whole=lambda v:type(v) is int and 0<=v<=100
    need(isinstance(obj,dict) and set(obj)<={'version','seasons','scenes'} and {'version','scenes'}<=set(obj),'the file is {version, seasons?, scenes}')
    need(type(obj['version']) is int and obj['version']==ROOM_SCENES_VERSION,'version is %d'%ROOM_SCENES_VERSION)
    seasons={}
    raw=obj.get('seasons',{})
    need(isinstance(raw,dict) and len(raw)<=SEASONS_MAX,'seasons is an object of at most %d seasons'%SEASONS_MAX)
    for name,window in raw.items():
        need(re.fullmatch(SCENE_NAME,name),'a season name is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
        need(isinstance(window,dict) and set(window)=={'from','to'},'a season is {from, to}')
        seasons[name]=(parse_date(window['from']),parse_date(window['to']))
        for year in range(2026,2056):
            first,last=season_window(seasons[name],year)
            need((last-first).days<366,'a season is shorter than a year')
    scenes=obj['scenes'];out=[];ids=set()
    need(isinstance(scenes,list) and 1<=len(scenes)<=ROOM_SCENES_MAX,'scenes is a list of 1 to %d scenes'%ROOM_SCENES_MAX)
    names=set(TONES)|set(SCENE_TONES)
    for scene in scenes:
        need(isinstance(scene,dict) and {'id','lamps'}<=set(scene)<={'id','label','lamps','ceiling','season'},'a scene is {id, label?, lamps, ceiling, season?}')
        need(isinstance(scene['id'],str) and re.fullmatch(SCENE_NAME,scene['id']),'a scene id is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
        need(scene['id'] not in ids,'a scene id is given twice');ids.add(scene['id'])
        need('label' not in scene or shown_name(scene['label']),'a scene\'s label is 1 to 24 printable characters')
        season=scene.get('season')
        need('season' not in scene or isinstance(season,str) and season in seasons,'a scene\'s season is one of the file\'s seasons')
        lamps=scene['lamps']
        need(isinstance(lamps,dict) and 'level' in lamps and set(lamps)<={'level','tone','tones'} and not {'tone','tones'}<=set(lamps),'lamps is {level, tone?} or {level, tones}')
        need(whole(lamps['level']),'a level is a whole number from 0 (off) to 100')
        need(lamps['level']>0 or set(lamps)=={'level'},'lamps at level 0 are off and have no tone')
        tone=lamps.get('tone');tones=lamps.get('tones')
        need('tone' not in lamps or isinstance(tone,str) and tone in names,'a tone is one of '+', '.join(list(TONES)+list(SCENE_TONES)))
        if 'tones' in lamps:
            need(isinstance(tones,dict) and 2<=len(tones)<=3 and all(isinstance(c,str) and re.fullmatch(CONTROL,c) for c in tones) and all(isinstance(t,str) and t in names for t in tones.values()),
                 'tones is {lamp control id: tone} for every lamp of the lamp group')
            if len(set(tones.values()))==1:tone,tones=next(iter(tones.values())),None     # the same for every lamp: one request
            else:tones=dict(tones)
        if ceiling:
            need(isinstance(scene.get('ceiling'),dict) and set(scene['ceiling'])=={'level'} and whole(scene['ceiling']['level']),'with a ceiling group every scene has ceiling {level 0 to 100}')
        else:need('ceiling' not in scene,'ceiling is set only on a gateway with --light-ceiling-group')
        out.append({'id':scene['id'],'season':season,'level':lamps['level'],'tone':tone,'tones':tones,'ceiling':scene['ceiling']['level'] if ceiling else None,**({'label':scene['label']} if 'label' in scene else {})})
    used={s['season'] for s in out}
    need(all(name in used for name in seasons),'every season has a scene')
    room={'seasons':seasons,'scenes':out}
    # The tablet takes at most eight scene rows. Never more than that on any day: checked over
    # 30 years, longer than the 28 in which these dates repeat.
    if len(out)>SCENES_MAX:
        start,end=datetime.date(2026,1,1),datetime.date(2056,1,1)
        always=sum(s['season'] is None for s in out)
        count={name:sum(s['season']==name for s in out) for name in seasons}
        shown={}
        for name,season in seasons.items():
            for year in range(start.year-1,end.year+1):
                first,last=season_window(season,year)
                day=max(first,start)
                while day<=last and day<end:
                    shown.setdefault(day,set()).add(name);day+=datetime.timedelta(days=1)
        worst=max([always,*(always+sum(count[name] for name in names) for names in shown.values())])
        need(worst<=SCENES_MAX,'at most %d scenes on any one day'%SCENES_MAX)
    # Last, the file against its contract (protocol/schemas/room-scenes-v1.json): whatever the
    # parse above takes, the contract decides. The lamp names of a tone per lamp are checked by
    # bind_room_scenes, against the lighting configuration.
    try:pv.check('room-scenes-v1','room_scenes_file',obj,{'ceiling':bool(ceiling)})
    except pv.Invalid as error:raise ValueError('room scenes: '+str(error)) from None
    return room

def load_room_scenes(path,ceiling):
    """The --room-scenes file: a plain file, not a link, of at most 16384 bytes, that nobody
    but its owner may write. It is not secret. Returns parse_room_scenes of it."""
    try:info=os.lstat(path)
    except OSError:raise ValueError('room scenes: no such file') from None
    if not stat.S_ISREG(info.st_mode):raise ValueError('room scenes: not a plain file')
    if info.st_mode&0o022:raise ValueError('room scenes: the file may be written by others')
    if info.st_size>ROOM_SCENES_BYTES:raise ValueError('room scenes: more than %d bytes'%ROOM_SCENES_BYTES)
    with open(path,'rb') as f:raw=f.read(ROOM_SCENES_BYTES+1)
    try:obj=strict_json(raw.decode('utf-8'))
    except ValueError as error:
        if str(error).startswith('room scenes: '):raise
        raise ValueError('room scenes: not JSON') from None
    return parse_room_scenes(obj,ceiling)

def bind_room_scenes(room,lamps):
    """The scenes against the lamp group: a scene with a tone per lamp names every lamp of
    the group and nothing else."""
    for scene in room['scenes']:
        if scene['tones'] is not None and set(scene['tones'])!=set(lamps):
            raise ValueError('room scenes: tones names every lamp of the lamp group, by control id, and nothing else')
    return room

def ceiling_light(bindings,lamps):
    """The ceiling group's one light: the one bound light that is not a lamp of the group."""
    others=[c for c in bindings if c not in lamps]
    if len(others)!=1:raise ValueError('light ceiling group: the lighting configuration binds exactly one light that is not in the lamp group')
    return others[0],bindings[others[0]]

def named_tone(state,name):
    """Does a lamp report this tone (from TONES or SCENE_TONES), within the tolerances?"""
    fields=TONES.get(name) or SCENE_TONES[name]
    if 'color_temp_kelvin' in fields:return state['kelvin'] is not None and abs(state['kelvin']-fields['color_temp_kelvin'])<=KELVIN_TOLERANCE
    return state['rgb'] is not None and all(abs(a-b)<=RGB_TOLERANCE for a,b in zip(state['rgb'],fields['rgb_color']))

def lamp_is(state,level,tone=None):
    """Does one light report this level (0 is off) and, if given, this tone?"""
    if not state['available']:return False
    if level==0:return state['on'] is False
    if state['on'] is not True or state['level'] is None or abs(state['level']-level)>LEVEL_TOLERANCE:return False
    return tone is None or named_tone(state,tone)

def ceiling_row(group,state):
    """The ceiling group's row: one dimmable light with no tone. Ten fields, as a room row with
    room power; a tablet that did not ask for the last two is sent the first eight."""
    available=state['available'];on=available and state['on'] is True
    return {'id':group,'available':available,'dimmable':True,'any_on':on,'level':state['level'] if on else None,'mixed':False,
            'tone':None,'tones':[],'switchable':available,'all_on':on}

def saved_room_scene(raw,base,lamps,ceiling):
    """A saved version of a whole-room scene (saved_scenes.py) in this gateway's words, {level, tone, tones,
    ceiling} as parse_room_scenes gives a scene. What it does not say, or says in a way this room does not take,
    is the room file's (`base`). `lamps`: the lamp group's control ids; `ceiling`: whether there is a ceiling group."""
    out=dict(base)
    said=raw.get('lamps') if isinstance(raw,dict) else None
    names=set(TONES)|set(SCENE_TONES)
    if isinstance(said,dict) and type(said.get('level')) is int and 0<=said['level']<=100:
        level=said['level'];tone=said.get('tone');tones=said.get('tones')
        out['level']=level;out['tone']=None;out['tones']=None
        if level>0 and isinstance(tones,dict) and set(tones)==set(lamps) and all(t in names for t in tones.values()):
            if len(set(tones.values()))==1:out['tone']=next(iter(tones.values()))
            else:out['tones']=dict(tones)
        elif level>0 and tone in names:out['tone']=tone
    said=raw.get('ceiling') if isinstance(raw,dict) else None
    if ceiling and isinstance(said,dict) and type(said.get('level')) is int and 0<=said['level']<=100:out['ceiling']=said['level']
    return out

class LightGroups:
    def __init__(self,lighting,group,entity=None,scenes=None,members=None,room=None,ceiling=None,saved=None):
        if not isinstance(group,str) or not re.fullmatch('[a-z][a-z0-9_-]{0,31}',group):raise ValueError('group id')
        # Whole-room scenes (parse_room_scenes) in place of the lamp-only ones, and the room's
        # other light as a second group row. Both absent: the gateway this always was.
        if room is not None and scenes is not None:raise ValueError('room scenes replace the lamp-only scenes; not both')
        if ceiling is not None:
            if room is None:raise ValueError('light ceiling group: needs whole-room scenes')
            if not isinstance(ceiling,str) or not re.fullmatch(CONTROL,ceiling) or ceiling==group:raise ValueError('light ceiling group: an id of its own')
        if room is not None and not all((s['ceiling'] is None)==(ceiling is None) for s in room['scenes']):
            raise ValueError('room scenes: every scene sets the ceiling exactly when there is a ceiling group')
        # This gateway's scenes: its own set if it was started with one, otherwise SCENES.
        self.scenes=dict(SCENES) if scenes is None else valid_scenes(scenes)
        self.lighting=lighting;self.adapter=lighting.adapter;self.actions=lighting.actions;self.id=group
        # The room's lamp group: every bound light, or the ones --light-group-members names.
        # Everything below reads, plans, sends, waits and records over these only.
        self.lamps=group_lamps(self.adapter.bindings,members)
        # The lamps in the order a tablet places them (room-names-v1): as the members were named.
        self.placed=list(members) if members is not None else list(self.lamps)
        self.words_now=None         # words() as of the last frame()
        # The one Home Assistant light that is all of these lamps as a group. Never a bound light itself.
        if entity is not None and (not isinstance(entity,str) or not re.fullmatch('light\\.[a-z0-9_]{1,64}',entity) or entity in self.adapter.bindings.values()):raise ValueError('room entity')
        self.entity=entity
        if room is not None and entity is None:raise ValueError('room scenes: need the room entity')
        self.room=None if room is None else bind_room_scenes(room,self.lamps)
        self.scene_ids={s['id']:s for s in room['scenes']} if room is not None else {}
        if room is not None:self.scenes={}      # no lamp-only scene exists beside them
        self.ceiling_id=ceiling
        self.ceiling=None if ceiling is None else ceiling_light(self.adapter.bindings,self.lamps)   # (control, entity)
        self.today=datetime.date.today          # the gateway host's local date
        self.last_sent=None
        self.confirmation_seconds=CONFIRMATION_SECONDS
        # One lamp's own on/off gives up after the same time on a gateway with room controls.
        self.adapter.confirmation_seconds=CONFIRMATION_SECONDS
        self.spacing=0.0            # optional least seconds between the per-lamp requests of one command
        self.answer_early=False     # see ANSWER_SECONDS
        self.owed=None              # what the command just answered early still owes its lamps
        self.wish={}                # the level and tone the lamps were last asked for, as far as known: see heard
        # The scenes as the household last saved them (scene-save-v1), shared with the household's gateway;
        # only with whole-room scenes. None: the room file's scenes only, as before.
        if saved is not None and room is None:raise ValueError('saved scenes: need whole-room scenes (--room-scenes)')
        self.saved=None
        if saved is not None:       # imported only then: an older install's files still load this one
            import saved_scenes
            self.saved=saved if isinstance(saved,saved_scenes.SavedScenes) else saved_scenes.SavedScenes(saved)
    # ---- blocking; only ever called on the lighting worker thread ---------------------------
    def read(self):
        states={}
        for control,entity in self.lamps.items():
            try:states[control]=lamp_state(self.adapter.request('/api/states/'+entity,timeout=5),entity)
            except Exception:states[control]=dict(UNAVAILABLE)
        return states
    def valid(self,kind,value):
        """A request this gateway takes. Room power exists only with a room entity."""
        if kind=='scene' and self.room is not None:return isinstance(value,str) and value in self.scenes_today()
        return valid_request(kind,value,self.scenes) and (kind!='power' or self.entity is not None)
    def valid_for(self,group,kind,value):
        """A request for one of this gateway's group rows. A scene is for the whole room and
        comes with the lamp group's id, the first row, as the tablet sends it."""
        if group==self.id:return self.valid(kind,value)
        if self.ceiling is None or group!=self.ceiling_id or not isinstance(group,str):return False
        return kind=='level' and type(value) is int and 1<=value<=100 or kind=='power' and type(value) is bool
    def scenes_today(self):return scenes_on(self.room,self.today())
    def scene_now(self,name):
        """A whole-room scene as last saved (saved_scenes.py), or as the room file has it."""
        scene=self.scene_ids[name]
        if self.saved is None:return scene
        import saved_scenes
        entry=self.saved.latest().get(name)
        if entry is None or entry['lights'] is None or name in saved_scenes.FIXED:return scene
        return saved_room_scene(entry['lights'],scene,list(self.lamps),self.ceiling is not None)
    def read_ceiling(self):
        try:return lamp_state(self.adapter.request('/api/states/'+self.ceiling[1],timeout=5),self.ceiling[1])
        except Exception:return dict(UNAVAILABLE)
    def matches(self,state,kind,value):return matches(state,kind,value,self.scenes)
    def room_ready(self):
        """Is the room entity there to take a request? None when none is configured."""
        if self.entity is None:return None
        try:
            data=self.adapter.request('/api/states/'+self.entity,timeout=5)
            return isinstance(data,dict) and data.get('entity_id')==self.entity and data.get('state') in ('on','off')
        except Exception:return False
    def words(self):
        """What a tablet that asked for the room's names (room-names-v1) is told beside each row, by its
        id: which lights a group is, in order, and of a scene its label and season, and the levels
        it leaves the lamps and the ceiling at."""
        groups={self.id:{'lights':self.placed}}
        if self.ceiling is not None:groups[self.ceiling_id]={'lights':[self.ceiling[0]]}
        if self.room is None:return {'groups':groups,'scenes':{name:{'levels':[level]} for name,level in self.scenes.items()}}
        scenes={}
        for name in self.scenes_today():
            scene=self.scene_now(name)
            scenes[name]={k:scene[k] for k in ('label','season') if scene.get(k) is not None}
            scenes[name]['levels']=[scene['level']]+([] if self.ceiling is None else [scene['ceiling']])
        return {'groups':groups,'scenes':scenes}
    def frame(self):
        self.words_now=self.words()
        if self.room is None:return summarize(self.id,self.read(),self.room_ready(),self.scenes)
        lamps=self.read();ready=self.room_ready()
        frame=summarize(self.id,lamps,ready,{})
        available=frame['groups'][0]['available']
        ceiling=None
        if self.ceiling is not None:
            ceiling=self.read_ceiling();frame['groups'].append(ceiling_row(self.ceiling_id,ceiling))
            available=available and ceiling['available']
        rows=[]
        for name in self.scenes_today():
            scene=self.scene_now(name)
            rows.append({'id':name,'available':available,'active':available and self.scene_matches(scene,lamps,ceiling)})
        frame['scenes']=rows
        return frame
    def plan(self,kind,value,states,only=None):
        """The lamps one attempt is for and the service requests that carry it, decided from
        what the lamps report now. None when nothing can be sent. `only` keeps a second
        attempt to the lamps the first was for."""
        if kind in ('scene','power'):
            # A scene and room power are for the lamps that are there; one switched off at the
            # wall is skipped and never sent to. Every lamp there: the room entity; one: that lamp.
            targets=[c for c,s in states.items() if s['available']]
        else:
            # Level and tone are for the lamps that are on now. They never turn one on.
            targets=[c for c,s in states.items() if s['available'] and s['on'] is True]
        if only is not None:targets=[c for c in targets if c in only]
        if not targets:return None
        off=value is False if kind=='power' else kind=='scene' and self.scenes[value]==0
        lit=[c for c in targets if states[c]['on'] is True]
        if self.entity is None:
            if kind=='power':return None
            # No room entity: one request per lamp. On a mesh that takes one command at a
            # time through a single bridge the second of two can be lost.
            sends=[(c,self.lamps[c]) for c in targets]
        elif off and 0<len(lit)<len(states):
            # Off for a room in which a lamp is already off. The lamps' group obeys "off"
            # only while every lamp is on (deployment record, tests 6 and 7: ignored three
            # times of three with one lamp lit). So it goes to the lamp that is lit, as one
            # request. More than one lit lamp is not one request.
            if len(lit)!=1:return None
            sends=[(lit[0],self.lamps[lit[0]])]
        elif len(targets)==len(states):
            # Every lamp: ONE request, to the room entity. Never one per lamp.
            if not self.room_ready():return None
            sends=[('room',self.entity)]
        elif len(targets)==1:
            sends=[(targets[0],self.lamps[targets[0]])]
        else:
            # Some lamps but not all, with a room entity: there is no single request for that.
            return None
        return targets,sends,off
    def dispatch(self,sends,off,kind,value,accepted,refused):
        """Send one attempt's requests. False when Home Assistant did not take every one."""
        extra={} if off or kind=='power' else {'brightness_pct':value} if kind=='level' else {'brightness_pct':self.scenes[value]} if kind=='scene' else TONES[value]
        second=getattr(self.adapter,'second',None)
        uncertain=False
        for index,(control,entity) in enumerate(sends):
            # A failure is not retried and does not stop another lamp's request.
            if index and self.spacing>0:time.sleep(self.spacing)
            try:
                self.adapter.request('/api/services/light/'+('turn_off' if off else 'turn_on'),{'entity_id':entity,**extra})
                if second is not None:second.left()
                trace(accepted,control=control,requested=value)
            except Exception as exc:
                uncertain=True;trace(refused,control=control,requested=value,**failure(exc))
        return not uncertain
    def wait(self,targets,kind,value,seconds,owed=None):
        """Read the lamps until every target reports what was asked, or the time is up. False too when the answer goes
        out early: then `owed` is kept for the chase."""
        start=time.monotonic();deadline=start+seconds
        while True:
            states=self.read()
            # A target switched off at the wall since the request no longer holds the others.
            present=[c for c in targets if states[c]['available']]
            if present and all(self.matches(states[c],kind,value) for c in present):return True
            if owed is not None and self.early(start,[self.matches(states[c],kind,value) for c in present]):
                self.owed=owed;return False
            remaining=deadline-time.monotonic()
            if remaining<=0:return False
            time.sleep(min(.5,remaining))
    def send(self,kind,value):
        planned=self.plan(kind,value,self.read())
        if planned is None:
            trace('group_not_sent');return {'execution':'not-sent'}
        targets,sends,off=planned
        if not self.dispatch(sends,off,kind,value,'group_service_accepted','group_backend_error'):return {'execution':'unknown'}
        # Service acceptance is not physical confirmation. Wait for every target to report it.
        owed=(targets,lambda state:self.matches(state,kind,value),lambda states,c:self.one_lamp(states,c,kind,value))
        if self.wait(targets,kind,value,self.confirmation_seconds,*([owed] if self.answer_early else [])):return {'execution':'state-confirmed'}
        if self.owed is not None:return {'execution':'unknown'}
        # Accepted and not followed. Every request here is absolute, so it may be sent once
        # more if it is still the last thing asked of the lamps. See SecondAttempt.
        second=getattr(self.adapter,'second',None)
        why='off' if second is None else second.refusal()
        if why:
            if why not in ('off','not-noted'):trace('group_second_attempt_skipped',reason=why)
            return {'execution':'unknown'}
        # Decided afresh from what the lamps report now, by the same rules and for the same
        # lamps: a room "off" that one lamp obeyed goes to the lamp still lit, and a lamp
        # that has gone off since is not lit again by a level or a tone.
        states=self.read()
        present=[c for c in targets if states[c]['available']]
        if present and all(self.matches(states[c],kind,value) for c in present):return {'execution':'state-confirmed'}
        again=self.plan(kind,value,states,only=targets)
        # Where each lamp has its own request, a lamp that already reports it gets none.
        resend=[] if again is None else [(c,e) for c,e in again[1] if c=='room' or not self.matches(states[c],kind,value)]
        if not resend:
            trace('group_second_attempt_skipped',reason='no-route');return {'execution':'unknown'}
        trace('group_first_unconfirmed')
        second.repeat()
        accepted=self.dispatch(resend,again[2],kind,value,'group_second_attempt_accepted','group_second_attempt_backend_error')
        confirmed=accepted and self.wait(targets,kind,value,second.seconds)
        trace('group_second_attempt_observed',execution='state-confirmed' if confirmed else 'unknown')
        # Still not reported after the second request: unknown, and nothing more is sent.
        return {'execution':'state-confirmed' if confirmed else 'unknown','attempts':2}
    # ---- a lamp that misses commands: answer early, then send it to that lamp again --------------
    def early(self,start,matched):
        """Answer now? Only when some lamp did what was asked and another there did not. With none, the wait and its
        second attempt are as in every room."""
        return self.answer_early and time.monotonic()-start>=ANSWER_SECONDS and any(matched) and not all(matched)
    def asked_for(self,kind,value):
        """Note what the lamps were just asked for. A level leaves the tone, a tone the level; power on says neither."""
        if kind=='scene':
            scene=self.scene_now(value) if self.room is not None else {'level':self.scenes[value],'tone':None,'tones':None}
            self.wish={'level':scene['level'],'tone':scene['tone'] if scene['tones'] is None else None}
        elif kind=='power':self.wish={} if value else {'level':0}
        else:self.wish={**(self.wish if self.wish.get('level')!=0 else {}),kind:value}
    def shows_wish(self,state):
        level,tone=self.wish.get('level'),self.wish.get('tone')
        if level==0:return state['on'] is False
        if state['on'] is not True:return False
        return (level is None or state['level'] is not None and abs(state['level']-level)<=LEVEL_TOLERANCE) and (tone is None or named_tone(state,tone))
    def heard(self,lamps):
        """The lamps as they most likely are, for saving a scene. Where a lamp may change and not report it (answer_early),
        one that shows what was last asked speaks for one that doesn't. When none shows it, something else has changed the
        room, and every lamp counts as it reports."""
        there=[s for s in lamps.values() if s['available']]
        true=[s for s in there if self.shows_wish(s)] if self.answer_early and self.wish else []
        if not true or len(true)==len(there):return lamps
        return {c:dict(true[0]) if s['available'] and not self.shows_wish(s) else s for c,s in lamps.items()}
    def one_lamp(self,states,control,kind,value):
        """The one request that asks this lamp alone, (service, payload), or None: a level or a tone never lights a lamp."""
        planned=self.plan(kind,value,states,only=[control])
        if planned is None:return None
        if planned[2]:return 'turn_off',{}
        return 'turn_on',{} if kind=='power' else {'brightness_pct':value} if kind=='level' else {'brightness_pct':self.scenes[value]} if kind=='scene' else TONES[value]
    def chase_step(self,owed,last,number):
        """One look on the worker, and at most one request for each lamp that still missed it. True: look again later.
        It ends when a newer command was noted, and when no lamp shows the wanted state any more: something else (the wall,
        the whole-house off) has the room then, and an old wish must not land on top of it."""
        targets,done,request=owed
        second=getattr(self.adapter,'second',None)
        if second is None or second.count!=number:trace('chase_ended',reason='newer-command');return False
        states=self.read()
        there=[c for c in targets if states[c]['available']]
        missed=[c for c in there if not done(states[c])]
        if not missed:trace('chase_ended',reason='all-followed');return False
        if len(missed)==len(there):trace('chase_ended',reason='room-changed');return False
        if last:trace('chase_ended',reason='gave-up',missed=len(missed));return False
        for control in missed:
            asked=request(states,control)
            if asked is None:continue
            service,payload=asked
            try:
                self.adapter.request('/api/services/light/'+service,{'entity_id':self.lamps[control],**payload})
                second.left();trace('chase_sent',control=control)
            except Exception as exc:trace('chase_backend_error',control=control,**failure(exc))
        return True
    async def chase(self,owed,number):
        """After the answer: the lamps that missed the command get it again, at most CHASE_SENDS times. The lighting worker
        is free between two looks, so a new command is never behind this."""
        for turn in range(CHASE_SENDS+1):
            if not await self.lighting.call(self.chase_step,owed,turn==CHASE_SENDS,number):return
            await asyncio.sleep(CHASE_SECONDS)
    # ---- the ceiling group and whole-room scenes: one part at a time ---------------------------
    def scene_matches(self,scene,lamps,ceiling):
        """Do the lamps that are there, and the ceiling if there is one, all report what the scene sets?"""
        present={c:s for c,s in lamps.items() if s['available']}
        ok=bool(present) and all(lamp_is(state,scene['level'],scene['tones'][c] if scene['tones'] else scene['tone']) for c,state in present.items())
        return ok and (self.ceiling is None or lamp_is(ceiling,scene['ceiling']))
    def request_now(self,control,entity,service,payload,requested,accepted,refused):
        """One service request. Waits out what is left of the pacing interval since the last
        request of this command first. False when Home Assistant did not take it."""
        if self.spacing>0 and self.last_sent is not None:
            wait=self.last_sent+self.spacing-time.monotonic()
            if wait>0:time.sleep(wait)
        second=getattr(self.adapter,'second',None)
        try:
            self.adapter.request('/api/services/light/'+service,{'entity_id':entity,**payload})
            self.last_sent=time.monotonic()
            if second is not None:second.left()
            trace(accepted,control=control,requested=requested);return True
        except Exception as exc:
            self.last_sent=time.monotonic()
            trace(refused,control=control,requested=requested,**failure(exc));return False
    def until(self,read,done,seconds,owed=None):
        start=time.monotonic();deadline=start+seconds
        while True:
            states=read()
            if done(states):return True
            if owed is not None and self.early(start,[owed[1](states[c]) for c in owed[0] if states[c]['available']]):
                self.owed=owed;return False
            remaining=deadline-time.monotonic()
            if remaining<=0:return False
            time.sleep(min(.5,remaining))
    def part(self,name,read,plan,done,requested,owed=None):
        """One part of a command: its one request, the wait for it, and at most one more.
        plan(states) is the one request (control, entity, service, payload) for what the
        lights report now, or None. Returns ('state-confirmed'|'unknown'|'not-sent', attempts)."""
        request=plan(read())
        if request is None:
            trace('part_not_sent',control=name,requested=requested);return 'not-sent',1
        if not self.request_now(*request,requested,'part_service_accepted','part_backend_error'):return 'unknown',1
        if self.until(read,done,self.confirmation_seconds,owed):return 'state-confirmed',1
        if self.owed is not None:return 'unknown',1
        second=getattr(self.adapter,'second',None)
        why='off' if second is None else second.refusal(name)
        if why:
            if why not in ('off','not-noted'):trace('part_second_attempt_skipped',control=name,reason=why)
            return 'unknown',1
        states=read()
        if done(states):return 'state-confirmed',1
        request=plan(states)
        if request is None:
            trace('part_second_attempt_skipped',control=name,reason='no-route');return 'unknown',1
        trace('part_first_unconfirmed',control=name)
        second.repeat(name)
        confirmed=self.request_now(*request,requested,'part_second_attempt_accepted','part_second_attempt_backend_error') and self.until(read,done,second.seconds)
        trace('part_second_attempt_observed',control=name,execution='state-confirmed' if confirmed else 'unknown')
        return 'state-confirmed' if confirmed else 'unknown',2
    @staticmethod
    def outcome(parts):
        """A command of several parts: not-sent only when no part sent anything; confirmed when
        every part that sent is (a part not sent had no light there to send to)."""
        executions=[e for e,_ in parts]
        sent=[e for e in executions if e!='not-sent']
        result={'execution':'not-sent' if not sent else 'state-confirmed' if all(e=='state-confirmed' for e in sent) else 'unknown'}
        if any(n==2 for _,n in parts):result['attempts']=2
        return result
    def ceiling_part(self,level,requested):
        """The ceiling to this level, 0 being off. A scene and power may turn it on."""
        control,entity=self.ceiling
        def plan(state):
            if not state['available']:return None
            return (control,entity,'turn_off',{}) if level==0 else (control,entity,'turn_on',{'brightness_pct':level})
        return self.part('ceiling',self.read_ceiling,plan,lambda state:lamp_is(state,level),requested)
    def send_ceiling(self,kind,value):
        """A level (only while the ceiling is on; it never turns it on) or on/off, as one
        request to the ceiling's one light, waited for, with one bounded second attempt."""
        self.last_sent=None
        control,entity=self.ceiling
        if kind=='power':
            plan=lambda state:(control,entity,'turn_on' if value else 'turn_off',{}) if state['available'] else None
            done=lambda state:state['available'] and state['on'] is value
        else:
            plan=lambda state:(control,entity,'turn_on',{'brightness_pct':value}) if state['available'] and state['on'] is True else None
            done=lambda state:lamp_is(state,value)
        return self.outcome([self.part('ceiling',self.read_ceiling,plan,done,value)])
    def send_room_scene(self,name):
        """The lamps first, then the ceiling, one part at a time, each waited for. A light that
        is not there (switched off at the wall) is skipped and never sent to; nothing is sent
        only when no light of the room is there."""
        self.last_sent=None
        scene=self.scene_now(name)
        lamps=self.read()
        if not self.room_ready() or not any(s['available'] for s in lamps.values()) and (self.ceiling is None or not self.read_ceiling()['available']):
            trace('group_not_sent');return {'execution':'not-sent'}
        level=scene['level'];parts=[]
        if scene['tones'] is None:
            tone=scene['tone']
            def plan(states):
                present=[c for c,s in states.items() if s['available']]
                if not present:return None
                if len(present)<len(states):
                    # A lamp is not there: one request, to the one lamp that is (never a burst).
                    if len(present)!=1:return None
                    c=present[0]
                    return (c,self.lamps[c],'turn_off',{}) if level==0 else (c,self.lamps[c],'turn_on',{'brightness_pct':level,**(TONES.get(tone) or SCENE_TONES[tone] if tone else {})})
                if level==0:
                    # As for room off: the lamps' group obeys "off" only while every lamp is on,
                    # so with one lamp lit it goes to that lamp.
                    lit=[c for c,s in states.items() if s['on'] is True]
                    if 0<len(lit)<len(states):return (lit[0],self.lamps[lit[0]],'turn_off',{}) if len(lit)==1 else None
                    return ('room',self.entity,'turn_off',{}) if self.room_ready() else None
                # Both lamps the same: ONE request to the room entity, level and tone together.
                return ('room',self.entity,'turn_on',{'brightness_pct':level,**(TONES.get(tone) or SCENE_TONES[tone] if tone else {})}) if self.room_ready() else None
            again=('turn_off',{}) if level==0 else ('turn_on',{'brightness_pct':level,**(TONES.get(tone) or SCENE_TONES[tone] if tone else {})})
            # With a ceiling a scene has a second part, so the answer waits for the lamps as in every room.
            owed=(list(self.lamps),lambda state:lamp_is(state,level,tone),lambda states,c:again) if self.ceiling is None else None
            parts.append(self.part('lamps',self.read,plan,lambda states:all(lamp_is(s,level,tone) for s in states.values() if s['available']) and any(s['available'] for s in states.values()),name,owed))
        else:
            # A tone for each lamp: one request per lamp, one lamp after the other, each waited for.
            for control,entity in self.lamps.items():
                tone=scene['tones'][control]
                plan=lambda states,control=control,entity=entity,tone=tone:(control,entity,'turn_on',{'brightness_pct':level,**(TONES.get(tone) or SCENE_TONES[tone])}) if states[control]['available'] else None
                parts.append(self.part(control,self.read,plan,lambda states,control=control,tone=tone:lamp_is(states[control],level,tone),name))
        if self.ceiling is not None:parts.append(self.ceiling_part(scene['ceiling'],name))
        return self.outcome(parts)
    def handle(self,device,event,kind,value,group=None):
        """Persist intent before effects. A recorded event is never carried out again, whatever
        became of it; the one repeat there is happens inside send, while the event is in hand.
        `group` is the lamp group when not given; the ceiling group's id for its own row."""
        group=self.id if group is None else group
        if device not in self.actions.devices:raise ValueError('device not authorized')
        if not isinstance(event,str) or not re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}',event):raise ValueError('event id')
        if not self.valid_for(group,kind,value):raise ValueError('unsupported request')
        if group!=self.id:
            canonical=json.dumps(['group',group,kind,value,[self.ceiling[1]]],separators=(',',':'))
            run=lambda:self.send_ceiling(kind,value)
        elif kind=='scene' and self.room is not None:
            # A whole-room scene: the lamps and, with a ceiling group, the ceiling.
            canonical=json.dumps(['group',self.id,kind,value,sorted(list(self.lamps.values())+([self.ceiling[1]] if self.ceiling else []))],separators=(',',':'))
            run=lambda:self.send_room_scene(value)
        else:
            # The lamp group's lamps, which are every bound light on a gateway without --light-group-members.
            canonical=json.dumps(['group',self.id,kind,value,sorted(self.lamps.values())],separators=(',',':'))
            run=lambda:self.send(kind,value)
        db=self.actions.db
        old=record_intent(db,device,event,canonical)
        if old is not None:return json.loads(old) if old else {'execution':'unknown'}
        second=getattr(self.adapter,'second',None)
        if second is not None:second.current=event
        self.owed=None
        try:result=run()
        except Exception as exc:
            trace('backend_error',**failure(exc));result={'execution':'unknown'}
        finally:
            if second is not None:second.current=None
        if group==self.id and self.answer_early and isinstance(result,dict) and result.get('execution')!='not-sent':self.asked_for(kind,value)
        repeated=isinstance(result,dict) and set(result)=={'execution','attempts'} and type(result['attempts']) is int and result['attempts']==2 and result['execution'] in ('state-confirmed','unknown')
        if not repeated and (not isinstance(result,dict) or set(result)!={'execution'} or result['execution'] not in ('state-confirmed','unknown','not-sent')):result={'execution':'unknown'}
        db.execute('UPDATE actions SET result=? WHERE device=? AND event=?',(json.dumps(result),device,event));db.commit()
        return result
    # ---- saving a scene (scene-save-v1) ---------------------------------------------------------
    def current_room(self,scene):
        """The room as Home Assistant reports it now, in a saved scene's words: {"lamps": {level, tone? | tones?},
        "ceiling": {level}}. A part that is not there keeps what the scene has for it; None when nothing is there.
        Both lamps share one level (the lit lamps' average); a tone only where each lit lamp reports a named one."""
        lamps=self.heard(self.read());there=[s for s in lamps.values() if s['available']]
        out={}
        if there:
            lit={c:s for c,s in lamps.items() if s['available'] and s['on'] is True}
            if not lit:out['lamps']={'level':0}
            else:
                levels=[s['level'] if s['level'] is not None else 100 for s in lit.values()]
                part={'level':max(1,round(sum(levels)/len(levels)))}
                tones={c:tone_of(s) for c,s in lit.items()}
                if None not in tones.values():
                    if len(set(tones.values()))==1:part['tone']=next(iter(tones.values()))
                    elif len(lit)==len(self.lamps):part['tones']=tones
                out['lamps']=part
        else:
            out['lamps']={'level':scene['level'],**({'tone':scene['tone']} if scene['tone'] else {}),**({'tones':scene['tones']} if scene['tones'] else {})}
        ceiling_there=False
        if self.ceiling is not None:
            state=self.read_ceiling();ceiling_there=state['available']
            out['ceiling']={'level':(state['level'] if state['level'] is not None else 100) if state['available'] and state['on'] is True else 0 if state['available'] else scene['ceiling']}
        return out if there or ceiling_there else None
    def save_scene(self,device,event,name,kind):
        """Scene `name` becomes the room as it is now (save), or its version before the last save comes back
        (undo). Returns an outcome of saved_scenes.OUTCOMES. Nothing is sent to a light."""
        import saved_scenes
        if device not in self.actions.devices:raise ValueError('device not authorized')
        if self.saved is None or name not in self.scene_ids or kind not in ('save','undo'):raise ValueError('unsupported request')
        if kind=='undo':return self.saved.undo(event,name)
        if name in saved_scenes.FIXED:return self.saved.save(event,name,None)
        lights=self.current_room(self.scene_now(name))
        if lights is None:return self.saved.change(event,name,lambda entries:('refused',None))
        return self.saved.save(event,name,lights)
    def saves(self):
        """This room's part of a scene_saves frame: today's scenes as they are now, the lamps and the ceiling."""
        import saved_scenes
        out=[]
        for name in self.scenes_today():
            s=self.scene_now(name)
            lights=[{'id':'lamps','level':s['level'],'tone':s['tone'] if s['level']>0 else None}]
            if self.ceiling is not None:lights.append({'id':'ceiling','level':s['ceiling'],'tone':None})
            out.append({'id':name,'fixed':name in saved_scenes.FIXED,'undo':self.saved.can_undo(name),'lights':lights})
        return out
    # ---- from the event loop ------------------------------------------------------------------
    async def states(self):return await self.lighting.call(self.frame)
    async def save(self,device,event,name,kind):
        from light_trace import context
        token=context.set({'event_id':event,'control':'save:%s'%kind})
        try:return await self.lighting.call(self.save_scene,device,event,name,kind)
        finally:context.reset(token)
    async def saves_frame(self):return await self.lighting.call(self.saves)
    async def execute(self,device,event,kind,value,group=None):
        from light_trace import context
        token=context.set({'event_id':event,'control':('group:%s' if group in (None,self.id) else 'ceiling:%s')%kind})
        try:return await self.lighting.call(self.handle,device,event,kind,value,group)
        finally:context.reset(token)
