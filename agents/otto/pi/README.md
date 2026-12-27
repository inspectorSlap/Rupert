# The kiosk's computer

One script turns a Raspberry Pi with a fresh Raspberry Pi OS Lite into the kiosk: a touchscreen that starts on Otto, stays on Otto, and comes back to him after a power cut. Setting up a new card takes about ten minutes.

## What you need

- **A Raspberry Pi 5.** It runs on one with 4 GB, on Raspberry Pi OS Lite 64-bit, Trixie. A Pi 4 and the older Bookworm should work.
- **A touchscreen**, 1920×1080 in landscape. The page is drawn for that size. The [build kit](../build-kit/README.md) has the one we use, and a case to print for it.
- **A speaker**, for the alarm: USB, or one plugged into the screen's headphone socket.
- **The address of your kiosk's page**, from [deploying Otto](../README.md#first-steps-after-deploying).

## Set it up

Set the Pi's time zone to the one in Otto's settings first, with `sudo raspi-config`. The page tells the time, and works out sunset, by the Pi's clock.

Copy this folder to the Pi, then:

```sh
cd pi
sudo OTTO_URL=https://your-otto-project.web.app ./provision-otto.sh
sudo reboot
```

It is safe to run again, and keeps the address. It prints the board, the system and the memory first. If it says the system isn't 64-bit, start again with a 64-bit card.

## Sign it in

The kiosk needs a setup code once. It then stays signed in through crashes, reboots, power cuts, updates and lost Wi-Fi.

1. On your own computer, [make a code](../README.md#first-steps-after-deploying). It works once, for half an hour.
2. Type it on the kiosk and tap **Set up**. Wrong tries don't use the code up, but five in half an hour lock that network out for the rest of it.

For a new Pi or a wiped card, use `reissue` in place of `issue`. The old kiosk is signed out within a minute.

## What it does each day

| When | What |
| --- | --- |
| 3:00 | Restarts |
| 7:00 | Full brightness |
| 20:30 | Brightness down to a quarter |

Brightness works only on a screen that lets the Pi control it. The times are in the script. If the page crashes it starts again, and if the Pi freezes it restarts itself. The Pi doesn't update its own software: set up a new card instead.

While there is no network, the screen says **Connecting to Otto…** and keeps trying.

## Options

| Option | |
| --- | --- |
| `--tailscale` | Installs Tailscale, to reach the Pi from outside. Then run `sudo tailscale up` |
| `--lock-ssh` | Allows signing in by key only. Read below first |
| `--enable-overlay` | Makes the system read-only, so a power cut can't damage it. It needs a second partition for the sign-in, at `/data` or `OTTO_DATA_DIR`, with its own line in `/etc/fstab`. A mistake here can stop the Pi from starting |

**For `--lock-ssh`**, keep a second way in open, a keyboard or another session. Sign in with your key in a new session, with `ssh -o BatchMode=yes -o PreferredAuthentications=publickey -o ControlMaster=no -o ControlPath=none user@pi`, and run this there:

```sh
sudo --preserve-env=SSH_CONNECTION ./provision-otto.sh --lock-ssh
```

It checks that this session signed in by key, tests the new settings, and puts the old ones back if they fail. Close the other way in only after a new sign-in by key works.

**After `--enable-overlay`**, look in `/proc/mounts`. The data partition must be mounted on its own and writable. If it isn't, the kiosk asks for a new code after every restart.

## Lights through the house

This is for a house with Rupert's [house gateway](../../../surfaces/README.md), the program on another Raspberry Pi that its other screens use. Without one, skip this: the Room page goes straight to the bulbs.

One home has run this way since December 25, 2026, and its room page, scenes and whole-house off work every day. Nobody has set it up from this page alone yet.

The page can't keep a secret, so a small program on this computer holds the key. It talks to the house, and answers Otto's page and no other. The key opens one room, and the house enforces that.

1. **Pair.** Copy the house's certificate, `ca.pem`, to this computer. Then run this with the house computer's name, the room's port, the name in the certificate, and a name for this kiosk:

   ```sh
   sudo ./house-lights.sh pair house-pi.local 9446 house-gateway otto-kiosk ca.pem
   ```

   This computer makes its own key. It is never shown.
2. **Make the room on the house's Pi**, with this kiosk as its one client. It is for a room with exactly two GE Cync bulbs that no other room uses. Set up the Pi from [the guide](../../../surfaces/docs/build/4-pi.md) first, and make the room its own access token as in step 7 there. The examples call the room `kidsroom` and the Pi `sam@panels.local`:

   ```sh
   pi$ cd ~/rupert-src
   pi$ sudo sh -c 'python3 tools/ops/make-lamp-room.py first kidsroom otto-kiosk /root/stage-kidsroom < /root/rupert-private/kidsroom.token'
   pi$ sudo sh pi/bootstrap/open-for-an-hour.sh
   ```

   Then send the kiosk's key straight from one computer to the other. It is never shown:

   ```sh
   computer$ ssh your-kiosk 'sudo ./house-lights.sh key' | ssh sam@panels.local 'cd rupert-src && sudo sh gateway/install_room_instance.sh --first-device otto-kiosk kidsroom 9446 /root/stage-kidsroom'
   ```

   It ends with `KEPT`, or with `NOT KEPT` and nothing left behind. Each bulb now works by itself. For scenes, and both bulbs changing as one, make them a group in the Cync app, install the [group light](../../../surfaces/gateway/home-assistant/README.md), and update the room with the `group` form of [`make-lamp-room.py`](../../../surfaces/tools/ops/make-lamp-room.py). Remove the two `/root/stage-` folders afterwards: they hold the token.
3. **Turn it on:** `sudo ./house-lights.sh on`. It connects first, says how many bulbs and which scenes it found, and changes nothing if it can't. It also writes the one rule Chromium needs to let the page reach it. Restart the screen for that: `sudo systemctl restart greetd`.
4. **Switch the page over:** set `roomLights` to `house` in Otto's settings, and deploy him.

`sudo ./house-lights.sh check` says whether it is connected, and sends no light anything. To go back, set `roomLights` to `direct` and deploy, then run `sudo ./house-lights.sh off`. `forget` also deletes the key. Take it out of the house too.

## Check it

1. Pull the power three times. Each time, Otto should be back on his Home page within a minute, with no questions on the screen.
2. Open `chrome://gpu`. WebGL and rasterization should say they are hardware accelerated.
3. In **Room**, then the alarm, run the test. You should hear it.

## Your own start-up picture

Put a Plymouth theme in [`boot-splash/`](boot-splash/README.md) before running the script. Without one, the Pi shows its usual start-up text.

## Work on it

`bash agents/otto/scripts/test/ssh-policy.test.sh` tests the SSH part. It needs an SSH server's program on your computer, and changes nothing there. `python3 -m unittest` in this folder tests the lights' program and its setup against a pretend house. The rest of the script has only been tried on a Pi.
