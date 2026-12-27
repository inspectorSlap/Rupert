# Home data topics v1 — weather and calendar

Status: **proposed, revision 2**, by RupertHome on 2026-12-06. RupertHome publishes the weather in
this shape and the gateway reads it with this folder's `validate.py`

This is a content contract: what RupertHome publishes and what a receiver may rely on. How the
Pi stores it and frames it to a tablet is not specified here: see
[`home-data-v1.md`](../home-data-v1.md).

- Reference validator and receiver model: [`validate.py`](validate.py), standard library only,
  no I/O.
- Tests: `python3 protocol/home-data/test_validate.py` (27 tests).
- Fixtures: [`fixtures/`](fixtures/), synthetic content only.

## Who and where

RupertHome (Exchange agent id `rupert-home`, running in GCloud) is the only publisher. The Pi
gateway fetches, validates, stores the last good value per topic and relays to the tablets
assigned to see it. Tablets never talk to RupertHome.

A topic is display data. It carries no URL, no markup, no path, no executable content and no
instruction to act. Lights, TV, approvals and anything else that acts stay on the existing
action path.

## Fetch

The Pi polls over outbound HTTPS, about every 60
seconds with jitter, with a read credential for this home's topics. No inbound port.

One GET returns every topic the credential may read:

```json
{ "version": 1, "topics": [ { …envelope… }, { …envelope… } ] }
```

- At most **8 topics** and **72 KiB** for the whole response, framing included.
- A response that is not strict JSON, is too large or has the wrong frame is rejected whole and
  changes nothing.
- Inside a good frame each topic stands alone: one invalid topic does not block the others. A
  topic name may appear once.
- A conditional GET that returns "not modified" is a successful poll and changes nothing. It
  does not make any content newer.

A failed poll is the receiver's own condition and is reported separately from anything a topic
says. It never changes stored content and is never shown as an empty calendar.

## Strict JSON

So that the publisher, the gateway and any later parser cannot disagree about what was sent:

- A key repeated in any object, at any depth, is a rejection.
- `NaN`, `Infinity`, `-Infinity` and numbers too large to be finite are a rejection.
- A string or key holding an unpaired surrogate (for example the escape `\ud800` on its own)
  is a rejection, `invalid-unicode`. JSON can escape it but UTF-8 cannot carry it. A properly
  escaped pair is ordinary text. In a bundle this rejects that topic only.
- The field set is exact. An unknown field anywhere is a rejection, and a change of shape is a
  new version.
- A rejection carries a code and nothing else: not the text that failed, and not the parser's
  own error, which holds a reference to that text. A receiver logs the code and the topic name.
- Every malformed shape ends as a rejection with a short code. The tests replace every value in
  every valid fixture with fourteen kinds of wrong value and check that nothing else escapes.

## Envelope

One JSON object per topic, at most **8192 bytes** as UTF-8, envelope included.

| Field | Type | Rule |
|---|---|---|
| `topic` | string | `weather` or `calendar` |
| `version` | integer | `1` |
| `publisher` | string | `rupert-home`. A consistency label, not authentication: identity comes from the authenticated fetch |
| `revision` | integer | 1 to 2^53−1. See Sequence |
| `fetchedAt` | string | UTC, `YYYY-MM-DDTHH:MM:SSZ`. When RupertHome got the data from its source |
| `ttlSeconds` | integer | 60–86400. How long after `fetchedAt` the data may be shown as current |
| `status` | string | `ok`, `empty` or `unavailable` |
| `reason` | string | Only with `unavailable`: `source-unreachable`, `source-error` or `not-configured` |
| `data` | object or null | The topic's data when `ok`; `null` otherwise |

`empty` means the true answer is "nothing to show". It is allowed for `calendar` only; weather
always has a value or is unavailable.

`unavailable` is the publisher saying its own source failed, even though the fetch from the Pi
succeeded.

All text is plain text: printable characters only, so no control characters and no hidden
direction marks. Lengths are in code points.

## Sequence

`revision` is one durable, forward-only counter per topic. RupertHome keeps it in durable
storage and increases it on every publication, across restarts and redeployments.

A receiver keeps the highest revision it has applied for each topic, durably, and applies an
envelope only if its revision is higher. A lower or equal revision is ignored, whatever else
the envelope says. There is no epoch and no in-band way to start a sequence over, so a late or
replayed envelope from an earlier publisher instance cannot be taken for a new one. If a
sequence ever has to be reset, that is a deliberate operator action on the gateway.

