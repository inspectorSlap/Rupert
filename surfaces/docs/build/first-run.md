# First-run checklist

For anyone who follows this guide on a **spare tablet**, one nobody will miss. The first run is filled in below. What's empty has never been done from this guide.

**The first run, 26 December 2026:** an AI agent with only this folder, a person at the tablet, a new SM-T380 on firmware `T380DXU2BRK2`, board revision 5, and one Mac. It found 47 gaps
and stopped three times for help from the project: the script counted a program on the computer as a second tablet, joining the Wi-Fi asked for a Pi, and the first start showed a blank screen. The guide and the scripts were corrected
afterwards, so **a second run, with the corrected guide, is worth as much as the first.**

**You need:** an SM-T380 as above, with a flat battery case; an ARM computer; a weekend; for part 4 an unused Raspberry Pi 5 (or at least a new card) and one dimmable light. Someone must be there with their hands for all of part 3.

**The rule:** type only what's in the guide. If you have to know or guess something else, write it down. That's a gap, and finding it is the point.

| Part | Check | Done | Time | What was missing or wrong |
|---|---|---|---|---|
| 1 | The tablet was recognised as the right one before buying | no: it was there already | | |
| 2 | The try-out opened, and a tap changed the pretend house | 26 Dec | | The panel follows a wall switch only after some seconds |
| 3.2 | Every value in the table matches | 26 Dec | | A program on the computer was listed as a tablet |
| 3.3 | samloader installs with the pinned command, and Samsung's firmware downloads | no: it was there already | | How to find the region |
| 3.4 | The bootloader file is `196cbe9f…` | 26 Dec, from files that were there | | The step for `lz4`, and where to get lk2nd |
| 3.5 | The system builds from beginning to end. **Keep the whole log** | 26 Dec, by the project | 38 min | Nothing |
| 3.5 | The panel's program builds | 26 Dec | 26 min | That it's silent for so long |
| 3.6 | The image is made | 26 Dec, with a certificate from the project | | It asked for a Pi. Without one: made and looked into, not on a tablet |
| 3.7 | lk2nd's menu shows after the bootloader write | 26 Dec | 3 s to write | The Mac's question about the accessory |
| 3.8 | Linux starts, and all checks pass, the guard among them | 26 Dec, after one restart | 3 min 30 s to write | The first start stayed blank. The repair is untried |
| 3.8 | The identity file was saved: which partitions, what sizes | 26 Dec: all six, 61 MB | | `fsg` and `fsc` held only zeros |
| 3.9 | Wi-Fi joins | 26 Dec, with a settings file from the project | | It asked for a Pi |
| 3.9 | The five hand checks pass | 26 Dec, touch at the second try | | Too little time for the touch check |
| 3.10 | The sample panel shows, a tap changes a light, and it's back after a restart | 26 Dec, by the project | 2 min | It didn't exist yet |
| 3.11 | The guard lets it charge on the wall charger | 26 Dec | 22 s after plugging in | |
| 3.11 | A day on the charger: note the temperature every few hours | | | |
| 4.1 | `ssh` works on the first try | | | |
| 4.5 | Each stop was understood without help. Name the ones that weren't | | | |
| 4.5b | With the firewall on, a second window can still sign in | | | |
| 4.8 | The description passes `--check` | | | |
| 4.10 | The panel shows your kitchen, and a tap switches the real light | | | |
| 5 | One scene added with the three steps | | | |
| 6 | One update, and one undo | | | |
| 6 | Pull the Pi's plug and put it back. The panel returns by itself | | | |
| 3.13 | **Last, and only if you accept losing the tablet:** back to Android | | | |

Also worth knowing, if you have a second tablet: the same with firmware `T380DXS4CUD3`, and with an SM-T385.

## Tell us

Open an issue with this table. Leave out your serial number, addresses, Wi-Fi name, tokens and anything from `artifacts/private/`. For each step that
went as written, we change its label to "tried from zero" with your date.

## What this guide still waits for

- The repair for the blank first start, on a real tablet (part 3, step 8).
- The way back to Android. It will be tried on another, older tablet.
- The Pi's part, on a new Pi.
- Layouts for other rooms. Every room uses the layout named `kitchen` here. `gateway/examples` has a whole invented house with others, and this guide doesn't use them yet.
