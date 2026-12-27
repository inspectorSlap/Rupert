"""Bounded synthetic policy faults, real GPIO actuator; no physical thermal stress."""
from pathlib import Path
from dataclasses import replace,asdict
import json,time
from gpio import EnableLine
from sense import sample,safe_to_enable
from policy import Policy,Sample
root=Path('/var/lib/rupert-charge-policy-fault-trial');line=None;start=time.monotonic();result={'status':'failed'}
try:
 first=sample()
 if not safe_to_enable(first):raise RuntimeError('unsafe physical preflight')
 line=EnableLine(as_is=True)
 if line.get()!=0:raise RuntimeError('expected charger enabled')
 line.close();line=EnableLine(initial=0);p=Policy()
 with (root/'samples.jsonl').open('w') as out:
  for stage,seconds in [('healthy',9),('synthetic_hot',4),('synthetic_warm_hysteresis',4),('healthy_recovery',9),('synthetic_missing_sensor',4),('healthy_after_sensor_loss',9),('synthetic_aicl',3),('healthy_after_aicl',7)]:
   for i in range(seconds):
    s=sample()
    if s['pid']!=first['pid'] or not safe_to_enable(s):raise RuntimeError('physical prerequisites changed')
    r=s['registers'];t=s['monotonic_s']
    proposal=Sample(now=t,sampled_at=t,pack_c=s['pack_candidate_c'],gauge_c=s['gauge_c'],source='dcp',source_generation=1,input_ma=100+50*(r['0xd']&63),profile_valid=True,vbus_ok=True,protection_config_ok=True)
    if stage=='synthetic_hot':proposal=replace(proposal,pack_c=40)
    if stage=='synthetic_warm_hysteresis':proposal=replace(proposal,pack_c=37)
    if stage=='synthetic_missing_sensor':proposal=replace(proposal,pack_c=None)
    if stage=='synthetic_aicl':proposal=replace(proposal,aicl=True)
    decision=p.step(proposal)
    # This diagnostic has no input-limit writer: inhibit instead of pretending
    # a lower ceiling was applied. Never enable above the proposed budget.
    enable=decision.charge_enabled and proposal.input_ma<=decision.input_ceiling_ma
    (root/'armed').touch(mode=0o600);line.set(0 if enable else 1)
    time.sleep(.25);after=sample()
    if not enable and after['registers']['0xa']&1:raise RuntimeError('charge inhibit did not clear CHGON')
    record={'stage':stage,'elapsed_s':round(time.monotonic()-start,3),'physical':after,'injected_pack_c':proposal.pack_c if stage.startswith('synthetic') else None,'injected_aicl':stage=='synthetic_aicl','decision':asdict(decision),'actuator_enabled':enable,'pin':line.get()}
    out.write(json.dumps(record)+'\n');out.flush();time.sleep(.75)
 result={'status':'completed','elapsed_s':round(time.monotonic()-start,3)}
except Exception as e:result={'status':'failed','reason':str(e),'elapsed_s':round(time.monotonic()-start,3)};raise
finally:
 if line is not None:
  try:
   ok=safe_to_enable(sample());line.set(0 if ok else 1);result['charging_reenabled']=ok
   if ok:(root/'armed').unlink(missing_ok=True)
  finally:line.close()
 (root/'result.json').write_text(json.dumps(result))
