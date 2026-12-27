# Otto: the child's kiosk

What `agents/otto` does and doesn't do, one topic at a time.

<!-- spec id=otto aliases="otto agent|rupert otto|who is otto|kiosk agent|the child's agent" -->
### Otto
- **Does:** Runs {{child}}'s day on a touchscreen kiosk: the schedule and its alarms, messages to and from the parents, notes, encouragements, themes, the room's lights, puzzles with badges, and a riddle.
  - The functions hold every secret and make every write. The kiosk shows what the database holds and asks the functions to change it.
  - Life is the only agent that changes Otto's schedule, day windows and encouragements, over the Exchange. Without an Exchange Otto runs the kiosk by himself, and the schedule changes only through his admin web addresses.
  - Two kinds of model call: turning a picture into a theme, and judging a riddle guess that code can't match. Everything else is code.
- **Triggers:** Taps on the kiosk, its own schedules, a parent's email, and changes sent by Life.
- **Code:** `agents/otto/functions/src/index.ts`, `agents/otto/functions/src/lib/runtime.ts`, `agents/otto/functions/src/lib/types.ts`, `agents/otto/functions/src/profile/settings.ts`
- **Settings:** One settings file: {{child}}'s name, age and pronouns, the parents, the time zone, the alarm's times, the day windows, a first week and the riddles. `RUPERT_OTTO_MODEL` picks a lens or Anthropic directly.
- **Data:** Its own project and Firestore. No other agent reads them.
- **Depends on:** schedule, admin-ops, status-report, life:otto
- **Does not:**
  - Chat with {{child}}, listen, or speak. A message sent as "Chat" is an email to a parent.
  - Read a calendar or school email. Life does both and writes the result into Otto's schedule.
  - Tell Life or anyone else what is in {{child}}'s messages, notes or riddle guesses.
<!-- /spec -->

<!-- spec id=kiosk aliases="kiosk app|the wall|wall screen|kiosk pages|otto screen|touchscreen" -->
### The kiosk's page
- **Does:** Shows eight pages on the touchscreen: Home, Week, Messages, Notes, Room, Skins, Puzzles and Settings.
  - It follows the database as it changes. Every tap that changes something goes to a function, which decides.
  - A tap that fails says so. An unsent note or message stays on the kiosk through a reload.
  - If a day can't fit everything, a strip along the edge says so.
- **Triggers:** {{child}}'s taps, and changes in the database.
- **Code:** `agents/otto/kiosk/src/App.tsx`, `agents/otto/kiosk/src/main.tsx`, `agents/otto/kiosk/src/firebase.ts`, `agents/otto/kiosk/src/installation.ts`, `agents/otto/kiosk/src/store/otto.ts`, `agents/otto/kiosk/src/components/SideNav.tsx`, `agents/otto/kiosk/src/components/WeekView.tsx`
- **Settings:** {{child}}'s name, the parents' names, the time zone and the project, written into the page when it is packaged. Anyone with the page's address can read them.
- **Depends on:** device-auth, schedule, kiosk-update
- **Does not:** decide anything the server should; call a model; keep the chosen theme anywhere but on the kiosk.
<!-- /spec -->

<!-- spec id=home-screen aliases="home page|guidance tile|day rail|coming up|reminder lane|get ready checklist" -->
### The Home page
- **Does:** Shows what to do now and next.
  - One large tile: the current part of the day in words, what to bring to the next thing, and countdowns to getting ready and leaving. In quiet moments it shows an encouragement or asks about the riddle, beside those words.
  - A line of the whole day, what is coming up in the next seven days, the day's and week's reminders, and how much is done.
  - Buttons: already did it, skip, pause (the "bathroom button"), and moving a class to its makeup day.
  - A get-ready checklist, with a celebration at the end.
- **Triggers:** The clock and the day's schedule.
- **Code:** `agents/otto/kiosk/src/screens/Home.tsx`, `agents/otto/kiosk/src/components/GuidanceCard.tsx`, `agents/otto/kiosk/src/components/PhaseTimeline.tsx`, `agents/otto/kiosk/src/components/StatsRibbon.tsx`, `agents/otto/kiosk/src/lib/phases.ts`, `agents/otto/kiosk/src/lib/headline.ts`
- **Depends on:** schedule, day-state, makeup, nudges, riddles
- **Limits:** The makeup button always reads "move to Saturday", whatever day the class is made up.
- **Does not:** tick off the checklist anywhere but on the kiosk.
<!-- /spec -->

