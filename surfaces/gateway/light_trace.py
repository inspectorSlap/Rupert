"""Content-free light diagnostics. No payloads, credentials or exception messages."""
import contextvars,datetime,json,time,urllib.error
context=contextvars.ContextVar('light_trace',default={})
def trace(stage,**fields):
    record={'event':'light_trace','stage':stage,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'mono_ms':round(time.monotonic()*1000)}
    allowed={'event_id','control','requested','observed','execution','error','http_status','queue_ms','elapsed_ms','available','read_id','read_ms','source_updated','source_changed','frame_seq','attempts','reason','rows'}
    record.update({k:v for k,v in {**context.get(),**fields}.items() if k in allowed and (v is None or type(v) in (bool,int,float,str))})
    try:print(json.dumps(record,separators=(',',':')),flush=True)
    except OSError:pass # Logging must never change command delivery.
def failure(exc):
    if isinstance(exc,urllib.error.HTTPError):return {'error':'http','http_status':exc.code}
    if isinstance(exc,TimeoutError):return {'error':'timeout'}
    if isinstance(exc,urllib.error.URLError):return {'error':'connection'}
    return {'error':'backend'}
