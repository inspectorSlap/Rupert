#!/usr/bin/env python3
"""Read-only checks on SM-T380 unit A for the charge guard.

    check.py state   print what the board reports, assert nothing
    check.py tree    the tree with the guard lines is running under the stock driver
    check.py guard   the guard module is running and reports a state it may keep

Nothing here writes to the charger, the enable line or any setting. Run as root:
the enable line is read from the kernel's GPIO listing.
"""
import json
import re
import sys
import time
from pathlib import Path

PROFILE = "sm-t380-rev05-v1"
ADC = [25997, 26202, 26447, 26754, 27105, 27521, 28034, 28605, 29263, 30006, 30815, 31787,
       32743, 33767, 34866, 35927, 36974, 37921, 38815, 39570, 40255, 40822, 41274]
# reasons from policy.h the guard may show on a healthy board, and their names
REASONS = ["start", "source", "sensor", "hot", "cold", "voltage", "aicl", "stabilizing",
           "ready", "io", "suspend"]
HEALTHY = {"source", "hot", "stabilizing", "ready"}


def decic(raw):
    """thermistor.h rs_temperature, same integer arithmetic."""
    if raw < ADC[0] or raw > ADC[-1]:
        return None
    for i in range(1, len(ADC)):
        if raw <= ADC[i]:
            # C division truncates toward zero; all operands here are non-negative
            return 900 - (i - 1) * 50 - (raw - ADC[i - 1]) * 50 // (ADC[i] - ADC[i - 1])
    return None


def read(path):
    try:
        return Path(path).read_text().strip()
    except OSError as e:
        return "unreadable: %s" % e.__class__.__name__


def thermistor_raw():
    for dev in sorted(Path("/sys/bus/iio/devices").glob("iio:device*")):
        f = dev / "in_voltage19_raw"          # channel 0x13
        if f.exists():
            return read(dev / "name"), int(f.read_text())
    return None, None


def enable_line():
    """GPIO 129 as the pin controller lists it: level, then who holds the pin."""
    out = []
    for path, pattern in (("/sys/kernel/debug/gpio", r"\s*gpio-?129\b"),
                          ("/sys/kernel/debug/pinctrl/1000000.pinctrl/pinmux-pins", r"pin 129 ")):
        for line in read(path).splitlines():
            if re.match(pattern, line):
                out.append(" ".join(line.split()))
    return " | ".join(out) if out else None


def extcon():
    out = {}
    for d in sorted(Path("/sys/class/extcon").glob("extcon*")):
        out[read(d / "name")] = read(d / "state").split()
    return out


def state():
    s = {"time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "uptime_s": float(read("/proc/uptime").split()[0])}
    s["module_srcversion"] = read("/sys/module/sm5703_charger/srcversion")
    s["tree_profile"] = read("/proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile").strip("\0")
    s["protection"] = read("/sys/bus/i2c/devices/7-0049/protection")
    name, raw = thermistor_raw()
    s["thermistor"] = {"adc": name, "raw": raw, "decic": None if raw is None else decic(raw)}
    b = "/sys/class/power_supply/sm5703-battery/"
    s["battery"] = {k: read(b + k) for k in ("capacity", "voltage_now", "current_now", "temp", "status")}
    c = "/sys/class/power_supply/sm5703-charger/"
    s["charger"] = {k: read(c + k) for k in ("online", "status", "current_max", "constant_charge_current")}
    s["enable_line"] = enable_line()
    s["source"] = extcon()
    return s


def temperatures(s, pack):
    gauge = int(s["battery"]["temp"])
    assert pack is not None, "thermistor reading is outside the stock table"
    assert 50 <= pack <= 450 and 50 <= gauge <= 450, "a temperature is outside 5C to 45C: %s %s" % (pack, gauge)
    assert abs(pack - gauge) <= 100, "pack and gauge differ by more than 10C: %s %s" % (pack, gauge)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "state"
    s = state()
    print(json.dumps(s, indent=1))
    if mode == "state":
        return
    assert s["tree_profile"] == PROFILE, "the running tree does not name the profile"
    if mode == "tree":
        raws = []
        for _ in range(5):
            raws.append(thermistor_raw()[1]); time.sleep(0.3)
        assert all(r is not None for r in raws), "ADC channel 0x13 is not there"
        assert max(raws) - min(raws) <= 150, "thermistor reading is not steady: %s" % raws
        temperatures(s, decic(sorted(raws)[2]))
        assert s["charger"]["online"] in ("0", "1"), "stock charger driver is not answering"
        print("tree check passed: channel 0x13 reads %s, pack %s, gauge %s (0.1 C)" %
              (raws, decic(sorted(raws)[2]), s["battery"]["temp"]))
    elif mode == "guard":
        seen = []
        for _ in range(8):                      # two seconds past the guard's five-second wait
            m = re.fullmatch(r"profile=(\S+) reason=(\d+) enabled=([01]) input_ceiling_ma=(\d+) "
                             r"pack_candidate_decic=(-?\d+) gauge_decic=(-?\d+)", read("/sys/bus/i2c/devices/7-0049/protection"))
            assert m, "protection line not understood"
            assert m.group(1) == PROFILE
            reason, enabled, ceiling, pack, gauge = (int(m.group(i)) for i in range(2, 7))
            name = REASONS[reason]
            seen.append(name)
            assert name in HEALTHY, "guard reports %s" % name
            assert enabled == (name == "ready"), "enabled does not follow the reason"
            assert ceiling in (100, 1500) or (name != "source" and 100 <= ceiling <= 1500), "ceiling %s" % ceiling
            if name == "source":
                assert ceiling == 100 and enabled == 0
            assert pack != -9999 and gauge != -9999, "the guard has no valid temperature pair"
            temperatures(s, pack)
            time.sleep(1)
        # The line is active low: held high while charging is off, low while it is on.
        for _ in range(3):
            before = read("/sys/bus/i2c/devices/7-0049/protection")
            line = enable_line()
            if before == read("/sys/bus/i2c/devices/7-0049/protection"):
                break
            time.sleep(0.5)
        assert line and "UNCLAIMED" not in line and "GPIO " in line, "GPIO 129 is not held: %s" % line
        want = "out low" if " enabled=1 " in before else "out high"
        assert want in line, "enable line level does not match the guard (%s): %s" % (want, line)
        assert int(s["charger"]["current_max"]) <= 1500000, "input limit above 1.5 A"
        assert int(s["charger"]["constant_charge_current"]) <= 2000000, "charge setting above 2 A"
        print("guard check passed: reasons seen %s; %s" % (sorted(set(seen)), line))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
