"""Opt-in one-room light action core. Enabled only by explicit private configuration."""
import json,os,re,sqlite3,ssl,time,urllib.request,urllib.parse
from light_trace import trace,failure

# How long the lamps have to report what was asked after a second attempt. The slowest
# confirmed command on 2026-12-07 took 1.7 seconds.
SECOND_ATTEMPT_SECONDS=5.0
# The most lights one gateway binds: a room's two lamps and one more light of the room.
MAX_LIGHTS=3
# The ledger is kept for event-id deduplication only: a tablet sends again only the few events
# still pending when its session ended (at most 32), never one from thousands of commands ago.
# When it holds LEDGER_MOST rows, the oldest are deleted down to LEDGER_KEEP in the same
# transaction that records the next request, so it never fills.
LEDGER_MOST=10000
LEDGER_KEEP=5000

def record_intent(db,device,event,canonical):
    """Record one request in the ledger before anything is sent for it.

    None: the event is new and its intent is now on disk. Otherwise the event was recorded
    before and nothing is written: the stored result as text, or '' if that one never got a
    result (a crash; it is not carried out again). The same id with a different request is a
    ValueError. Shared by the lamps, the lamp group and room lights: one table, one rule."""
    db.execute('BEGIN IMMEDIATE')
    removed=0
    try:
        old=db.execute('SELECT canonical,result FROM actions WHERE device=? AND event=?',(device,event)).fetchone()
        if old:
            if old[0]!=canonical:raise ValueError('conflicting event reuse')
            db.commit()
        else:
            if db.execute('SELECT COUNT(*) FROM actions').fetchone()[0]>=LEDGER_MOST:
                # Oldest first: rows are never updated in place by key, so rowid is arrival order.
                removed=db.execute('DELETE FROM actions WHERE rowid NOT IN (SELECT rowid FROM actions ORDER BY rowid DESC LIMIT ?)',(LEDGER_KEEP-1,)).rowcount
            db.execute('INSERT INTO actions VALUES(?,?,?,NULL)',(device,event,canonical));db.commit()
    except BaseException:
        db.rollback();raise
    if old:
        trace('deduplicated')
        return old[1] or ''
    if removed:trace('ledger_pruned',rows=removed)
    return None

class SecondAttempt:
    """May a lamp request that Home Assistant accepted, and that the lamps did not follow in
    time, be sent once more?

    Only an absolute request is ever repeated (this lamp on, the room at 30 percent): sent
    twice it asks for the same thing as sent once. It is repeated once, never again, and only
    while it is still the last thing anyone asked of the lamps: the gateway notes every lamp
    command as it arrives, and a repeat is given up as soon as a later one has been noted, so
    an old request can never land on top of what was asked next. It is given up too when the
    tablet that asked has gone. A command the gateway did not note on arrival is never
    repeated, because nothing is then known about what came after it.

    Shared by the event loop, which notes arrivals, and the one lighting worker, which asks
    before it repeats. Nothing here outlives the process: a restart repeats nothing."""
    def __init__(self):
        self.enabled=True
        self.seconds=SECOND_ATTEMPT_SECONDS
        self.spacing=0.0            # least seconds between two service requests (lamp pacing)
        self.count=0                # lamp commands noted so far
        self.noted={}               # event id -> (its number, is the tablet that asked still there)
        self.current=None           # the event the worker has in hand
        self.repeated=set()         # events already sent a second time
        self.requested=None         # when the last service request left, monotonic
    # ---- from the event loop ----------------------------------------------------------------
    def received(self,event,wanted=None):
        """Note a lamp command the moment it arrives, before anything is sent for it."""
        self.count+=1
        while len(self.noted)>=64:self.noted.pop(next(iter(self.noted)))
        self.noted[event]=(self.count,wanted)
    def finished(self,event):
        self.noted.pop(event,None)
        self.repeated={key for key in self.repeated if key!=event and not (isinstance(key,tuple) and key[0]==event)}
    # ---- from the worker ---------------------------------------------------------------------
    # `part` names one step of a command that has several, such as a whole-room scene (the
    # lamps, then the ceiling): each step may be sent once more, once. Without it the command
    # is one step, as every command was before there were whole-room scenes.
    def key(self,part=None):return self.current if part is None else (self.current,part)
    def refusal(self,part=None):
        """None when the request in hand may be sent once more; otherwise the reason it may not."""
        if not self.enabled:return 'off'
        number,wanted=self.noted.get(self.current,(None,None))
        if number is None:return 'not-noted'
        if self.key(part) in self.repeated:return 'already-repeated'
        if self.count!=number:return 'newer-command'
        if wanted is not None and not wanted():return 'session-ended'
        return None
    def repeat(self,part=None):
        """The second request is about to leave. Waits out what is left of the pacing interval."""
        self.repeated.add(self.key(part))
        if self.requested is not None and self.spacing>0:
            wait=self.requested+self.spacing-time.monotonic()
            if wait>0:time.sleep(wait)
    def left(self):self.requested=time.monotonic()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

