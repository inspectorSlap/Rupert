# SM-T385 charging protection development

This directory contains a pure policy model and bounded hardware qualification tools. **It is not a persistent or fleet-deployed charge manager.** Source scope is the development SM-T385 board revision 05 with the temporary stock-mapped battery thermistor channel already exposed. The fixed model/board/controller checks refuse other hardware. No tools here raise input current or write battery charge current/voltage settings.

## Policy

`policy.py` has no I/O. Inputs carry explicit sensor timestamps, a trusted source generation, actual input setting, source type/USB negotiated budget, sensor/profile validity and protection flags. An invalid/stale/future sensor, unsupported profile, altered protection state or unmonitored suspend inhibits charging. Qualification thresholds are conservative: pack or gauge >=40°C blocks until both <=35°C; pack <=5°C blocks until >=10°C. Five seconds of healthy samples are required before eligibility. These are development bounds, not universal battery chemistry/aging limits. The independent gauge remains a secondary guard; it is not relabelled as pack temperature.

The ceiling never exceeds 1.5 A and never raises an observed/reduced setting. SDP requires an explicit budget, capped at 500 mA in this prototype; unknown/unplugged sources are inhibited. AICL reduces the proposed ceiling by 100 mA and inhibits charging; the lower budget stays latched during the attachment. Actual source-generation transitions must come from trusted local cable events, not tablet/user JSON. `profile_valid` is a trusted integration input; it is set only as a diagnostic assumption in the bounded live test, not a claim of independent calibration.

`test_policy.py` covers eligibility delay, pack/gauge hot conditions, hot/cold hysteresis, missing/NaN/infinite/stale/future sensors, clock regression, USB budgets, source loss, AICL latch, external limit reduction, replug at a lower limit and refusal of 1.8 A. `test_recovery.py` separately tests the fresh-physical-reading recovery predicate. The ADC converter/table derive from the sensor qualification and remain candidate calibration.

## Verified actuator candidate

Pinned stock `sm5703_enable_charger_switch()` uses active-low nCHGEN. GTA2SLTE r00/r01/r02/r03/r05 map it to TLMM GPIO129; stock pin configuration is output-low. Live debug state was an unclaimed GPIO129 output-low. `gpio.py` verifies the model, board revision, TLMM controller label/count, output direction and exclusive ownership. The diagnostic uses the kernel's existing GPIO v1 character ABI; GET is command 0x08, SET 0x09, with explicit structure-size checks. It retains the handle during the test, checks output readback and refuses a busy line. The production implementation should use kernel GPIO descriptors, not this compatibility diagnostic.

The kernel documentation warns that line state becomes uncontrolled from userspace after its handle closes. Final readback verifies this particular trial but is not a guarantee after a later crash/reset. References: https://docs.kernel.org/userspace-api/gpio/gpio-get-linehandle-ioctl.html and https://docs.kernel.org/userspace-api/gpio/gpio-handle-set-line-values-ioctl.html.

## Bounded tests

`start-actuator-trial.sh`: stage dependencies under /var/tmp/rupert-charge-policy. It refuses an existing /var/lib/rupert-charge-enable-trial, arms a separate 90-second fallback, and runs a 60-second-capped service with ExecStopPost recovery. Sequence: five seconds baseline, fifteen seconds disabled, fifteen seconds restored. It checks CHGON clears after disable, hardware settings remain unchanged, source remains healthy and heartbeat/PID remain stable. GPIO high disables; low enables.

`start-fault-trial.sh`: depends on the retained actuator-test files and three newly staged policy/fault/recovery files. It runs synthetic hot, hysteresis, healthy recovery, missing-sensor and AICL scenarios using the real GPIO. Every record distinguishes physical measurements from injected inputs. No battery is deliberately heated/cooled and no supply fault is induced. The executor has no input-limit writer: if a proposed ceiling is below the actual setting, it inhibits charging rather than claiming the reduction happened. This validates decision-to-inhibit behavior only, not hardware AICL reduction.

Recovery requires fresh physical candidate pack temperature 10–35°C, gauge 0–35°C, healthy DCP/VBUS, unchanged 1.5 A input / 2 A charge / voltage / AICL settings, battery reserve and fresh runtime heartbeat. Otherwise it attempts to leave charging disabled and reports failure. Recovery after a synthetic fault does not override a real fault. I/O failure cannot guarantee the requested physical state; this is why these tools are not a fleet protection service. Always verify completion, pin low, register invariants, services and fresh sensors before disarming fallback timers. Preserve failure records and use distinct paths/units for retries.

## Required production work

1. One kernel owner for nCHGEN and SM5703 current registers, coordinated with torch/OTG paths. Stop charging before changing budgets; verify readback; never infer control success from a UI receipt.
2. Board-specific DT properties for thermistor mapping, calibration and battery constraints. No GPIO numbers or one-unit DTB distributed blindly across the fleet.
3. Fresh synchronous pack measurement plus secondary gauge guard, explicit missing/open/short/stale faults, and fail-safe charge inhibition when reads fail. Test recovery hysteresis and sensor replacement independently.
4. Source events and negotiated USB budgets, AICL IRQ backoff and persistence of reduced budgets. Do not use a Samsung label or DCP alone as permission for 1.8 A everywhere.
5. Suspend/resume/startup/shutdown behavior with no unmonitored charge interval; hardware protection capability must be established before allowing charging while software supervision is suspended.
6. Stock swelling/aging/recharge/full-charge behavior requires a separate review. No charge-termination or battery-health guarantee follows from this prototype.
7. Qualify the compiled driver in fault tests and on this device with recovery available before any wider rollout. Keep existing dim/off policy and no permanent current increase meanwhile.

The separate termination_trial.py intentionally has no finally handler. Its five-second-capped service is killed with SIGKILL; ExecStopPost plus an independent 30-second fallback handle recovery. This was qualified once with healthy real sensors. It does not establish safe behavior during kernel failure or sensor/I2C loss. Fleet model is operator-confirmed all SM-T385; revision 05 checks remain mandatory for these particular tools.
