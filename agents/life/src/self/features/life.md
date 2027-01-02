# What Rupert does: data, signals, places, the brief and research

<!-- spec id=life aliases="rupert|rupert life|life agent|personal agent|who are you|what are you" -->
### Life: {{operator}}'s personal agent
- **Does:** Watches {{operator}}'s sleep, body, location, surroundings, work and calendar, and says what matters when it matters: a morning card, alerts, the Feed and chat.
  - Rupert is the name; Life is this agent. Other agents (work through PM, the household through Home) keep their own data and answer him over the Exchange.
  - Every other agent is optional. In an installation without an Exchange Life works alone: the same signals, brief, research and chat, and nothing about work, client data or {{child}}'s kiosk.
  - Models are called through a lens or straight from Anthropic, whichever the installation chose (`RUPERT_LIFE_MODEL`). The answers work the same way; only a lens adds judges.
  - An installation can add its own server code as an add-on without changing this repository.
- **Triggers:** schedules, calls from the phone app, queue writes, the dashboard, chat, and messages from other agents.
- **Code:** `agents/life/src/index.ts`, `agents/life/src/chat/rupert.ts`, `agents/life/src/platform/providers.ts`, `agents/life/src/profile/settings.ts`, `agents/life/src/addon.ts`
- **Depends on:** one-door, signals, brain-queue, morning-card, chat
- **Does not:** change his own code, prompts or thresholds; read client data himself (only PM can, see `client-data`); reach another agent except over the Exchange.
<!-- /spec -->

<!-- spec id=one-door aliases="one door|data architecture|signal layer|raw archive|raw archives|how data flows|where does the data come from" -->
### One Door: one way in, one source to read
- **Does:** Every reading comes in through `ingest/`, is kept in a raw archive, and is turned into a signal in `signalOutputs`. The morning card, chat, research, analyses and the dashboard read the signal, never the raw reading.
  - So everyone quotes the same number: the ring's night, the day's steps, the last weather.
  - Missing data stays missing (null), never 0.
  - Where two sources carry the same thing, the signal picks one. A night's sleep is the ring's; the phone's copy is kept beside it. Steps are the highest source of the day.
  - A signal has a current value, usually a history by day, and for some a daily rollup (`daily: true` in the registry).
- **Inputs:** the feeds and the phone app.
- **Outputs:** `signalOutputs`, read through `SignalReader`.
- **Code:** `agents/life/src/signals/reader.ts`, `agents/life/src/signals/outputs.ts`, `agents/life/src/signals/registry.ts`, `agents/life/src/signals/raw-collections.ts`, `agents/life/src/signals/internal/mint.ts`
- **Data:** signalOutputs, and the raw archives listed as `RAW` in `agents/life/src/signals/raw-collections.ts`
- **Depends on:** signals, feeds, phone-bridge
- **Does not:** let chat, the card or an analysis read a raw archive; treat a missing reading as zero; blend two sources into one number.
<!-- /spec -->

<!-- spec id=signals aliases="signal|signal catalog|thresholds|threshold rules|monitors|signal monitors|signal processor|signal alerts|alerts|solar storm alert|weather alerts|health data|my health|hrv|heart rate|steps|sleep|weight" -->
### Signals, thresholds and alerts
- **Does:** Keeps 20 signals (`SIGNALS` in the registry) and watches them with monitors that alert {{operator}}.
  - Body: sleep, steps, heart rate, HRV, recovery, body (scale), Samsung Health history. Around them: weather, solar, X-ray, location, wake. Life: calendar, work activity (GitHub), workload (from PM), AI plan usage, printer, life events, school mail, household.
  - HRV is the nightly value against its 7- and 30-day averages.
  - A monitor runs a script on its interval and checks threshold rules. A rule fires after its limit has held long enough, stays quiet while it is still true, and clears at its own limit. During one episode only something more severe is announced.
  - A fire goes to the brain's queue, which writes the message and decides push or Feed only (see `brain-queue`).
  - A monitor that is only a prompt, with no script, is read by a model, which writes the alert itself.
  - Chat answers "how did I sleep", "what's my HRV" from the signals: the latest night, the last 7 nights of HRV, 30 days of scale readings, steps and heart rate.
- **Triggers:** `signalProcessor` every 2 minutes, for each monitor that is due; chat `run_signal`.
- **Outputs:** `signalThresholdEvents`, `signalResults`, queue items.
- **Code:** `agents/life/src/signals/registry.ts`, `agents/life/src/signals/processor.ts`, `agents/life/src/signals/threshold.ts`, `agents/life/src/scripts/registry.ts`, `agents/life/src/scripts/executor.ts`
- **Surfaces:** life.signal-alert-v1
- **Chat tools:** get_health, list_signals, manage_signal, run_signal
- **Settings:** the dashboard's Signals page sets each monitor's on/off and interval and each rule's limits. Chat can create a monitor (from a template, or with its own limits on the generic data monitor), change its name, description, interval or prompt, pause it or archive it.
- **Data:** signals, scripts, signalOutputs, signalThresholdEvents, signalResults
- **Depends on:** one-door, brain-queue
- **Limits:** the built-in monitors start with no thresholds, so they don't alert until limits are set on the Signals page.
- **Does not:** change a rule's limits from chat once the monitor exists (that's the Signals page); alert on missing data; repeat an alert while the same episode is still going; let a model pick or move a limit. `run_signal` with `force` only skips the repeat check on brief-only alerts from prompt monitors; it doesn't make a rule fire.
<!-- /spec -->

<!-- spec id=feeds aliases="inbound feeds|data feeds|polls|ring|ultrahuman|weather|weather feed|space weather|solar|noaa|kp|github|github activity|printer|prusa|ai usage|claude usage|plan usage|environment|environment adapters" -->
### Inbound feeds and polls
- **Does:** Fetches or receives each outside source and files it for the signals.
  - Ultrahuman ring: today is read every 2 minutes; yesterday and today are fully read at the top of each hour. A missing or refused key shows as a fault on Swarm health. With the phone as the sleep source and no key, the ring isn't asked and isn't mentioned.
  - Checked on their own intervals: NOAA Kp (with its forecast), Bz, solar wind and X-ray, OpenWeather (not when its key is `none`), and GitHub commits.
  - Weather alerts come from the US weather service in the US, and through OpenWeather elsewhere. Outside the US only a warning named red, extreme or severe in English counts as severe.
  - Weather is for the phone's position, or for home when `weatherFollowsPhone` is off.
  - Pushed in from outside: printer status (the phone app), and AI plan usage (posted to `ingestAiUsage`).
  - Every 15 minutes a full refresh asks the phone to sync, polls every environment feed and refreshes the calendar. The dashboard's sync button does the same.
  - Each feed's last result is kept, so a feed that stops shows up as stale. A GitHub account whose key is refused is kept with it.
- **Triggers:** `pollUltrahuman` and `pollEnvironment` (every 2 minutes), `scheduledDataRefresh` (every 15), `requestDeviceSync`, `pollNow`, chat `refresh_environment`.
- **Code:** `agents/life/src/environment/adapters/registry.ts`, `agents/life/src/ingest/environment-poll.ts`, `agents/life/src/ingest/ultrahuman.ts`, `agents/life/src/ingest/refresh.ts`, `agents/life/src/ingest/prusa-jobs.ts`, `agents/life/src/ingest/ai-usage.ts`
- **Chat tools:** get_environment, refresh_environment
- **Settings:** how often each feed is checked: dashboard, Signals page, Data feeds (1 minute to a day).
- **Depends on:** one-door, phone-bridge, location
- **Limits:** each feed's normal interval is `pollIntervalMinutes` in its file under `agents/life/src/environment/adapters/`.
- **Does not:** fetch the printer from the cloud (the phone app pushes it, so changing its interval on the dashboard does nothing); see work that hasn't been pushed to GitHub; poll a feed early from chat (`refresh_environment` polls only those already due, and never the printer); include the printer in `get_environment`; import a Samsung Health or Prusa Connect export (the parsers are here, nothing runs them).
<!-- /spec -->

<!-- spec id=phone-bridge aliases="bridge|phone bridge|phone app|android app|android bridge|android auto|car|health connect|phone sync" -->
### The phone bridge (the Android app)
- **Does:** The Android app sends Life the phone's readings and lets {{operator}} talk to Rupert from the phone and the car.
  - It sends step records by source app, heart rate, HRV readings, Health Connect sleep, location fixes, scale readings and printer status.
  - Its sleep copy is only added beside a night the ring has already reported.
  - It registers its push token, so pushes reach that phone, and it reports at the end of a sync which sources worked.
  - It also shows recent Feed entries and pushes, and takes booking confirmations.
  - In the car it reads recent entries and alerts aloud in an ElevenLabs voice, and takes questions by voice.
  - A chat turn Life marks as temporary, because it holds client data, is kept in the app's memory only.
  - {{operator}} builds it from this repository with a settings file that holds Life's address and the keys.
