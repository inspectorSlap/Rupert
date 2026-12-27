# The launch table

`launch-table.json` is the list of forms the helper app on a TV may launch: one row per form that
opened a title on a TV **with a person watching**. The gateway (`gateway/tv_launch.py`,
`gateway/tv_titles.py`) and the helper (`tv/helper/`, which is built with the same rows) build a
launch from a row and an id and from nothing else. A tablet sends only a ref
(`protocol/tv-titles-v1.md`); a job names only a row and an id; the helper refuses a job whose
table tag is not its own. The tag names only the TV family's part of the table (its line of
`families`, and the rows enabled for it), so a row tried or enabled for one family's TV never
makes another TV's installed helper stale.

Why this strict: an id the app did not have, and a guessed form, each left a TV needing a power
restart ([what was seen](../../docs/tv-titles-proven.md)).

## A row

| Field | Meaning |
|---|---|
| `row` | the row's key; what a job names |
| `app` | the service's app key (tv-keys-v1), what a tablet is shown |
| `target` | the Tizen app id the helper launches |
| `operation` | one of the two operations that were proven |
| `data` | the launch's data items, with slots: `%ID%` is the whole id, `%1%`…`%9%` a group of the id pattern |
| `id.pattern` | what the id must match entirely; `id.source` says where a catalogue has it |
| `stop_first` | `null`, or how the app is stopped first (`dial-delete`: `DELETE :8080/ws/apps/<name>/run`, 200 required) and how long to wait after it |
| `then` | what the TV does next: `plays`, `opens-title`, `asks-profile`, `may-sign-in` |
| `from` | the app's state at the attended test: `not-running` or `stopped` |
| `proven` | the date, the record and what was seen |
| `enabled_for` | the TV families the row is switched on for |

Whatever a pattern allows, an id is made only of `A-Z a-z 0-9 : / ? & = . _ # , + ~ -`
(`tv_launch.SAFE`): it can never end the string it is put into.

## Rows today (proven on a 2024 Samsung TV)

| Row | App | Stopped first | Then |
|---|---|---|---|
| `prime` | Prime Video | no | opens the title |
| `youtube` | YouTube | no | plays |
| `hulu` | Hulu | no | asks who is watching |
| `hbo` | HBO Max | yes | asks who is watching |
| `hbo-video` | HBO Max, an episode address (`/video/watch/`, most series) | yes | asks who is watching |
| `netflix` | Netflix | yes | plays |
| `plex` | Plex, its own catalogue | no | plays |
| `disney` | Disney+ | no | may ask to sign in |
| `plex-library` | Plex, a library server of the household's account | yes | opens the title |

Every row but the four stopped first was proven with its app **not running**; what each does
to a running app is part of that row's attended test through the production chain.

## Adding or changing a row

1. The form is studied first, never guessed on
   a TV in use.
2. One attended attempt on the TV, the app stopped first, with an id read the same day from the
   service's own catalogue for this region. After an attempt that ends in an error nothing more
   is sent until the person at the TV says it works again.
3. The result goes into [docs/tv-titles-proven.md](../../docs/tv-titles-proven.md); the row is written with that record, its
   pattern as narrow as the ids seen, and `enabled_for` that TV's family only.
4. `python3 tools/codegen/generate.py --check`, `gateway/test_tv_launch.py`; then every TV's
   helper whose family's part changed is rebuilt (`tv/helper/build.py`): a helper built from
   other rows refuses every job. `tag_for(family)` says which changed.

A row is switched off for a family by taking the family out of `enabled_for` (the gateway then
opens the app only, and the helper no longer carries the row after its next build). Another TV
model is another family: nothing proven on one is switched on for another without its own
attended test.
