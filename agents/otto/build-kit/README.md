# Otto's build kit

Build a landscape touchscreen with a Raspberry Pi 5 behind an 18.5-inch Waveshare display. Four printed bezel sections wrap around the screen. A ventilated wall spine holds the cased Pi, and a removable stop lets you lift off the display for service. Two power leads leave through the bottom raceway.

![The finished kiosk on a wall: a touchscreen in a white printed frame showing Circuit Lab, with a speaker on each side of the cable cover](pictures/kiosk.webp)

**Finished size** 466 × 294 × 45 mm, excluding the cable adapter. The original installation has a white frame and a black spine, as in the photos. The renders use contrasting colors to show the parts.

| Start here | What you'll find |
| --- | --- |
| [1 · Gather the kit](KIT.md) | Shopping list, dimensions, hookup and bench test |
| [2 · Print the six parts](case/exports/plates/) | One 3MF per part for PrusaSlicer |
| [3 · Dry-fit and paint](PAINTING.md) | Masking, sanding and finishing the removable bezel |
| [4 · Assemble and mount](case/BUILD.md) | Slicer settings, joints, docking, adapter and removal |
| [5 · Turn the Pi into Otto](../pi/README.md) | One script for a fresh card, and the setup code that signs the kiosk in |
| [Optional floor organizer](accessories/plug-box/PRINT_AND_ASSEMBLE.txt) | Separate tray and lid for a compatible power strip |

## Before you print

Measure the actual panel and check the connector side against [the fit notes](KIT.md). A matching diagonal alone doesn't establish fit. The largest plate is 247 mm wide. Use the supplied orientation at 100% and check the bed edges in preview. Read the [print settings](case/BUILD.md#open-and-slice) first.

The [STLs](case/exports/parts/) duplicate the six case parts without PrusaSlicer settings or support blockers. Choose one format. The [optional organizer](accessories/plug-box/exports/) adds two prints and is independent of the wall mount.

| From the front | From behind |
| --- | --- |
| ![The case from the front](case/previews/front_assembly.webp) | ![The case from behind, with the black spine across the middle](case/previews/rear_assembly.webp) |

## Edit the design

Open the [case assembly](case/OttoCase_v09.blend) or [optional organizer](accessories/plug-box/Otto_plug_box_v01.blend) in Blender. Dimensions are in millimeters. Reference objects show equipment clearances and stay out of the prints.

The [case source](case/design/) targets Blender 3.0. Work in a copy because rebuilding overwrites the model and exports. From this folder, with Blender and Python 3 on your path, run the following commands.

```sh
blender --background --factory-startup --python case/design/build_model.py
blender --background --factory-startup --python case/design/check_assembly.py
blender --background --factory-startup --python case/design/check_hardware.py
python3 case/design/package_models.py
```

Review the check results and re-slice after edits. The [organizer generator](accessories/plug-box/design/build_plug_box.py) runs separately in Blender.

This is the final v09 wall case and the optional v01 plug box. The case also suits another project with the same screen: nothing in it depends on Otto. The wall case was built and installed once. The optional organizer has only been checked digitally. Neither design has a tested load rating.
