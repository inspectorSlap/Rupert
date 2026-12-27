# SM-T380: Wi-Fi power saving

Measured on two SM-T380 tablets, 9 December 2026.

**Seen:** tablets on their chargers that couldn't be reached for minutes at a time, with 97 and 175 `CTRL-EVENT-BEACON-LOSS` events in half a day.

**Cause, as far as the data goes:** the driver (`wcn36xx`) used the Wi-Fi chip's power-save mode, because the kernel turns it on by default and nothing overrode
that. In that mode the tablets heard about 1.5 to 1.8 of an access point's roughly 10 beacons a second.

**The change,** one NetworkManager file, `/etc/NetworkManager/conf.d/60-rupert-wifi-powersave.conf`:

```
# Rupert Surfaces: Wi-Fi power save off on wlan0 (wcn36xx BMPS).
# See docs/qualification/sm-t380-wifi-beacon-loss.md. Remove this file to undo.
[connection-rupert-wifi-powersave]
match-device=interface-name:wlan0
wifi.powersave=2
```

| Tablet | Beacons a second before | After |
|---|---|---|
| First | 1.50 | 8.78 |
| Second | 1.78 | 9.36 |

Afterwards both answered every one of 24 tries over two hours. What it costs in battery hasn't been measured.
