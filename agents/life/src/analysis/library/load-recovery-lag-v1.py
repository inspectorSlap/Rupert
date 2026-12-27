from datetime import date, timedelta
from scipy.stats import spearmanr

CLEAN_START = "__CLEAN_START__"

def by_date(rows, field):
    return {str(r["date"]): float(r[field]) for r in rows if isinstance(r.get(field), (int, float)) and str(r.get("date", "")) >= CLEAN_START}

def shift(d, n):
    return (date.fromisoformat(d) + timedelta(days=n)).isoformat()

def bh(ps):
    """Benjamini–Hochberg adjusted q-values, same order as ps."""
    m = len(ps); order = sorted(range(m), key=lambda i: ps[i]); q = [0.0] * m; prev = 1.0
    for rank, i in reversed(list(enumerate(order, start=1))):
        prev = min(prev, ps[i] * m / rank); q[i] = prev
    return q

WHEN = {1: "that night", 2: "the next night", 3: "two nights later"}

def run(inputs, ctx):
    loads = {"steps": ("yesterday's steps", by_date(inputs.get("steps", []), "steps")),
             "deltaLb": ("scale change vs previous weigh-in", by_date(inputs.get("body", []), "deltaLb"))}
    outcomes = {"nightlyHrvMs": ("nightly HRV", by_date(inputs.get("hrv", []), "nightlyHrvMs")),
                "deepMinutes": ("deep sleep", by_date(inputs.get("sleep", []), "deepMinutes")),
                "remMinutes": ("REM", by_date(inputs.get("sleep", []), "remMinutes")),
                "sleepScore": ("sleep score", by_date(inputs.get("sleep", []), "sleepScore"))}
    results, findings = [], []
    for lk, (llabel, L) in loads.items():
        for ok_, (olabel, O) in outcomes.items():
            for lag in (1, 2, 3):   # load on day D → the night that ends on D+lag (sleep is keyed by wake day)
                pairs = [(L[d], O[shift(d, lag)]) for d in L if shift(d, lag) in O]
                if len(pairs) < 10: continue
                rho, p = spearmanr([a for a, _ in pairs], [b for _, b in pairs])
                if rho != rho: continue   # NaN (constant series)
                results.append({"load": lk, "loadLabel": llabel, "outcome": ok_, "outcomeLabel": olabel, "lag": lag,
                                "n": len(pairs), "rho": round(float(rho), 2), "p": float(p)})
    for r, q in zip(results, bh([r["p"] for r in results])):
        r["q"] = round(q, 3); r["p"] = round(r["p"], 3); n = r["n"]; rho = r["rho"]
        r["strength"] = "strong" if abs(rho) >= .6 and q < .05 and n >= 25 else "moderate" if abs(rho) >= .4 and q < .05 and n >= 15 else "weak"
        if r["strength"] != "weak":
            findings.append({"text": f"Higher {r['loadLabel']} goes with {'higher' if rho > 0 else 'lower'} {r['outcomeLabel']} {WHEN[r['lag']]} (rho {rho}, n={n}, FDR q={r['q']}).",
                             "strength": r["strength"], "metric": r["outcome"]})
    findings.sort(key=lambda f: f["strength"] != "strong")
    n_max = max([r["n"] for r in results] or [0])
    best = min(results, key=lambda r: r["q"]) if results else None
    summary = (" ".join(f["text"] for f in findings[:3]) if findings
               else f"No load→recovery link survives correction for {len(results)} tests yet (up to n={n_max} paired days since {CLEAN_START}"
                    + (f"; closest: {best['loadLabel']} → {best['outcomeLabel']} {WHEN[best['lag']]}, rho {best['rho']}, q={best['q']}" if best else "") + ").")
    return {"summary": summary, "findings": findings, "results": results, "n": n_max}
