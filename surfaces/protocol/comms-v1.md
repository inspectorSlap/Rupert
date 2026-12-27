# The family's messages on a tablet (`comms-v1`)

2026-12-13. A tablet shows threads and sends into them; the messages service on the Pi (`comms/`) holds
them and whatever carries them. **Which service that is (Telegram, later e-mail or another) is never on
the wire**, so a new one changes neither this contract nor a tablet. Schema: `protocol/schemas/comms-v1.json`.

## Negotiation

`comms-v1` in the tablet's `actions`, after `tv-titles-v1`; it needs no other capability. A gateway
without the messages service refuses it, so the gateway goes first: `--comms CLIENT`, or in a room file
`"comms": {"client": "robin"}`. The client's name decides who the tablet speaks as and which threads it has
(`/etc/rupert-comms/comms.json`).

## What the gateway says

| Frame | When |
|---|---|
| `comms` | first after the capabilities, then at every change: `online`, `me`, `quiet`, `threads` |
| `comms_messages` | the answer to `comms_page`: at most 12, oldest first; `more` when there are older ones |
| `comms_message` | one message, new or changed (the same `id`) |
| `comms_refused` | a message under this `id` was not taken: it is only on the tablet |
| `comms_media` | a recording (Ogg Opus, mono) or picture (JPEG) in pieces of 45,000 bytes; no parts: there is none |

A thread: `id`, `title`, `people`, `unseen`, and **`can`: what may be sent into it**. A screen offers only
that. A thread by e-mail would say text and photo; nothing else changes.

A message: `id`, `thread`, `from`, `at` (seconds since 1970), `kind` (`text`, `voice`, `photo`, or `other`
with the word for what it was in `text`), `state`, `text`, `seconds`, `reason`, `seen`, `seq` (its order).
A kind the gateway knows and this contract does not is sent as `other`.

| `state` | Meaning |
|---|---|
| `sending` | taken by the Pi, on its way |
| `sent` | the carrier has it. Not that anyone read it: that is not known and never shown |
| `failed` | `offline`: it did not go; `refused`: the carrier said no; `unconfirmed`: it may have gone |
| `received` | from someone else; `seen` once read or heard here |

## What the tablet asks

| Frame | |
|---|---|
| `comms_page` | the newest of a thread, or those before a `seq` |
| `comms_send` | a new message under an id the tablet makes; `text`, or `bytes` of what follows |
| `comms_part` | those bytes: in order from 0, 45,000 each but the last. A recording is 16 kHz 16-bit mono PCM, one minute at most; a picture is a JPEG |
| `comms_again` | try again: a failed message, by a person's tap |
| `comms_seen` | read, heard or looked at |
| `comms_media_get` | `full` or `thumb` |

A `comms_send` is settled by a `comms_message` or a `comms_refused` with its id. The same id sent again is the
same message: it is answered as it stands, never sent twice. A new `comms_send` while another one's parts
were still coming gives that one up. Parts out of order or of the wrong size end the session, as any
frame outside its contract does.

## Not here

Calls: live sound and picture are another contract beside this one. Reading receipts, editing and
deleting for others: no. Adding people: only in the Pi's configuration.
