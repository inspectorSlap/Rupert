# 6. Update, undo, fix

**Label: tried on the project's own,** many times, by the same scripts. **Untested** in a house set up from this guide.

## Update

The Pi and all tablets go to the same version together. Do it when nobody needs the panels; each is away for about a minute.

```sh
computer$ git pull
computer$ REV=$(git rev-parse --short HEAD)
computer$ RUPERT_BUILD_IMAGE=alpine:3.25 RUPERT_QT_VERSION=6.12.1 sh runtime/appliance/build-bundle.sh HEAD outputs/bundle-$REV
```

Use the Qt version your tablets have, not the newest: `grep qt_version work/panels/own-base-sm-t380.txt` (part 3, step 5). It takes about 26 minutes and shows nothing for most of them. When Alpine has moved on, the script says so, and its
first lines explain how to name the older packages.

```sh
pi$ sudo sh ~/rupert-src/pi/bootstrap/open-for-an-hour.sh
computer$ export RUPERT_PI=sam@panels.local RUPERT_PI_RUNS="gateway recipes"     # "gateway" alone if you have no recipes page
computer$ python3 tools/ops/update-all.py outputs/bundle-$REV --check            # only says what differs
computer$ python3 tools/ops/update-all.py outputs/bundle-$REV
```

**You should see** the Pi first, then each tablet by name, and `everything is on …, together`. It stops at the first one that doesn't come back;
the ones after it stay as they were. Run it again to go on.

Put the new version on the Pi too, for the scripts you run there:

```sh
computer$ git archive HEAD | ssh sam@panels.local 'rm -rf rupert-src && mkdir rupert-src && tar -C rupert-src -xf -'
pi$ sudo install -D -o root -g root -m755 ~/rupert-src/gateway/install_room_instance.sh /usr/local/lib/rupert/install_room_instance.sh
```

**What this doesn't update:** Linux on the tablets, their kernel, and Home Assistant. For the tablet, a new system means part 3 again from step 5. Home
Assistant stays at the version this repository was tested with; don't update it from its own page. Security updates for the Pi's own system
install themselves every day.

## Undo an update

Every update watches itself and goes back if it isn't well: a tablet within three minutes, the Pi within five. To go back later, **tablets first, then the Pi**:

```sh
computer$ echo 'ls -d /var/lib/rupert-bedroom-runtime-backup-*' | tools/ops/tablet-ssh t380-kitchen
computer$ echo 'sh /var/lib/rupert-bedroom-runtime-backup-LABEL/restore.sh' | tools/ops/tablet-ssh t380-kitchen
pi$ ls -d /opt/rupert-gateway/before-refresh-*
pi$ sudo sh /opt/rupert-gateway/before-refresh-LABEL/restore.sh && sudo systemctl restart rupert-gateway
```

(The word "bedroom" in that path is only an old name.)

| To undo | Do |
|---|---|
| A change to a room | The `restore.sh` that `--update` printed, in `/var/backups/` |
| A tablet's features | The line `set-surface.py` printed |
| A whole room | `sudo sh /usr/local/lib/rupert/install_room_instance.sh --remove den` |
| The panel, back to the tablet's login screen | `echo 'sh /opt/rupert-surface/restore-login.sh' \| tools/ops/tablet-ssh t380-kitchen` |
| The firewall | `sudo sh ~/rupert-src/pi/firewall/install.sh --remove` |

## When something is wrong

Start with what's nearest the wall and work inwards.

| You see | Look at | Then |
|---|---|---|
| **One panel `OFFLINE`** | `pi$ systemctl is-active rupert-gateway-kitchen`<br>`pi$ journalctl -u rupert-gateway-kitchen -n 40 -o cat` | Not active: the last lines say why. Active: the tablet's Wi-Fi, or it asks for a feature the room doesn't have (part 5) |
| **All panels `OFFLINE`** | Is the Pi on? `ssh sam@panels.local` | Restart the Pi. The panels come back by themselves |
| **All `OFFLINE` after changing the router** | The Pi must be found as `panels.local` | Some routers block that between Wi-Fi and cable, or in a "guest" network. Put them on the same network |
| **A light shows a dash or is greyed out** | The same light in Home Assistant | Fix it there. The panel follows within seconds |
| **All lights greyed out** | `pi$ sudo docker ps` | Start it: `sudo docker start rupert-home-assistant`, and wait two minutes |
| **It worked, then every light is refused** | `401` in the room's log | The gateway's token was removed in Home Assistant. Make a new one, then part 5's three steps |
| **A tap does nothing on the TV** | The same key from Home Assistant | Pair the TV again there |
| **The screen stays black** | Touch it, then press Power shortly | Hold Power and Volume Down until it restarts. Then charge it for an hour |
| **It restarts to a login screen** | `computer$ echo 'systemctl status greetd --no-pager; journalctl -b -n 60 --no-pager' \| tools/ops/tablet-ssh t380-kitchen` | The panel program gave up. Undo the last update |
| **The battery goes down on the charger** | The guard (part 3, step 11) | It says why. Try the original charger and cable |
| **The back is hot, or the screen is lifting** | | **Unplug it now** and take it outside, away from anything that burns. Don't use it again |
| **`tablet-ssh` can't connect** | Is the panel awake? It sleeps on battery | Touch it and try again, or connect the USB cable and use the `tablet` command from part 3, step 8 or 14 |

## Every month

- Look at the tablet from the side. No gap, no bulge.
- Touch the back while it charges.
- Make the Pi's backup again (part 4, step 11).
