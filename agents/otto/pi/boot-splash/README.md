# Otto boot splash (plymouth)

Drop a plymouth theme here and `provision-otto.sh` installs it (sets it as the
default theme with `plymouth-set-default-theme -R`). Expected files:

```
boot-splash/
├── otto.plymouth      # theme descriptor ([Plymouth Theme] + ImageDir/ScriptFile)
├── otto.script        # plymouth script (draw the Otto mark on the boot colour)
└── otto.png           # the Otto mark (matches the kiosk's OttoFace)
```

Until a theme is dropped here, provisioning skips the custom splash and the Pi
uses the default Raspberry Pi boot screen — harmless. A themed splash (Otto's
face on the dark techy ground, matching the kiosk) is a nice-to-have polish pass.
