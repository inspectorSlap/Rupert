# Surface packs

A surface is the whole experience for one tablet location. Each pack is a folder of trusted,
bundled QML with its own tokens and pre-rendered images. How to make a new one:
[docs/layouts/README.md](../../docs/layouts/README.md).

```
runtime/
  Main.qml            shell: owns the window, loads one pack
  presenters/         shared logic: what every state means
  system/             shared system controls for every pack: top-bar bolt, battery and
                      settings gear (SystemStatus.qml) and the Display sheet (DisplaySheet.qml);
                      the TV remote, its keyboard, and the TV's titles: the Search page
                      (TvSearch.qml), its title sheet (TvTitleSheet.qml) and a title's picture
                      (TvTitleArt.qml)
  system/frame/       the frame every pack shares: BaseTokens, text, label, mark, slider, wake
                      screen, wake shield, link badge, navigation; a pack's T, Mono, Mark,
                      Track and WakeScreen are one-line wrappers giving it the pack's Tokens
  system/frame/SurfaceFrame.qml  the shell every pack's Surface.qml is: presenters, top bar,
                      navigation, Display sheet, idle, wake and doorbell layers, wake shield
  surfaces/legacy/    the interface that shipped before packs (the default)
  surfaces/twolamps/  a layout: two lamps and a ceiling, four scenes, a TV (Surface.qml, Tokens.qml,
                      manifest.json, assets/)
  surfaces/seasonal/  a layout: the same room with a second row of scenes for a season
  surfaces/manylights/  a layout: many lights in areas (room-lights-v1), Home, TV
  surfaces/bedroom/, familyroom/, kitchen/  one room each: a layout and that room's own names
  surfaces/household/ Rupert.Home: groceries (groceries-v1), every room's lights and TV off (house-v1); light and
                      dark (`twoLooks` in its Tokens; the choice is runtime/appearance.h's, made in settings)
  fonts/              bundled fonts, licences, PROVENANCE.md
  simulator/          fixture-backed desktop simulator (never deployed)
```

## A layout and a room

`twolamps`, `seasonal`, `manylights` and `household` are layouts. They hold no room's name: the room, its lights and
where they go, its scenes and its TV come from the room's settings on its gateway, through `presenters/RoomNames.qml`
([room-names-v1](../../protocol/room-names-v1.md); many lights through room-lights-v1, the household through house-v1).
A new room is a layout, the unit feature `room-names` and the gateway's room file: no QML.

A pack that is one room is a few lines: a layout with a `preset` of that room's names. What the preset gives is used;
what it leaves out comes from the gateway. `bedroom`, `familyroom` and `kitchen` are such packs, so tablets assigned
to them need no setting.

## Rules a pack keeps

- A pack styles; presenters decide. A pack never reads `lights` rows or status prose.
- Presenters take their binding from the runtime's capability registry by name
  (`capabilities.capability("tv")`, runtime/README.md "Capabilities, by name"); the names below
  are each capability's properties.
- A light whose state is not known is never drawn as off. Rows kept from an earlier session
  are not live truth.
- One command at a time, never resent. A new tap is a new request.
- A control is created only once its binding reports it available: the level slider from
  `lightGroups`, scene pills from `scenes` (both `light-groups`), the TV tab from `tvs` (`tv`),
  power timings from `screenBrightness`. A runtime without a binding, or a gateway that has not
  qualified the capability, shows nothing for it. Once shown, a control stays in place for the
  session and is disabled, not removed, when the link drops.
- One command at a time across lamps, level and scenes. TV keys are a separate lane: a key is
  sent once, a refusal is shown, nothing is queued or repeated in QML.
- A TV button exists only for a key the gateway lists. Unknown power or mute is never drawn as
  off, and a toggle is used only when the state is unknown and the TV lists one.
- The weather is RupertHome's (home-data-v1), through the frame's one `WeatherPresenter`. Stale
  weather always carries its age, and after six hours it is not shown.
- The alarm has no binding yet. It appears only where the simulator's `fixtures` object
  supplies it, and device builds contain no fixtures.
- No timers that stand in for power policy. Idle screens follow the power daemon's phase,
  read from `screenBrightness.phase`; without that binding, or when it is unknown, no idle
  screen appears.
- The touch that wakes the panel never reaches a control. A shield takes every touch while
  the panel is dim or off, and stays until a short settle time has passed and no touch is held.
  The same shield is up whenever `panelWindow.exposed` is false: a window that is not on
  screen takes no command, whatever the power phase says.
  One exception: controls drawn on the idle screen itself. A pack
  that has them gives the frame `idleControls(x, y)` and `idleTab`, and its idle screen says `held`
  while one is pressed. Those touches act at once, only while the panel is dimmed (never while it
  is dark) and only once the idle screen has been up for 600 ms. The idle screen then stays until
  the finger is lifted and a moment after, and the tablet wakes on `idleTab`, which must have the
  same controls in the same places. The kitchen does this with its scene and TV strips.
