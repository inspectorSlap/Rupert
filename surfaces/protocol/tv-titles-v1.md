# Finding a title and opening it on the TV (`tv-titles-v1`)

Lets a room's tablets search a catalogue for a title, open it on the room's TV in one of the
household's streaming apps, and see what was opened from the tablets lately.
Schema: `protocol/schemas/tv-titles-v1.json`.
How the TV is told (the reviewed launch table and the helper app on the TV):
`gateway/tv-titles/README.md`.

**Status, 2026-12-10: wired into the gateway, not deployed; the tablet side is not built.**
`tv-titles-v1` is in `constants.json`'s capability order (after `tv-text-v1`, before
`doorbell-call-v1`; it requires `tv-app-v1`). A gateway takes it only when its room has titles
(`gateway/capabilities/tv_titles.py`: `room.json` `"titles": true` under the TV and the private
`tvtitles.json` beside it, or `--tv-titles FILE --tv-titles-state FILE`; the context flag
`tv.titles`); any other gateway refuses a session that advertises it, and with the flag off the
gateway writes exactly the frames it wrote before (`tools/codegen/tests/test_instance_frames.py`).
The gateway checks what a tablet sends with the generated validators; the frames it sends have
no validator on the tablet yet (`x-validated-by` empty) because the runtime's decoder and the
page are the next piece of work.

Three rules shape every frame:

- **A tablet never names an app id, a content id, an operation or a payload.** It sends back a
  `ref`: 16 to 24 characters of `[A-Za-z0-9_-]` that the gateway issued with a result or a
  recent. The gateway alone maps a ref to a service and an id, and only through the reviewed
  launch table. A frame with any other field ends the session.
- **Room and TV specific.** Everything here belongs to one gateway's one TV: its recents, what
  was opened, its refs. Nothing is shared between rooms.
- **Nothing is ever sent twice, and the TV is never polled.** One open is one attempt. The
  gateway asks the TV nothing about what is in front or playing: `opened` means the helper on the
  TV reported that the app took the launch, never that the title is playing.

## Negotiation

The client advertises `tv-titles-v1` after `tv-text-v1` (where the capability order gives it)
and only with `tv-key-v1` and `tv-app-v1`; a gateway without the feature refuses the list, as
`tv-text-v1` is refused without the keyboard path. So the **gateway is upgraded first and rolled
back last**. A client that does not advertise it is served exactly as before.

## Tablet to gateway

| Frame | Fields | Meaning |
|---|---|---|
| `tv_title_search` | `search_id` (uuid), `tv`, `text` | one catalogue search |
| `tv_title_open` | `action_id` (uuid), `tv`, `ref` | open that offer or recent on the TV, once |
| `tv_title_remove` | `tv`, `ref` | take one title out of the recents |
| `tv_title_keep` | `tv`, `ref`, `keep` (true or false) | keep a recent, or let it go again |
| `tv_title_thumb_get` | `tv`, `thumb` | ask for one thumbnail |
| `tv_title_resume` | `tv` | the person at the TV says it works: lift the hold (2026-12-11; changes nothing since 2026-12-12) |

- `text`: 2 to 80 UTF-16 units, no control character. **One search per tap of FIND, never one
  per letter.** One search runs at a time per gateway and one more may wait; a newer one replaces
  the one waiting, which is answered `refused`. At most 20 searches in 10 minutes. Search words
  go to the catalogue and nowhere else: not to the TV, not to a log, not to disk.
- `tv_title_open`: one request, once. An `action_id` used twice, another TV, a tablet the TV does
  not allow, or any extra field ends the session. A ref the gateway does not hold now (results
  are kept 6 hours; 10 minutes until 2026-12-20) is answered `refused`, reason `ref`: that is an honest race, not an attack.
- `tv_title_keep`: at most four recents are kept; keeping a fifth changes nothing.
- `tv_title_thumb_get`: at most 40 outstanding per session (more ends the session); they are
  answered one at a time, in order. A tablet asks only for the rows it is showing.
- `tv_title_resume`: from the hold notice's button of a tablet on an older gateway. Nothing is held
  since 2026-12-12 (below), so it is taken, changes nothing and nothing is said back.

