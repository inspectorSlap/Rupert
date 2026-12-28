# Parts and hookup

[Kit home](README.md) · [Printing and installation](case/BUILD.md)

## Electronics

| Qty | Item | Selection notes |
| ---: | --- | --- |
| 1 | [Raspberry Pi 5](https://www.raspberrypi.com/products/raspberry-pi-5/), 4 GB | The original basic kit came with a red and white case and active cooling. Use a cooling setup that fits the chosen case. |
| 1 | Boot drive | A microSD card with [Raspberry Pi OS Lite, 64-bit](../pi/README.md#what-you-need). Include a card reader for setup if needed. |
| 1 | [Waveshare 18.5-inch FHD LCD](https://www.waveshare.com/product/18.5inch-fhd-lcd.htm) | 1920 × 1080 capacitive touch, exposed rear controller. Compare your revision with the measurements below. |
| 1 | Micro-HDMI to HDMI cable | Pi 5 to display. Prefer a flexible lead with a compact plug. |
| 1 | USB touch data lead | Use the panel's supplied touch cable or a matching data-capable cable. Charging-only cables cannot carry touch events. |
| 1 | Additional USB lead if needed | The original cable count included two USB leads. Check the panel kit and accessories before buying a second data lead. |
| 1 | Speaker | For the alarm: USB, or plugged into the screen's headphone socket. The one in the photo is a pair of desktop speakers on the wall below the frame. |
| 1 each | Pi supply and display supply | Raspberry Pi recommends its 27 W USB-C supply for Pi 5. Use the supply specified for the exact display revision. Allow two outlet positions. |

## Mounting and finishing

| Qty | Item | Purpose |
| ---: | --- | --- |
| 4 | M3 × 6 mm socket-head cap screws | One per frame seam |
| 1 | M3 × 20 mm socket-head cap screw | Removable anti-lift stop |
| 5 | Standard M3 hex nuts | Four frame pockets and one spine pocket |
| 4 | Wall screws with fixings suited to the wall and load | 5.5 mm through holes, approximately 10.4 mm countersinks. Heads must sit flush. |
| 2 | Narrow reusable straps or cable ties | Pass through the spine's 4 × 18 mm slots |
| 1 run | 30 × 15 mm surface raceway with cover | Measure from the adapter to the outlet. Check the actual cover profile against the 32 × 17 mm opening. |
| A few strips | 3M tape or sticky foam | Padding between the screen and the frame, for a tight fit. The frame's lips hold the screen, not the tape. |
| As needed | PETG, masking tape, abrasives, compatible primer and paint | See the [finishing sequence](PAINTING.md). Check each sliced job against remaining filament. |

Have a matching hex key, level, pencil, drill and appropriate bits, small pliers, flush cutters and a soft clean work mat available. The printed spine provides the docking hardware. No proprietary display hook is needed.

## Fit before buying or printing

- The measured glass assembly is 433 × 256 mm, about 5 mm thick across the flat back and up to 20 mm at the electronics. The case has a 435 × 258 mm panel pocket and a 429 × 252 mm front opening.
- Seen from the front, the cable bend extends roughly 10 mm past the right edge for about 40 mm, starting around 70 mm above the bottom. The pocket appears on the left when working from behind. Check the bend with the actual HDMI plug installed.
- The model reserves 150 × 160 × 30 mm for the cased Pi and connected wires. The controller footprint is approximate. Check that the controller, plugs and fan clear the spine without pressure.
- Leave room above the frame for 14 mm of lift plus access for the hex key. Verify both low-voltage leads reach the outlet with slack. Keep the power adapters outside the case.

## Bench test

With power disconnected, fit the boot card and connect the Pi's micro-HDMI output to HDMI on the display. Connect the display's touch USB port to the Pi. Plug in each device's own supply. Confirm a full landscape image, touch at all four corners and unobstructed cooling. If video works but touch does not, check the touch port and USB data lead first.

Shut down the Pi, disconnect both supplies and remove the electronics before finishing the frame. Repeat the test after mounting. To put Otto on it, follow [the kiosk's computer](../pi/README.md). The optional [plug box](accessories/plug-box/PRINT_AND_ASSEMBLE.txt) fits a nominal 135 × 50 × 40 mm strip. Check the plug bodies, lid clearance and strip manufacturer's ventilation requirements before using it.
