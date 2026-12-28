# RupertPM: the work agent

What the PM agent does, one topic per block, and what it doesn't do.

<!-- spec id=pm aliases="rupert pm|work agent|rupertpm|project manager|work inbox agent|what can pm do" -->
### PM, the work agent
- **Does:** PM is Rupert's work side. It runs as its own agent, with its own mailbox access, database, chat and dashboard.
  - Reads {{operator}}'s work Gmail and turns client mail into ClickUp tickets, comments or alerts.
  - Drafts replies in {{operator}}'s voice, finds meeting times and books meetings.
  - Turns call transcripts into tickets that {{operator}} reviews first.
  - Answers questions about work in Google Chat and on its own dashboard.
  - Sends Life a status message, so Life can report on work. Without an Exchange he works alone, and tells {{operator}} in Google Chat when something of his breaks.
- **Inputs:** Gmail, Google Calendar, ClickUp, Google Contacts, Wispr Flow, forwarded texts and requests from Life. Names, clients, lists and meeting service come from a profile file that is deployed with it.
- **Code:** `agents/pm/functions/src/index.ts`, `agents/pm/functions/src/profile/settings.ts`, `agents/pm/README.md`
- **Depends on:** email-pipeline, chat, exchange, dashboard, life:life
- **Does not:** Hold any personal, health or household data; that is Life and Home.
  - Work before setup: it ignores new mail until `setupWatch` has run, and refuses every ClickUp event until the webhook's secret is saved.
  - Watch more than one mailbox, or any project tool other than ClickUp.
  - Listen or speak. The voice transcription and speech files are placeholders that only raise an error.
<!-- /spec -->

<!-- spec id=lens-calls aliases="pm lens|pm models|which model does pm use|pm model calls|judges|pm judges|verdicts|pm scores|direct mode" -->
### PM's model calls and judges
- **Does:** Every text-model call goes through one function, either to a lens or straight to Claude.
  - The lens is the default. `RUPERT_PM_MODEL=direct` calls Claude with PM's own Anthropic key instead.
  - The second failed call in a row sends an outage alert to Life, and PM announces the recovery. This works both ways.
  - On a lens, a judge scores some answers from 0 to 10 afterwards: every classification, client draft, finished chat answer and scheduling decision, plus unsure and sampled spam decisions.
  - The chat judge sees the whole turn: the conversation, each tool PM called and what came back, and the latest message on its own. It checks what the answer rests on before it scores, and whether that could settle the question.
  - The judge of a client draft sees the draft and the ticket's status. An email that isn't about a ticket's work, such as one offering meeting times, is marked "none" and scored on how it reads.
  - A judging job that fails is retried. After its last attempt PM gives up on it and keeps the reason. An attempt that answers after a newer one has taken over changes nothing.
- **Code:** `agents/pm/functions/src/platform/swarm-llm.ts`, `agents/pm/functions/src/platform/lens-call.ts`, `agents/pm/functions/src/judges/plan.ts`, `agents/pm/functions/src/judges/queue.ts`, `agents/pm/functions/src/judges/rubrics.ts`
- **Surfaces:** pm.classifier.quality-v1, pm.draft-voice.quality-v1, pm.spam-filter.quality-v1, pm.gchat-chat.quality-v1, pm.dashboard-chat.quality-v1, pm.scheduling.facets-v1
- **Settings:** classificationModel, chatModel and draftModel choose three of the models. The others are named in the code.
- **Data:** `judge_jobs` (holds the prompt and answer until scored), `lensRawRequests`, `traces`
- **Depends on:** health
- **Limits:** `SPAM_JUDGE_SAMPLE_RATE` in `judges/registry.ts`; `JUDGE_MAX_ATTEMPTS` in `judges/queue.ts`; `OUTAGE_ALERT_THROTTLE_MS` in `platform/swarm-llm.ts`.
- **Does not:** Fall back from the lens to Claude, or the other way. If the chosen route is down, the call fails.
  - Judge anything in direct mode.
  - Let a score change, block or resend an answer. Scores aren't shown on PM's dashboard.
  - Use the lens for similar-reply lookup. That uses Google's embedding model.
<!-- /spec -->

<!-- spec id=email-pipeline aliases="inbox|email intake|gmail pipeline|client email|email processing|intent guard|not for me|cc only|brand isolation|gmail watch|gmail credential" -->
### How client email is handled
- **Does:** Gmail tells PM about new mail, and each message from a known sender is handled once.
  - A new request becomes a ClickUp ticket. A follow-up becomes a comment on the existing ticket, with its attachments. Anything else becomes an alert on the dashboard.
  - Mail addressed to others, with {{operator}} only copied, or that greets someone else by name, is filed as an alert without a model call. So are emoji reactions.
  - A sender can only reach their own brand's lists unless marked as admin. A mismatch becomes an alert.
  - Gmail labels show what happened: created, edited or alert.
  - A meeting request in the mail also starts scheduling, and a new or updated ticket can queue a receipt draft.
  - PM renews its Gmail connection daily, checks it every 30 minutes and checks the Google sign-in every 15 minutes. It alerts {{operator}} if either breaks.
- **Triggers:** A Gmail notification
- **Code:** `agents/pm/functions/src/index.ts`, `agents/pm/functions/src/gmail/reader.ts`, `agents/pm/functions/src/gmail/not-for-operator.ts`, `agents/pm/functions/src/clickup/actions.ts`, `agents/pm/functions/src/gmail/watch-health.ts`, `agents/pm/functions/src/gmail/credential-health.ts`
- **Data:** `classifications`, `alerts`, `processed_messages`, `senders`, `brands`
- **Depends on:** classifier, clickup, scheduling, draft-triggers, email-filter
- **Does not:** Ask before it creates a ticket from a client email. It creates it at once.
  - Handle mail from someone who isn't a known sender as client mail. That goes to the filter.
  - Archive or delete client mail.
  - Repair a rejected Google sign-in. Someone has to run the sign-in setup and deploy.
<!-- /spec -->

