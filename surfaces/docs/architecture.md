# Architecture

How Rupert Surfaces works. How to build one is in [build/](build/README.md); how a change gets to the Pi and the
tablets in [deployment.md](deployment.md).

## In one picture

```
 tablet (Linux, Qt 6)                         Pi                                 devices
 ┌──────────────────────────┐   TLS, per-   ┌─────────────────────────┐  REST/WS ┌──────────────┐
 │ pack (room's QML screens)│   device      │ gateway instance (room) │ ───────► │ Home         │──► lamps
 │ runtime/system (shared:  │   credential  │  server.py: transport,  │          │ Assistant    │──► Lutron hub
 │  brightness, battery,    │ ◄───────────► │  contracts, pacing,     │ ◄─────── │ (container)  │──► Samsung TVs
 │  doorbell, TV remote)    │   frames      │  ledger, display cache  │  events  │              │──► Nest doorbell
 │ main.cpp + transport.cpp │               │ adapters: lighting, tv, │          └──────────────┘
 │ appliance: session,      │               │  room_lights, doorbell, │
 │  watchdog, power policy  │               │  doorbell_call, home data
 └──────────────────────────┘               └─────────────────────────┘
```

- **The tablet never talks to devices.** It shows what its gateway sends and sends bounded
  actions back. It holds one credential, for its own room's gateway.
- **The gateway owns authority:** which actions a tablet may send (fixed allowlists), pacing (one
  Cync group command, one bounded second attempt, TV keys on their own rate-limited lane, never a
  TV poll: a TV is asked whether it is on only for a tap that needs to know, and one app request
  is held across a power-on for one second attempt), and an action ledger (SQLite) so nothing is
  replayed.
- **Home Assistant is the only place that runs routines** (an evening shutdown, scenes' device
  calls).

A new house (`gateway/install_new_house.sh`, not run on a new Pi yet) has no first gateway: its
`rupert-gateway` unit runs nothing and only holds the rooms together, as after `--adopt-existing`. What each piece
is, who calls whom and what works when one is down: [build/1-overview.md](build/1-overview.md).

## Rooms

One gateway for each room, all from the same code in `/opt/rupert-gateway`, each with its own port, settings, Home Assistant login and tablets. An
invented house, as in [build/](build/README.md) and `gateway/examples`:

| Room | Tablet | Gateway | Contracts in use |
|---|---|---|---|
| Kitchen | SM-T380 | `rupert-gateway-kitchen` :9444 | room-lights, tv-keys, doorbell, home-data |
| Den | SM-T380 | `rupert-gateway-den` :9445 | room-lights, tv-keys, scene-save |

A gateway can also serve a screen that isn't one of these tablets, over the same protocol. Scenes are whole-room (every light in the room, dimmers included); All off
takes the whole room; never grouped by brand.

## Contracts

Each is a versioned message family in `protocol/`, with one schema that generates the Python checks, the C++ limits and the shared test frames
([protocol/schemas/README.md](../protocol/schemas/README.md)).

| Contract | What |
|---|---|
| `development-transport` | framing and sign-in |
| `light-actions-v1`, `light-groups-v1`, `room-scenes-v1` | the first way to show lights: one light, a group of lamps, scenes |
| `room-lights-v1` | every light and scene of a room; the one for new rooms |
| `room-names-v1` | what a room calls its lights, scenes and TV, for the general layouts |
| `scene-save-v1` | a scene held on a tablet becomes the room as it is: one state file per room, shared by every gateway that shows the room |
| `tv-keys-v1`, `tv-app-v1`, `tv-text-v1`, `tv-grid-v1`, `tv-titles-v1` | the TV: remote, apps, typing, typing on a letter grid (built, not connected to a page), finding a title |
| `doorbell-v1`, `doorbell-call-v1` | the ring; listening and watching |
| `home-data/weather-calendar-v1`, `home-data-v1` | the weather: from Rupert's Home agent to the Pi, and from the Pi to a tablet |
| `groceries/house-groceries-v1`, `groceries-v1`, `groceries-shops-v1`, `groceries-cart-v1` | groceries, the same two ways |
| `house-v1` | every room's lights and each TV's off on one tablet |
| `recipes-v1` | recipes, kept by their own service on the Pi (`recipes/`, a page on the home network at port 9459). Connected to Home, it sends him a copy ([`house-recipes-v1`](../protocol/house-recipes-v1.md)) |
| `comms-v1` | messages and voice notes between tablets. The service behind it isn't in this repository; without it a tablet never shows them |
| `rupert-surface-integration-v1` | a status feed from another agent; nothing uses it now |

## Code map

| Path | What |
|---|---|
| `gateway/` | the gateway (`server.py`: sessions and dispatch; `room.py`: the room description, `--room room.json`; `capabilities/`: one module per capability, its contract, reads and handlers; one module per adapter), its installers and tests |
| `gateway/home-assistant/` | Home Assistant container setup, Cync repairs, maintenance tools |
| `runtime/` | the Qt runtime: `main.cpp`, `transport.cpp` (the session and one decoder per contract), `capabilities.cpp` (one model per capability, by name), `model.cpp`, presenters, `Main.qml` |
| `runtime/system/` | shared system UI every room uses (status, doorbell, TV remote, display sheet) and the shell every pack is (`frame/SurfaceFrame.qml`) |
| `runtime/surfaces/` | room packs (screens per room); how to make one in [layouts/](layouts/README.md) |
| `runtime/appliance/` | on-tablet session, watchdog, power policy, installers and upgrades |
| `runtime/simulator/` | desktop simulator with a fake transport |
| `protocol/` | contracts and their schemas |
| `pi/` | Pi host setup: `bootstrap/` builds one, `firewall/` |
| `hardware/` | tablet image sources and fixes, per model |
| `provisioning/` | build-input inventory and checks |
| `tools/` | deploy, ops, checks, probes |
| `docs/` | this documentation |

## Tablet runtime

greetd starts the appliance session as an unprivileged user; `session.sh` reads the unit's
settings in `/etc/rupert-surface/` (room, renderer, enabled features) and launches the runtime with
the room's pack; it also hands the runtime the unit manifest itself (`--unit`),
with the flags made from it as the fallback. `rupert-surface-watchdog` restarts it on a stale heartbeat; `rupert-surface-power`
dims after 2 minutes, turns the panel off after 5, and lets the battery suspend after 10 (never on
mains). Rendering is software (OpenGL locked the GPU on the SM-T385). One manifest per
tablet, `unit.json`, names its room, gateway and features; `--switch` changes it to turn a tablet into another room.
