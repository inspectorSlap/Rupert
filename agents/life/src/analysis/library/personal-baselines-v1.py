import statistics as st
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

CLEAN_START = "__CLEAN_START__"
MAX_DAYS = 90
MIN_N = 10
METRICS = [
    ("sleep", "sleepScore", "sleep score", ""), ("sleep", "totalDurationMinutes", "total sleep", "min"),
    ("sleep", "deepMinutes", "deep sleep", "min"), ("sleep", "remMinutes", "REM", "min"),
    ("sleep", "efficiencyPct", "sleep efficiency", "%"), ("sleep", "tossTurns", "restlessness", ""),
    ("hrv", "nightlyHrvMs", "nightly HRV", "ms"), ("heart-rate", "restingHeartRate", "resting HR", "bpm"),
    ("steps", "steps", "daily steps", "steps"), ("body", "weight_lb", "weight", "lb"), ("body", "body_fat", "body fat", "%"),
]

def pct(xs, p):
    xs = sorted(xs); k = (len(xs) - 1) * p; f = int(k); c = min(f + 1, len(xs) - 1)
    return xs[f] + (xs[c] - xs[f]) * (k - f)

def run(inputs, ctx):
    now = datetime.now(ZoneInfo("__ZONE__")).date()
    today = now.isoformat()
    start = max(CLEAN_START, (now - timedelta(days=MAX_DAYS)).isoformat())
    out, thin = {}, []
    for sig, field, label, unit in METRICS:
        rows = [r for r in inputs.get(sig, []) if start <= str(r.get("date", "")) < today]
        xs = [float(r[field]) for r in rows if isinstance(r.get(field), (int, float))]
        if len(xs) < MIN_N:
            thin.append(label); out[field] = {"label": label, "unit": unit, "n": len(xs), "status": "insufficient"}; continue
        med = st.median(xs); mad = st.median([abs(x - med) for x in xs])
        out[field] = {"label": label, "unit": unit, "n": len(xs), "median": round(med, 1), "mad": round(mad, 1),
                      "p10": round(pct(xs, .1), 1), "p90": round(pct(xs, .9), 1), "status": "ok"}
    ok = [v for v in out.values() if v["status"] == "ok"]
    summary = (f"Baselines over {start}→yesterday: " + "; ".join(f"{v['label']} median {v['median']}{(' ' + v['unit']) if v['unit'] else ''} (p10–p90 {v['p10']}–{v['p90']}, n={v['n']})" for v in ok[:6])
               + (f". Too little data yet for: {', '.join(thin)}." if thin else "."))
    return {"summary": summary, "findings": [], "window": {"from": start, "to": today}, "metrics": out, "n": max([v["n"] for v in out.values()] or [0])}
