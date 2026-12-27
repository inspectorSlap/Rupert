"""Room lights (room-lights-v1): several independent lights of one room, such as the kitchen's.

A separate contract from light-state-v1, light-group-v1 and light-room-v1, so the rooms that use
those are untouched: a gateway started with --room-lights builds no lighting adapter and no light
group, and sends neither `lighting` nor `light_groups` frames. See protocol/room-lights-v1.md.

Two files. The non-secret --room-lights file names the lights (1 to 12, in the order a tablet
shows them), their areas and labels, which take the room tones, which are fixtures that change
mode on every power-on, and the room's scenes, each of which sets EVERY light. The private
--home-assistant-config binds each light id to its Home Assistant light and, for a light with
modes, names the input_select that tracks its mode and the script that turns it on at a level in
a requested mode. Both are read when the gateway starts; anything not understood stops it.

A tablet names a light id or "room", a kind and a value; never an entity, a service, a kelvin or
an RGB value. A request is carried out one Home Assistant request at a time on the one worker:
each is sent and answered before the next leaves (the Cync rule: never a burst), a light that
already reports what a scene or the room switch asks is skipped, a light Home Assistant does not
report plainly on or off is skipped and never sent to, and nothing is ever sent twice, not even
once more after a light did not follow. The result is `state-confirmed` when every light of the
request that is there reports what was asked within CONFIRMATION_SECONDS of the request being
carried out (a lamp switched off at the wall does not hold the room), `not-sent` when no light of it
was there, otherwise `unknown`. The frame shows such a lamp as unavailable, and a scene is active,
and the room all on, when every light that is there reports it. The durable ledger records intent
before any effect, as for every other light request (light_actions.py).
"""
import asyncio,concurrent.futures,contextvars,json,os,re,stat,time
from light_trace import trace,failure,context
from light_actions import HomeAssistantLights,LightActions,record_intent
from light_groups import TONES,LEVEL_TOLERANCE,UNAVAILABLE,lamp_state,named_tone,strict_json,tone_of
import protocol_validators as pv

VERSION=1
FILE_BYTES=16384            # the most read of the file, like a private configuration file
LIGHTS_MAX=pv.CONSTANTS['room_lights_most']     # also the most the tablet takes in a room_lights frame (12 since 2026-12-20)
SCENES_MAX=8
MODES_MIN,MODES_MAX=2,4
ID='[a-z][a-z0-9_]{0,23}'   # a light or scene id
MODE='[a-z][a-z0-9_]{0,15}'
ROOM='room'                 # the target that is every light; so no light may have this id
# Every target has this long to report what was asked, counted from when the worker begins the
# request, sends included. A scene with a mode change takes about six (the mode script waits two
# seconds off). The tablet gives a result up as unknown after thirty.
CONFIRMATION_SECONDS=15.0
LIGHT_TIMEOUT=5             # the most one light service request waits for Home Assistant's answer
CONFIG_FIELDS={'base_url','token','bindings','labels','allowed_devices','allow_local_http'}

def text(value,most):
    """A label or area: printable, no control characters, 1 to `most` characters as the tablet
    counts them (UTF-16 units: a character outside the basic plane is two there)."""
    return isinstance(value,str) and value.isprintable() and 1<=len(value.encode('utf-16-le'))//2<=most

