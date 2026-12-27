# Development transport v1

This is a standalone TLS/TCP development transport to a **mock Rupert adapter**. It has no production Rupert integration or real room-device side effects. JSON objects are delimited by newlines; TLS 1.2 or later is required. This first native-client path uses Qt Network and Python's standard library, avoiding an additional WebSocket dependency. A future WebSocket adapter can preserve the bounded message semantics; no production wire compatibility is promised yet.

## Connection and identity

The client verifies a configured CA, certificate validity and server name. There is no insecure override. After TLS completes, it sends `{"v":1,"type":"hello","device_id":"...","token":"..."}`. Credentials are read from an owner-only file, never CLI token arguments. The gateway validates a provisioned per-device token with constant-time comparison and permits only one active session per identity. Invalid authentication receives no snapshot. Private server keys remain on the gateway host.

### Connection budget

Connections that have not authenticated cannot fill the gateway or keep an enrolled tablet out:

- A connection has 5 seconds for its TLS handshake (asyncio, as before) and then **3 seconds**
  (`server.AUTH_DEADLINE`, was 5) to send a valid `hello`; otherwise it is closed. A tablet sends
  its hello the moment TLS is up.
- At most **4** connections wait for their hello at once (`server.PENDING_MOST`), counted apart
  from authenticated sessions. A fifth closes, at once, the oldest waiting connection of the
  address holding the most waiting connections: one address can never hold the budget, and many
  idle connections never push out a tablet's connection from another address. Each such close is
  logged `{"event":"unauthenticated_closed","reason":"pending_limit"}` (content-free).
- At most **8** authenticated sessions (`server.SESSIONS_MOST`), and one per tablet identity. Before,
  one limit of 8 counted connections before authentication, so 8 idle TLS connections locked every
  tablet out.

Not changed: a second session for an identity that already has one is still refused (the first
session wins), so a stolen token used first still keeps the real tablet out until that session
ends (a newest-wins rule would be a separate decision). A flood of TCP
connections that never finish TLS is bounded only by the 5-second handshake timeout and the Pi
firewall's address rules.

This is manual development provisioning, not the charter's enrollment system. Development certificates are short-lived; token rotation/revocation currently means replacing/removing the configured credential and restarting the gateway. Token expiry, remote enrollment, policy distribution and production secret storage remain open. Certificate checks depend on a valid system clock; the tablet's offline RTC limitation remains relevant.

## Frames and messages

Maximum frame size is 65,536 bytes including newline. Authentication deadline is five seconds. Client input/output buffers and pending events are bounded; the gateway allows eight active application connections and 64 messages/second/session. These limits are development safeguards, not internet-facing denial-of-service qualification.

| Type | Direction | Fields beyond `v`, `type` | Meaning |
| --- | --- | --- | --- |
| hello | tablet → gateway | device_id, token | Authentication inside verified TLS |
| snapshot | gateway → tablet | interface | Fully validated version-1 interface (title 1–80 and labels 1–160 UTF-16 units, counted the same way on both sides); saved before use |
| interaction | tablet → gateway | event_id, control, value | UUID-correlated user action |
| ack | gateway → tablet | event_id, outcome=`received`, execution=`mock-only` | Gateway receipt and mock handling, **not successful real action execution** |
| ping / pong | bidirectional | none | Connection liveness |

Only existing controls and type-correct values are accepted. No shell commands, code, arbitrary files, camera or microphone operations are exposed. Local partial-patch support remains in the runtime; network patch delivery and standardized cross-language revision tokens are deferred.

## Offline and uncertain results

Reconnect uses exponential delay from about 1 to 30 seconds plus jitter. The cached interface remains visible while offline. Local offline actions are explicitly **not queued or replayed**. At most 32 events await receipt. A five-second receipt timeout or disconnect makes unconfirmed delivery unknown; the client never assumes such actions failed or succeeded and never automatically resends them.

Each connection starts with a fresh authoritative gateway snapshot. Offline local edits can therefore be replaced on reconnect. The development gateway stores per-device mock state and the latest 1,024 event IDs in memory. Exact duplicates return the same receipt without repeating mock handling; conflicting reuse closes the connection. State and deduplication are lost on gateway process restart. This is deliberately not an exactly-once or durable guarantee. Real consequential actions require durable idempotency and explicit execution results before integration.

The gateway applies no real external effects. A new server process starts from its configured demonstration interface. A restart must not cause old client actions to run again.

## Configuration and tests

Client owner-only JSON file: `host`, `port`, `server_name`, `ca_file`, `device_id`, `token`. The token is 32 random bytes encoded as unpadded URL-safe Base64 (43 characters). Never commit actual configurations, tokens, certificates/private keys or logs containing private identifiers. The application starts with `--transport-config /private/path/client.json` plus an initial local interface/cache. This option cannot be combined with in-process mock acknowledgement mode.

