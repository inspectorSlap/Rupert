# Mapping an app's letter grid, with a person at the TV

A grid map (`gateway/tv-grids/<app key>.json`) says where every key of one app's search grid is,
where the cursor starts and what each arrow does at the edges. It is **watched, never guessed**:
someone is at the TV, every key is announced, and they say what moved. A script writes the steps
from a draft so nothing is forgotten and nothing is improvised. One person can do both parts;
"the watcher" below is whoever looks at the TV.

The rule for every step: **after anything unexpected, nothing more is sent until the watcher says
the TV is as expected.** Home Assistant or the TV's API saying "on" is not that.

## The format, in one screen

```json
{
  "version": 1,
  "app": "app_netflix",
  "status": "draft",
  "fold_case": true,
  "key_ms": 400, "select_ms": 500,
  "edges": {"up": "stop", "down": "stop", "left": "stop", "right": "leave"},
  "wide": "remember",
  "layouts": {
    "letters": [
      ["SPACE", "SPACE", "SPACE", "DELETE", "DELETE", "DELETE"],
      ["a", "b", "c", "d", "e", "f"],
      ["g", "h", "i", "j", "k", "l"]
    ]
  },
  "start": {"layout": "letters", "at": [1, 0], "keys": []},
  "home": {"keys": ["down", "down", "left", "left", "left", "left", "left"], "at": [2, 0]},
  "moves": [{"layout": "letters", "from": [0, 3], "key": "down", "to": [1, 3]}],
  "delete_on_empty": "nothing"
}
```