def parse_room_lights(obj):
    """The room-lights file, checked. Returns {'lights':[{'id','label','area','modes','tones'}],
    'scenes':[{'id','label','lights':{light id:{'level','tone','mode'}}}]}, both in the file's
    order; `modes` a tuple (empty for a light without), `tones` a bool, and a scene's `tone` and
    `mode` None where it sets none. Anything not understood is a ValueError."""
    def need(ok,why):
        if not ok:raise ValueError('room lights: '+why)
    need(isinstance(obj,dict) and set(obj)=={'version','lights','scenes'},'the file is {version, lights, scenes}')
    need(type(obj['version']) is int and obj['version']==VERSION,'version is %d'%VERSION)
    raw=obj['lights']
    need(isinstance(raw,list) and 1<=len(raw)<=LIGHTS_MAX,'lights is a list of 1 to %d lights'%LIGHTS_MAX)
    lights=[];ids=set()
    for light in raw:
        need(isinstance(light,dict) and {'id','label','area'}<=set(light)<={'id','label','area','modes','tones'},'a light is {id, label, area, modes?, tones?}')
        need(isinstance(light['id'],str) and re.fullmatch(ID,light['id']),'a light id is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
        need(light['id']!=ROOM,'no light has the id room: a request for room is for every light')
        need(light['id'] not in ids,'a light id is given twice');ids.add(light['id'])
        need(text(light['label'],24),'a label is 1 to 24 printable characters')
        need(text(light['area'],16),'an area is 1 to 16 printable characters')
        modes=light.get('modes',[])
        need('modes' not in light or isinstance(modes,list) and MODES_MIN<=len(modes)<=MODES_MAX and all(isinstance(m,str) and re.fullmatch(MODE,m) for m in modes) and len(set(modes))==len(modes),
             'modes is %d to %d mode names, each a lower-case letter, then up to 15 lower-case letters, digits or underscores, none twice'%(MODES_MIN,MODES_MAX))
        need('tones' not in light or light['tones'] is True,'tones is true, or absent')
        lights.append({'id':light['id'],'label':light['label'],'area':light['area'],'modes':tuple(modes),'tones':light.get('tones') is True})
    raw=obj['scenes']
    need(isinstance(raw,list) and 1<=len(raw)<=SCENES_MAX,'scenes is a list of 1 to %d scenes'%SCENES_MAX)
    scenes=[];ids=set()
    for scene in raw:
        need(isinstance(scene,dict) and set(scene)=={'id','label','lights'},'a scene is {id, label, lights}')
        need(isinstance(scene['id'],str) and re.fullmatch(ID,scene['id']),'a scene id is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
        need(scene['id'] not in ids,'a scene id is given twice');ids.add(scene['id'])
        need(text(scene['label'],24),'a label is 1 to 24 printable characters')
        need(isinstance(scene['lights'],dict) and set(scene['lights'])=={l['id'] for l in lights},'a scene names every light of the room, by id, and nothing else')
        wants={}
        for light in lights:
            want=scene['lights'][light['id']]
            need(isinstance(want,dict) and 'level' in want and set(want)<={'level','tone','mode'},'a scene sets each light as {level, tone?, mode?}')
            level=want['level']
            need(type(level) is int and 0<=level<=100,'a level is a whole number from 0 (off) to 100')
            need('tone' not in want or light['tones'] and level>0 and isinstance(want['tone'],str) and want['tone'] in TONES,
                 'a tone is set only on a light with tones at a level above 0, and is one of '+', '.join(TONES))
            if light['modes'] and level>0:need(isinstance(want.get('mode'),str) and want['mode'] in light['modes'],'a light with modes at a level above 0 is set to one of its modes')
            else:need('mode' not in want,'a mode is set only on a light with modes at a level above 0')
            wants[light['id']]={'level':level,'tone':want.get('tone'),'mode':want.get('mode')}
        scenes.append({'id':scene['id'],'label':scene['label'],'lights':wants})
    # Last, the file against its contract (protocol/schemas/room-lights-v1.json): whatever the
    # parse above takes, the contract decides. The equivalence tests prove the two agree.
    try:pv.check('room-lights-v1','room_lights_file',obj)
    except pv.Invalid as error:raise ValueError('room lights: '+str(error)) from None
    return {'lights':lights,'scenes':scenes}

def load_room_lights(path):
    """The --room-lights file: a plain file, not a link, of at most 16384 bytes, that nobody but
    its owner may write. It is not secret. Returns parse_room_lights of it."""
    try:info=os.lstat(path)
    except OSError:raise ValueError('room lights: no such file') from None
    if not stat.S_ISREG(info.st_mode):raise ValueError('room lights: not a plain file')
    if info.st_mode&0o022:raise ValueError('room lights: the file may be written by others')
    if info.st_size>FILE_BYTES:raise ValueError('room lights: more than %d bytes'%FILE_BYTES)
    with open(path,'rb') as f:raw=f.read(FILE_BYTES+1)
    try:obj=strict_json(raw.decode('utf-8'),'room lights')
    except ValueError as error:
        if str(error).startswith('room lights: '):raise
        raise ValueError('room lights: not JSON') from None
    return parse_room_lights(obj)

def bind_room_lights(room,config):
    """The private Home Assistant configuration against the file, before anything is opened.
    Returns ({light id: light entity} in the file's order, {light id: (select, script)}). The
    messages never repeat a private value."""
    def need(ok,why):
        if not ok:raise ValueError('room lights: '+why)
    need(isinstance(config,dict) and CONFIG_FIELDS<=set(config)<=CONFIG_FIELDS|{'modes'},'the private configuration is {base_url, token, bindings, labels, allowed_devices, allow_local_http, modes?}')
    ids=[l['id'] for l in room['lights']]
    bindings=config['bindings']
    need(isinstance(bindings,dict) and set(bindings)==set(ids),'the private bindings name every light of the file, by id, and nothing else')
    need(all(isinstance(e,str) and re.fullmatch(r'light\.[a-z0-9_]{1,64}',e) for e in bindings.values()) and len(set(bindings.values()))==len(bindings),
         'each light is bound to a Home Assistant light of its own')
    labels=config['labels']
    need(isinstance(labels,dict) and set(labels)==set(bindings) and all(isinstance(s,str) and 1<=len(s)<=80 for s in labels.values()),'the private labels name every bound light')
    need(type(config['allow_local_http']) is bool,'allow_local_http is true or false')
    raw=config.get('modes',{})
    need(isinstance(raw,dict) and set(raw)=={l['id'] for l in room['lights'] if l['modes']},'the private modes name every light with modes, and nothing else')
    modes={}
    for light,entry in raw.items():
        need(isinstance(entry,dict) and set(entry)=={'select','script'} and isinstance(entry['select'],str) and re.fullmatch(r'input_select\.[a-z0-9_]{1,64}',entry['select'])
             and isinstance(entry['script'],str) and re.fullmatch(r'script\.[a-z0-9_]{1,64}',entry['script']),'a light\'s modes are {select: input_select.<x>, script: script.<y>}')
        modes[light]=(entry['select'],entry['script'])
    used=[e for pair in modes.values() for e in pair]
    need(len(set(used))==len(used),'no select or script serves two lights')
    return {i:bindings[i] for i in ids},modes

def reports(state,mode,want):
    """Does one light report what is wanted? want: {'level': 0 (off), 1 to 100, or absent (on at
    any level), 'tone': a tone or None, 'mode': a mode or None}; `mode` is the tracked mode."""
    if not state['available']:return False
    if want.get('level')==0:return state['on'] is False
    if state['on'] is not True:return False
    level=want.get('level')
    if level is not None and (state['level'] is None or abs(state['level']-level)>LEVEL_TOLERANCE):return False
    if want.get('tone') is not None and not named_tone(state,want['tone']):return False
    return want.get('mode') is None or mode==want['mode']

def saved_lights(lights,raw,base):
    """A saved version of a scene (saved_scenes.py) in this room's words: {light id: {level, tone, mode}} for every
    light. What it does not say, or says in a way this room does not take, is the room file's scene (`base`)."""
    out={}
    for light in lights:
        want=dict(base[light['id']]);said=raw.get(light['id']) if isinstance(raw,dict) else None
        if isinstance(said,dict) and type(said.get('level')) is int and 0<=said['level']<=100:
            level=said['level'];tone=said.get('tone');mode=said.get('mode')
            want={'level':level,'tone':tone if light['tones'] and level>0 and tone in TONES else None,
                  'mode':mode if light['modes'] and level>0 and mode in light['modes'] else (want['mode'] or light['modes'][0]) if light['modes'] and level>0 else None}
        out[light['id']]=want
    return out

class RoomLights:
    def __init__(self,room,config,ledger,saved=None):
        # Checked before the ledger is opened: a configuration that does not fit the file opens nothing.
        bindings,self.modes=bind_room_lights(room,config)
        self.room=room;self.lights=room['lights']
        self.by_id={l['id']:l for l in self.lights};self.scene_ids={s['id']:s for s in room['scenes']}
        self.adapter=HomeAssistantLights(config['base_url'],config['token'],bindings,config['allow_local_http'],most=LIGHTS_MAX)
        self.adapter.second.enabled=False       # nothing here is ever sent twice; the adapter's policy is not used
        self.actions=LightActions(ledger,self.adapter,config['allowed_devices'])
        self.devices=self.actions.devices
        self.confirmation_seconds=CONFIRMATION_SECONDS
        # The scene this gateway last applied, by id: its `adjusted` lists the lights that no
        # longer match it. Another scene or the room switched off ends it. Not kept across a restart.
        self.applied=None
        # The scenes as the household last saved them (scene-save-v1), shared with every gateway that shows
        # this room; None: the room file's scenes only, as before.
        self.saved=None
        if saved is not None:       # imported only then: an older install's files still load this one
            import saved_scenes
            self.saved=saved if isinstance(saved,saved_scenes.SavedScenes) else saved_scenes.SavedScenes(saved)
        self.pool=concurrent.futures.ThreadPoolExecutor(max_workers=1,thread_name_prefix='room-lights')
    def scenes_now(self):
        """The room's scenes, in the file's order, each as last saved (saved_scenes.py) or as the file has it."""
        base=[self.scene_ids[s['id']] for s in self.room['scenes']]
        if self.saved is None:return base
        import saved_scenes
        latest=self.saved.latest();out=[]
        for scene in base:
            entry=latest.get(scene['id'])
            if entry is None or entry['lights'] is None or scene['id'] in saved_scenes.FIXED:out.append(scene)
            else:out.append({**scene,'lights':saved_lights(self.lights,entry['lights'],scene['lights'])})
        return out
    def scene_now(self,name):return next(s for s in self.scenes_now() if s['id']==name)
    # ---- blocking; only ever called on the one worker -------------------------------------------
    def tracked(self,light):
        """The mode the private select reports for a light with modes, if it is one of them; else None."""
        if not light['modes']:return None
        select=self.modes[light['id']][0]
        try:data=self.adapter.request('/api/states/'+select,timeout=5)
        except Exception:return None
        if not isinstance(data,dict) or data.get('entity_id')!=select:return None
        state=data.get('state')
        return state if isinstance(state,str) and state in light['modes'] else None
    def read(self,ids=None):
        """{light id: (state, tracked mode)} for these lights (all of them by default), in light order."""
        out={}
        for light in self.lights:
            if ids is not None and light['id'] not in ids:continue
            entity=self.adapter.bindings[light['id']]
            try:state=lamp_state(self.adapter.request('/api/states/'+entity,timeout=5),entity)
            except Exception:state=dict(UNAVAILABLE)
            out[light['id']]=(state,self.tracked(light))
        return out
    def frame(self):
        """The room_lights frame, without v and type, from what Home Assistant reports now."""
        now=self.read();lights=[]
        for light in self.lights:
            state,mode=now[light['id']];ok=state['available'];on=ok and state['on'] is True
            lights.append({'id':light['id'],'label':light['label'],'area':light['area'],'available':ok,'on':state['on'] if ok else None,
                           'level':state['level'] if on else None,'tone':tone_of(state) if on and light['tones'] else None,'tones':list(TONES) if light['tones'] else [],
                           'mode':mode if ok else None,'modes':list(light['modes'])})
        ready={l['id'] for l in self.lights if now[l['id']][0]['available']}
        scenes=[]
        for scene in self.scenes_now():
            # Judged on the lights that are there: one switched off at the wall does not unset a scene.
            differ=[l['id'] for l in self.lights if now[l['id']][0]['available'] and not reports(*now[l['id']],scene['lights'][l['id']])]
            # A scene can be carried out while one of the lights it turns on is there; a scene
            # that only turns lights off, while any light is. An unavailable light is skipped.
            lit={i for i,want in scene['lights'].items() if want['level']>0}
            scenes.append({'id':scene['id'],'label':scene['label'],'available':bool(lit&ready) if lit else bool(ready),'active':bool(ready) and not differ,
                           'adjusted':differ if scene['id']==self.applied else []})
        room={'available':bool(ready),'any_on':any(now[l['id']][0]['on'] is True for l in self.lights),'all_on':bool(ready) and all(now[i][0]['on'] is True for i in ready)}
        return {'lights':lights,'scenes':scenes,'room':room}
    def valid(self,target,kind,value):
        """A request this gateway takes. Anything else ends the tablet's session."""
        if not isinstance(target,str) or not isinstance(kind,str):return False
        if target==ROOM:
            if kind=='power':return type(value) is bool
            return kind=='scene' and isinstance(value,str) and value in self.scene_ids
        light=self.by_id.get(target)
        if light is None:return False
        if kind=='power':return type(value) is bool
        if kind=='level':return type(value) is int and 1<=value<=100
        if kind=='tone':return light['tones'] and isinstance(value,str) and value in TONES
        if kind in ('mode','mode_is'):return isinstance(value,str) and value in light['modes']
        return False
    def script(self,control,mode,level):
        """The light's mode script, called as its own service so Home Assistant answers when it has run."""
        return (control,'script/'+self.modes[control][1].split('.',1)[1],{'mode':mode,'level':level})
    def scene_send(self,control,want):
        """One light's request for a scene: off for level 0, its mode script for a light with a
        mode, otherwise on at the level with the scene's tone."""
        entity=self.adapter.bindings[control]
        if want['level']==0:return (control,'light/turn_off',{'entity_id':entity})
        if want['mode'] is not None:return self.script(control,want['mode'],want['level'])
        return (control,'light/turn_on',{'entity_id':entity,'brightness_pct':want['level'],**(TONES[want['tone']] if want['tone'] else {})})
    def dispatch(self,sends,deadline,requested):
        """Each request in turn, each answered (or failed) before the next leaves. A request that
        failed is not sent again and does not stop the next light's. Once the time is spent no
        further request leaves: it could no longer be confirmed."""
        for control,service,payload in sends:
            remaining=deadline-time.monotonic()
            if remaining<=0:
                trace('room_light_time_spent',control=control,requested=requested);return
            # The mode script answers only when it has run (an off-on takes a few seconds).
            timeout=remaining if service.startswith('script/') else min(LIGHT_TIMEOUT,remaining)
            try:
                self.adapter.request('/api/services/'+service,payload,timeout=timeout)
                trace('room_light_service_accepted',control=control,requested=requested)
            except Exception as exc:
                trace('room_light_backend_error',control=control,requested=requested,**failure(exc))
    def until(self,read,done,deadline):
        while True:
            if done(read()):return True
            remaining=deadline-time.monotonic()
            if remaining<=0:return False
            time.sleep(min(.5,remaining))
    def carry_out(self,target,kind,value):
        deadline=time.monotonic()+self.confirmation_seconds
        if kind=='mode_is':
            # Nothing to the light: the tracked mode is set to what the fixture shows.
            light=self.by_id[target]
            if self.tracked(light) is None:
                trace('room_light_not_sent',control=target,reason='unavailable');return 'not-sent'
            self.dispatch([(target,'input_select/select_option',{'entity_id':self.modes[target][0],'option':value})],deadline,value)
            return 'state-confirmed' if self.until(lambda:self.tracked(light),lambda mode:mode==value,deadline) else 'unknown'
        every=[l['id'] for l in self.lights] if target==ROOM else [target]
        now=self.read(every)
        # A light that is not there is skipped and never sent to: one bulb that has dropped off
        # does not hold the room. Nothing to send to at all is not-sent.
        ids=[i for i in every if now[i][0]['available']]
        for control in every:
            if control not in ids:trace('room_light_skipped',control=control,requested=value,reason='unavailable')
        if not ids:
            trace('room_light_not_sent',control=target,reason='unavailable');return 'not-sent'
        entity=lambda control:self.adapter.bindings[control]
        sends=[];wants={}
        if kind=='power':
            # The room switch: every light that is not already on (or off), one request each.
            # One light's own power is sent as asked.
            for control in ids:
                wants[control]={} if value else {'level':0}
                if target==ROOM and reports(*now[control],wants[control]):
                    trace('room_light_skipped',control=control,requested=value);continue
                sends.append((control,'light/turn_on' if value else 'light/turn_off',{'entity_id':entity(control)}))
        elif kind=='level':
            wants[target]={'level':value};sends.append((target,'light/turn_on',{'entity_id':entity(target),'brightness_pct':value}))
        elif kind=='tone':
            # Only while the light is on: a tone never turns a light on.
            if now[target][0]['on'] is not True:
                trace('room_light_not_sent',control=target,reason='off');return 'not-sent'
            wants[target]={'tone':value};sends.append((target,'light/turn_on',{'entity_id':entity(target),**TONES[value]}))
        elif kind=='mode':
            # At the level it is at, or 100 if it is off (or on and reports no level).
            state=now[target][0];level=state['level'] if state['on'] is True and state['level'] is not None else 100
            wants[target]={'level':level,'mode':value};sends.append(self.script(target,value,level))
        else:
            scene=self.scene_now(value)
            for control in ids:
                wants[control]=scene['lights'][control]
                if reports(*now[control],wants[control]):
                    trace('room_light_skipped',control=control,requested=value);continue
                sends.append(self.scene_send(control,wants[control]))
        if target==ROOM:
            if kind=='scene':self.applied=value
            elif value is False:self.applied=None
        self.dispatch(sends,deadline,value)
        confirmed=self.until(lambda:self.read(ids),lambda now:all(reports(*now[i],wants[i]) for i in ids),deadline)
        # Confirmed when every light of the request that is there reports it; an unavailable one
        # was skipped above and is shown as unavailable in the frame.
        return 'state-confirmed' if confirmed else 'unknown'
    # ---- saving a scene (scene-save-v1) ---------------------------------------------------------
    def current_lights(self,scene):
        """Every light as Home Assistant reports it now, in a scene's words; a light that is not there keeps what
        the scene has for it. None when no light is there: there is nothing to save."""
        now=self.read();out={};there=False
        for light in self.lights:
            state,mode=now[light['id']];was=scene['lights'][light['id']]
            if not state['available']:
                out[light['id']]={k:v for k,v in was.items() if v is not None};continue
            there=True
            if state['on'] is not True:
                out[light['id']]={'level':0};continue
            want={'level':state['level'] if state['level'] is not None else 100}
            tone=tone_of(state) if light['tones'] else None
            if tone is not None:want['tone']=tone
            if light['modes']:want['mode']=mode if mode in light['modes'] else was['mode'] or light['modes'][0]
            out[light['id']]=want
        return out if there else None
    def save_scene(self,device,event,scene,kind):
        """Scene `scene` becomes the room as it is now (kind save), or its version before the last save comes
        back (kind undo). Returns an outcome of saved_scenes.OUTCOMES. Nothing is sent to a light."""
        if device not in self.devices:raise ValueError('device not authorized')
        if self.saved is None or scene not in self.scene_ids or kind not in ('save','undo'):raise ValueError('unsupported request')
        if kind=='undo':return self.saved.undo(event,scene)
        import saved_scenes
        if scene in saved_scenes.FIXED:return self.saved.save(event,scene,None)
        lights=self.current_lights(self.scene_now(scene))
        if lights is None:return self.saved.change(event,scene,lambda entries:('refused',None))
        return self.saved.save(event,scene,lights)
    def saves(self):
        """This room's part of a scene_saves frame: each scene as it is now, whether it may be saved, whether the
        last thing done to it was a save (so UNDO can take it back)."""
        import saved_scenes
        return [{'id':s['id'],'fixed':s['id'] in saved_scenes.FIXED,'undo':self.saved.can_undo(s['id']),
                 'lights':[{'id':l['id'],'level':s['lights'][l['id']]['level'],'tone':s['lights'][l['id']]['tone']} for l in self.lights]}
                for s in self.scenes_now()]
    def handle(self,device,event,target,kind,value):
        """Persist intent before effects. A recorded event is never carried out again, whatever
        became of it: a repeated event id returns the stored result and sends nothing."""
        if device not in self.devices:raise ValueError('device not authorized')
        if not isinstance(event,str) or not re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}',event):raise ValueError('event id')
        if not self.valid(target,kind,value):raise ValueError('unsupported request')
        entities=sorted(self.adapter.bindings.values()) if target==ROOM else [self.adapter.bindings[target]]
        canonical=json.dumps(['room_light',target,kind,value,entities],separators=(',',':'))
        db=self.actions.db
        old=record_intent(db,device,event,canonical)
        if old is not None:return json.loads(old) if old else {'execution':'unknown'}
        try:execution=self.carry_out(target,kind,value)
        except Exception as exc:
            trace('backend_error',**failure(exc));execution='unknown'
        result={'execution':execution if execution in ('state-confirmed','unknown','not-sent') else 'unknown'}
        db.execute('UPDATE actions SET result=? WHERE device=? AND event=?',(json.dumps(result),device,event));db.commit()
        return result
    # ---- from the event loop --------------------------------------------------------------------
    async def call(self,fn,*args):return await asyncio.get_running_loop().run_in_executor(self.pool,contextvars.copy_context().run,fn,*args)
    async def states(self):return await self.call(self.frame)
    async def save(self,device,event,scene,kind):
        token=context.set({'event_id':event,'control':'save:%s'%kind})
        try:return await self.call(self.save_scene,device,event,scene,kind)
        finally:context.reset(token)
    async def saves_frame(self):return await self.call(self.saves)
    async def execute(self,device,event,target,kind,value):
        token=context.set({'event_id':event,'control':'%s:%s'%(target,kind)})
        try:return await self.call(self.handle,device,event,target,kind,value)
        finally:context.reset(token)
    def close(self):self.pool.shutdown(wait=True);self.actions.close()