class HomeAssistantLights:
    def __init__(self,base_url,token,bindings,allow_local_http=False,most=MAX_LIGHTS):
        u=urllib.parse.urlsplit(base_url)
        if u.scheme not in ('https','http') or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('','/'):
            raise ValueError('Home Assistant base URL')
        if u.scheme=='http' and not allow_local_http:raise ValueError('HTTP requires explicit trusted-LAN configuration')
        if not isinstance(token,str) or not token or '\n' in token or '\r' in token:raise ValueError('token')
        # One room: its lamps and at most one more light, three in all. A gateway with three
        # needs a tablet runtime that takes three rows in a lighting frame (light-actions-v1).
        # Only a room-lights gateway (room_lights.py, room-lights-v1) passes a larger `most`.
        if not isinstance(bindings,dict) or not 1<=len(bindings)<=most:raise ValueError('one-room bindings')
        if len(set(bindings.values()))!=len(bindings):raise ValueError('duplicate light')
        for control,entity in bindings.items():
            if not re.fullmatch('[a-z][a-z0-9_-]{0,31}',control) or not re.fullmatch(r'light\.[a-z0-9_]+',entity):raise ValueError('light binding')
        self.confirmation_seconds=12.0
        self.second=SecondAttempt()
        self.read_sequence=0
        self.base=base_url.rstrip('/');self.token=token;self.bindings=bindings.copy()
        self.http=urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
    def request(self,path,payload=None,timeout=5):
        data=None if payload is None else json.dumps(payload).encode()
        req=urllib.request.Request(self.base+path,data=data,headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json'})
        with self.http.open(req,timeout=timeout) as response:
            raw=response.read(65537)
            if len(raw)>65536:raise ValueError('response bounds')
            return json.loads(raw)
    def state(self,control,timeout=5):
        entity=self.bindings[control]
        started=time.monotonic();self.read_sequence+=1
        data=self.request('/api/states/'+entity,timeout=timeout)
        if not isinstance(data,dict) or data.get('entity_id')!=entity:raise ValueError('state identity')
        value=(data['state']=='on') if data.get('state') in ('on','off') else None
        metadata={}
        for key,out in [('last_updated','source_updated'),('last_changed','source_changed')]:
            stamp=data.get(key)
            if isinstance(stamp,str) and re.fullmatch(r'[0-9T:+.Z-]{10,40}',stamp):metadata[out]=stamp
        trace('ha_state_read',control=control,observed=value,available=value is not None,
              read_id=self.read_sequence,read_ms=round((time.monotonic()-started)*1000),**metadata)
        return value
    def confirm(self,control,value,seconds):
        """Read the lamp until it reports what was asked or the time is up. Returns the last report."""
        deadline=time.monotonic()+seconds
        observed=None;previous=object()
        while True:
            remaining=deadline-time.monotonic()
            if remaining<=0:break
            observed=self.state(control,timeout=min(3,remaining))
            if observed is not previous:
                trace('confirmation_observed',observed=observed)
                previous=observed
            if observed is value:break
            remaining=deadline-time.monotonic()
            if remaining<=0:break
            time.sleep(min(.5,remaining))
        return observed
    def execute(self,control,value):
        if control not in self.bindings or type(value) is not bool:raise ValueError('light action')
        path='/api/services/light/'+('turn_on' if value else 'turn_off');payload={'entity_id':self.bindings[control]}
        trace('service_started')
        self.request(path,payload);self.second.left()
        trace('service_accepted')
        # Service acceptance is not physical confirmation. Verify HA-reported state.
        observed=self.confirm(control,value,self.confirmation_seconds)
        if observed is value:return {'execution':'state-confirmed','observed':observed}
        # Accepted and not followed. On or off for one lamp is an absolute request, so it may
        # be sent once more if it is still the last thing asked. See SecondAttempt.
        why=self.second.refusal()
        if why:
            if why not in ('off','not-noted'):trace('second_attempt_skipped',observed=observed,reason=why)
            return {'execution':'unknown','observed':observed}
        trace('first_attempt_unconfirmed',observed=observed)
        self.second.repeat()
        trace('second_attempt_started')
        try:
            self.request(path,payload);self.second.left()
        except Exception as exc:
            trace('second_attempt_backend_error',**failure(exc))
            return {'execution':'unknown','observed':observed,'attempts':2}
        trace('second_attempt_accepted')
        observed=self.confirm(control,value,self.second.seconds)
        confirmed=observed is value
        trace('second_attempt_observed',observed=observed,execution='state-confirmed' if confirmed else 'unknown')
        # Still not reported after the second request: unknown, and nothing more is sent.
        return {'execution':'state-confirmed' if confirmed else 'unknown','observed':observed,'attempts':2}

class LightActions:
    """Persist intent before effects. A crashed, refused or failed action is never sent again,
    and a recorded event is never carried out twice. The one repeat there is, of a request
    that was accepted and not followed, happens inside the adapter while the event is still
    in hand (SecondAttempt); the receipt then says so with attempts=2."""
    def __init__(self,path,adapter,allowed_devices):
        if not allowed_devices:raise ValueError('device allowlist required')
        self.adapter=adapter;self.devices=frozenset(allowed_devices)
        # Parent must be private and provisioned by the installer.
        fd=os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600);os.close(fd)
        if os.stat(path).st_mode&0o077:raise ValueError('private ledger required')
        self.db=sqlite3.connect(path,check_same_thread=False)
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.execute('CREATE TABLE IF NOT EXISTS actions(device TEXT,event TEXT,canonical TEXT,result TEXT,PRIMARY KEY(device,event))')
        self.db.commit()
    def close(self):self.db.close()
    def handle(self,device,event,control,value):
        if device not in self.devices:raise ValueError('device not authorized')
        if not isinstance(event,str) or not re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}',event):raise ValueError('event id')
        if control not in self.adapter.bindings or type(value) is not bool:raise ValueError('unsupported action')
        canonical=json.dumps([control,self.adapter.bindings[control],value],separators=(',',':'))
        old=record_intent(self.db,device,event,canonical)
        if old is not None:return json.loads(old) if old else {'execution':'unknown','observed':None}
        second=getattr(self.adapter,'second',None)
        if second is not None:second.current=event
        try:result=self.adapter.execute(control,value)
        except Exception as exc:
            trace('backend_error',**failure(exc))
            result={'execution':'unknown','observed':None}
        finally:
            if second is not None:second.current=None
        # Sanitized, bounded receipt; never persist tokens or backend error bodies. A second
        # attempt is recorded only as the fact that one was made.
        attempts=result.pop('attempts',None) if isinstance(result,dict) else None
        if not isinstance(result,dict) or set(result)!={'execution','observed'} or result['execution'] not in ('state-confirmed','unknown') or (result['observed'] is not None and type(result['observed']) is not bool):
            result={'execution':'unknown','observed':None}
        if result['execution']=='state-confirmed' and result['observed'] is not value:result={'execution':'unknown','observed':result['observed']}
        if attempts is not None:
            if type(attempts) is int and attempts==2:result['attempts']=2
            else:result={'execution':'unknown','observed':None}
        self.db.execute('UPDATE actions SET result=? WHERE device=? AND event=?',(json.dumps(result),device,event));self.db.commit()
        return result