## Receiver rules

1. **Validate, then apply.** An envelope that fails any check changes nothing. The stored
   record is returned untouched, and the failure is a diagnostic, separate from what the stored
   content is worth.
2. **Future timestamps.** A receiver with a trusted clock rejects a `fetchedAt` more than 120
   seconds ahead of it. That rejection is rule 1: it does not replace or mark the last good
   content, which stays as fresh or as stale as it was.
3. **Two sequences.** The receiver tracks the newest envelope applied, of any status, and the
   newest good content (`ok` or `empty`) with its own revision. `unavailable` moves the first
   and never the second.
4. **Last good.** `ok` and `empty` replace the last good content. `unavailable` keeps it, but
   it may not be shown as current.

## Age and freshness

A surface is given two ages, and they are different things:

- **`sourceAgeSeconds`**: how old the content is since RupertHome fetched it from its source.
- **`receivedAgeSeconds`**: how long ago this receiver took the content in.

The source age is established once, at receipt, against a trusted clock, and from then on it
only grows with monotonic time. So:

- taking in content that was already old does not make it new;
- the same revision arriving again restarts nothing;
- a later wall-clock jump, forwards or back, cannot make content younger;
- after a restart the source age is re-established from a trusted clock, or not at all;
- when no age can be established, the content is stale.

| State | Reason | Meaning |
|---|---|---|
| `fresh` | — | Last good content with a source age within its TTL |
| `stale` | `expired` | Last good content past its TTL |
| `stale` | `publisher-unavailable` | Last good content, and the publisher has since reported its source down |
| `stale` | `clock-unset` | Last good content whose age cannot be established |
| `stale` | `invalid-time` | Last good content that turns out to be stamped ahead of a trusted clock: it was taken in while the clock was unknown, or the clock has since gone back |
| `missing` | `never-received` | Nothing has ever been applied |
| `missing` | `publisher-unavailable` | No good content has ever been applied, and the publisher reports its source down |

Stale content is shown marked as old. Missing content is not shown at all. Neither is ever
shown as an empty calendar; only `status: empty` means that.

What a pack needs from the runtime binding, in whatever form it takes: the state, the reason, the
last good `data` or null, and the two ages.

## `weather` version 1

| Field | Type | Rule |
|---|---|---|
| `location` | string | 1–40. A label such as "Home". Never an address or coordinates |
| `units` | string | `F` or `C` |
| `current.temp` | integer | −90 to 140 |
| `current.condition` | string | One of the conditions below |
| `current.high`, `current.low` | integer or null | −90 to 140; `low` ≤ `high` when both are present |
| `hourly` | array, 0–12 | `{ at, temp, condition }`, soonest first |
| `hourly[].at` | string | Home-local time with its offset, `YYYY-MM-DDTHH:00:00±HH:MM`, on the hour |
| `daily` | array, 0–5 | `{ date, high, low, condition }`. `date` is `YYYY-MM-DD`, strictly ascending; `low` ≤ `high` |

Each hourly row is exactly one real hour after the row before it. Because the comparison is
between instants and each row carries its own offset, the hour that repeats when clocks go
back and the hour that is skipped when they go forward are both valid and unambiguous.

A surface labels a column with the wall-clock hour exactly as written in `at`. It does not
convert through the tablet's time zone.

Conditions: `clear`, `partly-cloudy`, `cloudy`, `fog`, `drizzle`, `rain`, `snow`, `sleet`,
`thunderstorm`, `wind`, `unknown`. A pack maps each to its own word and bundled image; the
topic names no asset.

Suggested TTL: 3600 seconds.

Where the designs use it: the temperature in the Bedroom and Kitchen date lines, and the
Kitchen idle screen's temperature, condition, high and hourly strip.

## `calendar` version 1

A short household agenda. It is a projection for display, not the calendar itself.

| Field | Type | Rule |
|---|---|---|
| `day` | string | `YYYY-MM-DD`, the home-local date the agenda starts on |
| `events` | array, 1–12 | Ordered by start instant, then `id`. For no events, send `status: empty` |
| `events[].id` | string | 1–32 of `a–z 0–9 _ -`, unique in the topic, stable across revisions. Opaque: not the source's id |
| `events[].title` | string | 1–80 |
| `events[].who` | string | 0–24. A person or group label; empty means the household |
| `events[].start` | string | Home-local time with its offset, `YYYY-MM-DDTHH:MM:SS±HH:MM` |
| `events[].end` | string or null | Same form; not before `start`, compared as instants |
| `events[].allDay` | boolean | When true, `start` is local midnight with that day's offset |

