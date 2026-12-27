# Making a room or a new layout

**A new room needs no QML.** Use one of the general layouts (`twolamps`, `seasonal`, `manylights`, `household`) and
the room's own description: [runtime/surfaces/README.md](../../runtime/surfaces/README.md), "A layout and a room". This page is for someone who wants a
room to *look* different: a new layout, or a new component for all of them.

A feature is built once as a component (behaviour and states) and drawn by each layout in its own style. Behaviour lives in
`runtime/presenters/` and `runtime/system/`; a layout only gives colours, art and places.

## The order of work

1. **Draw it first.** Mock up every state, not only the good one: off, sending, not confirmed, syncing, offline, not there.
2. **Colours and art.** Every colour a `Tokens.qml` writes as hex is also in [tokens.json](tokens.json), under the same name
   (`tools/test_tokens_agree.py`); `Tokens.qml` is the source. Glows and backgrounds are PNGs made by the layout's `assets/generate.py` with the
   shared drawings of `tools/surface_assets.py`, never runtime blur or shaders: the tablet draws on its processor.
3. **Contract before control.** A control that needs something new from the gateway gets its message first (`protocol/`), with its
   failures. Raise the runtime's limits and install that before any gateway sends more: a tablet ends the session at a frame over its limits.
4. **Look at every state.** `tools/look.sh LAYOUT` opens it on a computer, `runtime/simulator/render.sh` renders every state. Neither says anything about a
   tablet's touch, speed or graphics chip.
5. **Tests** in `runtime/tests/`: each control appears only with its binding, sends one command at a time, resends nothing, and sends nothing
   while offline or covered.
6. **Install with an undo,** then try it on the wall ([deployment.md](../deployment.md)).

## Rules every component follows

- **Unknown is never Off.** Offline and syncing show a dash and a flag, never a false state.
- **One command at a time** across lights, scenes, levels and colours; the others wait, dimmed. Nothing is queued while offline or
  covered, and nothing touched then is sent later. At most one bounded second attempt, made by the gateway.
- **Scenes are whole-room.** A scene sets every light of the room, whatever its brand, and All off turns off the whole room. The
  level control may still address a group of lamps with one command.
- **Device controls are shared,** never rebuilt in a layout: the bolt, the battery and the settings gear sit in every top bar, and the
  gear opens the shared Display sheet (`runtime/system/`).
- **Calm.** One big control per kind of light, colours behind a single row, nothing shown twice.
- **Interface, not report.** Labels, values and states; no instructions on the screen.
- **Motion** only for transitions of 180 ms or less, and a bounded indicator while something is in progress.
- **Touch targets** are at least 48 logical pixels, most 52 to 64. The one exception is the TV keyboard: 35 × 52 on a 39 px pitch, with
  the touch area over the gaps.

The rules about waking, the resting screen and what a presenter decides are in [runtime/surfaces/README.md](../../runtime/surfaces/README.md), "Rules a pack keeps".

## What is there to use

| Component | Where | From | States |
|---|---|---|---|
| Shell: top bar, navigation, sheets, layers | `runtime/system/frame/SurfaceFrame.qml` | all presenters | one order of layers for every room |
| Connection badge | `runtime/system/frame/LinkBadge.qml` | `ConnectionPresenter` | live, syncing, offline |
| Wake screen and touch shield | `FrameWakeScreen.qml`, `WakeShield.qml` | `WakePresenter`, `PowerPresenter` | covers a start or a wake until live, for ten seconds at most |
| Display sheet | `runtime/system/DisplaySheet.qml` | `screenBrightness`, `speaker`, `PowerPresenter` | brightness and volume, each written once on release; not available; not applied |
| Light, level, colours | the layouts' own tiles and rows | `LightPresenter`, `GroupPresenter`, `RoomLightsPresenter` | on, off, sending, not confirmed, syncing, offline |
| Scene | the layouts' own | `ScenePresenter` | idle, active, sending, not confirmed, not available |
| Hold a scene to save the room | `HoldArea`, `HoldRing`, `HoldOutline`, `SaveSheet`, `SaveHint` | `SceneSavePresenter` | not offered (a hold is a tap), held, asked, saving, saved with undo, not saved |
| TV remote and apps | `TvRemote.qml`, `TvApps.js` | `TvPresenter` | sent, refused; a ring on the app in front |
| TV keyboard | `TvKeyboard.qml` | tv-text-v1 | typing, sent, not confirmed, no text box, TV off |
| Find a title | `TvSearch`, `TvTitleSheet`, `TvTitleArt`, `TvTitleHold` | `TvTitlesPresenter` | see [runtime/surfaces/README.md](../../runtime/surfaces/README.md) |
| Doorbell | `DoorbellCard`, `DoorbellCall`, `DoorbellBanner` | `DoorbellPresenter` | ring, clip, call connecting, live, failed, a person seen |
| Weather | `runtime/surfaces/manylights/WeatherCard.qml` | `WeatherPresenter` | now and three days; its age when stale; gone after six hours |
| Groceries, the whole house | `runtime/surfaces/household/` | `GroceriesPresenter`, `HousePresenter` | see their contracts in `protocol/` |