- **Triggers:** the app's own schedule: health and scale every 30 minutes, printer every 5 on Wi-Fi, location every 2 to 15 minutes when still and every minute on the move; Life asking it to sync.
- **Code:** `phone/README.md`, `phone/app/`, `agents/life/src/ingest/bridge.ts`, `agents/life/src/ingest/health-store.ts`, `agents/life/src/ingest/body.ts`, `agents/life/src/platform/bridge-auth.ts`, `agents/life/src/index.ts`
- **Data:** devices, and the raw archives
- **Depends on:** one-door, wake, location, places, chat
- **Limits:** every call carries the bridge secret; the newest version and the one before it both work, so it can be replaced without cutting the phone off. It reads Samsung Health directly only when built with Samsung's own library, which isn't in this repository, and once Samsung has approved the app.
- **Does not:** write a night's sleep (the ring does); count the phone's daily step total toward the wake; write to Life's database; run on an iPhone; speak in the car without an ElevenLabs key; start a brain tick (its Tick button is refused, though the page says it worked); update itself (a new version is built and installed by hand).
<!-- /spec -->

<!-- spec id=wake aliases="wake rule|wake detection|wake up|am i awake|awake|when does the brief come|why did the brief come early|why no brief" -->
### The wake rule
- **Does:** Decides when {{operator}} is up, which starts the morning card. What tells it is a choice on the Signals page:
  - **Sleep, then steps on the phone** (unless changed). It arms once a sleep is long enough (2 hours), and starts counting that long after the sleep began, so steps from staying up late don't count. It fires when the **phone's** steps since then reach the limit (10). Walking with the phone is awake. Ring steps never count, nor do totals from other step apps.
  - **When a sleep has ended.** A long enough sleep has been over for a while (30 minutes). For a phone that stays put.
  - **First steps of the day on the phone,** after a time of day (05:00). Needs no sleep tracker.
  - **At a set time** (07:00). Needs no device. It comes at the next 15-minute check, and up to 4 hours late after an outage.
  - An add-on can bring another one.
  - Firing marks the night as woken when there is one, posts that sleep to the Feed without a push, and queues the morning card.
- **Triggers:** each phone sync that carries sleep or step records, and a check every 15 minutes.
- **Code:** `agents/life/src/signals/wake.ts`, `agents/life/src/signals/wake-sources/source.ts`, `agents/life/src/signals/wake-sources/index.ts`, `agents/life/src/signals/wake-sources/sleep.ts`, `agents/life/src/signals/wake-sources/no-sleep.ts`, `agents/life/src/signals/wake-sources/steps.ts`, `agents/life/src/signals/confirmed-wake.ts`, `agents/life/src/scripts/wake-detection.ts`
- **Settings:** what tells Rupert, and its limits: dashboard, Signals page, Wake Detection. Whose sleep counts is on the Sleep Quality card there: the Ultrahuman ring (unless changed), or the phone.
- **Depends on:** phone-bridge, feeds, morning-card
- **Limits:** fires once per day.
- **Does not:** use the clock unless that is the choice; make up a sleep record; fire on ring steps or because of a scale reading; fire again for the same night if {{operator}} goes back to sleep; stop when the Wake Detection monitor is paused; change from chat.
<!-- /spec -->

<!-- spec id=location aliases="where am i|where was i|where have i been|stops|trips|location capture|gps|location history" -->
### Location: stops and trips
- **Does:** Turns the phone's position fixes into stops (arrived, left, how long), trips away from home, and whether {{operator}} is home now.
  - A stop needs a minimum stay. A walk that keeps moving isn't a stop.
  - Chat can look back up to 30 days, 7 by default.
  - Naming a stop is a separate step (see `places`).
- **Triggers:** each phone sync with a location fix.
- **Code:** `agents/life/src/location/location-signal.ts`, `agents/life/src/ingest/location.ts`, `agents/life/src/signals/location-state.ts`, `agents/life/src/location/settings.ts`
- **Chat tools:** get_location, location_settings
- **Settings:** on the Signals page: capture on or off, the stop limits, and four switches, all on by default: ask about places, let Rupert review stops, weather for the phone's position, recent places in the morning card. Chat changes the four switches with `location_settings` and capture through `manage_signal`.
- **Depends on:** phone-bridge, places
- **Limits:** the stop limits' defaults are `LOCATION_SIGNAL_DEFAULTS` in `agents/life/src/location/location-signal.ts`.
- **Does not:** work until the home coordinates are set; push or post when {{operator}} leaves or gets home; add a stop to the history before it has ended; record anything while capture is off.
<!-- /spec -->

<!-- spec id=places aliases="place|place names|place question|place questions|where were you|routine places|routines|confirmed places|place guess" -->
### Places: naming a stop
- **Does:** Names each stop and learns from {{operator}}'s answers.
  - A confident match to a place they confirmed before is used as is. So is a routine place (this place, these days and hours), even when they parked somewhere odd.
  - Otherwise Rupert guesses from nearby places, and a model may pick the likely one from that list.
  - When unsure he asks "Were you at …?" with up to 5 places and "Somewhere else". The question is pushed once, when {{operator}} gets home, and stays pinned on the Feed until it's answered or expires.
  - An answer from the dashboard, the phone or chat settles the stop, and later guesses there use it. A place they said no to counts against that guess.
  - An unconfirmed name is shown with a "?".
- **Triggers:** a stop closing; getting home; an answer.
- **Code:** `agents/life/src/location/place-guess.ts`, `agents/life/src/location/place-confirm.ts`, `agents/life/src/location/place-corpus.ts`, `agents/life/src/location/routine-places.ts`, `agents/life/src/location/place-questions-drainer.ts`, `agents/life/src/location/stop-identity.ts`
- **Surfaces:** life.brain-tick-item-v1
- **Chat tools:** set_stop_place, manage_routines
- **Settings:** `askToConfirmPlaces` and `rupertReviewsStops` (see `location`); routines on the Signals page or in chat.
- **Data:** confirmedPlaces, routinePlaces, pendingPlaceConfirmations, stopIdentities, placeLessons
- **Depends on:** location, brain-queue
- **Limits:** a question lasts `CONFIRM_TTL_MINUTES`; the confidence needed is `ESCALATION_THRESHOLDS`, both in `agents/life/src/location/place-confirm.ts`. Chat can correct stops from the last 30 days.
- **Does not:** ask while {{operator}} is out; ask twice about one stop; learn a place from his own guess (only from an answer); make up a name that isn't among the nearby places; point a routine at a place that was never confirmed.
<!-- /spec -->

<!-- spec id=brain-queue aliases="brain|the brain|brain tick|run brain tick|queue|tick queue|lanes|fast lane|long lane|dispatcher|insights|insight cards" -->
### The brain's queue
- **Does:** Every signal alert, reviewed stop, research finding and other agent's alert is one item on a queue, and writing it is what starts the work.
  - Fast lane: Rupert reads the item with what is going on now, writes the message, and decides: push, Feed only, or hold for the morning card. Related items are written up together.
  - Long lane: the morning card, then any summary that's due.
  - A critical item always pushes. A sleep insight never pushes. The same subject isn't pushed again within the cooldown.
  - If the model call fails before anything was sent, the item is tried again until it expires. If something may already have been sent, it isn't.
  - "Run brain tick" on an empty queue makes him look at the current picture and say one to three things.
- **Triggers:** a queue write; `scheduledBrainTick` every 2 minutes, which only restarts what got stuck; the dashboard's "Run brain tick".
- **Outputs:** Feed entries, pushes, and notes held for the morning card (`briefingQueue`).
- **Code:** `agents/life/src/brain/lanes.ts`, `agents/life/src/brain/queue.ts`, `agents/life/src/brain/dispatcher.ts`, `agents/life/src/brain/tick.ts`, `agents/life/src/brain/long-lane.ts`, `agents/life/src/comms/deliver.ts`
- **Surfaces:** life.brain-tick-item-v1, life.brain-tick-batch-v1, life.brain-tick-manual-v1
- **Settings:** items per tick: dashboard, Signals page, Rupert.
- **Data:** tick_queue, tick_config, ticks, brainInsights, briefingQueue
- **Depends on:** signals, morning-card
- **Limits:** time and retry limits are `LANE_TIMEOUT_S` and `LONG_MAX_ATTEMPTS` in `agents/life/src/brain/lanes.ts`; the cooldown, expiry and calls per tick are the defaults in `agents/life/src/brain/queue.ts`.
- **Does not:** think up something to say on a timer; push about sleep; send the same item twice after a failed delivery; act on an insight (it tells {{operator}}, nothing more).
<!-- /spec -->

<!-- spec id=morning-card aliases="morning brief|brief|daily brief|insight miner|miner|investigators|brief writer|recent visits|brief budget|brief spend cap" -->
### The morning card
- **Does:** One card a day, written when {{operator}} is up: an opening line (also the push), their day, their body, what's worth knowing, and at most one question.
  - First it gathers last night's sleep, HRV over the last 3 nights, activity, scale, weather, solar, calendar, household, work from PM, recent places, life events, the analyses and whatever was held overnight.
  - Code then finds the leads: alerts, records and near-records, trends, the outlook, a heavy day, missing data.
  - The strongest leads are investigated by theme (sleep, recovery, body, exertion, work, environment), in parallel, with Python and the real series.
  - A writer turns it into the card. A step that failed or data that's missing is said on the card.
  - If the writer fails, a plain card listing what the checks found goes out instead.
  - Replying to the card opens a chat about it. A lasting preference said there updates the profile.
