# SM-T380 kernel charge guard

The SM-T385's charge guard, built for the SM-T380 (`gta2swifi`, revision 05) as
its own profile, `sm-t380-rev05-v1`. A file being here does not mean it is installed. What the guard does and does not protect against is described in
`hardware/sm-t385/kernel-charge-guard/README.md` and is the same here.

Never load the SM-T385 module or tree on an SM-T380, or this one on an SM-T385. Each
module refuses to start unless the model, the board revision and the profile name in the
tree are its own.

## Source

`make_source.py` derives `sm5703-charger.c`, `policy.h`, `thermistor.h` and the two host
tests from the SM-T385 files, which it pins by SHA-256 and never writes. The driver
differs in the model it accepts (`samsung,gta2swifi`), the profile name and the header
names. The limits and the thermistor table are unchanged because Samsung's stock trees
give the two models the same battery, charger and fuel-gauge data; `test_stock_table.py`
holds the 23 table points read from SM-T380 unit A's stock tree and checks the header
against them. That is Samsung's data, not a measurement of this board.

```
python3 make_source.py --check
python3 test_stock_table.py
cc -std=c11 -Wall -Wextra -Werror test_policy.c -o /tmp/rs-policy && /tmp/rs-policy
cc -std=c11 -Wall -Wextra -Werror test_thermistor.c -o /tmp/rs-thermistor && /tmp/rs-thermistor
```

## Tree

The guard's lines are part of the SM-T380 tree generator (`hardware/sm-t380/board/make_linux_dts.py`,
block `GUARD`): ADC channel 0x13, and on the SM5703 node the profile name, GPIO 129 as the
charge-enable line (active low), the thermistor channel and the MUIC as the source
detector. They are written with labels, not numbers: the MUIC's reference number in this
tree is 0x89, not the SM-T385's 0x8a, so the SM-T385 overlay would have pointed at the
wrong node. The stock charger driver ignores all of these lines.

## Module

Built in the same prepared kernel tree and by the same recipe as the SM-T385 module
(clang 23.1.7, pahole 1.32, the running kernel's exact configuration, type information
regenerated from the running kernel's). Copy `policy.h` and `thermistor.h` to
`drivers/power/supply/rupert-sm-t380-policy.h` and `rupert-sm-t380-thermistor.h`, replace
`sm5703-charger.c`, build `drivers/power/supply/sm5703-charger.ko`, then run the SM-T385
directory's `package-module.sh` and `qualify-build.py` against the original module. A
module that fails `qualify-build.py` is not installed.

## Installing on one unit

Everything runs on the tablet as root from one staging directory holding these scripts,
`candidate.tree`, `candidate.module` (compressed) and `candidate.ko`. Hashes of all four
known files are in `common.sh`; a script stops at the first thing that does not match.

1. `boot-trial.sh tree` restarts with the new tree under the stock driver.
   `accept.sh tree` keeps it only if channel 0x13 reads steadily inside the stock table
   and within 10 °C of the fuel gauge.
2. `live-trial.sh` loads the guard into the running kernel for 120 seconds, then
   `live-recover.sh` loads the stock driver and restarts. No file changes.
3. `boot-trial.sh module` restarts with the guard module. `accept.sh module` keeps it only
   if the guard holds GPIO 129, reports this profile with a valid temperature pair, and
   shows one of: no dedicated charger (charging held off, 100 mA), too warm, waiting, or
   charging.

A restart trial that is not accepted puts the previous file back 90 seconds after the
restart and restarts again at 200 seconds, with nobody present. `check.py state` prints
what the board reports and changes nothing.

## What to know before leaving a unit on a computer's USB port

The guard charges only from a dedicated charger. On a computer's USB port it holds
charging off, so a unit left there runs its battery down. Keep guarded units on a wall
charger.
