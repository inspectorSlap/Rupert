# Otto

Otto helps a child move from one part of the day to the next. A parent can tell Life that school starts late tomorrow. In the morning, the child can see what changed, what to do next and which choices are theirs to make. The same touchscreen becomes a puzzle board, a music player and a way to reach a parent.

## A day that changes with the child

Parents set the routine through Life’s Otto page, chat or tagged calendar events. Life passes changes through the Exchange. Otto’s [schedule compiler](functions/src/lib/scheduleV2/compile.ts) combines the usual day, fixed commitments, exceptions for a particular date and what the child has already done.

- **Wake up to the day that’s actually planned.** The [alarm](functions/src/lib/alarm.ts) checks the school schedule. A holiday or delayed opening skips the usual school alarm. Set a one-off alarm for a different time. With compatible lights, the room brightens as the [music rises](kiosk/src/lib/wakePhase.ts). The kiosk caches the plan so the alarm can still sound if Wi-Fi drops.
- **Make a choice and see the rest of the day adjust.** A child can mark a task done or choose which of two flexible activities comes first. The kiosk and server use the same scheduling code. The screen updates immediately and [Otto checks the choice](functions/src/services/dayState.ts) against today’s actual plan.
- **Move one class, keep the routine.** A [makeup day](functions/src/services/makeup.ts) moves this week’s class without changing every week that follows.

## Three ways to play

**The riddle.** A [morning riddle](functions/src/services/riddles.ts) stays open until the child solves it, asks for the answer or says they already know it. Ask for hints and try again after school. Already know this one? Otto can swap it immediately. It checks accepted answers first. A model can recognise an unexpected phrasing and return a verdict of correct, close or wrong. If the check fails, the guess stays unchecked. [The kiosk supplies the words](kiosk/src/lib/riddle.ts) the child reads.

**Two Truths and a Lie.** Pick the false claim, then flip all three to see how we know. The [rounds](kiosk/src/data/twoTruths.ts) are written by hand. Each [five-round session](kiosk/src/lib/twoTruths.ts) favours unseen rounds and shuffles the claims. Progress stays on the kiosk between sessions. Catch 25 lies to earn the **Lie Detector** badge.

