# 5. Connect things

Your panel shows the kitchen's lights. Here you change that, and add the rest. Each section stands alone; do
only the ones you want.

**Label: tried on the project's own,** each feature. **Untested:** adding them to a new house the way this page says.
The Pi's half of that ran in a test, with a pretend Home Assistant.

## How every change goes

1. Change the description on the Pi: `nano ~/kitchen.json`.
2. Make the files again, keeping the tablets and everything added before:
   ```sh
   pi$ sudo python3 ~/rupert-src/gateway/make_room_stage.py ~/kitchen.json \
         --token /root/rupert-private/kitchen.token --keep --check --out /root/rupert-private/rooms/kitchen-2
   ```
   `--out` must be a new directory each time.
3. Give them to the room:
   ```sh
   pi$ sudo sh /usr/local/lib/rupert/install_room_instance.sh --update kitchen /root/rupert-private/rooms/kitchen-2
   ```

**You should see** `KEPT`. It checks everything first, restarts that room's gateway, watches it, and goes back by itself if it doesn't come up well.
It prints where the undo is: `sudo sh /var/backups/rupert-gateway-kitchen-update-…/restore.sh`.

Some features also have to be turned on for the **tablet**. Always the Pi first, then the tablet; to undo, the tablet first.
A tablet that asks for something its gateway doesn't have is refused and shows `OFFLINE`.

```sh
computer$ python3 tools/ops/set-surface.py t380-kitchen work/bundle --surface kitchen --features room-lights,tv,tv-text --show
```

Name **all** the features the tablet should have, not just the new one. With `--show` it only says what would change. Without it, it changes the
tablet and prints how to undo it.

## Lights and scenes

Add a line to `lights`, and the light to every scene. Up to twelve lights a room.

- **Colour or warmth:** `"tones": true` on that light, and `"tone"` in a scene: `candle`, `warm`, `neutral`, `daylight`.
- **Two lamps that always go together** can be one group in Home Assistant instead: `"lamp_group": "light.den_lamps"` and
  `"scenes": {"movie": 25, "reading": 80}`.
- **GE Cync:** Home Assistant's Cync library drops some updates. `"cync": true` in `pi.json` and the command
  from part 4, step 5, install two repairs to it. They change another project's code inside the container, were tried
  only with version 0.6.1 of it, and are refused for any other. Leave it off unless your lamps misreport.

## A second room

1. Its lights in Home Assistant, a login `Den gateway` and its token in `/root/rupert-private/den.token` (part 4, steps 6 and 7).
2. `~/den.json` with `"room": "den"` and `"tablet": "rupert-t380-den"`, and its files in `/root/rupert-private/rooms/den`.
3. In `provision-t380.json`, copy the `kitchen` part to `den`, with port `9445` in both places and the den's directory. Its `surface` stays
   `kitchen`: that's the name of the layout, not of your room. Point `images` to the den's folder.
4. Part 3 for that tablet, from step 1. The system from step 5 can be used again; make a new image in step 6. Then step 10 of part 4, with `--room den`.

Ports go from 9444 to 9458, one for each room.

**A second tablet in the same room:** make its image, and in the configuration replace the enrolment's words from `--first-device` on with
`--enrol-device`, `{device_id}`, `{room}`, and `--remove` in the undo with `--unenrol-device`, `{device_id}`.

## TV

The `tv` line gives the remote: arrows, volume, home, back, mute, power. **Samsung only.** Turning a TV **on** depends on the TV;
many can't be woken over Wi-Fi. Home Assistant's Samsung page explains the TV's own setting for it.

**If nothing happens,** press the same key from Home Assistant (Developer tools → Actions → `remote.send_command`, `KEY_VOLUP`). If that
does nothing either, remove the TV there, add it again, and allow it on the TV.

### Typing on the TV

A keyboard on the panel, for search boxes. The gateway talks straight to the TV for this. The TV must be on.

```sh
pi$ sudo python3 ~/rupert-src/tools/ops/probes/tv-discover.py
pi$ sudo python3 ~/rupert-src/tools/ops/make-tvtext.py --size 50 --owner sam \
      --pairing-file /var/lib/rupert-gateway-kitchen-cache/tv-text-pairing.json /root/rupert-private/tvtext.json
pi$ HOST=$(sudo python3 -c 'import json; print(json.load(open("/root/rupert-private/tvtext.json"))["host"])')
pi$ cd /opt/rupert-gateway && sudo -u sam env PYTHONDONTWRITEBYTECODE=1 python3 tv_text.py pair --host "$HOST" \
      --pairing-file /var/lib/rupert-gateway-kitchen-cache/tv-text-pairing.json; cd
```

`--size` is your TV's size in inches; that's how it picks among several. At the last command the TV asks about "Rupert keyboard": choose **Allow** within 30 seconds.
Then the three steps at the top, with `--with /root/rupert-private/tvtext.json` added to the first command, and
`tv-text` for the tablet.

It fills the TV's own search boxes. Apps that draw their own letters, YouTube among them, ignore it.

### Finding a title and opening it

**Off until you do all of this, and the most fragile thing here.** You search on the panel and the title opens in its app on the TV.

- **Where the search looks is up to you.** Two things come with this repository: the **Plex** library servers your own Plex account can reach (`tools/ops/plex-link.py`
  links it, `--plex` names its file), and `sample`, six invented titles to see how the page works. A tap on one of those only opens an app.
  For the streaming services' own titles you add a source yourself: a file `gateway/catalogue_NAME.py` with a class `Source`, as `gateway/catalogue.py` describes. There's no official, free
  one that we know of, so read the terms of whatever you use. The words you search for go to it, and to your Plex servers if you link any.