<!-- spec id=transition-alarms aliases="transition alarm|takeover|get ready alarm|time to leave|homework lock|celebration|chime" -->
### Alarms during the day
- **Does:** Fills the screen when it's time to get ready, time to leave, or time to confirm the homework is done, with a chime. A celebration follows a finished checklist.
  - The homework question stays until it is answered. The others go away by themselves.
  - Nothing fires while the day is paused.
- **Triggers:** The clock reaching a point in the day's schedule.
- **Code:** `agents/otto/kiosk/src/components/TransitionAlarm.tsx`, `agents/otto/kiosk/src/lib/phases.ts`
- **Settings:** Flashy, subtle or off, on the kiosk's Settings page. A reload puts it back to flashy.
- **Depends on:** schedule, day-state
- **Does not:** reach a parent or any other device.
<!-- /spec -->

<!-- spec id=kiosk-settings aliases="settings page|alarm mode" -->
### The kiosk's Settings page
- **Does:** Sets how loud the day's alarms look, and has buttons to try them.
- **Triggers:** Taps on the page.
- **Code:** `agents/otto/kiosk/src/App.tsx`
- **Depends on:** transition-alarms
- **Does not:** save anything, or change the wake-up alarm, which is on the Room page.
<!-- /spec -->

<!-- spec id=screensaver aliases="sleep screen|away screen|night light|night mode|day and night theme|sunset" -->
### Screensavers, day and night
- **Does:** Shows a dark sleeping face from bedtime to wake-up, and a quiet awake one during school hours. On a day off there is none, and on a half day it ends with school. A touch brings the screen back, and then everything on it works, the riddle too.
  - The page turns dark at sunset, worked out on the kiosk for the place in the settings.
- **Triggers:** The clock.
- **Code:** `agents/otto/kiosk/src/components/Screensaver.tsx`, `agents/otto/kiosk/src/lib/daytime.ts`, `agents/otto/kiosk/src/lib/sun.ts`
- **Settings:** `kiosk.sunset`. The hours come from the day windows; `nightStart` in the database replaces the sunset with a fixed time.
- **Depends on:** routine-v1
- **Limits:** It uses the kiosk computer's clock and time zone.
- **Does not:** dim or switch off the screen itself.
<!-- /spec -->

<!-- spec id=quiet-hours aliases="quiet hours|do not disturb" -->
### Quiet hours
- **Does:** Nothing. The database has a setting by this name that no code acts on.
- **Code:** `agents/otto/functions/src/lib/types.ts`, `agents/otto/kiosk/src/store/otto.ts`
- **Data:** `appConfig`
- **Does not:** silence an alarm, a message or an email at night.
<!-- /spec -->

<!-- spec id=kiosk-update aliases="soft reload|new build|kiosk update|reload the kiosk" -->
### Picking up a new version
- **Does:** Looks every few minutes for a newer page, or one with other settings, and reloads itself. Nobody has to touch the kiosk.
  - It waits while a note or message is being written.
- **Triggers:** Half a minute after the page opens, then every three minutes.
- **Code:** `agents/otto/kiosk/src/lib/softReload.ts`, `agents/otto/firebase.json`
- **Depends on:** kiosk
- **Does not:** wait for an alarm or a quiet time of day; keep an old version to go back to.
<!-- /spec -->

<!-- spec id=pi aliases="raspberry pi|kiosk computer|kiosk hardware|watchdog|nightly reboot|boot splash" -->
### The kiosk's computer
- **Does:** One script turns a Raspberry Pi into the kiosk: it starts on Otto's page, full screen, and comes back to it after a crash or a power cut.
  - It restarts every night at 3:00 and lowers the brightness in the evening, if the screen allows it.
  - Until there is a network it says it is connecting.
  - Sound goes to a USB speaker if there is one, else to the screen.
  - Optional: a read-only system, sign-in by key only, Tailscale for reaching it from outside, and the program that takes the Room page's taps to the house's own light system.
- **Triggers:** Someone runs the script on the Pi.
- **Code:** `agents/otto/pi/provision-otto.sh`, `agents/otto/pi/lock-ssh.sh`, `agents/otto/pi/check-ssh-match-policy.py`, `agents/otto/pi/house-lights.sh`, `agents/otto/pi/README.md`
- **Settings:** `OTTO_URL`, the address of the page.
- **Depends on:** kiosk, device-auth, kiosk-update
- **Does not:** hold a key, but for the one to the room's lights when they go through the house; set its own time zone; update its own software; change when Otto is deployed.
<!-- /spec -->

