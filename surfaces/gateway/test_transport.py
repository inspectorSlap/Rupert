"""Real TLS integration tests. Optional RUPERT_PROBE points at the Qt probe."""
import asyncio, json, os, secrets, ssl, subprocess, tempfile, unittest, uuid
from pathlib import Path
from server import Gateway, valid_interface

class InterfaceLabelTests(unittest.TestCase):
    """Interface title and label lengths count UTF-16 units, as the tablet does (schema finding
    R3): a character outside the basic plane is two."""
    def interface(self,title='Room',label='Hello'):
        return {'version':1,'title':title,'controls':[{'id':'notice','type':'text','label':label}]}
    def test_lengths_count_utf16_units(self):
        emoji='\U0001f4a1'
        for title,label in (('x'*80,'x'*160),(emoji*40,emoji*80),('x'*79+'\u00e9','\u4e2d'*160)):
            valid_interface(self.interface(title,label))
        for title,label in ((emoji*41,'x'),('x'*81,'x'),('x',emoji*81),('x','x'*161),('\ud800','x'),('x','\udfff'),('','x'),('x','')):
            with self.assertRaises(ValueError,msg=(len(title),len(label))):valid_interface(self.interface(title,label))

class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=Path(self.tmp.name)
        self.cert=self.root/'cert.pem'; self.key=self.root/'key.pem'; self.ca=self.root/'ca.pem'
        def openssl(*args):
            subprocess.run(['openssl',*args],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        # Separate trust anchor and server leaf: also valid for Qt SecureTransport on macOS.
        openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',str(self.root/'ca.key'),'-out',str(self.ca),'-days','1','-subj','/CN=Rupert Test CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash')
        openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',str(self.key),'-out',str(self.root/'leaf.csr'),'-subj','/CN=localhost')
        extensions=self.root/'leaf.ext'
        extensions.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\nsubjectAltName=DNS:localhost\n')
        openssl('x509','-req','-in',str(self.root/'leaf.csr'),'-CA',str(self.ca),'-CAkey',str(self.root/'ca.key'),'-CAcreateserial','-out',str(self.cert),'-days','1','-extfile',str(extensions))
        self.token=secrets.token_urlsafe(32)
        interface={'version':1,'title':'TLS test','controls':[{'id':'relax','type':'button','label':'Relax'}]}
        self.gateway=Gateway({'test-tablet':self.token},interface)
        self.context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); self.context.load_cert_chain(self.cert,self.key)
        self.writers=set(); self.tasks=set()
        async def client(reader,writer):
            self.writers.add(writer); self.tasks.add(asyncio.current_task())
            try: await self.gateway.client(reader,writer)
            finally: self.writers.discard(writer); self.tasks.discard(asyncio.current_task())
        self.handler=client
        self.server=await asyncio.start_server(client,'127.0.0.1',0,ssl=self.context,limit=65536,ssl_handshake_timeout=2,ssl_shutdown_timeout=1)
        self.port=self.server.sockets[0].getsockname()[1]
        self.config={'host':'127.0.0.1','port':self.port,'server_name':'localhost','ca_file':str(self.ca),'device_id':'test-tablet','token':self.token}
    async def asyncTearDown(self):
        self.server.close()
        for w in list(self.writers): w.close()
        await self.server.wait_closed()
        if self.tasks: await asyncio.gather(*list(self.tasks),return_exceptions=True)
        self.tmp.cleanup()
    async def connection(self):
        ctx=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',self.port,ssl=ctx,server_hostname='localhost')
        await self.gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        self.assertEqual((await self.gateway.read(reader))['type'],'snapshot')
        return reader,writer
    async def probe(self,ms=1200,mode='send'):
        path=self.root/'client.json'; path.write_text(json.dumps(self.config)); path.chmod(0o600)
        executable=os.environ.get('RUPERT_PROBE')
        if not executable: self.skipTest('Set RUPERT_PROBE for Qt client checks')
        proc=await asyncio.create_subprocess_exec(executable,str(path),str(ms),mode,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        # The probe cannot exit while a name lookup is out, and one with no network takes 5 s to fail.
        out,err=await asyncio.wait_for(proc.communicate(),ms/1000+15)
        self.assertEqual(proc.returncode,0,err.decode())

        events=[json.loads(line) for line in out.splitlines() if line.startswith(b'{')]
        for e in events:
            if e.get('event')=='delivery_unknown' and 'count' in e: self.assertTrue(0 <= e['count'] <= 32)
        return events
    async def test_valid_qt_receipt(self):
        events=await self.probe()
        self.assertEqual(sum(e['event']=='gateway_ack' for e in events),1)
        self.assertEqual(len(self.gateway.events['test-tablet']),1)
        self.assertEqual(self.gateway.capabilities['test-tablet']['actions'],['light-state-v1'])
        sample=self.gateway.health['test-tablet']['sample']
        self.assertGreaterEqual(sample['runtime_uptime_s'],0)
        self.assertTrue(sample['mem_available_kib'] is None or sample['mem_available_kib']>0)
    async def test_wrong_token_rejected(self):
        self.config['token']=secrets.token_urlsafe(32)
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))
        self.assertFalse(self.gateway.events['test-tablet'])
    async def test_hostname_verification(self):
        self.config['server_name']='wrong.example'
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))
    async def test_untrusted_certificate(self):
        other=self.root/'other.pem'
        subprocess.run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',str(self.root/'other.key'),'-out',str(other),'-days','1','-subj','/CN=other'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.config['ca_file']=str(other)
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))
    def remembered(self,host,address='127.0.0.1'):
        path=self.root/'client.json.address';path.write_text(json.dumps({'host':host,'address':address}));return path
    async def test_the_last_proven_address_is_used_when_the_name_gives_none(self):
        # Seen on a tablet: the gateway's name gave no usable address, the gateway was there.
        self.config['host']='gateway.invalid';self.remembered('gateway.invalid')
        events=await self.probe(9000)
        order=[e.get('phase') or e['event'] for e in events if e['event'] in ('connection_phase','connect')]
        self.assertEqual(order[:4],['connecting','offline','connecting','connect'])          # by name first
        self.assertIn('synchronized',order)
        self.assertNotIn('127.0.0.1',json.dumps(events))                                      # never logged
    async def test_an_address_is_remembered_only_from_a_proven_session(self):
        self.config['host']='localhost'
        await self.probe()
        path=self.root/'client.json.address'
        self.assertEqual(json.loads(path.read_text()),{'host':'localhost','address':'127.0.0.1'})
        self.assertEqual(path.stat().st_mode&0o777,0o600)
        path.unlink();self.config['token']=secrets.token_urlsafe(32)
        await self.probe();self.assertFalse(path.exists())
    async def test_a_remembered_address_is_trusted_no_more_than_the_name(self):
        # Another gateway's address is not used; a wrong certificate is refused at the address too.
        self.config['host']='gateway.invalid';self.remembered('other.invalid')
        self.assertFalse(any(e['event'] in ('connect','gateway_snapshot_applied') for e in await self.probe(6000)))
        self.remembered('gateway.invalid');self.config['server_name']='wrong.example'
        events=await self.probe(9000)
        self.assertTrue(any(e['event']=='connect' for e in events))
        self.assertFalse(any(e.get('phase')=='authenticating' or e['event']=='gateway_snapshot_applied' for e in events))
    async def test_duplicate_and_conflict(self):
        r,w=await self.connection()
        event={'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'relax','value':True}
        await self.gateway.write(w,event); first=await self.gateway.read(r)
        await self.gateway.write(w,event); self.assertEqual(await self.gateway.read(r),first)
        self.assertEqual(len(self.gateway.events['test-tablet']),1)
        event['value']=False; await self.gateway.write(w,event)
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
        w.close(); await w.wait_closed()
    async def test_unknown_control_rejected(self):
        r,w=await self.connection()
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'shell','value':True})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
        self.assertFalse(self.gateway.events['test-tablet']); w.close(); await w.wait_closed()
    async def test_reconnect_without_replay(self):
        run=asyncio.create_task(self.probe(4000))
        await asyncio.sleep(.5)
        self.server.close()
        for w in list(self.writers): w.close()
        await self.server.wait_closed()
        await asyncio.sleep(.5)
        self.server=await asyncio.start_server(self.handler,'127.0.0.1',self.port,ssl=self.context,limit=65536,ssl_shutdown_timeout=1)
        events=await run
        self.assertGreaterEqual(sum(e['event']=='gateway_snapshot_applied' for e in events),2,events)
        self.assertEqual(sum(e['event']=='gateway_event_sent' for e in events),1)
        self.assertEqual(len(self.gateway.events['test-tablet']),1)
    async def test_lost_receipt_is_unknown_not_replayed(self):
        original=self.gateway.write
        async def drop_receipt(writer,obj):
            if obj.get('type') != 'ack': await original(writer,obj)
        self.gateway.write=drop_receipt
        events=await self.probe(6500)
        self.assertEqual(sum(e['event']=='gateway_event_sent' for e in events),1)
        self.assertEqual(sum(e['event']=='delivery_unknown' for e in events),1)
        self.assertFalse(any(e['event']=='gateway_ack' for e in events))
        self.assertEqual(len(self.gateway.events['test-tablet']),1)
    async def test_malformed_receipt_is_not_success(self):
        original=self.gateway.write
        async def malformed(writer,obj):
            if obj.get('type') == 'ack': obj={**obj,'event_id':'invalid'}
            await original(writer,obj)
        self.gateway.write=malformed
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_ack' for e in events))
        self.assertTrue(any(e['event']=='retry_scheduled' for e in events))
    async def test_invalid_snapshot_rejected(self):
        original=self.gateway.write
        async def invalid(writer,obj):
            if obj.get('type') == 'snapshot': obj={**obj,'interface':{'version':1,'title':'Invalid','controls':[{'id':'bad','type':'shell','label':'Bad'}]}}
            await original(writer,obj)
        self.gateway.write=invalid
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))
        self.assertFalse(any(e['event']=='gateway_event_sent' for e in events))
    async def test_second_session_does_not_displace_first(self):
        r,w=await self.connection()
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))
        await self.gateway.write(w,{'v':1,'type':'ping'})
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'pong'})
        w.close(); await w.wait_closed()
    async def test_invalid_health_rejected(self):
        r,w=await self.connection()
        await self.gateway.write(w,{'v':1,'type':'health','runtime_uptime_s':1,'pending_events':0,'mem_available_kib':None,'battery_percent':101})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
        self.assertNotIn('test-tablet',self.gateway.health)
        w.close(); await w.wait_closed()
    async def test_privileged_capability_rejected(self):
        r,w=await self.connection()
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['button'],'actions':['shell']})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
        self.assertNotIn('test-tablet',self.gateway.capabilities)
        w.close(); await w.wait_closed()
    async def test_live_snapshot_update(self):
        # probe() skips without RUPERT_PROBE, but here it runs in a background task: skip first.
        if not os.environ.get('RUPERT_PROBE'): self.skipTest('Set RUPERT_PROBE for Qt client checks')
        run=asyncio.create_task(self.probe(1800,mode='observe'))
        for _ in range(40):
            if self.gateway.writers: break
            await asyncio.sleep(.025)
        self.assertTrue(self.gateway.writers)
        await asyncio.sleep(.1)
        interface={'version':1,'title':'Updated','controls':[{'id':'status','type':'text','label':'Live fixture update'}]}
        for w in list(self.gateway.writers.values()):
            await self.gateway.write(w,{'v':1,'type':'snapshot','interface':interface})
        events=await run
        self.assertEqual(sum(e['event']=='gateway_live_snapshot_applied' for e in events),1)
    # ---- transport.connectionPhase, read from the probe's connection_phase diagnostics ----
    @staticmethod
    def phases(events): return [e['phase'] for e in events if e.get('event')=='connection_phase']
    async def test_connection_phase_follows_a_good_session(self):
        phases=self.phases(await self.probe(mode='observe'))
        self.assertEqual(phases,['connecting','authenticating','synchronizing','synchronized'])
    async def test_connection_phase_never_passes_a_refused_credential(self):
        self.config['token']=secrets.token_urlsafe(32)
        phases=self.phases(await self.probe(mode='observe'))
        self.assertEqual(phases[:3],['connecting','authenticating','offline'])
        self.assertNotIn('synchronizing',phases); self.assertNotIn('synchronized',phases)
    async def test_connection_phase_never_authenticates_to_the_wrong_host(self):
        self.config['server_name']='wrong.example'
        phases=self.phases(await self.probe(mode='observe'))
        self.assertEqual(phases[:2],['connecting','offline'])
        self.assertNotIn('authenticating',phases); self.assertNotIn('synchronized',phases)
    async def test_connection_phase_is_offline_between_attempts_and_recovers(self):
        run=asyncio.create_task(self.probe(4000,mode='observe'))
        await asyncio.sleep(.5)
        self.server.close()
        for w in list(self.writers): w.close()
        await self.server.wait_closed()
        await asyncio.sleep(.5)
        self.server=await asyncio.start_server(self.handler,'127.0.0.1',self.port,ssl=self.context,limit=65536,ssl_shutdown_timeout=1)
        phases=self.phases(await run)
        good=['connecting','authenticating','synchronizing','synchronized']
        self.assertEqual(phases[:5],good+['offline'])
        self.assertEqual(phases[-4:],good,phases)
        # Never synchronized straight from offline: every recovery walks the whole handshake.
        for before,after in zip(phases,phases[1:]):
            self.assertNotEqual(before,after)
            if after=='synchronized': self.assertEqual(before,'synchronizing')
            if after=='authenticating': self.assertEqual(before,'connecting')
    async def test_connection_phase_does_not_advance_on_an_invalid_snapshot(self):
        original=self.gateway.write
        async def invalid(writer,obj):
            if obj.get('type') == 'snapshot': obj={**obj,'interface':{'version':1,'title':'Invalid','controls':[{'id':'bad','type':'shell','label':'Bad'}]}}
            await original(writer,obj)
        self.gateway.write=invalid
        phases=self.phases(await self.probe(mode='observe'))
        self.assertEqual(phases[:4],['connecting','authenticating','synchronizing','offline'])
        self.assertNotIn('synchronized',phases)
    async def test_oversized_server_frame(self):
        self.server.close(); await self.server.wait_closed()
        async def bad(r,w):
            try:
                await r.readline(); w.write(b'x'*65537); await w.drain(); await asyncio.sleep(.1)
            finally: w.close(); await w.wait_closed()
        self.server=await asyncio.start_server(bad,'127.0.0.1',self.port,ssl=self.context,ssl_shutdown_timeout=1)
        events=await self.probe()
        self.assertFalse(any(e['event']=='gateway_snapshot_applied' for e in events))

