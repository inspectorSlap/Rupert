# Build a Rupert Surface

A wall panel made from an old Samsung tablet. It shows a room's lights, scenes and TV, and when you tap,
they follow. A Raspberry Pi in your house does the talking, through Home Assistant.

> **Only part of this guide has been followed from scratch, once.** On 26 December 2026 an AI agent that had nothing but this folder,
> with a person at the tablet, took a new tablet from its box to Linux, Wi-Fi and its hand checks. It got stuck three times, and the guide and
> the scripts were corrected afterwards. **The Pi's part has never been followed on a new Pi**, and nobody has followed the corrected guide.
> You can still end with a dead tablet. Use one you can afford to lose, and please use the [first-run checklist](first-run.md).

## What has been tested, as of 26 December 2026

All on **one** SM-T380 with firmware `T380DXU2BRK2`, set up from one Mac.

| What has been tested | What hasn't |
|---|---|
| Building the system from empty storage: 38 minutes | **Going back to Android.** Nobody has ever done it on an SM-T380. We'll try it later, on another, older tablet |
| Writing the bootloader | A tablet that already has newer firmware (`T380DXS4CUD3`) |
| The first start. It needed one restart. The repair for that has been through five restarts on a tablet, but not yet through a first start | An SM-T385 by this guide |
| Joining the Wi-Fi | The two downloads (Samsung's firmware and lk2nd), and typing the Wi-Fi password into its file: the files were there already |
| The five hand checks: touch, keys, sound, charger, cameras | The Pi's part, from a new card |
| The charging guard on a wall charger | A real room, set up from this guide |
| The sample panel, looked at by a person, and that it comes back after a restart | A whole day on the charger, from this guide |
| | The whole guide again, after the corrections that this run led to |

## Read in this order

| | Part | You need |
|---|---|---|
| | [Safety](safety.md) | Ten minutes. Read it before you buy anything |
| 1 | [What you're building](1-overview.md): how it fits together, what to buy, how to check a tablet | |
| 2 | [Try it on a computer](2-try-it.md) | Only a computer with Docker |
| 3 | [The tablet](3-tablet.md): from Samsung's Android to a working panel with an invented kitchen | The tablet. **No Pi** |
| 4 | [The Pi](4-pi.md): from a blank card to a gateway, a firewall and Home Assistant, and then your real room on the tablet | The Pi, and part 3 finished |
| 5 | [Connect things](5-connect.md): lights, scenes, TV, doorbell, recipes, weather and groceries | |
| 6 | [Update, undo, fix](6-update.md) | |
| | [First-run checklist](first-run.md) | For the first person who does this on a spare tablet |

Part 2 costs nothing and can't hurt anything. Do it first: if you don't like what you see there, stop. After part 3 you have a
tablet that shows the same thing by itself. You only need a Pi when you want it to switch something real.

## What the labels mean

Every step has one of these.

| Label | Meaning |
|---|---|
| **Tried from zero** | Someone started with nothing but these instructions, and it worked |
| **Tried on the project's own** | The same step worked on the project's tablets or Pi, by people who knew the system. A small part of it may be new here; the step says so |
| **Tried without hardware** | The commands ran on a computer, in a test or against a stand-in. No tablet or Pi was involved |
| **Untested** | Written from reading the code and the records. It may be wrong |

"Tried from zero" so far: part 2, and steps 1, 2 and 4 to 9 of part 3 for an SM-T380, by one agent on one Mac. Each page says which
of its steps, and what in them was left out. Nothing that touches a Pi is "tried from zero".

## The invented house

The examples use a house that doesn't exist: a Pi called `panels`, a **kitchen** with a ceiling light, a
counter light, a table lamp and a TV, and later a second room, the **den**. The account on the Pi is `sam`.
Use your own names, and change them everywhere they appear.

In the commands, `computer$` is typed on your computer in this repository's folder, `pi$` on the Pi and
`tablet$` on the tablet. Don't type the prompt itself.

## Licences and thanks

The code is Apache 2.0, with these exceptions, which keep the licences they came with: the kernel patches
and the charging driver (GPL 2, two files BSD), the camera parts (LGPL and GPL), the tablet's device package
(MIT), the Cync repair (GPL 3 or later) and the fonts (Open Font License). [THIRD_PARTY.md](../../THIRD_PARTY.md)
lists them all.

This couldn't exist without [lk2nd](https://github.com/msm8916-mainline/lk2nd), postmarketOS (called
[Nura](https://nura.eco) since September 2026), the
[msm8916-mainline](https://github.com/msm8916-mainline) kernel work, and
[akprof2000's SM-T385 port](https://github.com/akprof2000/samsung-t385-postmarketos) and
[sapphicdisaster's SM-T380 port](https://github.com/sapphicdisaster/t380-linux), which showed that
these tablets can run Linux at all.

Not affiliated with Samsung, Google, Raspberry Pi, Home Assistant or any streaming service.