<!-- spec id=skins aliases="skin|themes|theme picker|skin gallery" -->
### Themes on the kiosk
- **Does:** Offers a gallery of themes, each with a day and a night look. One made from a picture joins them, and is put on by itself once when it is new.
- **Triggers:** A tap on the Skins page.
- **Code:** `agents/otto/kiosk/src/lib/skins.ts`, `agents/otto/kiosk/src/screens/Skins.tsx`, `agents/otto/kiosk/src/components/SkinFrame.tsx`
- **Settings:** `kiosk.skins` adds the family's own, and `agents.otto.kioskFiles` their pictures.
- **Depends on:** skin-composer
- **Does not:** make a theme from an emailed photo, though the page has a tile that says so. The tile does nothing.
<!-- /spec -->

<!-- spec id=puzzles aliases="learn|learn page|puzzle chapters|circuit lab|logic gates|two truths|two truths and a lie|otto lies|lie detector" -->
### Puzzles
- **Does:** Has two chapters to play, and the riddle. Two more are shown as coming.
  - Circuit Lab: lessons and puzzles about logic gates. The board drives the room's real lights, left and right. Leaving puts the lights back as they were, even after a crash.
  - Two Truths and a Lie: three claims, one of them false, then how we know. The rounds are written by hand and ship with the kiosk.
  - Finishing the lab, or catching 25 lies, earns a badge.
  - A round in progress survives a reload. A hard puzzle can be saved to Notes for later.
- **Triggers:** The Puzzles page, or an encouragement that offers one.
- **Code:** `agents/otto/kiosk/src/screens/Learn.tsx`, `agents/otto/kiosk/src/screens/TwoTruths.tsx`, `agents/otto/kiosk/src/lib/chapters.ts`, `agents/otto/kiosk/src/lib/twoTruths.ts`, `agents/otto/kiosk/src/data/twoTruths.ts`, `agents/otto/kiosk/src/lib/labBridge.ts`, `agents/otto/kiosk/src/lib/labLights.ts`, `agents/otto/kiosk/public/lab/circuit/index.html`
- **Depends on:** room-lights, badges, notes, riddles
- **Limits:** Progress is kept on the kiosk only, so a new kiosk starts again. Badges are kept.
- **Does not:** use a model, earn bedtime tokens, or read a puzzle aloud. Take the lights unless it could first save how they were.
<!-- /spec -->

<!-- spec id=schedule aliases="schedule v2|day schedule|compiled day|itinerary|schedule engine|baseline|fixtures|occurrences|one offs|half day|day off|week" -->
### The day's schedule
- **Does:** Keeps {{child}}'s week as one document and works out each day from it: the usual shape of a school day, a Friday, a Saturday and a Sunday, weekly classes, this week's exceptions, and dated changes and reminders.
  - The same code runs on the kiosk and on the server, so a tap rearranges the day at once and the server can check it.
  - Things that can move make room for things that can't. Only something marked optional is ever dropped. What can't fit is kept and flagged.
  - Every change names the version it was based on. A change based on an old version is refused, so two editors can't overwrite each other.
- **Triggers:** The kiosk showing a day, a tap, or a change from Life.
- **Code:** `agents/otto/schedule.d.ts`, `agents/otto/functions/src/lib/scheduleV2/compile.ts`, `agents/otto/functions/src/lib/scheduleV2/validation.ts`, `agents/otto/functions/src/lib/scheduleV2/seedData.ts`, `agents/otto/functions/src/services/scheduleSource.ts`
- **Settings:** `appConfig/kiosk.scheduleEngine` in the database: `v2` shows this schedule, anything else the older weekly routine.
- **Data:** `scheduleV2`
- **Depends on:** day-state, routine-v1, prune-schedule, admin-ops
- **Limits:** It is a fixed set of rules, not a search for the best possible day.
- **Does not:** Save a compiled day; fill itself from a calendar; accept a change it can't check.
<!-- /spec -->

<!-- spec id=routine-v1 aliases="routine|v1 routine|weekly routine|day windows|school hours" -->
### The older weekly routine, and the day windows
- **Does:** Holds a plain list of times for each weekday, with changes for single dates, and the wake, bedtime and school hours the kiosk's screensavers use.
  - The routine shows only while the schedule engine is not `v2`. The day windows are always used.
  - Saving a full school-day shape in the newer schedule also updates the day windows.
