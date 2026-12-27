# 4. The Pi

You start with a blank memory card and end with a Raspberry Pi that runs Home Assistant and the gateway,
behind a firewall, and your own kitchen on the tablet from [part 3](3-tablet.md).

**Label for the whole part: tried without hardware.** Every piece it installs runs on the project's own Pi.
The path from an empty Pi is new: it was tested against a pretend one, and never on a real new Pi.

**[Safety](safety.md) in short:** this part turns off password sign-in and turns on a firewall. Keep a
keyboard and a screen within reach until you've finished.

## Step 1. Write the card

1. Make an SSH key on your computer if you have none. This is how you'll get into the Pi and the tablets.
   ```sh
   computer$ ls ~/.ssh/id_ed25519.pub || ssh-keygen -t ed25519
   computer$ cat ~/.ssh/id_ed25519.pub
   ```
2. In [Raspberry Pi Imager](https://www.raspberrypi.com/software/), choose your model, then **Raspberry Pi OS
   Lite (64-bit)**. It must be the version based on **Debian 13 (Trixie)**.
3. In its settings, before writing:

   | Setting | Example | Note |
   |---|---|---|
   | Host name | `panels` | The tablets find the Pi as `panels.local`. Changing it later means redoing every tablet |
   | User name | `sam` | Lower-case letters. Choose a good password and keep it: you'll type it for `sudo` |
   | Wi-Fi | your network | Leave empty if you use a cable |
   | SSH | "Allow public-key authentication only" | Paste the contents of `~/.ssh/id_ed25519.pub` |

4. Write the card, put it in the Pi, connect the network cable, then the power.

**You should see,** after two or three minutes:

```sh
computer$ ssh sam@panels.local
sam@panels:~ $
```

**If not:** `Could not resolve hostname` means it isn't on your network yet, or your router blocks names
ending in `.local`; look for the Pi in your router's list and use its address for now. `Permission denied` means the
key isn't on the card; write the card again.

## Step 2. Put this software on the Pi

```sh
computer$ git archive HEAD | ssh sam@panels.local 'mkdir -p rupert-src && tar -C rupert-src -xf -'
```

Run it in the folder that holds `gateway/`, `pi/` and `docs/`. **You should see** nothing, and then:

```sh
pi$ ls ~/rupert-src
```

with those same folders.

## Step 3. Say what your house is

```sh
pi$ sudo install -d -m700 /root/rupert-private
pi$ sudo install -m600 ~/rupert-src/pi/bootstrap/pi.new-house.example.json /root/rupert-private/pi.json
pi$ sudo nano /root/rupert-private/pi.json
```

| Line | What to put |
|---|---|
| `house` | Leave `"new"` |
| `account` | The user name from step 1: `sam` |
| `interface` | `eth0` for a cable, `wlan0` for Wi-Fi |
| `tls_name` | The host name with `.local`: `panels.local` |
| `timezone` | Yours, such as `Europe/London`. `timedatectl list-timezones` shows them all |
| `cync` | `true` only if your lights are GE Cync. It installs two repairs to another project's library. Those are GPL 3 |
| `home_assistant_on_lan` | `false` for now. `true` puts Home Assistant's sign-in page on your home network, which its phone app needs |

## Step 4. Look before anything changes

```sh
pi$ sudo python3 ~/rupert-src/pi/bootstrap/bootstrap.py --private /root/rupert-private --dry-run
```

It asks for your password, as every `sudo` does. **You should see** each phase with the words "would:" and what it would do. A line that starts with a refusal
names what's wrong, for example a Pi 4, Debian 12, or a host name that doesn't match `pi.json`.

## Step 5. Run it, and run it again

```sh
pi$ sudo python3 ~/rupert-src/pi/bootstrap/bootstrap.py --private /root/rupert-private
```

It works through its phases and **stops whenever it needs you**, saying what to do. Do that, then run
the same command again. Phases that are done are skipped, so running it again is always safe. It ends by
itself when every phase is done.

These are the stops, in order:

**a. Restart.** Home Assistant needs a setting that takes effect at a restart: `sudo systemctl reboot`. Wait two
minutes, sign in again, run the command again.

**b. The firewall.** It's now on, and removes itself in three minutes. In a **second** window on your computer:

```sh
computer$ ssh sam@panels.local
```

If you get in, make it permanent within those three minutes: `sudo sh ~/rupert-src/pi/firewall/install.sh --keep`. If you don't get in,
wait three minutes and it's gone; check `interface` in `pi.json`. Then run the command again.

From your home network it lets in SSH, Home Assistant, the gateways and the recipes page. It also leaves open
ports 80, 5900 and 8080, which the project's own Pi uses; nothing answers on them here. Everything else is refused.

**c. Home Assistant's first account.** It has downloaded and started (some minutes). It listens only inside
the Pi, so reach it through SSH. Leave this running in one window:

```sh
computer$ ssh -L 8123:127.0.0.1:8123 sam@panels.local
```

Open **http://localhost:8123**, make your own account, and click through its first screens to the end. Then
run the command again on the Pi.

**d. Only with `home_assistant_on_lan`.** It asks for an access token to check your lights before and after.
Make one as in step 7, put it in `/root/rupert-private/home-assistant-token` the same way, and run the command
again.

**You should see** at the end every phase as done, and:

```sh
pi$ systemctl is-active rupert-gateway rupert-gateway-renew.timer rupert-firewall
active
active
active
pi$ sudo docker ps --format '{{.Names}} {{.Status}}'
rupert-home-assistant Up 12 minutes
```

`rupert-gateway` does nothing by itself: the rooms run beside it.

**If a phase fails,** it says which one and puts back what it changed. Read the last ten lines first. The most
likely causes are a full card (Home Assistant needs 6 GB free) and no internet.

**To undo:** nothing outside the card has changed. Write the card again.

## Step 6. Add your lights and TV to Home Assistant

Through the same window at http://localhost:8123: Settings → Devices & services. It often finds things by
itself. Follow Home Assistant's own page for your brand.

- **Any light** Home Assistant can switch should work. Only GE Cync and Lutron Caséta have been used here.
- **TV:** Home Assistant's Samsung TV integration, which gives both a `media_player` and a `remote`. The TV
  must be on, and it asks you to allow the connection.

Switch each light from Home Assistant and look at the real light. **If it doesn't work there, it won't work on
a panel.** Fix it there first.

Then write down each one's *entity id*, from Settings → Devices & services → Entities. It looks like `light.kitchen_ceiling`.

## Step 7. A login for the kitchen's gateway

The gateway gets its own login, so it never uses yours.

1. Settings → People → Users → Add user: `Kitchen gateway`. **Administrator: off.** Local network only: on.
2. In a private browser window, sign in at http://localhost:8123 as that user.
3. Open its profile (bottom left) → Security → Long-lived access tokens → Create. Copy it. It's shown once.
4. On the Pi, put it in a file only root can read. Paste, press Enter, then Ctrl-D:
   ```sh
   pi$ sudo sh -c 'umask 077; cat > /root/rupert-private/kitchen.token'
   ```

## Step 8. Describe the kitchen

```sh
pi$ cp ~/rupert-src/gateway/room-description.example.json ~/kitchen.json
pi$ nano ~/kitchen.json
```

| Line | What to put |
|---|---|
| `room` | One word, lower-case letters: `kitchen` |
| `title` | What the panel calls it |
| `tablet` | A name for its first tablet. With the guided setup in part 3 it's `rupert-t380-` and the tablet's short name: `rupert-t380-kitchen`. For an SM-T385: `rupert-t385-kitchen` |
| `lights` | One line each: your own short `id`, the `label` people read, the `area` it's listed under, and the `entity` from step 6. Add `"tones": true` if the light can change colour or warmth |
| `scenes` | Each names **every** light, with `level` 0 (off) to 100. The panel adds "All off" by itself |
| `tv` | The two entity ids. Leave the whole line out for a room with no TV (and the comma before it) |

Then turn it into the files the gateway needs, and let it check them:

```sh
pi$ sudo python3 ~/rupert-src/gateway/make_room_stage.py ~/kitchen.json \
      --token /root/rupert-private/kitchen.token --out /root/rupert-private/rooms/kitchen --check
```

`--check` asks Home Assistant whether it has everything you named. It reads and switches nothing.

**You should see** one line: the directory and the names of the files in it. A mistake says `nothing written.`
and then what's wrong, such as `lights: an id is given twice`, or which entity Home Assistant doesn't have.
Correct `kitchen.json` and run it again. To make the files anew later, first remove the old ones:
`sudo rm -r /root/rupert-private/rooms/kitchen`.

## Step 9. Two things the tablet needs

The program that adds a room, at a place only root can change:

```sh
pi$ sudo install -D -o root -g root -m755 ~/rupert-src/gateway/install_room_instance.sh /usr/local/lib/rupert/install_room_instance.sh
```

The certificate your tablets will recognise the Pi by. It isn't a secret:

```sh
computer$ mkdir -p work/panels
computer$ ssh sam@panels.local cat /var/lib/rupert-gateway/ca.pem > work/panels/ca.pem
computer$ head -1 work/panels/ca.pem
-----BEGIN CERTIFICATE-----
```

An SM-T385 goes back to [part 3, step 14](3-tablet.md#step-14-an-sm-t385-by-hand-advanced) from here.

## Step 10. Your real room on the tablet

The tablet from part 3 now gets the certificate and a key of its own, and changes from the invented kitchen to yours.
**Label: tried on the project's own.** With the settings below and a new Pi: **untested**.

1. In `artifacts/private/provision-t380.json`, the Pi's name in the `rooms` part if yours isn't `panels.local`. Leave `tv` out of `features` for a room without a TV.
2. Make the file `artifacts/private/fleet.json`, the list of your tablets, empty for now, and then `chmod 600 artifacts/private/fleet.json`:
   ```json
   {"format": "rupert-fleet/1", "identity_file": "~/.ssh/id_ed25519",
    "gateway": {"ssh": "sam@panels.local"}, "units": {}}
   ```
3. The script adds the tablet to the Pi and turns the panel on. The Pi asks for a password for that, and a script can't type one, so open it for one hour. It closes by itself:
   ```sh
   pi$ sudo sh ~/rupert-src/pi/bootstrap/open-for-an-hour.sh
   computer$ P=tools/ops/provision-t380/provision-t380
   computer$ $P kitchen --room kitchen --approve-write enrol
   ```

**You should see** your kitchen on the tablet within a minute or so, with a green dot and `LIVE`, and at the end `every phase is done`. Tap one light.

| Instead | Do |
|---|---|
| `no-gateway-certificate` | The line `ca_file` in the `rooms` part must name the file from step 9 |
| `enrolment did not complete` | The reason follows. Often a light that Home Assistant no longer has, or the hour is over |
| `surface: NOT-KEPT` | The tablet goes back to its login screen within ten minutes. Read the line above it |
| The panel shows `OFFLINE` | On the Pi: `systemctl is-active rupert-gateway-kitchen`, then [part 6](6-update.md#when-something-is-wrong) |

The script ends by adding the tablet to `fleet.json` as `t380-kitchen`. From now on `tools/ops/tablet-ssh t380-kitchen` reaches it. Close the Pi if the hour isn't over:
`sudo sh ~/rupert-src/pi/bootstrap/open-for-an-hour.sh --close`.

## Step 11. A backup

Do this now, and again whenever you've changed something. It holds passwords, so keep it somewhere private.

```sh
pi$ sudo sh -c 'umask 077; cd / && tar --exclude="home-assistant_v2.db*" -cf /home/sam/panels-backup.tar \
      root/rupert-private etc/rupert-gateway* var/lib/rupert-*'
pi$ sudo chown sam /home/sam/panels-backup.tar
computer$ scp sam@panels.local:panels-backup.tar ~/somewhere-private/
pi$ rm ~/panels-backup.tar
```

It has your settings, tokens, the certificate your tablets trust, and Home Assistant without its history.

**Untested:** nobody has rebuilt a new house from this copy. The certificate matters most: without
`var/lib/rupert-gateway`, every tablet needs a new `ca.pem` after a rebuild.

Next: [5. Connect things](5-connect.md)