(The rows above are an illustration of the shape, not Netflix's grid.)

| Field | What it says |
|---|---|
| `app`, `status` | The gateway's app key, and `draft` until reviewed; `reviewed` needs `reviewed: {date, room}` (the room word, never a name) and the file named `<app key>.json`. Only reviewed maps are loaded. `synthetic` is the test example and nothing else. |
| `layouts` | Each layout's rows **as on the screen**, left to right. A cell is one character (lower case when `fold_case`), `SPACE`, `DELETE`, `CLEAR`, `SEARCH`, `OTHER` (a key nobody selects: a microphone), `PAGE:<layout>` (switch to numbers and back), or `null` where there is no key. A word repeated in adjacent cells is one wide key. |
| `start` | Where the highlight is when the app's search screen has just been opened, after `keys` (the key or keys that put the focus on the grid from there; usually none). |
| `edges` | Per direction, at the grid's edge: `stop` (nothing moves), `wrap` (the other end of the same row or column), `leave` (the highlight goes to the results, the menu: never pressed there). |
| `wide` | Moving up or down off a wide key lands under the cell the cursor came in by (`remember`) or always under its first cell (`first`). |
| `moves` | Moves that were watched and that the rows alone do not give: from this key, this arrow lands on that cell, `stay`, or `leave`. Holes and shorter rows are "not known" until stated here, and never used until then. |
| `home` | Arrow keys that end on one known key from **anywhere** on the start layout (possible when edges stop). Checked by the loader from every key. Optional. |
| `switch_lands` | Where the highlight is after a `PAGE` key showed a layout (default: the same row and column). |
| `key_ms`, `select_ms` | The least time to the next key after an arrow, after Select. 250 (the lane's own interval) to 1000 / 2000. |
| `delete_on_empty` | `nothing` only when DELETE on an empty line was watched to do nothing; default `unknown` (never pressed blind). |
| `finish` | `SEARCH` when the app needs its search key pressed after the last letter. |

Schema: `tv_grid_map` in `protocol/schemas/tv-grid-v1.json` (generated validators); the loader
(`gateway/tv_grid.py`) also refuses a map whose keys cannot all be reached from the start, whose
layouts have no way back, or whose `home` keys do not end where they say. The SYNTHETIC example,
`gateway/tv-grids/SYNTHETIC-example.json`, shows every field; it is made up and is never loaded
by a gateway.

## Before the session

1. Choose the app and the room's TV, and make sure nobody else is using it.
2. Dry run on the computer, no TV: `tools/ops/tv-grid-key ROOM up` prints what it would do.
3. The gateway host is reachable and the room has the six mapping keys (`up`, `down`, `left`,
   `right`, `ok`; `back` is optional and never used by the checklist).

## The session (about a quarter of an hour for one app)

1. **Draft, by eye (3 minutes).** The watcher opens the app's search screen with the remote and reads
   the grid out row by row, left to right: the letters, the wide keys, what is at the ends, which
   key is highlighted. Write `work/tv-grids/<app key>.json` (`status: draft`, a cautious
   `key_ms: 500`). `work/` is not in Git.
2. **The checklist, from the draft.** `tools/ops/tv-grid-session plan DRAFT.json` prints the
   numbered steps (29 for the example grid, about 150 keys; a one-layout grid is nearer 18).
3. **Walk it (10 minutes).** `tools/ops/tv-grid-session run ROOM DRAFT.json --send`. For each
   step the script **announces** the keys and what the draft expects, waits for Enter (**START**),
   sends the keys one at a time through `tools/ops/tv-grid-key` (a second apart), says **END**,
   and asks what was seen. Enter means "as expected"; anything typed is recorded and **stops the
   session**. The steps, in order:
   - *start*: nothing sent. Is the line empty, and the highlight on the draft's start key?
   - *rows*: each row walked once, back and forth. The watcher says the keys the highlight passes.
   - *edges*: one press against each edge. Stop, wrap, or leave? A press that **leaves** the grid
     is announced as such and followed by the one key back.
   - *wide keys*: onto each wide key and off it again: which column does it hand back?
   - *stated moves*: each `moves` entry, pressed once.
   - *select*: Select on a letter (it appears; the highlight stays), on SPACE, on DELETE (one
     character goes), DELETE on the empty line only if the draft claims it is harmless, CLEAR.
   - *pages*: each page key, the other layout's rows, and the way back.
   - *home*: from the far corner, the home keys end on the home key.
   - *reopen*: nothing sent. Leave search and open it again: empty line, start key?
4. **A surprise.** The script has stopped. The watcher says where the highlight is. Correct
   the draft (a `moves` entry, an edge rule, a row) and, once the highlight is back where
   the stopped step begins, resume with `--from N`. Never by pressing keys to "get back".
5. **The typing test (2 minutes).** The engine itself types a word, through the same lane code
   the gateway runs, before anything is wired or installed. On the gateway host, as the
   gateway's account, with the draft and `tv_grid.py` of this revision copied beside the
   installed gateway code:
   `python3 tv_grid.py type DRAFT.json "example" --tv-config ROOM/tv.json` is a dry run (the keys
   and the time); with `--send`, announced and on the watcher's START, it makes the one Home Assistant
   read and the one read of the TV, sends the keys once each and prints the result (never the
   line). The watcher says what the app's line shows. If a letter is missing or doubled, raise
   `key_ms` / `select_ms` by 100 and, after the line is cleared, try once more; three tries at
   most. Then one word that needs the other layout, if the grid has one.
6. **Review.** The session record (`DRAFT.session.json`, keys and the watcher's words only) and the
   draft are read through once together; then `status: reviewed`, `reviewed: {date, room}`, the
   file moved to `gateway/tv-grids/<app key>.json` and committed.

The watcher holds the TV's remote, reads the screen, and says "start" and what they saw.

## The one-key helper

`tools/ops/tv-grid-key ROOM KEY` is a **dry run**; `--send` sends that one key, once. It uses the
gateway's own key path: on the gateway host the fixed program imports the installed gateway's
`tv.py`, reads the room's private `tv.json`, checks the key against `tv.KEYS` and the room's
configured keys, makes one Home Assistant state read (the TV must report on) and one
`remote.send_command`. A failed request is NOT CONFIRMED and is never resent; two keys are never
closer than half a second. It prints no token, entity or address. It is a separate process from
the running gateway: nobody presses the tablet's remote while a session key is being sent.

## Undo

A map is a file. A draft is deleted; a reviewed map is reverted in Git and the gateway code
refreshed. Nothing is changed on a TV by mapping it.