- **Triggers:** Life's `getConfig` and `setConfig`.
- **Code:** `agents/otto/functions/src/lib/routineSchema.ts`, `agents/otto/functions/src/services/adminConfig.ts`
- **Data:** `routine`, `appConfig`
- **Depends on:** admin-ops
- **Does not:** Work anything out on the server.
<!-- /spec -->

<!-- spec id=day-state aliases="mark done|already did it|skip|pause|bathroom button|tokens|bedtime bank|dinner before or after" -->
### Today's taps
- **Does:** Records what {{child}} did today: done, skipped, paused. The day rearranges itself around it.
  - Done and skipped cancel each other out, and either can be undone.
  - A fixed event (school, a class, an appointment) can't be marked done or skipped.
  - Bedtime tokens can push lights-out later, up to a cap, if the schedule sets a rule for them.
- **Triggers:** A tap on the kiosk, or Life's `setDayState`.
- **Code:** `agents/otto/functions/src/services/dayState.ts`, `agents/otto/functions/src/callables/markDone.ts`, `agents/otto/functions/src/callables/skipBlock.ts`, `agents/otto/functions/src/callables/setHold.ts`, `agents/otto/functions/src/callables/setChoice.ts`, `agents/otto/functions/src/callables/awardTokens.ts`
- **Data:** `dayState`
- **Depends on:** schedule
- **Does not:** Let the clock finish a task; only a tap does. Let the kiosk award tokens. Nothing on the kiosk earns them or offers the dinner-before-or-after choice yet.
<!-- /spec -->

<!-- spec id=makeup aliases="makeup class|missed class|move a class" -->
### Moving a class to its makeup day
- **Does:** Moves a weekly class {{child}} can't make to that class's makeup day in the same week.
- **Triggers:** The makeup button on a class that has a makeup day.
- **Code:** `agents/otto/functions/src/services/makeup.ts`, `agents/otto/functions/src/callables/scheduleMakeup.ts`
- **Data:** `scheduleV2`
- **Depends on:** schedule
- **Does not:** Move a class that has no makeup day, or move one to another week.
<!-- /spec -->

<!-- spec id=prune-schedule aliases="schedule cleanup|old one offs" -->
### Nightly schedule cleanup
- **Does:** Removes dated changes and this-week exceptions once their day has passed. A reminder for a whole week stays through that week.
- **Triggers:** Every night at 3:00 in the settings' time zone.
- **Code:** `agents/otto/functions/src/scheduled/pruneSchedule.ts`, `agents/otto/functions/src/services/pruneSchedule.ts`
- **Data:** `scheduleV2`
- **Does not:** Change what the kiosk shows today, or touch the weekly shape or the classes.
<!-- /spec -->

<!-- spec id=checklists aliases="checklist|reminders|gates|scheduler|every minute" -->
### The minute check, and the older checklists
- **Does:** Runs every minute. It marks the kiosk offline when its check-ins stop, and finishes work that was interrupted: judge jobs, riddle guesses and parent emails.
  - It also runs an older set of repeating checklists, reminders and locks. The kiosk no longer shows those.
- **Triggers:** Every minute.
- **Code:** `agents/otto/functions/src/scheduled/evaluateSchedules.ts`, `agents/otto/functions/src/services/schedules.ts`, `agents/otto/functions/src/services/checklists.ts`, `agents/otto/functions/src/callables/completeItem.ts`, `agents/otto/functions/src/lib/gates.ts`
- **Data:** `checklists`, `checklistRuns`, `reminders`, `gates`, `system`
- **Limits:** After an outage it catches up on at most `MAX_LOOKBACK_MS` in `schedules.ts`.
- **Does not:** Show a checklist, a reminder or a lock on the kiosk. The get-ready list is part of the schedule.
<!-- /spec -->

<!-- spec id=device-auth aliases="enrollment|setup code|sign in the kiosk|new kiosk|who can read" -->
### Signing in the kiosk
- **Does:** A parent types a one-time setup code on the kiosk once. It then stays signed in through crashes, restarts, power cuts and updates.
  - One kiosk is signed in at a time. A new code takes over only when it is used, unless it was made to sign the old one out first.
  - The kiosk may read only the collections it shows, and write to none. Every function checks that the caller is the signed-in kiosk.
  - Wrong codes are limited for each caller, and never use up the code.
