"""The light ledger never fills: at LEDGER_MOST rows the oldest are
deleted, in the same transaction as the next request, down to LEDGER_KEEP, and every light
command keeps working. Shared by the lamps, the lamp group and room lights. In process only."""
import contextlib,io,json,sqlite3,tempfile,unittest,uuid
from pathlib import Path
from unittest.mock import patch
import light_actions
from light_actions import LightActions,record_intent,LEDGER_MOST,LEDGER_KEEP
from lighting import Lighting
from light_groups import LightGroups
from room_lights import RoomLights
import test_light_groups,test_room_lights

def quiet(fn,*args):
    out=io.StringIO()
    with contextlib.redirect_stdout(out):result=fn(*args)
    return result,out.getvalue()
def fill(db,rows):
    """Rows as earlier commands left them, oldest first, in one transaction."""
    db.executemany('INSERT INTO actions VALUES(?,?,?,?)',(('old-tablet',str(uuid.uuid4()),'["x"]','{"execution": "state-confirmed"}') for _ in range(rows)));db.commit()
def count(db):return db.execute('SELECT COUNT(*) FROM actions').fetchone()[0]

class Fake:
    bindings={'lamp_a':'light.test_a'}
    def __init__(self):self.calls=[]
    def execute(self,control,value):self.calls.append((control,value));return {'execution':'state-confirmed','observed':value}

class RecordIntentTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.actions=LightActions(Path(self.tmp.name)/'ledger.db',Fake(),['test-tablet']);self.db=self.actions.db
    def tearDown(self):self.actions.close();self.tmp.cleanup()
    def test_the_limits(self):
        self.assertEqual((LEDGER_MOST,LEDGER_KEEP),(10000,5000))
    def test_new_recorded_and_conflict(self):
        event=str(uuid.uuid4())
        self.assertIsNone(quiet(record_intent,self.db,'test-tablet',event,'["a"]')[0])
        self.assertEqual(quiet(record_intent,self.db,'test-tablet',event,'["a"]')[0],'')       # recorded, no result yet
        with self.assertRaisesRegex(ValueError,'conflicting'):record_intent(self.db,'test-tablet',event,'["b"]')
        self.assertEqual(count(self.db),1)
        self.assertFalse(self.db.in_transaction)
    def test_pruned_at_the_limit_oldest_first_in_the_same_transaction(self):
        with patch.object(light_actions,'LEDGER_MOST',10),patch.object(light_actions,'LEDGER_KEEP',4):
            events=[str(uuid.uuid4()) for _ in range(25)];logs=''
            for n,event in enumerate(events):
                _,out=quiet(record_intent,self.db,'test-tablet',event,json.dumps([n]));logs+=out
                self.assertLessEqual(count(self.db),10)
            kept=[row[0] for row in self.db.execute('SELECT event FROM actions ORDER BY rowid')]
            # 10 rows; the 11th, 18th and 25th leave 4: the 3 newest and the new one.
            self.assertEqual(kept,events[-4:])
            pruned=[json.loads(line) for line in logs.splitlines() if '"ledger_pruned"' in line]
            self.assertEqual([p['rows'] for p in pruned],[7,7,7])
            self.assertTrue(all(set(p)=={'event','stage','utc','mono_ms','rows'} for p in pruned))
            # The newest are still deduplicated; a pruned one is long past any tablet's resend.
            self.assertEqual(quiet(record_intent,self.db,'test-tablet',events[-1],json.dumps([24]))[0],'')
            self.assertIsNone(quiet(record_intent,self.db,'test-tablet',events[0],json.dumps([0]))[0])
    def test_a_refused_request_prunes_nothing(self):
        fill(self.db,LEDGER_MOST)
        event=self.db.execute('SELECT event FROM actions ORDER BY rowid DESC LIMIT 1').fetchone()[0]
        with self.assertRaisesRegex(ValueError,'conflicting'):record_intent(self.db,'old-tablet',event,'["other"]')
        self.assertEqual(count(self.db),LEDGER_MOST);self.assertFalse(self.db.in_transaction)
    def test_a_failed_write_prunes_nothing(self):
        fill(self.db,LEDGER_MOST)
        self.db.execute('CREATE TRIGGER refuse BEFORE INSERT ON actions WHEN NEW.device=\'test-tablet\' BEGIN SELECT RAISE(ABORT,\'disk\'); END');self.db.commit()
        with self.assertRaises(sqlite3.DatabaseError):record_intent(self.db,'test-tablet',str(uuid.uuid4()),'["a"]')
        self.assertEqual(count(self.db),LEDGER_MOST);self.assertFalse(self.db.in_transaction)

