"""Bounded one-room (one to three lights) state/command adapter; all backend work is serialized off-loop."""
import asyncio,concurrent.futures,contextvars,time
from light_trace import trace,context
from light_actions import HomeAssistantLights,LightActions
class Lighting:
    def __init__(self,config,ledger):
        if set(config)!={'base_url','token','bindings','labels','allowed_devices','allow_local_http'}:raise ValueError('lighting config fields')
        if type(config['allow_local_http']) is not bool:raise ValueError('HTTP setting')
        self.adapter=HomeAssistantLights(config['base_url'],config['token'],config['bindings'],config['allow_local_http'])
        self.labels=config['labels']
        if set(self.labels)!=set(self.adapter.bindings) or any(not isinstance(s,str) or not 1<=len(s.encode('utf-16-le'))//2<=80 for s in self.labels.values()):raise ValueError('light labels')
        self.actions=LightActions(ledger,self.adapter,config['allowed_devices'])
        self.last_states={}
        self.pool=concurrent.futures.ThreadPoolExecutor(max_workers=1,thread_name_prefix='light-backend')
    async def call(self,fn,*args):return await asyncio.get_running_loop().run_in_executor(self.pool,contextvars.copy_context().run,fn,*args)
    def read_states(self):
        states=[]
        for control,label in self.labels.items():
            try:value=self.adapter.state(control)
            except Exception:value=None
            if control not in self.last_states or self.last_states[control]!=value:
                trace('state_changed',control=control,observed=value,available=value is not None)
                self.last_states[control]=value
            states.append({'id':control,'label':label,'available':value is not None,'on':value})
        return states
    async def states(self):return await self.call(self.read_states)
    async def execute(self,device,event,control,value):
        token=context.set({'event_id':event,'control':control,'requested':value})
        start=time.monotonic()
        try:
            trace('queued')
            def work():
                trace('worker_started',queue_ms=round((time.monotonic()-start)*1000))
                result=self.actions.handle(device,event,control,value)
                trace('completed',elapsed_ms=round((time.monotonic()-start)*1000),**result)
                return result
            return await self.call(work)
        finally:context.reset(token)
    def close(self):self.pool.shutdown(wait=True);self.actions.close()
