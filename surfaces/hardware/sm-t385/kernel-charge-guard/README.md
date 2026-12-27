# SM-T385 kernel charge guard

Development integration for the existing SM-T385 revision 05. Not a fleet-certified
battery-management system. Source presence does not mean deployed.

The replacement `sm5703-charger.c` preserves the existing power-supply and torch
interfaces and adds exclusive GPIO129 ownership, stock-table ADC temperature,
secondary gauge temperature, dedicated-source gating and bounded input current.
Both sensors must be valid. Stop at pack/gauge 40°C or pack 5°C; recover at both
at most 35°C and pack at least 10°C, with five seconds of stable samples. Samples
normally run every 250 ms; acquisition over 500 ms is rejected and a sampling gap
over one second restarts qualification. A wedged kernel/bus is not covered by an
independent hardware thermal watchdog.

Unknown/USB data sources are inhibited at 100 mA pending a negotiated-current
implementation. A recognized dedicated charger is capped at 1.5 A; charge-current
and float-voltage registers are never increased. AICL is polled, **not interrupt
handled**, and lowers the attachment's ceiling by 100 mA. Voltage faults reduce
the ceiling to 100 mA. Only a newly observed DCP attachment resets the ceiling.
The profile checks existing protection registers and inhibits on mismatch.
Three must hold the bootloader's exact values. The fast-charge register (0x0f) is
accepted at the bootloader's 2 A setting or any lower one with its upper two bits
zero, because the register has been found at the chip's own 500 mA with the
charger attached and nothing here writes it; a higher setting inhibits
(`rs_fastchg_ok` in `policy.h`). What puts the register at 500 mA is not
established: a 15-second unplug does not, and the one case on record followed a
start without the charger. The comment in `policy.h` that says "when the supply
is removed" predates that finding and is left as built, so the header still
matches the installed module's recorded source hash; correct it at the next build.

Suspend, shutdown and driver removal inhibit charging; resume requires fresh
stable observations. Charging while Linux is suspended is intentionally unavailable.
Bootloader/off-device charging remains outside this driver. Missing dependencies
must never be interpreted as active protection. No writable policy/sysfs bypass
is provided. Read-only `protection` on the I2C device exposes numeric reason
(`policy.h`), enable state, ceiling, candidate pack and gauge temperatures.

`build-dtb.sh` accepts only the exact baseline DTB hash and verifies all referenced
phandles. It adds the candidate ADC channel and guard profile. Other board revisions,
DTBs and kernel versions require separate review. All fleet tablets being SM-T385
is useful inventory information, not proof of identical revision or battery condition.

Host tests (C11, warnings as errors; also tested with address/UB sanitizers):

```
cc -std=c11 -Wall -Wextra -Werror test_policy.c -o /tmp/rs-policy
/tmp/rs-policy
cc -std=c11 -Wall -Wextra -Werror test_thermistor.c -o /tmp/rs-thermistor
/tmp/rs-thermistor
```

Kernel base: msm89x7-mainline/linux tag `v7.1.3-r1`, existing project overlay
patches and configuration. Copy `policy.h` to `drivers/power/supply/rupert-sm-t385-policy.h`
and `thermistor.h` to `drivers/power/supply/rupert-sm-t385-thermistor.h`, then replace
the charger source. Require I2C, IIO, EXTCON and GPIOLIB in Kconfig. Build full
kernel symbol metadata before the module; missing-symbol warning-only builds
are preliminary artifacts, never deployment candidates.

GPIO logical polarity and sleeping-context accesses follow the
[Linux consumer API](https://docs.kernel.org/driver-api/gpio/consumer.html).
The profile's physical mapping was separately verified on the development board.

Build prerequisites must match the original recipe: clang/LLVM 23.1.7, pahole
1.32, linux-headers 6.16.12-r0 and the original kernel configuration. A missing
pahole silently removes BTF options in olddefconfig and changes module layout;
the first rejected trial demonstrated this. Compare the generated config byte
for byte with `/proc/config.gz` decompressed, then run `qualify-build.py` against
the original and candidate modules. Matching vermagic alone is insufficient.
`package-module.sh` regenerates BTF using the hash-pinned live kernel type base.
No signature, CFI, BTF mismatch or module-layout enforcement is disabled.

`install-trial.sh` is a one-unit diagnostic installer, not fleet enrollment. It
requires prior sensor qualification and an unused rollback directory; it installs
75-second file restoration and a 180-second recovery reboot. `start-live-trial.sh`
is the separately bounded trial for the already booted protected DTB. All binary
hashes are deliberate gates, not placeholders to bypass. `recover-live.sh` uses
the previously qualified development recovery helpers and only re-enables the
original charger after fresh physical safety checks.

A later module-only change to an accepted guard uses `update-live-trial.sh`,
`update-boot-trial.sh` and `update-accept.sh` with `update-restore.sh` and
`update-recover.sh`: the candidate first runs in the live kernel with a 120-second
return, then boots once with the file going back at 75 seconds and a restart onto
the accepted guard at 180 seconds unless every acceptance check has passed. The
device tree and the first install's backups are not touched. `trace-replug.py` is
a read-only trace for an operator unplugging and replugging the charger.

The development module is unsigned (the running development kernel permits it).
A distributor must package/sign the change under its own kernel update policy.
Manual module/DTB persistence is not protection against a future OS package
upgrade overwriting them; that remains a fleet-image integration requirement.
