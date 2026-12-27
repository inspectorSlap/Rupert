"""rupertlife: the read-only RupertLife status feed (rupert-surface-integration-v1). It takes no
message: about once a minute it replaces every tablet's interface with a fresh snapshot."""
import asyncio,json
from capabilities import Capability,register

@register
class RupertLifeFeed(Capability):
    NAME='rupertlife'
    CONTRACTS=('rupert-surface-integration-v1',)
    @staticmethod
    def build(description,built,interface):
        life=description['rupertlife']
        if life is None:return None,interface
        from rupertlife import RupertLife
        adapter=RupertLife(life['config'],cache_path=life['cache'])
        # The last successful fetch, labelled stale, until the first one of this run.
        return adapter,adapter.cached_interface() or interface
    async def poll(self,interval=60):
        g=self.gateway
        while True:
            interface,ok=await asyncio.to_thread(self.adapter.refresh)
            for ident in g.devices:
                g.states[ident]=json.loads(json.dumps(interface))
                writer=g.writers.get(ident)
                if writer is not None:
                    try: await g.write(writer,{'v':1,'type':'snapshot','interface':interface})
                    except (ConnectionError,asyncio.TimeoutError): writer.close()
            print(json.dumps({'event':'rupertlife_refresh','success':ok}),flush=True)
            await asyncio.sleep(interval)
    def tasks(self):return [self.poll()]