- **Triggers:** Someone with access to the project runs the enrollment command.
- **Code:** `agents/otto/functions/src/scripts/device-enrollment.ts`, `agents/otto/functions/src/lib/device-enrollment.ts`, `agents/otto/functions/src/lib/auth.ts`, `agents/otto/functions/src/callables/provisionDevice.ts`, `agents/otto/functions/src/callables/resumeDevice.ts`, `agents/otto/firestore.rules`
- **Settings:** `issue`, `reissue` or `revoke` with `--project`.
- **Data:** `deviceEnrollment`, `deviceEnrollmentAttempts`
- **Limits:** A code lasts `ENROLLMENT_TTL_MS`, with `ENROLLMENT_CALLER_FAILURES` wrong tries per caller (`device-enrollment.ts`).
- **Does not:** Offer a sign-out button on the kiosk, or let two kiosks run at once.
<!-- /spec -->

<!-- spec id=kiosk-heartbeat aliases="heartbeat|is the kiosk on|kiosk online|kiosk liveness" -->
### The kiosk's check-in
- **Does:** Notes the last time the kiosk's app called in, with its version. After a few minutes of silence the kiosk counts as offline.
- **Triggers:** The kiosk, about once a minute.
- **Code:** `agents/otto/functions/src/callables/heartbeat.ts`, `agents/otto/functions/src/services/schedules.ts`
- **Data:** `deviceState`
- **Depends on:** status-report, checklists
- **Limits:** `STALE_HEARTBEAT_MS` in `schedules.ts`.
- **Does not:** Alert anyone by itself.
<!-- /spec -->

<!-- spec id=status-report aliases="health|status|otto status|is otto healthy|otto exchange key|key rotation" -->
### Otto's status and his Exchange key
- **Does:** Tells Life how Otto is doing, and replaces his own Exchange key and webhook secret when they are due.
  - An empty `exchangeUrl` means there is no Exchange. Then he does neither, and a broken job shows only in his logs.
  - The report covers whether the kiosk is checking in, whether the minute check is running, whether the model can be reached, and each scheduled job. Its colour is the worst of them. Life tells {{operator}} when a job breaks.
  - It also names the parents, for the tool Rupert sends their messages with.
  - A new key is stored and then confirmed. If confirming keeps failing, the old values are put back.
- **Triggers:** The report goes every `PERIOD_MIN` minutes (`status.ts`). Rotation runs on the schedule set from the Exchange's key tool.
- **Code:** `agents/otto/functions/src/exchange/url.ts`, `agents/otto/functions/src/exchange/status.ts`, `agents/otto/functions/src/lib/jobs.ts`, `agents/otto/functions/src/exchange/client.ts`, `agents/otto/functions/src/exchange/key.ts`, `agents/otto/functions/src/exchange/keyRotation.ts`, `agents/otto/functions/src/scheduled/statusHeartbeat.ts`
- **Messages:** Sends `AGENT_STATUS_SUMMARY` to Life.
- **Data:** `system`, `scheduledJobs`
- **Depends on:** kiosk-heartbeat, checklists, exchange:exchange, life:swarm-health
- **Does not:** Page anyone itself. Life tells of a broken job and notices when the reports stop. A kiosk that goes offline only shows in the colour. Counts Otto doesn't keep are sent as zero.
<!-- /spec -->

<!-- spec id=admin-ops aliases="exchange|otto admin|otto_admin|how life changes otto|getconfig|setconfig|getschedule|setschedule|previewday|setdaystate|sendnudge" -->
### How Life changes Otto
- **Does:** Does seven things for Life: read and save the routine and day windows, read and save the schedule, preview a day, set today's taps, and send an encouragement.
  - Life sends them over the Exchange. Otto checks the Exchange's secret and that the sender is Life.
  - The same seven are also web addresses behind an admin key. Nothing here calls them.
  - The schedule comes with the parents' ids and names, for Life's Otto page.
  - A request Otto refuses is answered with the reason.
- **Triggers:** `OTTO_ADMIN` from Life, or a web call with the admin key.
- **Code:** `agents/otto/functions/src/admin/ops.ts`, `agents/otto/functions/src/exchange/swarmSignal.ts`, `agents/otto/functions/src/admin/adminApi.ts`, `agents/otto/functions/src/admin/adminV2Api.ts`, `agents/otto/functions/src/services/adminSchedule.ts`
- **Messages:** Handles `OTTO_ADMIN` from Life.
- **Data:** `scheduleV2`, `routine`, `appConfig`, `dayState`, `nudges`
- **Depends on:** schedule, routine-v1, exchange:exchange
- **Does not:** Take orders from any agent but Life, accept any other message, or save a schedule based on an old version.
<!-- /spec -->

