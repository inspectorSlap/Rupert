# 1. What you're building

A tablet on the wall that shows one room. It's awake when you touch it, dark when you don't, and does only
this. It runs Linux instead of Android, starts straight into the panel, and has no browser, no store and no
account.

| Home | Lights | TV |
|---|---|---|
| ![The panel's first page](pictures/panel-home.png) | ![Four lights and three scenes](pictures/panel-lights.png) | ![The TV remote](pictures/panel-tv.png) |

*The real panel program, run on a computer with an invented kitchen ([part 2](2-try-it.md)).*

This page shows the finished house. **You can start with only a tablet:** at the end of part 3 it shows an invented kitchen, with everything
it needs running on the tablet itself. The Pi and Home Assistant come after that, when you want it to switch real things.

## How it fits together

```mermaid
flowchart LR
  subgraph house["Your home network. Nothing here is reachable from the internet"]
    T1["Tablet<br/>one room"]
    T2["Tablet<br/>another room"]
    subgraph pi["Raspberry Pi"]
      G1["Gateway<br/>one room"]
      G2["Gateway<br/>another room"]
      HA["Home Assistant"]
      R["Recipes page<br/>(optional)"]
    end
    D["Lights, TV, doorbell"]
  end
  subgraph cloud["Your own Google Cloud (optional)"]
    H["Rupert's Home agent"]
    X["Rupert's other agents"]
  end
  T1 -->|"asks and shows<br/>encrypted, own key"| G1
  T2 --> G2
  G1 -->|"own limited login"| HA
  G2 --> HA
  HA -->|"switches and reads"| D
  G1 -.->|"about once a minute:<br/>weather, groceries"| H
  G1 -.->|"recipes"| R
  H <-.->|"through Exchange"| X
```

An arrow points from whoever starts the conversation. Dotted lines are optional. Nothing points into the house.

### What each piece is

| Piece | What it is | What it does | Needed? |
|---|---|---|---|
| **Tablet** | An old Samsung tablet running Linux and one program | Draws one room and passes on your taps. It knows no light's address and no password but its own key | Yes, one for each room |
| **Gateway** | A small program on the Pi, one for each room | Decides what that room's tablet may see and do, checks every request, and refuses the rest. All the house's rules live here | Yes |
| **Home Assistant** | A separate open-source project, in a container on the same Pi | Speaks to the actual lights, TV and doorbell, each in its own language | Yes |
| **Raspberry Pi** | A small computer that stays on | Runs the gateways and Home Assistant, behind a firewall | Yes |
| **Recipes page** | A small web page on the Pi | Keeps recipes you send it, for the kitchen's panel | Optional |
| **Rupert's Home agent** | A program in your own Google Cloud project. Part of Rupert, not of this folder | Knows about the household: weather and groceries today | Optional |

### Who calls whom

- **A tablet calls its room's gateway,** and nobody else. It has no way to reach Home Assistant, another room or
  the internet through the panel.
- **A gateway calls Home Assistant** on the same Pi. Home Assistant tells it what changed only in answer to that.
  Two optional features make the gateway call further: typing on a Samsung TV goes straight to the TV,
  and searching for a title asks the source you chose, if any.
- **A gateway calls the Home agent,** if you have one. The Home agent never calls the house, has no
  login to Home Assistant, and can't switch anything. What it sends is shown, never acted on.
- **Rupert's other agents never talk to the house.** They reach the Home agent through Exchange.
- **Home Assistant may call its own cloud services** for some brands of light, TV or doorbell. That's between you and them.

### What still works when something is down

| Down | What stops | What still works |
|---|---|---|
| The internet | Devices whose brand needs its cloud (a Nest doorbell does). Weather and groceries stop updating | Panels, scenes and every device Home Assistant reaches at home. The last weather stays with its age, and goes away after six hours. Grocery changes are kept and sent later |
| Rupert's Home agent | The same weather and groceries | Everything else. The house doesn't notice |
| Home Assistant | Lights, scenes, the TV remote and the doorbell: the panel shows them as unavailable | The panels stay connected. Weather and recipes still show. Wall switches and the brands' own apps still work |
| One room's gateway | That room's panel says it's offline | The other rooms |
| The Pi | Every panel says it's offline and can't switch anything | Wall switches and the brands' own apps |
| One tablet | That panel | Everything else, including the other panels |

This comes from how the code is written and tested. Nobody has gone through a house switching off one piece after
another to check it.

## With and without Rupert

| | Without Rupert | With your own Rupert Home agent |
|---|---|---|
| Lights and scenes | Yes | Yes |
| TV remote and typing on the TV | Yes (Samsung) | Yes |
| Doorbell | Yes (Google Nest) | Yes |
| Recipes | Yes | Yes |
| Finding a title and opening it on the TV | Yes, off by default | Yes, off by default |
| Weather | No | Yes |
| Groceries | No | The gateway can carry them, but see [part 5](5-connect.md#weather-and-groceries) |

You don't need Rupert for any part of this guide except weather and groceries.

## What to buy

The tablet's and the Pi's prices are from US shops and news in late 2026. The small items are our guesses.

| Thing | Exactly | About |
|---|---|---|
| **Tablet** | Samsung Galaxy Tab A 8.0 (2017): **SM-T380** (Wi-Fi) or **SM-T385** (with a SIM slot). **Get the SM-T380:** it has a guided setup. The SM-T385 is for advanced users, by hand, from an untested list of commands. **No other model works**, including the other "Tab A 8.0" models of 2015, 2018 and 2019 | $65 to $170 refurbished |
| **Raspberry Pi** | **Pi 5** with 2 GB or more. A Pi 3 B also works. The scripts refuse all others, the Pi 4 and the 3 B+ included, because nobody has tried them | $78 (2 GB) or $110 (4 GB) |
| Power supply for the Pi | The official one for that model | $12 |
| Memory card | 32 GB or more, a known brand, class A1 or A2 | $10 |
| Case for the Pi, with cooling | | $10 |
| Network cable | From the Pi to your router. Wi-Fi works too. A cable is steadier | $5 |
| Charger for the tablet | A Samsung wall charger with its micro-USB cable, as the tablet came with. A computer's port or a "smart" hub won't charge it once the guard runs | $0 to 15 |
| **Data** cable for the tablet | Micro-USB. Many cheap ones only charge. If the computer doesn't see the tablet, suspect this first | $5 |
| Wall mount | A holder for an 8-inch tablet that leaves the **back open** | $10 to 25 |
| Or a stand | For a desk or a counter: [two to print yourself](../../hardware/stands/README.md), for the SM-T380 | About 350 g of plastic |
| Keyboard and screen for the Pi | Borrow them, for the case where you lock yourself out | |

One room comes to roughly $200 to $350. A second room needs only another tablet, charger and mount.

**A computer.** Making the tablet's system needs a 64-bit **ARM** computer with Docker, 6 GB of memory for
Docker and 20 GB free: a Mac with Apple silicon, or an ARM Linux machine. An ordinary Intel or AMD PC can do
part 2 and the Pi's own steps in part 4, but can't build the tablet image. Windows isn't covered.

**Accounts.** None for lights that Home Assistant reaches directly. Home Assistant's own page for your brand
of light or TV says what it needs.

## Check a tablet before you pay

1. **The model.** It's printed small on the back, near the bottom, and it's in Settings → About tablet →
   Model number. It must read `SM-T380` or `SM-T385`, with nothing after it. Ask a seller for a photo of that
   screen. "Galaxy Tab A 8 inch" isn't enough.
2. **The battery.** Ask for a photo of the tablet lying flat, from the side. No gap, no bulge, no lifted screen.
3. **It starts, charges and responds to touch everywhere.** A cracked screen or dead strip can't be fixed here.
4. **No Google account left on it.** Ask the seller to remove theirs and reset it. If it asks for the previous
   owner's account, you can't use it.
5. **The firmware.** Settings → About tablet → Software information → Build number. The project's SM-T380s had
   the build ending `T380DXU2BRK2` (Android 8.1), and its SM-T385 `T385DXU2BRI8`. **Don't let the tablet update itself.** A tablet with
   newer firmware may work, but nobody has tried it.

**The board can't be checked from a photo.** Samsung made the SM-T380 in several board revisions, and the
charging guard starts on revision 5 only. You see it once the tablet is on your computer (part 3, step 2). Buy
from someone who takes returns, and check it before you write anything.

## Tools

| Where | What |
|---|---|
| Your computer | Docker; Python 3.11 or newer; Git; `ssh`; `lz4`; Android platform tools (`adb` and `fastboot`), 31 or newer; Rust, which builds [samloader](https://github.com/topjohnwu/samloader-rs), the tool that speaks Samsung's Download mode. Part 3 has the commands |
| For the wall | A level, a screwdriver or strips, a drill if your mount needs one |

## How long it takes

| Part | Time | Where that comes from |
|---|---|---|
| 2. Try it | Some minutes the first time, then seconds | Run on one Mac |
| 3. Making the tablet's system | About 40 minutes, then about half an hour for the panel's program and its tests. All waiting | Run on one Mac from empty storage |
| 3. Setting up an SM-T380 once the image exists | About 25 minutes, five of them with your hands. Allow an evening for your first | Measured on one of the project's tablets, set up by the script |
| 3. A day on the charger | A day | |
| 3. Setting up an SM-T385 (advanced, by hand) | Unknown. Allow a day | The project's one SM-T385 was set up by hand while its software was still being written |
| 3. The wall | We didn't record it | |
| 4. The Pi | An hour of the machine's time, perhaps an evening for you | A guess from the steps. Never run on a new Pi |
| 5. Each connection | We didn't record it | |

For a first run by a stranger, plan a weekend and expect something here to be wrong.

Next: [2. Try it on a computer](2-try-it.md)