Gateway owner-only credential file maps device IDs to unique tokens. Start `python3 gateway/server.py --credentials /private/devices.json --interface runtime/examples/room.json --cert /private/server.pem --key /private/server.key`; the listener defaults to loopback. Bind an explicitly chosen development interface only when required. The tablet test binds only the Mac's USB network interface, not all interfaces.

Build with Qt Network in addition to the existing runtime dependencies. With Python 3.11+ and OpenSSL available, run:

```sh
cd gateway
RUPERT_PROBE=/absolute/path/to/transport-probe python3 -m unittest -v test_transport
```

Tests generate temporary private credentials/certificates. They cover valid receipt, bad token, hostname mismatch, untrusted CA, duplicates/conflicts, unknown controls, server listener restart with an offline action and no replay, and oversized input. Server process restart is a separate target check. The local model regression suite remains required.

References: [Qt QSslSocket](https://doc.qt.io/qt-6/qsslsocket.html), [Python asyncio streams](https://docs.python.org/3/library/asyncio-stream.html).

The expanded suite also checks a lost receipt becomes unknown without automatic replay, malformed receipts never report success, invalid snapshots are rejected, and a second session cannot displace an existing authenticated session; `ConnectionTests` and `ConnectionBudgetTests` cover the connection budget above. These 12 integration tests supplement the model regression suite.

## Capability and health messages

After authentication and successful snapshot validation the client advertises `capabilities`: runtime `rupert-surface/0.1-dev`, schema versions `[1]`, supported controls drawn from `text`, `button`, `toggle`, `slider`, and an empty `actions` array. These are descriptive claims, not grants of authority. The gateway rejects duplicate/unknown control names and any nonempty action list; the protocol still has no remote shell, camera or microphone operation.

A `health` message follows immediately and approximately every ten seconds. It contains integer `runtime_uptime_s` (monotonic application uptime), `pending_events` (0–32), `mem_available_kib` and `battery_percent` (0–100). Memory and battery are null when unavailable, never fabricated zeroes. Memory reads a bounded `/proc/meminfo`; battery reads the first Battery-type power supply with valid capacity among at most 16 entries. These are point-in-time OS readings, not battery health or idle-memory certification.

The gateway validates fields and ranges and retains only each provisioned device's latest sample plus its monotonic receive time. Retained samples can be stale after disconnect: consumers must also inspect the active-session state and sample age. Health and capabilities are volatile on server restart. The expanded 14-test suite includes accepted advertisements/health, rejected out-of-range battery values, and rejection of attempted privileged capability claims.

## Rupert Surface integration adapter

The optional gateway `--rupertlife-config` reads an owner-only JSON file containing `base_url`, `token` and `contract`. Select `rupert-surface-v1` for the dedicated `getRupertSurfaceStatusV1` GET endpoint and scoped read credential. See [Rupert Surface integration v1](rupert-surface-integration-v1.md). The temporary default `bridge-read-v0` permits only the two historical bridge GET endpoints while migration is pending. Credentials stay on the gateway. Neither mode follows redirects or has a write path.

The existing `getBrainInsights` name is historical: its implementation reads the unified feed and brain-tick heartbeat. The adapter preserves that source contract; it does not write feed entries, acknowledge notifications as read, generate messages, or change RupertLife's `deliver()` path. HTTPS responses are bounded to 256 KiB each and ten seconds per request. The gateway polls every 60 seconds after each attempt and logs only success/failure, never personal notification content.

Projection uses plain-text controls only: source freshness, fetch/heartbeat/feed times, the latest three feed entries and latest three notification records. Labels are clipped to the runtime's 160 UTF-16-unit limit with an ellipsis. Counts state when fewer items are shown. Failed polls retain the last successfully fetched content with an explicit STALE label and the old fetch timestamp; before any successful fetch the UI says unavailable. This is not a durable notification archive or per-user read-state implementation.

Authenticated full snapshots can now update an already-connected runtime. Pending interactions prevent a replacement; the client reconnects instead of silently losing uncertain actions. The RupertLife projection has no interactive controls or device-action capabilities. Source configuration and cached personal content must remain private and outside Git.

The optional `--rupertlife-cache` atomically persists only the bounded display and original fetch time, capped at 64 KiB. The installer provisions a private systemd state directory. Cache scope binds the credential, endpoint and contract; restored content is explicitly STALE until a live fetch succeeds. Unsafe or invalid cache files are rejected without logging their contents. This durable display cache does not make action receipts or mock state durable.

## Optional real-light extension

The default mock/read-only behavior above is unchanged. The explicit negotiated `light-state-v1` extension now adds separate live light state, pending receipt and state-confirmed/unknown execution results for two configured lights. See [light actions](light-actions-v1.md); the mock-only and memory-only deduplication limitations above do not describe that extension's private durable action ledger.
