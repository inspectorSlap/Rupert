# A case for a presence sensor

A small bar for the wall that tells whether somebody is in the room. It holds two radars and a small computer.

> **Only the case is here so far.** The program for the sensor comes later, and nothing in this repository uses the sensor yet.
>
> The case has been printed once, in black, and both radars and a XIAO ESP32-C6 fit in it with their wires.

![The two radars and the small computer, each in a printed piece, above a ruler](pictures/parts.jpg)

## What goes in it

| Part | What it does |
|---|---|
| Hi-Link LD2450 | A radar that says where up to three moving people are. It goes at the top |
| Hi-Link LD2410C | A radar that notices somebody sitting still. It goes in the middle |
| Seeed Studio XIAO ESP32, C3 or C6 | The computer. It goes at the bottom, with its USB-C port in the lower edge |

The case is 130 mm long, 26 mm wide and about 34 mm deep.

## Print

| File | How many |
|---|---|
| `body.stl` | 1 |
| `back.stl` | 1 |
| `separator.stl` | 1 |
| `keeper-radar.stl`, `keeper-radar-2.stl` | 1 of each. They hold the radars |
| `keeper-xiao.stl` | 1. It holds the computer |
| `fit-test.stl` | The computer's end of the body alone. Print it first, with `keeper-xiao.stl`, to see whether your board and plugs fit |

PETG or PLA, in 0.2 mm layers, lying as the files lie. No supports. **Nothing with carbon or metal in it, and no metallic paint:** the radars have to see
through the front. If PETG comes out pitted or stringy, dry it first and print the walls more slowly.

## The separator

It slides into the double rib between the two radars, because one radar can make the other see somebody who isn't there. **The foil does the
work, not the plastic.** Wrap the card in kitchen foil, one layer on each side, and cover all of it with tape so that it can't touch a pin.

## Put it together

![The case from behind, before its back goes on, with the computer at one end and the wires over both radars](pictures/wired.jpg)

1. **Solder the XIAO's pins on the side without parts,** and put plugs on them. Cover each plug: they sit 2.5 mm apart, and one loose strand shorts them.
2. Lay the wires first. They run behind the radars and through the openings in the keepers.
3. Put the separator in.
4. Put in each board: tilt it, slide its lower end under the two hooks, lay it down, and push its keeper into the slots until it touches the board.
   - The radars face the thin front, with their chips towards the back. The LD2450 goes with its cable socket up.
   - The XIAO goes with its parts towards the back, its pins towards the front, and its USB end down.
5. If your XIAO has a separate antenna, stick it to a side wall, away from the radars.
6. Screw the back to the wall with two 3.5 mm countersunk screws, and snap the body on. The notch at the bottom is for prying it off.