- Connection state comes from `connectionPhase` (capability `system`) and nothing else. No presenter keeps
  time to guess at connectivity.
- A wake screen may cover a state the surface is about to leave, and only that. From start-up
  or from the panel being shown again, until the first live data, `WakePresenter` lets a pack
  show its mark instead of OFFLINE flags. It is bounded: ten seconds with the link down and
  the true state shows; a link that was live and stays live for three seconds ends it; a link
  that drops at any other time is shown at once as what it is. Its one timer can only shorten
  how long the truth is covered; it decides nothing about the connection. The wake screen takes
  every touch through the wake shield and nothing touched then is sent, then or later.
- No runtime blur or shadow effects, no perpetual animation. Soft gradients and glows are
  PNGs made by the pack's `assets/generate.py`. The wake screen's turning arc is one small
  image and runs only while that screen is up, so never longer than its limit.
- A charging mark means current is flowing into the battery (`battery.charging === true`).
  A charger that is plugged in but not charging, or a tablet that cannot say, shows none.
- Text is plain text. Fonts and images are bundled; nothing is fetched.
- `manifest.json` describes a pack. Its `privilege` is presentation metadata and grants
  nothing: the gateway authorizes by device identity.

## The TV's titles: the SEARCH page (tv-titles-v1)

Find a title, open it on the room's TV, and see what was opened from this room.
Contract: `protocol/tv-titles-v1.md`.

- **Who owns what.** The frame owns the presenter (`titles`, `presenters/TvTitlesPresenter.qml`:
  what every state means), the Search page's keyboard (`findKeyboard`, `TvKeyboard.qml` in
  `mode: "find"`, docked above the navigation in an item that ends there) and the title sheet.
  A pack gives the frame its TV (`television`) and the TV's name (`tvName`), adds a page named
  `search` to `tabs` when `titles.present`, places `TvSearch { theme; titles; keyboard; tvName }`
  in its content area, and hands `titles` to its `TvRemote` for the card. Nothing else.
- **Only with the capability.** `titles.present` latches once the runtime advertises
  `tv-titles` (unit manifest feature, only with `tv`), the TV is reported and the gateway has
  sent this TV's titles. Without it a pack is exactly as before: no page, no keyboard, no card.
- **SEARCH tab.** The search line and the X that clears it sit under the two tabs, clear of the
  top bar. The keyboard's bar is always there above the navigation; arriving at the tab raises
  the keyboard by itself, and so does an answer with nothing to show (none found, can't
  search). It edits the line on the tablet; nothing typed goes to the TV. FIND sends one search
  (2 to 80 characters), never one per letter, and lowers the keyboard. The results are every
  title the gateway sent (at most thirty, those on the household's services first) in a list
  that is flicked: five rows whole above the keyboard's bar, the next peeking in, and a slim
  mark in the right margin saying where the list is. A flick of the results lowers the
  keyboard; its bar or the search line raises it, and the list then ends at its top edge. A
  result is one button and opens its sheet; a title none of the household's services has is
  dimmed and is not a button.
- **Title sheet.** One row per household service that has the title, saying what a tap does
  from the offer's own field (`link`): OPENS THE TITLE, or OPENS THE APP · NOT AT THE TITLE with
  a hollow mark. A tap sends one open, once, and shows the TV page. The description shows three
  lines; when it is longer, MORE shows all of it and LESS folds it again (the text and the word
  are one control), and what is under the title scrolls when it is taller than the sheet. No
  description shows nothing. Closes on its ✕, a tap outside, the panel dimming and leaving the
  page.
- **The TV's on / off label holds nothing back.** A result's service row, a recent and an app
  tile are sent whatever the TV's row says (Home Assistant's label can trail the TV by 20 s or
  more; the gateway asks the TV itself at each tap). If the TV really is off the answer is
  `refused`, `tv-off` and the card says TV IS OFF in amber. Only no gateway session, or a TV the
  gateway does not report, dims the page.
- **The hold.** After an open the gateway could not confirm it holds every later open
  (`tvTitles.held`, or an open answered `refused`, `held`). The pages then show one notice
  (`system/TvTitleHold.qml`): LAST OPEN WASN'T CONFIRMED, "If the TV is working normally, carry
  on.", and one button, TV IS WORKING, which sends one `tv_title_resume`. It sits under the
  tabs on both tabs and above the rows of the sheet; titles are dimmed and no open is sent
  while it shows; searching, removing and the pinned apps go on. It goes when the gateway sends
  its state without `held`. An open that came back held returns the surface to the Search page.
