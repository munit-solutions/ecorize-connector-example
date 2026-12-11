# ecorize-Beispiel-Connector

[English version](README.md)

Ein Connector liest ein System in Ihrem Netzwerk, etwa eine Zählerdatenbank, und sendet, was er liest, an ecorize. Dieser liest die Zählerdatenbank eines fiktiven metallverarbeitenden Werks, die ein Simulator anlegt und laufend füllt. Er ist ein vollständiger, lauffähiger Connector, geschrieben, um gelesen zu werden: Nutzen Sie ihn als Anleitung, um Ihren eigenen Connector auf dem Connector-Protokoll von ecorize zu bauen.

Er verwendet nichts als `fetch` und SQL. Jede Anfrage an ecorize ist offen sichtbar, sodass Sie dasselbe in jeder Programmiersprache tun können. Zur Laufzeit hat er keine Abhängigkeiten: Node führt seine TypeScript-Dateien so aus, wie sie sind.

## Inhalt

- [Was ein Connector ist](#was-ein-connector-ist)
- [Das Protokoll im Überblick](#das-protokoll-im-überblick)
- [In 5 Minuten mit ecorize verbinden](#in-5-minuten-mit-ecorize-verbinden)
- [Den Code lesen](#den-code-lesen)
- [Die Zählerdatenbank](#die-zählerdatenbank)
- [Der Heartbeat](#der-heartbeat)
- [Von der Datenbank zum Inventar](#von-der-datenbank-zum-inventar)
- [IDs](#ids)
- [Zeitliche Typen](#zeitliche-typen)
- [Kadenz und Datenherkunft](#kadenz-und-datenherkunft)
- [Zeitfenster und die Fensterregel](#zeitfenster-und-die-fensterregel)
- [Verspätete Werte und Lücken](#verspätete-werte-und-lücken)
- [Ein Zeitfenster ersetzen: clearWindow und onConflict](#ein-zeitfenster-ersetzen-clearwindow-und-onconflict)
- [Revisionen und ignored](#revisionen-und-ignored)
- [Status](#status)
- [Fehler und Nachrichten](#fehler-und-nachrichten)
- [Mit dem Probelauf prüfen](#mit-dem-probelauf-prüfen)
- [API-Referenz](#api-referenz)
- [Den eigenen Connector bauen: eine Checkliste](#den-eigenen-connector-bauen-eine-checkliste)
- [Prüfungen](#prüfungen)
- [Mitwirken](#mitwirken)
- [Lizenz](#lizenz)

## Was ein Connector ist

Ein Connector ist ein kleines Programm, das in Ihrem Netzwerk läuft, neben dem System, das er liest: einer Zählerdatenbank, einer Gebäudeleittechnik, einem Datenlogger. Er sendet, was dieses System bietet, an ecorize, die Energiemanagement-Software.

- **Sie legen ihn zuerst in ecorize an.** Öffnen Sie in ecorize Einstellungen → Connectoren und erstellen Sie einen Connector. ecorize zeigt den API-Schlüssel des Connectors einmal an: Kopieren Sie ihn. Der Connector sendet ihn mit jeder Anfrage, und mehr braucht er nicht, um sich auszuweisen.
- **Er läuft bei Ihnen und sendet nur.** Der Connector ruft ecorize über HTTPS auf, ecorize ruft den Connector nie auf. Er braucht keinen offenen Port, kein VPN und keine Firewall-Regel für eingehende Verbindungen, nur ausgehendes HTTPS zu ecorize.
- **Er kennt nur seine Verbindungen.** Der Connector weiß, wo ecorize ist, kennt seinen API-Schlüssel und weiß, wie er sein System erreicht. Alles andere, etwa welche Kanäle ab wann importiert werden, wählen die Nutzer in ecorize. Der Connector erfährt es aus dem Heartbeat.

Die Begriffe, die im Folgenden vorkommen:

- **Inventar**: alles, was das System bietet, als **Gruppen** (etwa Standorte und Gebäude), **Geräte** (etwa Zähler) und **Kanäle** (die Wertereihen, die ein Gerät bietet, etwa die Zählerstände seines Energieregisters). Der Connector überträgt es, und Nutzer wählen in ecorize Kanäle daraus.
- **Datenquelle**: wo ecorize Werte speichert. Importiert ein Nutzer einen Kanal, legt ecorize eine Datenquelle mit einer **Connector-Zuordnung** an, die der Connector mit den Werten des Kanals füllt, ab dem Zeitpunkt, den der Nutzer gewählt hat („Neue Daten abrufen ab“ in ecorize).
- **Heartbeat**: die Anfrage, die der Connector etwa jede Minute sendet. Sie zeigt ecorize, dass der Connector läuft und ob er sein System erreicht, und ihre Antwort sagt dem Connector, was zu tun ist.

## Das Protokoll im Überblick

```mermaid
sequenceDiagram
    participant D as Zählerdatenbank
    participant C as Connector
    participant E as ecorize

    loop Jedes Heartbeat-Intervall
        C->>D: Datenbank öffnen
        C->>E: POST /connector/heartbeat<br/>software, heartbeatIntervalSeconds, source
        E-->>C: mappings, refreshInventory
        opt Gerade gestartet, oder refreshInventory ist true
            C->>D: Orte, Zähler, Register lesen
            C->>E: PUT /connector/inventory
        end
        loop Für jede Zuordnung, Zeitfenster für Zeitfenster
            C->>D: Werte im Zeitfenster lesen
            C->>E: POST /connector/mappings/{id}/values<br/>revision, window, values, clearWindow, status
        end
    end
    Note over C,E: Was fehlschlägt, wird gemeldet: POST /connector/inventory/errors<br/>oder POST /connector/mappings/{id}/errors
```

| Anfrage                                       | Wann                                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/connector/heartbeat`            | Wenn der Connector startet, und dann in jedem Heartbeat-Intervall.                                          |
| `PUT /api/v1/connector/inventory`             | Wenn der Connector startet, und wenn der Heartbeat `refreshInventory: true` antwortet.                      |
| `POST /api/v1/connector/inventory/errors`     | Statt des Inventars, wenn es nicht gelesen werden kann oder ecorize es abgelehnt hat.                       |
| `POST /api/v1/connector/mappings/{id}/values` | Für jede Zuordnung, die der Heartbeat ausgibt, ein Zeitfenster mit Werten nach dem anderen.                 |
| `POST /api/v1/connector/mappings/{id}/errors` | Statt der Werte, wenn die Werte einer Zuordnung nicht gelesen werden können oder ecorize sie abgelehnt hat. |

Jede Anfrage trägt den API-Schlüssel als Bearer-Token: `Authorization: Bearer <API-Schlüssel>`. Zeiten sind ISO-8601-Zeitstempel in UTC, etwa `2026-06-09T12:00:00Z` oder `2026-06-09T12:00:00.000Z`.

## In 5 Minuten mit ecorize verbinden

Sie brauchen Node 24.11 oder neuer und einen Connector in ecorize mit seinem API-Schlüssel (Einstellungen → Connectoren → Connector erstellen).

```sh
cp .env.example .env
# Setzen Sie in .env ECORIZE_API_KEY auf den API-Schlüssel des Connectors.
# ECORIZE_URL ist schon https://api.ecorize.com.

node --run simulate          # In einem Terminal: legt meters.db an und fügt laufend Werte hinzu.
node --run check-inventory   # Optional: lässt ecorize das Inventar prüfen, ohne es zu speichern.
node --run start             # In einem anderen Terminal: der Connector.
```

Der Simulator schreibt zuerst die Historie vom 1. Januar des Vorjahres bis jetzt, was einige Sekunden dauert, und fügt dann jeden neuen Wert hinzu, sobald seine Zeit vorbei ist. Der Connector sendet alle 60 Sekunden einen Heartbeat und überträgt das Inventar, sobald er startet:

```
2026-06-09T12:00:30.112Z info Connector starting ecorize=https://api.ecorize.com database=./meters.db heartbeatIntervalSeconds=60
2026-06-09T12:00:30.410Z info Heartbeat sent source=ok mappings=0 refreshInventory=true
2026-06-09T12:00:30.655Z info Inventory pushed groups=7 devices=12 channels=21
```

In ecorize ist der Connector nun online, mit den Zählern des Werks. Importieren Sie einige seiner Kanäle in Datenquellen und wählen Sie, ab wann. Innerhalb der nächsten Minute beginnt der Connector, ihre Werte zu senden, und holt die Historie in Zeitfenstern von 31 Tagen auf.

| Variable                     | Standard      |                                                            |
| ---------------------------- | ------------- | ---------------------------------------------------------- |
| `ECORIZE_URL`                |               | Wo die API von ecorize ist: `https://api.ecorize.com`.     |
| `ECORIZE_API_KEY`            |               | Der API-Schlüssel des Connectors.                          |
| `DATABASE_PATH`              | `./meters.db` | Die Zählerdatenbank, für den Simulator und den Connector.  |
| `HEARTBEAT_INTERVAL_SECONDS` | `60`          | Wie oft der Connector einen Heartbeat sendet, in Sekunden. |

Die Skripte starten Node mit `--disable-warning=ExperimentalWarning`, da Node 24 `node:sqlite` noch experimentell nennt und bei jedem Start davor warnen würde, und mit `--env-file-if-exists=.env`, das die Variablen aus `.env` liest.

## Den Code lesen

Lesen Sie den Connector in dieser Reihenfolge:

1. [`src/main.ts`](src/main.ts): liest die Einstellungen, startet den Connector und beendet ihn mit Strg+C.
2. [`src/connector.ts`](src/connector.ts): die Schleife. In jedem Heartbeat-Intervall läuft ein Durchlauf: Heartbeat, Inventar, Werte. Nach Fehlern wartet sie jedes Mal länger.
3. [`src/ecorize.ts`](src/ecorize.ts): die einzige Stelle, die mit ecorize spricht, ein einfaches `fetch` mit dem API-Schlüssel.
4. [`src/meter-database.ts`](src/meter-database.ts): öffnet die Zählerdatenbank, nur lesend, und sagt dem Heartbeat, ob das geklappt hat.
5. [`src/heartbeat.ts`](src/heartbeat.ts): Schritt 1, der Heartbeat.
6. [`src/inventory.ts`](src/inventory.ts): Schritt 2, das Inventar.
7. [`src/values.ts`](src/values.ts): Schritt 3, die Werte: die Fensterregel, `clearWindow`, Status, Punkte und Intervalle.
8. [`src/errors.ts`](src/errors.ts): Schritt 4, ecorize mitteilen, was schiefging.

Nicht Teil des Connectors:

- [`src/check-inventory.ts`](src/check-inventory.ts): der Probelauf des Inventars.
- [`src/simulator`](src/simulator): spielt Ihr Zählersystem. Er legt die Zählerdatenbank an und fügt laufend Werte hinzu. Jeder Wert ist eine Funktion seiner Zeit, sodass dieselbe Zeit immer denselben Wert bekommt.

## Die Zählerdatenbank

Die Zählerdatenbank ist eine SQLite-Datei, `meters.db`. Öffnen Sie sie mit einem beliebigen SQLite-Werkzeug, um sich umzusehen. Zeiten sind Unix-Zeiten in Sekunden, in UTC: `datetime(time, 'unixepoch')` zeigt sie als Datum.

| Tabelle     | Spalten                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `locations` | `id`, `parent_id`, `name`, `kind`: `site`, `building`, `distribution_board` oder keine                                                                                                                                                                       |
| `meters`    | `id` (die Zählernummer), `location_id`, `name`, `medium`, `manufacturer`, `serial_number`, `ct_ratio`, `rated_current`, `calibrated`, `calibration_due`, `installed_at`, `reading_interval` (Sekunden), `status` (`online` oder `offline`), `status_message` |
| `registers` | `meter_id`, `id` (die OBIS-Kennzahl oder der eigene Code des Registers), `name`, `unit`, `kind`, `origin`, `obis_code`                                                                                                                                       |
| `readings`  | `meter_id`, `register_id`, `time`, `value`: die Zählerstände der `cumulative`-Register                                                                                                                                                                       |
| `intervals` | `meter_id`, `register_id`, `start_time`, `end_time`, `value`: die Werte der `per_period`- und `average`-Register                                                                                                                                             |

Das `kind` eines Registers sagt, was seine Werte sind: `cumulative`-Register haben Zählerstände, die nur steigen, `per_period`-Register haben, was jeder Zeitraum verbraucht oder erzeugt hat, und `average`-Register den Mittelwert jedes Zeitraums. Sein `origin` sagt, wie sie zustande kamen: vom Zähler `measured` (gemessen), `estimated` (geschätzt) oder aus anderen Werten `calculated` (berechnet).

Das Werk Nord hat zwei Produktionshallen mit Zweischichtbetrieb an Werktagen, eine Druckluftstation, ein Verwaltungsgebäude mit Kantine und eine Gasheizung:

```
Werk Nord (Standort)
├── Gaszähler Heizung                     7-0:3.0.0 Volumen, täglich abgelesen; WAERMEMENGE Energie je Tag, berechnet
├── Außenbeleuchtung Hof (virtueller Zähler) SCHAETZWERT Energie je 15 Minuten, geschätzt
├── Niederspannungshauptverteilung NSHV (Unterverteilung)
│   └── Hauptzähler Einspeisung           1.8.0 Zählerstände, 1.29.0 Verbrauch, 1.4.0 Leistung, 13.7.0 Leistungsfaktor
├── Halle 1 (Gebäude)
│   ├── BDE-Terminal Halle 1              GUT Gutteile je 15 Minuten
│   ├── Unterverteilung UV 1.2 (Unterverteilung)
│   │   └── Halle 1 Fertigung             1.8.0, 1.29.0
│   └── Druckluftzentrale (ohne Art)
│       ├── Druckluftstation Kompressoren 1.8.0, 1.29.0
│       └── Druckluft Netzeinspeisung     V Volumen, Q Volumenstrom
├── Halle 2 (Gebäude)
│   └── Halle 2 Montage                   1.8.0, 1.29.0
└── Verwaltungsgebäude (Gebäude)
    ├── Verwaltungsgebäude                1.8.0, 1.29.0
    ├── Kantine (Funkmodul gestört)       1.8.0, offline
    └── Wetterstation Dach                TA Außentemperatur, stündlich
Messkoffer 2 – Absauganlage Halle 2       1.4.0 Leistung (ein mobiler Logger, ohne Ort)
```

Die Daten erzählen eine Geschichte, damit die Auswertungen in ecorize etwas zeigen:

- Die Hallen folgen der Produktion: zwei Schichten an Werktagen, einige Samstagsschichten, eine niedrige Grundlast am Wochenende und eine Pause zwischen Weihnachten und Neujahr. Halle 1 verbraucht Strom im Verhältnis zu den Gutteilen, die das BDE-Terminal zählt.
- Die Druckluftstation verbraucht am Wochenende fast die Hälfte ihres Stroms an Werktagen: Das Netz hat Leckagen.
- Das Verwaltungsgebäude verbraucht Strom während der Bürozeiten, und an heißen Nachmittagen mehr für die Kühlung.
- Das Heizgas folgt der Außentemperatur der Wetterstation: Je kälter der Tag, desto mehr Gas. Das Zählersystem berechnet seine Energie aus dem Volumen, mit dem Brennwert des Gases.
- Die Außenbeleuchtung des Hofs hat keinen eigenen Zähler: Das Zählersystem schätzt ihren Verbrauch aus ihrer Anschlussleistung, 9 kW, solange es dunkel ist.
- Der Hauptzähler misst alles dahinter, dazu die Kantine, die Außenbeleuchtung und was sonst keinen eigenen Zähler hat.
- Die Zählerstände eines Zählers sind genau die Summe seines Verbrauchs und steigen nur.

Der Kantinenzähler ist absichtlich gestört: Sein Funkmodul antwortet nicht, daher hat die Datenbank keine Werte von ihm. Importieren Sie einen seiner Kanäle, um zu sehen, wie ecorize eine fehlschlagende Zuordnung zeigt.

## Der Heartbeat

Jeder Durchlauf beginnt mit dem Heartbeat ([`sendHeartbeat`](src/heartbeat.ts)). Er nennt die Software des Connectors und ihre Version, wie oft er einen Heartbeat sendet und ob er sein Quellsystem erreicht:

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

- `software.name` bleibt über die Versionen Ihres Connectors gleich, und `version` unterscheidet sie. ecorize zeigt beides beim Connector.
- `heartbeatIntervalSeconds` sagt ecorize, wann der nächste Heartbeat zu erwarten ist. Nach drei verpassten Heartbeats zeigt ecorize den Connector als offline.
- `source` sagt, ob der Connector sein System erreicht, mit Name und Version des Systems, wenn der Connector sie kennt. Unter [Fehler und Nachrichten](#fehler-und-nachrichten) steht, was gilt, wenn nicht.

ecorize antwortet mit den Zuordnungen, für die Werte zu senden sind, und ob es das Inventar haben möchte:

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

Eine Zuordnung (`mapping`) ist ein Kanal, den ein Nutzer importiert hat: `deviceId` und `channelId` sind die IDs aus Ihrem Inventar. `requestedFrom` ist der Zeitpunkt, ab dem der Nutzer die Werte möchte, `checkedUntil` ist, wie weit der Connector bisher nachgesehen hat, und `newestValueAt` ist das Ende des neuesten Werts, den er gesendet hat: [die Fensterregel](#zeitfenster-und-die-fensterregel) nutzt alle drei. `temporalType` und `revision` sind weiter unten erklärt.

Lesen Sie nur die Felder, die Sie brauchen: Spätere Versionen von ecorize können einer Antwort Felder hinzufügen, und Ihr Connector sollte sie ignorieren.

## Von der Datenbank zum Inventar

[`readInventory`](src/inventory.ts) macht aus den Tabellen das Inventar: aus Orten Gruppen, aus Zählern Geräte und aus Registern Kanäle. Das Inventar besteht aus flachen Listen, die über IDs aufeinander verweisen. Hier ist ein Teil des Inventars des Beispiels, mit einigen seiner Attribute. Es ist für sich ein vollständiges Inventar: Jede ID, auf die es verweist, ist darin enthalten.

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

- **Gruppen** verschachteln sich über `parentId` bis zu 32 Ebenen tief; auf der obersten Ebene ist `parentId` `null`. Eine Gruppe kann eine `kind` (Art) haben, eine der `groupKinds` des Schemas. Die Druckluftzentrale, ein Raum, hat keine.
- **Geräte** sind in einer Gruppe oder auf der obersten Ebene mit `groupId: null`, wie der mobile Logger. Importiert ein Nutzer die Kanäle eines Geräts, legt ecorize ihre Datenquellen standardmäßig in einen Zähler, der nach dem Gerät benannt ist.
- **Kanäle** gehören zu einem Gerät. `unit` ist die Einheit ihrer Werte, etwa `kWh`: Die Datenquelle bekommt die Einheit des Unternehmens mit genau diesem Namen. Einheiten, die ecorize noch nicht kennt, etwa `Nm³`, wählt der Nutzer beim Importieren. Ein Kanal ohne Einheit, wie der Leistungsfaktor, lässt sie weg. `temporalType`, `cadenceSeconds` und `dataOrigin` erklären die nächsten Abschnitte.
- **Das Schema** deklariert einmal die Arten von Gruppen und die Attribute von Geräten und Kanälen, mit einer Bezeichnung in jeder Sprache. ecorize zeigt die Attribute als Spalten, damit Nutzer Kanäle unterscheiden können. Ein Attribut ist ein `string`, eine `number` (mit optionaler `unit`), ein `boolean`, ein `date` (ein ISO-8601-Datum wie `2029-12-31`, überall derselbe Tag), ein `datetime` (ein ISO-8601-Zeitstempel mit Offset) oder eine `duration` (eine Anzahl Sekunden). Ein Wert kann `null` sein, wenn er unbekannt ist, etwa wann der mobile Logger eingebaut wurde. Schlüssel sind ein Buchstabe, gefolgt von bis zu 63 Buchstaben, Ziffern oder Unterstrichen.
- **Namen** sind die des Quellsystems, in welcher Sprache es sie auch führt. Ein Name darf leer sein: ecorize zeigt dann einen Platzhalter.

ecorize antwortet, wie viele Gruppen, Geräte und Kanäle es gespeichert hat:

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

ecorize ersetzt mit jeder Übertragung das ganze Inventar, übertragen Sie es also immer vollständig. Zuordnungen von Kanälen, die nicht mehr darin sind, bleiben erhalten. Das Beispiel überträgt es, sobald es startet, da sich die Zählerdatenbank geändert haben kann, während es gestoppt war, und immer dann, wenn der Heartbeat mit `refreshInventory: true` danach fragt, etwa wenn ein Nutzer es in ecorize anfordert. Wenn Ihr System Ihnen sagt, wann es sich ändert, etwa wenn ein Zähler hinzukommt, können Sie es auch dann übertragen.

## IDs

Gruppen, Geräte und Kanäle haben je eine ID, die der Connector wählt. ecorize zerlegt, kürzt oder ändert sie nie: Jede Zeichenkette mit 1 bis 512 Zeichen funktioniert und wird exakt verglichen. Für ecorize ist eine ID undurchsichtig.

**Die ID eines Geräts oder Kanals darf sich nie ändern.** Eine Zuordnung verweist über die IDs seines Geräts und seine eigene auf ihren Kanal. Ändert sich eine ID, sieht ecorize einen neuen Kanal, und die Zuordnung des alten bekommt keine Werte mehr.

Verwenden Sie also die eigenen Schlüssel des Quellsystems, die gleich bleiben: hier die Zählernummer als ID des Geräts und die OBIS-Kennzahl oder den Code des Registers als ID des Kanals. Verwenden Sie nie eine Position in einer Liste oder einen Schlüssel, den eine Neuinstallation oder ein Import des Quellsystems neu nummeriert. Ist ein Kanal nur über mehrere Schlüssel eindeutig, fügen Sie sie zu einer ID zusammen, etwa `meter-17/1-0:1.8.0`, oder kodieren Sie sie, etwa als base64url eines JSON-Arrays.

Eine Geräte-ID ist innerhalb des Connectors eindeutig, eine Kanal-ID innerhalb ihres Geräts und eine Gruppen-ID unter den Gruppen.

## Zeitliche Typen

Werte sind Punkte oder Intervalle:

- Ein **Punkt** ist ein Wert zu einem Zeitpunkt, etwa ein Zählerstand: `{ "time": "2026-06-09T12:15:00Z", "value": 4712.3 }`.
- Ein **Intervall** ist ein Wert über eine Zeitspanne, etwa der Verbrauch von 15 Minuten: `{ "startTime": "2026-06-09T12:00:00Z", "endTime": "2026-06-09T12:15:00Z", "value": 42.5 }`.

Ein Kanal setzt `temporalType`, wenn sein Register ihn festlegt. Hier sind die Zählerstände der `cumulative`-Register `point`s, und die Werte der `per_period`-Register, etwa der Verbrauch jeder Viertelstunde oder die Gutteile, `interval`s.

Ein Kanal lässt `temporalType` weg, wenn seine Werte beides sein können, etwa die mittlere Leistung jeder Viertelstunde oder die mittlere Außentemperatur jeder Stunde: Jeder ist der Mittelwert über sein Intervall oder ein Wert an dessen Ende. Der Nutzer wählt dann beim Importieren des Kanals, und der Heartbeat gibt die Zuordnung mit dem gewählten `temporalType` aus. Der Connector sendet die Werte in dieser Form: die Intervalle, wie sie sind, oder jedes Intervall als Punkt an seinem Ende, sobald es vollständig war (siehe [`readValues`](src/values.ts)).

## Kadenz und Datenherkunft

- **`cadenceSeconds`** ist, wie oft neue Werte eines Kanals im Quellsystem ankommen, in Sekunden. Hier ist es das Ableseintervall des Zählers: 900 für die Zähler, die alle 15 Minuten abgelesen werden, 3600 für die Wetterstation und 86400 für den Gaszähler, dessen Zählerstände einmal am Tag ankommen. ecorize erwartet neue Werte in diesem Takt und sagt dem Nutzer, wenn die Werte einer Datenquelle überfällig sind. Die Kadenz kann sich davon unterscheiden, wie weit die Werte auseinanderliegen: Ein System, das die Werte jeder Viertelstunde einmal nachts erhält, hat eine Kadenz von 86400. Lassen Sie sie weg, wenn Werte nicht in einem regelmäßigen Takt ankommen: ecorize erkennt sie dann daran, wie sie ankommen.
- **`dataOrigin`** ist, wie die Werte eines Kanals zustande kamen: `measured` (gemessen), `estimated` (geschätzt) oder `calculated` (berechnet). Jeder Kanal braucht eine. Die meisten hier sind `measured`. Die Energie des Heizgases berechnet das Zählersystem aus dem Gasvolumen (`calculated`), und die Außenbeleuchtung, die keinen eigenen Zähler hat, wird aus ihrer Anschlussleistung geschätzt (`estimated`). Die Datenquelle übernimmt die Datenherkunft, und mit ihr jeder Wert, den ecorize daraus berechnet, sodass Berichte gemessene Daten von Schätzungen unterscheiden können. Die Datenherkunft eines Kanals soll gleich bleiben: Werte, die anders zustande kamen, sind ein anderer Kanal.

## Zeitfenster und die Fensterregel

Der Connector sendet die Werte einer Zuordnung Zeitfenster für Zeitfenster, höchstens 31 Tage pro Anfrage ([`syncMapping`](src/values.ts)):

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

- `window` ist die Zeitspanne, die der Connector gelesen hat. Es ist Pflicht, auch wenn die Quelle darin keine Werte hat: `to` sagt ecorize, wie weit der Connector nachgesehen hat, und der nächste Heartbeat gibt es als `checkedUntil` der Zuordnung aus. ecorize zeigt es als „Abgerufen bis“.
- `values` sind alle Werte, die die Quelle im Zeitfenster hat, in der Form des `temporalType` der Zuordnung, den die Anfrage wiederholt. Sie müssen im Zeitfenster liegen.
- `status` ist `in_sync`, wenn das Zeitfenster bis zur Gegenwart reicht, und `catching_up`, solange es mehr zu senden gibt.
- `clearWindow` lässt das Zeitfenster ersetzen, was ecorize darin hat. Siehe [die nächsten Abschnitte](#ein-zeitfenster-ersetzen-clearwindow-und-onconflict).

**Wo ein Zeitfenster beginnt.** In jedem Durchlauf beginnt das erste Zeitfenster einer Zuordnung bei ([`windowStart`](src/values.ts)):

```
from = max(requestedFrom, newestValueAt, checkedUntil − Ableseintervall − 1 Tag)
```

wobei `newestValueAt` und `checkedUntil` wegfallen, solange sie `null` sind. In Worten: beim neuesten gesendeten Wert weitermachen, aber höchstens einen Tag und ein Ableseintervall vor dem zurückblicken, wie weit der Connector schon nachgesehen hat, und nie vor dem Zeitpunkt beginnen, ab dem der Nutzer die Werte möchte.

**Wo es endet.** `to = min(from + 31 Tage, jetzt)`. Erreicht `to` die Gegenwart, ist die Zuordnung bis zum nächsten Durchlauf synchron. Sonst wird das Zeitfenster mit `catching_up` gesendet, und das nächste beginnt sofort bei seinem `to`. Damit eine lange Historie nicht die neuesten Werte der anderen Zuordnungen oder den Heartbeat aufhält, sendet das Beispiel höchstens vier Zeitfenster pro Zuordnung und Durchlauf, beginnt mit den Zuordnungen, die am weitesten sind, und hört auf, wenn der nächste Heartbeat fällig ist.

Wie die Regel sich auswirkt:

| Situation                                                                            | `from`                                                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Die erste Synchronisierung: noch keine Werte gesendet                                | `requestedFrom`                                                                |
| Normalbetrieb: Werte kommen an, wie sie gemessen werden                              | `newestValueAt`, etwa dort, wo das letzte Zeitfenster endete                   |
| Ein Zählerstand, der verspätet ankommt, wie der des Gaszählers                       | `newestValueAt`, der letzte Zählerstand, bis der verspätete da ist             |
| Keine Werte seit mehr als einem Tag, etwa ein abgeschalteter Zähler                  | Ein Tag und ein Ableseintervall vor `checkedUntil`                             |
| Ein Nutzer ändert die Zuordnung, etwa „Neue Daten abrufen ab“ auf ein früheres Datum | `requestedFrom`: ecorize entfernt die Werte und beginnt die Zuordnung von vorn |

Ändert ein Nutzer eine Zuordnung, entfernt ecorize die Werte ihrer Datenquelle, erhöht ihre `revision` und gibt sie mit `checkedUntil` und `newestValueAt` auf `null` zurückgesetzt aus: Die Regel beginnt dann beim neuen `requestedFrom`, wie bei einer ersten Synchronisierung.

## Verspätete Werte und Lücken

Werte erreichen das Quellsystem oft verspätet. Der Gaszähler hier wird um Mitternacht abgelesen, sein Zählerstand erreicht die Zählerdatenbank aber erst am nächsten Morgen um 06:00. Zwischen Mitternacht und 06:00 sieht der Connector über Mitternacht hinaus nach und findet nichts Neues. Ein Connector, der einfach am Ende seines letzten Zeitfensters weitermachte, sähe nie wieder bei Mitternacht nach und verpasste den Zählerstand.

Deshalb beginnt ein Zeitfenster beim neuesten gesendeten Wert statt am Ende des letzten Zeitfensters: Bis der Zählerstand von Mitternacht da ist, beginnt jedes Zeitfenster beim Zählerstand der Mitternacht davor und findet so den neuen, sobald er ankommt. Die Zeitfenster, die ohne ihn über Mitternacht hinaus nachsahen, haben nicht geschadet, denn [ein Zeitfenster ersetzt sich selbst](#ein-zeitfenster-ersetzen-clearwindow-und-onconflict). Dasselbe gilt für die Energie des Gases, ein tägliches Intervall, das es erst gibt, wenn das Volumen des Tages bekannt ist.

Nur beim neuesten Wert zu beginnen, ginge bei einem Zähler schief, der lange nichts liefert, etwa einem, der einen Monat lang abgeschaltet war, oder dem gestörten Kantinenzähler, hätte er einmal Zählerstände gehabt: Jeder Durchlauf läse die ganze Lücke erneut, und jedes Mal mehr. Daher beginnt das Zeitfenster höchstens einen Tag und ein Ableseintervall vor dem, wie weit der Connector schon nachgesehen hat. In ecorize wird eine Strecke von mindestens zwei Kadenzen ohne Werte nach dem neuesten als solche angezeigt, und eine Zuordnung, die nie einen Wert bekam, zeigt „Keine Werte aus dem Quellsystem“.

Der Preis: Ein Wert, der die Zählerdatenbank mehr als einen Tag erreicht, nachdem der Connector über seine Zeit hinaus nachgesehen hat, wird nicht gesendet. Wenn Ihr System später sein kann, etwa ein Datenlogger, der einmal pro Woche hochlädt, erhöhen Sie `LATE_VALUES_MS` in [`values.ts`](src/values.ts) darauf, wie spät es sein kann. Ein längerer Rückblick kostet in jedem Durchlauf ein größeres Zeitfenster zum Lesen und Senden, sonst nichts.

## Ein Zeitfenster ersetzen: clearWindow und onConflict

Mit `clearWindow` entfernt ecorize zuerst die Werte, die die Datenquelle im Zeitfenster hat, und speichert dann die gesendeten Werte. Ein erneut gesendetes Zeitfenster ersetzt sich also selbst, wodurch jede Anfrage gefahrlos wiederholt werden kann:

- Eine Anfrage, die in eine Zeitüberschreitung lief oder deren Antwort verloren ging, kann einfach erneut gesendet werden. Nichts wird je doppelt gespeichert.
- Ein Zählerstand, den das Zählersystem korrigiert hat, wird mit dem nächsten Zeitfenster gesendet, das ihn abdeckt, und ersetzt den alten.
- Ein Wert, den die Quelle nicht mehr hat, verschwindet auch aus ecorize, da das ohne ihn gesendete Zeitfenster ihn ersetzt.

Die Werte eines Zeitfensters müssen also genau die Werte sein, die die Quelle darin hat:

- **Intervalle**: `"clearWindow": true` entfernt die Intervalle, die im Zeitfenster liegen, also die, die bei `from` oder später beginnen und bei `to` oder früher enden. Der Connector sendet dieselben: die Intervalle im Zeitfenster.
- **Punkte**: `"clearWindow": { "from": "inclusive", "to": "inclusive" }` entfernt die Punkte im Zeitfenster, einschließlich eines Punkts genau bei `from` oder `to`. Der Connector liest dieselben: `time >= from AND time <= to`. Beide Enden gehören dazu, damit der Zählerstand bei `requestedFrom` Teil des ersten Zeitfensters ist. Ein Zeitfenster beginnt dann beim neuesten Zählerstand, den es erneut sendet: Er ersetzt sich selbst, was nichts ändert. Verwenden Sie `"exclusive"` für ein Ende, das Ihre Quelle nicht einschließt.

`onConflict` sagt, was ecorize tut, wenn ein Wert mit einem kollidiert, den die Datenquelle außerhalb dessen hat, was `clearWindow` entfernt hat: Intervalle kollidieren, wenn sie sich überlappen, Punkte, wenn sie zur selben Zeit sind.

- `reject`, der Standard: ecorize antwortet mit 409 und speichert nichts von der Anfrage.
- `keep`: ecorize behält den vorhandenen Wert und lässt den neuen weg.
- `overwrite`: ecorize entfernt den vorhandenen Wert und speichert den neuen.

Mit `clearWindow` bleibt im Zeitfenster nichts, womit etwas kollidieren könnte, daher lässt das Beispiel `onConflict` weg. Verwenden Sie `keep` oder `overwrite`, wenn Ihr Connector keine ganzen Zeitfenster senden kann, etwa wenn die Quelle nur sagt, was seit der letzten Anfrage neu ist: Dann entfernte `clearWindow` Werte, die die Anfrage nicht erneut sendet.

ecorize antwortet, was es getan hat:

<!-- response: POST /connector/mappings/{id}/values -->

```json
{ "ignored": false, "ingested": 2, "skipped": 0, "removed": 1 }
```

`ingested` Werte wurden gespeichert, `skipped` wurden weggelassen, weil `onConflict` `keep` war, und `removed` Werte der Datenquelle wurden ersetzt. Hier der Zählerstand von 11:45, den das Zeitfenster erneut gesendet hat.

## Revisionen und ignored

Jede Zuordnung, die der Heartbeat ausgibt, hat eine `revision`. Sie steigt, wenn ein Nutzer die Zuordnung ändert, etwa ihren Kanal oder „Neue Daten abrufen ab“, was die Werte ihrer Datenquelle entfernt. Der Connector sendet die Revision mit den Werten und Fehlern der Zuordnung zurück.

Hat ein Nutzer die Zuordnung zwischen dem Heartbeat und der Anfrage geändert, ist die Revision veraltet: Die Werte wurden für die Zuordnung gelesen, wie sie war. ecorize speichert nichts und antwortet `"ignored": true` (mit `ingested`, `skipped` und `removed` jeweils 0). Der Connector sendet diese Zuordnung dann in diesem Durchlauf nicht weiter, und der nächste Heartbeat gibt sie so aus, wie sie jetzt ist. Eine Fehlermeldung mit veralteter Revision wird genauso ignoriert.

## Status

- **Die Quelle**, im Heartbeat: `ok`, wenn der Connector sein System erreicht, oder warum nicht: `error_connection_failed`, `error_auth_failed` oder `error_other`, mit einer `message`. ecorize zeigt ihn beim Connector.
- **Eine Zuordnung**, mit jedem Zeitfenster: `in_sync`, wenn das Zeitfenster bis zur Gegenwart reicht, und `catching_up`, solange es mehr zu senden gibt. ecorize zeigt die Zuordnung als „Synchron“ oder „Holt auf“, mit dem, wie weit der Connector nachgesehen hat („Abgerufen bis“).
- **Überfällige Werte**: Bei `in_sync` ist die Zeit von `to` bis zur Anfrage, wie weit Ihr Connector absichtlich hinter der Gegenwart bleibt. ecorize berücksichtigt das, wenn es mit der Kadenz des Kanals beurteilt, ob die Werte einer Datenquelle überfällig sind. Braucht Ihre Quelle also Zeit, um fertig aufzuzeichnen, etwa einen Tag, sehen Sie nur bis dahin nach: Das Warten wird Ihnen nicht angerechnet. Zeitfenster mit `catching_up` ändern das nicht, sodass eine Datenquelle trotzdem überfällig wird, während der Connector nach einem Ausfall aufholt.
- **Die Software**, im Heartbeat: hier `ecorize-connector-example` und die Version aus `package.json`.

## Fehler und Nachrichten

Niemand liest die Logs eines Connectors, der in einer Ecke eines Netzwerks läuft. Daher geht alles, was ein Nutzer beheben könnte, an ecorize, mit einer Nachricht, die sagt, was nicht stimmt. ecorize zeigt die Nachricht so, wie sie ist, in der Sprache, in der der Connector sie schreibt, bis sich der Status ändert. Eine Nachricht hat höchstens 2000 Zeichen.

**Das System ist gar nicht erreichbar**: Sagen Sie es im Heartbeat, mit dem Status der Quelle und ihrer Nachricht:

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

Melden Sie dann nicht jede Zuordnung als fehlgeschlagen: Die Zuordnungen sind nicht das Problem, und Fehlschläge pausieren sie (siehe unten). Das Beispiel sendet keine Werte, solange es seine Datenbank nicht öffnen kann.

**Das Inventar kann nicht gelesen werden**, oder ecorize hat es abgelehnt: Melden Sie es statt des Inventars. ecorize behält das letzte Inventar und zeigt die Nachricht beim Connector:

<!-- request: POST /connector/inventory/errors -->

```json
{
  "status": "error_other",
  "message": "The inventory can't be read from the meter database: no such table: registers"
}
```

**Die Werte einer Zuordnung können nicht gelesen werden**, oder ecorize hat sie abgelehnt: Melden Sie es mit der Revision der Zuordnung. Verwenden Sie `error_not_found`, wenn das System den Kanal nicht (mehr) hat, `error_rejected`, wenn ecorize die Werte abgelehnt hat (400 oder 409), und sonst `error_other`, etwa für den gestörten Kantinenzähler:

<!-- request: POST /connector/mappings/{id}/errors -->

```json
{
  "revision": 3,
  "status": "error_other",
  "message": "Meter 1ESY1160093316 is offline: Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt."
}
```

Beide Fehlermeldungen beantwortet ecorize mit 204 ohne Inhalt.

**Nach drei Fehlschlägen einer Zuordnung in Folge pausiert ecorize sie:** Der Heartbeat lässt sie weg, bis ein Nutzer sie in ecorize erneut versucht oder ändert. Ein erfolgreich gesendetes Zeitfenster setzt die Zählung zurück. Importieren Sie also einen Kanal des Kantinenzählers: Nach drei Heartbeats erscheint er als fehlgeschlagen, mit der Nachricht des Zählers.

Wie das Beispiel mit den Antworten von ecorize umgeht:

| Antwort                 | Was das Beispiel tut                                                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `INVALID_REQUEST`   | Protokolliert jedes Problem mit seinem Pfad. Für Werte meldet es `error_rejected`, für das Inventar einen Inventarfehler. Dasselbe erneut zu senden, hilft nicht.    |
| 401 `UNAUTHORIZED`      | Der API-Schlüssel fehlt oder ist falsch. Protokolliert einen Hinweis, `ECORIZE_API_KEY` zu prüfen, und wartet vor dem nächsten Durchlauf.                            |
| 403 `CONNECTOR_UNKNOWN` | Der API-Schlüssel gehört zu keinem Connector. Protokolliert einen Hinweis und wartet vor dem nächsten Durchlauf.                                                     |
| 404 `MAPPING_UNKNOWN`   | Ein Nutzer hat die Zuordnung gelöscht. Vergisst sie; der nächste Heartbeat gibt sie nicht mehr aus.                                                                  |
| 409 `CONFLICT`          | Die Werte kollidieren mit Werten, die die Datenquelle hat. Meldet `error_rejected`.                                                                                  |
| 429, 5xx, keine Antwort | ecorize kann gerade nicht antworten. Wartet nach jedem fehlgeschlagenen Durchlauf doppelt so lange, bis zu fünf Minuten, und mindestens das `Retry-After` einer 429. |

Lehnt ecorize ein Zeitfenster ab, sendet der Connector nicht stattdessen ein späteres, da das die abgelehnten Werte überspränge: Die Zuordnung bleibt, wo sie war, und der Nutzer sieht, warum.

## Mit dem Probelauf prüfen

ecorize prüft jede Anfrage vollständig. Eine Anfrage mit Problemen ändert nichts und wird mit 400 und jedem Problem beantwortet, jeweils mit der Stelle, an der es ist:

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

Während Sie Ihren Connector bauen, lassen Sie ecorize Ihr Inventar prüfen, ohne es zu speichern: `PUT /api/v1/connector/inventory?dryRun=true` prüft es genau wie eine echte Übertragung und ändert nichts in ecorize. `node --run check-inventory` tut das mit dem Inventar der Zählerdatenbank:

```
$ node --run check-inventory
ecorize accepts the inventory: 7 groups, 12 devices, 21 channels. Nothing was stored.
```

Seine Antwort ist dieselbe wie bei einer echten Übertragung, mit `"stored": false`.

Was ecorize unter anderem prüft: IDs sind eindeutig und verweisen auf Gruppen und Geräte, die es gibt, Gruppen liegen nicht in sich selbst, Schlüssel von Arten und Attributen sind ein Buchstabe, gefolgt von Buchstaben, Ziffern oder Unterstrichen, jede verwendete Art und jedes verwendete Attribut ist im Schema deklariert und seine Werte passen zu seinem Typ, jeder Kanal hat eine Datenherkunft. Für Werte: Das Zeitfenster endet nicht, bevor es beginnt, Zeiten sind in UTC, Intervalle enden nach ihrem Beginn und überlappen sich nicht, und mit `clearWindow` liegen die Werte im Zeitfenster.

## API-Referenz

Die Referenz des Connector-Protokolls, mit jedem Feld und jeder Antwort, finden Sie unter [https://api.ecorize.com/api/v1/docs](https://api.ecorize.com/api/v1/docs), ihr OpenAPI-Dokument unter [https://api.ecorize.com/api/v1/openapi.json](https://api.ecorize.com/api/v1/openapi.json). Wenn Sie möchten, erzeugen Sie aus dem OpenAPI-Dokument einen Client für Ihre Programmiersprache, mit einem Generator wie OpenAPI Generator. Das Beispiel tut das nicht, um die Anfragen unverstellt zu zeigen.

Version 1 des Protokolls ändert sich nur so, dass Connectoren weiter funktionieren: Antworten können neue Felder bekommen und Anfragen neue optionale.

## Den eigenen Connector bauen: eine Checkliste

Gehen Sie von diesem Beispiel aus und ersetzen Sie, was die Zählerdatenbank liest, durch das, was Ihr System liest.

**Ersetzen:**

- [`src/meter-database.ts`](src/meter-database.ts): mit Ihrem System verbinden und dem Heartbeat sagen, ob das geklappt hat (`ok`, oder `error_connection_failed`, `error_auth_failed`, `error_other` mit einer Nachricht), mit Name und Version Ihres Systems.
- [`readInventory`](src/inventory.ts): Ihre Gruppen, Geräte und Kanäle und das Schema ihrer Arten und Attribute.
- Das Nachschlagen des Kanals in [`syncMapping`](src/values.ts) und [`readValues`](src/values.ts): die Werte eines Kanals in einem Zeitfenster lesen, genau die, die `clearWindow` entfernt.
- `name` und `version` in [`package.json`](package.json), die der Heartbeat als Software Ihres Connectors meldet.
- Den Simulator, den Sie nicht brauchen.

**Behalten:** die Schleife in [`connector.ts`](src/connector.ts), [`ecorize.ts`](src/ecorize.ts), [`heartbeat.ts`](src/heartbeat.ts), [`errors.ts`](src/errors.ts), und in [`values.ts`](src/values.ts) die Fensterregel, die Zeitfenster von 31 Tagen, `clearWindow` und die Status.

**Prüfen:**

- [ ] Die IDs von Geräten und Kanälen sind die eigenen Schlüssel Ihres Systems und ändern sich nie.
- [ ] Jeder Kanal hat eine `dataOrigin`, und ein `temporalType` und `cadenceSeconds`, wenn Ihr System sie festlegt.
- [ ] Die Werte eines Zeitfensters sind genau die Werte, die Ihr System darin hat, sodass `clearWindow` das Zeitfenster ersetzt.
- [ ] Zeiten werden in UTC gesendet, etwa `2026-06-09T12:00:00Z`. Rechnen Sie lokale Zeiten Ihres Systems mit ihrer Zeitzone um, und beachten Sie die Umstellung auf und von der Sommerzeit.
- [ ] Ein verspäteter Wert wird trotzdem gesendet: Prüfen Sie, wie spät Ihr System sein kann, und stellen Sie den Rückblick passend ein.
- [ ] Alles, was ein Nutzer beheben könnte, wird an ecorize gemeldet, mit einer Nachricht, die sagt, was nicht stimmt. Nachrichten enthalten nie Passwörter oder den API-Schlüssel.
- [ ] Der Heartbeat geht pünktlich raus, auch während der Connector eine lange Historie aufholt.
- [ ] `node --run check-inventory`, oder Ihr eigener Probelauf, wird von ecorize akzeptiert.
- [ ] Der Connector läuft als Dienst, der mit dem Rechner startet und nach einem Absturz neu startet, etwa als systemd-Dienst, Windows-Dienst oder Docker-Container mit `--restart unless-stopped`.
- [ ] Der Rechner erreicht `https://api.ecorize.com` über HTTPS. Braucht Ihr Netzwerk einen Proxy, verwendet Node 24 die Variable `HTTPS_PROXY`, wenn `NODE_USE_ENV_PROXY=1` gesetzt ist.
- [ ] Der API-Schlüssel wird wie ein Passwort behandelt: in einer Einstellungsdatei, die nur der Dienst lesen kann, nie im Code.

## Prüfungen

```sh
pnpm install          # Nur die Werkzeuge für die Prüfungen: TypeScript, oxlint, oxfmt, Vitest.
node --run typecheck
node --run lint
node --run format:check
node --run test
```

## Mitwirken

Issues und Pull Requests sind willkommen. Dieses Repository wird aus dem eigenen Repository von ecorize veröffentlicht, in dem der Beispiel-Connector zusammen mit ecorize und dessen Tests entwickelt wird: Wir übernehmen einen Pull Request dort, und er erscheint hier mit der nächsten Aktualisierung, mit Ihnen als Co-Autor.

## Lizenz

[Apache License 2.0](LICENSE). Siehe [`NOTICE`](NOTICE). Sie dürfen den Code des Beispiel-Connectors nutzen, um Ihren eigenen Connector zu bauen, auch einen, den Sie nicht veröffentlichen.