class LampLedgerTests(unittest.TestCase):
    """The real limits: a ledger at 10,000 rows takes the next command, which used to be refused
    with the session closed and nothing sent."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'ledger.db';self.backend=Fake()
        self.actions=LightActions(self.path,self.backend,['test-tablet'])
    def tearDown(self):self.actions.close();self.tmp.cleanup()
    def test_the_lamps_at_the_limit(self):
        fill(self.actions.db,LEDGER_MOST-1)
        first=str(uuid.uuid4())
        result,out=quiet(self.actions.handle,'test-tablet',first,'lamp_a',True)
        self.assertEqual(result,{'execution':'state-confirmed','observed':True});self.assertEqual(count(self.actions.db),LEDGER_MOST)
        self.assertNotIn('ledger_pruned',out)
        second=str(uuid.uuid4())
        result,out=quiet(self.actions.handle,'test-tablet',second,'lamp_a',False)
        self.assertEqual(result,{'execution':'state-confirmed','observed':False});self.assertEqual(count(self.actions.db),LEDGER_KEEP)
        self.assertIn('"stage":"ledger_pruned"',out);self.assertIn('"rows":%d'%(LEDGER_MOST-LEDGER_KEEP+1),out)
        self.assertEqual(self.backend.calls,[('lamp_a',True),('lamp_a',False)])
        # Both commands are still known: sent again, nothing is carried out twice.
        quiet(self.actions.handle,'test-tablet',first,'lamp_a',True);quiet(self.actions.handle,'test-tablet',second,'lamp_a',False)
        self.assertEqual(len(self.backend.calls),2)
        # And after a restart.
        self.actions.close();self.actions=LightActions(self.path,self.backend,['test-tablet'])
        quiet(self.actions.handle,'test-tablet',second,'lamp_a',False);self.assertEqual(len(self.backend.calls),2)

class GroupLedgerTests(unittest.TestCase):
    def test_the_lamp_group_at_the_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=test_light_groups.FakeHome();lighting=Lighting(test_light_groups.CONFIG,Path(tmp)/'ledger.db');lighting.adapter.request=home.request
            try:
                groups=LightGroups(lighting,'room');groups.confirmation_seconds=.3
                fill(lighting.actions.db,LEDGER_MOST)
                result,out=quiet(groups.handle,'test-tablet',str(uuid.uuid4()),'level',30)
                self.assertEqual(result,{'execution':'state-confirmed'});self.assertEqual(len(home.calls),1)
                self.assertEqual(count(lighting.actions.db),LEDGER_KEEP);self.assertIn('ledger_pruned',out)
            finally:lighting.close()

class RoomLightsLedgerTests(unittest.TestCase):
    def test_room_lights_at_the_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=test_room_lights.Kitchen();room=RoomLights(test_room_lights.kitchen(),test_room_lights.CONFIG,Path(tmp)/'ledger.db');room.adapter.request=home.request
            room.confirmation_seconds=.5
            try:
                fill(room.actions.db,LEDGER_MOST)
                result,out=quiet(room.handle,'test-tablet',str(uuid.uuid4()),'counter','power',True)
                self.assertEqual(result,{'execution':'state-confirmed'});self.assertEqual(len(home.calls),1)
                self.assertEqual(count(room.actions.db),LEDGER_KEEP);self.assertIn('ledger_pruned',out)
            finally:room.close()

if __name__=='__main__':unittest.main()
