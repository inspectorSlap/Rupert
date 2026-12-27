# home-data-v1: RupertHome's display data on a tablet

Status: built and tested 2026-12-13, not installed. One topic so far: the weather, on the kitchen.

RupertHome (the household's agent, Google Cloud) publishes topics; the Pi fetches them; this
contract is the last step, gateway to tablet. What RupertHome sends the Pi is
[`home-data/weather-calendar-v1.md`](home-data/weather-calendar-v1.md), checked on the Pi by that
contract's own validator. Schema of this one: [`schemas/home-data-v1.json`](schemas/home-data-v1.json).

```
RupertHome  <-- GET /home-data, about once a minute, the Pi dials out --  gateway  -- home_data -->  tablet
```

## Capability

A tablet with the feature `home-data` adds `home-data-v1` to its capabilities, after the TV's and
the messages' words and before `doorbell-call-v1`. **Every gateway that knows the word takes it,
with or without weather of its own**: unlike the doorbell or the TV's titles, a lost weather file
must never cost a room its session, and with it its lights. An older gateway refuses the list, so
the gateway's code goes first.

## `home_data`, gateway to tablet

```json
{"v": 1, "type": "home_data", "topic": "weather", "state": "fresh", "fetched_at": "2026-12-09T22:30:00Z",
 "data": {"units": "F", "current": {"temp": 41, "condition": "clear", "high": 47, "low": 33},
          "daily": [{"date": "2026-12-10", "high": 44, "low": 31, "condition": "partly-cloudy"}]}}
```

- Sent when a session has said what it takes, when newer data arrives and when it goes stale.
  Nothing good has ever arrived: nothing is sent, and the tablet draws nothing.
- `state` is `fresh` or `stale`, by the receiver rules of the topic's contract. `fetched_at` is
  when RupertHome had it from its source: the tablet says the age of stale weather from it.
- `current.high` and `low` may be null. `daily` is the days after the fetch's own, at most five.
- **No text.** The topic's `location` label stays on the Pi, as do its hourly rows, which no
  surface draws: temperatures, dates and words from fixed lists are all a tablet is sent.
- Out of its bounds, or to a tablet that did not ask for it, the frame ends the session.
- The tablet sends nothing back, and nothing in a topic is ever acted on.

## On the Pi

`gateway/home_data.py`, capability `home-data` (`gateway/capabilities/home_data.py`), in a room
file as `"home-data": {"config": "homedata.json"}`. The private file, owner-only, is
`{"base_url", "token"}`; the address must be RupertHome's house endpoint, and the credential is that
instance's own (RupertHome's `home-data` channel). The last good copy is `home-data.json` in the
state directory, so weather is there after a restart and the newest revision is never forgotten.

The log has one line when the state changes: `{"event": "home_data", "state": ...}`, `live`,
`unreachable`, `refused`, `credential_refused`, `answer_<code>`, `kept_copy_refused`, `error`, or `off`
(no private file, or one it does not take: the gateway runs without weather). Never an answer, the
address or the credential.

## On a tablet

`WeatherPresenter` (one, the frame's) decides what is shown: stale weather carries its age, and
after six hours it is not shown. With the link down the last weather stays, and is stale once it is
an hour old.
