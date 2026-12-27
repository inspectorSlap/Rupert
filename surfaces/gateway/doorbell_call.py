"""Doorbell call (doorbell-call-v1): listen to and watch the front door from a tablet. No talk.

Google's API refuses audio sent to the doorbell ("Offer audio must be recvonly", 2026-12-09), so
the call is receive-only: picture and sound from the door, nothing back. See
protocol/doorbell-call-v1.md.

Two halves in one file:

- The gateway's side (`DoorbellCalls`, standard library only). A tablet asks for a call; the
  gateway starts one worker process for it, reads what the worker produces and sends it on to
  that tablet's TLS session as JSON lines. One call at a time across the gateway; at most 5
  minutes; it ends on the tablet's hang-up, the tablet's session ending, a failure at Home
  Assistant or Google, or the stream ending. Nothing is ever started again on its own.
- The worker (`python3 doorbell_call.py --worker`, settings on stdin). It opens ONE receive-only
  WebRTC session with Home Assistant (`camera/webrtc/offer` on its WebSocket API, the doorbell's
  private token) for the configured camera with aiortc, decodes the picture (software H.264),
  scales it to 400 px wide and encodes a JPEG at most 8 times a second, and decodes the sound
  (Opus, with PyAV: aiortc's own Opus decoder asserts on the doorbell's 60 ms frames) to 16 kHz
  16-bit mono PCM. If setup fails it tries once more, never a third time; once live it never
  reconnects. aiortc is imported only by the worker, so the gateway and its tests never need it.

A worker is its own process so that decoding never holds the gateway's event loop (or its GIL),
its memory is returned when the call ends, and a crash in the media stack ends only the call.
"""
import asyncio,base64,collections,datetime,json,os,re,signal,struct,sys,time
from pathlib import Path

CALL='[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'   # a call id, chosen by the tablet (a UUID)
CAMERA=r'camera\.[a-z0-9_]{1,128}'                 # the doorbell's camera entity in Home Assistant
LIMIT_SECONDS=300.0       # a call ends after 5 minutes, to spare the doorbell's battery
SETUP_SECONDS=75.0        # from the tablet's request to the first sound or picture, both attempts included
ANSWER_SECONDS=15.0       # Google's answer to the offer: 0.7 s measured
# The first sound or picture after the answer. The battery doorbell wakes for a live view:
# measured on the Pi 2026-12-09 (five sessions), Google answered in 0.7 to 0.9 s and connected at
# once; the door's first sound came 3 to 15 s after the answer.
PICTURE_SECONDS=40.0
STALL_SECONDS=10.0        # live, and nothing from the door for this long: the stream has ended
STOP_SECONDS=3.0          # a worker asked to stop has this long before it is killed
WINDOW_SECONDS=180        # a call may start this long after a ring or a person at the door (--doorbell-call-window)
WINDOW_MOST=3600
FPS=8                     # pictures a second, at most
WIDTH=400                 # picture width; the height keeps the camera's proportions
QUANTIZER=8               # JPEG quantizer (2 best .. 31 worst); about quality 60
# One picture is at most this many JPEG bytes, so its frame (base64, 4/3 of it, and its fields)
# stays inside the 65,536-byte line every frame keeps to. A larger one is not sent.
JPEG_MOST=46*1024
AUDIO_CHUNK=3200          # 100 ms of 16 kHz 16-bit mono
RECORD_MOST=64*1024       # one record from the worker
# The tablet's session may hold this much not yet sent before pictures are skipped, and this much
# before sound is too: a slow link loses frames, it never builds up delay.
VIDEO_BACKLOG=96*1024
AUDIO_BACKLOG=192*1024
FAILED=('busy','unavailable','refused','timeout','error')
ENDED=('hangup','limit','stream','gateway')

