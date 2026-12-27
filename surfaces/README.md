# Rupert Surfaces

What belongs on a screen depends on where you stand. At the stove you want the next recipe step to stay visible while your hands are busy. By the front door you might want to turn off the lights across the house. Rupert Surfaces gives each tablet its own layout and a gateway on the Raspberry Pi that decides what that screen can do.

[Try a panel and a pretend house on your computer](docs/build/2-try-it.md) before choosing hardware. The [build guide](docs/build/README.md) targets Samsung SM-T380 and SM-T385 tablets running Linux and Qt.

## Cook from a recipe you keep

Send a recipe from a browser to the Pi with a bookmark button, paste a link or paste the text. The [recipe service](recipes/README.md) keeps an editable copy in the house. The page you found it on can disappear and you still have your version. [Recipe storage](recipes/store.py) keeps the previous 20 versions, lets you put back a removed recipe and protects your edits when the original is sent again.

On a tablet with the [recipe page](runtime/surfaces/manylights/RecipesPage.qml), a newly sent recipe can wake the screen and open right away. Tick off ingredients and follow the steps. Switch from the main dish to the sauce and back. The [recipe view](runtime/presenters/RecipesPresenter.qml) remembers your place in each during the session and keeps the display awake for up to three hours after the last touch.

The [household layout](runtime/surfaces/household/GroceriesPage.qml) brings [Home’s weekly plan](../agents/home/README.md) into the kitchen. Check the cupboard, adjust quantities, swap an item, look up prices or move the shopping day. Groceries travel through Home. Recipes stay on the Pi.

## Give each room the controls it needs

- **Set a scene by feel.** Adjust the lights until they look right, then hold a scene to [save the room as it is](gateway/saved_scenes.py). When configured to share the same scene file, the room tablet and [whole-house panel](gateway/house.py) see the same change. From the latter you can check lights across rooms and turn off a TV left on elsewhere.
- **Find a film from the wall.** With a compatible TV setup, [search the catalogue](gateway/tv_titles.py), choose a title and launch it on the room’s TV. The panel can also [type into an open text box](gateway/tv_text.py) on a supported Samsung TV.
- **See who rang.** A [doorbell event](gateway/doorbell.py) can wake a sleeping panel. The gateway reconciles notifications about the same press so a clip arriving later doesn’t ring the house again. Open the [live view](gateway/doorbell_call.py) to watch and listen. Audio travels from the door to the tablet only.

## Build a surface for another room

Start with a [room layout](runtime/surfaces/README.md). The shared runtime handles the connection and common controls. A layout arranges those controls for the room. The [gateway](gateway/capabilities) checks the device and exposes its allowed actions. Changing the layout alone grants no new access.

For example, a reading nook could use the [two-lamp layout](runtime/surfaces/twolamps) with a saved evening scene. A kitchen could use [Many lights](runtime/surfaces/manylights) with the recipe service enabled. Follow the [layout guide](docs/layouts/README.md) to make your own. The Pi runs a gateway for each room, talks to Home Assistant and initiates the connection to Home. Tablets can stay on the house network.

## Start here

| Doc | What |
|---|---|
| [docs/build/](docs/build/README.md) | **build one yourself**, from nothing: what to buy, a try-out on a computer (`sh tools/tryout/tryout.sh`), the Pi, the tablet, safety. Only partly followed from scratch so far; the page says which parts |
| [docs/architecture.md](docs/architecture.md) | how it works today: tablet, gateway, Home Assistant, contracts, code map |
| [docs/deployment.md](docs/deployment.md) | how changes reach the Pi and tablets, with their undo |
| [docs/layouts/](docs/layouts/README.md) | how to make a room look different: a new layout, its rules, and what was learned |
| [THIRD_PARTY.md](THIRD_PARTY.md) | what isn't Apache 2.0, and whose work this stands on |

## Layout

```
gateway/            the Pi gateway (one code base, one instance per room) and its installers
gateway/home-assistant/   Home Assistant container setup, Cync repairs, maintenance tools
recipes/            recipe collection and browser page on the Pi
tv/                 helper for compatible TVs
runtime/            the tablet's Qt runtime, shared system UI, room packs, simulator
runtime/appliance/  on-tablet session, watchdog, power policy, installers
protocol/           the versioned contracts between tablet and gateway
pi/                 Pi host setup: firewall, and bootstrap/ to build or rebuild the Pi
hardware/           tablet image sources and fixes (sm-t385/, sm-t380/), and own-build/ for anyone's own image
hardware/stands/, hardware/presence-sensor/   models to print: two tablet stands, and a case for a presence sensor
provisioning/       build-input inventory and checks
tools/ops/          tablet-ssh, stdin installers, shell-test runner
tools/deploy/       Home Assistant token tools
tools/tryout/       a panel, its gateway and a pretend house on a computer (docs/build/2-try-it.md)
docs/               documentation (see above)
```