- **Triggers:** the wake (see `wake`).
- **Code:** `agents/life/src/miner/pipeline.ts`, `agents/life/src/miner/gather.ts`, `agents/life/src/miner/leads.ts`, `agents/life/src/miner/investigate.ts`, `agents/life/src/miner/writer.ts`, `agents/life/src/miner/budget.ts`
- **Surfaces:** life.insight-miner-v1, life.morning-brief-v3, life.morning-brief.quality-v1
- **Chat tools:** brief_settings
- **Settings:** the investigators' daily spend cap: chat, or the dashboard's Signals page, Rupert, Morning brief research. Recent places: `placesInBrief` (see `location`).
- **Data:** morningBrief, briefingQueue, settings
- **Depends on:** wake, brain-queue, signals, analysis-library, profile, life-events, chat, home:home, pm:pm
- **Limits:** the cap's default and maximum are `DEFAULT_CAP_USD` and `MAX_CAP_USD` in `agents/life/src/miner/budget.ts`. Records and trends need 14 days of history. The quality judge runs only with a lens.
- **Does not:** arrive at a set time, or at all if no wake was detected; come twice in a day; count the writer's own call against the cap; run an investigation because its question was answered; use HRV from before the ring data was clean (`cleanStart`); repeat a question from the last week.
<!-- /spec -->

<!-- spec id=summaries aliases="weekly summary|monthly summary|weekly review|monthly review|week in review" -->
### Weekly and monthly summaries
- **Does:** Writes what moved over the week or month, whether it matters, and one or two suggestions for the next one.
  - Code works out each figure: sleep, HRV, resting heart rate, steps, weight and body fat, against the period before and {{operator}}'s own normal.
  - It uses what the analysis library found, and may propose one new analysis.
  - Goes to the Feed with a push.
- **Triggers:** after the morning card: weekly on the Sunday wake (the 7 days before it), monthly on the first wake where last month's summary isn't done yet.
- **Code:** `agents/life/src/brain/summaries.ts`, `agents/life/src/brain/long-lane.ts`
- **Surfaces:** life.weekly-summary-v1, life.monthly-summary-v1
- **Data:** summaries
- **Depends on:** morning-card, analysis-library, profile
- **Limits:** tried 3 times, then it stays failed. A figure needs `MIN_PERIOD_N` days of clean data, or it says there's too little.
- **Does not:** come out before that day's card, or on a Sunday with no wake detected; cover work, places or spending; run from chat on request.
<!-- /spec -->

<!-- spec id=profile aliases="operator profile|my profile|what you know about me|what do you know about me|priorities|preferences|card replies|card reply|profile update" -->
### The profile: what Rupert knows about {{operator}}
- **Does:** Holds {{operator}}'s priorities, patterns known to be true of them, what they already know before the card, what never to tell them, and how they like it written. The investigators, the card and the summaries all read it.
  - Said in chat ("stop telling me about X"), the change is made directly.
  - After a reply to a card, a model picks out any lasting preference and applies it, and a Feed note says what changed.
  - Every change is recorded with its reason and can be undone.
  - Chat can also read the background sections: work and personal.
- **Triggers:** chat; a reply to a card.
- **Code:** `agents/life/src/profile/operator.ts`, `agents/life/src/brain/profile-reply.ts`, `agents/life/src/profile/seed.ts`, `agents/life/src/profile/settings.ts`
- **Surfaces:** life.profile-update-v1
- **Chat tools:** get_profile, update_profile, revert_profile_change
- **Data:** profile (each change under its operator entry)
- **Depends on:** chat, morning-card
- **Limits:** the starting profile comes from the installation's settings. Chat edits only the fields in `PROFILE_PATHS`.
- **Does not:** change the work or personal background from chat; hold health averages (those are worked out from the signals); learn from ordinary chat unless asked; push when it changes.
<!-- /spec -->

<!-- spec id=life-events aliases="life event|log life event|labelled days|illness|sick|pain|injury|travel days|work crunch" -->
### Life events: days {{operator}} has labelled
- **Does:** Records what happened over a day or a stretch of days (pain, illness, travel, a work crunch, alcohol, diet and so on), in {{operator}}'s words. The investigators and the morning card use them to explain what the body data shows.
  - An event can be open-ended and ended later ("I feel better").
  - A wrong one is retracted: kept in the history, no longer counted.
  - Each change is posted to the Feed, without a push.
- **Triggers:** chat.
- **Code:** `agents/life/src/ingest/life-events.ts`, `agents/life/src/comms/life-posts.ts`
- **Chat tools:** log_life_event, get_life_events, end_life_event, retract_life_event
- **Data:** lifeEventsLog, the `life-events` signal
- **Depends on:** one-door, chat
- **Limits:** the kinds are `LIFE_EVENT_KINDS`; severity is 1 to 3.
- **Does not:** edit an event's dates or words (retract it and log it again); delete one; take a future start or end; notice an event on its own.
<!-- /spec -->

<!-- spec id=research aliases="research programs|research program|correlations|hypothesis|hypotheses|hrv and solar|sleep research|study" -->
### Research programs
- **Does:** Tests a standing question about {{operator}} every night, such as whether geomagnetic storms move their HRV.
  - After the wake, once the night's HRV is in, it works out correlations over the program's window and a model gives each hypothesis a verdict: supports, contradicts or inconclusive.
  - Storm conditions are the minutes the Solar Storm rules were firing during the sleep and the day before it, plus the Kp forecast.
  - When an alert condition is met, the finding goes to the brain's queue like any signal.
  - The dashboard's Research page shows the verdicts, a chart and the nightly reports.
- **Triggers:** a check every 15 minutes, which runs once per night.
- **Code:** `agents/life/src/research/engine.ts`, `agents/life/src/research/programs.ts`, `agents/life/src/research/alerts.ts`, `agents/life/src/research/solar-overnight-store.ts`, `agents/life/src/research/annotations.ts`
- **Surfaces:** life.research-analysis-v1
- **Chat tools:** get_research, annotate_research, edit_research_program
- **Data:** researchPrograms, researchSnapshots, research_projects
- **Depends on:** wake, signals, brain-queue
- **Limits:** a correlation needs 7 nights with both values. The storm figures need thresholds set on the Solar Storm monitor.
- **Does not:** create a program from chat (one is seeded at setup; chat edits its title, hypothesis, status, window and alerts, and adds notes); run on a night without HRV; run a program that is paused, archived or still a draft; honour an alert's channel (push, log or sms: every finding goes to the queue, and the brain decides); feed notes back into the analysis.
<!-- /spec -->

<!-- spec id=analysis-library aliases="analysis|analyses|analysis library|analysis scripts|propose analysis|proposed analysis|personal baselines|trends|sleep regularity" -->
### The analysis library
- **Does:** Reviewed Python analyses over {{operator}}'s signals: personal baselines, how load affects recovery, 30- and 90-day trends, and sleep regularity.
  - They run before each morning card, which reads the results, as do the summaries.
  - The dashboard's Signals page lists them with their last result and a Run now button.
  - Rupert, or a summary, can propose a new one: the question, why, and what it would read. The proposal is saved as an idea.
- **Triggers:** the morning card; Run now; chat `run_analysis`.
- **Code:** `agents/life/src/analysis/library.ts`, `agents/life/src/analysis/runner.ts`, `agents/life/src/analysis/inputs.ts`, `agents/life/src/analysis/proposals.ts`, `agents/life/src/analysis/wording.ts`
- **Chat tools:** get_analysis_library, run_analysis, propose_analysis
- **Data:** sandboxScripts, analysisResults, bugQueue (proposals)
- **Depends on:** sandbox, one-door, morning-card
- **Limits:** only code that shipped with the release runs. A changed copy in the database is refused.
- **Does not:** build a proposal, or let it be approved from chat or the dashboard: it runs only once someone writes it into the library and releases it; read raw archives or client data. For a one-off question, Rupert runs Python instead (see `sandbox`).
<!-- /spec -->

<!-- spec id=sandbox aliases="python sandbox|python|run python|run code|code|scripts|python packages|install a package" -->
### The Python sandbox
- **Does:** Runs Python for chat, the morning card's investigators and the analysis library, in a sealed worker used once and thrown away.
  - Chat writes code for a one-off calculation. It names the signals it needs, and Life fetches them and hands them to the code, so the numbers don't pass through the model.
  - The usual data libraries are there: pandas, numpy, scipy, statsmodels, scikit-learn and matplotlib among them.
  - Chat can also list the released scripts and run one. Life fetches the signals the script declares, and the answer says how many rows of each it read. A script that ships with the release always runs as the release has it, whatever the saved copy says.
  - When a worker is still ending its last job, or none is free, Life asks for a new one up to three more times, within the job's own time limit.
  - PM can ask for a released script to be run too, but only one the release has granted it. None is granted as shipped.
