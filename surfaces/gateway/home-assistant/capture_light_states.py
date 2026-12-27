"""Bounded read-only HA subscription for exactly the configured light allowlist.
Call capture(config, duration) in HA's Python environment; never pass tokens in argv.
Only sanitized logical controls/state timestamps are emitted, not entity attributes.
"""
import asyncio,datetime,json,re,time

def clean_state(state):
    if not isinstance(state,dict):return {'state':None}
    result={'state':state.get('state') if state.get('state') in ('on','off','unavailable','unknown') else None}
    for key in ('last_updated','last_changed'):
        value=state.get(key)
        if isinstance(value,str) and re.fullmatch(r'[0-9T:+.Z-]{10,40}',value):result[key]=value
    return result

async def capture(config,duration=600):
    import aiohttp
    assert 30<=duration<=1800
    bindings=config['bindings'];assert 1<=len(bindings)<=2 and len(set(bindings.values()))==len(bindings)
    assert all(re.fullmatch(r'light\.[a-z0-9_]+',v) for v in bindings.values())
    assert config['base_url']=='http://127.0.0.1:8123'
    reverse={v:k for k,v in bindings.items()}
    def emit(stage,**fields):
        print(json.dumps({'event':'ha_incoming_trace','stage':stage,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'mono_ms':round(time.monotonic()*1000),**fields}),flush=True)
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
        async with session.ws_connect(config['base_url']+'/api/websocket') as ws:
            await ws.receive_json();await ws.send_json({'type':'auth','access_token':config['token']})
            assert (await ws.receive_json())['type']=='auth_ok'
            await ws.send_json({'id':1,'type':'subscribe_trigger','trigger':{'platform':'state','entity_id':list(reverse)}})
            reply=await ws.receive_json();assert reply.get('type')=='result' and reply.get('success') is True
            emit('subscribed',controls=len(bindings))
            for control,entity in bindings.items():
                async with session.get(config['base_url']+'/api/states/'+entity,headers={'Authorization':'Bearer '+config['token']}) as response:
                    response.raise_for_status();state=await response.json()
                emit('initial',control=control,reported=clean_state(state))
            deadline=time.monotonic()+duration;count=0
            while time.monotonic()<deadline and count<2400:
                try:message=await asyncio.wait_for(ws.receive_json(),min(30,deadline-time.monotonic()))
                except asyncio.TimeoutError:
                    emit('heartbeat');continue
                if message.get('type')!='event':continue
                trigger=message.get('event',{}).get('variables',{}).get('trigger',{})
                entity=trigger.get('entity_id')
                if entity not in reverse:continue
                emit('state_event',control=reverse[entity],before=clean_state(trigger.get('from_state')),after=clean_state(trigger.get('to_state')));count+=1
            emit('complete',events=count)
