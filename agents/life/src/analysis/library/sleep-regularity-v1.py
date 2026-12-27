import statistics as st
from datetime import datetime
from zoneinfo import ZoneInfo

CLEAN_START = "__CLEAN_START__"
ET = ZoneInfo("__ZONE__")
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

def minutes(iso, anchor_evening):
    t = datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(ET)
    m = t.hour * 60 + t.minute
    return m - 1440 if anchor_evening and m >= 12 * 60 else m   # bedtimes: minutes relative to midnight (negative = before)

def fmt(m):
    m = int(round(m)) % 1440
    return f"{m // 60:02d}:{m % 60:02d}"

def run(inputs, ctx):
    sleep = [r for r in inputs.get("sleep", []) if str(r.get("date", "")) >= CLEAN_START and r.get("startTime")]
    hrv = {str(r["date"]): r.get("nightlyHrvMs") for r in inputs.get("hrv", [])}
    bed, wake, wk, we, per_day = [], [], [], [], {d: [] for d in DAYS}
    for r in sleep:
        b = minutes(r["startTime"], True); bed.append(b)
        w_iso = r.get("wakeConfirmedEnd") or r.get("endTime")
        if w_iso: wake.append(minutes(w_iso, False))
        wd = datetime.fromisoformat(str(r["date"])).weekday()   # the wake day
        (we if wd in (5, 6) else wk).append(b)
        per_day[DAYS[wd]].append((r.get("sleepScore"), hrv.get(str(r["date"]))))
    if len(bed) < 10:
        return {"summary": f"Too few nights since {CLEAN_START} for a regularity read (n={len(bed)}).", "findings": [], "n": len(bed)}
    out = {"bedtimeMedian": fmt(st.median(bed)), "bedtimeSdMin": round(st.pstdev(bed)), "n": len(bed)}
    if len(wake) >= 10: out.update({"wakeMedian": fmt(st.median(wake)), "wakeSdMin": round(st.pstdev(wake))})
    findings = []
    if out["bedtimeSdMin"] >= 60:
        findings.append({"text": f"Bedtime varies a lot — ±{out['bedtimeSdMin']} min around {out['bedtimeMedian']} (n={len(bed)}).", "strength": "moderate", "metric": "bedtime"})
    if len(wk) >= 5 and len(we) >= 3:
        drift = st.median(we) - st.median(wk); out["weekendDriftMin"] = round(drift)
        if abs(drift) >= 60:
            findings.append({"text": f"Weekend bedtimes run {abs(round(drift))} min {'later' if drift > 0 else 'earlier'} than weekdays.", "strength": "moderate", "metric": "bedtime"})
    scores = [s for v in per_day.values() for s, _ in v if isinstance(s, (int, float))]
    if len(scores) >= 14:
        sd = st.pstdev(scores); overall = st.mean(scores)
        day_means = {d: st.mean([s for s, _ in v if isinstance(s, (int, float))]) for d, v in per_day.items() if len([s for s, _ in v if isinstance(s, (int, float))]) >= 3}
        out["sleepScoreByWakeDay"] = {d: round(m, 1) for d, m in day_means.items()}
        if day_means:
            worst = min(day_means, key=day_means.get)
            if overall - day_means[worst] >= 0.75 * sd:
                findings.append({"text": f"{worst}-morning sleep scores run lowest ({round(day_means[worst])} vs {round(overall)} overall).", "strength": "weak" if len(scores) < 28 else "moderate", "metric": "sleepScore"})
    summary = (" ".join(f["text"] for f in findings) if findings
               else f"Sleep timing is steady: bedtime {out['bedtimeMedian']} ±{out['bedtimeSdMin']} min" + (f", wake {out['wakeMedian']} ±{out['wakeSdMin']} min" if 'wakeMedian' in out else '') + f" (n={len(bed)}).")
    return {"summary": summary, "findings": findings, **out}
