"""transport-v1 after hello: what a session takes (capabilities), its health, ping, and the
interface's own controls (protocol/development-transport.md). Every gateway has it."""
import json
import protocol_validators as pv
from capabilities import Capability,register

@register
class Transport(Capability):
    NAME='transport'
    CONTRACTS=('transport-v1',)
    MESSAGES={'capabilities':('transport-v1','capabilities'),'health':('transport-v1','health'),
              'ping':('transport-v1','ping'),'interaction':('transport-v1','interaction')}
    async def handle(self,kind,ident,writer,message,state):
        g=self.gateway
        if kind=='capabilities':
            g.capabilities[ident]=message
            # Each capability tells the session what it has, in the gateway's order.
            for capability in g.capability_list():
                await capability.announce(ident,writer)
            print(json.dumps({'event':'capabilities_received'}),flush=True)
            return
        if kind=='health':
            g.health[ident]={'sample':message,'received_at_monotonic':state['now']}
            print(json.dumps({'event':'health_received'}),flush=True)
            return
        if kind=='ping':
            await g.write(writer,{'v':1,'type':'pong'});return
        # An interaction: a control of another capability (a lamp's on/off, light-actions-v1),
        # or a control of the interface.
        contract,name=self.MESSAGES[kind]
        pv.check(contract,name,message)
        for capability in g.capability_list():
            if capability.claims(message):
                await capability.interaction(ident,writer,message);return
        eid=message['event_id']
        canonical=json.dumps(message,sort_keys=True,separators=(',',':'))
        seen=g.events[ident]
        if eid in seen:
            # The same event again gets the same receipt, even if the interface changed since.
            if seen[eid]!=canonical: raise ValueError('conflicting duplicate')
        else:
            pv.check(contract,name,message,g.context(ident))
            control=next(c for c in g.states[ident]['controls'] if c['id']==message['control'])
            if control['type'] in ('toggle','slider'): control['value']=message['value']
            seen[eid]=canonical
            if len(seen)>1024: seen.popitem(last=False)
            print(json.dumps({'event':'mock_interaction_received'}),flush=True)
        await g.write(writer,{'v':1,'type':'ack','event_id':eid,'outcome':'received','execution':'mock-only'})
