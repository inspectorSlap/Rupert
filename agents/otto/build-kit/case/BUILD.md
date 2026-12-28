# OttoCase v09 — full sleeve-joint assembly

For the 433 × 256 mm Waveshare panel, already-cased Pi 5, and Prusa CORE One. All dimensions are millimetres.

**Print one of each of the six files in `exports/plates`.** The assembly is 466 mm wide × 294 mm high × 45 mm deep, excluding the short cable adapter below it. The extra 6 mm of frame height separates the bottom joint from the cable exit.

![Front](previews/front_assembly.webp)

## Open and slice

1. Select your **CORE One HF0.4**, **0.15 mm** print preset, and the PETG profile used for your filament.
2. Import **one** supplied `.3mf` plate. Retain its object settings and support blockers if prompted. Each plate contains one printable part; blocker volumes are not extra parts to print.
3. Keep the supplied orientation, scale, and placement. The frame quarters print **front face down**, with the male tongues parallel to the bed. The spine prints wall face down.
4. Set **skirt loops = 0** and **brim width = 0** for these large plates; their margins are narrow. Leave auto-arrange off. Slice and check the preview before exporting with your printer profile.

The plate files embed these object settings:

| Setting | Value |
|---|---:|
| Perimeters | 4 |
| Infill | 15%, grid |
| Supports | On build plate only |
| Support style | Snug |
| Top contact Z distance | 0.25 mm |
| Top interface layers | 1 |
| Interface pattern spacing | 0.5 mm |
| Support pattern spacing | 3 mm |
| XY separation | 0.5 mm |
| Interface contact loops / sheath | Off |

The larger gap and spaced single interface reduce contact compared with the test's two dense interface layers and 0.20 mm gap. These revised support settings have been sliced and inspected, with the supplied geometry. There is a tradeoff: the supported underside may be a little rougher.

![Actual generated supports in green, BL quarter](previews/frame_BL_supports.webp)

The original PETG profile used 250°C nozzle / 85°C bed. Keep the settings that worked with your actual PETG. Temperature, cooling, start G-code, and machine settings are **not** replaced by these model files. No machine-ready G-code is included.

For manual adjustment, use **Print Settings → Support material**. For the embedded per-part overrides, select the object in the right-hand list and inspect its settings. STL alternatives are in `exports/parts`, but **STLs do not contain the support blockers or settings**.

![The black wall spine partway through printing on a Prusa Core One](../pictures/spine-printing.webp)

## Printed parts

Labels are from the **rear view**, looking at the inside/back of the frame with its top upward. They are filenames, not embossed letters.

| Part | Supplied print size, X × Y × Z |
|---|---:|
| frame_TL | 245 × 147 × 45 |
| frame_TR | 233 × 147 × 45 |
| frame_BL | 245 × 159 × 45 |
| frame_BR | 233 × 159 × 45 |
| wall_spine | 247 × 203 × 34 |
| raceway_adapter_30x15 | 74 × 14.8 × 43 |

The BL quarter has two male tongues; TR has two female sockets. TL and BR each have one of each. All four docking heads are integrated into the frame beams.

![Inside the frame](previews/frame_inside.webp)

## Hardware

- **4 × M3 × 6 mm socket-cap screws** and **4 standard M3 nuts**: lock the four sleeve joints. Use the 6 mm screws for the joints. The 4 mm screws are too short. The heads recess into the internal bosses.
- **1 × M3 × 20 mm socket-cap screw** and **1 standard M3 nut**: removable anti-lift stop in the upper receiver on the rear-view right of the spine.
- Four wall screws and anchors appropriate to the wall. The spine has 5.5 mm clearance holes with approximately 10.4 mm countersinks; heads must sit flush or below the front surface.
- Two narrow reusable straps or cable ties for the existing Pi case, using the spine's 4 × 18 mm slots. Keep straps away from its fan and ports.
- External cable raceway nominally **30 × 15 mm**. The adapter has a 32 mm clear width and 17 mm depth to the wall. This is a generic fit, not a guarantee for every brand's clips or lid.

## Dry fit and finish

Read the [painting guide](../PAINTING.md) before final assembly. First rehearse the joints, docking movement and cable path with bare plastic. Remove all electronics and hardware before painting.

## Clean up and assemble

1. Let the prints cool. Remove supports in small sections while holding the solid shoulder beside each tongue; avoid levering against the tongue. Clear any support residue before testing the fit. Do not sand the entire mating surface unless the fit actually needs it.
2. Install the four frame nuts through the inward-facing side openings. The nut pockets are 6.0 mm across flats, 3.0 mm high, with a 6.1 mm entry and a small lead-in. Start the screws loosely, keeping their tips out of the sockets.
3. Join BL upward into TL and BR upward into TR to make the two side assemblies. Place the display face down on a clean, soft surface. Bring the two assemblies around it and slide the top and bottom sleeves together. The four fixed lips retain the panel from behind; they do not press on the rear circuit board. Tighten each M3 screw gently until it holds the tongue.
4. Load the fifth nut into the spine's anti-lift pocket from its open front. Leave the long stop screw out until the frame is hung. Before wall installation, verify the frame's four heads enter the spine together and slide down **14 mm**.
5. Mount the spine with its four wall screws. Leave at least 14 mm of upward removal travel and enough room above for the hex key. Strap the Pi into its cradle and route its leads loosely. Slide the cable adapter **up from below** onto its two rails before hanging the frame. Keep the two power adapters at the outlet.
6. Connect the display leads while supporting the screen. Hold the complete frame 14 mm above its final position, engage all four heads into the wide receiver openings, then lower it until seated. Keep cables out of the receivers and lower beam.
7. Through the small hole in the top edge, insert and tighten the **M3 × 20 mm** screw into the spine's captive nut. Its end blocks the lifting movement. For removal, fully withdraw that screw, lift the frame 14 mm, then bring it away from the wall.
8. Fit the external raceway into the bottom adapter and route the power leads down to the outlet. The bottom stays open to the raceway. The measured side cable bend is enclosed; no tighter bend is intended.

![Spine, viewed from the screen side](previews/wall_spine.webp)


## Finding the cable adapter

With the spine in its installed orientation, find the two short tapered rails beside the lower receiver. The wide offset wing of the adapter carries both matching grooves. Start both grooves from below and slide upward together. The U-shaped outlet hangs below the frame, centered over the raceway. If it binds, check the orientation and clear support residue before pushing harder.

![Adapter entering the rails](previews/adapter_slide_detail.webp)
![Adapter seated](previews/adapter_installed_detail.webp)

## Fit and service

The sleeve tongue measures 11.7 × 7.7 mm and enters a 12 × 8 mm socket by 12 mm. That leaves only 0.15 mm per side for fit. Keep these faces bare. The original installation was built and wall mounted. There is no tested load rating. Verify all four docking heads engage and the stop prevents lifting while a helper supports the frame. Check that no cable pulls on the controller or blocks the Pi fan.

For access, shut down the Pi, unplug both supplies and support the frame before withdrawing the stop. Lift straight up 14 mm, pull forward just enough to disconnect the leads, then lay the screen on a padded surface. Leave the sleeve joints reversible so the screen can be replaced.

[Return to the kit](../README.md)
