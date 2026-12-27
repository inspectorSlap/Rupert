# The link helper (production)

A small web app installed on a Samsung TV. A room's gateway opens it with the TV's own app
launch; it collects **one signed job** from that gateway, launches one streaming app at one
title, reports, and exits. It is what lets a tablet open a title (`protocol/tv-titles-v1.md`):
from the network a TV only opens apps.

The experiment that proved the route carried out any instruction from anyone. This one can't:

| | Experiment | This helper |
|---|---|---|
| What it can launch | any app, operation and data it is sent | a row of the reviewed launch table (`gateway/tv-titles/launch-table.json`) compiled into the build, with an id that fits the row's pattern |
| Who can instruct it | anything that answers on the receiver's address | the gateway that holds this TV's key: every job carries an HMAC-SHA256 over the job id, the row, the id, the helper's own fresh nonce and the table's tag |
| Replay | possible | the nonce is made per run; a job is good for ten seconds and the gateway serves it once |
| Other abilities | lists the TV's apps, reads their metadata | none: no `application.info` privilege, `<access origin>` is the gateway only |
| Afterwards | stays resident | exits when it has reported, or five seconds after it started |

App id `RupLink001.deeplinkhelper` (the one the TV's app launch was proven with): installing
this build replaces the experiment's on that TV.

## Files

- `main.js`: the helper. The same bytes run on the TV and under Node in the tests.
- `index.html`, `config.xml`: the page and the manifest (`GATEWAY-ORIGIN` is narrowed at build).
- `config.example.js`: the shape of `config.js`, which exists only in a build copy: this TV's
  gateway address, this TV's key, and the launch table's rows enabled for this TV's family.
- `build.py`: makes a key, makes a build copy, packages it.
- `harness.js`, `test_helper.py`: main.js under Node with a fake `tizen` object, judged against
  the gateway's own signing and launch-table code (`python3 -m unittest test_helper`; the
  JavaScript part is skipped where Node is not installed).

## Build and install (one TV)

Nothing here is done by the tests; the key, the address and the certificate stay out of Git.

```sh
# once per TV: its key (owner-only; the same key goes into that room's tvtitles.json)
python3 tv/helper/build.py --new-key ~/private/tvhelper-ROOM.key
# a build copy outside the repository, packaged with the Samsung certificate's security profile
python3 tv/helper/build.py --gateway http://PI-ADDRESS:PORT --key-file ~/private/tvhelper-ROOM.key \
        --family samsung-tizen-2024 --out ~/private/helper-ROOM --profile ruperthome
# install it: "The TV and the certificate" below
sdb connect TV-ADDRESS:26101 && sdb push ~/private/helper-ROOM/*.wgt /tmp/ && sdb shell 0 vd_appinstall RupLink001.deeplinkhelper /tmp/NAME.wgt
```

`PORT` is the room's helper port (9443 to 9459, the `helper.port` of its `tvtitles.json`) and
`PI-ADDRESS` the address that room's gateway listens on. Remove with
`sdb shell 0 vd_appuninstall RupLink001.deeplinkhelper`.

A helper must be rebuilt and reinstalled when the launch table changes (it refuses jobs from a
gateway whose table tag is not its own: `refused`, `table`), when the Pi's address or the
room's helper port changes, and when the key is replaced.

### The TV and the certificate

- On the computer: Tizen Studio's command line with the `TV-SAMSUNG-Public-WebAppDevelopment` package, an author certificate you
  sign yourself (`tizen certificate`) and a security profile (`tizen security-profiles add`; `--profile` above is its name).
- On the TV: turn on Developer Mode, give it this computer's address, and cut the TV's power once.
- `tizen install` reported a failure where the TV's own installer (`vd_appinstall`) succeeded, so use the line above.

The certificate's password and the TV's address stay out of Git.

## What to watch for on a TV

- `background-support` is still `enable`, as in the experiment: the report is sent after the
  launched app has taken the screen, and with it off the web engine may suspend the helper
  first. The helper exits by itself instead of lingering. If a run shows the report arriving
  with it off, turn it off.
- that leaving right after the launch does not take the launched app with it;
- that the TV's web engine sends the JSON `POST` (the listener answers its preflight);
- whether the helper survives Developer Mode being switched off, a TV software update, and
  the Samsung certificate's expiry (unknown).
