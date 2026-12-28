# 2. Try it on a computer

No tablet, no Pi, no account. You get the real panel program and the real gateway, talking to a pretend Home
Assistant with an invented kitchen.

**Label: tried from zero,** 26 December 2026, on one Mac with Apple silicon. No tablet is involved. Linux is untested.

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/), running, and Git. Get the repository this page
is in (the green **Code** button on its GitHub page gives the address), and go into the folder that holds `docs/`,
`gateway/` and `tools/`. Every `computer$` command in this guide is typed there.

```sh
computer$ git clone THE-ADDRESS
computer$ cd Rupert/surfaces
computer$ sh tools/tryout/tryout.sh
```

The first time it fetches Alpine Linux and Qt and builds the program, which takes some minutes. Then it says
it's ready. Open **http://localhost:8099**.

**You should see** the panel on the left, and on the right the pretend house with a list of what it was
asked to do.

## Things to do

1. Go to **Lights** and tap a light. The house on the right follows, and the list shows the request.
2. Tap the scene **Dinner**. All four lights change.
3. On the right, switch a light by hand, as if someone used the wall switch. The panel follows
   within about three seconds.
4. Go to **TV** and press a few keys. The list shows what a real TV would have been sent.
5. Open `tools/tryout/house.json`, change a light's name or a scene, stop with Ctrl-C and start again. The
   `room` part has the same form as the description you'll write for your own room in [part 4](4-pi.md). To put the file back as it was: `git restore tools/tryout/house.json`.

Weather, groceries, the doorbell and recipes aren't in the try-out.

## If something's wrong

| You see | Do |
|---|---|
| `Docker is installed and not running` | Start Docker Desktop, wait until it says it's running, try again |
| `port is already allocated` | Something else uses 8099: `RUPERT_TRYOUT_PORT=8098 sh tools/tryout/tryout.sh`, and open that port |
| The page is there and the panel is black | Give it half a minute. Then reload the page |
| The build stops | It needs the internet the first time. If it says it was killed, give Docker more memory |
| You want to start clean | `docker volume rm rupert-tryout-build` |

To check it without looking: `sh tools/tryout/tryout.sh --self-test`. It starts everything, touches one light
and ends with a line saying the touch reached the house.

The page is only on this computer. Ctrl-C stops everything, and nothing is left running.

Next: [3. The tablet](3-tablet.md)