- **RECENTS tab.** Headed by the room's TV. Three tiles in a row, two rows in view and more a
  flick away: the TV's pins first (tv-app-v1), then titles that are kept, then newest first. A
  tile is the thumbnail, or the service's app mark when there is no art, with the name
  underneath, year and kind, and when. A tap opens it again; press and hold shows REMOVE only,
  and a tap anywhere else puts it away.
- **Opened from here.** The TV page's card says OPENING · service, then OPENED FROM HERE ·
  service · time with the title and its thumbnail, or an amber word for ten seconds when the
  open did not go. It is a past fact and never says playing; the gateway clears it, and it is
  never shown on a TV reported off or with the link down. Power changing and an app just tapped
  come first on the card.
- **Pictures.** Drawn only from the presenter's map of pictures the runtime holds
  (`image://tv-title/<handle>`); a picture is asked for when it is about to be drawn: only for
  rows in view and two beyond each end (`TvTitleArt.near`), at most four out at a time, each
  handle once in a session, and a row flicked past before its turn is not asked for. No
  address reaches a page and the tablet fetches nothing. Every place draws its box first; the
  service's app mark stands in until a picture arrives, and for good when there is none.
- **Never.** Nothing is sent while the link is down or kept for later; an open is not sent to a
  TV reported off (searching still works); nothing is sent twice; a tablet sends back only a
  ref the gateway gave it.

## The shell: SurfaceFrame

A pack's `Surface.qml` is `SurfaceFrame { ... }` (`system/frame/SurfaceFrame.qml`) and gives only its
room: its presenters (lights, groups, scenes, room lights, TV) and `Capabilities`, its pages as
the frame's children, `tabs`, `idleScreen` and `wakeScreen` (Components), and its look. The frame
owns, the same way in every room, the connection, power, wake, battery, clock and doorbell
presenters (`connection`, `power`, `wake`, `cellState`, `clock`, `doorbell`), the top bar, the
navigation with `tab` and `settingsOpen`, the Display sheet, and the layers, bottom to top:
background, the pack's pages, navigation (z 0); the TV keyboard and the Search page's keyboard
(4); the title sheet (4.5); Display sheet (5); top bar and the doorbell's person pill (6); idle
and wake screens (10); ring card (10.5); call (10.6); wake shield (11).

No layering is a pack option. Every room has the doorbell's layers, and they appear only once the
doorbell capability reports an event, so a room without it shows nothing. What differs between
rooms is look, and each is a frame option the pack sets: `background` (the bedroom and family
room's image; the kitchen's plain backdrop), the badge (`badge.liveColor`, `.offlineColor`,
`.tracking`, `.text`: the bedroom's teal and coral, the family room's time), the navigation
(`navTop`, `navLine`, `navInset`, `navItemHeight`, `navTracking`, `navIdleColor`), the sheet
(`sheetBackground`, `sheetMargin`) and the doorbell's colours (`doorbellPanel`, `doorbellLine`,
...; from the pack's Tokens where it names `surface` and `border`). A url the frame shows is
resolved in the pack (`Qt.resolvedUrl("assets/")`), never in the frame.

## Which pack loads

The device executable takes `--surface <id>`. Only bundled packs can load; anything else, or no
option, shows `legacy`, so a device that is not told otherwise is unchanged.

A pack registers through its `manifest.json`: add the folder's files and its manifest
to `SURFACE_UI_FILES` in `runtime/CMakeLists.txt` and the build generates `surfaces/packs.js`,
which `Main.qml` reads; nothing else lists the packs. The manifest's `id` must be the folder's
name and the folder must have a `Surface.qml`, or the build stops. `rupert-surface --surfaces`
and `--orientations` read the same manifests.

A pack that not every copy of this repository has is named nowhere else: its files are listed in
its own `files.cmake`, and its states in its own `render.sh`. Without its folder everything still
builds and passes.

On the tablet the id comes from the unit manifest (`/etc/rupert-surface/unit.json`) or, on the
older fallback, `/etc/rupert-surface/surface`, a root-owned file holding one
lower-case word, read by `appliance/session.sh`. It is local configuration: it grants nothing,
the gateway cannot set it, and a malformed file is ignored.

## Simulator

On a Mac, `tools/look.sh bedroom` does all of this and opens the window; saving a file under
`runtime/` opens it again with the change about five seconds later. By hand:

```sh
cmake -S runtime -B work/ruperthome/build-bedroom -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH=<Qt 6.12 prefix> -DSURFACE_SIMULATOR=ON
cmake --build work/ruperthome/build-bedroom
work/ruperthome/build-bedroom/surface-simulator --surface twolamps
```

A layout is shown with a room of the invented house in `gateway/examples` (`den`, `studio`, `greatroom`), whose simulated
gateway tells it every name; `--no-room-names` is a gateway that does not.