<!-- spec id=parent-messages aliases="messages|message dad|message mom|face chat|emergency|kid to parent" -->
### Messages to the parents
- **Does:** Emails what {{child}} writes to one parent or all of them. Face Chat emails a Google Meet link.
  - The parents are a setting: one or more grown-ups, called anything. Left out, they are Dad and Mom.
  - A parent without an address isn't offered, and Otto's log says who that is. With only one there is nothing to choose.
  - Two who share an address get one email between them.
  - Each send has its own number, so trying again never sends twice. If it isn't known whether an email went out, Otto says so and never sends it again by itself.
  - Each parent's result is kept separately: accepted, failed, waiting or unknown.
- **Triggers:** Send on the kiosk.
- **Code:** `agents/otto/functions/src/callables/notifyParents.ts`, `agents/otto/functions/src/services/comms.ts`, `agents/otto/functions/src/lib/email.ts`, `agents/otto/functions/src/lib/parents.ts`, `agents/otto/functions/src/profile/parents.ts`, `agents/otto/functions/src/services/mailTo.ts`, `agents/otto/functions/src/lib/ratelimit.ts`, `agents/otto/kiosk/src/lib/parents.ts`, `agents/otto/kiosk/src/components/ComposeView.tsx`
- **Settings:** `parents` in the family's settings: each one's id, name and colour. The secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD` and `OTTO_PARENTS`, which holds the addresses by id; `OTTO_MEET_URL` for one fixed Meet room.
- **Data:** `messages`, `mailOperations`, `appConfig`
- **Depends on:** inbox
- **Limits:** Three ordinary messages a minute. 1,000 characters each.
- **Does not:** Know whether a parent read it, text or ring a phone, hold a video call itself, or wait for quiet hours. The server accepts an urgent message, but the kiosk has no emergency button.
<!-- /spec -->

<!-- spec id=inbox aliases="replies|parent replies|parent to kid|email replies" -->
### Replies from the parents
- **Does:** Reads Otto's Gmail inbox and shows a parent's reply on the kiosk.
  - Only mail from a parent's address, with a signature that proves it came from that mail service, is shown. The rest is set aside with the reason.
  - A reply from an address two parents share shows as from the one the message was to, or as from either ("Dad or Mom") when it was to both or is a new email.
  - A reply to a conversation from before a parent was added stays between those who were in it.
  - Quoted text and attachments are left out, and no remote picture is fetched.
- **Triggers:** Every minute.
- **Code:** `agents/otto/functions/src/scheduled/pollInbox.ts`, `agents/otto/functions/src/services/ingest.ts`, `agents/otto/functions/src/lib/inbox.ts`, `agents/otto/functions/src/lib/mail-auth.ts`
- **Data:** `messages`, `mailInbox`
- **Depends on:** parent-messages
- **Limits:** A new mailbox is read from its last `INBOX_START_WINDOW` messages on. A message that keeps failing is given up after `INBOX_MAX_ATTEMPTS` (`ingest.ts`).
- **Does not:** Act on what a reply says, delete mail, or run without a Gmail account and a parent's address.
<!-- /spec -->

<!-- spec id=notes aliases="notes to otto|add note" -->
### Notes
- **Does:** Saves short notes {{child}} writes on the kiosk. Saving the same one twice keeps one.
- **Triggers:** Save on the kiosk.
- **Code:** `agents/otto/functions/src/callables/addNote.ts`, `agents/otto/functions/src/services/notes.ts`
- **Data:** `notes`
- **Limits:** 500 characters.
- **Does not:** Send a note to a parent or to Life, answer it, or change or delete it afterwards.
<!-- /spec -->

<!-- spec id=nudges aliases="nudge|encouragement|tile message" -->
### Encouragements
- **Does:** Keeps short messages from a parent that the kiosk shows in quiet moments: before school, or in free time.
- **Triggers:** Life's `sendNudge`, from Rupert's chat.
- **Code:** `agents/otto/functions/src/services/adminSchedule.ts`
- **Data:** `nudges`
- **Depends on:** admin-ops
- **Does not:** Write encouragements of its own, or ring a phone.
<!-- /spec -->

<!-- spec id=skin-composer aliases="compose skin|skin from image|custom skin|theme from a picture|companion" -->
### Making a theme from a picture
- **Does:** Turns one picture into a theme for the kiosk. A model says what the picture shows, whether it is fit for a child, where the subject is and which colours fit. Code does the cropping and builds the day and night colours.
  - Anything but a clear "safe" from the model stops it, and nothing changes.
  - With Google's image search set up, it can add a second character from the same series. That picture goes through the same check.
- **Triggers:** A web call with the admin key. Nothing in this repository makes that call.
- **Code:** `agents/otto/functions/src/admin/composeApplySkin.ts`, `agents/otto/functions/src/admin/composeSkinTest.ts`, `agents/otto/functions/src/swarm/compose-apply.ts`, `agents/otto/functions/src/swarm/compose-skin.ts`, `agents/otto/functions/src/swarm/vision-image.ts`, `agents/otto/functions/src/swarm/safe-image-fetch.ts`, `agents/otto/functions/src/swarm/vet-companion.ts`
- **Surfaces:** `otto.skin-compose-v1` reads the picture. `otto.skin-compose.quality-v1` scores the result afterwards.
- **Settings:** `OTTO_ADMIN_KEY`; `GOOGLE_CSE_KEY` and `GOOGLE_CSE_CX` for the second character.
- **Data:** `appConfig`
- **Depends on:** skin-judge
- **Limits:** JPEG, PNG or WebP, not animated. The sizes are in `vision-image.ts`. Google ends that image search on January 1, 2027. Without it a theme has one character.
- **Does not:** Take a picture from the kiosk or from email.
<!-- /spec -->

<!-- spec id=skin-judge aliases="judge|judge jobs|verdicts" -->
### Scoring the themes
- **Does:** Scores each theme against its picture after the kiosk has it, to show how well the model does. An interrupted score is tried again.
- **Triggers:** A theme made through a lens.
- **Code:** `agents/otto/functions/src/judges/rubrics/otto.skin-compose.quality-v1.ts`, `agents/otto/functions/src/judges/plan.ts`, `agents/otto/functions/src/judges/queue.ts`, `agents/otto/functions/src/judges/worker.ts`, `agents/otto/functions/src/triggers/judgeJob.ts`
- **Surfaces:** `otto.skin-compose.quality-v1`
- **Settings:** `SWARM_JUDGE_DISABLED=true` turns it off.
- **Data:** `judge_jobs`, `judge_images`
- **Depends on:** skin-composer
- **Limits:** The pass mark is the one in the lens's contract. Pictures and prompts are deleted once a job is done, and expire after a day either way.
- **Does not:** Hold back or undo a theme, score riddle guesses, or run in direct mode.
<!-- /spec -->

<!-- spec id=wake-alarm aliases="wake up alarm|alarm|morning alarm|sunrise|snooze|alarm time|test alarm" -->
### The wake-up alarm
- **Does:** On a school day the room's lights brighten slowly, then the alarm rings until I'M UP or SNOOZE is tapped.
  - The server decides when it rings and drives the lights. The kiosk keeps the plan, so the music plays even if the network drops.
  - {{child}} can move the school-day time, but not past the latest one in the settings. Another day can have a one-time alarm.
  - Once someone is up, moving that day's time doesn't ring it again.
  - There are twelve songs to choose from, six gentle and six loud. If a song can't play, the kiosk makes its own sound.
  - A test runs the whole thing in half a minute and puts the lights back as they were.
- **Triggers:** Every minute during an alarm, and the alarm's buttons.
- **Code:** `agents/otto/functions/src/lib/alarm.ts`, `agents/otto/functions/src/services/alarm.ts`, `agents/otto/functions/src/services/alarmTest.ts`, `agents/otto/functions/src/services/alarmContext.ts`, `agents/otto/functions/src/callables/alarm.ts`, `agents/otto/functions/src/scheduled/alarmTick.ts`, `agents/otto/kiosk/src/lib/wakeAlarm.ts`, `agents/otto/kiosk/src/lib/alarmAudio.ts`, `agents/otto/kiosk/src/screens/AlarmPanel.tsx`, `agents/otto/kiosk/public/alarm/CREDITS.md`
- **Settings:** `alarm.on` (false switches off the ring and the sunrise, and takes the Alarm tab off the Room page), `alarm.schoolTime` and `alarm.latestSchoolTime` in the settings file. The rest is set on the kiosk.
- **Data:** `alarm`, `alarmOperations`, `alarmTestSessions`
- **Depends on:** room-lights, schedule
- **Limits:** The lengths of the sunrise, the snooze and the ring are in `alarm.ts`.
- **Does not:** Ring on a holiday, a delayed opening or a day without school, let {{child}} turn the school-day alarm off, or tell a parent.
<!-- /spec -->

<!-- spec id=room-lights aliases="lights|room|ceiling lights|cync|ge cync" -->
### The room's lights
- **Does:** Sets the colour, warmth, brightness and power of one group of GE Cync bulbs, together or one side at a time, and reads them back to see whether they changed.
  - One operation at a time. A real alarm comes first.
  - The Room page has a second way, if the family's settings choose it: through the house's own system, like every other room's screen. Then it shows the house's colours, a brightness slider and the room's scenes. Holding a scene saves the lights as they are now into it, and Undo takes that back. It says so when the lights are switched off at the wall, and when the house can't be reached.
  - On that way, both bulbs change together. Each one can still be turned on or off alone. The puzzles and the alarm always go straight to the bulbs.
- **Triggers:** The kiosk's Room page, the circuit puzzles and the wake-up alarm.
- **Code:** `agents/otto/functions/src/services/roomLights.ts`, `agents/otto/functions/src/callables/roomLights.ts`, `agents/otto/functions/src/lib/cync/session.ts`, `agents/otto/functions/src/lib/cync/protocol.ts`, `agents/otto/kiosk/src/screens/HouseLights.tsx`, `agents/otto/kiosk/src/lib/houseLights.ts`, `agents/otto/pi/house-lights.py`
- **Settings:** `CYNC_CREDENTIALS`, the secret that names the one group. `roomLights` in the family's settings: `direct` (the default), `house` or `none`.
- **Data:** `roomLights`, `roomLightOperations`, `agentFailures`
- **Limits:** It speaks GE's unofficial protocol, so a change on GE's side can break it.
- **Does not:** Control any light outside that group. Nobody can name another one. Through the house, the key stays on the kiosk's computer and opens this one room; the house checks that, not the page.
<!-- /spec -->

<!-- spec id=badges aliases="badge|award|earned" -->
### Badges
- **Does:** Records a badge once when a set of puzzles is finished.
- **Triggers:** The kiosk, when the last puzzle of a set is solved.
- **Code:** `agents/otto/functions/src/services/badges.ts`, `agents/otto/functions/src/callables/awardBadge.ts`
- **Data:** `badges`
- **Does not:** Accept a badge that isn't on the server's list, check the puzzles itself, or give tokens.
<!-- /spec -->

<!-- spec id=riddles aliases="riddle|morning riddle|riddle answer|riddle check" -->
### The riddle
- **Does:** Puts up one riddle and keeps it until it is solved, given up or already known. The next one goes up the morning after.
  - Code matches a guess first: spelling slips, number words, extra words. Only a guess it can't match goes to the model, which answers correct, close or wrong.
  - If the model can't answer, the guess counts as not checked: neither right nor wrong.
  - There are two hints to ask for. The answer reaches the kiosk only once the riddle is closed.
- **Triggers:** Every morning at 6:00 in the settings' time zone, and the kiosk's riddle page.
- **Code:** `agents/otto/functions/src/services/riddles.ts`, `agents/otto/functions/src/services/riddleBank.ts`, `agents/otto/functions/src/swarm/riddle-check.ts`, `agents/otto/functions/src/callables/riddleAction.ts`, `agents/otto/functions/src/scheduled/postRiddle.ts`
- **Surfaces:** `otto.riddle-check-v1`
- **Settings:** `riddles` in the settings file. Without it, a short sample.
- **Data:** `riddles`, `riddleLog`, `riddleOperations`
- **Limits:** `MAX_GUESSES` a riddle, in `riddles.ts`. When every riddle has been used, none goes up.
- **Does not:** Write riddles, show {{child}} anything a model wrote, or give badges or tokens for one.
<!-- /spec -->

<!-- spec id=tools aliases="seed|ottoctl|first week" -->
### Setting up and trying things out
- **Does:** Writes a first week, and lets a developer change a day in a local database to see how the schedule reacts.
  - `harness.sh` runs Otto alone with an invented week and a clock that can be moved. `scripts/cync/` signs in to Cync and picks the one group of lights.
- **Triggers:** Commands in a terminal.
- **Code:** `agents/otto/functions/src/scripts/seed.ts`, `agents/otto/functions/src/scripts/ottoctl.ts`, `agents/otto/scripts/harness.sh`, `agents/otto/scripts/ctl.sh`, `agents/otto/scripts/cync/login.mjs`
- **Depends on:** schedule
- **Limits:** Seeding resets the schedule and the kiosk's settings, so it is for a new kiosk. `ottoctl` works on a local database only.
- **Does not:** Run by itself.
<!-- /spec -->
