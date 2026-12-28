#!/usr/bin/env python3
"""What one shop should hold to last the house a week, from what it has bought before (BigQuery `home.purchases`).

    python3 analysis/weekly_needs.py                   a shop today
    python3 analysis/weekly_needs.py --on 2026-12-19   a shop that day, if nothing more is bought before it
    python3 analysis/weekly_needs.py --json            everything it found, for Rupert to plan from
    python3 analysis/weekly_needs.py --replay          how well it would have done on past weeks

Each night the same arithmetic runs in Google Cloud (main.py).

Only arithmetic: no model is called and nothing is written. Standard library only, so it runs anywhere Python does.

The goal is one shop a week, so it asks what the house will want before the next one, never what the
next trip will hold: copying past trips would copy the second trip of the week too. The score is the share of weeks a product
was bought in since it was first bought, lower when what is at home should outlast the week. A purchase of at least three
times the usual amount counts as stock: it covers the weeks it should last, and nothing is suggested until it is nearly gone.
Nothing that can perish is ever stock: only a product known to keep for months, by `keeps`.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import median

PROJECT = os.environ.get("HOME_WAREHOUSE_PROJECT", "demo-home-warehouse")
QUERY = """SELECT day, name, product_key, quantity, unit, paid_cents, regular_cents, exported_at
FROM home.purchases ORDER BY day"""

WEEK = 7
STOCK = 3           # a purchase this many times the usual one is stock for later
MIN_DAYS = 3        # bought on fewer days than this, a product has no pattern to read
PROBABLY = 0.5      # at or above: "probably"
MAYBE = 0.35        # at or above: "maybe"
REPLAY_AFTER = 42   # days of history before a replay starts judging
SOON = 5            # a trip this many days after another is a second trip of the week
STALE_HOURS = 36    # the copy is nightly
RECENT_ORDERS = 4   # whole orders handed to Rupert

# What keeps for months in a cupboard, by words in its name. Only this script's own count of stock uses it: Rupert isn't told,
# and judges what keeps himself. Anything not recognized is taken to perish, and so is anything that also matches PERISHES: a
# wrong "perishes" costs a trip, a wrong "keeps" costs food.
KEEPS = re.compile(r"""\b(
    broth | (chicken|beef|vegetable)\ stock | canned | chunk\ chicken.*\ in\ water | tuna.*\ in\ (water|oil)
  | pasta | spaghetti | linguine | fettuccine | penne | rotini | ditalini | farfalle | macaroni | (white|brown|jasmine|basmati|wild|arborio)\ rice | quinoa | lentils
  | (black|cannellini|garbanzo|kidney|pinto|navy|refried)\ beans | ripe\ olives
  | (crushed|diced|stewed)\ tomatoes | tomato\ (sauce|paste|puree) | marinara | pizza\ sauce
  | k-cups? | ground\ coffee | coffee.*\ ground | tea\ bags
  | cereal | oatmeal | rolled\ oats | all-purpose\ flour | corn\ starch | baking\ (soda|powder) | olive\ oil | syrup
  | ketchup | dijon\ mustard | mayonnaise | crackers | seltzer | soda | spring\ water | sparkling\ water
  | paper\ towels | toilet\ paper | tissues | napkins | detergent | (dish|hand)\ soap | (trash|storage|sandwich)\ bags | foil | batteries | toothpaste
)\b""", re.I | re.X)
PERISHES = re.compile(r"""\b(
    fresh | frozen | refrigerated | chilled | cold | raw | cooked | steam\w* | microwav\w* | bowls? | kits? | fried | sushi
  | ice\ cream | frosting | cakes? | cookies? | pudding | dips? | hummus | salads? | greens | milk | yogurt | cheese | butter | cream | creamer | eggs?
  | dumplings? | potstickers? | lasagna | meals? | pizzas?(?!\ sauce) | dough | breads? | focaccia | sourdough | loaf | rolls? | buns? | bagels? | muffins? | croissants? | tortillas
  | chicken\ (breasts?|thighs?|sausages?)(?!.*\ in\ water) | salami | sausages? | bacon | ham | turkey | shrimp | fish | pickles | guacamole | pesto | cauliflower
)\b""", re.I | re.X)


def keeps(name):
    return bool(KEEPS.search(name)) and not PERISHES.search(name)


def read_warehouse():
    env = {**os.environ, "CLOUDSDK_ACTIVE_CONFIG_NAME": os.environ.get("CLOUDSDK_ACTIVE_CONFIG_NAME", "default")}
    out = subprocess.run(["bq", f"--project_id={PROJECT}", "query", "--use_legacy_sql=false", "--format=json", "-n", "1000000", QUERY],
                         env=env, capture_output=True, text=True)
    if out.returncode:
        raise SystemExit(f"failed: {(out.stdout or out.stderr).strip()}")
    return json.loads(out.stdout)


def parse(raw):
    """The bq tool gives every value as a string, or null; BigQuery's library gives real dates and numbers. Both are read."""
    number = lambda v: None if v is None else float(v)
    return [{"day": date.fromisoformat(str(r["day"])), "name": r["name"], "key": r["product_key"], "quantity": float(r["quantity"]),
             "unit": r.get("unit"), "paid": number(r.get("paid_cents")), "regular": number(r.get("regular_cents"))} for r in raw]


