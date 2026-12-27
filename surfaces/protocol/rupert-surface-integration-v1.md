# Rupert Surface integration v1

> **Retired 2026-12-14.** Nothing sends this feed any more. The gateway still understands it; it's kept as the record of how it worked.

This is a domain-data contract, independent of PWA layout and the tablet UI schema. Producer: RupertLife `getRupertSurfaceStatusV1`, HTTP GET only, authenticated using its separate read credential. Requests do not write data or invoke models. Base URL and token remain private gateway configuration.

The JSON object has `version: 1`, `generatedAt` (ISO timestamp), `lastBrainTickAt` (timestamp or null), `feed` and `notifications`. Feed entries contain `id`, `title`, `body`, `createdAt`; notifications contain `id`, `channel`, `body`, `deliveredAt`. Times are ISO strings or null where data is absent. Item/text bounds are published by RupertLife's `RUPERT_SURFACE_*_LIMIT` constants: five feed entries, ten notifications, title 160 code points, body 1024, identifier 1500, channel 64. The gateway caps the HTTP response at 256 KiB and projects only three feed entries and three notifications into bounded text controls.

Unknown additive fields are ignored. Unknown versions, invalid types, oversized lists/text and malformed timestamps are rejected. Breaking changes require another endpoint version; neither client implicitly follows the PWA or phone bridge's shapes.

The gateway's `contract: rupert-surface-v1` mode allows only this endpoint. The legacy two-GET adapter is a temporary migration mode, not this contract. The upstream token never reaches the tablet. Durable cache records bind to the upstream base, credential and contract via a fingerprint, and contain only the rendered read-only interface and original fetch timestamp. On restart, cached content is always marked STALE until a successful live fetch.