<!-- spec id=classifier aliases="classification|classify|email classifier|ticket generation|create ticket from alert|urgency" -->
### Deciding what an email needs
- **Does:** A model reads each client email with its thread and existing ticket, and chooses create, edit or monitor.
  - It also picks the ClickUp list, title, description, priority, tags, urgency and confidence, and spots meeting requests.
  - A client with only one list always gets that list.
  - The dashboard's Create Ticket button on an alert writes a ticket for the list {{operator}} picks, with optional guidance.
  - Each decision and its reasoning is kept and shown on the Operations page.
  - An optional second pass can check the first. It is off by default.
- **Code:** `agents/pm/functions/src/classifier/classify.ts`, `agents/pm/functions/src/classifier/prompt.ts`
- **Surfaces:** pm.classifier-v1, pm.classifier-reflection-v1, pm.ticket-generator-v1, pm.ticket-description-v1, pm.ticket-comment-v1
- **Settings:** classificationModel, emailReflectionEnabled, threadCompactionEnabled, fuzzyMatchThreshold; each list's routing description
- **Data:** `classifications`, `traces`
- **Depends on:** lens-calls, email-pipeline
- **Does not:** Hold a low-confidence decision for approval. Confidence is recorded, and the ticket is still created.
  - Learn from corrections. Better routing comes from editing the list descriptions.
  - Use the separate ticket-description and ticket-comment writers. They exist in code but nothing calls them.
<!-- /spec -->

<!-- spec id=email-filter aliases="spam filter|spam|employee monitoring|emergency monitoring|staging inbox|rupert monitored|non client mail|junk mail" -->
### Filtering mail that isn't from clients
- **Does:** Sorts mail from people who aren't known senders.
  - Spam, promotions and cold sales go to the `Rupert-Monitored` folder. If the model is unsure or fails, the mail stays in the inbox.
  - Mail from watched system addresses, or to a team address rather than to {{operator}}, is checked for emergencies such as an outage, security problem or failed payment. A real one is labelled and sent to chat. A routine one is moved to `Rupert-Monitored`.
  - With employee monitoring on, which it isn't at first, mail from or to a listed former employee is filed in that person's folder. Business mail that left {{operator}} out also gets the employee label.
  - Test-inbox mail is moved without a model call.
  - A Friday morning chat message reminds {{operator}} to look through those folders.
- **Code:** `agents/pm/functions/src/filter/route-decision.ts`, `agents/pm/functions/src/filter/spam-filter.ts`, `agents/pm/functions/src/filter/emergency-monitor.ts`
- **Surfaces:** pm.spam-filter-v1, pm.emergency-monitor-v1
- **Settings:** spamFilterEnabled, spamFilterWhitelist, employeeMonitoringEnabled, monitoredEmployees, emergencyMonitoringEnabled, emergencyMonitoringAddresses, stagingInboxTags
- **Depends on:** email-pipeline, lens-calls
- **Does not:** Delete mail, unsubscribe or report spam to Gmail.
  - Filter mail from the organization's own domain, a known client's company domain or the allowlist.
  - Create tickets from this mail.
  - Stay quiet when the emergency check fails. A failed check counts as an emergency and alerts.
<!-- /spec -->

<!-- spec id=sent-reconciliation aliases="sent mail|outbound mail|reconciliation|i already replied|i handled it|pending conditions|scope change" -->
### When you reply yourself
- **Does:** Reads the mail {{operator}} sends on a thread that has a ticket, and brings the ticket in line.
  - If the reply finished the job, it closes the ticket with a comment and deletes the waiting reply draft.
  - If ClickUp refuses to close it, Rupert's Actions says the ticket is still open and PM doesn't record it as closed.
  - Progress becomes a comment. A change of scope replaces the ticket's description.
  - A sent message that closely matches PM's draft is treated as that draft and changes nothing.
  - Below the confidence mark it does nothing and lists the case for review.
  - Every action appears under Rupert's Actions on the dashboard, with its reasoning.
- **Triggers:** Mail sent by {{operator}}
- **Code:** `agents/pm/functions/src/gmail/sent-router.ts`, `agents/pm/functions/src/reconciliation/analyzer.ts`, `agents/pm/functions/src/reconciliation/executor.ts`
- **Surfaces:** pm.reconciliation-v1
- **Data:** `threadContextState`, `dailyDigests`, `trainingCorpus`
- **Depends on:** clickup, drafts, draft-outcomes
- **Limits:** `AUTO_ACTION_CONFIDENCE_THRESHOLD` in `reconciliation/analyzer.ts`; `RUPERT_SIMILARITY_THRESHOLD` in `gmail/sent-router.ts`.
- **Does not:** Write a new draft after a scope change. The action is labelled "Draft regenerated", but the old draft is only deleted.
  - Keep the old ticket description when it replaces it.
  - Act later on "if I don't hear back" conditions. They are saved as context, and nothing carries them out.
  - Undo what it did. Reopen the ticket in ClickUp.
<!-- /spec -->

<!-- spec id=clickup aliases="clickup sync|clickup webhook|tasks|tickets|ticket sync|query tasks|bulk update|link tasks|task detail|create task" -->
### ClickUp tickets
- **Does:** Keeps a copy of every configured list, updated by ClickUp's events and a full sync every 30 minutes.
  - In chat, {{operator}} can search tickets, read one or several in full with comments, create one, link two, or change many at once.
  - A bulk change shows a preview first and is applied after {{operator}} agrees. It covers status, assignees, priority and due date. A due date is a whole day unless a time is given.
  - Life can ask PM about tickets and have PM create one.
  - Each list's statuses can be given a meaning under Configure, Ticket statuses: waiting, being worked on, being checked by the team, ready for the client to check, live, or closed. PM uses them to find an open ticket again, to close one, to count finished work and to decide when to draft. A list without them goes by status names.