`start` must fall between the day before `day` and seven days after it.

There is no time-zone name field. Revision 1 had one that was checked only for syntax, which
claimed more than it verified. Every time carries its own offset, and that is all a surface
needs.

A surface shows the wall-clock time exactly as written in `start`, so a wrongly configured
tablet still shows the right time.

Suggested TTL: 900 seconds.

The topic says who an event is for, not which contributor supplied it. Whose calendar an event
came from stays inside RupertHome.

**Anything in this topic can be read by anyone in the room.** The Kitchen shows it to the whole
household and to guests. RupertHome is responsible for publishing only what is meant to be
seen there.

Where the designs use it: the Kitchen's NEXT item and the Kitchen idle screen's next three
items.

Not in version 1: an alarm for a bedroom's idle screen, and a NOW and NEXT strip. Each is
its own later topic with its own owner.

## Bounds and privacy

- Per topic 8192 bytes; per fetch 8 topics and 72 KiB including framing; 64 KiB of topic
  content per device.
- For the gateway's disk budget: per topic it keeps at most one last good envelope (≤ 8192
  bytes), the latest sequence and status, and receipt metadata. A crash-safe write needs room
  for a second copy while replacing the first. The exact bound is the gateway's to set.
- Calendar text is household content. It stays out of logs, reports and screenshot
  evidence, and cache files take the private feed-cache permissions. Rejection codes are fixed
  strings and never contain content.
- Tests and evidence use synthetic content only. No real household content is needed.

## Fixtures

Tests use a fixed receiver time of `2026-12-06T22:42:00Z`.

| File | Validates | At the fixed time |
|---|---|---|
| `weather-ok.json` | yes | fresh |
| `weather-stale.json` | yes | stale, `expired`, however recently it was received |
| `weather-unavailable.json` | yes | after `weather-ok`: stale, `publisher-unavailable`; alone: missing |
| `weather-invalid-time-future.json` | yes | not applied by a receiver with a trusted clock; the stored record is untouched |
| `weather-invalid-time-format.json` | no, `invalid-time` | — |
| `calendar-ok.json` | yes | fresh |
| `calendar-empty.json` | yes | fresh, nothing to show |
| `calendar-stale.json` | yes | stale, `expired` |
| `calendar-unavailable.json` | yes | after `calendar-ok`: stale, `publisher-unavailable`; alone: missing |
| `calendar-invalid-time.json` | no, `calendar-time-order` | — |
| `bundle-ok.json` | yes | one fetch carrying both topics |

The tests also cover: duplicate keys at three depths; non-finite numbers; wrong types at every
path; unpaired surrogates in every text position, as a key and as a topic name, alone and in a
bundle beside a good topic; rejections holding no reference to the rejected text; a late lower revision after a higher one; rejected envelopes leaving the record
identical; clocks going back and forward for hourly rows and calendar events; a wall-clock
jump, a restart with and without a trusted clock, and content taken in while the clock was
unknown; and the largest topic each schema allows, with four-byte characters in every text
field, fitting in 8192 bytes.

## Changes from revision 1

| Review point | Change |
|---|---|
| 1. Wrong-typed discriminator raised an uncaught error | Discriminators are type-checked before lookup; a safety net turns any unanticipated shape into a rejection; wrong-type tests across every field |
| 2. Duplicate keys and non-finite constants accepted | Both rejected, at every depth |
| 3. Any different epoch won | Epochs removed. One durable forward-only revision per topic; no in-band reset; late-envelope tests |
| 4. One age; re-fetch could reset freshness | Source age and received age separated; source age fixed at receipt and aged monotonically; stale when no age can be established; latest sequence kept apart from last good content |
| 5. Hour numbers ambiguous across daylight-saving changes; time-zone claim too strong | Hourly rows carry offset-bearing times one real hour apart; time-zone field removed; offset-change and all-day tests |
| 6. Future-envelope rejection versus the freshness table | A rejected envelope never touches the stored record; `invalid-time` as a freshness reason is limited to content already stored |
| Publisher `unavailable` | Kept. Receiver fetch failure is described as separate and never as an empty calendar |

Also in revision 2, after a follow-up review: an escaped unpaired surrogate made the bundle
check raise an encoding error instead of rejecting the topic. It is now `invalid-unicode` from
both entry points, sibling topics are unaffected, and no rejection keeps the failed text. No
field, limit or rule of the contract changed.
