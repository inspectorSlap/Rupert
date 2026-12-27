"""comms: the family's messages on this gateway's tablets (comms-v1).

The messages service on the Pi (comms/, rupert-comms) holds the threads and whatever carries them;
this is its named client (gateway/comms_client.py) and only passes on what a tablet may see. Which
service carries a thread is not known here. Built from the room description (room.json: "comms":
{"client": ...}) or from --comms CLIENT; absent, the gateway is exactly what it was.

The service being away is said once (`online` false): a message written then is answered
comms_refused, `offline`, and stays with the tablet. Nothing is kept here to be sent later.
"""
import asyncio,base64,json
import protocol_validators as pv
from capabilities import Capability,register

SOCKET='/run/rupert-comms/comms.sock'
PART=pv.CONSTANTS['comms_part_bytes_most']
TEXT=pv.CONSTANTS['comms_text_units_most']
SENDABLE=pv.CONSTANTS['comms_sendable'];KINDS=pv.CONSTANTS['comms_kinds']
FIELDS=('id','thread','from','at','kind','state','text','seconds','reason','seen','seq')

def short(text,most=TEXT):
    """At most so many UTF-16 units, as the tablet counts."""
    if len(text.encode('utf-16-le'))//2<=most:return text
    return text.encode('utf-16-le')[:2*(most-1)].decode('utf-16-le','ignore')+'…'

def message_of(m):
    """One message as this contract says it. What a later service knows and this contract does not
    is shown by its word, never refused."""
    out={k:m[k] for k in FIELDS};out['text']=short(out['text'])
    if out['kind'] not in KINDS:out['text']=out['kind'];out['kind']='other'
    out['seconds']=min(out['seconds'],pv.CONSTANTS['comms_seconds_most'])
    return out

class Upload:
    """The one message a session is sending in parts."""
    def __init__(self,message):
        self.message=message;self.size=message['bytes'];self.data=bytearray();self.part=0
    def take(self,part,data):
        left=self.size-len(self.data)
        if part!=self.part or len(data)!=min(left,PART):raise ValueError('comms part')
        self.data+=data;self.part+=1
        return len(self.data)==self.size

class Session:
    def __init__(self):
        self.upload=None;self.wanted=[];self.sender=None;self.tasks=set()

