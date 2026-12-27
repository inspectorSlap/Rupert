# Battery thermistor diagnostic — SM-T385 development unit

This exposes a candidate raw ADC channel; it does not validate a battery temperature or implement protection. Stock GTA2SLTE board trees select battery,mux_channel=4 (P_MUX4_1_1, channel 0x13), with a separate ADC conversion table. The currently deployed Linux battery temperature instead comes from SM5703 fuel-gauge register 0x09.

The overlay adds only channel@13 below /soc/spmi@200f000/pmic@0/adc@3100. It changes no pin routing, charger registers, thermal trips or firmware partitions. Inherited MPP4 analog routing still needs validation. Raw conversion can expose a disconnected/misrouted signal: plausible numeric values alone are not proof. Do not relabel SPARE1 (0x0c, a reference) as battery temperature.

Build with dtc -@ and fdtoverlay against the exact original DTB. Review the decompiled semantic diff: only the additive channel is allowed. The retained installer accepts only the original/candidate SHA256 pair used in this trial; it cannot be reused on other fleet DTBs. The original DTB is preserved, an independent preboot timer is armed, and a boot service restores the original on-disk DTB when Linux reaches local-filesystem startup. A failed boot before that service needs physical recovery; this is not bootloader-level fallback. The live tree retains the diagnostic channel until another reboot even after on-disk restoration.

The first installation attempt stopped before replacing the active file because BusyBox lacks chmod --reference. The retained installer uses cp -p followed by writing the new bytes. A resume attempt also stopped before replacement when a stopped transient systemd timer was garbage-collected; a fresh timer name was used on the successful installation attempt. Private logs retain these events.

convert.py uses the pinned stock raw-code table for diagnostic interpolation only. It rejects non-integer and out-of-table values rather than clamping possible open/short faults. test_convert.py checks every table knot, full-range monotonicity and invalid input. This is not an electrical calibration. Stock table applicability, raw ADC acquisition equivalence, pin route, sensor identity, physical response and independent temperature comparison remain required.

Fleet requirements: board/revision-specific calibration provenance; explicit sensor identity and validity; missing/stale/open/short fault handling; charge-current reduction/disable path with hysteresis; AICL interrupt handling and source downgrade; test cold/hot transitions by simulation before considering any controlled physical validation. Never deliberately overheat or chill an aged battery to exercise protection. Existing CPU/GPU trips do not constitute battery charge protection.

## Observed diagnostic boot

The ADC-only candidate booted and exposed in_voltage19_raw with the candidate label. Original on-disk DTB restored byte-for-byte; the one-time restoration service was disabled after verification. The running kernel keeps the channel only for this boot. No firmware partitions were written. Initial SSH probes failed during startup, then connectivity and rendering recovered; this was not a demonstrated failed boot. Cold-boot timing was not measured.

All five independently pinned GTA2SLTE board trees r00/r01/r02/r03/r05 have the same raw/temperature table as stock-calibration.json. This corroborates the calibration data but does not prove sensor accuracy or justify applying it to different models/battery assemblies.

Build example (dtc/libfdt 1.7.2 used):

```sh
dtc -@ -I dts -O dtb -o channel-overlay.dtbo channel-overlay.dts
fdtoverlay -i original.dtb -o candidate.dtb channel-overlay.dtbo
dtc -q -I dtb -O dts original.dtb > original.dts
dtc -q -I dtb -O dts candidate.dtb > candidate.dts
diff -u original.dts candidate.dts
```

Only the new channel@13 and its properties may differ. Rebuild/compare hashes before installation; never copy this unit's DTB blindly across the fleet.
