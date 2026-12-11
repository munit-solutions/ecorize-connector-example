# ecorize example connector

[Deutsche Version](README.de.md)

A connector reads a system in your network, like a meter database, and sends what it reads to ecorize. This one reads the meter database of a fictional metalworking plant, which a simulator creates and keeps filling. It is a complete, working connector, written to be read: use it as the guide for building your own connector on ecorize's connector protocol.

It uses nothing but `fetch` and SQL. Every request to ecorize is in plain sight, so you can do the same in any language. It has no dependencies at runtime: Node runs its TypeScript files as they are.

## Contents

- [What a connector is](#what-a-connector-is)
- [The protocol at a glance](#the-protocol-at-a-glance)
- [Run it against ecorize in 5 minutes](#run-it-against-ecorize-in-5-minutes)
- [Reading the code](#reading-the-code)
- [The meter database](#the-meter-database)
- [The heartbeat](#the-heartbeat)
- [From the database to the inventory](#from-the-database-to-the-inventory)
- [Ids](#ids)
- [Temporal types](#temporal-types)
- [Cadence and data origin](#cadence-and-data-origin)
- [Windows and the window rule](#windows-and-the-window-rule)
- [Late values and gaps](#late-values-and-gaps)
- [Replacing a window: clearWindow and onConflict](#replacing-a-window-clearwindow-and-onconflict)
- [Revisions and ignored](#revisions-and-ignored)
- [Statuses](#statuses)
- [Errors and messages](#errors-and-messages)
- [Validating with the dry run](#validating-with-the-dry-run)
- [API reference](#api-reference)
- [Building your own connector: a checklist](#building-your-own-connector-a-checklist)
- [Checks](#checks)
- [Contributing](#contributing)
- [License](#license)

## What a connector is

A connector is a small program that runs in your network, next to the system it reads: a meter database, a building management system, a data logger. It sends what that system offers to ecorize, the energy management software.

- **You create it in ecorize first.** In ecorize, open Settings → Connectors and create a connector. ecorize shows the connector's API key once: copy it. The connector sends it with every request, and it is all the connector needs to identify itself.
- **It runs on your premises, and only sends.** The connector calls ecorize over HTTPS, and ecorize never calls the connector. It needs no open port, no VPN and no firewall rule for incoming connections, only outbound HTTPS to ecorize.
- **It only knows its connectivity.** The connector knows where ecorize is, its API key, and how to reach its system. Everything else, like which channels to import and from when, users choose in ecorize. The connector learns it from the heartbeat.

The words used below:

- **Inventory**: everything the system offers, as **groups** (like sites and buildings), **devices** (like meters) and **channels** (the series of values a device offers, like the readings of its energy register). The connector pushes it, and users pick channels from it in ecorize.
- **Data source**: where ecorize stores values. When a user imports a channel, ecorize creates a data source with a **connector mapping**, which the connector fills with the channel's values from the time the user chose on ("Fetch new data from" in ecorize).
- **Heartbeat**: the request the connector sends every minute or so. It tells ecorize the connector is alive and whether it reaches its system, and its answer tells the connector what to do.

## The protocol at a glance

```mermaid
sequenceDiagram
    participant D as Meter database
    participant C as Connector
    participant E as ecorize

    loop Every heartbeat interval
        C->>D: Open the database
        C->>E: POST /connector/heartbeat<br/>software, heartbeatIntervalSeconds, source
        E-->>C: mappings, refreshInventory
        opt Just started, or refreshInventory is true
            C->>D: Read locations, meters, registers
            C->>E: PUT /connector/inventory
        end
        loop For each mapping, window by window
            C->>D: Read the values in the window
            C->>E: POST /connector/mappings/{id}/values<br/>revision, window, values, clearWindow, status
        end
    end
    Note over C,E: What fails is reported: POST /connector/inventory/errors<br/>or POST /connector/mappings/{id}/errors
```

| Request                                       | When                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `POST /api/v1/connector/heartbeat`            | When the connector starts, and then every heartbeat interval.                               |
| `PUT /api/v1/connector/inventory`             | When the connector starts, and when the heartbeat answers `refreshInventory: true`.         |
| `POST /api/v1/connector/inventory/errors`     | Instead of the inventory, when it can't be read or ecorize refused it.                      |
| `POST /api/v1/connector/mappings/{id}/values` | For each mapping the heartbeat hands out, one window of values at a time.                   |
| `POST /api/v1/connector/mappings/{id}/errors` | Instead of the values, when the values of a mapping can't be read, or ecorize refused them. |

Every request carries the API key as a bearer token: `Authorization: Bearer <API key>`. Times are ISO 8601 timestamps in UTC, like `2026-06-09T12:00:00Z` or `2026-06-09T12:00:00.000Z`.

## Run it against ecorize in 5 minutes

You need Node 24.11 or newer, and a connector in ecorize with its API key (Settings → Connectors → create a connector).

```sh
cp .env.example .env
# In .env, set ECORIZE_API_KEY to the API key of the connector.
# ECORIZE_URL is already https://api.ecorize.com.

node --run simulate          # In one terminal: creates meters.db and keeps adding values.
node --run check-inventory   # Optional: lets ecorize check the inventory, without storing it.
node --run start             # In another terminal: the connector.
```

The simulator first writes the history from January 1 of the previous year up to now, which takes a few seconds, and then adds every new value once its time has passed. The connector sends a heartbeat every 60 seconds, and pushes the inventory once it starts:

```
2026-06-09T12:00:30.112Z info Connector starting ecorize=https://api.ecorize.com database=./meters.db heartbeatIntervalSeconds=60
2026-06-09T12:00:30.410Z info Heartbeat sent source=ok mappings=0 refreshInventory=true
2026-06-09T12:00:30.655Z info Inventory pushed groups=7 devices=12 channels=21
```

In ecorize, the connector now shows as online, with the meters of the plant. Import some of its channels into data sources, and choose from when. Within the next minute, the connector starts sending their values, and catches up on the history in windows of 31 days.

| Variable                     | Default       |                                                          |
| ---------------------------- | ------------- | -------------------------------------------------------- |
| `ECORIZE_URL`                |               | Where ecorize's API is: `https://api.ecorize.com`.       |
| `ECORIZE_API_KEY`            |               | The API key of the connector.                            |
| `DATABASE_PATH`              | `./meters.db` | The meter database, for the simulator and the connector. |
| `HEARTBEAT_INTERVAL_SECONDS` | `60`          | How often the connector sends a heartbeat.               |

The scripts run Node with `--disable-warning=ExperimentalWarning`, as Node 24 still calls `node:sqlite` experimental and would warn about it on every start, and with `--env-file-if-exists=.env`, which reads the variables from `.env`.

## Reading the code

Read the connector in this order:

1. [`src/main.ts`](src/main.ts): reads the settings, runs the connector, and stops it on Ctrl+C.
2. [`src/connector.ts`](src/connector.ts): the loop. Every heartbeat interval, it runs a cycle: heartbeat, inventory, values. After failures, it waits longer each time.
3. [`src/ecorize.ts`](src/ecorize.ts): the only place that talks to ecorize, a plain `fetch` with the API key.
4. [`src/meter-database.ts`](src/meter-database.ts): opens the meter database, read-only, and tells the heartbeat whether that worked.
5. [`src/heartbeat.ts`](src/heartbeat.ts): step 1, the heartbeat.
6. [`src/inventory.ts`](src/inventory.ts): step 2, the inventory.
7. [`src/values.ts`](src/values.ts): step 3, the values: the window rule, `clearWindow`, statuses, points and intervals.
8. [`src/errors.ts`](src/errors.ts): step 4, telling ecorize what went wrong.

Not part of the connector:

- [`src/check-inventory.ts`](src/check-inventory.ts): the dry run of the inventory.
- [`src/simulator`](src/simulator): plays your meter system. It creates the meter database and keeps adding values. Every value is a function of its time, so the same time always gets the same value.

## The meter database

The meter database is a SQLite file, `meters.db`. Open it with any SQLite tool to look around. Times are Unix times in seconds, in UTC: `datetime(time, 'unixepoch')` shows them as dates.

| Table       | Columns                                                                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locations` | `id`, `parent_id`, `name`, `kind`: `site`, `building`, `distribution_board` or none                                                                                                                                                                       |
| `meters`    | `id` (the meter number), `location_id`, `name`, `medium`, `manufacturer`, `serial_number`, `ct_ratio`, `rated_current`, `calibrated`, `calibration_due`, `installed_at`, `reading_interval` (seconds), `status` (`online` or `offline`), `status_message` |
| `registers` | `meter_id`, `id` (the OBIS code, or the register's own code), `name`, `unit`, `kind`, `origin`, `obis_code`                                                                                                                                               |
| `readings`  | `meter_id`, `register_id`, `time`, `value`: the readings of `cumulative` registers                                                                                                                                                                        |
| `intervals` | `meter_id`, `register_id`, `start_time`, `end_time`, `value`: the values of `per_period` and `average` registers                                                                                                                                          |

A register's `kind` says what its values are: `cumulative` registers have readings that only go up, `per_period` registers have what each period used or made, and `average` registers have the average of each period. Its `origin` says how they came about: `measured` by the meter, `estimated`, or `calculated` from other values.

The plant, Werk Nord, has two production halls working two shifts on weekdays, a compressed-air station, an office building with a canteen, and gas heating:

```
Werk Nord (site)
├── Gaszähler Heizung                     7-0:3.0.0 volume, read daily; WAERMEMENGE energy per day, calculated
├── Außenbeleuchtung Hof (virtual meter)  SCHAETZWERT energy per 15 minutes, estimated
├── Niederspannungshauptverteilung NSHV (distribution board)
│   └── Hauptzähler Einspeisung           1.8.0 readings, 1.29.0 consumption, 1.4.0 power, 13.7.0 power factor
├── Halle 1 (building)
│   ├── BDE-Terminal Halle 1              GUT good parts per 15 minutes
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
    └── Wetterstation Dach                TA outdoor temperature, hourly
Messkoffer 2 – Absauganlage Halle 2       1.4.0 power (a portable logger, no location)
```

The data tells a story, so ecorize's analyses show something:

- The halls follow production: two shifts on weekdays, some Saturday shifts, a low base load at weekends, and a break between Christmas and New Year. Hall 1 uses electricity in line with the good parts that the BDE terminal counts.
- The compressed-air station keeps using almost half of its weekday electricity at weekends: the network leaks.
- The office uses electricity during office hours, and more for cooling on hot afternoons.
- The heating gas follows the outdoor temperature of the weather station: the colder the day, the more gas. The meter system calculates its energy from the volume, with the gas's calorific value.
- The outdoor lighting of the yard has no meter of its own: the meter system estimates what it uses from its connected load, 9 kW while it's dark.
- The main meter measures everything behind it, plus the canteen, the outdoor lighting and what else has no meter of its own.
- The readings of a meter are exactly the sum of its consumption, and only go up.

The canteen meter is deliberately faulty: its radio module doesn't answer, so the database has no values of it. Import one of its channels to see how ecorize shows a failing mapping.

## The heartbeat

Each cycle starts with the heartbeat ([`sendHeartbeat`](src/heartbeat.ts)). It names the connector's software and version, how often it sends a heartbeat, and whether it reaches its source system:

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

- `software.name` stays the same across the versions of your connector, and `version` tells them apart. ecorize shows both with the connector.
- `heartbeatIntervalSeconds` tells ecorize when to expect the next heartbeat. After three missed heartbeats, ecorize shows the connector as offline.
- `source` tells whether the connector reaches its system, with the system's name and version when the connector knows them. See [errors and messages](#errors-and-messages) for when it doesn't.

ecorize answers with the mappings to send values for, and whether it wants the inventory:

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

A mapping is a channel a user imported: `deviceId` and `channelId` are the ids from your inventory. `requestedFrom` is the time the user wants the values from, `checkedUntil` is how far the connector has looked so far, and `newestValueAt` is the end of the newest value it sent: [the window rule](#windows-and-the-window-rule) uses all three. `temporalType` and `revision` are explained below.

Read only the fields you need: later versions of ecorize may add fields to an answer, and your connector should ignore them.

## From the database to the inventory

[`readInventory`](src/inventory.ts) turns the tables into the inventory: locations into groups, meters into devices and registers into channels. The inventory is flat lists that refer to each other by id. Here is a part of the example's inventory, with some of its attributes. It is a complete inventory by itself: every id it refers to is in it.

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
        "key": "calibrated",
        "label": { "en": "Calibrated", "de": "Geeicht" },
        "type": "boolean"
      },
      {
        "key": "calibrationDue",
        "label": { "en": "Calibration due", "de": "Eichfrist bis" },
        "type": "date"
      },
      {
        "key": "installedAt",
        "label": { "en": "Installed", "de": "Eingebaut" },
        "type": "datetime"
      },
      {
        "key": "readingInterval",
        "label": { "en": "Reading interval", "de": "Ableseintervall" },
        "type": "duration"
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
    { "id": "WN-H1", "parentId": "WN", "kind": "building", "name": "Halle 1" },
    { "id": "WN-H1-DLZ", "parentId": "WN-H1", "name": "Druckluftzentrale" },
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
        "calibrated": true,
        "calibrationDue": "2029-12-31",
        "installedAt": "2019-11-26T08:15:00+01:00",
        "readingInterval": 900
      }
    },
    {
      "id": "DLZ-VM-01",
      "groupId": "WN-H1-DLZ",
      "name": "Druckluft Netzeinspeisung",
      "attributes": {
        "serialNumber": "40812277",
        "ratedCurrent": null,
        "calibrated": false,
        "calibrationDue": null,
        "installedAt": "2020-02-04T07:50:00+01:00",
        "readingInterval": 900
      }
    },
    {
      "id": "7ELS0004418093",
      "groupId": "WN",
      "name": "Gaszähler Heizung",
      "attributes": {
        "serialNumber": "04418093",
        "ratedCurrent": null,
        "calibrated": true,
        "calibrationDue": "2032-12-31",
        "installedAt": "2022-10-12T09:10:00+02:00",
        "readingInterval": 86400
      }
    },
    {
      "id": "VZ-AB-01",
      "groupId": "WN",
      "name": "Außenbeleuchtung Hof (virtueller Zähler)",
      "attributes": {
        "serialNumber": null,
        "ratedCurrent": null,
        "calibrated": false,
        "calibrationDue": null,
        "installedAt": "2024-01-15T10:00:00+01:00",
        "readingInterval": 900
      }
    },
    {
      "id": "MK-02",
      "groupId": null,
      "name": "Messkoffer 2 – Absauganlage Halle 2",
      "attributes": {
        "serialNumber": "2219-0042",
        "ratedCurrent": null,
        "calibrated": false,
        "calibrationDue": null,
        "installedAt": null,
        "readingInterval": 900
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
      "deviceId": "DLZ-VM-01",
      "id": "V",
      "name": "Volumen (Normzustand)",
      "unit": "Nm³",
      "temporalType": "point",
      "cadenceSeconds": 900,
      "dataOrigin": "measured",
      "attributes": { "obisCode": null }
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

- **Groups** nest up to 32 levels deep with `parentId`, which is `null` at the top. A group may have a `kind`, one of the `groupKinds` of the schema. Druckluftzentrale, a room, has none.
- **Devices** are in a group, or at the top level with `groupId: null`, like the portable logger. When a user imports the channels of a device, ecorize puts their data sources in a meter named after the device, by default.
- **Channels** belong to a device. `unit` is the unit of their values, like `kWh`: the data source gets the company's unit of exactly that name. Units ecorize doesn't know yet, like `Nm³`, the user chooses when importing. A channel without a unit, like the power factor, leaves it out. `temporalType`, `cadenceSeconds` and `dataOrigin` are explained in the next sections.
- **The schema** declares, once, the kinds of groups and the attributes of devices and channels, with a label in each language. ecorize shows the attributes as columns, so users can tell channels apart. An attribute is a `string`, a `number` (with an optional `unit`), a `boolean`, a `date` (an ISO 8601 date like `2029-12-31`, the same day wherever it is shown), a `datetime` (an ISO 8601 timestamp with an offset) or a `duration` (a number of seconds). A value may be `null` when it's unknown, like when the portable logger was installed. Keys are a letter followed by up to 63 letters, digits or underscores.
- **Names** are the source system's own, in whatever language it uses. A name may be empty: ecorize then shows a placeholder.

ecorize answers with how many groups, devices and channels it stored:

<!-- response: PUT /connector/inventory -->

```json
{
  "connectorId": "0e5c4a8e-4b8f-4e43-9a51-6f0c1d2b7a94",
  "stored": true,
  "groups": 7,
  "devices": 12,
  "channels": 21
}
```

ecorize replaces the whole inventory with each push, so always push all of it. Mappings of channels that are no longer in it are kept. The example pushes it once it starts, as the meter database may have changed while it was stopped, and whenever the heartbeat asks for it with `refreshInventory: true`, like when a user asks for it in ecorize. If your system tells you when it changes, like when a meter is added, you may also push it then.

## Ids

Groups, devices and channels each have an id, which the connector chooses. ecorize never parses, trims or changes it: any string of 1 to 512 characters works, compared exactly. To ecorize, an id is opaque.

**The id of a device or channel must never change.** A mapping refers to its channel by the ids of its device and itself. When an id changes, ecorize sees a new channel, and the mapping of the old one stops getting values.

So use the source system's own keys, which stay the same: here the meter number as the device id, and the OBIS code or the register's code as the channel id. Never use a position in a list, or a key that a reinstallation or an import of the source system renumbers. If a channel is only unique by several keys, combine them into one id, like `meter-17/1-0:1.8.0`, or encode them, like as base64url of a JSON array.

A device id is unique within the connector, a channel id within its device, and a group id among the groups.

## Temporal types

Values are points or intervals:

- A **point** is a value at a moment, like a meter reading: `{ "time": "2026-06-09T12:15:00Z", "value": 4712.3 }`.
- An **interval** is a value over a span, like the consumption of 15 minutes: `{ "startTime": "2026-06-09T12:00:00Z", "endTime": "2026-06-09T12:15:00Z", "value": 42.5 }`.

A channel sets `temporalType` when its register fixes it. Here, readings of `cumulative` registers are `point`s, and the values of `per_period` registers, like the consumption of each quarter hour or the good parts, are `interval`s.

A channel leaves `temporalType` out when its values can be either, like the average power of each 15 minutes or the average outdoor temperature of each hour: each is the average over its interval, or a value at the end of it. The user then chooses when importing the channel, and the heartbeat hands out the mapping with the `temporalType` the user chose. The connector sends the values in that shape: the intervals as they are, or each interval as a point at its end, once it was complete (see [`readValues`](src/values.ts)).

## Cadence and data origin

- **`cadenceSeconds`** is how often new values of a channel arrive in the source system, in seconds. Here, it is the meter's reading interval: 900 for the meters read every 15 minutes, 3600 for the weather station, and 86400 for the gas meter, whose readings arrive once a day. ecorize expects new values at this pace, and tells the user when a data source's values are overdue. The cadence can differ from how far apart the values are: a system that receives the values of each 15 minutes once a night has a cadence of 86400. Leave it out when values don't arrive at a regular pace: ecorize then detects it from how they arrive.
- **`dataOrigin`** is how the values of a channel came about: `measured`, `estimated` or `calculated`. Every channel needs one. Most here are `measured`. The energy of the heating gas is `calculated` by the meter system from the gas volume, and the outdoor lighting, which has no meter of its own, is `estimated` from its connected load. The data source takes the origin, and so does every value ecorize calculates from it, so reports can tell measured data from estimates. A channel's origin is meant to stay the same: values that came about otherwise are another channel.

## Windows and the window rule

The connector sends the values of a mapping one window at a time, 31 days at most per request ([`syncMapping`](src/values.ts)):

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

- `window` is the stretch of time the connector read. It is required, also when the source has no values in it: `to` tells ecorize how far the connector has looked, and the next heartbeat hands it out as the mapping's `checkedUntil`. ecorize shows it as "Fetched until".
- `values` are every value the source has in the window, in the shape of the mapping's `temporalType`, which the request repeats. They must lie within the window.
- `status` is `in_sync` when the window reaches the present, and `catching_up` while there's more to send.
- `clearWindow` makes the window replace what ecorize has in it. See [the next sections](#replacing-a-window-clearwindow-and-onconflict).

**Where a window starts.** Each cycle, the first window of a mapping starts at ([`windowStart`](src/values.ts)):

```
from = max(requestedFrom, newestValueAt, checkedUntil − reading interval − 1 day)
```

leaving out `newestValueAt` and `checkedUntil` while they are `null`. In words: continue at the newest value sent, but look back at most a day and a reading interval before how far the connector already looked, and never before the time the user wants the values from.

**Where it ends.** `to = min(from + 31 days, now)`. When `to` reached the present, the mapping is in sync until the next cycle. Otherwise the window is sent with `catching_up`, and the next window starts right away at its `to`. To keep one long history from holding up the newest values of the other mappings, or the heartbeat, the example sends at most four windows per mapping in a cycle, starts with the mappings that got furthest, and stops when the next heartbeat is due.

How the rule plays out:

| Situation                                                          | `from`                                                                  |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| The first sync: no values sent yet                                 | `requestedFrom`                                                         |
| Steady state: values arrive as they're measured                    | `newestValueAt`, about where the last window ended                      |
| A reading that arrives late, like the gas meter's                  | `newestValueAt`, the last reading, until the late one is there          |
| No values for more than a day, like a meter that was off           | A day and a reading interval before `checkedUntil`                      |
| A user changes the mapping, like moving "Fetch new data from" back | `requestedFrom`: ecorize removes the values and starts the mapping over |

When a user changes a mapping, ecorize removes the values of its data source, raises its `revision`, and hands it out with `checkedUntil` and `newestValueAt` set back to `null`: the rule then starts at the new `requestedFrom`, like a first sync.

## Late values and gaps

Values often reach the source system late. The gas meter here is read at midnight, but its reading only reaches the meter database the next morning at 06:00. Between midnight and 06:00, the connector looks past midnight and finds nothing new. A connector that simply continued at the end of its last window would never look at midnight again, and miss the reading.

That's why a window starts at the newest value sent rather than at the end of the last window: until the reading of midnight is there, every window starts at the reading of the midnight before, and so finds the new reading once it arrives. The windows that looked past midnight without it did no harm, since [a window replaces itself](#replacing-a-window-clearwindow-and-onconflict). The same goes for the gas energy, a daily interval that only exists once the day's volume is known.

Starting at the newest value alone would go wrong for a meter that delivers nothing for a long time, like one that was switched off for a month, or the offline canteen meter if it had readings once: every cycle would read the whole gap again, and more each time. So the window starts at most a day and a reading interval before how far the connector already looked. In ecorize, a stretch of at least two cadences without values after the newest one shows as such, and a mapping that never got a value shows "No values from the source system".

The price: a value that reaches the meter database more than a day after the connector looked past its time isn't sent. If your system can be later than that, like a data logger that uploads once a week, raise `LATE_VALUES_MS` in [`values.ts`](src/values.ts) to how late it can be. A larger look-back costs a larger window to read and send each cycle, nothing else.

## Replacing a window: clearWindow and onConflict

With `clearWindow`, ecorize first removes the values the data source has in the window, and then stores the values sent. A window sent again therefore replaces itself, which makes every request safe to repeat:

- A request that timed out, or whose answer got lost, can simply be sent again. Nothing is ever stored twice.
- A reading the meter system corrected is sent with the next window that covers it, and replaces the old one.
- A value the source no longer has disappears from ecorize too, as the window sent without it replaces it.

So the values of a window must be exactly the values the source has in it:

- **Intervals**: `"clearWindow": true` removes the intervals that lie within the window, those that start at `from` or later and end at `to` or earlier. The connector sends the same: the intervals within the window.
- **Points**: `"clearWindow": { "from": "inclusive", "to": "inclusive" }` removes the points in the window, with a point exactly at `from` or `to` included. The connector reads the same: `time >= from AND time <= to`. Both ends are included so the reading at `requestedFrom` is part of the first window. A window then starts at the newest reading, which it sends again: it replaces itself, which changes nothing. Use `"exclusive"` for an end your source doesn't include.

`onConflict` says what ecorize does when a value collides with one the data source already has outside of what `clearWindow` removed: intervals collide when they overlap, points when they are at the same time.

- `reject`, the default: ecorize answers 409 and stores nothing of the request.
- `keep`: ecorize keeps the value it has and leaves out the new one.
- `overwrite`: ecorize removes the value it has and stores the new one.

With `clearWindow`, nothing in the window is left to collide with, so the example leaves `onConflict` out. Use `keep` or `overwrite` when your connector can't send whole windows, like when the source only tells what's new since the last request: then `clearWindow` would remove values that the request doesn't send again.

ecorize answers with what it did:

<!-- response: POST /connector/mappings/{id}/values -->

```json
{ "ignored": false, "ingested": 2, "skipped": 0, "removed": 1 }
```

`ingested` values were stored, `skipped` were left out as `onConflict` was `keep`, and `removed` values of the data source were replaced. Here, the reading of 11:45 that the window sent again.

## Revisions and ignored

Each mapping the heartbeat hands out has a `revision`. It goes up when a user changes the mapping, like its channel or "Fetch new data from", which removes the values of its data source. The connector sends the revision back with the values and errors of the mapping.

When a user changed the mapping between the heartbeat and the request, the revision is out of date: the values were read for the mapping as it was. ecorize stores nothing and answers `"ignored": true` (with `ingested`, `skipped` and `removed` all 0). The connector then stops sending that mapping in this cycle, and the next heartbeat hands it out as it is now. An error report with an out-of-date revision is ignored the same way.

## Statuses

- **The source**, in the heartbeat: `ok` when the connector reaches its system, or why not: `error_connection_failed`, `error_auth_failed` or `error_other`, with a `message`. ecorize shows it with the connector.
- **A mapping**, with each window: `in_sync` when the window reaches the present, and `catching_up` while there's more to send. ecorize shows the mapping as in sync or catching up, with how far the connector has looked ("Fetched until").
- **Overdue values**: with `in_sync`, the time from `to` until the request is how far your connector stays behind the present on purpose. ecorize allows for it when it judges, with the channel's cadence, whether a data source's values are overdue. So if your source needs time to finish recording, like a day, only look up to then: the wait doesn't count against you. Windows with `catching_up` don't change it, so a data source still turns overdue while the connector catches up after an outage.
- **The software**, in the heartbeat: here `ecorize-connector-example` and the version from `package.json`.

## Errors and messages

Nobody reads the logs of a connector that runs in a corner of a network. So everything a user could fix goes to ecorize, with a message that says what is wrong. ecorize shows the message as it is, in whatever language the connector writes it, until the status changes. A message has at most 2000 characters.

**The system can't be reached at all**: say so in the heartbeat, with the source status and its message:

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

Don't report each mapping as failed then: the mappings aren't the problem, and failures pause them (see below). The example sends no values while its database can't be opened.

**The inventory can't be read**, or ecorize refused it: report it instead of the inventory. ecorize keeps the last inventory, and shows the message with the connector:

<!-- request: POST /connector/inventory/errors -->

```json
{
  "status": "error_other",
  "message": "The inventory can't be read from the meter database: no such table: registers"
}
```

**The values of a mapping can't be read**, or ecorize refused them: report it with the mapping's revision. Use `error_not_found` when the system doesn't have the channel (anymore), `error_rejected` when ecorize refused the values (400 or 409), and `error_other` otherwise, like for the offline canteen meter:

<!-- request: POST /connector/mappings/{id}/errors -->

```json
{
  "revision": 3,
  "status": "error_other",
  "message": "Meter 1ESY1160093316 is offline: Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt."
}
```

Both error reports are answered with 204 and no body.

**After three failures of a mapping in a row, ecorize pauses it:** the heartbeat leaves it out until a user retries it or changes it in ecorize. A window sent successfully resets the count. So import a channel of the canteen meter: after three heartbeats it shows as failed, with the meter's message.

How the example handles the answers of ecorize:

| Answer                  | What the example does                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `INVALID_REQUEST`   | Logs every issue with its path. For values, reports `error_rejected`; for the inventory, an inventory error. Sending the same again won't help. |
| 401 `UNAUTHORIZED`      | The API key is missing or wrong. Logs a hint to check `ECORIZE_API_KEY`, and waits before the next cycle.                                       |
| 403 `CONNECTOR_UNKNOWN` | The API key doesn't belong to a connector. Logs a hint, and waits before the next cycle.                                                        |
| 404 `MAPPING_UNKNOWN`   | A user deleted the mapping. Forgets it; the next heartbeat no longer hands it out.                                                              |
| 409 `CONFLICT`          | The values collide with values the data source has. Reports `error_rejected`.                                                                   |
| 429, 5xx, no answer     | ecorize can't answer now. Waits twice as long after each failed cycle, up to five minutes, and at least the `Retry-After` of a 429.             |

When ecorize refuses a window, the connector doesn't send a later window instead, as that would skip the refused values: the mapping stays where it was, and the user sees why.

## Validating with the dry run

ecorize checks every request completely. A request with problems changes nothing, and is answered with 400 and every problem, each with where it is:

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

While you build your connector, let ecorize check your inventory without storing it: `PUT /api/v1/connector/inventory?dryRun=true` checks it exactly like a real push, and changes nothing in ecorize. `node --run check-inventory` does that with the inventory of the meter database:

```
$ node --run check-inventory
ecorize accepts the inventory: 7 groups, 12 devices, 21 channels. Nothing was stored.
```

Its answer is the same as for a real push, with `"stored": false`.

What ecorize checks, among others: ids are unique and refer to groups and devices that exist, groups aren't inside themselves, keys of kinds and attributes are a letter followed by letters, digits or underscores, every kind and attribute used is declared in the schema and its values fit its type, every channel has a data origin. For values: the window doesn't end before it starts, times are in UTC, intervals end after they start and don't overlap, and with `clearWindow`, the values lie in the window.

## API reference

The reference of the connector protocol, with every field and answer, is at [https://api.ecorize.com/api/v1/docs](https://api.ecorize.com/api/v1/docs), and its OpenAPI document at [https://api.ecorize.com/api/v1/openapi.json](https://api.ecorize.com/api/v1/openapi.json). If you like, generate a client for your language from the OpenAPI document, with a generator like OpenAPI Generator. The example doesn't, to show the plain requests.

Version 1 of the protocol only changes in ways that keep connectors working: answers may get new fields, and requests new optional ones.

## Building your own connector: a checklist

Start from this example, and replace what reads the meter database with what reads your system.

**Replace:**

- [`src/meter-database.ts`](src/meter-database.ts): connect to your system, and tell the heartbeat whether that worked (`ok`, or `error_connection_failed`, `error_auth_failed`, `error_other` with a message), with your system's name and version.
- [`readInventory`](src/inventory.ts): your groups, devices and channels, and the schema of their kinds and attributes.
- The channel lookup in [`syncMapping`](src/values.ts) and [`readValues`](src/values.ts): read the values of a channel in a window, exactly the ones `clearWindow` removes.
- `name` and `version` in [`package.json`](package.json), which the heartbeat reports as your connector's software.
- The simulator, which you don't need.

**Keep:** the loop in [`connector.ts`](src/connector.ts), [`ecorize.ts`](src/ecorize.ts), [`heartbeat.ts`](src/heartbeat.ts), [`errors.ts`](src/errors.ts), and in [`values.ts`](src/values.ts) the window rule, the windows of 31 days, `clearWindow` and the statuses.

**Check:**

- [ ] The ids of devices and channels are your system's own keys, and never change.
- [ ] Every channel has a `dataOrigin`, and a `temporalType` and `cadenceSeconds` when your system fixes them.
- [ ] The values of a window are exactly the values your system has in it, so that `clearWindow` replaces the window.
- [ ] Times are sent in UTC, like `2026-06-09T12:00:00Z`. Convert local times of your system with their time zone, and mind the switch to and from daylight saving time.
- [ ] A late value is still sent: check how late your system can be, and set the look-back to match.
- [ ] Everything a user could fix is reported to ecorize, with a message that says what's wrong. Messages never contain passwords or the API key.
- [ ] The heartbeat goes out on time, also while the connector catches up on a long history.
- [ ] `node --run check-inventory`, or your own dry run, is accepted by ecorize.
- [ ] The connector runs as a service that starts with the machine and restarts after a crash, like a systemd service, a Windows service or a Docker container with `--restart unless-stopped`.
- [ ] The machine reaches `https://api.ecorize.com` over HTTPS. If your network needs a proxy, Node 24 uses the `HTTPS_PROXY` variable when `NODE_USE_ENV_PROXY=1` is set.
- [ ] The API key is kept like a password: in a settings file only the service can read, never in the code.

## Checks

```sh
pnpm install          # Only the tools for the checks: TypeScript, oxlint, oxfmt, Vitest.
node --run typecheck
node --run lint
node --run format:check
node --run test
```

## Contributing

Issues and pull requests are welcome. This repository is published from ecorize's own repository, where the example connector is developed together with ecorize and its tests: we apply a pull request there, and it appears here with the next update, with you as its co-author.

## License

[Apache License 2.0](LICENSE). See [`NOTICE`](NOTICE). You may use the code of the example connector to build your own connector, also one you don't publish.