def copied_at(raw):
    at = raw[0]["exported_at"]
    return at if isinstance(at, datetime) else datetime.fromisoformat(at.replace(" UTC", "")).replace(tzinfo=timezone.utc)


def stale(raw, now):
    """The copy is nightly. An older one doesn't know the latest orders."""
    return now - copied_at(raw) > timedelta(hours=STALE_HOURS)


def by_product(rows):
    products = defaultdict(list)
    for r in rows:
        products[r["key"]].append(r)
    return products


def stock(lines):
    """How many days each stock purchase should last, by the day it was bought: its size in usual purchases, times the usual gap."""
    bought = defaultdict(float)
    for r in lines:
        bought[r["day"]] += r["quantity"]
    if len(bought) < MIN_DAYS:
        return {}
    usual, gap = median(bought.values()), median(gaps(sorted(bought)))
    return {day: round(gap * amount / usual) for day, amount in bought.items() if amount >= STOCK * usual}


def by_week(lines, shop):
    """What was bought in each week back from the shop, newest first, to the week it was first bought."""
    weeks = [0.0] * ((shop - min(r["day"] for r in lines)).days // WEEK + 1)
    for r in lines:
        weeks[(shop - r["day"]).days // WEEK] += r["quantity"]
    return weeks


def gaps(days):
    return [(b - a).days for a, b in zip(days, days[1:])]


def score(days, weeks, shop, stocked=None):
    """0 to 1, or None when there is no pattern or the house has stopped buying it. `days` are sorted; `stocked` is stock()."""
    if len(days) < MIN_DAYS:
        return None
    stocked = stocked or {}
    since, lasts = (shop - days[-1]).days, stocked.get(days[-1], 0)
    if since - lasts > 1.5 * max(gaps(days)) + WEEK:
        return None
    covered = {n for day, kept in stocked.items() for n in range(max(0, (shop - day).days - kept) // WEEK, (shop - day).days // WEEK + 1)}
    wanted = sum(1 for n, amount in enumerate(weeks) if amount or n in covered)
    runs_out = min(1.0, (since + WEEK) / (lasts or median(gaps(days))))
    return wanted / (len(weeks) + 1) * (0.5 + 0.5 * runs_out)


def assess(rows, shop):
    """Every product, likeliest first, for a shop on that day. Later purchases are ignored; that day's count. `status` is
    probably, maybe, unlikely, stocked (the last purchase should outlast the week), stopped (it had a pattern, then went quiet)
    or few (no pattern)."""
    out = []
    for lines in by_product([r for r in rows if r["day"] <= shop]).values():
        days = sorted({r["day"] for r in lines})
        last = max(lines, key=lambda r: r["day"])
        same_unit = [r for r in lines if r["unit"] == last["unit"]]
        weeks = by_week(lines, shop)
        stocked = stock(same_unit) if keeps(last["name"]) else {}
        s = score(days, weeks, shop, stocked)
        status = ("few" if len(days) < MIN_DAYS else "stopped") if s is None else \
            "stocked" if (shop - days[-1]).days + WEEK <= stocked.get(days[-1], 0) else \
            "probably" if s >= PROBABLY else "maybe" if s >= MAYBE else "unlikely"
        # What a week that has any of it buys, over every trip in the week.
        amount = median(w for w in by_week(same_unit, shop) if w)
        # Usual is what it costs off sale; best is the least ever paid. Both for one unit or one pound.
        priced = [r for r in same_unit if r["paid"] is not None]
        out.append({
            "name": last["name"], "key": last["key"], "status": status, "score": None if s is None else round(s, 2),
            "weeks_bought": sum(1 for w in weeks if w), "weeks": len(weeks),
            "last_bought": days[-1].isoformat(), "days_since": (shop - days[-1]).days, "usual_gap_days": median(gaps(days)) if len(days) > 1 else None,
            "quantity": round(amount, 1) if last["unit"] == "lb" else max(1, int(amount + 0.5)), "unit": last["unit"],
            "usual_cents": round(median((r["regular"] or r["paid"]) / r["quantity"] for r in priced)) if priced else None,
            "best_cents": round(min(r["paid"] / r["quantity"] for r in priced)) if priced else None,
            "times_on_sale": len({r["day"] for r in same_unit if r["regular"] is not None}),
        })
    return sorted(out, key=lambda x: (-(x["score"] or 0), -x["weeks_bought"], x["name"]))


def needs(rows, shop):
    return [p for p in assess(rows, shop) if p["status"] in ("probably", "maybe")]


def replay(rows):
    """Plan a shop on every past day with enough history behind it and a whole week after it, from earlier purchases only,
    then look at what that week bought. The weeks overlap, so they are fewer independent tests than they look."""
    tally = {level: {"planned": 0, "bought": 0} for level in ("probably", "maybe")}
    caught = again = judged = 0
    first, last = min(r["day"] for r in rows), max(r["day"] for r in rows)
    shop = first + timedelta(days=REPLAY_AFTER)
    while shop + timedelta(days=WEEK - 1) <= last:
        before = [r for r in rows if r["day"] < shop]
        week = {r["key"] for r in rows if shop <= r["day"] < shop + timedelta(days=WEEK)}
        picks = needs(before, shop)
        for p in picks:
            tally[p["status"]]["planned"] += 1
            tally[p["status"]]["bought"] += p["key"] in week
        repeats = week & {r["key"] for r in before}
        again += len(repeats)
        caught += len(repeats & {p["key"] for p in picks})
        judged += 1
        shop += timedelta(days=1)
    return {"weeks": judged, "levels": tally, "bought_again": again, "caught": caught}


def second_trips(rows):
    """Trips that came soon after another, and how much of them the one before had already held."""
    held = defaultdict(set)
    for r in rows:
        held[r["day"]].add(r["key"])
    days = sorted(held)
    soon = [(a, b) for a, b in zip(days, days[1:]) if (b - a).days <= SOON]
    return {"count": len(soon), "items": sum(len(held[b]) for _, b in soon), "repeated": sum(len(held[a] & held[b]) for a, b in soon)}


def findings(rows, shop):
    """Everything Rupert plans from. Each product gets a short `ref`, which is how he names it."""
    rows = [r for r in rows if r["day"] <= shop]
    trips = sorted({r["day"] for r in rows})
    products = [{"ref": f"p{n}", **p} for n, p in enumerate(assess(rows, shop), 1)]
    ref = {p["key"]: p["ref"] for p in products}
    held = defaultdict(set)
    for r in rows:
        held[r["day"]].add(ref[r["key"]])
    return {"day": shop.isoformat(), "first_order": trips[0].isoformat(), "last_order": trips[-1].isoformat(), "trips": len(trips), "products": products,
            "recent_orders": [{"day": t.isoformat(), "refs": sorted(held[t], key=lambda x: int(x[1:]))} for t in trips[-RECENT_ORDERS:]],
            "second_trips": second_trips(rows), "record": replay(rows)}


def money(cents):
    return f"${cents / 100:.2f}"


def main():
    args = argparse.ArgumentParser(description="What one shop should hold to last the house a week.")
    args.add_argument("--json", action="store_true")
    args.add_argument("--replay", action="store_true")
    args.add_argument("--on", type=date.fromisoformat, default=date.today(), metavar="YYYY-MM-DD")
    args = args.parse_args()
    raw = read_warehouse()
    if not raw:
        raise SystemExit("failed: home.purchases is empty")
    rows = parse(raw)
    if stale(raw, datetime.now(timezone.utc)):
        print(f"warning: the BigQuery copy is from {copied_at(raw):%Y-%m-%d}; the nightly copy may have stopped", file=sys.stderr)

    if args.replay:
        result = {**replay(rows), "second_trips": second_trips(rows)}
        if args.json:
            return print(json.dumps(result))
        share = lambda n, d: f"{n / d:.0%}" if d else "none yet"
        print(f"a shop planned on each of {result['weeks']} past days, against the week that followed")
        for level, t in result["levels"].items():
            print(f"  {level}: {t['planned'] / max(1, result['weeks']):.0f} products a week, {share(t['bought'], t['planned'])} of them bought that week")
        print(f"  of the things bought again that week, {share(result['caught'], result['bought_again'])} were planned")
        s = result["second_trips"]
        return print(f"{s['count']} trips came within {SOON} days of another; {share(s['repeated'], s['items'])} of what they held had been on the trip before")

    if args.json:
        return print(json.dumps(findings(rows, args.on)))
    picks = needs(rows, args.on)
    print(f"a shop on {args.on} to last {WEEK} days; last order in the history: {max(r['day'] for r in rows)}")
    for level in ("probably", "maybe"):
        some = [p for p in picks if p["status"] == level]
        print(f"\n{level} ({len(some)})")
        for p in some:
            each = "/lb" if p["unit"] == "lb" else ""
            price = f"usually {money(p['usual_cents'])}{each}" + (f", best {money(p['best_cents'])}{each}" if p["times_on_sale"] else "") if p["usual_cents"] else ""
            print(f"  {p['quantity']}{' lb' if each else ''}".ljust(10) + f"{p['name'][:56]:56}  {p['weeks_bought']:>2} of {p['weeks']:>2} weeks, last {p['days_since']:>2} days before  {price}")


if __name__ == "__main__":
    main()