- **Triggers:** ClickUp events, the sync, chat, requests from Life
- **Code:** `agents/pm/functions/src/clickup/webhook.ts`, `agents/pm/functions/src/clickup/sync.ts`, `agents/pm/functions/src/clickup/gateway.ts`, `agents/pm/functions/src/clickup/bulk.ts`, `agents/pm/functions/src/clickup/actions.ts`, `agents/pm/functions/src/clickup/statuses.ts`
- **Chat tools:** query_clickup_tasks, get_clickup_task_full, get_many_clickup_tasks_full, create_clickup_task, bulk_update_tasks, link_tasks
- **Settings:** clickupWebhookEnforceSignature; the ClickUp lists and Ticket statuses under Configure
- **Data:** `clickupTasks`, `clickupStatusMeanings`
- **Depends on:** draft-triggers, exchange
- **Limits:** `MAX_MATCHES_DEFAULT` and `MAX_MATCHES_HARD_CAP` in `clickup/bulk.ts`.
- **Does not:** Preview a single ticket asked for in chat. It creates it at once.
  - Comment on, delete, merge or rewrite a ticket from chat.
  - See lists that aren't set up under Configure. A bulk change matches against the copy, which can be up to 30 minutes old if an event was missed.
  - Give a status a meaning by itself. The page suggests one, and nothing acts on it until {{operator}} saves.
  - Refuse a ticket from Life whose list it can't match. It puts it in the first list, with nobody assigned.
<!-- /spec -->

<!-- spec id=drafts aliases="email drafts|draft reply|client reply|voice|voice guide|receipt draft|pangram|writing style" -->
### Reply drafts
- **Does:** Writes replies to clients as {{operator}}, in the thread, and leaves them in Gmail.
  - Kinds: a receipt when a ticket is made, a completion reply when work is done, meeting times to choose from, a booking confirmation, and a request to move a meeting.
  - The voice comes from the brand's Voice Guide, which Life can update, or from the tone settings if there is none. It also uses what PM knows about the recipient and up to three similar past replies.
  - The draft is told the ticket's status, or what {{operator}} said that status means on its list. Work that isn't started, is under way or is in internal review is described that way. Only finished work is called done, and only live work is called live.
  - When an email asks for work and a meeting, each has its own emails. A reply about the ticket leaves the meeting out, except for a closing line about one that is booked and still ahead. A booking confirmation mentions the work only if the work has no reply yet.
  - PM marks the client's email unread again so the draft gets noticed.
  - With a Pangram key, each draft gets a "does this read as AI" score on the dashboard.
- **Code:** `agents/pm/functions/src/gmail/drafts.ts`, `agents/pm/functions/src/skills/voice-reader.ts`, `agents/pm/functions/src/hil/retriever.ts`
- **Surfaces:** pm.draft-voice-v1, pm.draft-subject-v1
- **Chat tools:** draft_meeting_reschedule_request
- **Settings:** draftModel, receiptAckEnabled, writingTone, writingBrevity, salutation, signOff
- **Data:** `emailDrafts`
- **Depends on:** draft-triggers, auto-send, draft-outcomes, lens-calls
- **Does not:** Write a general reply or new email on request in chat. The only one chat can draft is a request to move a meeting.
  - Say that Rupert wrote it.
  - Attach files or copy anyone in. Client replies go to one person.
  - Rewrite or block a draft because of its Pangram score.
<!-- /spec -->

<!-- spec id=draft-triggers aliases="completion draft|when does a draft get written|draft trigger statuses|draft catch up|missed draft|direct release|deployed draft" -->
### When a reply gets drafted
- **Does:** Writes a reply, within about a minute, when a ticket that came from an email moves into a trigger status. The default ones are in review and complete.
  - A ticket with the profile's direct-release tag waits for "deployed" instead.
  - A brand can have its own trigger statuses.
  - A list saved under Ticket statuses uses its own answers instead: which meanings draft a reply. A ticket gets one reply at each ticked meaning as it moves forward, such as one when it is ready to check and one when it is live. Two statuses with the same meaning get one between them. There, the direct-release tag waits for a status that means live.
  - If the event was missed, the 30-minute sync finds recently closed tickets with no draft and writes it.
  - Failed attempts are retried every five minutes. If PM can't tell whether Gmail saved the draft, it stops and asks {{operator}} to look.
- **Triggers:** A ClickUp status change, through `completionDraftWorker`; a five-minute sweep for what it didn't finish; the ClickUp sync
- **Code:** `agents/pm/functions/src/clickup/webhook.ts`, `agents/pm/functions/src/clickup/catchup.ts`, `agents/pm/functions/src/clickup/direct-release.ts`, `agents/pm/functions/src/firestore/completion-draft-claims.ts`
- **Settings:** draftTriggerStatuses, perBrandDraftTriggers, draftCatchUpEnabled, completionDraftRecoveryEnabled; Ticket statuses under Configure
- **Data:** `operationClaims`, `emailDrafts`
- **Depends on:** clickup, drafts
- **Limits:** `CATCHUP_RECENCY_DAYS` and `CATCHUP_CAP` in `clickup/sync.ts`; `UNLINKED_HORIZON_MS` in `firestore/completion-draft-claims.ts`.
- **Does not:** Draft for a ticket that didn't come from an email, or that PM closed because {{operator}} had already replied.
  - Draft again each time the same ticket returns to the same status.
  - Catch up on a ticket that has no closing date, such as one still in review, or one that closed before its list's meanings were last saved.
  - Draft at a status that has no meaning yet on a saved list. The page marks it New.
<!-- /spec -->

<!-- spec id=draft-outcomes aliases="pipeline|draft outcome|draft send rate|which drafts get used|training pairs|few shot|learning from edits|personas|recipient persona|communication style" -->
### What happens to drafts, and what PM learns
- **Does:** Checks Gmail every 30 minutes and records how each draft ended: sent as written, sent with edits, answered in {{operator}}'s own words, not sent, or replaced.
  - The Pipeline page shows each ticket's timeline on one row, with any meeting drafts from the same email thread. It also shows what is waiting, and how often drafts are used by client, list, brand, urgency and type.
  - A draft that was sent, edited or not, becomes an example for later drafts to the same brand.
  - PM keeps a short profile of each client contact: how formal they are, how fast they expect an answer, and patterns in their mail. {{operator}} can add notes under Configure.
