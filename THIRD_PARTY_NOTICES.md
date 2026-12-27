# Parts written by others

Rupert's own code is under the [Apache License 2.0](LICENSE). The parts below aren't Rupert's. Each keeps its own licence, whatever the rest of the repository says.

## In this repository

| What | Where | From | Licence |
| - | - | - | - |
| **Alarm music**, 13 tracks | `agents/otto/kiosk/public/alarm/tracks` | Shane Ivers, Of Far Different Nature (one track mixed by MedicineStorm) and Kevin MacLeod | [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). [The credits](agents/otto/kiosk/public/alarm/CREDITS.md) name each track, its source and what was changed |
| **Sunset calculation** | `agents/otto/kiosk/src/lib/sun.ts` | Adapted from [SunCalc](https://github.com/mourner/suncalc), Copyright (c) 2014, Vladimir Agafonkin | BSD 2-Clause. Its full text is at the top of the file |
| **Gradle wrapper** | `phone/gradlew`, `phone/gradlew.bat`, `phone/gradle/wrapper` | [Gradle](https://gradle.org), Copyright 2015-2021 the original authors | Apache License 2.0 |
| **Tablet system parts**: kernel patches and a charging driver, device trees, camera and sound patches, repairs to a lighting library, fonts | `surfaces` | Several projects. [Its own list](surfaces/THIRD_PARTY.md) names each one | GPL 2.0, GPL 3.0 or later, LGPL 2.1 or later, MIT, BSD 3-Clause, CC0 and the SIL Open Font License. Each folder says its own |
| **Two tablet stands to print** | `surfaces/hardware/stands` | Fitted from [a wall mount by pretenda](https://www.thingiverse.com/thing:6928933) | Creative Commons Attribution-ShareAlike |

**If you share a copy of Rupert, keep these credits.** The music's licence also asks you to show them where the music plays, and Otto's alarm page does. If you change a track, say so.

## Downloaded when you install

These aren't in the repository. Your computer or Google's build fetches them, each with its own licence file.

- **npm packages.** The `package-lock.json` files list them. Nearly all are under MIT, Apache 2.0, BSD or ISC.
- **Python packages.** The two `requirements.txt` files list them.
- **Android libraries.** `phone/app/build.gradle.kts` lists them.
- **Fonts and Firebase's scripts.** The web pages load these from Google.

**The one to know about is libvips,** the image library inside [sharp](https://sharp.pixelplumbing.com), which Otto uses to prepare pictures. It is under the LGPL 3.0 or later. Running Rupert yourself asks nothing more of you. If you give others a built package or an image that has it inside, such as a container, you have to:

- include the LGPL's text and say that libvips is in there
- tell them where to get its source: <https://github.com/lovell/sharp-libvips>
- let them replace it with their own version, which keeping it as a separate package does

The same care goes for the Python worker's container, whose image libraries include LGPL parts, and for the built kiosk page and phone app, which have many of the packages above inside.

## Not included

- **Holonoport** is a separate program with [its own terms](docs/models.md). Its client packages, `@holonograph/client` and `@holonograph/types-public`, are under MIT.
- **Samsung's health library** comes only from Samsung, under Samsung's terms. [Phone app](phone/README.md#samsung-health)