## Common tasks

```bash
tools/ops/tablet-ssh --list                     # the tablets in the private fleet file
echo 'uptime' | tools/ops/tablet-ssh t380-a     # run a script as root on a tablet
ssh "$RUPERT_PI"                                # the Pi (key-only)
make test                                       # every test suite (tools/test-all.sh; see Tests)
tools/ops/run-shell-tests.sh                    # installer shell tests in a throwaway container
```

Private things never go in Git: tokens, credentials, device identifiers, addresses, entity ids,
household names, firmware, built images. They live in `artifacts/private/` (ignored) and on the
devices.

## Tests

`make test` (or `tools/test-all.sh`) runs every test in the repository and exits non-zero if any suite fails or cannot run. Name parts to run only those, e.g. `tools/test-all.sh python` or `make test-shell`:

| Part | What runs | Needs |
|---|---|---|
| `python` | every `test_*.py` in Git, one `unittest` run per directory (gateway, gateway/home-assistant, provisioning, protocol/home-data, runtime/appliance, hardware tools, tools/ops, tools/checks, tools/codegen/tests); a test file without `unittest` runs as a script | `python3` |
| `shell` | every `test_*.sh` installer sandbox, each in its own fresh root container with `--network none`, four at a time ([tools/docker/test-all.Dockerfile](tools/docker/test-all.Dockerfile)) | Docker |
| `ctest` | the runtime's CMake build with `-DSURFACE_SIMULATOR=ON` and `ctest` offscreen (model, bindings, startup, pack load, QML pack tests) in an Alpine Qt 6.12 container, then the gateway suite again with `RUPERT_PROBE` set to the `transport-probe` it built, and the protocol-schema runtime equivalence test (`tools/codegen/tests`) against that Qt | Docker |
| `ha` | the gateway/home-assistant tests that import Home Assistant or pycync, inside the pinned Home Assistant image (`RUPERT_HA_IMAGE` overrides it) | Docker |
| `checks` | `tools/codegen/generate.py --check`, `provisioning/inventory.py --check`, `git diff --check HEAD`, `tools/checks/references.py` (no page or path points to a file that isn't there) and `tools/checks/private-data.py` (no home-network address, MAC, serial, key, home path, private file name or record of a room in a tracked file, and no picture that nobody has looked at (`tools/checks/pictures.json`); Wi-Fi names and entity ids from `private-terms.txt` and first names from `private-names.txt` in `artifacts/private/` when they exist; deliberate values in `tools/checks/private-data-allow.json`; `--public` for what may be published) | `python3`, Git |

Containers get a tar of the Git-tracked files as they are in the working tree, so `git add` a new file before it is tested. `RUPERT_TEST_REVISION=<commit>` tests a commit instead. Logs and `SUMMARY.txt` go to `RUPERT_TEST_LOGS` (default: a new temporary directory). Off-screen Qt tests use the software renderer and are never evidence about a tablet's GPU path. Nothing here touches the Pi, a tablet or the home network.

GitHub Actions runs the same parts as four jobs, once for each push to a pull request and once for what lands on `main`. A slow suite is left out when the change touches nothing it reads: [tools/checks/affected.py](tools/checks/affected.py) says what each reads, a path it does not name runs everything, and each container is given only the files its rule names, so a rule that says too little fails its own suite. The private-data check and the quick suites always run. `tools/test-all.sh` with no arguments leaves nothing out.

To look at a surface there is no need for any of this: `tools/look.sh kitchen` opens it in a window on this Mac from the source as it is, and opens it again about five seconds after a file under `runtime/` is saved ([tools/look.sh](tools/look.sh)).

[build-bundle.sh](runtime/appliance/build-bundle.sh) runs `shell` and `ha` on the revision it builds, then every runtime and gateway suite against its ARM64 build, before it assembles a bundle.

## Licence

Apache 2.0 ([LICENSE](LICENSE)), except the parts that came with a licence of their own: kernel patches and drivers, device trees, camera packages, a
repair to a Home Assistant library, and fonts. Each such folder says so, and [THIRD_PARTY.md](THIRD_PARTY.md) lists them all.