def trace(stage,**fields):
    """Content-free: no token, entity, address, SDP or picture; only words and numbers."""
    record={'event':'doorbell_call_trace','stage':stage,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds')}
    record.update({k:v for k,v in fields.items() if v is None or type(v) in (bool,int,float,str)})
    try:print(json.dumps(record,separators=(',',':')),flush=True)
    except OSError:pass

def take_camera(config):
    """The optional `camera` of the private doorbell configuration, removed from it so that the
    rest is exactly what doorbell.py reads. None when it is absent: the gateway then offers no
    call. Anything else stops the gateway at start, without repeating the value."""
    if not isinstance(config,dict) or 'camera' not in config:return None
    camera=config.pop('camera')
    if not isinstance(camera,str) or not re.fullmatch(CAMERA,camera):
        raise ValueError('doorbell: camera is camera.<entity>, the doorbell\'s camera in Home Assistant')
    return camera

# ---- records from the worker: one kind byte, a 4-byte length, the payload -----------------------
STATE,VIDEO,AUDIO,METRICS=b'S',b'V',b'A',b'M'
def record(kind,payload):return kind+struct.pack('>I',len(payload))+payload
async def read_record(reader):
    head=await reader.readexactly(5)
    kind,n=head[:1],struct.unpack('>I',head[1:])[0]
    if kind not in (STATE,VIDEO,AUDIO,METRICS) or n>RECORD_MOST:raise ValueError('worker record')
    return kind,await reader.readexactly(n)

class Call:
    """One call for one tablet session, from the request to the last frame."""
    def __init__(self,calls,ident,writer,call_id,deliver):
        self.calls,self.ident,self.writer,self.id,self.deliver=calls,ident,writer,call_id,deliver
        self.live=False;self.stopped=asyncio.Event();self.stop_reason=None
        self.video=self.audio=self.skipped=0;self.started=time.monotonic();self.live_at=None;self.task=None
    def stop(self,reason):
        if self.stop_reason is None:self.stop_reason=reason
        self.stopped.set()
    async def state(self,state,reason=''):
        frame={'v':1,'type':'doorbell_call','call':self.id,'state':state,'reason':reason}
        try:await self.deliver(self.writer,frame)
        except Exception:pass          # the session is gone, or going: nothing more for it
    def push(self,frame,backlog):
        """A picture or a chunk of sound, written without waiting. Skipped when the session
        already holds `backlog` bytes not yet sent, so a slow link drops frames, never lags."""
        transport=self.writer.transport
        if self.writer.is_closing() or transport is None:return
        line=json.dumps(frame,separators=(',',':')).encode()+b'\n'
        if len(line)>65536 or transport.get_write_buffer_size()>backlog:self.skipped+=1;return
        self.writer.write(line)
    async def run(self):
        proc=None;outcome=('failed','error')
        try:
            await self.calls.settled()                     # the previous worker has gone
            await self.state('connecting')
            trace('call_requested')
            proc=await asyncio.create_subprocess_exec(*self.calls.command,stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,start_new_session=True,limit=RECORD_MOST+16)
            proc.stdin.write(json.dumps(self.calls.settings()).encode()+b'\n');await proc.stdin.drain();proc.stdin.close()
            pump=asyncio.create_task(self.pump(proc.stdout));stop=asyncio.create_task(self.stopped.wait())
            try:
                done,_=await asyncio.wait({pump,stop},return_when=asyncio.FIRST_COMPLETED)
                if pump in done:
                    try:outcome=pump.result()
                    except Exception:outcome=('ended','stream') if self.live else ('failed','error')
                else:outcome=('ended',self.stop_reason)
            finally:
                for task in (pump,stop):task.cancel()
                await asyncio.gather(pump,stop,return_exceptions=True)
        except asyncio.CancelledError:
            outcome=('ended','gateway');raise
        except Exception:outcome=('failed','error')
        finally:
            if proc is not None:await self.calls.reap(proc)
            if self.stop_reason!='session':await asyncio.shield(self.state(*outcome))
            trace('call_'+outcome[0],reason=outcome[1],live_s=round(time.monotonic()-self.live_at,1) if self.live_at else 0,
                  video=self.video,audio=self.audio,skipped=self.skipped,setup_s=round((self.live_at or time.monotonic())-self.started,1))
    async def pump(self,reader):
        """What the worker produces, until the call ends. (state, reason)."""
        loop=asyncio.get_running_loop();last=loop.time()
        while True:
            now=loop.time()
            if not self.live:deadline,why=self.started-time.monotonic()+now+self.calls.setup,('failed','timeout')
            else:
                deadline,why=self.live_at-time.monotonic()+now+self.calls.limit,('ended','limit')
                if last+self.calls.stall<deadline:deadline,why=last+self.calls.stall,('ended','stream')
            if deadline<=now:return why
            try:kind,payload=await asyncio.wait_for(read_record(reader),deadline-now)
            except asyncio.TimeoutError:return why
            except asyncio.IncompleteReadError:return ('ended','stream') if self.live else ('failed','error')
            if kind==STATE:
                said=json.loads(payload)
                if not isinstance(said,dict):raise ValueError('worker state')
                if said.get('state')=='live' and not self.live:
                    self.live=True;self.live_at=time.monotonic();last=loop.time()
                    trace('call_live',setup_s=round(self.live_at-self.started,1),attempt=said.get('attempt'))
                    await self.state('live')
                elif said.get('state')=='failed':return ('failed',said.get('reason') if said.get('reason') in FAILED else 'error')
                elif said.get('state')=='ended':return ('ended','stream') if self.live else ('failed','error')
                elif said.get('state')=='retry':trace('call_retry',reason=said.get('reason') if said.get('reason') in FAILED else 'error')
            elif kind==METRICS:
                said=json.loads(payload)
                if isinstance(said,dict):trace('call_metrics',**{k:v for k,v in said.items() if isinstance(k,str) and len(k)<=24 and k not in ('stage','event','utc')})
            elif self.live and kind==VIDEO:
                if not payload.startswith(b'\xff\xd8') or len(payload)>JPEG_MOST:continue
                last=loop.time();self.video+=1
                self.push({'v':1,'type':'doorbell_call_video','call':self.id,'seq':self.video,'jpeg':base64.b64encode(payload).decode('ascii')},VIDEO_BACKLOG)
            elif self.live and kind==AUDIO:
                if not payload or len(payload)%2 or len(payload)>4*AUDIO_CHUNK:continue
                last=loop.time();self.audio+=1
                self.push({'v':1,'type':'doorbell_call_audio','call':self.id,'seq':self.audio,'pcm':base64.b64encode(payload).decode('ascii')},AUDIO_BACKLOG)

def call_window(value):
    """--doorbell-call-window: whole seconds, 0 (no call is ever started) to WINDOW_MOST."""
    if type(value) is not int or not 0<=value<=WINDOW_MOST:raise ValueError('--doorbell-call-window is 0 to %d seconds'%WINDOW_MOST)
    return value

class DoorbellCalls:
    """The gateway's calls: one at a time, for the tablets the doorbell allows, and only for
    `window` seconds after the gateway told the tablets of a ring or a person at the door: a tablet credential alone never opens the door's camera and microphone."""
    def __init__(self,base,token,camera,devices,command=None,window=WINDOW_SECONDS):
        self.base,self.token,self.camera,self.devices=base,token,camera,frozenset(devices)
        self.command=command or [sys.executable,'-u',str(Path(__file__).resolve()),'--worker']
        self.limit,self.setup,self.stall,self.stop_wait=LIMIT_SECONDS,SETUP_SECONDS,STALL_SECONDS,STOP_SECONDS
        self.window=call_window(window)
        self.door_at=None          # when the last new ring or person was told to the tablets, monotonic
        self.door_ids=collections.OrderedDict()     # the last few events told, so a later telling of one (its clip) opens nothing
        self.current=None          # the Call in progress, or None
        self.workers=set()         # worker processes not yet reaped
    def door_event(self,event_id):
        """A ring or a person seen, as the gateway tells the tablets of it. The first telling of
        each event opens the window; the same event told again (when its clip arrives) does not
        move it."""
        if event_id in self.door_ids:return
        self.door_ids[event_id]=None
        while len(self.door_ids)>16:self.door_ids.popitem(last=False)
        self.door_at=time.monotonic()
    def door_open(self):
        """May a call start now: a ring or a person at the door within the window."""
        return self.window>0 and self.door_at is not None and time.monotonic()-self.door_at<=self.window
    @property
    def answerable(self):return self.camera is not None
    def settings(self):
        return {'base_url':self.base,'token':self.token,'camera':self.camera,'fps':FPS,'width':WIDTH,'quantizer':QUANTIZER,
                'jpeg_most':JPEG_MOST,'limit_s':self.limit+10,'stall_s':self.stall,
                'setup_s':self.setup-3,'answer_s':ANSWER_SECONDS,'picture_s':PICTURE_SECONDS}
    async def settled(self):
        """Until no worker of an earlier call is still stopping (each is killed within STOP_SECONDS)."""
        while self.workers:await asyncio.sleep(.05)
    async def reap(self,proc):
        self.workers.add(proc)
        try:
            if proc.returncode is None:
                try:proc.send_signal(signal.SIGTERM)
                except ProcessLookupError:pass
                try:await asyncio.wait_for(asyncio.shield(proc.wait()),self.stop_wait)
                except asyncio.TimeoutError:
                    try:os.killpg(proc.pid,signal.SIGKILL)
                    except (ProcessLookupError,PermissionError):proc.kill()
                    await proc.wait()
        finally:self.workers.discard(proc)
    async def start(self,ident,writer,call_id,deliver):
        """A tablet's request. Refused at once (`failed`) while another call is in progress
        (`busy`), when no camera is configured (`unavailable`) or when no ring and no person at the
        door was told to the tablets within the window (`refused`); otherwise the call runs in its
        own task."""
        if self.current is not None:
            trace('call_refused',reason='busy')
            await deliver(writer,{'v':1,'type':'doorbell_call','call':call_id,'state':'failed','reason':'busy'});return
        if not self.answerable:
            await deliver(writer,{'v':1,'type':'doorbell_call','call':call_id,'state':'failed','reason':'unavailable'});return
        if not self.door_open():
            # No ring and no one seen at the door lately: the gateway does not ask Google at all.
            trace('call_refused',reason='no-recent-ring')
            await deliver(writer,{'v':1,'type':'doorbell_call','call':call_id,'state':'failed','reason':'refused'});return
        call=Call(self,ident,writer,call_id,deliver);self.current=call
        call.task=asyncio.create_task(self.follow(call))
    async def follow(self,call):
        try:await call.run()
        finally:
            if self.current is call:self.current=None
    def owns(self,ident,writer):
        c=self.current
        return c is not None and c.ident==ident and c.writer is writer
    def end(self,ident,writer,call_id):
        """The tablet hung up. An id that is not this session's call in progress changes nothing:
        the call may have ended at the gateway a moment before."""
        if self.owns(ident,writer) and self.current.id==call_id:self.current.stop('hangup')
    def drop(self,ident,writer):
        """The tablet's session ended: its call ends with it, with nothing more sent."""
        if self.owns(ident,writer):self.current.stop('session')
    async def close(self):
        c=self.current
        if c is not None:
            c.stop('gateway')
            await asyncio.gather(c.task,return_exceptions=True)

# ==== the worker ================================================================================
# Everything below runs only in the worker process. It imports aiortc and PyAV when it starts.

def mend(sdp):
    """Google's answer writes candidates without the component field ("a=candidate:<foundation>
    udp <priority> ..."); aiortc needs it. Every Nest candidate is RTP component 1."""
    out=[]
    for line in sdp.splitlines():
        if line.startswith('a=candidate:'):
            bits=line[12:].split()
            if len(bits)>1 and not bits[1].isdigit():line='a=candidate:'+bits[0]+' 1 '+' '.join(bits[1:])
        out.append(line)
    return '\r\n'.join(out)+'\r\n'

def video_of(sdp):
    """From Google's answer: a short content-free description of its video section (payload
    types and codec names, how many SSRCs, whether one is a retransmission pair) and the video's
    own SSRC (the first of an FID pair, else the first listed), or None."""
    section=[];inside=False
    for line in sdp.splitlines():
        if line.startswith('m='):inside=line.startswith('m=video')
        elif inside:section.append(line)
    names=['%s:%s'%(l[9:].split()[0],l.split()[1].split('/')[0]) for l in section if l.startswith('a=rtpmap:') and len(l.split())>1]
    ssrcs=[];fid=None
    for l in section:
        if l.startswith('a=ssrc-group:FID ') and len(l.split())>=3 and l.split()[1].isdigit():fid=int(l.split()[1])
        elif l.startswith('a=ssrc:') and l[7:].split()[0].isdigit() and int(l[7:].split()[0]) not in ssrcs:ssrcs.append(int(l[7:].split()[0]))
    return ' '.join(names+['ssrc:%d'%len(ssrcs),'fid:%d'%(fid is not None)]),(fid if fid is not None else ssrcs[0] if ssrcs else None)

TRANSPORT_CC='http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01'
def transport_feedback(sender,media,base,count,arrivals,feedback_count):
    """One RTCP transport-wide congestion control feedback (RTPFB, FMT 15; draft-holmer-rmcat-
    transport-wide-cc-extensions-01 section 3.1): for the `count` transport sequence numbers from
    `base` (16-bit, wrapping), which arrived and when. `arrivals` maps an offset 0..count-1 to an
    arrival time in milliseconds; an offset not in it was not received. At least one must be.
    Two-bit status vector chunks (7 packets each); deltas in 250 microsecond units, one byte when
    0..255, else two signed; padded to 32 bits as RFC 3550 says (P bit, last byte the count)."""
    if not 1<=count<=0xffff or not arrivals:raise ValueError('feedback')
    first=min(arrivals);reference=int(arrivals[first]//64)
    previous=reference*64.0;symbols=[];deltas=bytearray()
    for n in range(count):
        if n not in arrivals:symbols.append(0);continue
        delta=int(round((arrivals[n]-previous)*4));previous=arrivals[n]
        if 0<=delta<=255:symbols.append(1);deltas.append(delta)
        else:
            delta=max(-32768,min(32767,delta));symbols.append(2);deltas+=struct.pack('>h',delta)
    chunks=bytearray()
    for k in range(0,len(symbols),7):
        part=symbols[k:k+7]+[0]*(7-len(symbols[k:k+7]))
        value=0xC000
        for i,symbol in enumerate(part):value|=symbol<<(12-2*i)
        chunks+=struct.pack('>H',value)
    body=struct.pack('>IIHH',sender,media,base&0xffff,count)+struct.pack('>I',((reference&0xffffff)<<8)|(feedback_count&0xff))+chunks+deltas
    pad=(-(4+len(body)))%4
    if pad:body+=bytes(pad-1)+bytes([pad])
    words=(4+len(body))//4-1
    return bytes([0x80|(0x20 if pad else 0)|15,205])+struct.pack('>H',words)+body

class Feedback:
    """What arrived, by transport sequence number, until it is reported. Every packet that
    carries the transport-wide sequence number is noted with its arrival time; every 100 ms the
    new ones since the last report (and those missing between them) are reported once."""
    def __init__(self):self.arrived={};self.last=None;self.next=None;self.count=0
    def note(self,sequence,arrival_ms):
        if sequence is None:return
        if self.last is None:unwrapped=sequence
        else:
            unwrapped=self.last+((sequence-self.last)&0xffff)
            if unwrapped-self.last>=0x8000:unwrapped-=0x10000           # an older one, arriving late
        if self.next is not None and unwrapped<self.next:return        # already reported as missing
        self.last=unwrapped if self.last is None else max(self.last,unwrapped)
        if self.next is None:self.next=unwrapped
        self.arrived[unwrapped]=float(arrival_ms)
        if len(self.arrived)>4096:self.arrived.pop(min(self.arrived))
    def packet(self,sender,media):
        """The next feedback, or None when nothing new arrived."""
        if not self.arrived:return None
        end=max(self.arrived)
        if end-self.next>=4000:self.next=end-3999                     # long gap: report only the newest
        base=self.next;count=end-base+1
        arrivals={k-base:v for k,v in self.arrived.items() if k>=base}
        self.arrived.clear();self.next=end+1
        if not arrivals:return None
        data=transport_feedback(sender,media,base,count,arrivals,self.count);self.count+=1
        return data

class Media:
    """One produced item: a JPEG or a piece of PCM, through aiortc's queue to the track."""
    __slots__=('kind','data')
    def __init__(self,kind,data):self.kind,self.data=kind,data

class Counters:
    def __init__(self):
        self.decoded=self.jpegs=self.jpeg_bytes=self.errors=self.audio_ms=self.oversize=0
        self.decode_s=self.encode_s=0.0;self.lag=[];self.size=None;self.decoder=''
        # Diagnostics, all numbers: RTP packets per payload type, payloads aiortc could not
        # unpack, pictures the jitter buffer completed, picture-loss requests, and setup times.
        self.packets={};self.unpack_errors=0;self.assembled=0;self.pli=0;self.times={};self.codecs=[]
        self.video_section='';self.video_ssrc=None;self.pli_sent=self.remb_sent=self.ask_errors=0;self.last_picture=0.0;self.profile='';self.tcc_seen=self.tcc_sent=0

class Pictures:
    """aiortc's decoder interface for H.264 (or VP8): decode every frame (a later frame needs the
    earlier ones), but scale and encode a JPEG at most `fps` times a second. Runs on aiortc's
    decoder thread; PyAV releases the GIL while it decodes.

    Software H.264, not the Pi's hardware decoder (h264_v4l2m2m), measured on the Pi 2026-12-09:
    the hardware decoder gave its first picture only after 22 frames (1.5 s at 15 fps), reading
    its uncached buffers cost 250 ms a picture to scale, and with smaller buffer counts it hung.
    Software decoding with slice threads (frame threads hold back a frame each: 280 ms) cost 8 to
    21 ms a 960x1280 frame and adds no delay. Scaling uses
    swscale's area filter, the fastest of those measured (9.5 ms) and the right one to shrink."""
    def __init__(self,settings,counters,codec='h264'):
        import av,fractions
        self.av=av;self.c=counters;self.fractions=fractions
        self.width=settings['width'];self.gap=1.0/settings['fps'];self.q=str(settings['quantizer']);self.most=settings['jpeg_most']
        self.decoder=av.CodecContext.create(codec,'r')
        if codec=='h264':self.decoder.thread_type='SLICE'      # frame threads would hold back a frame each
        counters.decoder=codec
        self.encoder=None;self.size=None;self.next=0.0;self.arrived={}
    def encode(self,frame):
        av=self.av
        if self.size is None or self.size[0]!=frame.width or self.size[1]!=frame.height:
            h=max(2,round(frame.height*self.width/frame.width/2)*2)
            self.size=(frame.width,frame.height);self.out=(self.width,h);self.c.size='%dx%d'%self.size
            self.encoder=av.CodecContext.create('mjpeg','w')
            self.encoder.width,self.encoder.height,self.encoder.pix_fmt=self.width,h,'yuvj420p'
            self.encoder.time_base=self.fractions.Fraction(1,30)
            self.encoder.options={'qmin':self.q,'qmax':self.q}
        small=frame.reformat(width=self.out[0],height=self.out[1],format='yuvj420p',interpolation='AREA')
        data=b''.join(bytes(p) for p in self.encoder.encode(small))
        if len(data)>self.most:
            # Too large for one frame: this one is skipped, and the next are coarser.
            self.c.oversize+=1;self.q=str(min(31,int(self.q)+2));self.encoder=None;self.size=None;return None
        return data
    def decode(self,encoded):
        av=self.av;t=time.monotonic()
        packet=av.Packet(encoded.data);packet.pts=encoded.timestamp
        self.arrived[encoded.timestamp]=t
        if len(self.arrived)>64:self.arrived.pop(next(iter(self.arrived)))
        try:frames=self.decoder.decode(packet)
        except av.FFmpegError:
            self.c.errors+=1;return []
        self.c.decode_s+=time.monotonic()-t
        out=[]
        for frame in frames:
            self.c.decoded+=1
            now=time.monotonic()
            if now<self.next:continue
            self.next=max(self.next+self.gap,now-self.gap)        # an even 8 a second, not bursts
            t=time.monotonic();data=self.encode(frame);self.c.encode_s+=time.monotonic()-t
            if data is None:continue
            self.c.jpegs+=1;self.c.jpeg_bytes+=len(data)
            begun=self.arrived.get(frame.pts)
            if begun is not None:self.c.lag.append(time.monotonic()-begun);self.c.lag=self.c.lag[-64:]
            out.append(Media(VIDEO,data))
        return out

class Sound:
    """aiortc's decoder interface for Opus, with PyAV's decoder (aiortc's asserts on 60 ms frames):
    16 kHz 16-bit mono PCM."""
    def __init__(self,counters):
        import av
        self.av=av;self.c=counters
        self.decoder=av.CodecContext.create('libopus','r')
        self.decoder.sample_rate=48000
        self.resampler=av.AudioResampler(format='s16',layout='mono',rate=16000)
    def decode(self,encoded):
        av=self.av
        try:frames=self.decoder.decode(av.Packet(encoded.data))
        except av.FFmpegError:
            self.c.errors+=1;return []
        pcm=bytearray()
        for frame in frames:
            for out in self.resampler.resample(frame):pcm+=bytes(out.planes[0])[:out.samples*2]
        self.c.audio_ms+=len(pcm)//32
        return [Media(AUDIO,bytes(pcm))] if pcm else []

class Worker:
    def __init__(self,settings,out):
        self.s=settings;self.out=out;self.c=Counters()
        self.started=time.monotonic();self.last_media=None;self.live=False;self.feedback=Feedback()
    def emit(self,kind,payload):
        try:self.out.write(record(kind,payload));self.out.flush()
        except (BrokenPipeError,OSError):raise SystemExit(0)            # the gateway is gone
    def say(self,**state):self.emit(STATE,json.dumps(state).encode())
    def left(self):
        """Seconds left of the setup time, both attempts together."""
        return self.s['setup_s']-(time.monotonic()-self.started)
    def metrics(self):
        import resource
        c=self.c;usage=resource.getrusage(resource.RUSAGE_SELF)
        lag=sorted(c.lag)
        self.emit(METRICS,json.dumps({'source':c.size or '','decoder':c.decoder,'decoded':c.decoded,'jpegs':c.jpegs,
            'jpeg_avg':c.jpeg_bytes//max(1,c.jpegs),'audio_ms':c.audio_ms,'errors':c.errors,'oversize':c.oversize,
            'decode_ms':round(1000*c.decode_s/max(1,c.decoded),1),'encode_ms':round(1000*c.encode_s/max(1,c.jpegs),1),
            'pi_lag_ms':round(1000*lag[len(lag)//2]) if lag else None,'cpu_s':round(usage.ru_utime+usage.ru_stime,1),
            'rss_mb':usage.ru_maxrss//1024,'up_s':round(time.monotonic()-self.started,1),
            'packets':' '.join('%s:%d'%kv for kv in sorted(c.packets.items())),'unpack_errors':c.unpack_errors,'assembled':c.assembled,'pli':c.pli,
            'codecs':' '.join(c.codecs),'video':c.video_section,'pli_sent':c.pli_sent,'remb_sent':c.remb_sent,'ask_errors':c.ask_errors,'tcc_seen':c.tcc_seen,'tcc_sent':c.tcc_sent,'profile':c.profile,'extensions':getattr(c,'extensions',''),**{k+'_s':round(v-self.started,2) for k,v in c.times.items()}}).encode())
    def patch(self):
        """aiortc's receivers decode with these, on aiortc's own decoder thread."""
        import aiortc.rtcrtpreceiver as receiver
        original=receiver.get_decoder
        def get_decoder(codec):
            mime=codec.mimeType.lower()
            if mime=='video/h264':return Pictures(self.s,self.c,'h264')
            if mime=='video/vp8':return Pictures(self.s,self.c,'vp8')
            if mime=='audio/opus':return Sound(self.c)
            return original(codec)
        receiver.get_decoder=get_decoder
        c=self.c
        # Offer H.264 High and Main before aiortc's two Baseline profiles (FFmpeg decodes any of
        # them), and VP8 last. Measured 2026-12-09 with Baseline only: Google answered H.264
        # Baseline and then sent no picture at all, only padding.
        import aiortc.codecs as codecs
        from aiortc.rtcrtpparameters import RTCRtcpFeedback,RTCRtpCodecParameters
        video=[];pt=97
        for name,params in (('video/H264','64001f'),('video/H264','4d001f'),('video/H264','42e01f'),('video/H264','42001f'),('video/VP8',None)):
            p={'level-asymmetry-allowed':'1','packetization-mode':'1','profile-level-id':params} if params else {}
            video+=[RTCRtpCodecParameters(mimeType=name,clockRate=90000,payloadType=pt,parameters=p,
                        rtcpFeedback=[RTCRtcpFeedback(type='nack'),RTCRtcpFeedback(type='nack',parameter='pli'),RTCRtcpFeedback(type='goog-remb'),RTCRtcpFeedback(type='transport-cc')]),
                    RTCRtpCodecParameters(mimeType='video/rtx',clockRate=90000,payloadType=pt+1,parameters={'apt':pt})]
            pt+=2
        codecs.CODECS['video'][:]=video
        # The transport-wide sequence number on every packet, and its feedback (Feedback, sent by
        # ask_picture): the bandwidth estimate a browser or pion gives Google. Google's server
        # sent only padding probes on the video's retransmission stream to aiortc, which reports
        # nothing about them; without an estimate it never sent a picture (measured 2026-12-09).
        from aiortc.rtcrtpparameters import RTCRtpHeaderExtensionParameters
        for kind in ('audio','video'):
            if not any(x.uri==TRANSPORT_CC for x in codecs.HEADER_EXTENSIONS[kind]):
                codecs.HEADER_EXTENSIONS[kind].append(RTCRtpHeaderExtensionParameters(id=5,uri=TRANSPORT_CC))
        feedback=self.feedback
        # A key picture from the doorbell can be more RTP packets than aiortc's video jitter
        # buffer holds (128); it then can never be completed. Video gets 1024.
        class Buffer(receiver.JitterBuffer):
            def __init__(self,capacity,prefetch=0,is_video=False):super().__init__(1024 if is_video else capacity,prefetch,is_video)
            def add(self,packet):
                pli,frame=super().add(packet)
                if self._is_video:c.pli+=bool(pli);c.assembled+=frame is not None
                return pli,frame
        receiver.JitterBuffer=Buffer
        unpack=receiver.depayload
        def depayload(codec,payload):
            try:return unpack(codec,payload)
            except ValueError:
                c.unpack_errors+=1;raise
        receiver.depayload=depayload
        handle=receiver.RTCRtpReceiver._handle_rtp_packet
        async def handle_rtp(receiver_self,packet,arrival_time_ms):
            c.packets[packet.payload_type]=c.packets.get(packet.payload_type,0)+1
            feedback.note(packet.extensions.transport_sequence_number,arrival_time_ms)
            if packet.extensions.transport_sequence_number is not None:c.tcc_seen+=1
            return await handle(receiver_self,packet,arrival_time_ms)
        receiver.RTCRtpReceiver._handle_rtp_packet=handle_rtp
    async def run(self):
        self.patch()
        reporter=asyncio.create_task(self.report())
        try:
            for attempt in (1,2):
                reached,reason=await self.attempt(attempt)
                if reached:
                    self.say(state='ended',reason=reason);return
                # The second attempt only if there is time left for it to reach a picture.
                if attempt==1 and self.left()>=10:
                    self.say(state='retry',reason=reason);await asyncio.sleep(1)
                else:
                    self.say(state='failed',reason=reason);return
        finally:
            reporter.cancel()
            try:self.metrics()
            except SystemExit:pass
    async def report(self):
        while True:
            await asyncio.sleep(5);self.metrics()
    def rtc(self):
        """aiortc's peer connection, session description and candidate parser. The tests give
        their own: aiortc is not needed anywhere but in a real call."""
        from aiortc import RTCPeerConnection,RTCSessionDescription
        from aiortc.sdp import candidate_from_sdp
        return RTCPeerConnection,RTCSessionDescription,candidate_from_sdp
    async def attempt(self,attempt):
        """One WebRTC session. (reached live, reason it ended or failed)."""
        RTCPeerConnection,RTCSessionDescription,candidate_from_sdp=self.rtc()
        from doorbell import Socket
        pc=RTCPeerConnection();ws=None;tasks=[];first=asyncio.get_running_loop().create_future()
        ended=asyncio.get_running_loop().create_future()
        def finish(reason):
            if not ended.done():ended.set_result(reason)
        try:
            # Google's order: audio, video, then a data channel. Audio receive-only: Google refuses any other.
            pc.addTransceiver('audio',direction='recvonly');pc.addTransceiver('video',direction='recvonly')
            pc.createDataChannel('dataSendChannel')
            @pc.on('track')
            def on_track(track):tasks.append(asyncio.ensure_future(self.pull(track,first,finish)))
            @pc.on('connectionstatechange')
            def on_state():
                if pc.connectionState=='connected':self.c.times['connected%d'%attempt]=time.monotonic()
                if pc.connectionState in ('failed','closed'):finish('stream')
            await pc.setLocalDescription(await pc.createOffer())
            self.c.times['offer%d'%attempt]=time.monotonic()
            ws=await Socket.open(self.s['base_url'])
            if (await ws.message(10)).get('type')!='auth_required':return False,'error'
            await ws.send({'type':'auth','access_token':self.s['token']})
            if (await ws.message(10)).get('type')!='auth_ok':return False,'refused'
            await ws.send({'id':1,'type':'camera/webrtc/offer','entity_id':self.s['camera'],'offer':pc.localDescription.sdp})
            answered=asyncio.get_running_loop().create_future()
            tasks.append(asyncio.ensure_future(self.listen(ws,pc,answered,finish,candidate_from_sdp,RTCSessionDescription)))
            try:await asyncio.wait_for(asyncio.shield(answered),min(self.s['answer_s'],self.left()))
            except asyncio.TimeoutError:return False,'timeout'
            if answered.result() is not True:return False,answered.result()
            self.c.times['answer%d'%attempt]=time.monotonic()
            tasks.append(asyncio.ensure_future(self.ask_picture(pc,first)))
            # The first sound or picture, or a failure, within PICTURE_SECONDS of Google's answer.
            done,_=await asyncio.wait({first,ended},timeout=max(0,min(self.s['picture_s'],self.left())),return_when=asyncio.FIRST_COMPLETED)
            if first not in done:return False,(ended.result() if ended in done else 'timeout')
            self.live=True;self.last_media=time.monotonic();self.say(state='live',attempt=attempt);self.c.times['picture%d'%attempt]=self.last_media
            stall=asyncio.ensure_future(self.watch(finish));tasks.append(stall)
            try:return True,await asyncio.wait_for(asyncio.shield(ended),self.s['limit_s'])
            except asyncio.TimeoutError:return True,'limit'
        except asyncio.CancelledError:raise
        except Exception:return (True,'stream') if self.live else (False,'error')
        finally:
            for task in tasks:task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            if ws is not None:ws.close()        # Home Assistant then closes Google's stream
            try:await asyncio.wait_for(pc.close(),3)
            except Exception:pass
    async def ask_picture(self,pc,first):
        """The receiver's feedback for the doorbell's video, as a browser (or pion) sends it and
        aiortc does not: every 100 ms, transport-wide congestion control feedback for what has
        arrived (Feedback); once a second, an estimate of what this link can take (REMB, 2 Mbit/s);
        and, until the first picture or after 2 s without one, a key-picture request (PLI).
        Measured 2026-12-09 without them: Google sent the sound and, on the video's retransmission
        stream, only padding probes; never a picture, in five sessions."""
        try:
            from aiortc.rtp import RTCP_PSFB_APP,RtcpPsfbPacket,pack_remb_fci
            video=[t for t in pc.getTransceivers() if t.kind=='video']
            ssrc=self.c.video_ssrc
            if not video or ssrc is None:self.c.ask_errors+=1;return
            receiver=video[0].receiver
            tick=0
            while True:
                rtcp=getattr(receiver,'_RTCRtpReceiver__rtcp_ssrc',None)
                try:
                    if rtcp is not None:
                        data=self.feedback.packet(rtcp,ssrc)
                        if data is not None:await receiver._send_rtcp(data);self.c.tcc_sent+=1
                    if tick%10==0:
                        # A key picture: until the first, and again after 2 s with none.
                        if not first.done() or time.monotonic()-self.c.last_picture>2:
                            await receiver._send_rtcp_pli(ssrc);self.c.pli_sent+=1
                        if rtcp is not None:
                            await receiver._send_rtcp(RtcpPsfbPacket(fmt=RTCP_PSFB_APP,ssrc=rtcp,media_ssrc=0,fci=pack_remb_fci(2_000_000,[ssrc])));self.c.remb_sent+=1
                except Exception:self.c.ask_errors+=1
                tick+=1
                await asyncio.sleep(.1)
        except asyncio.CancelledError:raise
        except Exception:self.c.ask_errors+=1
    async def listen(self,ws,pc,answered,finish,candidate_from_sdp,description):
        """Home Assistant's messages for the offer: the answer, Google's candidates, an error."""
        try:
            while True:
                m=await ws.message(90,30)
                if m.get('id')!=1:continue
                if m.get('type')=='result':
                    if m.get('success') is not True and not answered.done():answered.set_result('refused')
                    elif m.get('success') is not True:finish('stream')
                    continue
                event=m.get('event') if isinstance(m.get('event'),dict) else {}
                kind=event.get('type')
                if kind=='answer' and not answered.done() and isinstance(event.get('answer'),str):
                    self.c.codecs=sorted({' '.join(l.split()[1:2]) for l in event['answer'].splitlines() if l.startswith('a=rtpmap:')})
                    self.c.video_section,self.c.video_ssrc=video_of(event['answer'])
                    self.c.profile=' '.join(sorted({m.group(1) for m in re.finditer(r'profile-level-id=([0-9a-fA-F]{6})',event['answer'])}))
                    self.c.extensions=' '.join(sorted({l.split()[1].rsplit('/',1)[-1][:40] for l in event['answer'].splitlines() if l.startswith('a=extmap:') and len(l.split())>1}))
                    await pc.setRemoteDescription(description(sdp=mend(event['answer']),type='answer'))
                    answered.set_result(True)
                elif kind=='candidate' and isinstance(event.get('candidate'),dict):
                    text=event['candidate'].get('candidate') or ''
                    if not isinstance(text,str) or not text:continue
                    try:
                        found=candidate_from_sdp(mend('a='+(text if text.startswith('candidate:') else 'candidate:'+text)).strip()[12:])
                        found.sdpMid=event['candidate'].get('sdpMid');found.sdpMLineIndex=event['candidate'].get('sdpMLineIndex')
                        await pc.addIceCandidate(found)
                    except Exception:pass                  # one candidate we cannot use is not the call
                elif kind=='error':
                    if not answered.done():answered.set_result('refused')
                    else:finish('stream')
        except asyncio.CancelledError:raise
        except Exception:
            if not answered.done():answered.set_result('error')
            finish('stream')
    async def pull(self,track,first,finish):
        pcm=bytearray()
        try:
            while True:
                item=await track.recv()
                if not isinstance(item,Media):continue
                self.last_media=time.monotonic()
                # Live from the first sound or picture, whichever comes first: the door is heard
                # even while the picture has not come (or never does).
                if not first.done():first.set_result(True)
                if item.kind==VIDEO:
                    self.c.last_picture=self.last_media
                    if self.live:self.emit(VIDEO,item.data)
                elif self.live:
                    pcm+=item.data
                    while len(pcm)>=AUDIO_CHUNK:self.emit(AUDIO,bytes(pcm[:AUDIO_CHUNK]));del pcm[:AUDIO_CHUNK]
        except asyncio.CancelledError:raise
        except Exception:finish('stream')
    async def watch(self,finish):
        while True:
            await asyncio.sleep(1)
            if time.monotonic()-self.last_media>self.s['stall_s']:finish('stream');return

def worker_main():
    line=sys.stdin.buffer.readline(16384)
    settings=json.loads(line)
    out=sys.stdout.buffer
    sys.stdout=sys.stderr                       # nothing else may write into the record stream
    async def main():
        task=asyncio.current_task()
        loop=asyncio.get_running_loop()
        for sig in (signal.SIGTERM,signal.SIGINT):loop.add_signal_handler(sig,task.cancel)
        try:await Worker(settings,out).run()
        except asyncio.CancelledError:pass
    asyncio.run(main())

if __name__=='__main__' and sys.argv[1:]==['--worker']:
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    worker_main()
