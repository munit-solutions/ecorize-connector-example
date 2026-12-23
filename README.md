# ecorize connector protocol

[Deutsche Version](README.de.md)

A connector reads measurement data from a source system in your network (meter database, BMS, PLC, API) and pushes it to ecorize over outbound HTTPS. No inbound ports or VPN are required.

The protocol consists of five HTTPS/JSON endpoints, so you can implement a connector in any language or runtime. This repository documents the protocol and includes a dependency-free [TypeScript example connector](#example-connector).

- **Base URL:** `https://api.ecorize.com/api/v1`
- **API reference:** [Swagger UI](https://api.ecorize.com/api/v1/docs) · [OpenAPI 3.1](https://api.ecorize.com/api/v1/openapi.json)

## Contents

- [Terminology](#terminology)
- [Protocol overview](#protocol-overview)
- [Authentication and setup](#authentication-and-setup)
- [Heartbeat](#heartbeat)
- [Inventory](#inventory)
- [Pushing values](#pushing-values)
- [Errors and HTTP status codes](#errors-and-http-status-codes)
- [Example connector](#example-connector)
- [Contributing and license](#contributing-and-license)

## Terminology

- **Inventory**: everything the source system offers, as **groups** (such as sites and buildings), **devices** (such as meters) and **channels** (the series of values a device offers, such as the readings of its energy register). The connector pushes it, and users pick channels from it in ecorize.
- **Data source**: where ecorize stores values. When a user imports a channel, ecorize creates a data source with a **connector mapping**, which the connector fills with the channel's values from the time the user chose ("Fetch new data from").
- **Heartbeat**: the request the connector sends at a regular interval. It tells ecorize that the connector runs and whether it reaches its source system, and its response tells the connector what to do.

## Protocol overview

```mermaid
sequenceDiagram
    participant S as Source system
    participant C as Connector
    participant E as ecorize

    loop Every heartbeat interval
        C->>S: Check connectivity
        C->>E: POST /connector/heartbeat<br/>software, heartbeatIntervalSeconds, source
        E-->>C: mappings, refreshInventory
        opt refreshInventory is true
            C->>S: Read groups, devices, channels
            C->>E: PUT /connector/inventory
        end
        loop Each mapping, window by window
            C->>S: Read values in window
            C->>E: POST /connector/mappings/{id}/values<br/>revision, window, values, clearWindow, status
        end
    end
    Note over C,E: Report failures via POST /connector/inventory/errors<br/>or POST /connector/mappings/{id}/errors
```

| Endpoint                                                                                                                     | Purpose                                                               |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [`POST /connector/heartbeat`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_heartbeat)                       | Report connector health and fetch active mappings; sent on each cycle |
| [`PUT /connector/inventory`](https://api.ecorize.com/api/v1/docs#/Connector/put_connector_inventory)                         | Push full inventory when `refreshInventory` is `true`                 |
| [`POST /connector/inventory/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_inventory_errors)         | Report inventory read or rejection errors instead of pushing          |
| [`POST /connector/mappings/{id}/values`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__values) | Push one time window of values for a mapping                          |
| [`POST /connector/mappings/{id}/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__errors) | Report mapping read or rejection errors instead of pushing values     |

Key rules:

- **Stateless by default.** ecorize stores sync progress (`checkedUntil`, `newestValueAt`, `revision`) and returns it on every heartbeat.
- **Timestamps must be UTC with a trailing `Z`** (e.g., `2026-06-09T12:00:00Z` or `2026-06-09T12:00:00.000Z`). Offsets — including `+00:00` — are rejected everywhere except in inventory `datetime` attributes. Watch default formatters (Python `isoformat()`, .NET `DateTimeOffset` `"O"`, PowerShell `Get-Date -Format o`) and handle daylight saving transitions when converting local source timestamps.
- **No overlapping cycles, on-time heartbeats.** Skip a tick if the previous cycle is still running to avoid pushing duplicate windows concurrently. During long backfills, cap windows per cycle so the next heartbeat goes out on schedule.
- **Backwards compatibility.** Protocol v1 only makes additive changes (new response fields, new optional request fields). Ignore unknown fields in responses.

## Authentication and setup

1. In ecorize, go to **Settings → Connectors** and create a connector.
2. Select **Your own connector** and copy the API base URL and API key. The key is shown only once.

<img src="docs/images/en/setup-dialog.png" alt="Connector setup dialog in ecorize with Your own connector selected" width="480">

Send the API key as a bearer token on every request:

- `Authorization: Bearer <API key>`
- `Content-Type: application/json`

The key identifies the connector, so endpoints do not take a connector ID.

To verify connectivity with `curl`:

```sh
curl -sS -X POST https://api.ecorize.com/api/v1/connector/heartbeat \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"software":{"name":"my-connector","version":"0.1.0"},"heartbeatIntervalSeconds":60,"source":{"status":"ok"}}'
```

You can also test requests directly in the [API reference](https://api.ecorize.com/api/v1/docs) via **Authorize** and **Try it out**.

## Heartbeat

Start every cycle with [`POST /connector/heartbeat`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_heartbeat):

<!-- request: POST /connector/heartbeat -->

```json
{
  "software": { "name": "ecorize-connector-example", "version": "1.0.0" },
  "heartbeatIntervalSeconds": 60,
  "source": {
    "status": "ok",
    "name": "Meter database",
    "version": "SQLite 3.50.4"
  }
}
```

- `software.name` identifies your connector software across releases; `software.version` identifies the release. Choose a name of your own: ecorize recognizes the connectors it ships by their names.
- `heartbeatIntervalSeconds` is the expected interval between heartbeats. ecorize marks the connector offline after 20 consecutive missed heartbeats.
- `source` reports whether the connector can reach its source system, with optional `name` and `version`. For unreachable sources, see [Errors and HTTP status codes](#errors-and-http-status-codes).

Response:

<!-- response: POST /connector/heartbeat -->

```json
{
  "connectorId": "0e5c4a8e-4b8f-4e43-9a51-6f0c1d2b7a94",
  "mappings": [
    {
      "id": "6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a",
      "deviceId": "1LGZ0071234561",
      "channelId": "1-0:1.8.0",
      "requestedFrom": "2025-01-01T00:00:00.000Z",
      "checkedUntil": "2026-06-09T11:59:31.000Z",
      "newestValueAt": "2026-06-09T11:45:00.000Z",
      "lastSyncedAt": "2026-06-09T11:59:32.000Z",
      "temporalType": "point",
      "revision": 3
    }
  ],
  "refreshInventory": false
}
```

Each entry in `mappings` is a channel imported into an ecorize data source. `deviceId` and `channelId` are the IDs from your inventory; `requestedFrom`, `checkedUntil`, and `newestValueAt` decide [which windows to send](#choosing-windows).

In **Settings → Connectors**, ecorize displays the reported heartbeat and inventory status:

![Connector row in ecorize showing online status, software, source system, and inventory timestamp](docs/images/en/connector-online.png)

1. **Last online**: time of the last heartbeat.
2. **Software**: `software.name` and `software.version`.
3. **Source system**: `source.status` with `source.name`, `source.version`, or the reported error message.
4. **Inventory refreshed**: time of the last inventory push.

## Inventory

[`PUT /connector/inventory`](https://api.ecorize.com/api/v1/docs#/Connector/put_connector_inventory) replaces the connector's entire inventory with a snapshot of all available groups, devices, and channels:

<!-- request: PUT /connector/inventory -->

```json
{
  "schema": {
    "groupKinds": {
      "site": { "label": { "en": "Site", "de": "Standort" } },
      "building": { "label": { "en": "Building", "de": "Gebäude" } },
      "distribution_board": {
        "label": { "en": "Distribution board", "de": "Unterverteilung" }
      }
    },
    "deviceAttributes": [
      {
        "key": "serialNumber",
        "label": { "en": "Serial number", "de": "Seriennummer" },
        "type": "string"
      },
      {
        "key": "ratedCurrent",
        "label": { "en": "Rated current", "de": "Nennstrom" },
        "type": "number",
        "unit": "A"
      },
      {
        "key": "installedAt",
        "label": { "en": "Installed", "de": "Eingebaut" },
        "type": "datetime"
      }
    ],
    "channelAttributes": [
      {
        "key": "obisCode",
        "label": { "en": "OBIS code", "de": "OBIS-Kennzahl" },
        "type": "string"
      }
    ]
  },
  "groups": [
    { "id": "WN", "parentId": null, "kind": "site", "name": "Werk Nord" },
    {
      "id": "WN-NSHV",
      "parentId": "WN",
      "kind": "distribution_board",
      "name": "Niederspannungshauptverteilung NSHV"
    }
  ],
  "devices": [
    {
      "id": "1LGZ0071234561",
      "groupId": "WN-NSHV",
      "name": "Hauptzähler Einspeisung",
      "attributes": {
        "serialNumber": "71234561",
        "ratedCurrent": 5,
        "installedAt": "2019-11-26T08:15:00+01:00"
      }
    },
    {
      "id": "7ELS0004418093",
      "groupId": "WN",
      "name": "Gaszähler Heizung",
      "attributes": {
        "serialNumber": "04418093",
        "ratedCurrent": null,
        "installedAt": "2022-10-12T09:10:00+02:00"
      }
    },
    {
      "id": "VZ-AB-01",
      "groupId": "WN",
      "name": "Außenbeleuchtung Hof (virtueller Zähler)",
      "attributes": {
        "serialNumber": null,
        "ratedCurrent": null,
        "installedAt": "2024-01-15T10:00:00+01:00"
      }
    },
    {
      "id": "MK-02",
      "groupId": null,
      "name": "Messkoffer 2 – Absauganlage Halle 2",
      "attributes": {
        "serialNumber": "2219-0042",
        "ratedCurrent": null,
        "installedAt": null
      }
    }
  ],
  "channels": [
    {
      "deviceId": "1LGZ0071234561",
      "id": "1-0:1.8.0",
      "name": "Wirkarbeit Bezug",
      "unit": "kWh",
      "temporalType": "point",
      "cadenceSeconds": 900,
      "dataOrigin": "measured",
      "attributes": { "obisCode": "1-0:1.8.0" }
    },
    {
      "deviceId": "1LGZ0071234561",
      "id": "1-0:1.29.0",
      "name": "Wirkarbeit Bezug je 15 Minuten",
      "unit": "kWh",
      "temporalType": "interval",
      "cadenceSeconds": 900,
      "dataOrigin": "measured",
      "attributes": { "obisCode": "1-0:1.29.0" }
    },
    {
      "deviceId": "1LGZ0071234561",
      "id": "1-0:13.7.0",
      "name": "Leistungsfaktor cos φ (15-Minuten-Mittelwert)",
      "cadenceSeconds": 900,
      "dataOrigin": "measured",
      "attributes": { "obisCode": "1-0:13.7.0" }
    },
    {
      "deviceId": "7ELS0004418093",
      "id": "WAERMEMENGE",
      "name": "Wärmemenge je Tag (berechnet)",
      "unit": "kWh",
      "temporalType": "interval",
      "cadenceSeconds": 86400,
      "dataOrigin": "calculated",
      "attributes": { "obisCode": null }
    },
    {
      "deviceId": "VZ-AB-01",
      "id": "SCHAETZWERT",
      "name": "Wirkarbeit je 15 Minuten (geschätzt)",
      "unit": "kWh",
      "temporalType": "interval",
      "cadenceSeconds": 900,
      "dataOrigin": "estimated",
      "attributes": { "obisCode": null }
    },
    {
      "deviceId": "MK-02",
      "id": "1-0:1.4.0",
      "name": "Wirkleistung (15-Minuten-Mittelwert)",
      "unit": "kW",
      "cadenceSeconds": 900,
      "dataOrigin": "measured",
      "attributes": { "obisCode": "1-0:1.4.0" }
    }
  ]
}
```

- **`groups`**: Optional hierarchy up to 32 levels deep via `parentId` (`null` at root). `kind` must match a key in `schema.groupKinds`.
- **`devices`**: Belong to a group via `groupId`, or sit at the root with `groupId: null`. When imported, ecorize groups a device's data sources into a meter named after the device by default.
- **`channels`**: Belong to a device via `deviceId`. `unit` is matched by exact name to a company unit (omit for dimensionless values).
- **`schema`**: Optional. Declares `groupKinds`, `deviceAttributes`, and `channelAttributes` with localized labels (at least one BCP 47 language tag). Attribute types: `string`, `number` (optional `unit`), `boolean`, `date` (`YYYY-MM-DD`), `datetime` (ISO 8601 with timezone offset), `duration` (non-negative seconds). Unknown attribute values may be `null` or omitted. Keys must match `/^[A-Za-z][A-Za-z0-9_]{0,63}$/`.
- **`name`**: Source-system name; may be empty (ecorize shows a placeholder).

Only `groups`, `devices`, and `channels` are required, and any of them may be empty. Unknown fields are rejected.

Response:

<!-- response: PUT /connector/inventory -->

```json
{
  "connectorId": "0e5c4a8e-4b8f-4e43-9a51-6f0c1d2b7a94",
  "stored": true,
  "groups": 2,
  "devices": 4,
  "channels": 6
}
```

Push the complete inventory when a heartbeat returns `refreshInventory: true`: ecorize asks for it whenever it needs one. If reading fails, call [`POST /connector/inventory/errors`](#errors-and-http-status-codes) instead; this also clears `refreshInventory`.

Removing a channel from the inventory does not delete existing connector mappings: the heartbeat continues returning them, and the connector should report `error_not_found`.

In ecorize (**Import from a connector**), users select channels from the pushed inventory:

![Selecting channels from a connector inventory in ecorize](docs/images/en/import-channels.png)

1. **Groups**, nested by `parentId`.
2. **Device**, placed in `groupId`.
3. **Channels**, listed by `name`. Each selected channel creates a data source.
4. **Channel attribute** from `schema.channelAttributes` (`obisCode`), shown as a column.
5. **Channel `unit`**, matched to an ecorize unit in the next step.
6. **Refresh inventory**, which sets `refreshInventory: true` on the next heartbeat.

### IDs

Group, device, and channel IDs are opaque strings of 1–512 characters compared by exact match (never parsed, trimmed, or modified). Group IDs are unique within the connector, device IDs within the connector, and channel IDs within their device.

**Device and channel IDs must never change.** Mappings reference `(deviceId, channelId)`; changing an ID breaks the mapping. Derive IDs from stable source-system keys (combining composite keys such as `meter-17/1-0:1.8.0` if needed), never from list indices or renumbered surrogate keys.

### Temporal types

- **`point`**: Value at an instant, e.g. a meter reading (`{ "time": "2026-06-09T12:15:00Z", "value": 4712.3 }`).
- **`interval`**: Value over a span, e.g. 15-minute consumption (`{ "startTime": "2026-06-09T12:00:00Z", "endTime": "2026-06-09T12:15:00Z", "value": 42.5 }`).

Set `temporalType` on the channel when the source fixes it. Omit `temporalType` when values can be represented as either (such as 15-minute average power): the user chooses on import, and the heartbeat returns the chosen `temporalType` on the mapping. For intervals requested as points, emit each completed interval at its `endTime`.

![Choosing Fetch new data from and temporal type during connector import](docs/images/en/import-settings.png)

1. **Fetch new data from** becomes the mapping's `requestedFrom`.
2. **Temporal type** appears when the channel omits `temporalType`.

### Cadence and data origin

- **`cadenceSeconds`**: How often new values arrive in the source system, in seconds (used for overdue detection). This can differ from sample spacing — for example, 15-minute values delivered once per night have `cadenceSeconds: 86400`. Omit when arrival is irregular so ecorize detects the cadence automatically.
- **`dataOrigin`**: `measured`, `estimated`, or `calculated`, when the source tells how the channel's values came about. ecorize suggests it as the data source's data origin when the user imports the channel; omit it when the source doesn't tell, and the user chooses one on import, with `measured` preselected. The data origin then belongs to the data source: the user can change it later, and neither pushed values nor later inventories change it. If values have a different origin, expose them as a separate channel.

### Dry-run validation

Append `?dryRun=true` to validate an inventory without storing it or clearing `refreshInventory`:

```sh
curl -sS -X PUT "https://api.ecorize.com/api/v1/connector/inventory?dryRun=true" \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Content-Type: application/json" \
  -d @inventory.json
```

A valid dry run returns `200` with `"stored": false`. An invalid request changes nothing and returns `400` with all validation issues (unique IDs, valid parent/device references, acyclic groups within 32 levels, declared kinds/attributes, matching value types):

<!-- response: PUT /connector/inventory 400 -->

```json
{
  "code": "INVALID_REQUEST",
  "message": "The request is invalid.",
  "issues": [
    { "path": ["groups", 2, "parentId"], "message": "No group has this id." },
    {
      "path": ["devices", 5, "attributes", "ratedCurrent"],
      "message": "The value must be a number, or null."
    }
  ]
}
```

## Pushing values

Push values for each mapping returned by the heartbeat via [`POST /connector/mappings/{id}/values`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__values), one window at a time:

<!-- request: POST /connector/mappings/{id}/values -->

```json
{
  "revision": 3,
  "window": {
    "from": "2026-06-09T11:45:00.000Z",
    "to": "2026-06-09T12:00:31.000Z"
  },
  "status": "in_sync",
  "temporalType": "point",
  "values": [
    { "time": "2026-06-09T11:45:00.000Z", "value": 8214533.104 },
    { "time": "2026-06-09T12:00:00.000Z", "value": 8214586.671 }
  ],
  "clearWindow": { "from": "inclusive", "to": "inclusive" }
}
```

- **`window`**: The time range queried (`to >= from`). Always send empty windows too: `window.to` advances `checkedUntil` ("Fetched until" in ecorize).
- **`values`**: All numeric values in the window matching the mapping's `temporalType`. Omit missing/non-numeric readings; send JSON numbers, not strings.
- **`status`**: `in_sync` when the window reaches the live edge, `catching_up` during backfill.
- **`clearWindow`**: Replaces stored values in the window; all pushed values must then lie inside `[window.from, window.to]`.

The protocol imposes no maximum window duration. Size windows to a few thousand values per request, and longer than your longest interval, which a window has to hold whole (the example caps windows at 31 days of 15-minute data).

Response:

<!-- response: POST /connector/mappings/{id}/values -->

```json
{ "ignored": false, "ingested": 2, "skipped": 0, "removed": 1 }
```

`ingested` counts stored values, `skipped` counts values ignored under `onConflict: "keep"`, and `removed` counts previously stored values deleted by `clearWindow` or `onConflict: "overwrite"`.

### Choosing windows

Where each window starts is up to your connector, as only it knows when your source's values arrive. As a default, start the first window of a cycle at:

```
from = max(requestedFrom, newestValueAt, checkedUntil − readingInterval − lookback)
```

Omit the `newestValueAt` or `checkedUntil` term when that field is `null`.

- **`requestedFrom`**: the earliest time the user wants values from. On the first sync or after a mapping edit, the other two are `null`, so you start here.
- **`newestValueAt`**: timestamp of the newest value ecorize has (`endTime` for intervals). Starting here instead of `checkedUntil` picks up values that arrive late in your source, such as readings a logger uploads once a day.
- **`checkedUntil − readingInterval − lookback`**: the cap on how far back you look for late values, so a channel with no values for weeks isn't re-queried from the start of the gap on every cycle. Set `lookback` to your source's longest delivery delay (the example uses 1 day). `readingInterval` adds room for one full interval so an interval ending within `lookback` of `checkedUntil` still fits in the window; omit it if your source has no fixed interval.

End each window at `from + windowLength` or the live edge, whichever comes first. The live edge is now, or now minus the delay of a source that publishes its data with a fixed delay (see [Sync status and overdue detection](#sync-status-and-overdue-detection)). Send a window that ends before the live edge with `status: "catching_up"`, and start the next window where it ended. If an interval starts after `from` and crosses the window's end, start the next window at its `startTime` instead so it is sent whole. Send the window that reaches the live edge with `status: "in_sync"`.

If `from` is after the live edge, like a `requestedFrom` that hasn't come yet, skip the mapping until it isn't.

When `checkedUntil` is at least two cadences past `newestValueAt`, ecorize highlights the gap; when it is at least two cadences past `requestedFrom` with no values, ecorize shows "No values from the source system".

### Replacing windows: clearWindow and onConflict

With `clearWindow`, ecorize deletes existing values in the window before inserting the pushed values. Requests are idempotent (safe to retry after timeouts), and a window you send again carries over corrections and deletions in your source. Changes before the windows you send, like before the start of [your first window](#choosing-windows), don't reach ecorize. Every pushed value must lie inside the window, and the request must contain all source values for that window:

- **Intervals**: `"clearWindow": true` removes stored intervals with `startTime >= window.from` and `endTime <= window.to`.
- **Points**: `"clearWindow": { "from": "inclusive", "to": "inclusive" }` removes points in `[from, to]`. Use `"exclusive"` on any bound your source query excludes. Include both ends on the first window so a reading at `requestedFrom` is captured.

`onConflict` controls collisions with values remaining outside `clearWindow` (overlapping intervals, or points at the exact same timestamp):

- `reject` (default): returns `409 CONFLICT` and writes nothing.
- `keep`: retains existing values and skips colliding new values.
- `overwrite`: replaces colliding existing values with the new ones.

With `clearWindow` and aligned interval boundaries, collisions do not occur and `onConflict` can be omitted. `keep` or `overwrite` without `clearWindow` suit a source that delivers incremental deltas rather than full windows.

### Revisions and ignored responses

When a user edits a mapping (channel or "Fetch new data from"), ecorize deletes its stored values, increments `revision`, and resets `checkedUntil` and `newestValueAt` to `null`.

Always echo the heartbeat's `revision` when pushing values or errors. If the mapping changed after the heartbeat, ecorize returns `200` with `"ignored": true` (and `ingested: 0, skipped: 0, removed: 0`) and writes nothing. Stop pushing that mapping for the current cycle and pick up its new state on the next heartbeat. Error reports with a stale revision are also ignored (`204`).

### Sync status and overdue detection

On `status: "in_sync"` pushes that reach `checkedUntil`, ecorize records the intentional lag (`requestTime - window.to`) and adds it to the channel's cadence before marking values overdue. If your source finalizes data with a fixed delay (e.g., 1 day), cap `window.to` accordingly so the delay is not flagged as overdue. Pushes with `status: "catching_up"` do not update this lag.

A mapped data source's details page reflects these fields:

<img src="docs/images/en/data-source.png" alt="Details of a connector-mapped data source in ecorize" width="600">

1. **Data origin**: chosen on import, suggested from the channel's `dataOrigin`, or `measured` without one.
2. **Cadence**: channel's `cadenceSeconds`.
3. **Fetch new data from**: mapping's `requestedFrom`.
4. **Fetched until**: latest `window.to` (returned as `checkedUntil`).
5. **Synchronization**: `status` of the last window and its timestamp.

## Errors and HTTP status codes

Report errors that users can see or act on to ecorize. Messages are displayed verbatim in ecorize until the status changes (max 2000 characters; never include secrets or API keys).

**Source system unreachable:** Report in `POST /connector/heartbeat` using `source.status` (`error_connection_failed`, `error_auth_failed`, or `error_other`) and `source.message`. Do not report individual mapping errors while the source itself is down, as consecutive failures pause mappings.

<!-- request: POST /connector/heartbeat -->

```json
{
  "software": { "name": "ecorize-connector-example", "version": "1.0.0" },
  "heartbeatIntervalSeconds": 60,
  "source": {
    "status": "error_connection_failed",
    "name": "Meter database",
    "message": "The meter database ./meters.db can't be opened: unable to open database file"
  }
}
```

**Inventory read or rejection error:** Send [`POST /connector/inventory/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_inventory_errors) (`204 No Content`). ecorize retains the previous inventory and clears `refreshInventory`:

<!-- request: POST /connector/inventory/errors -->

```json
{
  "status": "error_other",
  "message": "The inventory can't be read from the meter database: no such table: registers"
}
```

**Mapping read or rejection error:** Send [`POST /connector/mappings/{id}/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__errors) (`204 No Content`) with the mapping's `revision`. Use `error_not_found` when the channel no longer exists, `error_rejected` when ecorize refused the values (`400` or `409`), and `error_other` otherwise:

<!-- request: POST /connector/mappings/{id}/errors -->

```json
{
  "revision": 3,
  "status": "error_other",
  "message": "Meter 1ESY1160093316 is offline: Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt."
}
```

**Automatic pause:** After 3 consecutive mapping error reports without a successful value push in between, ecorize pauses the mapping and omits it from heartbeats until a user retries or edits it. A successful value push resets the failure counter. Never report ecorize network/server errors as mapping errors.

<img src="docs/images/en/data-source-failed.png" alt="Details of a data source with a failed and paused connector mapping" width="600">

1. **Status**: indicates fetching failed.
2. **Synchronization**: reported `status`, `message`, "Stopped" badge (paused after 3 failures), and retry button.

### Handling HTTP responses

| Status                  | Action                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `INVALID_REQUEST`   | Log all `issues` with paths. Report `error_rejected` for values or an inventory error for inventory. Do not retry unchanged.                                                                                                  |
| 401 `UNAUTHORIZED`      | Missing or invalid API key. Log and wait for the next cycle.                                                                                                                                                                  |
| 403 `CONNECTOR_UNKNOWN` | API key does not belong to a connector (e.g., deleted connector). Log and wait for the next cycle.                                                                                                                            |
| 404 `MAPPING_UNKNOWN`   | Mapping was deleted. Drop it; the next heartbeat will omit it.                                                                                                                                                                |
| 409 `CONFLICT`          | Values collide with stored values and nothing was written. Resolve it as fits your source, like sending the window again with a `clearWindow` that covers the stored values or with `onConflict`, or report `error_rejected`. |
| 5xx (single mapping)    | Log and retry that mapping on the next cycle. Do not report a mapping error.                                                                                                                                                  |
| 429 or network failure  | Abort the current cycle and back off exponentially (up to 5 minutes), honoring `Retry-After` on 429.                                                                                                                          |

When you can't send a window that ecorize rejects (`400`, or a `409` you don't resolve), do not skip ahead to later windows; stop syncing that mapping so no values are silently dropped. The example connector reports `error_rejected` for both.

## Example connector

This repository includes a TypeScript example connector with zero runtime dependencies (runs directly on Node 24.11+). It reads a simulated SQLite meter database (`Werk Nord`) using `node:sqlite` and `fetch`.

### Quick start

Requires Node 24.11+ and a connector API key from ecorize (**Settings → Connectors**).

```sh
cp .env.example .env
# Set ECORIZE_API_KEY in .env. .env.example sets ECORIZE_URL to https://api.ecorize.com.

node --run simulate          # Terminal 1: creates meters.db and generates live data
node --run check-inventory   # Optional: dry-run inventory validation
node --run start             # Terminal 2: starts the connector
```

The simulator backfills from January 1 of the previous year and then appends new values in real time. The connector sends a heartbeat and, as ecorize asks a new connector for its inventory, pushes it:

```
2026-06-09T12:00:30.112Z info Connector starting ecorize=https://api.ecorize.com database=./meters.db heartbeatIntervalSeconds=60
2026-06-09T12:00:30.410Z info Heartbeat sent source=ok mappings=0 refreshInventory=true
2026-06-09T12:00:30.655Z info Inventory pushed groups=7 devices=12 channels=21
```

Import channels in ecorize to see backfill and live syncing. Importing a channel of the canteen meter (`Kantine`) demonstrates a failing mapping that pauses after 3 failed cycles.

Example connector `.env` configuration (read via Node's `--env-file-if-exists=.env`):

| Variable                     | Default       | Description                                                           |
| ---------------------------- | ------------- | --------------------------------------------------------------------- |
| `ECORIZE_URL`                |               | ecorize API host without `/api/v1` (e.g., `https://api.ecorize.com`). |
| `ECORIZE_API_KEY`            |               | Connector API key.                                                    |
| `DATABASE_PATH`              | `./meters.db` | Path to the SQLite database used by the simulator and connector.      |
| `HEARTBEAT_INTERVAL_SECONDS` | `60`          | Heartbeat interval in seconds.                                        |

Behind an HTTPS proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1`. Scripts pass `--disable-warning=ExperimentalWarning` to suppress Node 24's `node:sqlite` notice.

### Code layout

1. [`src/main.ts`](src/main.ts): configuration loading, startup, signal handling.
2. [`src/connector.ts`](src/connector.ts): main loop (heartbeat → inventory → values) and backoff.
3. [`src/ecorize.ts`](src/ecorize.ts): `fetch` wrapper with bearer auth and error parsing.
4. [`src/meter-database.ts`](src/meter-database.ts): read-only SQLite connection and source health check.
5. [`src/heartbeat.ts`](src/heartbeat.ts): heartbeat request.
6. [`src/inventory.ts`](src/inventory.ts): inventory builder from SQLite tables.
7. [`src/values.ts`](src/values.ts): window rule (`windowStart`), `clearWindow`, `LATE_VALUES_MS`, and value serialization.
8. [`src/errors.ts`](src/errors.ts): inventory and mapping error reporting.

Supporting files: [`src/check-inventory.ts`](src/check-inventory.ts) (dry-run CLI) and [`src/simulator`](src/simulator) (deterministic data generator).

### Simulated database

`meters.db` stores UTC Unix timestamps in seconds (`datetime(time, 'unixepoch')`).

| Table       | Key columns                                                                                                                                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locations` | `id`, `parent_id`, `name`, `kind` (`site`, `building`, `distribution_board`, or `NULL`)                                                                                                                                       |
| `meters`    | `id`, `location_id`, `name`, `medium`, `manufacturer`, `serial_number`, `ct_ratio`, `rated_current`, `calibrated`, `calibration_due`, `installed_at`, `reading_interval` (s), `status` (`online`/`offline`), `status_message` |
| `registers` | `meter_id`, `id`, `name`, `unit`, `kind` (`cumulative` → point, `per_period` → interval, `average` → omitted), `origin` (`dataOrigin`), `obis_code`                                                                           |
| `readings`  | `meter_id`, `register_id`, `time`, `value`                                                                                                                                                                                    |
| `intervals` | `meter_id`, `register_id`, `start_time`, `end_time`, `value`                                                                                                                                                                  |

```
Werk Nord (site)
├── Gaszähler Heizung                     7-0:3.0.0 volume (daily); WAERMEMENGE energy/day (calculated)
├── Außenbeleuchtung Hof (virtual meter)  SCHAETZWERT energy/15 min (estimated)
├── Niederspannungshauptverteilung NSHV (distribution board)
│   └── Hauptzähler Einspeisung           1.8.0 readings, 1.29.0 consumption, 1.4.0 power, 13.7.0 power factor
├── Halle 1 (building)
│   ├── BDE-Terminal Halle 1              GUT good parts/15 min (no data origin)
│   ├── Unterverteilung UV 1.2 (distribution board)
│   │   └── Halle 1 Fertigung             1.8.0, 1.29.0
│   └── Druckluftzentrale (no kind)
│       ├── Druckluftstation Kompressoren 1.8.0, 1.29.0
│       └── Druckluft Netzeinspeisung     V volume, Q flow
├── Halle 2 (building)
│   └── Halle 2 Montage                   1.8.0, 1.29.0
└── Verwaltungsgebäude (building)
    ├── Verwaltungsgebäude                1.8.0, 1.29.0
    ├── Kantine (Funkmodul gestört)       1.8.0, offline
    └── Wetterstation Dach                TA outdoor temperature (hourly)
Messkoffer 2 – Absauganlage Halle 2       1.4.0 power (portable logger, no group)
```

### Adapting the example

To build a TypeScript/JavaScript connector from this repository:

- **Replace:** [`src/meter-database.ts`](src/meter-database.ts) (connectivity/health), [`readInventory`](src/inventory.ts), channel lookup and [`readValues`](src/values.ts), `name`/`version` in [`package.json`](package.json), and remove `src/simulator`.
- **Keep:** [`src/connector.ts`](src/connector.ts), [`src/ecorize.ts`](src/ecorize.ts), [`src/heartbeat.ts`](src/heartbeat.ts), [`src/errors.ts`](src/errors.ts), and the windowing/`clearWindow`/status logic in [`src/values.ts`](src/values.ts).

### Development checks

Requires [pnpm](https://pnpm.io):

```sh
pnpm install
node --run typecheck
node --run test
```

## Contributing and license

Issues and pull requests are welcome. This repository is published from ecorize's main repository; accepted PRs are applied upstream and synced here with co-author attribution.

Licensed under the [Apache License 2.0](LICENSE). You may use this code in proprietary or internal connectors.