A component that a second layout needs moves to `runtime/system/` and takes the layout's `Tokens` as `theme`. It's never copied.

**What a shared part reads from `theme`:** `text`, `textMuted`, `accent`, `accent2`, `amber`, `red`, `fade()`, `renderType`, `display`, `mono`, `mark`,
`motionMs`, `monoTracking`, `markRing`, `markInk`, `markFill`, and `icons` (`"dark"` for a light layout). `BaseTokens.qml` gives the
defaults; a layout's `Tokens.qml` is `BaseTokens { … }` with its own colours. `T`, `Mono`, `Mark` and `Track` are one-line wrappers of `FrameText`, `FrameMono`, `FrameMark` and `FrameSlider`.

## Looks today

| Layout | Look | Accent |
|---|---|---|
| `twolamps` | dark, burgundy glow | rose `#E8A0BF` |
| `seasonal` | dark, teal glow | teal `#4ECDC4`, ice `#7EC8E3` |
| `manylights` | light | rose `#D4377A` |
| `household` | dark or light, chosen on the tablet | ice `#7EC8E3` |

All use DM Sans, Space Mono for labels and Josefin Slab for the mark, on 400 × 640 logical pixels.

## Learned the hard way

**Drawing**
- A tablet locked up its graphics chip under the first deployment. Everything draws in software, and an off-screen test is never evidence about the chip.
- Without layers, the software renderer fades each part of a card by itself, and what's behind shows through a photo. Fade a picture with a veil, not with opacity.
- Qt resolves a url where it's used, not where it's written. A layout passes `Qt.resolvedUrl("assets/…")` to a shared part.
- A picture that changes several times a second gets its own signal, and two images loaded in turn, the hidden one shown only once ready.
- For a refactor that shouldn't change the look, render every state before and after and compare them pixel by pixel (`tools/checks/compare-pictures.py`), on an idle machine.

**Touch**
- A control that sticks out of its parent gets no touches on the part outside. Put controls at the screen's edge at the surface's level.
- A Repeater's tiles all sit at 0, 0 until the grid is laid out. A test must wait for that before it taps.
- When a list is redrawn under a finger it must keep its place: change rows by id, and only when the rows themselves change.
- A key that a change removes mustn't be the one that finishes the job.
- A control on the resting screen acts on the first tap, and that screen must outlive the finger. Test a long press and a run of taps through every change of screen.
- Look a part up by name inside the page it belongs to: two pages may have one of the same name.

**What the screen says**
- Home Assistant's on or off for a TV can trail the TV by 20 seconds or more, and a TV that is "on" may be showing its screensaver. It's a label, never a gate:
  send the tap, let the gateway ask the TV, and say a refusal in a few words.
- A device that doesn't answer isn't off. Mark it and send taps anyway; the person can see the device, the panel can't.
- Any "…ING" label has a limit and ends on evidence.
- "Opened" is a past fact, with its time. Nothing here can read what a TV shows, so never write "playing".
- Something a person sends always gets an answer. Test each one with the tool behind it missing and the disk refusing.
- A list shows that it goes on: cut the last row at the edge, and give the count in words. Long text folds, and can always be opened.
- A notice covers nothing a person is using. Only a ring takes the screen.
- Rows say what differs, not what's the same.
- One list, and one meaning for each control. Before a key that changes many things, ask how a person takes it back.

**Behaviour**
- A step that only improves the odds gets a fallback and then gives way: the action the person tapped is sent. A better path that fails falls back to the plain one.
- When a tap needs a step first, such as the TV being on, do the step instead of naming it.
- Keeping the panel awake is a lease the other side ends, so a crashed interface can't empty the battery.
- State a person relies on is kept outside the interface's memory, with an age limit: an update restarts the interface.
- Count each idle time from when its condition began. A tablet lifted off its charger mustn't go dark for the minutes it spent there.
- The volume slider's top is what the loudspeaker may be given, a fact about the device. It's kept in the runtime.
- When a binding gets a second instance, test addressing the second one from end to end.

**TVs and doorbells**
- Apps don't open through Home Assistant on the Samsung TVs we tried. The TV's own local interface (port 8001) opens them and says which is in front.
- Streaming apps give no title to anyone. The app in front is the most that can be shown.
- A helper app that stays in the background slows the TV's menus. Keep it short-lived.
- Google's interface takes no sound for a Nest doorbell. A call is listen and watch.
