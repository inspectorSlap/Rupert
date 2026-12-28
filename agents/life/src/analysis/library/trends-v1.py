import statistics as st
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from scipy.stats import theilslopes

CLEAN_START = "__CLEAN_START__"
METRICS = [("hrv", "nightlyHrvMs", "nightly HRV", "ms"), ("heart-rate", "restingHeartRate", "resting HR", "bpm"),
           ("sleep", "sleepScore", "sleep score", ""), ("sleep", "totalDurationMinutes", "total sleep", "min"),
           ("sleep", "deepMinutes", "deep sleep", "min"), ("sleep", "remMinutes", "REM", "min"),
           ("steps", "steps", "daily steps", "steps"), ("body", "weight_lb", "weight", "lb"), ("body", "body_fat", "body fat", "%")]

def series(rows, field, since):
    pts = sorted((str(r["date"]), float(r[field])) for r in rows if isinstance(r.get(field), (int, float)) and str(r.get("date", "")) >= since)
    return pts

def run(inputs, ctx):
    today = datetime.now(ZoneInfo("__ZONE__")).date()
    findings, table = [], {}
    for sig, field, label, unit in METRICS:
        rows = inputs.get(sig, [])
        entry = {"label": label, "unit": unit}
        for days in (30, 90):
            since = max(CLEAN_START, (today - timedelta(days=days)).isoformat())
            pts = series(rows, field, since)
            if len(pts) < 10: entry[f"d{days}"] = {"n": len(pts), "status": "insufficient"}; continue
            x = [(date.fromisoformat(d) - today).days for d, _ in pts]; y = [v for _, v in pts]
            slope, _, lo, hi = theilslopes(y, x, alpha=0.995)
            sig_ = lo > 0 or hi < 0
            entry[f"d{days}"] = {"n": len(pts), "perWeek": round(slope * 7, 2), "ci": [round(lo * 7, 2), round(hi * 7, 2)], "significant": bool(sig_)}
            if sig_ and days == 30:
                findings.append({"text": f"{label} is trending {'up' if slope > 0 else 'down'} ~{abs(round(slope * 7, 1))}{(' ' + unit) if unit else ''}/week over the last 30 days (n={len(pts)}).",
                                 "strength": "moderate", "metric": field})
        pts = series(rows, field, CLEAN_START)
        cut = (today - timedelta(days=14)).isoformat()
        recent = [v for d, v in pts if d >= cut]; prior = [v for d, v in pts if d < cut]
        if len(recent) >= 10 and len(prior) >= 10:
            med_p = st.median(prior); sigma = 1.4826 * st.median([abs(v - med_p) for v in prior])
            shift = st.median(recent) - med_p
            entry["regime"] = {"recentMedian": round(st.median(recent), 1), "priorMedian": round(med_p, 1), "shiftSigma": round(shift / sigma, 2) if sigma else None}
            if sigma and abs(shift) > 1.5 * sigma:
                findings.append({"text": f"{label}: the last 14 days run {'above' if shift > 0 else 'below'} the earlier baseline ({round(st.median(recent), 1)} vs {round(med_p, 1)}{(' ' + unit) if unit else ''}).",
                                 "strength": "moderate", "metric": field})
        table[field] = entry
    summary = " ".join(f["text"] for f in findings[:3]) if findings else "No metric shows a significant 30-day trend or a regime change."
    return {"summary": summary, "findings": findings, "metrics": table, "n": max([e.get("d90", {}).get("n", 0) for e in table.values()] or [0])}