- **Triggers:** The 30-minute sweep; sent mail; a finished draft or booking
- **Code:** `agents/pm/functions/src/gmail/draft-outcome-sweep.ts`, `agents/pm/functions/src/gmail/pipeline-view.ts`, `agents/pm/functions/src/hil/training.ts`, `agents/pm/functions/src/hil/retriever.ts`, `agents/pm/functions/src/personas/extractor.ts`
- **Surfaces:** pm.persona-extractor-v1
- **Settings:** pipelineSweepEnabled, pipelineStaleDays
- **Data:** `emailDrafts`, `hilTrainingPairs`, `personas`, a BigQuery copy of the examples
- **Depends on:** drafts, sent-reconciliation
- **Limits:** `EDITED_MAX` in `gmail/draft-outcome.ts`; `CACHE_TTL_DAYS` in `personas/extractor.ts`.
- **Does not:** Train or fine-tune a model. Examples and profiles are only added to the prompt.
  - Track replies that PM sent by itself.
  - Delete the Gmail draft when a ticket is marked "Not sending". It only stops tracking it.
  - Answer questions about these numbers in PM's chat. They are on the Pipeline page.
<!-- /spec -->

<!-- spec id=auto-send aliases="automatic replies|response mode|send timing|scheduled send|automated replies|does pm send email|send without asking" -->
### Sending replies automatically
- **Does:** By default nothing is sent. Replies wait in Gmail for {{operator}}.
  - Response Mode can be changed to automated for everyone, or only for the test brand. Receipts and completion replies are then queued and sent by a five-minute sweep.
  - Delays can imitate a person: a range for normal and urgent mail, business hours, nothing on days off.
  - Before sending, PM checks the thread. If someone at {{operator}}'s end has replied since, it doesn't send.
  - If Gmail doesn't confirm a send, PM looks in Sent, and asks {{operator}} to check if it still can't tell.
- **Code:** `agents/pm/functions/src/gmail/response-mode.ts`, `agents/pm/functions/src/gmail/scheduled-send.ts`, `agents/pm/functions/src/firestore/auto-send-queue.ts`, `agents/pm/functions/src/scheduling/response-timing.ts`
- **Settings:** responseMode, responseTimingEnabled and the other responseTiming settings
- **Data:** `pendingAutoSend`, `emailDrafts`
- **Depends on:** drafts, draft-triggers
- **Limits:** `AUTO_SEND_FRESHNESS_MS` in `firestore/auto-send-queue.ts`; `MAX_SEND_ATTEMPTS` in `gmail/scheduled-send.ts`.
- **Does not:** Ever send meeting offers, booking confirmations, move requests or meeting summaries by itself. Those are always drafts.
  - Offer a cancel button for one queued reply. Dismissing its card doesn't stop it. Switching Response Mode back to drafts holds everything still queued.
  - Send mail from chat.
<!-- /spec -->

<!-- spec id=scheduling aliases="meeting request|pending meetings|offer times|find a time|available slots|meeting scheduling|availability|date parser|scheduling preferences" -->
### Meeting requests and finding times
- **Does:** When a client email asks to meet, PM works out the dates, checks every calendar {{operator}} subscribes to and suggests times.
  - It sends a chat message with choices: draft an email offering the times, send an invite, or skip.
  - If nothing is free in the window, it says so and gives alternatives from the next two weeks.
  - It learns from past choices on earlier requests, and follows saved working days, working hours, blocked times, day preferences and per-client preferences.
  - Everything is in one time zone, the one {{operator}} is in, as Life works it out from the phone: the search, working hours, the times shown, and the booking. On a trip every time names its zone, in drafts too. Until Life says so, it is home's, `schedule.timezone` in the profile. Without that, PM uses New York time. The same goes for every date PM reads, says or counts by: emails, tickets, alerts, the digest's days and searches.
  - Working days are Monday to Friday until {{operator}} ticks others on the Scheduling page. "Next week" means the next of those weeks.
  - Requests also show on the dashboard, with a Book button for each time.
  - In chat, {{operator}} can ask for free times or for more options on a request.
  - Chat answers at once, and a worker then holds the times and writes the email. It says in chat when both are done, or what failed.
  - When a client answers an email that offered times, PM brings the answer to chat with the held times, ready for "invite 1". The request also returns to the dashboard with a Book button. PM doesn't judge what the answer means, and books nothing by himself.
  - Replying to the latest request's list with just a number ("2") offers that time. It holds the time and drafts the email, and books nothing. If the list is no longer current, the number is read as an ordinary message.
- **Code:** `agents/pm/functions/src/calendar/meeting.ts`, `agents/pm/functions/src/calendar/scheduling-producer.ts`, `agents/pm/functions/src/calendar/scorer.ts`, `agents/pm/functions/src/calendar/date-parser.ts`, `agents/pm/functions/src/calendar/reader.ts`, `agents/pm/functions/src/gchat/slot-reply.ts`, `agents/pm/functions/src/gchat/draft-worker.ts`
- **Surfaces:** pm.scheduling-v1, pm.date-parser-v1
- **Chat tools:** find_available_slots, refresh_meeting_slots, update_meeting_status, dismiss_meeting_request
- **Settings:** workdayStartHour, workdayEndHour, calendarDaysContext, calendarDaysSlotFinder; the Scheduling page; `schedule.timezone` and `schedule.workingDays` in the profile
- **Data:** `pendingMeetings`, `chatDrafts`, `schedulingLessons`, `userPreferences`
- **Depends on:** booking, calendar-holds, drafts
- **Limits:** `MEETING_TTL_DAYS` in `utils/constants.ts`.
- **Does not:** Send the offered times. It writes a Gmail draft.
  - See the client's calendar.
  - Check far-off days reliably in chat. Chat loads only calendarDaysContext days of events, 7 by default, so later days can look free when they aren't.
  - Offer days {{operator}} doesn't work, or count all-day events as busy.
  - Take the time zone from Google Calendar, or change it on the dashboard. Home's changes with a deploy.
  - Follow the Slot Step setting. Times always start on the half hour.
<!-- /spec -->

