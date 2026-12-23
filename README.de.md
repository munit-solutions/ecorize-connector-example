# ecorize Connector-Protokoll

[English version](README.md)

Ein Connector liest Messdaten aus einem Quellsystem in Ihrem Netzwerk (Zählerdatenbank, Gebäudeleittechnik, SPS, API) und überträgt sie über ausgehendes HTTPS an ecorize. Eingehende Ports oder ein VPN sind nicht erforderlich.

Das Protokoll besteht aus fünf HTTPS/JSON-Endpunkten und lässt sich in jeder Sprache oder Laufzeitumgebung umsetzen. Dieses Repository dokumentiert das Protokoll und enthält einen [Beispiel-Connector in TypeScript](#beispiel-connector) ohne Laufzeitabhängigkeiten.

- **Basis-URL:** `https://api.ecorize.com/api/v1`
- **API-Referenz:** [Swagger UI](https://api.ecorize.com/api/v1/docs) · [OpenAPI 3.1](https://api.ecorize.com/api/v1/openapi.json)

## Inhalt

- [Begriffe](#begriffe)
- [Protokollübersicht](#protokollübersicht)
- [Authentifizierung und Einrichtung](#authentifizierung-und-einrichtung)
- [Heartbeat](#heartbeat)
- [Inventar](#inventar)
- [Werte senden](#werte-senden)
- [Fehler und HTTP-Statuscodes](#fehler-und-http-statuscodes)
- [Beispiel-Connector](#beispiel-connector)
- [Mitwirken und Lizenz](#mitwirken-und-lizenz)

## Begriffe

- **Inventar**: alles, was das Quellsystem bietet, als **Gruppen** (etwa Standorte und Gebäude), **Geräte** (etwa Zähler) und **Kanäle** (die Wertereihen, die ein Gerät bietet, etwa die Zählerstände seines Energieregisters). Der Connector überträgt es, und Benutzer wählen in ecorize Kanäle daraus.
- **Datenquelle**: wo ecorize Werte speichert. Importiert ein Benutzer einen Kanal, legt ecorize eine Datenquelle mit einer **Connector-Zuordnung** an, die der Connector mit den Werten des Kanals füllt, ab dem Zeitpunkt, den der Benutzer gewählt hat („Neue Daten abrufen ab“).
- **Heartbeat**: die Anfrage, die der Connector in regelmäßigen Abständen sendet. Sie zeigt ecorize, dass der Connector läuft und ob er sein Quellsystem erreicht, und ihre Antwort sagt dem Connector, was zu tun ist.

## Protokollübersicht

```mermaid
sequenceDiagram
    participant S as Quellsystem
    participant C as Connector
    participant E as ecorize

    loop Jedes Heartbeat-Intervall
        C->>S: Erreichbarkeit prüfen
        C->>E: POST /connector/heartbeat<br/>software, heartbeatIntervalSeconds, source
        E-->>C: mappings, refreshInventory
        opt refreshInventory ist true
            C->>S: Gruppen, Geräte, Kanäle lesen
            C->>E: PUT /connector/inventory
        end
        loop Jede Zuordnung, Zeitfenster für Zeitfenster
            C->>S: Werte im Zeitfenster lesen
            C->>E: POST /connector/mappings/{id}/values<br/>revision, window, values, clearWindow, status
        end
    end
    Note over C,E: Fehler melden über POST /connector/inventory/errors<br/>oder POST /connector/mappings/{id}/errors
```

| Endpunkt                                                                                                                     | Zweck                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`POST /connector/heartbeat`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_heartbeat)                       | Status melden und aktive Zuordnungen abrufen; in jedem Durchlauf   |
| [`PUT /connector/inventory`](https://api.ecorize.com/api/v1/docs#/Connector/put_connector_inventory)                         | Vollständiges Inventar bei `refreshInventory: true` senden         |
| [`POST /connector/inventory/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_inventory_errors)         | Lese- oder Ablehnungsfehler statt des Inventars melden             |
| [`POST /connector/mappings/{id}/values`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__values) | Ein Zeitfenster mit Werten für eine Zuordnung senden               |
| [`POST /connector/mappings/{id}/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__errors) | Lese- oder Ablehnungsfehler statt der Werte einer Zuordnung melden |

Grundregeln:

- **Standardmäßig zustandslos.** ecorize speichert den Synchronisationsstand (`checkedUntil`, `newestValueAt`, `revision`) und liefert ihn mit jedem Heartbeat zurück.
- **Zeitstempel müssen UTC mit abschließendem `Z` sein** (z. B. `2026-06-09T12:00:00Z` oder `2026-06-09T12:00:00.000Z`). Offsets – einschließlich `+00:00` – werden überall abgelehnt, außer in `datetime`-Attributen des Inventars. Achten Sie auf Standardformate (Python `isoformat()`, .NET `DateTimeOffset` `"O"`, PowerShell `Get-Date -Format o`) und auf Sommer-/Winterzeitumstellungen beim Umrechnen lokaler Zeitstempel.
- **Keine überlappenden Durchläufe, pünktliche Heartbeats.** Überspringen Sie einen Takt, solange der vorherige Durchlauf noch läuft, damit keine doppelten Zeitfenster parallel gesendet werden. Begrenzen Sie beim Nachladen längerer Zeiträume die Anzahl der Zeitfenster pro Durchlauf, damit der nächste Heartbeat pünktlich gesendet wird.
- **Abwärtskompatibilität.** Protokoll v1 nimmt nur kompatible Erweiterungen vor (neue Antwortfelder, neue optionale Anfragefelder). Ignorieren Sie unbekannte Felder in Antworten.

## Authentifizierung und Einrichtung

1. Öffnen Sie in ecorize **Einstellungen → Connectoren** und erstellen Sie einen Connector.
2. Wählen Sie **Ihr eigener Connector** und kopieren Sie die API-Basis-URL und den API-Schlüssel. Der Schlüssel wird nur einmal angezeigt.

<img src="docs/images/de/setup-dialog.png" alt="Einrichtungsdialog für einen Connector in ecorize mit gewählter Option Ihr eigener Connector" width="480">

Senden Sie den API-Schlüssel bei jeder Anfrage als Bearer-Token:

- `Authorization: Bearer <API-Schlüssel>`
- `Content-Type: application/json`

Der Schlüssel identifiziert den Connector; die Endpunkte erwarten daher keine Connector-ID.

Verbindung mit `curl` prüfen:

```sh
curl -sS -X POST https://api.ecorize.com/api/v1/connector/heartbeat \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"software":{"name":"my-connector","version":"0.1.0"},"heartbeatIntervalSeconds":60,"source":{"status":"ok"}}'
```

Alternativ können Sie Anfragen direkt in der [API-Referenz](https://api.ecorize.com/api/v1/docs) über **Authorize** und **Try it out** testen.

## Heartbeat

Beginnen Sie jeden Durchlauf mit [`POST /connector/heartbeat`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_heartbeat):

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

- `software.name` identifiziert Ihre Connector-Software über Releases hinweg; `software.version` nennt die Version. Wählen Sie einen eigenen Namen: ecorize erkennt die Connectoren, die es selbst ausliefert, an ihren Namen.
- `heartbeatIntervalSeconds` gibt den erwarteten Abstand zwischen Heartbeats an. Nach 20 verpassten Heartbeats in Folge markiert ecorize den Connector als offline.
- `source` meldet, ob das Quellsystem erreichbar ist, optional mit `name` und `version`. Für nicht erreichbare Quellsysteme siehe [Fehler und HTTP-Statuscodes](#fehler-und-http-statuscodes).

Antwort:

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

Jeder Eintrag in `mappings` ist ein Kanal, der in eine Datenquelle in ecorize importiert wurde. `deviceId` und `channelId` stammen aus Ihrem Inventar; `requestedFrom`, `checkedUntil` und `newestValueAt` bestimmen, [welche Zeitfenster Sie senden](#zeitfenster-wählen).

Unter **Einstellungen → Connectoren** zeigt ecorize den gemeldeten Heartbeat- und Inventarstatus an:

![Connector-Zeile in ecorize mit Online-Status, Software, Quellsystem und Inventar-Zeitstempel](docs/images/de/connector-online.png)

1. **Zuletzt online**: Zeitpunkt des letzten Heartbeats.
2. **Software**: `software.name` und `software.version`.
3. **Quellsystem**: `source.status` mit `source.name`, `source.version` oder der gemeldeten Fehlermeldung.
4. **Inventar aktualisiert**: Zeitpunkt der letzten Inventarübertragung.

## Inventar

[`PUT /connector/inventory`](https://api.ecorize.com/api/v1/docs#/Connector/put_connector_inventory) ersetzt das gesamte Inventar des Connectors durch einen Schnappschuss aller verfügbaren Gruppen, Geräte und Kanäle:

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

- **`groups`**: Optionale Hierarchie mit bis zu 32 Ebenen über `parentId` (`null` auf oberster Ebene). `kind` muss einem Schlüssel in `schema.groupKinds` entsprechen.
- **`devices`**: Gehören über `groupId` zu einer Gruppe oder stehen mit `groupId: null` auf oberster Ebene. Beim Import legt ecorize die Datenquellen eines Geräts standardmäßig in einen nach dem Gerät benannten Zähler.
- **`channels`**: Gehören über `deviceId` zu einem Gerät. `unit` wird exakt nach Namen einer Einheit des Unternehmens zugeordnet (für dimensionslose Werte weglassen).
- **`schema`**: Optional. Deklariert `groupKinds`, `deviceAttributes` und `channelAttributes` mit lokalisierten Bezeichnungen (mindestens ein BCP-47-Sprachtag). Attributtypen: `string`, `number` (optionale `unit`), `boolean`, `date` (`YYYY-MM-DD`), `datetime` (ISO 8601 mit Zeitzonen-Offset), `duration` (nicht-negative Sekunden). Unbekannte Attributwerte dürfen `null` sein oder weggelassen werden. Schlüssel müssen `/^[A-Za-z][A-Za-z0-9_]{0,63}$/` entsprechen.
- **`name`**: Name aus dem Quellsystem; darf leer sein (ecorize zeigt dann einen Platzhalter).

Nur `groups`, `devices` und `channels` sind Pflichtfelder, und jede Liste darf leer sein. Unbekannte Felder werden abgelehnt.

Antwort:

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

Übertragen Sie das vollständige Inventar, wenn ein Heartbeat `refreshInventory: true` liefert: ecorize fragt danach, wann immer es eines braucht. Schlägt das Lesen fehl, melden Sie den Fehler über [`POST /connector/inventory/errors`](#fehler-und-http-statuscodes); damit wird `refreshInventory` ebenfalls zurückgesetzt.

Entfernte Kanäle löschen bestehende Connector-Zuordnungen nicht: Der Heartbeat liefert sie weiterhin aus, und der Connector sollte `error_not_found` melden.

In ecorize (**Aus einem Connector importieren**) wählen Benutzer Kanäle aus dem übertragenen Inventar:

![Kanäle aus dem Inventar eines Connectors in ecorize wählen](docs/images/de/import-channels.png)

1. **Gruppen**, verschachtelt nach `parentId`.
2. **Gerät**, in der Gruppe seiner `groupId`.
3. **Kanäle**, aufgelistet nach `name`. Jeder gewählte Kanal wird eine Datenquelle.
4. **Kanalattribut** aus `schema.channelAttributes` (`obisCode`), dargestellt als Spalte.
5. **`unit` des Kanals**, im nächsten Schritt einer Einheit in ecorize zugeordnet.
6. **Inventar aktualisieren** setzt `refreshInventory: true` beim nächsten Heartbeat.

### IDs

Gruppen-, Geräte- und Kanal-IDs sind beliebige Zeichenketten mit 1–512 Zeichen, die exakt verglichen werden (nie zerlegt, gekürzt oder verändert). Gruppen-IDs sind innerhalb des Connectors eindeutig, Geräte-IDs innerhalb des Connectors und Kanal-IDs innerhalb ihres Geräts.

**Geräte- und Kanal-IDs dürfen sich nie ändern.** Zuordnungen verweisen über `(deviceId, channelId)`; eine geänderte ID bricht die Zuordnung. Verwenden Sie stabile Schlüssel des Quellsystems (bei Bedarf zusammengesetzt, etwa `meter-17/1-0:1.8.0`), niemals Listenpositionen oder neu nummerierte Surrogatschlüssel.

### Zeitliche Typen

- **`point`**: Wert zu einem Zeitpunkt, z. B. ein Zählerstand (`{ "time": "2026-06-09T12:15:00Z", "value": 4712.3 }`).
- **`interval`**: Wert über eine Zeitspanne, z. B. 15-Minuten-Verbrauch (`{ "startTime": "2026-06-09T12:00:00Z", "endTime": "2026-06-09T12:15:00Z", "value": 42.5 }`).

Setzen Sie `temporalType` am Kanal, wenn das Quellsystem den Typ vorgibt. Lassen Sie `temporalType` weg, wenn Werte beides sein können (z. B. 15-Minuten-Mittelwerte der Leistung): Der Benutzer wählt beim Import, und der Heartbeat liefert das gewählte `temporalType` an der Zuordnung zurück. Werden Intervalle als Punkte angefordert, senden Sie jedes abgeschlossene Intervall an seinem `endTime`.

![Auswahl von Neue Daten abrufen ab und zeitlichem Typ beim Connector-Import](docs/images/de/import-settings.png)

1. **Neue Daten abrufen ab** wird zu `requestedFrom` der Zuordnung.
2. **Zeitlicher Typ** erscheint, wenn der Kanal `temporalType` weglässt.

### Kadenz und Datenherkunft

- **`cadenceSeconds`**: Wie oft neue Werte im Quellsystem eintreffen, in Sekunden (für die Überfälligkeitsprüfung). Das kann vom Abstand der Werte abweichen – 15-Minuten-Werte, die einmal nachts übertragen werden, haben z. B. `cadenceSeconds: 86400`. Bei unregelmäßigem Eingang weglassen, damit ecorize die Kadenz automatisch erkennt.
- **`dataOrigin`**: `measured`, `estimated` oder `calculated`, wenn das Quellsystem angibt, wie die Werte des Kanals entstanden sind. ecorize schlägt sie beim Import des Kanals als Datenherkunft der Datenquelle vor; lassen Sie sie weg, wenn das Quellsystem das nicht angibt, dann wählt der Benutzer sie beim Import, vorausgewählt ist `measured`. Die Datenherkunft gehört dann zur Datenquelle: Der Benutzer kann sie später ändern, und weder gesendete Werte noch spätere Inventare ändern sie. Werte mit anderer Datenherkunft gehören in einen eigenen Kanal.

### Probelauf-Validierung

Mit `?dryRun=true` prüft ecorize das Inventar, ohne es zu speichern oder `refreshInventory` zurückzusetzen:

```sh
curl -sS -X PUT "https://api.ecorize.com/api/v1/connector/inventory?dryRun=true" \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Content-Type: application/json" \
  -d @inventory.json
```

Ein gültiger Probelauf liefert `200` mit `"stored": false`. Eine ungültige Anfrage ändert nichts und liefert `400` mit allen Prüffehlern (eindeutige IDs, gültige Gruppen-/Gerätereferenzen, zyklenfreie Gruppen bis 32 Ebenen, deklarierte Arten/Attribute, passende Werttypen):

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

## Werte senden

Senden Sie die Werte jeder vom Heartbeat gelieferten Zuordnung über [`POST /connector/mappings/{id}/values`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__values), ein Zeitfenster nach dem anderen:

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

- **`window`**: Der abgefragte Zeitraum (`to >= from`). Senden Sie auch leere Zeitfenster: `window.to` rückt `checkedUntil` („Abgerufen bis“ in ecorize) weiter.
- **`values`**: Alle numerischen Werte im Zeitfenster passend zum `temporalType` der Zuordnung. Fehlende oder nicht-numerische Werte weglassen; Zahlen als JSON-Zahlen senden, nicht als Zeichenketten.
- **`status`**: `in_sync`, wenn das Zeitfenster die Gegenwart erreicht, sonst `catching_up`.
- **`clearWindow`**: Ersetzt gespeicherte Werte im Zeitfenster; alle gesendeten Werte müssen dann innerhalb von `[window.from, window.to]` liegen.

Das Protokoll begrenzt die Länge eines Zeitfensters nicht. Dimensionieren Sie Zeitfenster auf einige tausend Werte pro Anfrage und länger als Ihr längstes Intervall, das ein Fenster vollständig enthalten muss (das Beispiel begrenzt auf 31 Tage bei 15-Minuten-Werten).

Antwort:

<!-- response: POST /connector/mappings/{id}/values -->

```json
{ "ignored": false, "ingested": 2, "skipped": 0, "removed": 1 }
```

`ingested` zählt gespeicherte Werte, `skipped` bei `onConflict: "keep"` übersprungene Werte und `removed` durch `clearWindow` oder `onConflict: "overwrite"` entfernte Werte.

### Zeitfenster wählen

Wo jedes Zeitfenster beginnt, entscheidet Ihr Connector, da nur er weiß, wann die Werte Ihrer Quelle ankommen. Als Vorgabe starten Sie das erste Zeitfenster eines Durchlaufs bei:

```
from = max(requestedFrom, newestValueAt, checkedUntil − Ableseintervall − Rückblick)
```

Lassen Sie den Term für `newestValueAt` oder `checkedUntil` weg, wenn das jeweilige Feld `null` ist.

- **`requestedFrom`**: der früheste Zeitpunkt, ab dem der Benutzer Werte möchte. Beim ersten Abruf oder nach einer Änderung der Zuordnung sind die beiden anderen `null`, und Sie starten hier.
- **`newestValueAt`**: Zeitstempel des neuesten Werts in ecorize (bei Intervallen `endTime`). Wenn Sie hier statt bei `checkedUntil` starten, erfassen Sie auch Werte, die verspätet in Ihrer Quelle ankommen, etwa Werte, die ein Datenlogger einmal am Tag hochlädt.
- **`checkedUntil − Ableseintervall − Rückblick`**: wie weit Sie höchstens nach verspäteten Werten zurückschauen, damit ein Kanal, der wochenlang keine Werte liefert, nicht in jedem Durchlauf ab Beginn der Lücke neu gelesen wird. Wählen Sie `Rückblick` so groß wie die längste Verzögerung Ihrer Quelle (das Beispiel nutzt 1 Tag). `Ableseintervall` schafft Raum für ein ganzes Intervall, sodass ein Intervall, das innerhalb des Rückblicks vor `checkedUntil` endet, vollständig ins Fenster passt; lassen Sie es weg, wenn Ihre Quelle kein festes Intervall hat.

Beenden Sie jedes Fenster bei `from + Fensterlänge` oder der Gegenwart, je nachdem, was früher ist. Die Gegenwart ist jetzt oder, bei einer Quelle, die ihre Daten mit fester Verzögerung bereitstellt, jetzt minus diese Verzögerung (siehe [Synchronisationsstatus und überfällige Werte](#synchronisationsstatus-und-überfällige-werte)). Ein Fenster, das vor der Gegenwart endet, senden Sie mit `status: "catching_up"`, und das nächste Fenster beginnt, wo es endete. Beginnt ein Intervall nach `from` und überschreitet das Fensterende, starten Sie das nächste Fenster stattdessen bei seinem `startTime`, damit es vollständig gesendet wird. Das Fenster, das die Gegenwart erreicht, senden Sie mit `status: "in_sync"`.

Liegt `from` nach der Gegenwart, etwa bei einem zukünftigen `requestedFrom`, überspringen Sie die Zuordnung bis dahin.

Liegt `checkedUntil` mindestens zwei Kadenzen nach `newestValueAt`, weist ecorize auf die Lücke hin; liegt es ohne Werte mindestens zwei Kadenzen nach `requestedFrom`, zeigt ecorize „Keine Werte aus dem Quellsystem“.

### Zeitfenster ersetzen: clearWindow und onConflict

Mit `clearWindow` löscht ecorize zuerst vorhandene Werte im Zeitfenster und speichert dann die gesendeten Werte. Anfragen sind idempotent (gefahrlos wiederholbar nach Timeouts), und ein erneut gesendetes Zeitfenster übernimmt Korrekturen sowie Löschungen im Quellsystem. Änderungen vor den Zeitfenstern, die Sie senden, etwa vor dem Beginn [Ihres ersten Fensters](#zeitfenster-wählen), erreichen ecorize nicht. Alle gesendeten Werte müssen im Zeitfenster liegen, und die Anfrage muss alle Werte der Quelle für dieses Fenster enthalten:

- **Intervalle**: `"clearWindow": true` entfernt gespeicherte Intervalle mit `startTime >= window.from` und `endTime <= window.to`.
- **Punkte**: `"clearWindow": { "from": "inclusive", "to": "inclusive" }` entfernt Punkte in `[from, to]`. Verwenden Sie `"exclusive"` an Grenzen, die Ihre Quellabfrage ausschließt. Schließen Sie beim ersten Fenster beide Enden ein, damit ein Wert genau bei `requestedFrom` erfasst wird.

`onConflict` regelt Kollisionen mit Werten außerhalb des von `clearWindow` geleerten Bereichs (überlappende Intervalle oder Punkte mit identischem Zeitstempel):

- `reject` (Standard): liefert `409 CONFLICT` und speichert nichts.
- `keep`: behält vorhandene Werte und überspringt kollidierende neue Werte.
- `overwrite`: ersetzt kollidierende vorhandene Werte durch die neuen.

Mit `clearWindow` und gleichbleibenden Intervallgrenzen treten keine Kollisionen auf und `onConflict` kann entfallen. `keep` oder `overwrite` ohne `clearWindow` passen zu einer Quelle, die inkrementelle Änderungen statt vollständiger Zeitfenster liefert.

### Revisionen und ignorierte Anfragen

Ändert ein Benutzer eine Zuordnung (Kanal oder „Neue Daten abrufen ab“), löscht ecorize die gespeicherten Werte, erhöht `revision` und setzt `checkedUntil` sowie `newestValueAt` auf `null` zurück.

Senden Sie bei Werten und Fehlermeldungen immer die `revision` aus dem Heartbeat mit. Wurde die Zuordnung seit dem Heartbeat geändert, antwortet ecorize mit `200`, `"ignored": true` (`ingested: 0, skipped: 0, removed: 0`) und speichert nichts. Beenden Sie den Abruf für diese Zuordnung im laufenden Durchlauf und übernehmen Sie den neuen Stand beim nächsten Heartbeat. Fehlermeldungen mit veralteter Revision werden ebenso ignoriert (`204`).

### Synchronisationsstatus und überfällige Werte

Bei `status: "in_sync"`-Anfragen, die `checkedUntil` erreichen, erfasst ecorize den absichtlichen Versatz (`Anfragezeitpunkt - window.to`) und rechnet ihn bei der Überfälligkeitsprüfung zur Kadenz hinzu. Stellt Ihr Quellsystem Daten mit fester Verzögerung bereit (z. B. 1 Tag), begrenzen Sie `window.to` entsprechend, sodass diese Verzögerung nicht als überfällig gemeldet wird. Anfragen mit `status: "catching_up"` ändern diesen Versatz nicht.

Die Detailseite einer zugeordneten Datenquelle zeigt diese Felder an:

<img src="docs/images/de/data-source.png" alt="Details einer Datenquelle mit Connector-Zuordnung in ecorize" width="600">

1. **Datenherkunft**: beim Import gewählt, vorgeschlagen aus `dataOrigin` des Kanals, ohne sie `measured`.
2. **Kadenz**: `cadenceSeconds` des Kanals.
3. **Neue Daten abrufen ab**: `requestedFrom` der Zuordnung.
4. **Abgerufen bis**: letztes `window.to` (als `checkedUntil` zurückgegeben).
5. **Synchronisation**: `status` des letzten Zeitfensters samt Zeitstempel.

## Fehler und HTTP-Statuscodes

Melden Sie Fehler, die Benutzer sehen oder beheben können, an ecorize. Nachrichten werden unverändert angezeigt, bis sich der Status ändert (maximal 2000 Zeichen; keine Passwörter oder API-Schlüssel einschließen).

**Quellsystem nicht erreichbar:** Im `POST /connector/heartbeat` über `source.status` (`error_connection_failed`, `error_auth_failed` oder `error_other`) und `source.message` melden. Melden Sie dann keine einzelnen Zuordnungsfehler, da aufeinanderfolgende Fehler Zuordnungen pausieren.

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

**Inventarfehler:** Über [`POST /connector/inventory/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_inventory_errors) melden (`204 No Content`). ecorize behält das letzte Inventar und setzt `refreshInventory` zurück:

<!-- request: POST /connector/inventory/errors -->

```json
{
  "status": "error_other",
  "message": "The inventory can't be read from the meter database: no such table: registers"
}
```

**Zuordnungsfehler:** Über [`POST /connector/mappings/{id}/errors`](https://api.ecorize.com/api/v1/docs#/Connector/post_connector_mappings__id__errors) (`204 No Content`) mit der `revision` der Zuordnung melden. Verwenden Sie `error_not_found`, wenn der Kanal nicht mehr existiert, `error_rejected`, wenn ecorize die Werte abgelehnt hat (`400` oder `409`), und sonst `error_other`:

<!-- request: POST /connector/mappings/{id}/errors -->

```json
{
  "revision": 3,
  "status": "error_other",
  "message": "Meter 1ESY1160093316 is offline: Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt."
}
```

**Automatisches Pausieren:** Nach 3 aufeinanderfolgenden Fehlermeldungen einer Zuordnung ohne erfolgreiche Wertübertragung dazwischen pausiert ecorize die Zuordnung und lässt sie im Heartbeat weg, bis ein Benutzer sie erneut startet oder ändert. Eine erfolgreiche Wertübertragung setzt den Zähler zurück. Melden Sie Netzwerk- oder Serverfehler von ecorize niemals als Zuordnungsfehler.

<img src="docs/images/de/data-source-failed.png" alt="Details einer Datenquelle mit fehlgeschlagener und pausierter Connector-Zuordnung" width="600">

1. **Status**: zeigt an, dass der Abruf fehlgeschlagen ist.
2. **Synchronisation**: gemeldeter `status`, `message`, Kennzeichnung „Angehalten“ (nach 3 Fehlern pausiert) und Schaltfläche zum erneuten Versuch.

### Umgang mit HTTP-Antworten

| Status                   | Verhalten                                                                                                                                                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `INVALID_REQUEST`    | Alle `issues` mit Pfad protokollieren. Bei Werten `error_rejected`, beim Inventar einen Inventarfehler melden. Nicht unverändert erneut senden.                                                                                                                                           |
| 401 `UNAUTHORIZED`       | API-Schlüssel fehlt oder ungültig. Protokollieren und bis zum nächsten Durchlauf warten.                                                                                                                                                                                                  |
| 403 `CONNECTOR_UNKNOWN`  | API-Schlüssel gehört zu keinem Connector (z. B. gelöschter Connector). Protokollieren und bis zum nächsten Durchlauf warten.                                                                                                                                                              |
| 404 `MAPPING_UNKNOWN`    | Zuordnung wurde gelöscht. Verwerfen; der nächste Heartbeat enthält sie nicht mehr.                                                                                                                                                                                                        |
| 409 `CONFLICT`           | Werte kollidieren mit gespeicherten Werten, und nichts wurde gespeichert. Lösen Sie es, wie es zu Ihrer Quelle passt, etwa indem Sie das Fenster erneut mit einem `clearWindow` senden, das die gespeicherten Werte einschließt, oder mit `onConflict`, oder melden Sie `error_rejected`. |
| 5xx (einzelne Zuordnung) | Protokollieren und die Zuordnung im nächsten Durchlauf erneut senden. Keinen Zuordnungsfehler melden.                                                                                                                                                                                     |
| 429 oder Netzwerkfehler  | Laufenden Durchlauf abbrechen und exponentiell warten (bis zu 5 Minuten), bei 429 `Retry-After` beachten.                                                                                                                                                                                 |

Können Sie ein abgelehntes Zeitfenster nicht senden (`400`, oder ein `409`, das Sie nicht auflösen), überspringen Sie es nicht durch spätere Fenster; stoppen Sie die Synchronisation dieser Zuordnung, damit keine Werte unbemerkt verloren gehen. Der Beispiel-Connector meldet in beiden Fällen `error_rejected`.

## Beispiel-Connector

Dieses Repository enthält einen Beispiel-Connector in TypeScript ohne Laufzeitabhängigkeiten (läuft direkt mit Node 24.11+). Er liest eine simulierte SQLite-Zählerdatenbank (`Werk Nord`) über `node:sqlite` und `fetch`.

### Schnellstart

Benötigt Node 24.11+ und den API-Schlüssel eines Connectors aus ecorize (**Einstellungen → Connectoren**).

```sh
cp .env.example .env
# ECORIZE_API_KEY in .env setzen (ECORIZE_URL ist bereits https://api.ecorize.com).

node --run simulate          # Terminal 1: legt meters.db an und erzeugt laufend Daten
node --run check-inventory   # Optional: Inventar per Probelauf prüfen
node --run start             # Terminal 2: startet den Connector
```

Der Simulator erzeugt zunächst die Historie ab dem 1. Januar des Vorjahres und schreibt anschließend neue Werte in Echtzeit. Der Connector sendet einen Heartbeat und überträgt das Inventar, da ecorize einen neuen Connector danach fragt:

```
2026-06-09T12:00:30.112Z info Connector starting ecorize=https://api.ecorize.com database=./meters.db heartbeatIntervalSeconds=60
2026-06-09T12:00:30.410Z info Heartbeat sent source=ok mappings=0 refreshInventory=true
2026-06-09T12:00:30.655Z info Inventory pushed groups=7 devices=12 channels=21
```

Importieren Sie Kanäle in ecorize, um das Nachladen und den laufenden Abgleich zu beobachten. Der Import eines Kanals des Kantinenzählers (`Kantine`) zeigt eine fehlschlagende Zuordnung, die nach 3 Fehlversuchen pausiert.

`.env`-Konfiguration des Beispiel-Connectors (gelesen über Nodes `--env-file-if-exists=.env`):

| Variable                     | Standard      | Beschreibung                                                       |
| ---------------------------- | ------------- | ------------------------------------------------------------------ |
| `ECORIZE_URL`                |               | ecorize-API-Host ohne `/api/v1` (z. B. `https://api.ecorize.com`). |
| `ECORIZE_API_KEY`            |               | API-Schlüssel des Connectors.                                      |
| `DATABASE_PATH`              | `./meters.db` | Pfad zur SQLite-Datenbank für Simulator und Connector.             |
| `HEARTBEAT_INTERVAL_SECONDS` | `60`          | Heartbeat-Intervall in Sekunden.                                   |

Hinter einem HTTPS-Proxy setzen Sie `HTTPS_PROXY` und `NODE_USE_ENV_PROXY=1`. Die Skripte übergeben `--disable-warning=ExperimentalWarning`, um den `node:sqlite`-Hinweis von Node 24 zu unterdrücken.

### Code-Aufbau

1. [`src/main.ts`](src/main.ts): Konfiguration laden, Start und Signalbehandlung.
2. [`src/connector.ts`](src/connector.ts): Hauptschleife (Heartbeat → Inventar → Werte) und Backoff.
3. [`src/ecorize.ts`](src/ecorize.ts): `fetch`-Wrapper mit Bearer-Authentifizierung und Fehlerauswertung.
4. [`src/meter-database.ts`](src/meter-database.ts): schreibgeschützte SQLite-Verbindung und Erreichbarkeitsprüfung.
5. [`src/heartbeat.ts`](src/heartbeat.ts): Heartbeat-Anfrage.
6. [`src/inventory.ts`](src/inventory.ts): Inventar-Aufbau aus den SQLite-Tabellen.
7. [`src/values.ts`](src/values.ts): Fensterregel (`windowStart`), `clearWindow`, `LATE_VALUES_MS` und Wert-Serialisierung.
8. [`src/errors.ts`](src/errors.ts): Melden von Inventar- und Zuordnungsfehlern.

Hilfsdateien: [`src/check-inventory.ts`](src/check-inventory.ts) (Probelauf-CLI) und [`src/simulator`](src/simulator) (deterministischer Datengenerator).

### Simulierte Datenbank

`meters.db` speichert UTC-Unix-Zeitstempel in Sekunden (`datetime(time, 'unixepoch')`).

| Tabelle     | Wichtige Spalten                                                                                                                                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locations` | `id`, `parent_id`, `name`, `kind` (`site`, `building`, `distribution_board` oder `NULL`)                                                                                                                                      |
| `meters`    | `id`, `location_id`, `name`, `medium`, `manufacturer`, `serial_number`, `ct_ratio`, `rated_current`, `calibrated`, `calibration_due`, `installed_at`, `reading_interval` (s), `status` (`online`/`offline`), `status_message` |
| `registers` | `meter_id`, `id`, `name`, `unit`, `kind` (`cumulative` → Punkt, `per_period` → Intervall, `average` → weggelassen), `origin` (`dataOrigin`), `obis_code`                                                                      |
| `readings`  | `meter_id`, `register_id`, `time`, `value`                                                                                                                                                                                    |
| `intervals` | `meter_id`, `register_id`, `start_time`, `end_time`, `value`                                                                                                                                                                  |

```
Werk Nord (Standort)
├── Gaszähler Heizung                     7-0:3.0.0 Volumen (täglich); WAERMEMENGE Energie/Tag (berechnet)
├── Außenbeleuchtung Hof (virtueller Zähler) SCHAETZWERT Energie/15 Min (geschätzt)
├── Niederspannungshauptverteilung NSHV (Unterverteilung)
│   └── Hauptzähler Einspeisung           1.8.0 Zählerstände, 1.29.0 Verbrauch, 1.4.0 Leistung, 13.7.0 Leistungsfaktor
├── Halle 1 (Gebäude)
│   ├── BDE-Terminal Halle 1              GUT Gutteile/15 Min (ohne Datenherkunft)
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
    └── Wetterstation Dach                TA Außentemperatur (stündlich)
Messkoffer 2 – Absauganlage Halle 2       1.4.0 Leistung (mobiler Logger, ohne Gruppe)
```

### Beispiel anpassen

Für einen eigenen Connector in TypeScript/JavaScript auf Basis dieses Repositories:

- **Ersetzen:** [`src/meter-database.ts`](src/meter-database.ts) (Verbindung/Status), [`readInventory`](src/inventory.ts), Kanalabfrage und [`readValues`](src/values.ts), `name`/`version` in [`package.json`](package.json) sowie `src/simulator` entfernen.
- **Behalten:** [`src/connector.ts`](src/connector.ts), [`src/ecorize.ts`](src/ecorize.ts), [`src/heartbeat.ts`](src/heartbeat.ts), [`src/errors.ts`](src/errors.ts) und die Zeitfenster-, `clearWindow`- und Statuslogik in [`src/values.ts`](src/values.ts).

### Prüfungen

Benötigt [pnpm](https://pnpm.io):

```sh
pnpm install
node --run typecheck
node --run test
```

## Mitwirken und Lizenz

Issues und Pull Requests sind willkommen. Dieses Repository wird aus dem Haupt-Repository von ecorize veröffentlicht; übernommene PRs werden dort eingepflegt und mit Co-Autorschaft hierher synchronisiert.

Lizenziert unter der [Apache License 2.0](LICENSE). Der Code darf auch für interne oder nicht veröffentlichte Connectoren genutzt werden.