## Gateway to tablet

### `tv_titles`

`{"v":1,"type":"tv_titles","tv","services":[app keys],"opened":{…}|null,"recent":[…]}`

Sent after `tv_apps` to a session that advertised the capability, and whenever it changes.

- `services`: the household's services this TV searches, in the household's order (at most 8).
- `held`: not sent since 2026-12-12; `true` from an older gateway that holds every open after one
  that ended `unknown`, where the tablet shows a notice with one button (`tv_title_resume`).
- `opened`: `{"ref","title","service","at","by"}` (and `label` for a library server) or `null`.
  The title a tablet opened last on this TV, with the UTC second it was opened; `by` is `here`
  for the tablet this frame goes to and `other` for another tablet of the same TV. It states a
  past fact: there is no playback state, progress or episode in this contract. It becomes `null`
  when Home Assistant reports the TV off; when a tablet presses HOME, SOURCE, a power key or an
  app key; when another title is opened; four hours after it was opened; and at a gateway
  restart (it is not kept on disk).
- `recent`: at most 8, newest first, each title once:
  `{"ref","title","year","kind","service","at","keep","thumb"}` (and `label`). Titles opened
  from tablets only (an app opened from the app rail stays in `tv_apps`). Kept in the gateway's
  own owner-only file beside the instance's state, across restarts. `year` and `thumb` may be
  `null`; `kind` is `movie` or `series`.

### `tv_title_results`

`{"v":1,"type":"tv_title_results","search_id","state","titles":[…]}`: one answer per search, to
the session that asked.

| `state` | Meaning |
|---|---|
| `found` | 1 to 30 titles (6 until 2026-12-11), those on the household's services first, each group in the catalogue's order |
| `none` | the catalogue knows no such title |
| `unavailable` | the catalogue did not answer in 6 seconds, or answered something else |
| `refused` | too many searches, or a newer search replaced this one while it waited |

A title: `{"title","year","kind","description","thumb","offers":[…]}`; `description` is at most
600 UTF-16 units (160 until 2026-12-11) and may be empty; the gateway cuts every description of a
frame shorter, all alike, only where the whole frame would pass the line's 65536 bytes. An offer: `{"ref","service","link"}` and, for a title in a
library server, `label` (that server's name, at most 40 units) and `tags` (since 2026-12-12: what
tells two copies of the title apart, at most 40 units: its best file's resolution, HDR, source and
bit rate, `4K · HDR · BLU-RAY · 58 MBPS`, or a series' `3 SEASONS · 28 EPISODES`; absent when
there is nothing to say). A tablet takes `label` and `tags` each present or absent, nothing else
beside the three. At most four offers, in the
household's order. **Only subscription and free offers**: a rental or a purchase is never
listed. `link: true`: the gateway can open the service at this title on this TV; `link: false`:
it would open the app only. No offer at all: not on the household's services.

### `tv_title_result`

`{"v":1,"type":"tv_title_result","action_id","outcome"[,"reason"]}`: **exactly one** per
`tv_title_open`, to the session that sent it. A reconnected tablet gets none of the old
session's results; the tablet reports `unknown` once for an open with no result in
75 seconds (the TV may have to be turned on first).

