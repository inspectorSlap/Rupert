"""
Code execution engine. Runs user-supplied Python in a subprocess so a crash
or infinite loop cannot kill the FastAPI server process.
"""

import json
import logging
import os
import shutil
import subprocess
import tempfile
import time
import signal
import sys

logger = logging.getLogger(__name__)

# Inline: user sets `result = ...`
INLINE_WRAPPER = """\
import json as _json
import sys as _sys

inputs = _json.loads({inputs_literal})

{user_code}

if 'result' in dir():
    _result = result
else:
    _result = None

print("__SANDBOX_RESULT__:" + _json.dumps(_result, default=str))
"""

# Script: user defines `def run(inputs, ctx): return ...`
SCRIPT_WRAPPER = """\
import json as _json
import sys as _sys

inputs = _json.loads({inputs_literal})

class _Context:
    def __init__(self):
        self._logs = []
    def log(self, msg):
        self._logs.append(str(msg))
        print("[LOG]", msg, flush=True)

ctx = _Context()

{user_code}

if 'run' in dir() and callable(run):
    _result = run(inputs, ctx)
elif 'result' in dir():
    _result = result
else:
    _result = None

print("__SANDBOX_RESULT__:" + _json.dumps(_result, default=str))
"""


def execute(code: str, inputs: dict, mode: str = "inline", timeout_sec: int = 60) -> dict:
    start_ms = int(time.time() * 1000)

    try:
        inputs_json = json.dumps(inputs)
    except (TypeError, ValueError) as e:
        return {"ok": False, "result": None, "durationMs": 0, "logs": [], "error": f"inputs serialization failed: {e}"}

    template = INLINE_WRAPPER if mode == "inline" else SCRIPT_WRAPPER
    # The inputs ride as a JSON STRING parsed in the child — embedding the dict as a Python literal broke
    # on JSON null/true/false (NameError: null), i.e. on every real signal-output row (2026-10-10).
    wrapped = template.replace("{user_code}", code).replace("{inputs_literal}", repr(inputs_json), 1)

    try:
        with tempfile.TemporaryDirectory(dir="/tmp") as work:
            mpl = shutil.copytree("/opt/mpl-cache", os.path.join(work, "mpl"))
            env = {"MPLCONFIGDIR": mpl, "HOME": work, "TMPDIR": work, "OPENBLAS_NUM_THREADS": "1",
                   "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "NUMEXPR_NUM_THREADS": "1",
                   "POLARS_MAX_THREADS": "1", "MPLBACKEND": "Agg",
                   # Parallel options run in this process. Workers cannot start another.
                   "JOBLIB_MULTIPROCESSING": "0"}
            with tempfile.TemporaryFile(dir=work) as out, tempfile.TemporaryFile(dir=work) as err:
                with subprocess.Popen(
                    [sys.executable, "-I", "-B", os.path.join(os.path.dirname(os.path.abspath(__file__)), "isolate.py")],
                    cwd=work, env=env, stdin=subprocess.PIPE, stdout=out, stderr=err,
                    start_new_session=True,
                ) as proc:
                    try:
                        proc.communicate(wrapped.encode(), timeout=timeout_sec)
                    finally:
                        try:
                            os.killpg(proc.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    out.seek(0)
                    err.seek(0)
                    stdout = out.read(32 << 20).decode(errors="replace")
                    stderr = err.read(65536).decode(errors="replace")

        duration_ms = int(time.time() * 1000) - start_ms

        result_val = None
        logs = []
        for line in stdout.splitlines():
            if line.startswith("__SANDBOX_RESULT__:"):
                try:
                    result_val = json.loads(line[19:])
                except (json.JSONDecodeError, ValueError):
                    result_val = line[19:]
            else:
                logs.append(line)

        if stderr:
            logs.extend(stderr.splitlines())

        if proc.returncode != 0:
            return {
                "ok": False,
                "result": None,
                "durationMs": duration_ms,
                "logs": logs,
                "error": f"Process exited with code {proc.returncode}",
            }

        return {"ok": True, "result": result_val, "durationMs": duration_ms, "logs": logs}

    except subprocess.TimeoutExpired:
        duration_ms = timeout_sec * 1000
        logger.warning("execute: timeout after %ds", timeout_sec)
        return {"ok": False, "result": None, "durationMs": duration_ms, "logs": [], "error": f"Timed out after {timeout_sec}s"}

    except Exception as e:
        duration_ms = int(time.time() * 1000) - start_ms
        logger.exception("execute: unexpected error")
        return {"ok": False, "result": None, "durationMs": duration_ms, "logs": [], "error": str(e)}