class FakeWriter:
    """Only what admit uses: a peer address, and whether it was closed."""
    def __init__(self,address):self.address=address;self.closed=False
    def get_extra_info(self,name):return (self.address,1234) if name=='peername' else None
    def close(self):self.closed=True

class ConnectionBudgetTests(unittest.TestCase):
    """Connections that never authenticate have their own budget."""
    def test_the_oldest_of_the_busiest_address_makes_room(self):
        import server
        gateway=Gateway({'test-tablet':'t'*43},{'version':1,'title':'x','controls':[{'id':'a','type':'text','label':'a'}]})
        a,b,c,d=FakeWriter('192.0.2.9'),FakeWriter('192.0.2.9'),FakeWriter('192.0.2.5'),FakeWriter('192.0.2.9')
        for w in (a,b,c,d):gateway.admit(w)
        self.assertEqual(len(gateway.pending),server.PENDING_MOST);self.assertFalse(any(w.closed for w in (a,b,c,d)))
        tablet=FakeWriter('192.0.2.7');gateway.admit(tablet)
        self.assertTrue(a.closed);self.assertNotIn(a,gateway.pending);self.assertEqual(len(gateway.pending),server.PENDING_MOST)
        # Holding many connections from one address never pushes out one from another address.
        for _ in range(20):
            gateway.admit(FakeWriter('192.0.2.9'))
            self.assertFalse(tablet.closed);self.assertFalse(c.closed);self.assertLessEqual(len(gateway.pending),server.PENDING_MOST)
        # With every address holding one, the oldest goes.
        g=Gateway({'test-tablet':'t'*43},{'version':1,'title':'x','controls':[{'id':'a','type':'text','label':'a'}]})
        ws=[FakeWriter('198.51.100.%d'%n) for n in range(server.PENDING_MOST+1)]
        for w in ws:g.admit(w)
        self.assertEqual([w.closed for w in ws],[True]+[False]*server.PENDING_MOST)

