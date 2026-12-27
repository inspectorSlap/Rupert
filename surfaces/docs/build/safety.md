# Safety

This is a hobby project that rewrites a tablet's software and leaves an old battery on a charger, on a wall,
day and night. There is **no guarantee of any kind**. If you aren't comfortable with this page, build only
[part 2](2-try-it.md).

## The battery can catch fire

These tablets are from 2017. Their lithium batteries are old, and a panel stays on its charger all the time.

- **Look at the battery first.** Lay the tablet on a flat table. If it rocks, if the screen is lifting, if the
  back bulges, or if it smells sweet or gets hot while charging, don't use it. Don't charge it again. Take it
  to a battery recycler.
- **Never run a panel without the charging guard.** The guard is a replacement for the tablet's charging
  driver. It stops charging when the battery reaches 40 °C or falls to 5 °C, starts again only at 35 °C or
  less and 10 °C or more, never draws more than 1.5 A, and doesn't charge while a sensor is missing. Part 3 shows how to
  see that it's running. If it isn't, unplug the tablet.
- **The guard is a second line, not a promise.** It was checked on board revision 5 of the SM-T380 and the
  SM-T385, on a handful of tablets in one house. Its temperature table is Samsung's own data, not a
  measurement. It runs inside Linux: it can't help while the tablet is off, in its bootloader, or if Linux
  hangs. No separate chip watches it.
- **Warm is normal while it works hard.** After the system is written and started for the first time we saw up to 39 °C, falling within minutes. A panel
  at rest in a normal room should stay below 35 °C.
- **It charges only from a wall charger.** On a computer's USB port the guard holds charging back, on purpose.
- **Leave the back open to the air.** No box, no foam, no insulation, nothing that burns behind it. Not above
  a stove or radiator, not in direct sun, not in a bathroom.
- Use the tablet's own charger, or a good one with a safety mark, and a sound cable.
- Have a smoke alarm in the room. Touch the back now and then in the first weeks. Look at the edges for
  swelling every month, and replace the tablet when you see any.

## Writing the bootloader is the step that can kill the tablet

- The wrong file, the wrong model, or firmware nobody has tried can leave a tablet that doesn't start.
- It sets Samsung's **warranty mark for good**. No later step clears it. Samsung Pay, Knox and similar never
  work on that tablet again.
- Going back to Samsung's software installs its newest version, which on an SM-T380 with old firmware
  **raises the bootloader's version for good**. Older firmware can't be installed after that.
- Going back has been worked out but **never done** on an SM-T380.
- Never mix files between the two models, even though they look alike.

## Writing the system erases Android

Everything on the tablet is gone: photos, accounts, apps. There's no undo.

## Never write to these parts of a tablet

`EFS`, `modemst1`, `modemst2`, `fsg`, `fsc`, `persist`, and any partition of the radio or modem. They hold this
one tablet's identity and calibration. Nobody can make them again. Never copy another tablet's.
The scripts here write to two partitions only, `BOOT` and `USERDATA`, and refuse all others. Don't "erase",
"format" or "repartition" with other tools, whatever a forum says.

## You can lock yourself out of the Pi

Part 4 turns on a firewall and turns off password sign-in. The firewall removes itself after three minutes
unless you confirm it. Keep a keyboard and a screen near the Pi until part 4 is done.

## What stays off, and what is never there

Nothing in the house does anything by itself after this guide. These are off until you turn them on, each
in its own step of [part 5](5-connect.md): the doorbell's picture and sound, opening a title on the TV, waking the TV
over the network, the Cync repair, the recipes page (anyone on your home network can use it), adding to a
shopping cart, and Home Assistant on your home network.

- Locks, garage doors and door openers aren't supported. The software refuses them. Don't work around that.
- Nothing here should be reachable from the internet. Don't open a port on your router for it.
- Every room's gateway gets its own Home Assistant login that isn't an administrator (the doorbell needs one
  that is; see part 5).
- Anyone who can touch a panel can use it. Don't put one where strangers can.

## Mains power

Nothing in this guide opens a wall. If you want the charger's cable inside the wall, or a socket behind the
panel, have an electrician do it. An ordinary USB cable isn't made to run inside a wall.