<!-- spec id=booking aliases="book meeting|calendar booking|calendar invite|create event|zoom|zoom link|google meet|meet link|meeting link|preview event" -->
### Booking meetings and meeting links
- **Does:** Books on {{operator}}'s primary Google Calendar and emails the invite to the guests.
  - From chat, PM always shows a preview first and books only after a yes in the same conversation ("yes please" and "sure, go ahead" count; a yes with anything else in it doesn't). A new message replaces the preview, and it expires after a few minutes.
  - PM can say something was booked only if a booking record backs it. Otherwise the reply is redone, or replaced with one saying nothing was booked.
  - It keeps the exact time {{operator}} names, even if something else is already there. It refuses a date that doesn't match the weekday given. Repeating events work.
  - Meeting links come from one service, Zoom or Google Meet, set in the profile and changed by a deploy. Events with guests get a link, or {{operator}}'s personal room if asked.
  - A booking finishes on the service it started with, even after a switch.
  - For a client's request, PM also drafts a confirmation email.
- **Code:** `agents/pm/functions/src/calendar/booking-consent.ts`, `agents/pm/functions/src/calendar/booking-claims.ts`, `agents/pm/functions/src/calendar/booking-operations.ts`, `agents/pm/functions/src/conference/services.ts`, `agents/pm/functions/src/conference/google-meet.ts`, `agents/pm/functions/src/zoom/client.ts`
- **Chat tools:** preview_calendar_event
- **Messages:** sends BOOKING_CONFIRMED to Life for bookings Life asked for
- **Settings:** zoomPersonalRoomUrl (used for either service), bookingRecoveryEnabled; `meetings.provider` and `meetings.finishing` in the profile
- **Data:** `bookingPreviews`, `calendarBookings`
- **Depends on:** scheduling, drafts, exchange
- **Limits:** `PREVIEW_TTL_MS` in `calendar/booking-consent.ts`.
- **Does not:** Make Teams, Webex or any other links, or let {{operator}} choose the service per meeting.
  - Point out in the preview that the time is already taken.
  - Move, edit or cancel an event, or add a guest later. It can only draft a request to move one.
  - Add a link to a meeting booked through Life.
  - Retry an unfinished booking later unless bookingRecoveryEnabled is on. It is off by default.
<!-- /spec -->

<!-- spec id=calendar-holds aliases="holds|hold a time|tentative hold|release holds|calendar conflicts|conflicts|double booked|conflict digest|silence conflicts|proactive engine" -->
### Tentative holds and conflict warnings
- **Does:** From chat, PM can place tentative "HOLD" events for a pending meeting request, which also drafts an email offering those times. It can release holds for one meeting, for today, or all.
  - Booking the request releases its holds. A hold is also removed when a real event overlaps it or after it has passed. That check runs every six hours.
  - Conflict warnings, once turned on, send one chat message a day about overlapping meetings ahead. PM looks more often on working days. {{operator}} can silence one pair, or everything in the next two weeks.
- **Code:** `agents/pm/functions/src/calendar/holds.ts`, `agents/pm/functions/src/proactive/engine.ts`, `agents/pm/functions/src/proactive/modules/calendar-conflicts.ts`, `agents/pm/functions/src/calendar/conflict-suppression.ts`
- **Chat tools:** place_scheduling_hold, release_scheduling_holds, suppress_calendar_conflict, silence_all_calendar_conflicts
- **Settings:** proactiveEngineEnabled, proactiveCalendarConflictsEnabled, proactiveConflictLookaheadDays
- **Depends on:** scheduling, booking
- **Does not:** Warn about conflicts by default. proactiveEngineEnabled is off, and it isn't on the dashboard's settings page.
  - Release holds when a request is declined or dismissed. Ask for them to be released.
  - Undo a silenced conflict. No chat tool or page does that.
  - Move a meeting to fix a conflict.
<!-- /spec -->

<!-- spec id=chat aliases="pm chat|google chat|gchat|ask rupert at work|dashboard chat|chat tools|search gmail|find email|email search|contacts|look up contact|senders" -->
### Chatting with PM
- **Does:** {{operator}} can talk to PM in Google Chat or in the Ask Rupert drawer on PM's dashboard. Both have the same tools, and in both it calls itself Rupert.
  - It starts each answer knowing the open items on the Attention page, who wrote the flagged words, to whom and when, every email {{operator}} has sent since, what was closed in the last three days, recent email decisions, open alerts, tickets, pending meetings, times already offered and the coming days on the calendar.
  - In Google Chat it remembers its own recent messages, such as an alert and the reason something failed: the last five, from the past day, shortened if long.
  - It can close an Attention item, or bring one back, when {{operator}} says so.
  - It can search Gmail and read messages, with who each went to and its thread, and count or list every email decision it has made, by client, action, date or list.
  - It can look up people in the sender list and known contacts. It searches Google Contacts only when nobody is found there.
  - It can work with tickets, meetings, holds, reminders and transcripts.
- **Code:** `agents/pm/functions/src/gchat/bot.ts`, `agents/pm/functions/src/gchat/access.ts`, `agents/pm/functions/src/classifier/query.ts`, `agents/pm/functions/src/contacts/lookup.ts`
- **Surfaces:** pm.gchat-chat-v1, pm.dashboard-chat-v1
- **Chat tools:** search_gmail, get_gmail_message, query_classifications, lookup_sender, update_attention_item
- **Settings:** chatModel, claudeMaxChatTurns, chatHistoryLimit, classificationsLimit, alertsLimit, tasksLimit; five `GCHAT_` deploy values for Google Chat
- **Data:** `chatHistory`
- **Depends on:** clickup, scheduling, booking, calendar-holds, reminders, transcripts, python-through-life
- **Does not:** Answer anyone but {{operator}}, or in a chat space that isn't on the approved list.
  - Send, label, archive or delete mail, or write a general email.
  - Change settings, senders or contacts, or see the Pipeline and quality pages.
  - Query client data. Ask Life for that.
  - Know in the dashboard chat what PM posted in Google Chat, or remember reminder cards. Those are sent another way.
  - Look anything up on the web, or know Life's personal data.
<!-- /spec -->

<!-- spec id=reminders aliases="reminder|set reminder|remind me at work|snooze alert|unresponded emails|unanswered alerts|alert reminder" -->
### Work reminders
- **Does:** {{operator}} can set a reminder in chat, or snooze an alert on the dashboard to a later time. When it's due, a card appears in Google Chat.
- **Code:** `agents/pm/functions/src/index.ts`, `agents/pm/functions/src/gchat/notify.ts`
- **Chat tools:** set_reminder
- **Data:** `reminders`, `alerts`
- **Depends on:** chat, dashboard
- **Does not:** Push to the phone. These are PM's own reminders, separate from Life's.
  - Repeat a reminder, or list or cancel one from chat. Dismiss it on the dashboard.
  - Post anything without a Google Chat webhook address. A due reminder is then marked as sent and nobody sees it.
  - List alerts nobody has answered. Those stay on the dashboard until they are resolved, and the Attention feed finds requests and promises that were missed (see `work-day`).
<!-- /spec -->

<!-- spec id=sms aliases="text messages|texts|sms sender|text to ticket" -->
### Text messages
- **Does:** Handles texts forwarded to PM by a phone automation, from senders listed under Configure.
  - A clear task becomes a ClickUp ticket, and PM says so in chat.
  - A request for a meeting link sends {{operator}} a chat message with their personal room link, ready to pass on.
  - A request to meet is passed to {{operator}} in chat.
  - Everything else is ignored. A low-confidence task is described in chat and not filed. If a text can't be read, the chat message gives the reason.
- **Triggers:** A signed web request from the phone automation
- **Code:** `agents/pm/functions/src/sms/webhook.ts`, `agents/pm/functions/src/sms/classifier.ts`
- **Surfaces:** pm.sms-classifier-v1
- **Settings:** smsBatchWindowMinutes, smsConfidenceThreshold; the lists and rules in the profile
- **Data:** `smsSenders`, `smsBatches`
- **Depends on:** chat, clickup
- **Does not:** Reply to a text or read the phone. The forwarding has to be set up separately.
  - File a ticket on "confirm sms", though its message says to reply that. Nothing handles those words; {{operator}} can ask for the ticket in chat.
  - Read a run of texts together. It decides on the first one, so another arriving while it decides can be missed.
<!-- /spec -->

<!-- spec id=transcripts aliases="transcript|call transcript|pull tickets|ticket run|transcript to clickup|upload transcript|turn a meeting into tickets" -->
### Turning transcripts into tickets
- **Does:** Reads a whole call transcript and lists the features, bugs, actions and questions raised, each with a suggested list, priority, speaker and confidence.
  - Start from chat with "pull tickets from" and the meeting, which uses the Wispr recording, or upload or paste text on the Transcripts page.
  - With no meeting named, PM takes the newest recording. With a name, it takes the one whose title fits best, allowing for typos. A title with another number than the one asked for (Group 2 for Group 3) is never taken: PM lists it and asks.
  - When no meeting is clearly the one, it starts nothing and asks {{operator}} to pick from a list. For "the last" of several, it takes the newest.
  - A chat run works in the background, then posts a link to the review.
  - {{operator}} picks and edits items, adds files and pushes them. Weaker finds are shown separately.
  - Before pushing, PM checks the list for an open ticket with the same title.
- **Code:** `agents/pm/functions/src/transcript/processor.ts`, `agents/pm/functions/src/transcript/push.ts`, `agents/pm/functions/src/transcript/analysis-session.ts`, `agents/pm/functions/src/meetings/runs.ts`, `agents/pm/functions/src/meetings/title-match.ts`, `agents/pm/functions/src/wispr/meetings.ts`
- **Surfaces:** pm.transcript-extractor-v1, pm.transcript-reflection-v1
- **Chat tools:** transcript_to_clickup
- **Settings:** transcriptConfidenceThresholds, transcriptReflectionEnabled (off by default)
- **Data:** `transcriptAnalyses`, `transcriptPushOperations`, `transcriptPushLog`
- **Depends on:** meetings, clickup, lens-calls
- **Limits:** `REVIEW_TTL_MS` in `transcript/analysis-session.ts`; `MAX_ITEMS`, `MAX_ATTACHMENT_BYTES` and `MAX_REQUEST_BYTES` in `transcript/push.ts`.
- **Does not:** Create any ticket until {{operator}} pushes it from the Transcripts page. Chat can't push.
  - Read audio, video or PDFs. Uploads are .md, .txt or .docx.
  - Add to an existing ticket. It creates new ones or reports a duplicate.
  - Read recordings or transcripts from Zoom or Google Meet.
<!-- /spec -->

<!-- spec id=meetings aliases="wispr|wispr flow|meeting summary|meeting recording|meeting notes|meeting triage|not recorded|meeting checks|calendar watch" -->
### After a meeting: Wispr recordings
- **Does:** After a calendar meeting with other people ends, PM looks for its Wispr Flow recording, a few times over the next hours.
  - When the summary is ready, it puts one unsent Gmail draft with the notes to the attendees.
  - A model reads the summary and says in chat if it holds work for a ClickUp list. {{operator}} then decides whether to pull tickets.
  - If there is no recording, summary or transcript, PM says so in chat.
  - It works for a meeting on Zoom, Google Meet or anything else, as long as it was on the calendar and Wispr recorded it.
- **Triggers:** A change on the primary calendar, then checks at the set delays after the meeting ends; a daily run that queues meetings once they are within 28 days
- **Code:** `agents/pm/functions/src/meetings/check.ts`, `agents/pm/functions/src/meetings/calendar-watch.ts`, `agents/pm/functions/src/meetings/summary-draft.ts`, `agents/pm/functions/src/meetings/triage.ts`, `agents/pm/functions/src/wispr/auth.ts`
- **Surfaces:** pm.meeting-triage-v1
- **Settings:** meetingChecksEnabled, meetingSummaryDraftsEnabled, meetingTriageEnabled, meetingCheckDelaysMinutes
- **Data:** `meetingChecks`, `meetingWatch`, `wisprConnection`
- **Depends on:** transcripts, health
- **Does not:** Work until Wispr is connected and the watch is started under Configure, Meetings (Wispr Flow).
  - Record or join meetings, or change anything in Wispr.
  - Send the notes, or start a ticket run by itself.
  - Check meetings with no other guests, all-day events or ones {{operator}} declined.
  - Say in chat that Wispr has signed out. That shows in PM's health.
<!-- /spec -->

<!-- spec id=client-data aliases="client data|client reports|client numbers|client sales|bigquery|pm analytics|client database|data questions" -->
### Client data for Life
- **Does:** Lets Life answer questions about client data. Life asks PM through the Exchange, and PM reads BigQuery and returns the rows.
  - Life can first ask for the catalog: the tables, their fields, and the first and last day of daily tables.
  - Then Life sends SQL. PM runs it as a separate read-only account and returns every row, with no row limit.
  - `PM_QUERY_POLICY` says what may be read: named tables, a family of daily tables, a dataset, or everything that account can see.
  - If a query is refused, Life gets the reason and can correct it.
- **Triggers:** BIGQUERY_QUERY from Life
- **Code:** `agents/pm/functions/src/pm/receiver.ts`, `agents/pm/functions/src/pm/analytics.ts`, `agents/pm/functions/src/pm/reader.ts`, `agents/pm/functions/src/pm/scope.ts`
- **Messages:** BIGQUERY_QUERY
- **Settings:** `PM_EXCHANGE_INVOKER` and `PM_QUERY_POLICY`, set at deploy
- **Depends on:** exchange, life:life, exchange:exchange
- **Limits:** `waitMs` in `pm/reader.ts`; `maximumBytesBilled` in the policy, if set.
- **Does not:** Run until it is set up. It is off by default, and Life has its own switch too.
  - Work in PM's own chat or dashboard. Ask Life.
  - Use a model, write to the client's data, or keep or log the question or the rows.
  - Accept a question from any agent but Life.
  - Allow more than one plain SELECT when the policy is a list of tables. Multi-step queries need "all".
<!-- /spec -->

<!-- spec id=python-through-life aliases="python|run python|pm python|run a script|analysis script" -->
### Running Python through Life
- **Does:** In PM's chat, {{operator}} can ask for one of Life's approved Python scripts to be run. PM sends the script's id and inputs to Life through the Exchange. Life runs it and returns only the fields it allows for PM.
- **Code:** `agents/pm/functions/src/exchange/python.ts`, `agents/pm/functions/src/pm/compute.ts`, `agents/pm/functions/src/gchat/bot.ts`
- **Chat tools:** request_life_python
- **Messages:** PYTHON_REQUEST
- **Settings:** `PM_PYTHON_EXCHANGE_URL`, set at deploy only when Life has approved a script for PM; without it the tool isn't offered
- **Depends on:** chat, exchange, life:life
- **Does not:** Write, change or propose a script, or run one that Life hasn't approved for PM.
  - List the scripts. {{operator}} has to know the id.
  - Say why a run failed. PM only reports that Life didn't return an approved result.
  - Run Python in PM.
<!-- /spec -->

<!-- spec id=exchange aliases="pm and life|messages to life|life requests|swarm exchange|what does pm tell life|pm messages" -->
### How PM and Life talk
- **Does:** All messages go through the Exchange, and PM accepts requests only from Life.
  - Life can ask about tickets and open work alerts, find a time, book it, create a ticket, and tell PM that a Voice Guide changed.
  - PM sends its status every 15 minutes, a summary of the work week three times each weekday, system alerts, and answers to Life's requests.
  - PM's Exchange key replaces itself on a schedule.
  - An empty `deployment.exchangeUrl` means there is no Exchange. Then none of this runs and no Exchange key is needed.
- **Code:** `agents/pm/functions/src/exchange/url.ts`, `agents/pm/functions/src/swarm/webhook.ts`, `agents/pm/functions/src/swarm/se-commands.ts`, `agents/pm/functions/src/swarm/scheduler.ts`, `agents/pm/functions/src/exchange/emitter.ts`, `agents/pm/functions/src/exchange/key-rotation.ts`
- **Messages:** receives CLICKUP_QUERY, WORK_ALERTS_QUERY, SCHEDULING_REQUEST, BOOKING_CONFIRM, TICKET_CREATE, VOICE_UPDATED, BIGQUERY_QUERY; sends AGENT_STATUS_SUMMARY, WORK_WEEK_UPDATE, OPERATOR_ALERT, SCHEDULING_OPTIONS, CLARIFICATION_NEEDED, BOOKING_CONFIRMED, TICKET_CREATED, PYTHON_REQUEST
- **Data:** `swarm`
- **Depends on:** client-data, python-through-life, health, life:life, exchange:exchange
- **Does not:** Let Life read or send email, see drafts, or change PM's settings.
  - Check for clashes when Life asks for an exact time. It offers that time as given.
  - Search dates well ahead reliably for Life. It loads only as many days from today as the window is long, plus two, so later days can look free.
  - Resend a status message that couldn't be delivered. It is stored and nothing clears it.
<!-- /spec -->

<!-- spec id=health aliases="pm health|heartbeat|status summary|is pm working|system alerts|operator alerts|pm down" -->
### PM's health and alerts
- **Does:** Every 15 minutes PM checks its connections and reports them to Life as green, yellow or red.
  - It checks Gmail, the Google sign-in, ClickUp and its webhook, the model route, the Exchange, Wispr, the calendar watch, the meeting-link service, its keys, the work-day report and its scheduled jobs.
  - Something red on consecutive checks sends an alert, and another when it recovers. Repeats are spaced out. Life does this for the scheduled jobs.
  - System alerts go through the Exchange to Life, who delivers them.
  - Without an Exchange PM posts them in Google Chat himself, for his scheduled jobs too. He sends no report and has no row for the Exchange.
- **Code:** `agents/pm/functions/src/platform/health.ts`, `agents/pm/functions/src/platform/jobs.ts`, `agents/pm/functions/src/platform/alarm.ts`, `agents/pm/functions/src/gchat/notify.ts`, `agents/pm/functions/src/index.ts`
- **Messages:** AGENT_STATUS_SUMMARY, OPERATOR_ALERT
- **Data:** `systemHealth`, `systemAlerts`, `scheduledJobs`
- **Depends on:** exchange, life:swarm-health
- **Limits:** `REQUIRED_CONSECUTIVE_RED` and `HEALTH_ALERT_THROTTLE_MS` in `platform/alarm.ts`.
- **Does not:** Show health on PM's own dashboard. Look in Life.
  - Reach {{operator}} if the Exchange is down. The alert is only logged. Google Chat is used only where there is no Exchange at all.
  - Notice that email decisions or drafts have stopped. Those two rows are always green and only show the last time.
  - Report real numbers for pending items, quality failures or budget. Those counts are always zero.
<!-- /spec -->

<!-- spec id=work-day aliases="work day analytics|meeting load|how busy was work|attention feed|attention|dropped balls|important meetings|big emails|buried requests" -->
### The work-day report and the Attention feed
- **Does:** Two reports PM includes in its status to Life.
  - The work-day report covers yesterday and today: meeting hours, longest run of meetings and largest gap between 7 am and 6 pm where {{operator}} is, and yesterday's alerts, tickets, updates, and mail left in the inbox or sent. Each load figure is rated against recent working days.
  - The Attention feed, once turned on, has a model look for important meetings ahead, big emails, and client threads where a request or promise has no ticket. Findings appear on the Attention page, where {{operator}} can confirm, dismiss or promote them.
  - An item clears by itself when {{operator}} sends an email that settles it, to anyone and in any thread, attachments counted. A model decides, giving its reason first; when it can't tell, the item stays, with the reason kept on it. A new item is first checked the same way against what was already sent in its thread or to that client, so one that was already answered closes at once. The Digest page shows what was cleared and why.
  - Also by itself: a meeting that has passed, and a thread that gets a ticket. If the client writes again about something open, the item comes back. One {{operator}} closed stays closed.
- **Triggers:** Each runs every 30 minutes. Clearing runs when an email is sent.
- **Code:** `agents/pm/functions/src/swarm/work-day.ts`, `agents/pm/functions/src/attention/registry.ts`, `agents/pm/functions/src/attention/detectors/importance.ts`, `agents/pm/functions/src/attention/detectors/followthrough.ts`, `agents/pm/functions/src/attention/settle.ts`
- **Surfaces:** pm.attention-importance-v1, pm.attention-followthrough-v1, pm.attention-settle-v1
- **Settings:** attentionScanEnabled, attentionLookaheadDays, attentionWindowDays, attentionGraceHours, attentionCandidateCap
- **Depends on:** health, exchange, email-pipeline
- **Limits:** `BASELINE_WEEKDAYS` and `MIN_BASELINE_DAYS` in `swarm/work-day.ts`.
- **Does not:** Run the Attention feed by default, and its settings aren't on the dashboard's settings page.
  - Create a ticket when a finding is promoted. Promoting only marks it.
  - Count hours worked. It sees meetings and mail, not time at the desk.
  - Spot a dropped request that already has a ticket, even a neglected one.
  - Clear an item because of a call, a chat or a message outside Gmail. {{operator}} says so in chat, or presses a button.
<!-- /spec -->

<!-- spec id=quality aliases="quality failures|quality scans|quality signals|missed tickets|daily digest|auto actions|digest page|what did pm do today" -->
### PM checking its own work
- **Does:** The Digest page lists the changes PM made to tickets and drafts because of {{operator}}'s own replies, and the Attention items those cleared, day by day, with a button to mark them reviewed. A day is the local one.
  - Below it are quality signals: heavily edited drafts, alerts that should have been tickets, and doubtful tickets {{operator}} closed soon after.
  - Two of these come from daily scans. The other two are recorded as {{operator}} replies.
  - {{operator}} can filter and dismiss them.
- **Code:** `agents/pm/functions/src/quality/detectors.ts`, `agents/pm/functions/src/gmail/sent-router.ts`, `agents/pm/functions/src/firestore/db.ts`
- **Surfaces:** pm.quality-scan-v1
- **Data:** `qualityFailures`, `dailyDigests`
- **Depends on:** sent-reconciliation, draft-outcomes, dashboard
- **Limits:** `FN_LOOKBACK_DAYS` in `quality/detectors.ts`.
- **Does not:** Fix what it finds, or alert {{operator}} about it.
  - List every ticket PM created. Those are in the activity list on the Dashboard page.
  - Nag about an unreviewed digest. The code for that warning is never called.
<!-- /spec -->

<!-- spec id=dashboard aliases="pm dashboard|work dashboard|pm settings|configure page|settings|operations page|pipeline page|operator access|who can sign in" -->
### PM's dashboard and settings
- **Does:** A separate web page from Life's, open to the Google accounts in the profile's operator list.
  - Pages: Dashboard (actions, alerts, meeting requests, reminders, drafts, activity), Pipeline, Operations (each model decision with its prompt), Transcripts, Digest, Attention and Configure, plus the Ask Rupert chat.
  - Configure holds senders, brands, ClickUp lists, what each list's statuses mean, text senders, contacts, scheduling preferences with the working days, personas, the Wispr connection and most settings.
  - A setting with a wrong type or out of range is refused.
- **Code:** `agents/pm/hosting/index.html`, `agents/pm/hosting/app.js`, `agents/pm/hosting/modules/config.js`, `agents/pm/hosting/modules/statuses.js`, `agents/pm/functions/src/firestore/config.ts`, `agents/pm/functions/src/firestore/config-validation.ts`, `agents/pm/functions/src/platform/operator-auth.ts`
- **Settings:** stored in `settings/appConfig`; starting values come from the profile and `DEFAULT_CONFIG` in `firestore/config.ts`
- **Depends on:** chat, reminders, quality, draft-outcomes, work-day
- **Does not:** Show every setting. The Attention feed, conflict warnings, emergency monitoring, tone, personal room link and second-pass checks have no field there.
  - Act on every field. Slot Step and Unresponded Alert Hours are saved but nothing reads them.
  - Change settings from chat, PM's or Life's.
  - Change home's time zone. That is in the profile.
  - Hold a list of ignored calendars. That is read from the database, and no page edits it.
<!-- /spec -->