- **Code:** `agents/life/src/platform/sandbox-client.ts`, `agents/life/src/platform/pm-compute-receiver.ts`, `agents/life/src/analysis/inputs.ts`, `agents/life/src/analysis/runner.ts`, `agents/life/sandbox/runner.py`, `agents/life/sandbox/isolate.py`, `agents/life/sandbox/requirements.txt`
- **Chat tools:** run_inline_python, run_script, list_scripts, propose_dependency
- **Data:** sandboxRuns (the code and the size of each input, not the data), sandboxScripts, pendingDependencies
- **Depends on:** one-door, analysis-library
- **Limits:** 60 seconds unless chat asks for more, 540 at most. Needs `SANDBOX_URL`.
- **Does not:** have a network: no web pages, APIs, BigQuery or downloads from inside the code; keep files or state between runs; install a package (`propose_dependency` only saves the request, and adding one is a change to the worker's requirements and a release); run a saved script that didn't ship with the release.
<!-- /spec -->

<!-- spec id=client-data aliases="client data|client analytics|work analytics|work data|bigquery through pm|pm analytics|client report|temporary report|temporary reports" -->
### Client data questions, through PM
- **Does:** Answers questions about client data from the dashboard, the phone or the car by asking PM, who holds the access.
  - Rupert sends PM a query over the Exchange, or "catalog" to see which tables and fields are allowed. The rows go straight to his Python for that one answer.
  - Starting a message with `/pm` marks it as work.
  - While that turn is among the recent ones, the whole conversation is treated as work. Life doesn't save the messages or answers, and links in earlier turns are hidden from the model.
  - Only a turn that used client data does that. One that failed without it leaves the conversation as it was.
  - If the dashboard loses its connection during such a turn, the answer is gone, and it says to ask again.
  - A report made there goes to a separate private bucket, and its file and link go after seven days.
- **Triggers:** a client question in chat.
- **Code:** `agents/life/src/platform/pm-analytics.ts`, `agents/life/src/platform/pm-report.ts`, `agents/life/src/chat/rupert.ts`, `agents/life/src/platform/providers.ts`
- **Chat tools:** run_inline_python, save_report
- **Messages:** sends BIGQUERY_QUERY to PM
- **Settings:** off unless `LIFE_PM_ANALYTICS` is `true`; temporary reports need `PM_REPORTS_BUCKET`.
- **Data:** pmRequests (row count and time only), sandboxRuns (the Python code, not the rows)
- **Depends on:** chat, sandbox, pm:pm, exchange:exchange
- **Limits:** `PM_TTL` in `agents/life/src/platform/pm-report.ts` is how long a report lasts. What can be read is PM's decision.
- **Does not:** keep client rows, or use them in the morning card, a judge or an analysis; read a client's data directly; change client data; bring a report back after seven days; remember the conversation next time.
<!-- /spec -->

<!-- spec id=reports aliases="report|save report|saved report|saved reports|html report|share a report|report link" -->
### Reports saved from chat
- **Does:** Turns an answer into a web page with a link {{operator}} can open or share. Ask for a report in chat, and Rupert writes the page, saves it and gives the link.
  - A report that used client data is a temporary one (see `client-data`).
- **Triggers:** chat.
- **Code:** `agents/life/src/platform/report-client.ts`, `agents/life/src/platform/pm-report.ts`, `agents/life/src/chat/rupert.ts`
- **Chat tools:** save_report
- **Settings:** the bucket is `reportsBucket` in the installation's settings.
- **Depends on:** chat, client-data
- **Limits:** the link works for about seven days, for anyone who has it. The file of an ordinary report stays in the bucket.
- **Does not:** send the report to anyone; list past reports or make a new link to one; update a saved page (a change is a new report and a new link); make reports on a schedule.
<!-- /spec -->

<!-- spec id=chat aliases="rupert chat|chat tools|talk to rupert|tools|capabilities|side chat|side chats|conversation|chat history" -->
### Chat with Rupert
- **Does:** Answers {{operator}} on the dashboard, in the phone app and in the car, using tools to read signals, the calendar, work and research and to act on some of them.
  - A quick model picks and runs the tools; when it has what it needs, a stronger one writes the answer. A message with a report word in it (`reportKeywords`) runs on the strongest model throughout.
  - The dashboard shows each step while he works. A turn still running when the app is closed is picked up when it is opened again, question and answer.
  - A question is saved on the device once the server has said it used no client data: with the answer, or when the turn fails.
  - Every Feed card has a chat button. That opens a side chat in its own tab, with the card as context and its own history. Closing the tab ends it.
  - Earlier messages carry the time they were sent, and an earlier request is not done again.
- **Triggers:** a message from the dashboard (`chatWithRupert`) or from the phone or car (`bridgeChat`).
- **Code:** `agents/life/src/chat/rupert.ts`, `agents/life/src/chat/history.ts`, `agents/life/src/chat/progress.ts`, `agents/life/src/chat/extensions.ts`, `agents/life/src/gateway/model-selector.ts`, `agents/life/hosting/modules/chat.js`
- **Surfaces:** life.chat-response-v1, scored by life.chat-response.quality-v1 when there is a lens. life.handoff-answer-v1 is a read-only version for questions from a developer agent; only an add-on calls it.
- **Chat tools:** each topic lists its own. An add-on can add more.
- **Settings:** `chatInstructions`, `reportKeywords` and `reportIntent` in the installation's settings.
- **Data:** chatHistory, chatTurns, traces, llmCalls, agentFailures
- **Depends on:** self-model, skills, lens, judges, client-data
- **Limits:** `MAX_TURNS` in `agents/life/src/chat/rupert.ts` rounds of tools for one answer; `CONTEXT_MSGS` in `agents/life/hosting/modules/chat.js` earlier messages go with a question. The dashboard waits about nine and a half minutes, the phone and car two minutes.
- **Does not:** search the web or open a page; hear {{operator}} on the dashboard (its microphone and + buttons do nothing); carry a conversation from the dashboard to the phone or car, or back; keep a client-data conversation.
<!-- /spec -->

<!-- spec id=self-model aliases="self model|self_spec|self spec|feature notes|your notes|how you know what you do|what you can do|what can you do|features|topics" -->
### Looking up his own features
- **Does:** Before Rupert says what he can or can't do, he looks the feature up here. The tool returns one topic's notes word for word, plus the topics that depend on it.
  - It covers Life, PM, Home, Otto and the Exchange. Without an agent named, it looks in all five.
  - The match is on the topic's exact name or another name listed for it. No match returns the list of topics to choose from.
  - The notes ship with each release, so they describe the version that is running.
- **Triggers:** chat, whenever a question is about how Rupert works.
- **Code:** `agents/life/src/self/lookup.ts`, `agents/life/src/self/spec.ts`, `agents/life/src/chat/rupert.ts`
- **Chat tools:** self_spec
- **Settings:** an add-on's own features are here when it brings a `notes.md`. One that brings none isn't known here.
- **Depends on:** chat
- **Does not:** know what is switched on, connected or working right now; know what changed, when, or whether a change is released; guess a near match; cover the public site's agent; change anything.
<!-- /spec -->

<!-- spec id=deliveries aliases="delivery|push|pushes|push notifications|notification|notifications|how you notify me|feed cards|why did i get a push|why no push" -->
### Feed cards and pushes
- **Does:** Almost everything Rupert tells {{operator}} unasked goes through one place. It writes a card to the Feed, then decides whether the phone also gets a push.
  - Always pushed: the morning card, summaries, reminders, meeting requests, leads, Otto and household changes, high alerts from other agents, and outages.
  - Pushed only when it matters (a signal rule fired, it's critical, or it's marked urgent): Rupert's own insights, weather, solar and health alerts.
  - Feed only, unless critical: location, sleep, calendar, life events and profile changes.
  - Place questions are a push only; the question itself is on the Feed.
  - A card can be replaced in place instead of repeated, and it says what wrote it: a model, another agent or plain code.
  - After an insight about a subject (weather, sleep, steps…) is pushed, more on that subject go to the Feed without a push until a cooldown ends, unless they are top priority.
- **Outputs:** a card in `feed`, a push to the phone app, and a line in the phone's notification log. Tapping a push opens its card or page.
- **Code:** `agents/life/src/comms/deliver.ts`, `agents/life/src/comms/push.ts`, `agents/life/src/comms/delivery-gate.ts`, `agents/life/src/comms/made-by.ts`
- **Settings:** the cooldown is `deliveryCooldownMinutes` in the brain's settings. An add-on can register its own kind of card.
- **Data:** feed, notificationLog, deliveryCooldown, devices
- **Depends on:** brain-queue, phone-bridge, pwa
- **Limits:** pushes go to one phone, the last to register. A long push is cut to its opening (`FCM_TEXT_BYTES`); the card has the whole text.
- **Does not:** send email, text messages or browser notifications; push at all when no phone is registered (the card still appears); let {{operator}} mute one kind of push from chat or the dashboard, short of pausing the signal behind it.
<!-- /spec -->

<!-- spec id=reminders aliases="reminder|remind me|set reminder|set a reminder" -->
### Reminders
- **Does:** Sets a one-time reminder from chat. When it is due, {{operator}} gets a push and a Feed card.
- **Triggers:** chat to set it; `checkReminders` every 5 minutes to send what is due, so one can arrive a few minutes late.
- **Code:** `agents/life/src/index.ts`, `agents/life/src/firestore/db.ts`, `agents/life/src/chat/rupert.ts`
- **Chat tools:** set_reminder
- **Data:** reminders
- **Depends on:** deliveries
- **Does not:** repeat; list, change or cancel a reminder once it is set; put it on a calendar; send a text message.
<!-- /spec -->

<!-- spec id=calendar aliases="personal calendar|my calendar|calendar events|google calendar|what is on my calendar" -->
### The personal calendar
- **Does:** Reads {{operator}}'s personal Google Calendar. Chat reads it live; a copy of the next two weeks is refreshed about every 15 minutes for the dashboard, the morning card and Otto.
  - An event with the calendar tag in its title is shown as {{child}}'s.
- **Triggers:** chat; `scheduledDataRefresh`; the Sync button.
- **Code:** `agents/life/src/gmail/calendar.ts`, `agents/life/src/ingest/calendar.ts`, `agents/life/src/gmail/auth.ts`
- **Chat tools:** get_personal_calendar
- **Settings:** the tag is `calendarTag`. The account's sign-in is in the PERSONAL_GMAIL_* secrets.
- **Data:** calendarCache, signalOutputs/calendar
- **Depends on:** one-door, otto, meetings
- **Limits:** 7 days ahead unless asked for more, 14 at most, and the first 50 events. The list's heading always says "next 7 days", even when it covers more.
- **Does not:** add, move or delete an event; read past events; read any calendar but the account's main one; read the work calendar, which PM holds.
<!-- /spec -->

<!-- spec id=otto aliases="otto from life|kiosk|childs schedule|otto schedule|calendar to otto|tagged events|message to the kiosk|otto page" -->
### Otto from Life: {{child}}'s schedule
- **Does:** Reads and changes {{child}}'s schedule on Otto, the kiosk agent, from chat, the dashboard's Otto page and tagged calendar events.
  - From chat: no school, a half day, cancel an activity, add a one-time event, add or remove a note, set this week's time for an activity or skip it, change everyday wake-up and lights-out times, or send {{child}} a message.
  - The Otto page does those too, and also adds, edits and removes weekly activities, sets everyday school hours, and shows each day as the kiosk will.
  - Tagged events: an event with the calendar tag becomes one change on Otto, read by a model. The day and time come from the event itself. Editing it changes Otto again; untagging or deleting it before it ends takes the change off.
  - A message on the kiosk can be from any of the parents in Otto's settings. Otto says who they are in his status report.
  - Every schedule change is read back from {{child}}'s day on Otto before Rupert calls it done. If the schedule changed underneath {{operator}}'s own edit, nothing is saved and Rupert says so.
- **Triggers:** chat, the Otto page, and `scheduledDataRefresh` every 15 minutes for tagged events.
- **Outputs:** a card and push for each tagged event applied, reversed or failed.
- **Code:** `agents/life/src/otto/admin-client.ts`, `agents/life/src/otto/parents.ts`, `agents/life/src/otto/change.ts`, `agents/life/src/otto/chat-actions.ts`, `agents/life/src/otto/calendar-sync.ts`, `agents/life/src/otto/in-use.ts`, `agents/life/hosting/modules/otto.js`
- **Surfaces:** life.otto-calendar-v1
- **Chat tools:** otto_get_schedule, otto_set_day, otto_set_occurrence, otto_set_windows, and the message tool, named by the `childMessageTool` setting (otto_message_child unless changed)
- **Messages:** sends OTTO_ADMIN to Otto
- **Settings:** `calendarTag`, `childMessageTool`
- **Data:** ottoCalendarLinks
- **Depends on:** calendar, exchange, household, school-mail
- **Limits:** notes hold 40 characters, messages 240. An all-day tagged event can't become a new activity; it needs a time.
- **Does not:** work until Otto is in use (he has reported his status at least once); add or edit a weekly activity, or change everyday school hours, from chat; change {{operator}}'s calendar; run the kiosk itself.
<!-- /spec -->

<!-- spec id=household aliases="household notes|household note|household day|childs day|family day|who drives" -->
### {{child}}'s day and household notes
- **Does:** Reads {{child}}'s day from Otto for the morning card, keeps what {{operator}} says about who does what, and watches for changes later that day.
  - At the wake, the card gets today and tomorrow, with each item marked as usual, at a new time, moved, away, cancelled or one-off, and the last few weeks of the same classes beside {{operator}}'s own stops.
  - Household notes are kept in {{operator}}'s words ("a grandparent drives Thursdays"), and the card trusts them over the pattern.
  - After the card has read the day, and while an activity that can move is still ahead, the day is checked again every 15 minutes. A change made by Otto is pushed.
- **Triggers:** the wake; `scheduledDataRefresh`; chat for notes.
- **Code:** `agents/life/src/household/read.ts`, `agents/life/src/household/child-day.ts`, `agents/life/src/household/check.ts`, `agents/life/src/household/brief-block.ts`, `agents/life/src/household/notes.ts`
- **Chat tools:** household_note
- **Data:** householdNotes, householdState, householdDayReads, signalOutputs/household
- **Depends on:** otto, morning-card, location, home:home
- **Limits:** `CHILD_PAST_DAYS` in `agents/life/src/household/brief-block.ts` is how far back the past classes go.
- **Does not:** read {{child}}'s day when Otto isn't in use (notes still work); push a change Rupert or {{operator}} made; decide who drives; run the house's weather, shopping or tablets, which are the Home agent's.
<!-- /spec -->

<!-- spec id=school-mail aliases="school mail|school email|school emails|pta|school flyers|flyers|dress up days|spirit week|school senders" -->
### School email onto Otto
- **Does:** Reads email from the school and PTA senders {{operator}} approved and puts what concerns {{child}} on Otto: dress-up days, things to bring, no school, early dismissal and school events.
  - It reads flyers too: images and the first pages of PDFs.
  - A model lists the dated items. Code then checks the date, the grade, who it is for and the food rules before anything reaches the kiosk, and reads each entry back from Otto.
  - A later email that moves or cancels something changes the earlier entry. Entries {{operator}} made are never removed.
  - Each email that does something sends one push saying what went on.
- **Triggers:** `scheduledDataRefresh`, every 15 minutes.
- **Code:** `agents/life/src/ingest/school-mail.ts`, `agents/life/src/gmail/personal-mail.ts`, `agents/life/src/gmail/flyer-ocr.ts`, `agents/life/src/otto/school-mail-sync.ts`, `agents/life/src/otto/school-mail-interpret.ts`, `agents/life/src/otto/school-mail-settings.ts`
- **Surfaces:** life.otto-school-email-v1
- **Chat tools:** school_mail (status, find or change senders, grade, teacher, rules, pause, resume, undo one entry)
- **Settings:** senders, {{child}}'s grade and teacher, and {{operator}}'s own rules, from chat or the Otto page. `excludeFood` and `specialOnlyFood` are installation settings.
- **Data:** schoolMail, ottoSchoolMailLinks, settings/school-mail
- **Depends on:** otto, one-door
- **Limits:** the last 30 days. A half day with no time given ends at `HALF_DAY_END` in `agents/life/src/otto/school-mail-interpret.ts`. Rules can be `RULES_MAX` characters.
- **Does not:** read anything until a sender is approved; reply to, label or delete email; put an event on the kiosk at a time (entries are whole-day notes, no-school days and half days); read an old email again after a setting changes; act on email while Otto isn't in use.
<!-- /spec -->

<!-- spec id=household-questions aliases="grocery list|shopping list|groceries in chat|recipes|recipes in chat|what can we cook|ask home|instacart cart in chat" -->
### Groceries and recipes, through Home
- **Does:** Answers questions about the household's groceries and recipes by asking Home, who keeps them: the list, the shopping cart, the plan for the next shop, prices, the last order, what was bought before, and the recipes sent to the kitchen.
  - A question that needed only Home is answered by the fast model that looked it up. Any other tool in the same question brings the usual one back.
- **Triggers:** chat.
- **Code:** `agents/life/src/home/ask.ts`, `agents/life/src/chat/rupert.ts`
- **Chat tools:** home_groceries, home_recipes
- **Messages:** sends HOME_QUERY to Home
- **Depends on:** exchange, home:questions
- **Limits:** without an Exchange the tools aren't offered. Where Home has never reported in, they answer that he isn't part of this installation. If Home can't be reached, Rupert is told so, never shown an empty list.
- **Does not:** add to the list or the cart, move the shopping day, change a recipe, or change anything else at Home; read the house's lights or doorbell.
<!-- /spec -->

<!-- spec id=work aliases="work via pm|clickup|ticket|tickets|create a ticket|task|tasks|work alerts|work email alerts|work context|work week|busyness|workload|attention feed|needs you at work" -->
### Work, through PM
- **Does:** Answers questions about work by asking PM, who holds the work accounts.
  - Work context: the week's load, and what PM thinks needs {{operator}} (important meetings and email, dropped balls).
  - Work alerts: PM's unresolved alerts and its latest email decisions.
  - ClickUp: one task or several in full, read live, or a search and count over PM's copy of the tasks.
  - It can ask PM to create a ticket, and gives the link when PM answers in time.
  - Urgent alerts and new leads from PM arrive by themselves. An alert goes through the brain's queue; a lead is a card and a push.
- **Triggers:** chat, and messages from PM.
- **Code:** `agents/life/src/chat/rupert.ts`, `agents/life/src/platform/pm-clickup-client.ts`, `agents/life/src/swarm/scheduling-client.ts`, `agents/life/src/swarm/operator-alert.ts`, `agents/life/src/swarm/signal.ts`
- **Chat tools:** get_work_context, get_work_alerts, create_work_ticket, clickup_get_task, clickup_get_many_tasks, clickup_query_tasks
- **Messages:** sends CLICKUP_QUERY, WORK_ALERTS_QUERY, TICKET_CREATE; receives TICKET_CREATED, OPERATOR_ALERT, LEAD_NOTIFY
- **Data:** pendingTickets, signalOutputs/workload
- **Depends on:** exchange, brain-queue, client-data, pm:pm
- **Limits:** without an Exchange, none of these tools is offered. With one, but where PM has never reported in, they answer that he isn't part of this installation. A new ticket is waited for about nine seconds. After that Rupert says "Ticket queued", and he says the same if PM or the Exchange refused it, so check ClickUp when no link came back.
- **Does not:** edit, assign, comment on or close a ClickUp task; read the work inbox itself; draft or send work email from chat; hold any work credential.
<!-- /spec -->

<!-- spec id=meetings aliases="meeting|meeting request|request meeting|book a meeting|booking|bookings|scheduling|schedule a meeting|block time|find a time" -->
### Booking a meeting, through PM
- **Does:** Asks PM for a time on the work calendar, then waits for {{operator}} to approve it.
  - {{operator}} says who, how long and roughly when. PM sends back open times, and Rupert offers the best-scored one with Confirm and Skip, on the phone and at the top of the Feed.
  - On Confirm, PM books it and sends the invitation. Rupert then posts "Meeting Booked".
  - With no attendee it books a block of {{operator}}'s own time.
  - If PM refuses the request, Rupert says so at once.
- **Triggers:** chat, then {{operator}}'s tap.
- **Code:** `agents/life/src/swarm/scheduling-client.ts`, `agents/life/src/swarm/booking-result.ts`, `agents/life/src/comms/push.ts`, `agents/life/src/index.ts`
- **Chat tools:** request_meeting
- **Messages:** sends SCHEDULING_REQUEST, BOOKING_CONFIRM; receives SCHEDULING_OPTIONS, BOOKING_CONFIRMED, CLARIFICATION_NEEDED
- **Data:** pendingBookings
- **Depends on:** exchange, deliveries, pm:pm
- **Limits:** `REQUEST_TTL_MINUTES` for PM to answer and `BOOKING_TTL_MINUTES` to confirm, both in `agents/life/src/swarm/scheduling-client.ts`; an earlier deadline from PM wins.
- **Does not:** book without a tap; show more than one time to choose from; move or cancel a meeting once booked; say when a request ran out of time; pass on a question from PM about the request (it is only logged); write to the personal calendar.
<!-- /spec -->

<!-- spec id=hn aliases="hacker news|hn comments|hn thread|hacker news comments" -->
### Hacker News
- **Does:** Reads Hacker News from chat: the front page and other lists, search, and a thread with its comments.
- **Triggers:** chat.
- **Code:** `agents/life/src/hn/client.ts`, `agents/life/src/chat/rupert.ts`
- **Chat tools:** hn_get_feed, hn_search, hn_get_thread
- **Depends on:** chat
- **Limits:** a thread shows 30 top comments, each shortened.
- **Does not:** write for Hacker News, not even a draft: the site doesn't want AI-written comments; post, vote or sign in; have a page in this dashboard.
<!-- /spec -->

<!-- spec id=voice aliases="voices|my voice|writing voice|writing style|voice profile|voice extraction|narrative|professional narrative|narrative extraction" -->
### Writing voice and work narrative
- **Does:** Learns how {{operator}} writes from their sent work email, so PM's drafts sound like them.
  - Run Bootstrap on the Voice page reads a sample of sent mail and writes a voice profile: tone, vocabulary, structure, habits, and how it shifts by situation. It can be edited there, then republished or approved.
  - The professional narrative is a second read of the same mail: role, clients, deliverables and recent focus. It is started from the Signals page.
  - Both are published to the skills bucket, where PM reads them, and PM is told to reload.
- **Triggers:** a button on the dashboard.
- **Code:** `agents/life/src/voices/extractor.ts`, `agents/life/src/voices/publisher.ts`, `agents/life/src/narrative/extractor.ts`, `agents/life/src/narrative/publisher.ts`, `agents/life/hosting/modules/voice.js`
- **Surfaces:** life.voice-extraction-v1, life.narrative-extraction-v1
- **Messages:** sends VOICE_UPDATED to PM
- **Settings:** `professionalVoiceId`, `personalVoiceId`, `trainingExcludedAddresses`. The work mailbox's sign-in is in the GMAIL_* secrets.
- **Data:** voices, narrative, and the skills bucket
- **Depends on:** skills, exchange, pm:pm
- **Limits:** a sample of 50 sent emails. A new voice is published as soon as it is extracted, even while the page calls it a draft. An edit is only saved until Republish is pressed.
- **Does not:** extract a personal voice or narrative (that button always fails); run on a schedule or relearn by itself; change how Rupert writes in chat; start or approve anything from chat. The Signals page doesn't show whether a narrative already exists.
<!-- /spec -->

<!-- spec id=skills aliases="skill|skills bucket|skill settings|skill modes|drafting skills|always on skills" -->
### Skills
- **Does:** Adds written instructions, kept as files in a storage bucket, to what Rupert's models read.
  - Each skill has a mode: always (in every chat answer, insight, morning card and summary), drafting (loaded when chat drafts something), report (only for report answers), or off.
  - A skill found in the bucket is off until {{operator}} turns it on, unless the installation set a default for it.
- **Triggers:** chat, or Skills on the dashboard's Signals page, to change a mode.
- **Code:** `agents/life/src/skills/settings.ts`, `agents/life/src/skills/always.ts`, `agents/life/src/gateway/skill-resolver.ts`
- **Chat tools:** skill_settings, get_drafting_skills
- **Settings:** `skillsBucket`, `skillDefaults`
- **Data:** settings/skills, and the skills bucket
- **Depends on:** chat, morning-card, summaries, brain-queue
- **Does not:** write, edit, upload or delete a skill; stop an answer when a skill can't be read (it goes on without it); have any skills when no bucket is set.
<!-- /spec -->

<!-- spec id=news aliases="news curator|news novelty|news scoring|headlines" -->
### News
- **Does:** Holds one test tool: a scorer that rates how new an article is to {{operator}}, from 0 to 100. The button on the Signals page runs it on a built-in sample article.
- **Triggers:** the "News novelty scorer" button.
- **Code:** `agents/life/src/news/curator.ts`, `agents/life/src/news/topics.ts`, `agents/life/src/index.ts`
- **Surfaces:** life.news-novelty-score-v1
- **Depends on:** lens
- **Does not:** fetch, follow, store or send any news; let {{operator}} set topics; put news in the morning card.
<!-- /spec -->

<!-- spec id=exchange aliases="swarm exchange|messages|exchange messages|messages between agents|other agents|swarmsignal|swarm signal|status heartbeat|public status|exchange key" -->
### The Swarm Exchange, from Life's side
- **Does:** Carries every message between Rupert and the other agents. Rupert sends a request and gets the reply, or a message arrives and he acts on it.
  - Arriving: urgent alerts, leads, meeting times and confirmations, created tickets, agents' alerts and status, and notices of sealed items. A kind he doesn't know is refused.
  - A high or critical alert from another agent becomes a card and a push. Others are only stored.
  - Every 15 minutes Life reports its own status, and publishes a public one: overall health, open outages and simple counts.
  - When the Exchange asks for a new key, Life makes one, saves it and confirms it. If that fails, the old key goes back.
  - An empty `exchangeUrl` means there is no Exchange. Then none of this runs, no Exchange key is needed, and Life files his own status for himself.
- **Triggers:** `swarmSignal` for messages, `lifeStatusHeartbeat`, and `exchangeKeyRotation`.
- **Code:** `agents/life/src/exchange/url.ts`, `agents/life/src/exchange/se-client.ts`, `agents/life/src/exchange/key.ts`, `agents/life/src/exchange/emitter.ts`, `agents/life/src/exchange/life-status.ts`, `agents/life/src/exchange/public-status.ts`, `agents/life/src/swarm/signal.ts`
- **Messages:** sends OTTO_ADMIN, HOME_QUERY, CLICKUP_QUERY, WORK_ALERTS_QUERY, BIGQUERY_QUERY, SCHEDULING_REQUEST, BOOKING_CONFIRM, TICKET_CREATE, VOICE_UPDATED, AGENT_STATUS_SUMMARY, STATE_OVERRIDE; receives OPERATOR_ALERT, LEAD_NOTIFY, SCHEDULING_OPTIONS, BOOKING_CONFIRMED, CLARIFICATION_NEEDED, TICKET_CREATED, AGENT_ALERT, AGENT_STATUS_SUMMARY, SEALED_READY, PYTHON_REQUEST
- **Settings:** `exchangeUrl`. `publicRepos` and `publicProjects` name what the public status may count. Empty lists publish no names.
- **Data:** agent_alerts, agent_status, signalOutputs/workload
- **Depends on:** swarm-health, secure-exchange, work, meetings, exchange:exchange
- **Does not:** reach another agent any other way; send a free-form message to an agent from chat; act on messages from a developer agent unless an add-on handles them.
<!-- /spec -->

<!-- spec id=secure-exchange aliases="secure swarm exchange|sse|sealed|sealed item|sealed items|sealed secrets" -->
### Sealed items
- **Does:** Notes that another agent has left a sealed secret on the Exchange: who sent it, what kind, which version, and when it expires. A notice that is malformed, or whose sender doesn't match, is refused.
- **Triggers:** a SEALED_READY message.
- **Code:** `agents/life/src/sealed/client.ts`, `agents/life/src/sealed/sse.ts`
- **Messages:** receives SEALED_READY
- **Data:** sealedNotes
- **Depends on:** exchange, exchange:exchange
- **Does not:** open, read, seal or send an item; tell {{operator}} that one arrived; have a chat tool. Nothing here uses the note; only an add-on could.
<!-- /spec -->

<!-- spec id=swarm-health aliases="failed jobs|broken jobs|health|swarm status|system health|agent health|outage|outages|is anything down|what is down|components|agent silence|health pill|health page" -->
### Swarm health
- **Does:** Checks whether Rupert's parts and the other agents are working, and tells {{operator}} when something goes down and when it comes back.
  - Life checks itself every 15 minutes: its scheduled jobs, the model provider or lens, the Exchange, each data feed, the wake, the phone's step records, the morning card and the nightly rollups. Something never connected, such as a phone or a ring, is shown as a thing to settle, not as an outage.
  - An agent's colour is its worst part. A minor feed can only turn an agent yellow, unless GitHub refuses an account's key: that is red, and names the account.
  - A part must be red on two checks in a row before it counts as an outage. Then there is a card and a push, and another when it recovers.
  - Every scheduled job of every agent keeps how its last run ended, and its agent's report carries it. A job is broken when a nightly or weekly run fails once, when a more frequent one keeps failing, or when it stops running. Life tells {{operator}} once when one breaks and once when it works again.
  - Of the other parts, Life raises an alarm for its own only.
  - Every 5 minutes it looks for agents that have gone quiet, each against its own usual pace.
  - The Swarm health page shows every agent's parts and jobs, the Exchange's uptime and the latest outages. The pill at the top of the dashboard is the short version.
- **Triggers:** `lifeStatusHeartbeat`, `lifeHeartbeatWatchdog`.
- **Code:** `agents/life/src/swarm/health-components.ts`, `agents/life/src/swarm/health-alarm.ts`, `agents/life/src/swarm/health-parts.ts`, `agents/scheduled-jobs.ts`, `agents/life/src/platform/jobs.ts`, `agents/life/src/swarm/exchange-health.ts`, `agents/life/src/exchange/life-status.ts`, `agents/life/hosting/modules/swarm.js`, `agents/life/hosting/modules/health-pill.js`
- **Data:** swarmIncidents, swarmHealth, scheduledJobs, signalOutputs/workload
- **Depends on:** exchange, deliveries, feeds, wake
- **Limits:** `CONFIRM_RED` in `agents/life/src/swarm/health-alarm.ts`; `RARE_MS` and `FAILING_MS` in `agents/scheduled-jobs.ts`. An agent who has never reported isn't counted as part of the swarm: the page names him in one quiet line, and he doesn't change the pill. Without an Exchange, only Life's own parts are checked and shown. PM raises alarms about its other parts itself, through the brain's queue.
- **Does not:** restart or repair anything; answer a health question from chat (no tool reads it; look at the page); push about the quality of answers; notice that Life itself has stopped, since the checks run inside Life.
<!-- /spec -->

<!-- spec id=lens aliases="holonograph|model provider|model|models|which model|what model are you|claude|direct model|contract|surfaces|model surfaces" -->
### The model provider and the lens
- **Does:** Sends every model call the same way, either straight to Claude or through a lens (Holonograph) that serves the call and records it.
  - Direct needs only an Anthropic key. The lens adds a record of each call and makes judges possible.
  - The lens records the model, topic, tools used, timing and a fingerprint of the prompt; the prompt text only when the installation asks for it. Client data is left out.
  - Chat uses Haiku for tools and Sonnet for the answer, or Haiku for both where only Home was asked; report answers use Opus. Each other feature names its own model in the code; with a lens, the lens contract can route some of them to another.
- **Triggers:** every model call.
- **Code:** `agents/life/src/platform/providers.ts`, `agents/life/src/platform/lens-call.ts`, `agents/life/src/platform/model-policy.ts`, `agents/life/src/aperture/triggers.ts`
- **Settings:** `RUPERT_LIFE_MODEL` is `direct` (with ANTHROPIC_API_KEY) or `lens` (with APERTURE_ENDPOINT and HOLONOGRAPH_AGENT_TOKEN). `RUPERT_LIFE_CAPTURE_PROMPTS` records prompt text. `RUPERT_PUBLISH_CONTRACT` republishes the lens contract every hour; without it the contract is registered once, by hand.
- **Depends on:** judges, installation
- **Limits:** `DIRECT_TIMEOUT_MS` in `agents/life/src/platform/model-policy.ts` for a direct call.
- **Does not:** switch between direct and lens when one fails; change model or provider from chat; keep a lens record in direct mode; show the lens's findings in chat or on the dashboard.
<!-- /spec -->

<!-- spec id=judges aliases="judge|verdict|verdicts|judge jobs|rubric|rubrics|quality score|scores|how answers are scored" -->
### Judges
- **Does:** With a lens, a second model scores chat answers and the morning card from 0 to 10 after they have gone out, against a written rubric. The score goes to the lens, linked to the answer.
- **Triggers:** a chat answer or a morning card; failed scoring is retried by `scheduledBrainTick`, then given up on after its last attempt, with the reason kept.
- **Code:** `agents/life/src/judges/registry.ts`, `agents/life/src/judges/plan.ts`, `agents/life/src/judges/queue.ts`, `agents/life/src/judges/worker.ts`, `agents/life/src/judges/quality.ts`
- **Surfaces:** life.chat-response.quality-v1, life.morning-brief.quality-v1
- **Settings:** an add-on can add judges or replace these (`bindJudges`).
- **Data:** judge_jobs, which holds the question and answer until they are scored
- **Depends on:** lens, chat, morning-card
- **Limits:** `JUDGE_MAX_ATTEMPTS` and `JOB_TTL_DAYS` in `agents/life/src/judges/queue.ts`.
- **Does not:** run in direct mode; delay, change or hold back an answer; score client-data answers, insights, summaries or anything else; notify {{operator}} or show a score on the dashboard or in chat.
<!-- /spec -->

<!-- spec id=pwa aliases="dashboard|app|web app|website|home page|home screen|the feed|feed page|feed tab|menu" -->
### The dashboard and its Feed
- **Does:** The web app where {{operator}} reads and answers Rupert. The menu has Feed, Data, Signals, Research, Voice, Swarm health and Otto.
  - The Feed opens with today's morning card, then meetings to approve, place questions and Rupert's cards, newest first. It can be filtered by kind and searched.
  - Chat sits beside the Feed on a wide screen and opens over it on a phone.
  - The top bar shows swarm health and where {{operator}} is. The menu also has light or dark, a button to run the brain now, a link to PM's dashboard, and sign out.
- **Triggers:** opening it; pages update by themselves.
- **Code:** `agents/life/hosting/index.html`, `agents/life/hosting/app.js`, `agents/life/hosting/modules/chat.js`, `agents/life/firestore.rules.template`, `agents/life/scripts/render-hosting.cjs`
- **Settings:** only the Google account in `operatorEmail` gets in. An add-on can add pages.
- **Data:** feed, morningBrief, signalOutputs
- **Depends on:** pwa-pages, chat, deliveries, morning-card
- **Limits:** the Feed loads two weeks at a time (`FEED_PAGE_DAYS`).
- **Does not:** let a second person sign in; send browser notifications (pushes go to the phone app); have a Hacker News page, a list of past reports, a to-do list or a page for the installation's settings.
<!-- /spec -->

<!-- spec id=pwa-pages aliases="dashboard pages|pages|data page|data tab|signals page|signals tab|research page|research tab|voice page|swarm health page|sync button" -->
### The dashboard's other pages
- **Does:** What each page is for:
  - Data: health, weather, places, calendar, what needs {{operator}} at work, GitHub and the work week, Claude plan usage, the printer and space weather. Sync asks the phone for fresh readings.
  - Signals: each signal's limits, interval and pause; location capture and routine places; the analysis library; skills; how often feeds are read; the morning card's daily spending cap; and the narrative and news tools.
  - Research: research programs and what they found.
  - Voice: the writing voice profile.
  - Swarm health: every agent's parts and recent outages.
  - Otto: {{child}}'s week, activities, everyday times, school email settings and messages.
- **Code:** `agents/life/hosting/app.js`, `agents/life/hosting/modules/otto.js`, `agents/life/hosting/modules/voice.js`, `agents/life/hosting/modules/swarm.js`
- **Depends on:** pwa, signals, location, analysis-library, skills, research, voice, swarm-health, otto
- **Limits:** Sync runs at most once in 30 seconds. The Otto page needs Otto in use.
- **Does not:** show a raw reading (pages read the signals); change installation settings; open the phone app (its menu entry only says where to find it).
<!-- /spec -->

<!-- spec id=schedules aliases="schedule|scheduled jobs|cron|crons|cron jobs|timers|what runs on a schedule|how often|background jobs" -->
### What runs on a schedule
- **Does:** Runs these by the clock, in the installation's time zone:
  - Every 2 minutes: the signal processor, the brain's catch-up, and the ring and environment polls (each feed is read only when its own interval is up).
  - Every 5 minutes: reminders, and the check for quiet agents.
  - Every 15 minutes: the data refresh (which also handles the calendar, sleep research, tagged Otto events, school email and {{child}}'s day), and the status report.
  - Every night: the daily rollups at 5:10 and the personal warehouse at 5:40.
  - Hourly: the lens contract, only where that is turned on.
- **Code:** `agents/life/src/index.ts`
- **Settings:** the time zone is home's, also when {{operator}} travels. Feed intervals and each signal's interval can be changed on the dashboard.
- **Depends on:** signals, brain-queue, feeds, reminders, warehouse, backups
- **Does not:** send the morning card or the summaries by the clock (they follow the wake); let {{operator}} add a scheduled job or change these times from chat.
<!-- /spec -->

<!-- spec id=warehouse aliases="personal warehouse|personal bigquery|bigquery|daily rollups|rollups|signal days|sql|query my history" -->
### Daily rollups and the personal warehouse
- **Does:** Keeps a history that can be asked about over months.
  - Each night, signals with no daily history of their own get one entry for the day before: work activity, weather, solar, plan usage, workload, printer and life events, plus today's calendar.
  - Work pushed late still counts for the day it was done: each night recounts the commits of every day a GitHub poll can still add to, eight days back.
  - Then the signals' days and {{operator}}'s stops are copied to BigQuery, where chat can query them with SQL and work on the rows in Python.
- **Triggers:** `dailySignalRollups` and `personalWarehouseExport` each night; chat for a query.
- **Code:** `agents/life/src/signals/daily.ts`, `agents/life/src/signals/derive/daily.ts`, `agents/life/src/platform/warehouse.ts`, `agents/life/src/platform/personal-warehouse.ts`
- **Chat tools:** query_personal_warehouse, offered only when a warehouse project is set
- **Settings:** `warehouse` in the installation's settings: project, dataset and first date. Without a project the nightly copy fails, and shows as a broken job.
- **Data:** signalOutputs/{signal}/daily, and the BigQuery tables signal_days and location_stops
- **Depends on:** one-door, signals, location, sandbox
- **Does not:** record a zero for a day with no readings (there is no entry); show today's readings (the copy is as of last night); feed anything back into the signals; hold client data; let chat change the tables (queries only read).
<!-- /spec -->

<!-- spec id=backups aliases="backup|nightly backup|budget alert|budget alerts|billing alerts|is my data backed up" -->
### Backups and operating alerts
- **Does:** Google Cloud's own daily backups keep each agent's database, once they are switched on for its project. Life can also post cost alerts to a Google Chat space.
- **Triggers:** a Google Cloud budget message.
- **Code:** `agents/life/src/platform/budget-alert.ts`
- **Settings:** `GCHAT_WEBHOOK_URL` for the chat space.
- **Depends on:** installation, swarm-health
- **Does not:** make, check or restore a backup itself; push cost alerts to the phone. Without a Google Chat address, those are only logged.
<!-- /spec -->

<!-- spec id=installation aliases="settings|installation settings|configuration|config|setup|set up|app config|add on|add ons|addon|addons|private add ons|extensions|operator endpoints" -->
### Installation settings and add-ons
- **Does:** Holds what makes this Rupert {{operator}}'s: names, home location, time zone, accounts, buckets, feeds and wording. They live in a private settings file outside the code, so the repository holds none of them.
  - Life won't start with settings that are missing or wrong; the error names the fields.
  - Every date Rupert reads, says or counts by goes through one converter, `agents/local-time.ts`, including everything a model reads. The settings' time zone is home's.
  - Life and PM go by the zone {{operator}} is in. Life works it out from the location the phone reports, once two reports agree, and looks it up without any outside service. A day before a trip keeps the zone it had. On a trip every time names its zone.
  - PM gets the zone in Life's answer to his status report, every 15 minutes, and never the place. Home and Otto stay on home's time.
  - An add-on is private server code, and optionally dashboard pages, installed beside Life. It can add chat tools, judges, card types, health checks and cloud functions, or supply its own model provider or feature notes.
  - Day-to-day settings don't need a release: signals, feed intervals, location, skills, analyses, the brain's limits and school email.
- **Code:** `agents/local-time.ts`, `agents/life/src/platform/whereabouts.ts`, `agents/life/src/profile/settings.ts`, `agents/life/src/profile/defaults.json`, `agents/life/src/profile/validate.ts`, `agents/life/src/addon.ts`, `agents/life/scripts/package-profile.cjs`, `agents/life/scripts/package-addon.cjs`
- **Settings:** `RUPERT_LIFE_PROFILE` points at the file and `RUPERT_LIFE_ADDON` at the add-on. Keys and passwords are in Secret Manager; the file only names them.
- **Depends on:** lens, pwa-pages, data-stores
- **Limits:** a change to the file takes effect at the next release.
- **Does not:** change the installation's settings, secrets or add-ons from chat or the dashboard; let an add-on replace one of Life's own cloud functions (Life won't start); run when an add-on fails to load.
<!-- /spec -->

<!-- spec id=data-stores aliases="firestore|database|collections|storage|buckets|where data lives|where is my data|data storage|privacy" -->
### Where data lives
- **Does:** Keeps everything in the installation's own Google Cloud account:
  - Firestore: raw readings, the signals made from them, the Feed, chat history, the profile, reminders, notes and settings.
  - Storage buckets: skills and writing voices, saved reports and temporary client reports.
  - BigQuery: the personal warehouse, if one is set.
  - Secret Manager: keys and sign-ins.
- **Code:** `agents/life/src/firestore/collections.ts`, `agents/life/src/signals/raw-collections.ts`, `agents/life/firestore.rules.template`, `agents/life/src/platform/pm-report.ts`
- **Settings:** `skillsBucket`, `reportsBucket`, `PM_REPORTS_BUCKET`, `warehouse`
- **Depends on:** one-door, installation, backups, warehouse, client-data
- **Limits:** the dashboard can read only when signed in as {{operator}}, and it can't read the raw archives at all.
- **Does not:** keep client rows (only a count and a time); clear out old readings, cards or chats by itself; delete data from chat; keep keys in Firestore.
<!-- /spec -->

<!-- spec id=dormant aliases="dead code|dormant code|unused|unused code|stubs|retired|legacy|what is not wired|not wired up" -->
### Code that is here but does nothing yet
- **Does:** Lists parts that exist in the code and that {{operator}} can't use, so Rupert doesn't offer them:
  - Goals and fitness goals; an older store of preferences; text messages; writing to the personal calendar.
  - News beyond the test scorer (see `news`).
  - Watching a mailbox: the watch is renewed, but nothing reads its notices.
  - Approving a proposed analysis from the dashboard: the call always refuses.
  - Notices posted into the chat window, and the developer agent's question surface: both wait for an add-on.
- **Code:** `agents/life/src/goals/store.ts`, `agents/life/src/goals/fitness.ts`, `agents/life/src/preferences/store.ts`, `agents/life/src/comms/sms.ts`, `agents/life/src/gmail/personal-calendar-write.ts`, `agents/life/src/comms/chat-notice.ts`
- **Depends on:** news, analysis-library, installation
- **Does not:** run, appear on the dashboard, or have a chat tool.
<!-- /spec -->
