"""Compute-only worker. IAM authenticates the Life invoker before the request arrives."""
import asyncio
import os
import threading

import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from starlette.background import BackgroundTask
from starlette.responses import JSONResponse

from runner import execute
from typing import Literal

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
claimed = threading.Lock()


class Job(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    code: str = Field(min_length=1, max_length=524288)
    inputs: dict = Field(default_factory=dict)
    timeoutSec: int = Field(default=60, ge=1, le=540)
    mode: Literal['inline', 'script'] = 'inline'


def finish():
    # Never reuse an instance, even when the first job failed.
    os._exit(0)


@app.post('/runInline')
async def run(job: Job):
    if not claimed.acquire(blocking=False):
        raise HTTPException(503, 'Instance already used')
    threading.Timer(job.timeoutSec + 10, finish).start()
    try:
        reply = await asyncio.to_thread(execute, job.code, job.inputs, job.mode, job.timeoutSec)
        return JSONResponse(reply, background=BackgroundTask(finish))
    except Exception:
        return JSONResponse({'error':'Execution failed'}, status_code=500, background=BackgroundTask(finish))


if __name__ == '__main__':
    if os.getuid() == 0:
        raise SystemExit('Unprivileged user required')
    uvicorn.run(app, host='0.0.0.0', port=int(os.environ.get('PORT', '8080')), access_log=False)