`--caps real` simulates what the runtime and gateway provide (two lamps, brightness and its
write result, panel phase, power timings, connection phase); `--caps all` adds the bindings
with no backend yet (level, scenes, TV) and a mock alarm.
`--tv-titles` (with `--caps all`) adds the TV's titles with the simulator's invented titles and
drawn stand-in pictures (`simulator/TitleFixtures.js`, `generate-title-art.py`); `--titles-type`,
`--titles-find`, `--titles-sheet N`, `--titles-open N`, `--titles-tab recents`, `--titles-hold N`,
`--titles-answer`, `--titles-outcome`, `--titles-art` and `--tv-power off` play each state
(`surface-simulator --help`).
`--state` takes `normal`, `pending`, `unconfirmed`, `connecting`, `offline` or `unavailable`.
`--phase dim` shows the idle screen. `--grab out.png` saves one image and quits.
With `--state connecting` or `offline` the simulator opens on the wake screen, as a device does;
`--no-wake-cover` shows the state underneath, `--wake-limit-ms` shortens the ten seconds and
`--connect-after-ms` makes the session arrive. `--charging` shows the charging mark.
`simulator/render.sh ROOM SIM OUTDIR [scale]` renders every state of a room (bedroom, familyroom,
kitchen, household, doorbell for the kitchen's doorbell, the layouts twolamps, seasonal and manylights, or a pack
with its own `render.sh`); `render-ROOM.sh` are wrappers of it.
`tools/pictures.sh OUTDIR [REVISION]` builds the simulator in the tests' container and renders every
room, and `tools/checks/compare-pictures.py BEFORE AFTER` compares two such folders pixel by pixel:
run both around a change that should not alter a screen.
For the kitchen, `--caps all` adds its room-lights binding; `--lamps none` starts with every
light off and `--lamps adjusted` with Dinner applied and the Counter changed since; `--command
scene` opens the pending states with a scene; `--state notsent` ends every request not sent;
`--mode-open` and `--tone-open` open the ceiling's mode choice and the lamp's colours.

`SURFACE_SIMULATOR` is off by default. With it off, no fixture file or simulator target is
built, and the device executable is the only output.

## Tests

`ctest --test-dir <build>` runs:

- `surface-pack-load`: each bundled pack loads in the real device executable with no fixtures
  and no QML warning; unknown assignments fall back.
- `surface-packs` (needs `SURFACE_SIMULATOR=ON` and Qt Quick Test): the bedroom pack driven
  through its real QML: one tap sends one request, pending holds, an unknown result is marked
  and not resent, a lost connection is not replayed, disconnected and unavailable lights are
  never off, each control is absent until its binding reports it, level is sent once on
  release and never turns a lamp on, a scene is active only when reported, one command at a
  time across lamps, level and scenes, TV keys are sent once and only if listed, unknown TV
  power is not off, a touch held across the wake reaches nothing, an unknown phase shows no
  idle screen, the wake screen covers start-up and a wake until the first live data and gives
  way to the true offline state at its limit, nothing touched on it is sent, and the charging
  mark appears only for a battery that reports current flowing in.
- `surface-packs` also drives the kitchen pack (`tst_kitchen.qml`) through the simulator's
  room-lights binding: nothing before the room is reported, scenes in the gateway's order and
  states, the all-lights switch, adjusted, one request per tap and per slide (on release),
  the ceiling's mode and mode correction, the lamp's colours, one request at a time, unknown
  and not-sent shown and never resent, the TV only when reported, Home with no calendar or
  recipes yet.
- `surface-packs` also drives the TV's titles through a small surface of its own, in a dark
  and a light look (`tst_tvtitles.qml`): the page only with the capability; the keyboard docked
  above the navigation and rising by itself; one search per FIND and nothing to the TV; every
  result a row, thirty listed and scrolled by a finger, the keyboard and the list sharing the
  page; the X; none found and can't search; the sheet and what each row says; MORE and LESS;
  one open, the TV page, opened from here and its clearing; every outcome's word and nothing
  resent; a recent, a service row and an app tile sent while the TV's row says off, and TV IS
  OFF when the gateway says so; the hold notice from the state and from a refused open, and
  its button's one resume; link down; recents three in a row, reopen, REMOVE only and tap away;
  pictures asked for only near view, four at a time, each once, and the app mark without one.
- `tv-titles-frames`: the runtime's decoder against the contract's shared frames;
  `title-thumbs`: what the picture provider takes and serves.
- `surface-bindings`: among the transport and binding checks, that a session ends with the
  machine's last address and reconnects at once when one returns, that a network which never
  left shortens no back-off, and that charging is read only from the battery itself.

The simulator's off-screen renders and all of these tests draw with Qt's software renderer;
none of them uses a GPU. The simulator and these tests check logic and layout. They are not evidence of touch, frame
rate, memory, wake or power behaviour on the tablet.