**Circuit Lab.** Build a logic circuit on the touchscreen. Flip an input and see the result in the room itself. With [compatible bulbs](#room-lights), the left and right lights follow the board’s outputs. Otto [saves the original lighting](kiosk/src/lib/labLights.ts) before the puzzle starts and keeps that snapshot until the bulbs confirm the restore, even across a restart.

**Who writes the words?** Every riddle, hint, claim and piece of feedback in the games is written by people. A model never writes to the child there. The short notes on the schedule can come from Rupert: what a parent asked him to add, or what he found in [the school's mail](../life/README.md#between-briefs). A parent approves the senders, and gets a push saying what was added.

## A room of their own

The child can [send a message](functions/src/services/comms.ts) from the kiosk. A parent replies in email and the conversation continues on the screen. Notes, [music](#music) and [themes](#your-own-themes) make the room personal. Otto can also turn a picture into a theme. A model checks the image and suggests colours and framing, then code builds the day and night versions.

[Explore the feature notes](../life/src/self/features/otto.md) for quiet hours, reminders, badges and setup. To run the swarm without the kiosk, leave `agents.otto` out of the installation file.

## What is here

| Folder | Holds |
| --- | --- |
| `functions/` | Everything on the server: the schedule, alarms, mail, lights, riddles and themes |
| `kiosk/` | The page on the touchscreen |
| `pi/` | [The kiosk's computer](pi/README.md): one script that turns a Raspberry Pi into the kiosk |
| `build-kit/` | [The kiosk itself](build-kit/README.md): the screen, the Pi and a case to print, with a parts list and assembly steps |
| `scripts/` | Running Otto alone while you work on him, and signing in to Cync |
| `schedule.d.ts` | The shape of a stored schedule. Otto and Life both build with it |
| `firestore.rules`, `firestore.indexes.json` | The database's rules and indexes |

## Settings

One private JSON file, named by `agents.otto.profile` in the [installation file](../../docs/deploy.md#the-installation-file). Start from [the example](functions/src/profile/example.json), which is invented. A deployed Otto refuses to start without one.

| Setting | |
| --- | --- |
| `projectId` | Otto's own Google Cloud project |
| `exchangeUrl` | The Exchange's base address. The staging script fills it in. Empty means Otto works [without Life](#without-life) |
| `childName`, `childAge` | Used in emails and in what the model is told |
| `childSubject`, `childPossessive`, `childPlural` | `they`, `their`, `true`, or for example `she`, `her`, `false` |
| `parents` | The grown-ups the child can write to and hear from. Dad and Mom if left out. See [Parents](#parents) |
| `timezone` | For the schedule, the alarm and the morning riddle |
| `alarm` | Whether there is a wake-up alarm (`on`, true if left out), its school-day time before anyone changes it, and the latest time the child may set |
| `roomLights` | How the Room page reaches the lights: `direct` to the bulbs, the default, through the `house`'s own system, or `none`. See [Room lights](#room-lights) |
| `dayWindows` | Wake, bedtime and school hours until the schedule sets them |
| `schedule` | A first week for `npm run seed`. `null` uses an invented one |
| `riddles` | Your riddles, in the order they go up. `null` uses a short sample. Keep them out of the child's reach: the answers are in there |
| `kiosk` | For the kiosk's page: where to work out sunset, the Firebase web settings, and your own themes |

And under `agents.otto.env`:

| Setting | |
| --- | --- |
| `RUPERT_OTTO_MODEL` | `direct`, or leave it out for a [lens](../../docs/models.md) |
| `APERTURE_ENDPOINT` | The lens address, if you use one |
| `OTTO_MEET_URL` | One fixed Google Meet room for Face Chat. Without it, each one starts a new meeting |

His keys are in [Credentials](../../docs/credentials.md). Mail needs a Gmail account of Otto's own, with an app password.

**The `kiosk` part is public.** It is written into the page, and so are the child's name, the times, and each parent's id, name and colour. Anyone who has the page's address can read them. Use names you don't mind there: "Nana", not a full name. The rest needs the kiosk's sign-in.

## Parents

Leave `parents` out and they are Dad and Mom. Otherwise list one to eight grown-ups, in the order the kiosk shows them:

```json
"parents": [
  { "id": "papa", "name": "Papa" },
  { "id": "nana", "name": "Nana", "color": "amber" },
  { "id": "sam", "name": "Sam" }
]
```

- **`id`** is kept in every message and names the person's address. Small letters, digits and dashes. Don't change it later: to call Dad "Papa", keep the id `dad` and change the name.
- **`name`** is what the child sees, up to 24 letters. No two alike.
- **`color`** is for that person's messages: `blue`, `magenta`, `amber`, `violet` or `lime`. Left out, the kiosk picks one.

**Addresses are not settings.** They are in the secret `OTTO_PARENTS`, under the same ids: `{"papa": "papa@example.com", "nana": "nana@example.com", "sam": "sam@example.com"}`. The kiosk doesn't offer anyone who has no address there, and Otto's log says who that is when he starts. A new secret counts once Otto is deployed again.

With one parent there is nothing to choose. With two the child can also pick Both, and with more, Everyone.

**Two can share an address.** They get one email between them. An answer to a message that was only to Mom shows as Mom's. Otherwise Otto can't know which of them wrote, so the kiosk says "Dad or Mom".

**Taking someone off the list** keeps their old messages on the kiosk, under their id: `nana` is Nana. They get no more mail, and nothing they send is shown.

Rupert learns the ids and names from Otto's status report, within a quarter of an hour of a change, so "tell Riley good luck from Nana" works. The first one listed is who a message is from if you don't say.

## Your own themes

Add them under `kiosk.skins`, in the shape of the ones in [`skins.ts`](kiosk/src/lib/skins.ts). For a picture, put the file in a folder of its own, name that folder in `agents.otto.kioskFiles` in the installation file, and point the theme at it: `skins/dragon.webp` in the folder is `"src": "/skins/dragon.webp"`. Use pictures you have the right to use: the page is on the internet.

## Music

The alarm's songs are by other people, who allow sharing with credit. [CREDITS.md](kiosk/public/alarm/CREDITS.md) names them, and so does the kiosk's alarm page. Keep both if you pass this on.

## Room lights

Otto can drive one group of GE Cync bulbs. GE offers no public way to do this. Otto speaks the protocol its app uses, as the [cync_lights](https://github.com/nikshriv/cync_lights) project worked it out, so it may stop working at any time. Without `CYNC_CREDENTIALS` holding a real sign-in, the alarm rings with no lights and the Room page says they are offline.

To sign in, from `agents/otto` and with `gcloud` signed in to Otto's project:

```sh
export OTTO_PROJECT=your-otto-project
node scripts/cync/login.mjs
node scripts/cync/discover.mjs
node scripts/cync/test-room.mjs purple
```

The second one asks which group Otto may control. The third turns it purple. Deploy Otto again afterwards.

**If the house already has a system for its lights**, the Room page can use that one: set `roomLights` to `house`, and pair [the kiosk's computer](pi/README.md#lights-through-the-house) with it. The page then has the house's colours and the room's own scenes. Both bulbs change together, and each can still be turned on or off alone. The alarm's sunrise and the puzzles still go straight to the bulbs, so keep `CYNC_CREDENTIALS` if you use them.

With `none`, the Room page is only the alarm, or isn't there at all if that is off too.

## First steps after deploying

Run these from `agents/otto/functions`, signed in to Otto's project, with `RUPERT_OTTO_PROFILE` set to your settings file.

1. **Write the first week:** `OTTO_SEED_PROD=1 npm run seed`. This resets the schedule and the kiosk's settings, so do it only on a new installation.
2. **Turn on the schedule.** In Firestore, set `scheduleEngine` to `v2` in `appConfig/kiosk`. Until then the kiosk shows the older weekly routine.
3. **Make a setup code for the kiosk:** `npm run build`, then `node lib/scripts/device-enrollment.js issue --project your-otto-project`. Type it on the kiosk within half an hour. `revoke` signs the kiosk out.
4. **Set up the [kiosk's computer](pi/README.md).** To hang it on a wall, [build the case](build-kit/README.md). Any computer with a browser will do for a try: open the page's address.

The kiosk picks up later versions by itself, within about three minutes. It waits while a message is being written, but not for an alarm, so deploy when the child isn't using it.

## Without Life

Otto runs the kiosk by himself. Life is how parents change the schedule from chat, his Otto page or the calendar, so without him:

- change it with Otto's own admin functions (`adminGetSchedule`, `adminSetSchedule` and the others in [`adminV2Api.ts`](functions/src/admin/adminV2Api.ts)), which take the key in `OTTO_ADMIN_KEY`
- look in Otto's logs for a broken job, because nobody tells you

## Work on it

From `agents/otto`:

```sh
npm --prefix functions ci && npm --prefix kiosk ci
scripts/harness.sh
```

That runs Otto alone, with an invented week and a page that reloads as you edit. A bar along the bottom freezes and moves the clock. `scripts/ctl.sh help` lists ways to change the day.

`scripts/check-agent.sh otto`, from the top of the repository, runs all the tests. No test calls a model, sends mail or touches a light.