- It needs a small helper app on the TV, which you sign with your own Samsung developer certificate, with the TV in Developer Mode.
- It was proven on **one** model year of Samsung TV (2024). Your TV may need its own entries in `gateway/tv-titles/launch-table.json`. A wrong app id
  once left a TV that had to be unplugged.

The order: [the helper's key and build](../../tv/helper/README.md); `make-tvtitles.py` on the Pi for `tvtitles.json` (`--source none --plex FILE` for Plex alone, `--source sample` to look around); install the helper; try it dry, then one app at
a time while you watch the TV (`tv_titles.py try`, then with `--send`); `--with …/tvtitles.json` in the three steps; last `tv-titles` for the tablet. Give the helper a port of its own, such as 9458.
Each program lists its own options with `--help`. This section isn't a from-zero recipe yet: the project has only ever done it in its own house.

## Doorbell

**Google Nest only.** The panel wakes and chimes when someone rings. **Picture and sound at the door are a separate choice.**

1. Add **Google Nest** in Home Assistant and follow [its page](https://www.home-assistant.io/integrations/nest/) exactly. You need your own Google Device Access
   project (US$5, once) and a Google Cloud project. Google allows this for personal use only. Set the sign-in screen's status to "In production", or it stops after seven days.
2. Ring the bell and check that Home Assistant shows it.
3. Home Assistant tells only an **administrator** about the bell's events. So make a second user, `Doorbell`, administrator, local network only, and put its token in
   `/root/rupert-private/doorbell.token`. This token can do anything in Home Assistant. It stays on the Pi in a file only the gateway reads.
4. In `kitchen.json`:
   ```json
   "doorbell": {"label": "Front door", "device_id": "FROM-THE-DEVICE-PAGE'S-ADDRESS",
                "chime": "event.front_door_chime", "motion": "event.front_door_motion"}
   ```
   Add `"camera": "camera.front_door"` only if you want to answer from the panel. The device id is the last part of the web address when you open the doorbell's device page.
5. The three steps at the top, with `--doorbell-token /root/rupert-private/doorbell.token`. For the tablet: `doorbell`, and `doorbell-call` for the picture and sound.

Only one room can have the doorbell. "Answer" lets you look and listen. It doesn't unlock anything, and nothing here can.

## Recipes

A page on the Pi where you send a recipe from a computer or phone; the kitchen's panel shows it, step by step.

**Anyone on your home network can open that page,** add and change recipes. Nothing is deleted for good: a removed recipe can be put back.

```sh
pi$ sudo sh ~/rupert-src/pi/bootstrap/open-for-an-hour.sh
computer$ RUPERT_PI=sam@panels.local sh tools/ops/refresh-pi-recipes.sh HEAD
```

Then `"recipes": true` in `kitchen.json` and the three steps at the top. The tablet needs nothing. Open **http://panels.local:9459** and send one by its link, as text, or with the
button you drag to your bookmarks.

## Weather and groceries

Only with your own **Rupert Home agent**, from this repository, deployed in your own Google Cloud project. It never calls your house: the Pi asks it, about once a minute.

**Weather:**

```sh
computer$ (cd ~/rupert/agents/home/functions && npm run mint:house -- --home home-1 --channel home-data --out ~/home-data.token)
computer$ ssh sam@panels.local 'umask 077; cat > home-data.token' < ~/home-data.token && rm ~/home-data.token
pi$ sudo sh -c 'python3 /home/sam/rupert-src/tools/ops/make-homedata.py --owner sam \
      --base-url https://REGION-PROJECT.cloudfunctions.net/house /root/rupert-private/homedata.json < /home/sam/home-data.token'
pi$ rm ~/home-data.token
```

(The first line goes to your copy of this repository, where the agents are; write its folder in place of `~/rupert`. The address is your Home agent's `house` function.) Then the three steps with
`--with /root/rupert-private/homedata.json`, and `home-data` for the tablet.

**You should see** the weather on the panel's first page within two minutes. If not:
`journalctl -u rupert-gateway-kitchen -n 80 -o cat | grep home_data` says `live`, or a word for what's wrong.

**Groceries:** the gateway can carry them the same way (`--channel groceries`, a file named `groceries.json`). But they show only on the whole-house layout,
and **that layout can't be set up in a new house yet**: it needs a file that only the project's older kind of room can make. Nothing here ever places an order.

**Recipes:** with this, Rupert can answer from the recipes you keep. The Pi sends Home a copy when it starts and when a recipe changes.
Make the credential as above with `--channel recipes` and copy it over as `recipes.token`. Then:

```sh
pi$ sudo install -d -o rupert-recipes -g rupert-recipes -m700 /etc/rupert-recipes
pi$ sudo sh -c 'python3 /home/sam/rupert-src/tools/ops/make-homedata.py --channel recipes --owner rupert-recipes \
      --base-url https://REGION-PROJECT.cloudfunctions.net/house /etc/rupert-recipes/home.json < /home/sam/recipes.token'
pi$ rm ~/recipes.token; sudo systemctl restart rupert-recipes
```

`journalctl -u rupert-recipes -n 20 -o cat | grep recipes_home` says `live`. To stop, remove `home.json` and restart the service.