| Outcome | Sent to the TV? | Reason | Meaning |
|---|---|---|---|
| `opened` | yes | none | the helper on the TV reported that the app took the launch at the title; or the helper took the job, its report did not come, and the TV itself then said that app is on the screen (asked at once and twice more over 7 s) |
| `opened-app-only` | yes | none | the app was opened without a title: this offer has no title form the TV's launch table allows |
| `refused` | no | `busy` | another open is out for this TV, or its key lane has a key in it |
| | | `tv-off` | the TV could not be turned on. Since 2026-12-12 a title tapped while the TV says standby (or does not answer, the row not saying on) turns the TV on first, as an app key does (tv-keys-v1, "A tap that needs the TV on"), and then opens; `tv-off` is what is left when it stayed off, or where the TV has no local API and Home Assistant says off |
| | | `ref` | not a ref the gateway holds now |
| | | `held` | not sent since 2026-12-12 (older gateways) |
| `not-sent` | no title | `gone` | the catalogue no longer lists the title on that service for this region |
| | | `catalogue` | the id was older than seven days and the catalogue could not be asked |
| | | `id` | the id does not fit the launch table's pattern for that service |
| | | `stop` | not sent since 2026-12-12 (kept for older gateways): a row stopped first is stopped by DIAL, else by the TV's own close (`DELETE :8001/api/v2/applications/<id>`), and when neither answers yes the title is opened anyway (each failure is traced as `stop_failed`, `dial:` or `local:` and a word) |
| | | `helper` | the TV would not open the helper, or the helper did not collect or refused its job: nothing reached the app |
| | | `app` | (an offer without a title form) the TV refused the app's own launch |
| `unknown` | maybe | `timeout` | the request to the TV timed out or failed |
| | | `no-report` | the helper collected its job and never reported, and the TV did not say the app is on the screen |
| | | `error` | not sent since 2026-12-12 (older gateways): the app is opened instead |

After `unknown` nothing more is sent for that request, and **the next open is sent like any other**.
From 2026-12-10 to 2026-12-12 an `unknown` held every later open until somebody lifted it. That
held back titles after one that had in fact opened, and an open that misses its title still opens the
app. A gateway since then never sends `held`, and takes
`tv_title_resume` without doing anything; both stay in the contract for older ends.

A title becomes `opened` on `opened` only, and joins `recent` then or when the helper took its job
and nothing confirmed it (`unknown`, `no-report`). `opened-app-only` makes the app
the front app of `tv_apps`, as its app key does.

### `tv_title_thumb`

`{"v":1,"type":"tv_title_thumb","tv","thumb","data"}`: the answer to one `tv_title_thumb_get`.
`data` is a JPEG as base64, at most 24576 bytes of picture (32768 base64 characters, inside the
ordinary 65536-byte line), or `""` when there is none.

**How a picture reaches a tablet, and why this way.** A result or a recent carries `thumb`, an
opaque handle (or `null`); the tablet asks for the ones it will draw. The gateway fetches the
poster from the catalogue's image host at its smallest size, takes it only if it is a
structurally sound baseline or progressive JPEG within the byte and pixel bounds, rewrites it
without its metadata segments, keeps it in its bounded disk cache and sends it. Decided against:

- *a URL to the tablet*: the tablets never leave the home network, and a URL would make the
  catalogue a party to every tablet (and let a frame point a tablet anywhere);
- *the picture inside `tv_title_results`*: six posters would pass the 65536-byte line, and a row
  must never wait for art (it draws its own placeholder first);
- *parts, as `doorbell_clip` has*: one small JPEG fits one ordinary frame;
- *re-encoding to a few kilobytes*: the gateway is standard-library Python with no image
  library. The source's smallest poster (166 px wide) is about 14 KiB, hence the 24 KiB bound
  rather than the design's 8.

## Limits

Refs, titles and thumbs are bounded in the schema (`constants.json`, `tv_title_*`). Logs are
content-free, as `tv.py`'s trace is: no search words, titles, refs or ids, only outcomes,
reasons and timings.

## What this contract leaves out

- **Any read of the TV.** The design's two single reads (once after a launch; once when a person
  arrives at the page, its open decision 6) are not here: no frame asks for one and the gateway
  makes none. They can be added as a later capability without changing these frames.
- **Playback state**, episodes, progress, profiles: nothing reports them.
- **App recents and pins**: they stay in `tv_apps` (tv-app-v1), unchanged.

## Tablet binding

- `transport.tvTitles`: undefined until a `tv_titles` frame arrives in this session, then
  `{tv, services, opened, recent}`.
- `transport.tvTitleSearch(tv, text)`, `tvTitleOpen(tv, ref)`, `tvTitleRemove(tv, ref)`,
  `tvTitleKeep(tv, ref, keep)`, `tvTitleThumb(tv, thumb)`: false when nothing was sent.
- `transport.tvTitleResults(searchId, state, titles)`, `tvTitleResult(action, outcome, reason)`,
  `tvTitleThumbArrived(thumb, data)`.