class ConnectionTests(unittest.IsolatedAsyncioTestCase):
    """Over real TLS: idle connections never keep the tablet out."""
    connection=TransportTests.connection
    asyncSetUp=TransportTests.asyncSetUp
    asyncTearDown=TransportTests.asyncTearDown
    async def idle(self):
        ctx=ssl.create_default_context(cafile=str(self.ca))
        return await asyncio.open_connection('127.0.0.1',self.port,ssl=ctx,server_hostname='localhost')
    async def test_connections_that_never_say_hello_do_not_keep_the_tablet_out(self):
        import server
        held=[await self.idle() for _ in range(3*server.PENDING_MOST)]
        await asyncio.sleep(.1)
        self.assertLessEqual(len(self.gateway.pending),server.PENDING_MOST)
        r,w=await self.connection()                                       # the tablet: hello, then its snapshot
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual(await self.gateway.read(r),{'v':1,'type':'pong'})
        self.assertIn('test-tablet',self.gateway.active)
        # The first idle ones were closed to make room.
        self.assertEqual(await asyncio.wait_for(held[0][0].read(),3),b'')
        w.close()
        for _,iw in held:iw.close()
    async def test_a_connection_has_a_few_seconds_to_say_hello(self):
        import server
        start=asyncio.get_running_loop().time()
        r,w=await self.idle()
        self.assertEqual(await asyncio.wait_for(r.read(),server.AUTH_DEADLINE+3),b'')
        self.assertLess(asyncio.get_running_loop().time()-start,server.AUTH_DEADLINE+2)
        self.assertGreaterEqual(server.AUTH_DEADLINE,1);self.assertLessEqual(server.AUTH_DEADLINE,5)
        w.close()
        for _ in range(50):
            if self.gateway.connections==0:break
            await asyncio.sleep(.05)
        self.assertEqual((self.gateway.connections,self.gateway.pending),(0,{}))
    async def test_authenticated_sessions_have_their_own_limit(self):
        import server
        self.gateway.devices['second-tablet']='s'*43;self.gateway.states['second-tablet']=self.gateway.states['test-tablet'];self.gateway.events['second-tablet']={}
        original=server.SESSIONS_MOST;server.SESSIONS_MOST=1
        try:
            r,w=await self.connection()
            sr,sw=await self.idle()
            await self.gateway.write(sw,{'v':1,'type':'hello','device_id':'second-tablet','token':'s'*43})
            self.assertEqual(await asyncio.wait_for(sr.read(),3),b'')       # refused: the one session is taken
            self.assertEqual(self.gateway.active,{'test-tablet'})
            w.close();sw.close()
        finally:server.SESSIONS_MOST=original

if __name__=='__main__': unittest.main()