@register
class Comms(Capability):
    NAME='comms'
    CONTRACTS=('comms-v1',)
    MESSAGES={kind:('comms-v1',kind) for kind in ('comms_page','comms_send','comms_part','comms_again','comms_seen','comms_media_get')}
    def __init__(self,gateway,adapter):
        super().__init__(gateway,adapter)
        self.threads=None           # the last the service said, or None while it is away
        self.me='nobody'
        self.running=set()
    def attached(self):self.adapter.told=self.told
    def detached(self):self.adapter.told=lambda frame:None
    @staticmethod
    def build(description,built,interface):
        part=description.get('comms')
        if part is None:return None
        from comms_client import Client
        return Client(part.get('socket') or SOCKET,part['client'])
    def context(self,ident,context):context['comms']=True
    # ---- what the service says, to every tablet that takes it ---------------------------------------
    def frame(self):
        said=self.threads
        if said is None:return {'v':1,'type':'comms','online':False,'me':self.me,'quiet':False,'threads':[]}
        threads=[{'id':t['id'],'title':t['title'],'people':t['people'],'can':[k for k in t['can'] if k in SENDABLE],
                  'unseen':min(t['unseen'],pv.CONSTANTS['comms_unseen_most'])} for t in said['threads']]
        return {'v':1,'type':'comms','online':True,'me':said['me'],'quiet':said['quiet'],'threads':threads}
    def told(self,frame):
        if frame['told']=='message':out={'v':1,'type':'comms_message','message':message_of(frame['message'])}
        else:
            self.threads=frame if frame['told']=='threads' else None
            if self.threads:self.me=frame['me']
            out=self.frame()
        for ident,writer in list(self.gateway.writers.items()):
            if self.gateway.can(ident,'comms-v1'):self.spawn(self.write(ident,writer,out))
    async def announce(self,ident,writer):
        if self.gateway.can(ident,'comms-v1'):await self.gateway.write(writer,self.frame())
    async def write(self,ident,writer,frame):
        if self.gateway.writers.get(ident) is not writer:return
        try:await self.gateway.write(writer,frame)
        except (ConnectionError,asyncio.TimeoutError,ValueError):writer.close()
    def spawn(self,work,session=None):
        task=asyncio.ensure_future(work);self.running.add(task)
        if session is not None:session.tasks.add(task)
        def done(task):
            self.running.discard(task)
            if session is not None:session.tasks.discard(task)
            if not task.cancelled() and task.exception() is not None:
                print(json.dumps({'event':'comms_task_failed','error':type(task.exception()).__name__}),flush=True)
        task.add_done_callback(done)
    # ---- a tablet's session -------------------------------------------------------------------------
    def session(self):return Session()
    async def handle(self,kind,ident,writer,message,session):
        # The validators have checked the shape and that the session advertised comms-v1; the
        # service checks the thread. No work here waits in the session's read loop.
        if kind=='comms_part':
            upload=session.upload
            if upload is None or upload.message['id']!=message['id']:raise ValueError('comms part')
            if upload.take(message['part'],base64.b64decode(message['data'])):
                session.upload=None
                self.spawn(self.send(ident,writer,upload.message,bytes(upload.data)))
            return
        if kind=='comms_send':
            # A new message while another was on its way here: that one was given up.
            session.upload=Upload(message) if 'bytes' in message else None
            if session.upload is None:self.spawn(self.send(ident,writer,message,b''))
            return
        if kind=='comms_media_get':
            want=(message['id'],message['variant'])
            if want in session.wanted:return
            if len(session.wanted)>=32:raise ValueError('comms media asked too often')
            session.wanted.append(want)
            if session.sender is None or session.sender.done():
                session.sender=asyncio.ensure_future(self.media(ident,writer,session))
            return
        if len(session.tasks)>=16:raise ValueError('comms asked too often')
        self.spawn({'comms_page':self.page,'comms_again':self.again,'comms_seen':self.seen}[kind](ident,writer,message),session)
    async def send(self,ident,writer,message,data):
        # Finished even when the tablet has gone: it was taken, and its state waits in the thread.
        answer,_=await self.adapter.ask('send',data,thread=message['thread'],id=message['id'],kind=message['kind'],text=message.get('text',''))
        if answer is None or not answer['ok']:
            await self.write(ident,writer,{'v':1,'type':'comms_refused','id':message['id'],'reason':'offline' if answer is None else 'refused'})
        else:await self.write(ident,writer,{'v':1,'type':'comms_message','message':message_of(answer['message'])})
    async def page(self,ident,writer,message):
        answer,_=await self.adapter.ask('page',thread=message['thread'],**({'before':message['before']} if 'before' in message else {}))
        if answer is None or not answer['ok']:return
        await self.write(ident,writer,{'v':1,'type':'comms_messages','thread':message['thread'],'messages':[message_of(m) for m in answer['messages']],'more':answer['more']})
    async def again(self,ident,writer,message):
        answer,_=await self.adapter.ask('again',id=message['id'])
        if answer is None or not answer['ok']:
            await self.write(ident,writer,{'v':1,'type':'comms_refused','id':message['id'],'reason':'offline' if answer is None else 'refused'})
    async def seen(self,ident,writer,message):
        await self.adapter.ask('seen',thread=message['thread'],id=message['id'])
    async def media(self,ident,writer,session):
        """What one session asked for, one after the other, each in its parts."""
        while session.wanted:
            mid,variant=session.wanted[0]
            answer,data=await self.adapter.ask('media',id=mid,variant=variant)
            if answer is None or not answer['ok']:data=b''
            parts=-(-len(data)//PART)
            for part in range(max(parts,1)):
                if self.gateway.writers.get(ident) is not writer:return
                await self.write(ident,writer,{'v':1,'type':'comms_media','id':mid,'variant':variant,'part':part,'parts':parts,'data':base64.b64encode(data[part*PART:(part+1)*PART]).decode()})
            session.wanted.pop(0)
    def ended(self,ident,writer,session):
        if session is None:return
        if session.sender is not None:session.sender.cancel()
        for task in list(session.tasks):task.cancel()
    # ---- the gateway's life ---------------------------------------------------------------------------
    def tasks(self):return [self.adapter.run()]
    async def close(self):
        for task in list(self.running):task.cancel()
        await asyncio.gather(*list(self.running),return_exceptions=True)
