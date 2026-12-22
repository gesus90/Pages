# Pica Mobile: WebSocket-Anbindung

Pages stellt für die App Pica Mobile einen WebSocket-Endpunkt bereit. Dieses Dokument ist der Vertrag zwischen Pages und der App: Es beschreibt, wie ein Administrator den Endpunkt einrichtet, wie eine Verbindung aufgebaut wird und welche Nachrichten in Version 1 des Formats gelten.

Version 1 spricht `ws://` ohne TLS. Anmeldedaten und Sitzungstoken sind im Netzwerk lesbar, solange kein `wss://` zur Verfügung steht; der Endpunkt gehört deshalb nur in ein vertrauenswürdiges Netz (siehe [Sicherheit](#sicherheit)). Version 1 enthält Authentifizierung, Verbindungsbestätigung, Heartbeat und strukturierte Fehler sowie die Erweiterungen `dashboard.v1` (Profil, eigene aktive Läufe, alle sichtbaren Projekte mit Ticketzahlen, unfertige Läufe des Teams, eigene Tickets, Avatar; siehe [Erweiterung dashboard.v1](#erweiterung-dashboardv1)) `notifications.v1` (Android-Push über FCM zu eigenen Plan-Läufen; siehe [Erweiterung notifications.v1](#erweiterung-notificationsv1-android-fcm)), `plans.v1` (kompakte Liste der Agent-Pläne des Kontos mit Änderungen, die Pages von sich aus sendet; siehe [Erweiterung plans.v1](#erweiterung-plansv1)), `plans.flow.v1` (vollständige, eingefrorene Ablaufstruktur eines Laufs mit Start, Ende, Entscheidungen, Schleifen, Iterationen und Zuständen auf Anfrage; siehe [Erweiterung plans.flow.v1](#erweiterung-plansflowv1)), `plans.flow.details.v1` (Versuche, Modelle, Zeiten und sichere Fehlerhinweise je Schritt, siehe [Schrittdetails](#erweiterung-plansflowdetailsv1)), `plans.control.v1` (Pausieren, Fortsetzen und Stoppen eigener Läufe über denselben Dienst wie die Planseite, ohne Starten; siehe [Erweiterung plans.control.v1](#erweiterung-planscontrolv1)), `plans.control.release.v1` (die reservierten Arbeitsplätze beendeter Läufe, die das Konto regulär freigeben darf, und die Aktion `release`; siehe [Arbeitsplatz freigeben](#arbeitsplatz-freigeben)), `plans.edit.v1` (einen Plan auch ohne eigenen Lauf lesen, Tickets für seinen Stapel suchen, den Stapel ausdrücklich speichern und den Plan starten; siehe [Erweiterung plans.edit.v1](#erweiterung-planseditv1)), `plans.edit.models.v1` (Modell und Reasoning je Agent-Knoten, siehe [Erweiterung plans.edit.models.v1](#erweiterung-planseditmodelsv1)), `plans.team.v1` (einen Lauf eines lesbaren Plans lesen, auch wenn eine andere Person ihn gestartet hat, nur lesend; siehe [Erweiterung plans.team.v1](#erweiterung-plansteamv1)) `chat.v1` (Chat mit Pica in denselben Unterhaltungen wie im Web, samt Dateianhängen über HTTP am selben Port; siehe [Erweiterung chat.v1](#erweiterung-chatv1)) `chat.delete` (Löschen einer Unterhaltung; siehe [Erweiterung chat.delete](#erweiterung-chatdelete)) und `conversations.v1` (gespeicherte Unterhaltungen mit Personen, Agents und Gruppen samt Sprachnachrichten, Push, Werkzeugen und Dauer der Antworten, Wiederholen, Rückfragen, Stopp und Status der Agents; siehe [Erweiterung conversations.v1](#erweiterung-conversationsv1)), `conversations.stream.v1` (die Teile der Antworten, die Agents gerade schreiben, auf Anforderung; siehe [Live-Antworten in der App](#live-antworten-in-der-app)) und `conversations.mentions.v1` (das Erwähnungsverzeichnis der Chat-Seite je Unterhaltung; siehe [Erwähnungsverzeichnis](#erwähnungsverzeichnis-conversationsmentionsv1)).

[`usage.v1`](#erweiterung-usagev1) liefert die Kontingentkarten der KI-Konten
auf Anfrage.

[`tickets.v1`](#erweiterung-ticketsv1) liefert ein Ticket, das das Konto lesen
darf, samt seinen sichtbaren Teilaufgaben auf Anfrage, nur lesend.

[`pica.settings.v1`](#erweiterung-picasettingsv1) lässt Agent-Administratoren
die systemweite Pica-Einstellung (An/Aus, Modell und Reasoning) über denselben
Dienst wie die Agent-Einstellungen im Web lesen und speichern.

## Einrichtung durch einen Administrator

Einstellungen → Verbindungen zeigt Administratoren im Admin-Modus oben die Karte „Pica Mobile“:

- **WebSocket-Port**: eine ganze Zahl von 1 bis 65535. Eingaben außerhalb davon lassen sich nicht speichern.
- **Verbindungsadresse**: `ws://<Host>:<Port>/pica-mobile`, die Adresse für die App. Sie ändert sich mit der Eingabe und gilt nach dem Speichern.
- **Speichern** bindet den Port, schreibt ihn in die Konfiguration und lässt den Endpunkt dort lauschen.

Der Host der Adresse ist nie `localhost`, denn der zeigt auf das Smartphone selbst. Pages nimmt (1) eine in der Konfiguration gesetzte `listenAddress`, sonst (2) den Host, mit dem der Administrator Pages im Browser geöffnet hat, und fällt bei einem Loopback-Namen auf (3) die erste externe IPv4-Adresse des Servers zurück. Findet sich keine, zeigt die Karte stattdessen einen Hinweis, Pages über die Netzwerkadresse des Servers zu öffnen.

Andere Benutzer sehen die Karte nicht. Der Server prüft die Berechtigung bei jedem Speichern erneut (aktiver Administrator im Admin-Modus), unabhängig davon, was die Oberfläche anzeigt.

### Speicherung und Neustart

Der Port steht in `~/.pages/config.toml` als `picaMobilePort`. Ohne den Schlüssel ist der Endpunkt aus und es wird kein zusätzlicher Port geöffnet. Beim Start lauscht Pages auf dem gespeicherten Port; ein Neustart behält die Einstellung. Der Schlüssel darf auch von Hand gesetzt werden; ein Wert außerhalb von 1 bis 65535 verhindert den Start mit einer Fehlermeldung zur Konfiguration, wie bei `port`. Der Endpunkt lauscht auf derselben Schnittstelle wie Pages (`listenAddress`, sonst auf allen).

### Betrieb über pages-core

Mit `picaMobileRelayPort` in der Konfiguration hält der Dienst `pages-core` den Port statt des API-Prozesses: Er lauscht auf `picaMobilePort` (gleiche Schnittstelle, gleicher Pfad, gleiche Datei-Endpunkte) und reicht jede Verbindung und jede Dateianfrage unverändert an den Endpunkt der API auf `127.0.0.1:<picaMobileRelayPort>` weiter. Anmeldung, Sitzungsprüfung und alle Nachrichten entscheidet weiter die API; die App merkt keinen Unterschied und braucht kein Update. Ein Neustart der API beendet die Verbindung mit Code 1001 wie ein Pages-Neustart, und die App verbindet sich wie unten beschrieben neu; solange die API nicht erreichbar ist, beantwortet `pages-core` den Handshake mit HTTP 502. Ein Portwechsel in den Einstellungen gilt erst, wenn `pages-core` den neuen Port bedient; sonst bleibt die bisherige Einstellung gespeichert, auch „kein Port“. Antwortet die API auf eine Dateianfrage nicht binnen 10 Sekunden nach der vollständigen Anfrage, antwortet `pages-core` mit HTTP 504. Einrichtung und Rückweg: [deploy/core/README.md](../deploy/core/README.md#websocket-relay).

### Portwechsel

Ein Portwechsel läuft in dieser Reihenfolge: neuen Port binden, Konfiguration schreiben, erst dann den alten Listener samt seiner Verbindungen schließen (Close-Code 1001). Scheitert ein Schritt, bleibt der bisherige Listener mit seinen Verbindungen und der gespeicherten Konfiguration unverändert. Die Karte meldet den Grund:

| Ursache                                | Meldung der Karte                                         |
| -------------------------------------- | --------------------------------------------------------- |
| Port belegt (`EADDRINUSE`)             | Port N ist bereits belegt. Wähle einen anderen Port.      |
| Port des Pages-Webservers              | Port N nutzt Pages selbst. Wähle einen anderen Port.      |
| Port unter 1024 ohne Rechte (`EACCES`) | Port N erfordert höhere Rechte. Wähle einen Port ab 1024. |
| anderer Bindefehler                    | Auf Port N kann Pages nicht lauschen. …                   |
| Konfiguration nicht schreibbar         | Der Port konnte nicht gespeichert werden. …               |

Konnte der gespeicherte Port beim Start nicht gebunden werden (zum Beispiel weil ihn inzwischen ein anderes Programm belegt), läuft Pages normal weiter, schreibt eine Warnung ins Protokoll und die Karte zeigt „Der Endpunkt ist derzeit nicht aktiv“ mit dem Grund. Speichern versucht es erneut.

Der Endpunkt gehört zum Produktionsserver (`pnpm start`); der Vite-Entwicklungsserver bindet ihn beim Start nicht.

## Verbindungsaufbau

```text
App                                           Pages
 |  WebSocket-Handshake  ws://HOST:PORT/pica-mobile
 |--------------------------------------------->|   Pfad ungleich /pica-mobile: HTTP 404
 |                                              |   mehr als 100 Verbindungen:  HTTP 503
 |  {"version":1,"type":"auth", ...}   (binnen 10 s)
 |--------------------------------------------->|
 |  {"version":1,"type":"connected", ...}       |
 |<---------------------------------------------|
 |  {"version":1,"type":"ping", ...}            |
 |--------------------------------------------->|
 |  {"version":1,"type":"pong", ...}            |
 |<---------------------------------------------|
```

Der Handshake verlangt weder Cookies noch Header oder Subprotokoll. Eine Browser- oder App-Herkunft (`Origin`) wird nicht ausgewertet, denn der Endpunkt liest keine Cookies; berechtigt ist allein, wer sich mit einer `auth`-Nachricht ausweist. Ein einfacher HTTP-Aufruf des Ports ohne Upgrade wird mit `426 Upgrade Required` beantwortet. Einzige Ausnahme sind die drei Datei-Endpunkte der Erweiterung `chat.v1` unter `/pica-mobile/chat/attachments` (siehe [Dateien](#dateien)); ohne `chat.v1` antworten auch sie mit 426.

Bis `auth` gelingt, lehnt Pages jede andere Nachricht mit `authentication_required` ab. Wer nicht binnen 10 Sekunden erfolgreich authentifiziert, wird mit Code 1008 getrennt.

## Nachrichtenformat

Jede Nachricht ist ein WebSocket-**Textframe** mit einem JSON-Objekt. Nachrichten des Clients sind höchstens 16 KiB (`16384` Bytes) groß; einzig `chat_send` der Erweiterung `chat.v1` darf nach der Anmeldung bis 128 KiB (`131072` Bytes) groß sein (siehe [Grenzen von chat.v1](#grenzen-von-chatv1)). Die Antworten von Pages unterliegen dieser Grenze nicht (ein `avatar` trägt bis zu 128 KiB Bilddaten). Ausgenommen davon sind die Antworten der Erweiterung `notifications.v1`: der Client beendet die Verbindung bei einem Frame über 16384 UTF-16-Codeeinheiten, deshalb hält Pages sie darunter (siehe [notification_event](#notification_event_get-und-notification_event)). Die Nachrichten `plans` und `plan` der Erweiterung `plans.v1` sind höchstens 262144 UTF-16-Codeeinheiten lang, die Antworten `chat_*` der Erweiterung `chat.v1` höchstens 524288. Binärframes lehnt Pages ab. In beide Richtungen gilt dieselbe Hülle:

```json
{
  "version": 1,
  "type": "auth",
  "requestId": "6f1c2a",
  "payload": {}
}
```

| Feld        | Typ              | Bedeutung                                                                                                                                                        |
| ----------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`   | ganze Zahl       | Version des Formats. Pages unterstützt `1`. Eine andere Version wird mit `unsupported_version` abgelehnt.                                                        |
| `type`      | Text             | Nachrichtenart, siehe unten.                                                                                                                                     |
| `requestId` | Text oder `null` | Vom Client gewählte Kennung, 1 bis 64 Zeichen aus Buchstaben, Ziffern, `.`, `_`, `:`, `-`. Die Antwort wiederholt sie. In Fehlerantworten auf Unlesbares `null`. |
| `payload`   | Objekt           | Inhalt der Nachricht; immer ein Objekt, ohne Inhalt `{}`. Unbekannte Felder im Payload werden ignoriert.                                                         |

Pages prüft in dieser Reihenfolge: gültiges JSON-Objekt, `version` ganzzahlig und unterstützt, `requestId` und `type` vorhanden und gültig, `payload` ein Objekt, bekannter `type`, gültiger Payload.

### Client → Pages

**`auth`** weist die Verbindung als Pages-Benutzer aus. Der Payload hat zwei Formen:

```json
{ "version": 1, "type": "auth", "requestId": "a1",
  "payload": { "method": "password", "username": "anna", "password": "…" } }

{ "version": 1, "type": "auth", "requestId": "a2",
  "payload": { "method": "session", "token": "…" } }
```

`username` höchstens 200, `password` höchstens 1000, `token` höchstens 256 Zeichen.

**`ping`** hält die Verbindung wach und misst die Laufzeit. Nur nach erfolgreichem `auth` zulässig.

```json
{ "version": 1, "type": "ping", "requestId": "p1", "payload": {} }
```

### Pages → Client

**`connected`** antwortet auf ein erfolgreiches `auth`:

```json
{
  "version": 1,
  "type": "connected",
  "requestId": "a1",
  "payload": {
    "connectionId": "0d8b7c1e-6f3a-4a52-9c27-2b6a5d6c9e10",
    "user": { "id": "…", "username": "anna", "displayName": "Anna Beispiel" },
    "sessionToken": "…",
    "heartbeat": {
      "intervalMilliseconds": 20000,
      "timeoutMilliseconds": 45000
    },
    "server": {
      "version": "0.1.0",
      "protocolVersions": [1],
      "capabilities": ["dashboard.v1"]
    }
  }
}
```

`sessionToken` ist bei `method: "password"` das neu ausgestellte Sitzungstoken und sonst `null`. Die App speichert das Token im sicheren Speicher des Geräts und meldet sich danach mit `method: "session"` an; das Passwort behält sie nicht.

`server.capabilities` nennt die Erweiterungen von Version 1, die diese Verbindung beantwortet. Pages nennt `dashboard.v1` nur, wenn es den gesamten Vertrag der Erweiterung beantwortet; `notifications.v1`, `notifications.push.fcm` und `notifications.team.v1` folgen eigenen Regeln (siehe [Capabilities](#capabilities)), `plans.v1` nennt Pages nur, wenn es `plans_sync` und `plan_get` beantwortet (siehe [Erweiterung plans.v1](#erweiterung-plansv1)), `plans.flow.v1` nur zusammen mit `plans.v1` (siehe [Erweiterung plans.flow.v1](#erweiterung-plansflowv1)), `plans.flow.details.v1` nur zusammen mit `plans.flow.v1` (siehe [Schrittdetails](#erweiterung-plansflowdetailsv1)), `plans.control.v1` nur zusammen mit `plans.v1` und nur, solange die Laufsteuerung verfügbar ist (siehe [Erweiterung plans.control.v1](#erweiterung-planscontrolv1)), `plans.control.release.v1` nur zusammen mit `plans.control.v1` und `plans.flow.details.v1` (siehe [Arbeitsplatz freigeben](#arbeitsplatz-freigeben)), `plans.edit.v1` nur zusammen mit `plans.v1` und nur, solange die Planbearbeitung verfügbar ist (siehe [Erweiterung plans.edit.v1](#erweiterung-planseditv1)), `plans.edit.models.v1` nur zusammen mit `plans.edit.v1` (siehe [Erweiterung plans.edit.models.v1](#erweiterung-planseditmodelsv1)), `plans.team.v1` nur zusammen mit `plans.v1` (siehe [Erweiterung plans.team.v1](#erweiterung-plansteamv1)), `chat.v1` nur, wenn es die acht Chat-Anfragen und die Datei-Endpunkte beantwortet (siehe [Erweiterung chat.v1](#erweiterung-chatv1)), `chat.delete` nur zusammen mit `chat.v1` und nur, wenn es `chat_delete` beantwortet (siehe [Erweiterung chat.delete](#erweiterung-chatdelete)). Ein Pages ohne das Feld kennt die Erweiterungen nicht; ein Client behandelt ein fehlendes Feld wie eine leere Liste und fragt dann weder ein Dashboard ab noch registriert er sich für Push.

**`pong`** antwortet auf `ping`:

```json
{
  "version": 1,
  "type": "pong",
  "requestId": "p1",
  "payload": { "serverTime": "2026-10-23T10:00:00.000Z" }
}
```

**`error`** lehnt eine Nachricht oder die Verbindung ab. Fehler sind strukturiert, der Inhalt der abgelehnten Nachricht wird nie zurückgegeben:

```json
{
  "version": 1,
  "type": "error",
  "requestId": "a1",
  "payload": {
    "code": "authentication_failed",
    "message": "The credentials are not valid."
  }
}
```

`message` ist englischer Entwicklertext; die App zeigt eigene Texte zum `code`. Zusatzfelder: `supportedVersions` (bei `unsupported_version`), `retryAfterSeconds` (bei `too_many_attempts`), `currentRevision` (bei `conflict` von `plan_run_control`, von `plans.edit.v1` und von `pica_settings_save`), `reason` (bei `invalid_request` von `plans.edit.v1` und von `pica_settings_save` und bei einer abgelehnten `release` von `plans.control.release.v1`, soweit sie einen Grund nennt: der Pages-Code der Ablehnung) und `plan` (bei `conflict` und `plan_locked` von `plans.edit.v1`: der Plan, wie er jetzt ist). Bei einem Konflikt mit [plans.edit.models.v1](#erweiterung-planseditmodelsv1) kommen `changedBy` und `changedAt` hinzu.

### Fehlercodes

| `code`                     | Wann                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Folge                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `invalid_message`          | kein JSON-Objekt, Pflichtfeld fehlt oder ungültig, Payload ungültig, Binärframe; `avatar_get` mit einer Version, die nicht (mehr) die aktuelle des Kontos ist; `notification_register` mit einer anderen Plattform als `android`, einem anderen Provider als `fcm` oder ungültigem Token, `preview` oder `deviceId`                                                                                                                                                                                                                                                                             | Verbindung bleibt                                                                    |
| `unsupported_version`      | `version` nicht unterstützt (`supportedVersions` nennt die erlaubten)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Verbindung bleibt                                                                    |
| `unknown_type`             | `type` unbekannt, auch `dashboard_get` und `avatar_get` bei einem Pages ohne `dashboard.v1`, die drei `notification_*`-Anfragen bei einem Pages ohne `notifications.v1`, `notification_settings_get` und `notification_settings_set` bei einem Pages ohne `notifications.team.v1` und `plans_sync` und `plan_get` bei einem Pages ohne `plans.v1`, die vier Anfragen von `plans.edit.v1` bei einem Pages ohne `plans.edit.v1`, Anfragen zur Modellwahl ohne `plans.edit.models.v1`, die acht `chat_*`-Anfragen bei einem Pages ohne `chat.v1`, `chat_delete` bei einem Pages ohne `chat.delete` | Verbindung bleibt                                                                    |
| `authentication_required`  | andere Nachricht als `auth` vor erfolgreicher Authentifizierung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Verbindung bleibt                                                                    |
| `authentication_failed`    | Zugangsdaten oder Sitzungstoken ungültig, Konto deaktiviert; auch bei später beendeter Sitzung, auch als Antwort auf ein `dashboard_get` oder `avatar_get`                                                                                                                                                                                                                                                                                                                                                                                                                                      | nach 3 Fehlversuchen getrennt; ist die Sitzung beendet, wird die Verbindung getrennt |
| `password_change_required` | das Konto muss in Pages zuerst sein Passwort ändern                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | wie `authentication_failed`                                                          |
| `too_many_attempts`        | die Anmeldesperre von Pages greift (`retryAfterSeconds`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | wie `authentication_failed`                                                          |
| `already_authenticated`    | zweites `auth` auf einer authentifizierten Verbindung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Verbindung bleibt                                                                    |
| `rate_limited`             | mehr als 30 Nachrichten in 10 Sekunden                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Verbindung wird getrennt                                                             |
| `busy`                     | mehr als 24 unerledigte Nachrichten auf der Verbindung; Pages hat die Nachricht nicht bearbeitet, sie darf unverändert mit derselben `requestId` wiederholt werden                                                                                                                                                                                                                                                                                                                                                                                                                              | Verbindung bleibt; fünf abgelehnte Nachrichten in Folge trennen sie                  |
| `server_unavailable`       | Pages kann die Nachricht gerade nicht entscheiden (zum Beispiel vor Abschluss des Setups); `notification_register`, solange Pages keinen verwendbaren FCM-Sender hat                                                                                                                                                                                                                                                                                                                                                                                                                            | Verbindung bleibt                                                                    |

Fünf abgelehnte Nachrichten in Folge trennen die Verbindung (Code 1008, „Too many rejected messages“); eine gültige Nachricht setzt den Zähler zurück. Auch `busy` zählt als Ablehnung; die Grenzen und das Verhalten bei einem Stau beschreibt [Startanfragen und Warteschlange](#startanfragen-und-warteschlange).

Die fachlichen Ablehnungen `forbidden`, `not_found` und `invalid_request` von `calendar.v1`, `plans.control.v1` und `plans.edit.v1`, `forbidden`, `conflict` und `invalid_request` von `pica.settings.v1`, `conflict` von `plans.control.v1` und `plans.edit.v1` sowie `plan_locked` von `plans.edit.v1` lassen die Verbindung bestehen; ihre Bedeutung beschreiben die Abschnitte der Erweiterungen. `plan_run_control` ergibt bei einem Pages ohne `plans.control.v1` `unknown_type`, ebenso `pica_settings_get` und `pica_settings_save` bei einem Pages, das den Dienst der Pica-Einstellungen nicht anbindet.

## Erweiterung dashboard.v1

Die Erweiterung liefert der angemeldeten App echte Daten des Kontos: Profil, die eigenen aktiven Plan-Läufe, die sichtbaren Projekte mit den Ticketzahlen der Web-Übersicht, die unfertigen Läufe des Teams, die eigenen Tickets in Review und die nächsten eigenen Aufgaben, dazu das Profilbild. Sie folgt dem vereinbarten Dashboard-Vertrag des Clients (Pica Mobile, `docs/wire-contract.md`, Revision vom 30.10.2026) in der damals abgestimmten Fassung; offene Abstimmungspunkte stehen am Ende des Abschnitts. Hülle, Authentifizierung, Heartbeat, Rate-Limit und Fehlerregeln von Version 1 gelten unverändert; die Erweiterung führt weder eine zweite Anmeldung noch einen Push- oder Livekanal, Chat oder Plansteuerung ein und liest nur: sie verändert keine fachlichen Daten (die Sitzungsprüfung vermerkt wie bei jeder Nachricht die letzte Nutzung der Sitzung). Die App fragt nach der Anmeldung, beim Wechsel in den Vordergrund, nach einer Wiederverbindung und beim Herunterziehen zum Aktualisieren; ein `dashboard` sendet Pages nie von sich aus. Von sich aus sendet Pages nur die Änderungen der Planliste der Erweiterung [plans.v1](#erweiterung-plansv1).

Pages nennt `dashboard.v1` in `connected.payload.server.capabilities` nur, wenn es den ganzen Vertrag dieses Abschnitts beantwortet; ein Profilbild, das Pages nicht liefern kann, ist dabei kein Ausfall, sondern `avatar: null`. Ein Pages ohne die Erweiterung beantwortet `dashboard_get` und `avatar_get` mit `unknown_type`.

### dashboard_get und dashboard

**`dashboard_get`** (Client → Pages) ist nur nach erfolgreichem `auth` zulässig, sonst gilt `authentication_required`. Der Payload ist `{}`; unbekannte Felder werden ignoriert.

```json
{ "version": 1, "type": "dashboard_get", "requestId": "d1", "payload": {} }
```

**`dashboard`** (Pages → Client) antwortet mit derselben `requestId`, bei einem Fehler antwortet ein `error`:

```json
{
  "version": 1,
  "type": "dashboard",
  "requestId": "d1",
  "payload": {
    "profile": {
      "accountId": "…",
      "displayName": "Anna Beispiel",
      "avatar": {
        "version": "f52bc69469b7abc50445154f71210b98",
        "mimeType": "image/png"
      }
    },
    "runs": {
      "status": "ready",
      "items": [
        {
          "id": "…",
          "planId": "…",
          "name": "Release-Ablauf",
          "ticket": "PROJ-42",
          "startedByAccountId": "…",
          "status": "running",
          "canResume": false,
          "stages": [
            {
              "id": "stage-…",
              "kind": "step",
              "steps": [
                {
                  "id": "…",
                  "number": 2,
                  "name": "Planer",
                  "status": "completed"
                }
              ]
            },
            {
              "id": "stage-…",
              "kind": "parallel",
              "steps": [
                {
                  "id": "…",
                  "number": 3,
                  "name": "Prüfer A",
                  "status": "running"
                },
                {
                  "id": "…",
                  "number": 4,
                  "name": "Prüfer B",
                  "status": "failed"
                }
              ]
            },
            {
              "id": "stage-…",
              "kind": "loop",
              "steps": [
                {
                  "id": "…",
                  "number": 5,
                  "name": "Review-Schleife",
                  "status": "blocked"
                }
              ]
            }
          ]
        }
      ]
    },
    "projects": {
      "status": "ready",
      "items": [
        {
          "id": "…",
          "name": "Alpha",
          "icon": null,
          "assigned": true,
          "progress": { "percent": 40, "completed": 2, "total": 5 },
          "statuses": [
            { "key": "todo", "name": "To Do", "count": 1 },
            { "key": "in_progress", "name": "In Arbeit", "count": 1 },
            { "key": "review", "name": "Review", "count": 1 },
            { "key": "done", "name": "Done", "count": 2 }
          ]
        },
        {
          "id": "…",
          "name": "Beta",
          "icon": null,
          "assigned": false,
          "progress": null,
          "statuses": [
            { "key": "todo", "name": "To Do", "count": 0 },
            { "key": "done", "name": "Done", "count": 0 }
          ]
        }
      ]
    },
    "teamRuns": {
      "status": "ready",
      "items": [
        {
          "id": "…",
          "planId": "…",
          "planName": "Release-Ablauf",
          "projectId": "…",
          "projectName": "Alpha",
          "status": "running",
          "startedAt": "2026-12-16T08:30:00.000Z",
          "isOwn": false,
          "startedByName": "Bernd Beispiel",
          "waitingForWorkspace": false,
          "canOpen": true,
          "step": "Review",
          "done": 3,
          "total": 7
        }
      ]
    },
    "reviewTickets": {
      "status": "ready",
      "items": [
        {
          "id": "…",
          "key": "PROJ-42",
          "title": "Login prüfen",
          "project": "Alpha"
        }
      ]
    },
    "tasks": {
      "status": "ready",
      "items": [
        {
          "id": "…",
          "key": "PROJ-43",
          "title": "Export bauen",
          "status": "In Arbeit",
          "inProgress": true,
          "project": "Alpha"
        }
      ]
    }
  }
}
```

**Abschnitte.** `runs`, `projects`, `teamRuns`, `reviewTickets` und `tasks` haben je einen `status`: `ready` mit `items` (eine leere Liste heißt: erfolgreich keine Datensätze), `forbidden` (das Konto darf den Abschnitt nicht lesen) oder `error` (Pages kann ihn gerade nicht liefern); die beiden letzten tragen keine `items`. Ein Abschnitt, der nicht lieferbar ist, hindert die übrigen nicht. `teamRuns`, `reviewTickets` und `tasks` sowie `projects.items[].statuses` sind Zusätze: Ein Pages, das sie nicht kennt, lässt sie weg, und die App blendet den jeweiligen Teil dann aus; eine App, die sie nicht kennt, ignoriert die Felder, alle bisherigen Felder behalten Form und Bedeutung. `profile.accountId` ist immer die Konto-ID der authentifizierten Verbindung.

**Profil.** `avatar` ist `null` oder `{ version, mimeType }`. `null` bedeutet: das Konto hat kein Bild als Avatar gewählt, oder sein Bild ist beschädigt, von einem nicht unterstützten Typ, zu groß zum Dekodieren (mehr als 25 Millionen Pixel) oder lässt sich nicht verkleinern. Das hindert den übrigen Abruf nie.

**Läufe.** Geliefert werden nur laufende, noch nicht beendete Läufe, die das angemeldete Konto selbst gestartet hat (`startedByAccountId` ist immer dieses Konto). Läufe anderer, auch in einem mit dem Konto geteilten Plan oder unter gleichem Plannamen, kommen nie vor; ebenso keine beendeten Läufe (erfolgreich, fehlgeschlagen, abgebrochen) und keine Läufe, deren Plan oder Ressourcen das Konto nicht mehr lesen darf. Jeder Lauf wird mit denselben Prüfungen gelesen wie beim Öffnen auf der Planseite.

- `id` ist die Lauf-ID, `planId` der Plan, `name` der Planname beim Start, `ticket` der Schlüssel des einen Tickets, an dem der Lauf arbeitet; fehlt, wenn der Lauf kein Ticket oder mehrere hat.
- `status` ist `running`, `pausing`, `paused` oder `stopping`. Pages kennt keinen Laufzustand `blocked`, meldet ihn also nie; `completed`, `cancelled` und `failed` kommen nur vor, wenn ein Lauf nicht mehr aktiv ist, und werden dann nicht geliefert.
- `canResume` ist `true` nur bei einem pausierten Lauf, den das Konto jetzt nachweislich fortsetzen darf (eigener Lauf, bearbeitbarer Plan, gültige Fortsetzungsgrenze, Plan und Arbeitsumgebung unverändert benutzbar); sonst `false`.
- `stages` stammt aus dem Schnappschuss des Laufs, also aus der Planversion, die der Lauf ausführt, nicht aus der gespeicherten Plan-Zeichenfläche und nicht aus Array-Positionen. Eine Stufe fasst die Schritte zusammen, die auf derselben Stufe des Ablaufs stehen (längster Weg ab Start): `step` für einen Schritt, `parallel` für mehrere nebeneinander, `loop` für eine Schleife; die Schleife ist dann der eine Schritt der Stufe. Start und Ende sind keine Schritte. `id` einer Stufe ist `stage-` und die ID ihres ersten Schritts.
- `steps[].number` ist die Nummer, die Pages dem Knoten im Ablauf gibt (Start ist Nummer 1, der erste Schritt also 2); sie stimmt mit der Nummerierung auf der Planseite überein. `name` ist der Name des Schritts im Lauf.
- `steps[].status` ist `waiting`, `running`, `paused`, `blocked` (wartet hinter einem fehlgeschlagenen oder abgebrochenen Vorgänger), `completed`, `failed` oder `cancelled`.
- Ergebnisse, Ausgaben, Sitzungen, Prompts, Agent-Parameter und Dateipfade eines Laufs gehören nie zur Antwort.

**Projekte.** Geliefert werden alle Projekte, die das Konto nach seinen aktuellen Rechten sehen darf (dieselbe Auswahl wie in der Projektübersicht des Pages-Dashboards), zuletzt geänderte zuerst, höchstens 100. Ein Projekt, dessen Rechte entzogen wurden, kommt nicht vor; archivierte Projekte kommen nicht vor. Darf das Konto nicht an Projekten teilnehmen, ist der Abschnitt `forbidden`.

- `assigned` ist `true`, wenn das Konto Mitglied des Projekts ist, sonst `false`. Ältere App-Versionen blenden Projekte mit `assigned: false` aus.
- `icon` ist immer `null`: Pages speichert Projektsymbole als Bild, nicht als Namen.
- `progress` ist `{ percent, completed, total }` oder `null`. Die Zahlen sind die echten Ticketzahlen des Projekts, so wie die Projektübersicht des Pages-Dashboards sie zählt (nicht archivierte Tickets, die das Konto sehen darf): `total` ist die Zahl aller Tickets, `completed` die Zahl der Tickets in einem Status, der als erledigt gilt, `percent` der auf ganze Prozent gerundete Anteil `completed / total`. Hat das Projekt kein Ticket, gibt es nichts zu zählen und `progress` ist `null`; Pages erfindet weder Nullen noch übernimmt es den von Hand gepflegten Prozentwert des Projekts.
- `statuses` (Zusatz) nennt jeden Status des Boards des Projekts in der Reihenfolge des Boards als `{ key, name, count }`; `count` ist die Zahl der nicht archivierten Tickets des Projekts in diesem Status, die das Konto sehen darf, auch `0`. `key` ist der Schlüssel des Status, etwa `in_progress`, `name` sein Anzeigename.

**Team-Läufe** (`teamRuns`, Zusatz). Die unfertigen Läufe der Pläne, die das Konto lesen darf, gleich wer sie gestartet hat, neueste zuerst, höchstens 5. Es ist dieselbe Auswahl wie die Liste „Läuft gerade“ des Pages-Dashboards; sie steht in einem eigenen Abschnitt und nie in `runs`, der weiter nur eigene Läufe enthält. Ein Lauf kommt nur vor, solange das Konto seinen Plan lesen darf, geprüft bei jeder Antwort mit denselben Regeln wie die Planseite.

- `id` ist die Lauf-ID; sie ist das `runId` von `plan_get` ([plans.team.v1](#erweiterung-plansteamv1)). `planId`, `planName`, `projectId` und `projectName` nennen Plan und Projekt, Namen sind höchstens 200 Zeichen lang.
- `status` ist `running`, `pausing`, `paused` oder `stopping`. `startedAt` ist die ISO-8601-Zeit des Starts.
- `isOwn` ist `true`, wenn das Konto den Lauf selbst gestartet hat, sonst `false`; `startedByName` ist der Anzeigename der Person, die ihn gestartet hat. `waitingForWorkspace` ist `true`, solange der Lauf auf eine Arbeitsumgebung wartet, bevor er einen Schritt beginnt.
- `canOpen` ist `true`, wenn das Konto den Lauf in `plan_get` ganz lesen darf. Sonst ist es `false`: Dann fehlt dem Konto das Leserecht auf Inhalte, die der Lauf benutzt hat (Tickets, Wiki-Seiten oder Arbeitsumgebungen), und Pages liefert den Lauf nicht aus, auch nicht teilweise.
- `step`, `done` und `total` (der Name des Schritts, der gerade läuft, die erledigten und alle Schritte, gezählt wie in der Zeile von `plans`) fehlen, solange `canOpen` `false` ist; `step` fehlt außerdem, wenn gerade kein Schritt läuft.
- Fremde Läufe sind nur lesbar: Die App steuert sie nicht (siehe [plans.team.v1](#erweiterung-plansteamv1)).

**Tickets in Review** (`reviewTickets`, Zusatz). Die eigenen offenen Tickets in Review, zuletzt geänderte zuerst, höchstens 5, in derselben Auswahl wie der Block „Braucht dich“ des Pages-Dashboards: dem Konto oder einer seiner Gruppen zugewiesen, nicht archiviert, Status mit dem Schlüssel `review` in der Ablaufdefinition jedes Projekts, ein erledigter Status zählt nie. Ein Eintrag ist `{ id, key, title, project? }`; `project` ist der Projektname, `title` und `project` sind höchstens 200 Zeichen lang.

**Aufgaben** (`tasks`, Zusatz). Die nächsten eigenen offenen Tickets in der Reihenfolge von „Meine Aufgaben“ des Pages-Dashboards, höchstens 5; die Reihenfolge wird vor der Begrenzung angewendet. Ein Eintrag ist `{ id, key, title, status, inProgress?, project? }`: `status` ist der Anzeigename des Status, `inProgress` ist `true` nur, wenn der Status den Schlüssel `in_progress` hat, und fehlt sonst. Beide Ticketlisten lesen über denselben Ticketdienst wie die Webseiten, das Konto sieht darin nur, was es dort sehen darf.

**Antwortgröße.** Ein `dashboard` ist höchstens 262144 UTF-16-Codeeinheiten lang. Würde es länger, lässt Pages zuerst `statuses` aller Projekte weg und kürzt dann die Projektliste vom Ende her, jeweils um die Hälfte, bis es passt. Die übrigen Abschnitte sind auf wenige kurze Einträge begrenzt.

### avatar_get und avatar

**`avatar_get`** holt das Bild, das das Dashboard angekündigt hat. Der Payload ist `{ "version": "…" }` (1 bis 64 Zeichen aus Buchstaben, Ziffern, `.`, `_`, `:`, `-`).

**`avatar`** antwortet mit derselben `requestId`:

```json
{
  "version": 1,
  "type": "avatar",
  "requestId": "v1",
  "payload": {
    "version": "f52bc6…",
    "mimeType": "image/png",
    "data": "<Base64>"
  }
}
```

- Es gibt nur das aktuelle Bild des angemeldeten Kontos; eine Konto-ID nimmt die Nachricht nicht entgegen. Die `version` ist ein Digest der gespeicherten Bildbytes: sie ändert sich mit jedem neuen Bild. Nennt `avatar_get` eine andere als die aktuelle Version (auch die eines anderen Kontos), antwortet `invalid_message`; die App holt dann das Dashboard neu.
- `mimeType` ist `image/jpeg`, `image/png` oder `image/webp`, der Typ des gespeicherten Bildes. `data` ist das auf höchstens 256 Pixel Kantenlänge verkleinerte, neu kodierte Bild in Base64, dekodiert höchstens 131072 Bytes; Metadaten wie Aufnahmeorte entfallen. Pages vergrößert nie.
- Es gibt keine öffentliche Bild-Adresse, kein Token in einer Adresse und keine Cookie-Abhängigkeit: das Bild kommt nur über die authentifizierte Verbindung.

### Rechte, Sitzung und Fehler

- Jede Antwort geht von dem Konto aus, zu dem die Sitzung jetzt gehört, und liest Projekte, Ticketzahlen, Tickets, Läufe und Bild über die Dienste, die die aktuellen Rechte anwenden. Frühere Antworten oder ein Zwischenspeicher der App gelten nichts.
- Ist die Sitzung beendet oder das Konto deaktiviert, antwortet Pages auf das `dashboard_get` oder `avatar_get` mit `authentication_failed` (mit der `requestId` der Anfrage) und trennt mit Code 1008 („Session ended“), wie bei der regelmäßigen Prüfung.
- Kann Pages eine Anfrage gar nicht beantworten (zum Beispiel wegen einer Störung der Datenbank), antwortet es mit `server_unavailable` und derselben `requestId`; die Verbindung bleibt.
- Anfragen laufen nebeneinander, ohne dass eine langsame die übrigen aufhält (siehe [Startanfragen und Warteschlange](#startanfragen-und-warteschlange)); die Antworten tragen die `requestId` ihrer Anfrage. Wie bei jeder Nachricht zählen sie zum Rate-Limit (30 in 10 Sekunden), zu den höchstens 24 unerledigten Nachrichten (weitere erhalten `busy`) und, wenn sie abgelehnt werden, zu den fünf abgelehnten Nachrichten in Folge; eine erfolgreiche Antwort setzt diesen Zähler zurück.

### Abstimmung mit dem Dashboard-Vertrag

Das Vertragsdokument des Clients lag bei der Umsetzung in Pages nicht vor; die Erweiterung folgt der damaligen Beschreibung. Wo der Vertrag Spielraum lässt, hat Pages die kleinste mögliche Abbildung gewählt. Diese Entscheidungen muss der Client bestätigen:

| Punkt                                                  | Entscheidung von Pages                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Fehler bei unbekannter oder veralteter Avatar-Version  | `invalid_message`; kein neuer Fehlercode                                           |
| Laufzustand `blocked`                                  | wird nie gesendet, Pages hat keinen solchen Laufzustand                            |
| `completed`, `cancelled`, `failed` bei Läufen          | werden nie gesendet, nur aktive Läufe kommen vor                                   |
| Schrittzustand                                         | `waiting`, `running`, `paused`, `blocked`, `completed`, `failed`, `cancelled`      |
| Start und Ende des Ablaufs                             | sind keine Schritte; die Nummern behalten die Zählung der Planseite                |
| Schleife (Dashboard)                                   | eine Stufe `loop` mit der Schleife als einem Schritt, ohne ihre Mitglieder         |
| `icon` eines Projekts                                  | immer `null`                                                                       |
| `progress` eines Projekts                              | echte Ticketzahlen wie die Projektübersicht des Web-Dashboards; `null` ohne Ticket |
| `assigned` eines Projekts                              | `true` für Mitglieder, `false` für jedes andere sichtbare Projekt                  |
| `project` eines Tickets in `reviewTickets` und `tasks` | der Projektname als Text                                                           |
| `status` eines Tickets in `tasks`                      | der Anzeigename des Status; `inProgress` bei Schlüssel `in_progress`               |
| Blockierter Lauf (`blocked`)                           | beendet in Pages, daher kein Laufzustand; `attention: "blocked"` in `plans`        |
| `ticket` eines Laufs                                   | nur bei genau einem Ticket                                                         |

## Erweiterung plans.v1

Die Erweiterung liefert der angemeldeten App eine kompakte Liste der Agent-Pläne, die das Konto betreffen, jeweils mit dem neuesten eigenen Lauf: laufende, pausierte und fehlgeschlagene Läufe ebenso wie beendete. Nach dem ersten vollständigen Stand überträgt Pages nur noch Änderungen und sendet sie bei einer Laufänderung auch von sich aus. Sie folgt der vereinbarten Erweiterung; der Vertrag gilt für Pages und Pica Mobile wortgleich. Hülle, Authentifizierung, Heartbeat, Rate-Limit und Fehlerregeln von Version 1 gelten unverändert; `dashboard_get` bleibt unverändert, ältere App-Versionen funktionieren also weiter. Die Erweiterung liest nur und kennt weder Aktionen an Plänen noch Chat.

Pages nennt `plans.v1` in `connected.payload.server.capabilities` nur, wenn die Verbindung `plans_sync` und `plan_get` beantwortet. Ohne die Fähigkeit beantwortet Pages beide Nachrichten mit `unknown_type`. Beide sind nur nach erfolgreichem `auth` zulässig, sonst gilt `authentication_required`.

Die App fragt im Vordergrund weiterhin alle 10 Sekunden mit `plans_sync` ab. Das bleibt als Sicherheitsnetz nötig: Pages meldet von sich aus nur Änderungen eines Laufs, nicht aber Umbenennen oder Löschen eines Plans und keine entzogenen Rechte.

### Welche Pläne und welcher Lauf

- Zur Liste gehören die Pläne, die das Konto jetzt lesen darf und die zusätzlich eine dieser Bedingungen erfüllen: eigener Plan oder Plan des eigenen Teams (beides zusammen ist das Bearbeitungsrecht, `canEdit`), oder es gibt einen eigenen Lauf des Kontos. Global oder anderweitig geteilte Pläne ohne eigenen Lauf gehören nicht dazu.
- Je Plan zählt nur der neueste **eigene** Lauf. Führt nur ein Kollege einen Team-Plan aus, steht der Plan auf `idle`. Läufe anderer Personen stehen weder in `plans` noch in `plan_get` ohne `runId`; die Liste und der Lauf einer Zeile sind weiterhin nur die der Person, die ihn gestartet hat. Einen fremden Lauf eines lesbaren Plans liest nur `plan_get` mit `runId` (siehe [plans.team.v1](#erweiterung-plansteamv1)).

### plans_sync und plans

**`plans_sync`** (App → Pages) nennt die `seq` der letzten `plans`-Nachricht, die die App übernommen hat:

```json
{
  "version": 1,
  "type": "plans_sync",
  "requestId": "s1",
  "payload": { "since": null }
}
```

`since` ist `null` oder eine ganze Zahl ab 1; ein anderer Wert ergibt `invalid_message`.

**`plans`** (Pages → App) antwortet mit der `requestId` der Anfrage oder kommt von Pages aus mit `requestId: null`:

```json
{
  "version": 1,
  "type": "plans",
  "requestId": null,
  "payload": {
    "seq": 412,
    "plans": [
      {
        "id": "p7",
        "status": "running",
        "step": "Review",
        "done": 3,
        "total": 7
      }
    ],
    "removed": ["p2"]
  }
}
```

| Fall                                                                | Nutzlast                                                                                                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `since` ist `null` oder ungleich der aktuellen `seq` der Verbindung | `{ "seq": n, "full": true, "plans": [vollständige Zeilen] }`; die App ersetzt ihre Liste                                                                   |
| `since` gleich der aktuellen `seq`, keine Änderung                  | nur `{ "seq": n }` mit derselben `seq`                                                                                                                     |
| `since` gleich der aktuellen `seq`, Änderungen vorhanden            | `{ "seq": n+1, "plans"?: [...], "removed"?: [...] }`                                                                                                       |
| Von Pages ausgelöst                                                 | wie die Änderungszeile, nur wenn sich etwas geändert hat, frühestens nach dem ersten beantworteten `plans_sync` der Verbindung, höchstens einmal je 300 ms |

- `seq` gilt je Verbindung und steigt mit jeder nicht leeren `plans`-Nachricht um 1; jeder volle Stand ist eine solche Nachricht. Eine neue Verbindung beginnt mit `since: null`, ihr erster voller Stand hat `seq` 1.
- Empfängt die App von Pages ausgelöst eine `seq` ungleich ihrer letzten plus 1, sendet sie `plans_sync` mit `since: null`.
- Antwort und von Pages ausgelöste Nachricht entstehen aus demselben Vergleich mit den zuletzt gesendeten Zeilen der Verbindung und laufen in derselben Reihenfolge wie die übrigen Nachrichten; nichts wird doppelt gesendet.
- Pages überträgt keine Reihenfolge, die App sortiert selbst (siehe unten).

**Zeile.** Eine neue oder vollständige Zeile enthält alle Felder mit Wert. Eine Änderung enthält `id` und nur die geänderten Felder; der Wert `null` bedeutet, dass das Feld weggefallen ist.

| Feld                       | Inhalt                                                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | Plan-ID, höchstens 200 Zeichen                                                                                                                       |
| `name`                     | Planname, höchstens 200 Zeichen, sonst gekürzt                                                                                                       |
| `projectId`, `projectName` | Zusatz: das Projekt des Plans (Name höchstens 200 Zeichen); fehlen nur bei einer Projekt-ID über 200 Zeichen                                         |
| `status`                   | `idle`, `running`, `pausing`, `paused`, `stopping`, `completed`, `failed` oder `cancelled`; `idle` heißt: kein lesbarer eigener Lauf                 |
| `runId`                    | ID des eigenen Laufs; fehlt bei `idle`                                                                                                               |
| `step`                     | Namen der gerade laufenden Schritte, mit `, ` verbunden, höchstens 200 Zeichen; fehlt, wenn keiner läuft                                             |
| `done`, `total`            | erfolgreich erledigte und alle Schritte des Laufs (ganze Zahlen ≥ 0), ohne Start, Ende, Entscheidungen und übersprungene Schritte; fehlen bei `idle` |
| `error`                    | `{ "code": <Text oder null>, "step": <Text oder null> }`; nur vorhanden, wenn ein Schritt oder der Lauf fehlgeschlagen ist                           |
| `at`                       | ISO-8601-Zeit: Ende des Laufs, sonst sein Start; fehlt bei `idle`                                                                                    |
| `startedAt`                | Zusatz: ISO-8601-Zeit des Starts des eigenen Laufs in UTC, auch bei beendetem Lauf; fehlt bei `idle` und bei einer ungültigen Zeit (siehe unten)     |
| `agent`                    | Zusatz: Anzeigename des Agents im laufenden Schritt (der erste laufende Agent-Schritt), höchstens 200 Zeichen; fehlt, wenn kein Agent-Schritt läuft  |
| `attention`                | Zusatz: `failed`, `interrupted`, `blocked` oder `closeout_open`; nur beim beendeten eigenen Lauf, der auf die Person wartet (siehe unten)            |

**`startedAt`.** Die Zeile eines Laufs nennt zusätzlich zu `at` den gespeicherten Start des Laufs als ISO-8601-Zeit in UTC, immer mit `plans.v1` und ohne eigene Capability; eine App, die das Feld nicht kennt, ignoriert es. `at` behält seine Bedeutung (Ende, sonst Start); `startedAt` nennt auch bei einem beendeten Lauf seinen Start, sodass die App die Dauer als `at` minus `startedAt` berechnen kann. Bei `idle` fehlt das Feld. Eine unbekannte oder ungültige gespeicherte Zeit lässt es weg, Pages schätzt sie nie. Es folgt den Regeln jedes anderen Feldes: Beginnt ein neuer Lauf des Plans (Neustart oder Fortsetzung als neuer, verknüpfter Lauf), enthält die Änderungszeile den neuen `startedAt` zusammen mit `runId`, `status` und den übrigen geänderten Feldern; `null` heißt, dass der Plan keinen lesbaren eigenen Lauf mehr hat. Solange derselbe Lauf läuft, pausiert oder endet, bleibt `startedAt` gleich und steht in keiner Änderung.

**`attention`.** Der neueste eigene Lauf eines Plans ist beendet und wartet auf die Person, die ihn gestartet hat, aus denselben Gründen, aus denen die Planseite „Fortsetzen“ anbietet und das Pages-Dashboard den Lauf unter „Braucht dich“ nennt: `failed` (ein Schritt oder der Lauf ist fehlgeschlagen), `interrupted` (der Prozess ging verloren), `blocked` (ein Schritt meldete eine Blockade) und `closeout_open` (der Abschluss ist offen). Ein Lauf, den die Person selbst gestoppt hat, wartet auf niemanden und trägt kein `attention`. Wie im Web zählt nur ein Lauf, dessen Start höchstens 14 Tage zurückliegt. `status` bleibt unverändert (`failed` auch bei `closeout_open`); die App zeigt „Blockiert“ bei `attention: "blocked"`. Pages hat keinen Laufzustand `blocked`: Ein blockierter Lauf ist dort beendet, deshalb gibt es nur dieses Zusatzfeld. In einer Änderungszeile bedeutet `null`, dass `projectId`, `projectName`, `agent` oder `attention` weggefallen sind; eine Änderung, die nur neue Felder enthält, ist eine gültige Zeile (`id` und die geänderten Felder).

`error.code` ist nur ein maschineller Code nach `^[a-z][a-z0-9_.:-]{0,99}$` (derselbe Code wie `reason` der Benachrichtigungen). Jeder andere Fehlerinhalt ergibt `null`, damit Pfade oder Provider-Ausgaben nie übertragen werden. `error.step` ist der höchstens 200 Zeichen lange Name des ersten fehlgeschlagenen Schritts, `null`, wenn nur der Lauf fehlschlug. Zeichenangaben sind UTF-16-Codeeinheiten; ein gekürzter Text endet nie mit einem halben Zeichen.

**Reihenfolge.** Die App sortiert in diese Klassen:

1. `running`, `pausing` oder `stopping` mit `error`
2. `running`, `pausing` oder `stopping`
3. `paused`
4. `failed`
5. alle übrigen

Innerhalb jeder Klasse gilt `at` absteigend und danach `name`; Zeilen ohne `at` stehen zuletzt.

**Obergrenzen.** Eine Verbindung hält höchstens 200 Zeilen, ausgewählt in der obigen Reihenfolge. Fällt eine Zeile dadurch heraus, steht sie in `removed`. `plans` und `plan` sind Text-Frames von höchstens 262144 UTF-16-Codeeinheiten; würde ein `plans` länger, lässt Pages weitere Zeilen vom Ende der Reihenfolge weg, bis es passt, und behandelt sie wie Zeilen über der Zeilengrenze.

### plan_get und plan

**`plan_get`** (App → Pages) fragt nach dem neuesten eigenen Lauf eines Plans, mit dessen Stufen; mit `runId` ([plans.team.v1](#erweiterung-plansteamv1)) nach einem bestimmten Lauf des Plans:

```json
{
  "version": 1,
  "type": "plan_get",
  "requestId": "g1",
  "payload": { "planId": "p7" }
}
```

`planId` ist 1 bis 200 Zeichen lang; `runId` ist optional und ebenfalls 1 bis 200 Zeichen lang.

**`plan`** (Pages → App) antwortet mit derselben `requestId`:

```json
{ "version": 1, "type": "plan", "requestId": "g1", "payload": { "planId": "p7", "access": "ok", "run": { "id": "…", "planId": "p7", "name": "Release-Ablauf", "startedByAccountId": "…", "status": "failed", "canResume": false, "stages": [] } } }

{ "version": 1, "type": "plan", "requestId": "g2", "payload": { "planId": "p2", "access": "gone" } }
```

- `run` hat dieselbe Form wie ein Eintrag aus `dashboard.runs.items` (`id`, `planId`, `name`, optional `ticket`, `startedByAccountId`, `status`, `canResume`, `stages`) und gilt auch für beendete Läufe; `status` kann deshalb auch `completed`, `failed` oder `cancelled` sein.
- `run: null` heißt: Der Plan gehört zur Liste, aber es gibt keinen lesbaren eigenen Lauf.
- `gone` heißt: Der Plan gehört nicht oder nicht mehr zur Liste des Kontos, nach derselben Regel wie `plans`.
- Wäre ein `plan` länger als 262144 Codeeinheiten, kürzt Pages Lauf- und Schrittnamen auf 200 Zeichen; passt es dann immer noch nicht, antwortet Pages mit `server_unavailable`.

### Rechte, Sitzung, Aktualität und Fehler

- Jede Anfrage und jeder von Pages ausgelöste Lesevorgang prüft zuerst die Sitzung. Ist sie beendet oder das Konto deaktiviert, antwortet Pages mit `authentication_failed` (bei einer Anfrage mit deren `requestId`, sonst `null`) und trennt mit Code 1008 („Session ended“).
- Die Planrechte gelten bei **jedem** Lesevorgang: Ein gelöschter Plan oder ein entzogenes Planrecht fällt mit der nächsten Abfrage heraus.
- Den Lauf selbst liest Pages mit denselben Prüfungen wie beim Öffnen auf der Planseite (Ticket, Wiki-Seite, Modell, Arbeitsumgebung). Damit nicht jede Abfrage alle Läufe neu prüft, merkt sich Pages je Verbindung das Ergebnis dieser Prüfung und wiederholt sie nur, wenn der Lauf seit der letzten Prüfung geschrieben wurde oder die Prüfung mehr als 60 Sekunden zurückliegt; abgelaufene Prüfungen holt ein Lesevorgang für höchstens 20 Läufe nach, die ältesten zuerst. Die 60 Sekunden entsprechen der regelmäßigen Sitzungsprüfung der Verbindung. **Der Entzug eines einzelnen Rechts an einem Ticket, einer Wiki-Seite oder einem Modell wird also spätestens nach rund 60 Sekunden wirksam.**
- Scheitert die Prüfung eines Laufs an fehlenden Rechten, steht der Plan auf `idle`, oder er fällt heraus, wenn er nur über diesen Lauf zur Liste gehörte. Kann Pages dagegen nicht lesen (zum Beispiel wegen einer Störung der Datenbank), ist das kein Rechteverlust: Die Anfrage erhält `server_unavailable` mit ihrer `requestId`, und der bisherige Stand der Verbindung (`seq` und zuletzt gesendete Zeilen) bleibt.
- Pages liest von sich aus neu, sobald ein bestätigter Schreibvorgang eines eigenen Laufs etwas ändert, das eine Zeile oder die Ablaufstruktur von [plans.flow.v1](#erweiterung-plansflowv1) zeigt: den Laufstatus, das Ende, den Status eines Schritts (samt Wiederholung und gewähltem Zweig einer Entscheidung), den Zustand einer Schleife, ihrer Iterationen und der Knoten darin, den Steuerungsfehler oder den Fehlercode. Seit der Einführung zählt also auch eine Änderung nur innerhalb einer laufenden Schleife; reine Fortschrittsmeldungen lösen nichts aus. Gesendet wird nur, was sich an den Zeilen der Verbindung ändert: Eine Verbindung ohne `flow` erhält für eine Änderung, die nur in der Schleife liegt, deshalb weiterhin nichts. Ein Laufstart wird mit dem ersten Schreibvorgang des Laufs gemeldet, spätestens findet ihn die nächste Abfrage. Pages wartet nach einer Änderung 300 ms auf weitere und liest dann einmal; ändert sich an den Zeilen nichts, sendet es nichts. Scheitert dieser Lesevorgang, protokolliert Pages das und sendet nichts; die nächste Abfrage holt es nach. Diese Lesevorgänge zählen weder zum Rate-Limit noch zu den unerledigten Nachrichten der App.
- Anfragen zählen wie jede Nachricht zum Rate-Limit (30 in 10 Sekunden), zu den höchstens 24 unerledigten Nachrichten (weitere erhalten `busy`) und, wenn sie abgelehnt werden, zu den fünf abgelehnten Nachrichten in Folge.
- Dauert ein Lesevorgang der Planliste 500 ms oder länger, schreibt Pages `pica_mobile.plans.slow` mit Dauer und Zeilenzahl ins Protokoll.
- **Klartext.** Plannamen, Schrittnamen und Fehlercodes laufen wie alle Nachrichten von Version 1 über `ws://` im Klartext durch das Netz (siehe [Sicherheit](#sicherheit)). Das gilt auch für ausdrücklich angeforderte [Schrittdetails](#erweiterung-plansflowdetailsv1). Prompts, Ausgaben, Pfade und Sitzungsdaten bleiben auf dem Server.

## Erweiterung plans.flow.v1

Die Erweiterung ergänzt [plans.v1](#erweiterung-plansv1) um die vollständige Ablaufstruktur eines Laufs, so wie Pages sie für genau diesen Lauf ausführt, und um einen Zustandsschlüssel, an dem die App erkennt, dass sich daran etwas geändert hat. Sie ist **opt-in**: Nur wer in einer Anfrage `flow: true` mitschickt, bekommt die neuen Felder. Eine App, die die Erweiterung nicht kennt, erhält jede Nachricht von `plans.v1` und `dashboard.v1` Byte für Byte wie bisher, also weder ein neues Pflichtfeld noch einen neuen Enum-Wert in `stages`, `steps[].status` oder den Zeilen. Pages nennt `plans.flow.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.v1`. Ein Pages ohne die Erweiterung ignoriert das unbekannte Feld `flow` (siehe [Nachrichtenformat](#nachrichtenformat)) und antwortet wie bisher; die App erkennt das am Fehlen von `run.flow` und von `state` in den Zeilen.

### Anfragen

- **`plans_sync`** mit `{ "since": …, "flow": true }`: Ab dieser Antwort trägt jede Zeile mit Lauf zusätzlich `state`. Es gilt der Wert der jeweils letzten `plans_sync` der Verbindung; auch die Änderungen, die Pages von sich aus sendet, folgen ihm. Wechselt der Wert, kommen die Schlüssel als geänderte Felder (bzw. `state: null`) wie jede andere Änderung, weil Pages immer gegen die zuletzt gesendeten Zeilen vergleicht.
- **`plan_get`** mit `{ "planId": "…", "flow": true }`: `run` trägt zusätzlich `flow`. Ohne `flow` hat `run` genau die Form von `plans.v1`.
- `flow` ist optional und muss, wenn vorhanden, ein Boolean sein; ein anderer Wert ergibt `invalid_message`.

### Zustandsschlüssel `state` in der Zeile

| Feld    | Inhalt                                                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state` | 16 Hexadezimalzeichen; nur mit `flow`, fehlt bei `idle`. Gleicher Wert heißt gleicher sichtbarer Zustand des Laufs, ein anderer Wert heißt: Die Ablaufstruktur dieses Laufs hat sich geändert. |

Der Schlüssel ändert sich genau dann, wenn sich etwas ändert, das `flow` zeigt: Laufstatus, Ende, Status, Wiederholung oder gewählter Zweig eines Knotens, Zustand, aufgelöste Anzahl oder Ende einer Schleife, eine neue Iteration oder der Status einer Iteration oder eines Knotens darin, Steuerungsfehler oder Fehlercode. Reine Fortschrittsmeldungen ändern ihn nicht. Er ist kein Zähler und trägt keine Reihenfolge, nur Gleichheit.

### `run.flow` in `plan`

```json
{
  "revision": 57,
  "state": "32a56c667e920286",
  "startedAt": "2026-11-09T10:00:00.000Z",
  "progress": { "done": 1, "total": 4 },
  "stages": [
    {
      "id": "stage-start",
      "nodes": [
        {
          "id": "start",
          "kind": "start",
          "number": 1,
          "status": "completed",
          "counted": false
        }
      ]
    },
    {
      "id": "stage-A",
      "nodes": [
        {
          "id": "A",
          "kind": "agent",
          "number": 2,
          "name": "Planer",
          "status": "completed",
          "counted": true
        }
      ]
    },
    {
      "id": "stage-D",
      "nodes": [
        {
          "id": "D",
          "kind": "decision",
          "number": 3,
          "status": "completed",
          "branch": "true",
          "counted": false
        }
      ]
    },
    {
      "id": "stage-C",
      "nodes": [
        {
          "id": "C",
          "kind": "agent",
          "number": 4,
          "name": "Fixer",
          "status": "skipped",
          "counted": false
        },
        {
          "id": "L",
          "kind": "loop",
          "number": 5,
          "name": "Review-Schleife",
          "status": "running",
          "counted": true,
          "loop": {
            "count": { "limit": 3, "mode": "max" },
            "stages": [
              {
                "id": "stage-M1",
                "nodes": [
                  {
                    "id": "M1",
                    "kind": "agent",
                    "name": "Reviewer",
                    "counted": false
                  }
                ]
              },
              {
                "id": "stage-M2",
                "nodes": [
                  {
                    "id": "M2",
                    "kind": "script",
                    "name": "Tests",
                    "counted": false
                  }
                ]
              }
            ],
            "iterationCount": 2,
            "iterations": [
              {
                "id": "L#1",
                "number": 1,
                "status": "completed",
                "nodes": [
                  { "id": "M1", "status": "completed" },
                  { "id": "M2", "status": "completed" }
                ]
              },
              {
                "id": "L#2",
                "number": 2,
                "status": "running",
                "nodes": [
                  { "id": "M1", "status": "completed" },
                  { "id": "M2", "status": "running" }
                ]
              }
            ]
          }
        }
      ]
    },
    {
      "id": "stage-P1",
      "nodes": [
        {
          "id": "P1",
          "kind": "script",
          "number": 6,
          "name": "Lint",
          "status": "waiting",
          "counted": true
        },
        {
          "id": "P2",
          "kind": "script",
          "number": 7,
          "name": "Build",
          "status": "waiting",
          "counted": true
        }
      ]
    },
    {
      "id": "stage-end",
      "nodes": [
        {
          "id": "end",
          "kind": "end",
          "number": 8,
          "status": "waiting",
          "counted": false
        }
      ]
    }
  ]
}
```

**Struktur.** `stages` stammt aus dem privaten Schnappschuss des Laufs, also aus der Planversion, die dieser Lauf ausführt; eine spätere Änderung des Plans im Editor ändert die Darstellung eines älteren Laufs nie. Eine Stufe fasst die Knoten auf derselben Stufe des Ablaufs zusammen (längster Weg ab Start über die Flusskanten, wie die Nummerierung der Planseite); mehrere Knoten in einer Stufe laufen nebeneinander. Die erste Stufe ist Start, die letzte Ende. Innerhalb einer Stufe sind die Knoten nach ID sortiert, wie auf der Planseite. `id` einer Stufe ist `stage-` und die ID ihres ersten Knotens. Knoten, die die Planseite nicht nummeriert (nicht von Start erreichbar), fehlen auch hier. Gruppen erscheinen wie im Lauf als ihre einzelnen Agenten.

**Knoten.**

| Feld      | Inhalt                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      | Knoten-ID der ausgeführten Planversion; stabil über alle Antworten zu diesem Lauf                                                                                                                                                                                                                                                                                                                                                     |
| `kind`    | `start`, `end`, `agent`, `script`, `closeout` (Git-Abschluss), `decision`, `stack` oder `loop`. Die App zeigt eine unbekannte Art als einfachen Knoten, denn spätere Versionen der Erweiterung dürfen Arten ergänzen                                                                                                                                                                                                                  |
| `number`  | Nummer im Ablauf wie auf der Planseite (Start ist 1, Ende die letzte); fehlt bei Knoten innerhalb einer Schleife                                                                                                                                                                                                                                                                                                                      |
| `name`    | Name im Lauf; fehlt bei Start, Ende und einer Entscheidung ohne eigenen Namen (die App beschriftet sie selbst)                                                                                                                                                                                                                                                                                                                        |
| `status`  | `waiting`, `running`, `paused`, `blocked` (wartet hinter einem fehlgeschlagenen oder abgebrochenen Vorgänger), `completed`, `failed`, `cancelled` oder `skipped` (liegt auf einem Zweig, den eine Entscheidung nicht genommen hat; lief nie). Fehlt in den `stages` einer Schleife und, wenn der Lauf für den Knoten nichts aufgezeichnet hat; Pages erfindet dann keinen Zustand. Die App zeigt einen unbekannten Wert wie `waiting` |
| `counted` | ob `progress` den Knoten zählt                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pass`    | welcher Start des Knotens `status` beschreibt; nur vorhanden, wenn der Knoten mehr als einmal gestartet wurde (Wiederholung über ein Ereignis)                                                                                                                                                                                                                                                                                        |
| `branch`  | bei einer Entscheidung der Ausgang ihres aktuellen Starts, `"true"` oder `"false"`                                                                                                                                                                                                                                                                                                                                                    |
| `loop`    | nur bei `kind: "loop"`, siehe unten                                                                                                                                                                                                                                                                                                                                                                                                   |

**Schleifen.** `loop.stages` sind die Knoten einer Iteration (Mitglieder und die Stacks, die die Schleife je Iteration auslöst), nach ihrer Stufe innerhalb der Iteration gruppiert, ohne eigenen Zustand. `loop.iterations` sind die Iterationen, die die Schleife **tatsächlich gestartet** hat, älteste zuerst, je mit `id` (`<Schleifen-ID>#<Nummer>`, wie in Pages), `number` (ab 1), `status` und den Knoten mit ihrem Zustand in dieser Iteration in der Reihenfolge von `loop.stages`. Den Zustand der laufenden Iteration zeigt die letzte. Pages listet keine geschätzte oder künftige Iteration. `loop.count` ist die einmal beim Start der Schleife aufgelöste Anzahl (`limit`) mit `mode` `max` (höchstens, kann früher enden), `expected` (genau) oder `while` (`limit` ist dann nur die Obergrenze); es fehlt, bevor die Schleife gestartet ist. `loop.completion` nennt den regulären Abschluss (`count_reached`, `condition_met`, `while_false`) und fehlt sonst. `loop.iterationCount` zählt alle gestarteten Iterationen; `iterations` enthält höchstens die neuesten 100 (siehe Grenzen). Die Zeiten von Schleife und Iteration (`startedAt`, `endedAt`) gehören zu [plans.flow.details.v1](#erweiterung-plansflowdetailsv1) und stehen nur mit `details: true`.

**Fortschritt.** `progress.done` und `progress.total` sind genau die Zahlen `done` und `total` der Zeile: erfolgreich erledigte und alle Knoten mit `counted: true`. Gezählt werden Agenten, Scripts, Git-Abschluss und Schleifen der äußeren Ebene; eine Schleife zählt einmal, egal wie viele Iterationen und Mitglieder sie hat. Start, Ende, Entscheidungen, Stacks, Knoten innerhalb einer Schleife und übersprungene Knoten zählen nie. Darstellung (`stages`) und Zählung (`counted`, `progress`) sind damit getrennt, und nichts wird doppelt gezählt.

**Weitere Felder.** `startedAt` und, nach dem Ende, `endedAt` sind ISO-8601-Zeiten des Laufs. `error` hat die Form von `error` der Zeile (`code` nur als maschineller Code, `step` als Name des ersten fehlgeschlagenen Schritts) und ist nur vorhanden, wenn ein Schritt oder der Lauf fehlschlug.

### Aktualität, Reihenfolge und Wiederverbindung

- `revision` steigt mit jedem bestätigten Schreibvorgang des Laufs. Pages liest sie vor dem Lauf, der gelieferte Zustand ist also mindestens so neu wie die Zahl. Die App ersetzt einen gehaltenen `flow` desselben Laufs nur durch einen mit gleicher oder höherer `revision`; eine niedrigere ist veraltet und wird verworfen. Die Zahl gilt je Lauf; ein neuer Lauf (andere `run.id`) ersetzt den alten immer.
- **Laufende Anzeige.** Solange die App einen Lauf zeigt, vergleicht sie `state` der Zeile mit `flow.state`. Weicht er ab, fragt sie `plan_get` mit `flow: true` neu. Die Zeilenänderung kommt von Pages aus (höchstens alle 300 ms, siehe [Rechte, Sitzung, Aktualität und Fehler](#rechte-sitzung-aktualität-und-fehler)) und deckt auch Änderungen nur innerhalb einer Schleife, neue Iterationen und Endzustände ab. Pages sendet `plan` nie von sich aus.
- **Verpasste Ereignisse und Wiederverbindung.** Eine neue Verbindung beginnt mit `plans_sync` `{ "since": null, "flow": true }` und erhält den vollen Stand mit dem aktuellen `state` jeder Zeile; eine Lücke in `seq` behandelt die App wie bisher mit `since: null`. Danach fragt sie für einen angezeigten Lauf `plan_get` mit `flow: true` und ersetzt ihren Stand vollständig. Da jede Antwort den ganzen Lauf beschreibt und keine Teiländerung, führt jede Antwort wieder zu einem vollständigen, aktuellen Stand; die 10-Sekunden-Abfrage bleibt das Sicherheitsnetz.

### Rechte und Datenschutz

Pages prüft bei jeder Anfrage die Sitzung und die Rechte am Plan und am Lauf wie auf der Planseite. Ohne `runId` liefert Pages nur den letzten eigenen Lauf. Für andere Läufe gilt [plans.team.v1](#erweiterung-plansteamv1). Der normale Ablauf enthält nur IDs, Arten, Nummern, Namen, Zustände, Zeiten und maschinelle Codes. Angaben zum Versuch und sichere Fehlermeldungen erfordern [plans.flow.details.v1](#erweiterung-plansflowdetailsv1).

### Grenzen

- `plan` bleibt höchstens 262144 UTF-16-Codeeinheiten lang. Wäre es länger, kürzt Pages zuerst alle Namen auf 200 Zeichen, behält dann je Schleife nur die neuesten 20, 5, 1 und schließlich keine Iteration; `iterationCount` nennt weiter alle, die App erkennt die Kürzung also an `iterations.length < iterationCount`. Passt es dann immer noch nicht, antwortet Pages mit `server_unavailable`. Mit `details: true` zählen auch die Zeiten zur Länge: Eine weggelassene Iteration nimmt ihre Zeiten mit, die Zeiten der Schleife bleiben.
- Je Schleife listet `flow` höchstens die neuesten 100 Iterationen.
- `dashboard` trägt kein `flow`; seine `stages` bleiben die kompakte Form von `dashboard.v1`.
- Eine Schleife in einer Schleife gibt es in Pages nicht; `loop.stages` enthält deshalb nie eine weitere Schleife.
- Gruppen werden nicht als eigener Rahmen übertragen, nur ihre Agenten.

### Abnahme

Pages ist über ein isoliertes Pages mit eigener Datenbank auf einem freien Loopback-Port geprüft (Capability, Anfragen mit und ohne `flow`, Ablehnung eines falschen `flow`) und über einen gezielten Einzeltest der Abbildung mit einem Lauf aus Start, Entscheidung mit übersprungenem Zweig, Schleife mit Iterationen, parallelen Scripts und Ende (Änderungen nur in der Schleife, neue Iteration, Endzustand, Wiederverbindung, Framegrenze). Eine Abnahme mit der App Pica Mobile gegen einen echten Lauf steht aus, bis die App die Erweiterung umsetzt, und wird gesondert dokumentiert.

## Erweiterung plans.flow.details.v1

Pages nennt `plans.flow.details.v1` in `connected.payload.server.capabilities` zusammen mit `plans.flow.v1`. Für Schrittdetails sendet die App in **beiden** Anfragen `flow: true` und `details: true`.

- Mit `plan_get` und dem Payload `{ "planId": "p7", "flow": true, "details": true }` erhält die App den Ablauf mit Details. Die Prüfung der Leserechte gilt unverändert, auch bei Angabe einer `runId` aus [plans.team.v1](#erweiterung-plansteamv1).
- Mit `plans_sync` und dem Payload `{ "since": null, "flow": true, "details": true }` folgt der Schlüssel `state` auch den Änderungen am Versuch und den Zeiten von Schleifen und Durchläufen. So erkennt die App eine Wiederholung innerhalb eines laufenden Schritts und eine Endzeit, die Pages erst nach dem Zustandswechsel speichert. Die Zeilen enthalten weiterhin nur den Schlüssel für den Vergleich mit `flow.state`. Die zuletzt angeforderte Variante gilt auch für spätere Zeilenänderungen.
- Ohne `details: true` bleibt der Ablauf samt Zustandsschlüssel unverändert. Ohne `flow: true` hat `details` keine Wirkung. Ein anderer Typ als Boolean ergibt `invalid_message`.

Das Feld `detail` steht am Agent- oder Script-Knoten in `flow.stages[].nodes[]` und je Durchlauf in `loop.iterations[].nodes[]`. Wartende Knoten und die Strukturvorlage `loop.stages` haben kein `detail`. Hier wartet ein laufender Agent nach dem ersten Versuch auf die automatische Wiederholung.

```json
{
  "attempt": { "number": 1, "max": 4 },
  "model": {
    "connectionName": "Team",
    "provider": "codex_cli",
    "model": "gpt-5",
    "reasoningEffort": "high"
  },
  "startedAt": "2026-11-09T10:00:00.000Z",
  "endedAt": "2026-11-09T10:01:00.000Z",
  "nextAttemptAt": "2026-11-09T10:01:10.000Z",
  "error": {
    "class": "infrastructure",
    "message": "The provider is temporarily unavailable.",
    "truncated": false
  }
}
```

- `attempt.number` zählt ab 1 und bleibt während der Wartezeit beim letzten Versuch. `max` berücksichtigt das Budget der aktuellen Fehlerklasse und bereits verbrauchte Versuche anderer Klassen. Bis eine Klasse feststeht, zählt nur der aktuelle Versuch. Scripts haben einen Versuch. Übersprungene Knoten zeigen 0 von 0, ohne Modell und Zeiten.
- `model` beschreibt die aufgezeichnete Ausführung. Bestätigte Werte der Sitzung haben Vorrang. Fehlen sie, gelten die Anforderung dieses Versuchs und die eingefrorenen Ausführungsdaten. Bei Scripts oder fehlendem Modell steht `null`, beim Standard für Reasoning ist `reasoningEffort` gleich `null`.
- `startedAt` und `endedAt` stehen nur bei bekanntem Zeitpunkt im Detail. `nextAttemptAt` erscheint nur bei einer geplanten Wiederholung im laufenden Plan. Alle drei Zeiten sind ISO-8601-Zeitpunkte in UTC.
- `error` ist ohne aktuellen Fehler `null`. Sonst bezeichnet `class` die Fehlerklasse von Pages (`harm`, `form`, `infrastructure` oder `open`). Für bekannte Ursachen liefert Pages eine feste Meldung mit höchstens 500 UTF-16-Codeeinheiten. Bei Kürzung oder verworfenen Diagnosezusätzen gilt `truncated: true`. Ohne sicheren Meldungstext bleibt allein `class`. Freitext, Werkzeugausgaben, Dateipfade, Zugangsdaten, Tokens und Umgebungswerte werden nie als Fehlermeldung übertragen.

### Zeiten von Schleifen und Durchläufen

Mit `plan_get` und `flow: true`, `details: true` tragen `loop` und jede Iteration in `loop.iterations[]` zusätzlich `startedAt` und `endedAt`. Die Felder gehören zu `plans.flow.details.v1`; es gibt keine eigene Capability. Ohne `details: true` fehlen sie, der Ablauf bleibt unverändert, und eine App, die sie nicht kennt, ignoriert sie.

```json
{
  "startedAt": "2026-12-21T07:58:00.000Z",
  "iterationCount": 2,
  "iterations": [
    {
      "id": "L#1",
      "number": 1,
      "status": "completed",
      "startedAt": "2026-12-21T07:58:00.000Z",
      "endedAt": "2026-12-21T08:10:00.000Z",
      "nodes": []
    },
    {
      "id": "L#2",
      "number": 2,
      "status": "running",
      "startedAt": "2026-12-21T08:10:01.000Z",
      "nodes": []
    }
  ]
}
```

- Alle Werte sind ISO-8601-Zeitpunkte in UTC mit Millisekunden, aus den gespeicherten Zeiten übernommen; Pages schätzt nichts. Eine unbekannte oder ungültige Zeit fehlt.
- `loop.startedAt` fehlt, solange die Schleife nicht gestartet ist (Zustand `waiting`, ohne Iterationen). `iteration.startedAt` steht ab dem Beginn der Iteration.
- `endedAt` fehlt, solange die Schleife oder die Iteration läuft, wartet oder pausiert; die App rechnet die Laufzeit dann bis jetzt. Mit dem Ende (`completed`, `failed` oder `cancelled`) steht `endedAt`; danach bleibt die Dauer stehen.
- Ein fortgesetzter Lauf ist ein neuer, verknüpfter Lauf mit eigenem `run.flow.startedAt`. Er listet die Iterationen, die er von seinem Vorgänger übernimmt, mit ihren alten, unveränderten Zeiten, die also vor seinem eigenen Start liegen. Eine unterbrochene Iteration, die er fortsetzt, behält ihr altes `startedAt` und hat kein `endedAt`, bis sie wieder endet. Die App wertet das aus, etwa um die Laufzeit des neuen Laufs ohne die übernommenen Iterationen zu zeigen.
- Endet die letzte Iteration, ändert sich `flow.state` mit dem Zustand und noch einmal, wenn Pages die Endzeit der Iteration oder der Schleife erst nach dem Zustandswechsel speichert; ebenso der `state` der Zeile in `plans`. Der nächste `plan` enthält `endedAt` der Iteration und der Schleife. Die App muss dafür nichts Neues tun: Sie holt den Ablauf bei jeder Änderung von `state` neu.
- Rechte, Kürzung langer Abläufe und die Grenze von 100 Iterationen gelten unverändert (siehe [Grenzen](#erweiterung-plansflowv1)).

### Wartender Lauf

Wartet ein angenommener Lauf, bevor er seinen nächsten Schritt startet, trägt `run.flow` mit `details: true` zusätzlich `wait`. Das Feld gehört zu `plans.flow.details.v1`; es gibt keine eigene Capability. Ohne `details: true` fehlt es, und eine App, die es nicht kennt, ignoriert es. Pages ohne das Feld sendet es nicht, die App zeigt dann den Zustand wie bisher.

```json
{
  "kind": "workspace",
  "reason": "reserved_for_resume",
  "since": "2026-12-21T06:58:39.000Z"
}
```

- `kind` ist `workspace` (der Arbeitsplatz ist noch nicht frei) oder `admission` (Pages startet den nächsten Schritt, sobald es Platz und Arbeitsspeicher gibt). Wartet der Lauf auf beides, gilt `workspace`.
- `reason` nennt einen von `reserved_for_resume` (für die Fortsetzung eines beendeten Laufs reserviert), `writer_reserved` (ein anderer Lauf belegt den Arbeitsplatz), `release_pending` (der Arbeitsplatz wird gerade freigegeben), `capacity` (kein Platz für einen weiteren Agent) und `memory` (nicht genug Arbeitsspeicher). Jeden anderen aufgezeichneten Grund lässt Pages weg; die App zeigt dann den neutralen Text und nie den Code.
- `since` ist der ISO-8601-Zeitpunkt in UTC, seit dem der Lauf auf den Arbeitsplatz wartet. Nur `workspace` trägt ihn.
- `wait` fehlt, sobald der Lauf nicht mehr wartet, auch bei einem Lauf, der pausiert, stoppt oder beendet ist.

**Rechte.** Sie entsprechen der Planseite. Dass der Lauf auf den Arbeitsplatz wartet und seit wann, sieht jedes Konto, das den Lauf lesen darf. `reason` erhält nur ein Konto, das den Plan starten darf und den Lauf selbst gestartet hat oder Administrator des Plans ist. `kind: "admission"` gibt es ausschließlich für dieses Konto; alle anderen erhalten dann kein `wait`. Ressource, Pfad und die Lauf-ID einer anderen Person überträgt Pages nie.

**Aktualität.** Beginn, Wechsel und Ende des Wartens ändern `flow.state` und den Schlüssel `state` der Zeile mit `details: true`. Die App lädt den Ablauf dann neu, wie bei einem Schrittwechsel. Der Schlüssel eines Laufs, der nicht wartet, bleibt unverändert.

## Erweiterung plans.team.v1

Die Erweiterung lässt die App einen Lauf eines Plans lesen, den eine andere Person gestartet hat, zum Beispiel einen Eintrag aus `dashboard.teamRuns`. Sie fügt keine Nachricht hinzu: `plan_get` bekommt das optionale Feld `runId`. Sie ist **nur lesend**.

Pages nennt `plans.team.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.v1`. Nur wenn die App die Fähigkeit in `connected` sieht, sendet sie `runId`. Sendet eine App `runId` ohne die Fähigkeit, antwortet Pages mit `invalid_message`. Eine App, die die Erweiterung nicht kennt, sieht keine Änderung: Nachrichten von `plans.v1` und `dashboard.v1` behalten ihre Form.

**Anfrage.**

```json
{
  "version": 1,
  "type": "plan_get",
  "requestId": "g3",
  "payload": { "planId": "p7", "runId": "…", "flow": true }
}
```

**Antwort.** Wie bisher `{ planId, access: "ok", run }`; `run` hat die Form von `plans.v1`, mit `flow` auch die von [plans.flow.v1](#erweiterung-plansflowv1). Pages antwortet `{ planId, access: "gone" }`, wenn

- das Konto den Plan nicht oder nicht mehr lesen darf,
- der Lauf nicht existiert oder nicht zu diesem Plan gehört oder
- das Konto nicht alles lesen darf, was der Lauf benutzt hat (Tickets, Wiki-Seiten, Arbeitsumgebungen): Ein Lauf ohne Leserecht auf den ganzen Inhalt wird nie teilweise geliefert. Dann steht `canOpen` im `teamRuns`-Eintrag auf `false`.

Auch ein eigener, älterer Lauf des Plans ist so lesbar.

**Fremde Läufe.** Bei einem Lauf, den eine andere Person gestartet hat, ist `run.startedByAccountId` die Konto-ID dieser Person und `run.canResume` immer `false`, auch für einen pausierten Lauf und auch, wenn das Konto ihn auf der Planseite steuern dürfte. Steuerbefehle für einen solchen Lauf lehnt Pages ab: `plan_run_control` antwortet mit `forbidden`, solange das Konto den Lauf lesen darf, sonst mit `not_found` (siehe [plans.control.v1](#erweiterung-planscontrolv1)). Pages sendet für fremde Läufe keine Meldungen von sich aus: Weder `plans` noch eine andere Nachricht kündigt sie an. Die App fragt solange ihre Ansicht offen ist alle 30 Sekunden mit `plan_get` neu.

**Rechte.** Pages prüft bei jeder Anfrage die Leserechte am Plan und an den Inhalten des Laufs wie in der Webansicht. Auch mit [Schrittdetails](#erweiterung-plansflowdetailsv1) bleiben Ergebnisse, Ausgaben, Sitzungen, Prompts, Parameter und Pfade auf dem Server.

## Erweiterung plans.control.v1

Die Erweiterung ergänzt [plans.v1](#erweiterung-plansv1) um die Steuerung eines eigenen Laufs: Pausieren, Fortsetzen und Stoppen. **Starten gehört ausdrücklich nicht dazu**; einen Plan startet die App nur mit `plan_start` der Erweiterung [plans.edit.v1](#erweiterung-planseditv1). Pages führt jede Aktion über denselben Dienst aus wie die Planseite (dieselben Befehle `plans.pause`, `plans.resume` und `plans.stop`, dieselben Rechte, dieselben Zustandsregeln) und trägt sie wie dort in den Verlauf ein.

Pages nennt `plans.control.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.v1` und nur, solange die Laufsteuerung verfügbar ist. Ohne die Fähigkeit beantwortet Pages `plan_run_control` mit `unknown_type`. Eine App, die die Erweiterung nicht kennt, sieht keine Änderung: Keine Nachricht von `plans.v1`, `plans.flow.v1` oder `dashboard.v1` erhält ein neues Feld, und Pages sendet `plan_run_controlled` nur als Antwort auf `plan_run_control`. Die Anfrage ist nur nach erfolgreichem `auth` zulässig, sonst gilt `authentication_required`.

### plan_run_control und plan_run_controlled

```json
{
  "version": 1,
  "type": "plan_run_control",
  "requestId": "c1",
  "payload": {
    "planId": "…",
    "runId": "…",
    "action": "pause",
    "expectedRevision": 41
  }
}
```

| Feld               | Inhalt                                                                                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planId`           | ID des Plans, 1 bis 200 Zeichen                                                                                                                                                                                  |
| `runId`            | ID des Laufs, wie ihn die Zeile (`runId`) oder `plan_get` (`run.id`) nennt, 1 bis 200 Zeichen                                                                                                                    |
| `action`           | `pause`, `resume` oder `stop`; jeder andere Wert, auch ein Start, ergibt `invalid_message`                                                                                                                       |
| `expectedRevision` | ganze Zahl ab 0: die `revision` des Laufs, die die App zuletzt gesehen hat, aus `run.flow.revision` von `plan_get` mit `flow: true`, aus `revision` der letzten `plan_run_controlled` oder aus `currentRevision` |

Weitere Felder sind nicht erlaubt und ergeben `invalid_message`. Pages antwortet mit derselben `requestId`:

```json
{
  "version": 1,
  "type": "plan_run_controlled",
  "requestId": "c1",
  "payload": {
    "planId": "…",
    "runId": "…",
    "action": "pause",
    "status": "paused",
    "canResume": true,
    "revision": 43
  }
}
```

`status` ist der Laufzustand nach der Aktion mit den Werten von `plans.v1` (zum Beispiel `pausing` oder `paused` nach `pause`, `running` nach `resume`, `stopping` oder `cancelled` nach `stop`), `canResume` dasselbe Feld wie in `plan`, `revision` der Schreibzähler des Laufs nach der Aktion und damit die `expectedRevision` der nächsten Anfrage. `runId` nennt den gesteuerten Lauf.

### Welcher Lauf und welche Aktion

- Steuerbar ist nur der **neueste eigene Lauf** eines Plans der Liste, also genau der Lauf, den `plans` und `plan_get` zeigen.
- Eine Aktion ist nur zulässig, solange die Planseite sie für diesen Lauf anbietet: Pausieren bei einem laufenden Lauf, Fortsetzen bei einem pausierten Lauf, dessen Plan seitdem nicht so geändert wurde, dass die Planseite das Fortsetzen sperrt, Stoppen bei jedem nicht beendeten Lauf (`running`, `pausing`, `paused`, `stopping`; ein zweites Stoppen beendet einen stoppenden Lauf hart). Ein Lauf, dessen Schritte blockiert sind, lässt sich so pausieren oder stoppen. Pages liest dafür denselben Steuerzustand (`canPause`, `canResume`, `canStop`) wie die Planseite und dazu, dass der Lauf deren aktueller Lauf des Plans ist.

### Prüfreihenfolge und Fehler

Pages prüft jede Anfrage frisch in dieser Reihenfolge; eine abgelehnte Anfrage ändert nichts:

| `code`            | Wann                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `not_found`       | Der Plan gehört nicht (mehr) zur Liste des Kontos, den Lauf gibt es nicht, oder er ist für das Konto nicht lesbar oder nicht der neueste eigene Lauf des Plans                                         |
| `forbidden`       | Der Lauf gehört einer anderen Person (und das Konto darf ihn lesen), oder das Konto hat das Recht verloren, den Plan auszuführen                                                                       |
| `conflict`        | `expectedRevision` ist nicht die aktuelle `revision` des Laufs; `currentRevision` nennt die aktuelle. Die App liest den Lauf neu (zum Beispiel mit `plan_get` und `flow: true`) und entscheidet erneut |
| `invalid_request` | Die Aktion passt nicht zum Zustand des Laufs, zum Beispiel `pause` bei einem pausierten oder `resume` bei einem laufenden Lauf, oder der Dienst der Planseite lehnt sie aus demselben Grund ab         |

`message` ist englischer Entwicklertext. Kann Pages die Anfrage nicht entscheiden, antwortet es mit `server_unavailable`; endet die Sitzung, mit `authentication_failed` und der Trennung wie bei `plans.v1`. Wie jede Nachricht zählt `plan_run_control` zum Rate-Limit und, wenn abgelehnt, zu den fünf abgelehnten Nachrichten in Folge.

**Revision.** `revision` steigt mit jedem bestätigten Schreibvorgang des Laufs, bei einem laufenden Lauf also auch mit jedem Schrittwechsel. Pages überschreibt einen veränderten Lauf nie still: Eine veraltete `expectedRevision` ergibt immer `conflict`.

### Live-Aktualisierungen

Das Ergebnis einer Aktion erreicht `plans.v1` wie jede andere Änderung eines eigenen Laufs: Jede Verbindung des Kontos, die schon `plans_sync` beantwortet bekam, erhält die geänderte Zeile von sich aus (siehe [Rechte, Sitzung, Aktualität und Fehler](#rechte-sitzung-aktualität-und-fehler)); die Verbindung, die die Aktion auslöste, liest zusätzlich sofort neu. Dasselbe gilt für eine Aktion auf der Planseite oder durch Pica.

### Arbeitsplatz freigeben

`plans.control.release.v1` lässt die App die Reservierung eines **beendeten** Laufs lösen, die einen Arbeitsplatz blockiert. Ein Beispiel ist ein angenommener Lauf, der mit `wait.reason` `reserved_for_resume` wartet, weil ein beendeter Lauf den Arbeitsplatz für seine Fortsetzung hält. Pages nutzt dafür die reguläre Freigabe der Planseite (den Befehl `plans.workspace_locks.release`) mit derselben Rechteprüfung, derselben Prüfung der Schreibprozesse und derselben Bereinigung. Die erzwungene Freigabe der Administratoren bleibt im Web: Pages bietet sie der App weder an noch nimmt es sie an.

Pages nennt `plans.control.release.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.control.v1` und `plans.flow.details.v1`. Ohne die Fähigkeit enthält kein `run.flow` das Feld `release`, und `release` ergibt `invalid_message`; Pausieren, Fortsetzen und Stoppen bleiben unverändert bedienbar. Eine App, die die Fähigkeit nicht kennt, sieht keine Änderung.

**Ziele.** Mit `flow: true` und `details: true` trägt `run.flow` des **neuesten eigenen Laufs** zusätzlich `release`. Pages liest dafür dieselben Reservierungen wie die Planseite für diesen Plan und bietet nur die an, die das Konto freigeben darf:

```json
{
  "targets": [
    {
      "planId": "…",
      "planName": "Pages Merge",
      "runId": "…",
      "status": "failed",
      "since": "2026-12-21T06:12:03.000Z"
    }
  ]
}
```

| Feld                 | Inhalt                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `targets[].planId`   | der Plan des Halterlaufs; das Konto darf ihn lesen                                                                                               |
| `targets[].planName` | Name dieses Plans, damit die Person die Reservierung erkennt                                                                                     |
| `targets[].runId`    | der beendete Lauf, dessen Reservierung die Aktion löst; nicht der Lauf, den die App zeigt, es sei denn, dieser Lauf hält die Reservierung selbst |
| `targets[].status`   | Zustand des Halterlaufs mit den Werten von `plans.v1`                                                                                            |
| `targets[].since`    | ISO-8601-Zeitpunkt in UTC, seit dem der Lauf den Arbeitsplatz reserviert                                                                         |
| `block`              | fehlt, sobald `targets` Einträge hat; sonst der Grund, warum die Freigabe ausgeschaltet ist                                                      |

- `targets` nennt höchstens 10 Reservierungen, die älteste zuerst. Die Reihenfolge ist stabil.
- `block` ist `none` (keine Reservierung betrifft den Plan), `own_run_active` (der Lauf führt Schritte aus oder ist pausiert und hält seinen Arbeitsplatz selbst), `holder_active` (ein anderer Lauf hält den Arbeitsplatz noch aktiv) oder `no_right` (ein beendeter Halter ist sichtbar, aber das Konto darf ihn nicht freigeben). Die App zeigt dazu eigene Texte.
- **Rechte.** Pages bietet eine Reservierung nur an, wenn das Konto den Halterplan lesen darf und dessen Eigentümer oder berechtigter Plan-Administrator ist. Ein Halter, den das Konto nicht lesen darf, erscheint weder in `targets` noch als Grund. Ressource, Pfad, Prozess und Bereinigungsdetails verlassen Pages nie.
- **Zwei Ziele.** Stoppen gilt dem wartenden Lauf, Freigeben der alten Reservierung eines anderen, beendeten Laufs. Bei mehr als einem Eintrag wählt die Person das Ziel ausdrücklich; die App zeigt dazu `planName`, `status` und `since`.
- `release` gehört nicht zu `state`. Die App liest es mit jedem `plan_get` neu und öffnet den Dialog erst mit einem frischen Stand; zeigt eine Antwort kein `release`, bleibt die Freigabe aus.
- Ein Plan ohne eigenen Lauf hat kein `run.flow`, und ein Lauf, den `plan_get` mit `runId` liest, trägt kein `release`: Dort bietet Pages keine Freigabe an.

**Aktion.**

```json
{
  "version": 1,
  "type": "plan_run_control",
  "requestId": "c2",
  "payload": {
    "planId": "…",
    "runId": "…",
    "action": "release",
    "expectedRevision": 41,
    "operationId": "…",
    "target": { "planId": "…", "runId": "…" }
  }
}
```

| Feld               | Inhalt                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `planId`, `runId`  | der Plan und sein neuester eigener Lauf, an dem die App die Freigabe zeigt                                                                             |
| `expectedRevision` | die `revision` dieses Laufs, die die App zuletzt gesehen hat                                                                                           |
| `operationId`      | 1 bis 200 Zeichen; bleibt für jede Wiederholung derselben Entscheidung gleich (verlorene Antwort, zweiter Tipp) und ist für eine neue Entscheidung neu |
| `target`           | `planId` und `runId` genau so, wie `run.flow.release.targets` sie nannte; weitere Felder sind nicht erlaubt                                            |

Pages antwortet erst, nachdem die Freigabe gespeichert ist, mit `plan_run_controlled`: `action` ist `release`, `released` nennt `planId` und `runId` der gelösten Reservierung, `status`, `canResume` und `revision` beschreiben den Lauf, an dem die App die Freigabe zeigte. Die App zeigt Erfolg erst mit dieser Antwort. Die Freigabe startet und stoppt keinen Lauf: Ein bereits angenommener Lauf läuft weiter, Pages legt keinen zweiten an, und der wartende Lauf beginnt, sobald der Arbeitsplatz frei ist. Die Verbindung liest danach wie bei jeder Steuerung sofort neu, und der Beginn des Laufs erreicht `plans.v1` wie jede andere Änderung.

**Prüfung.** Pages prüft jede Anfrage frisch in der Reihenfolge Sichtbarkeit, Revision und Angebot und liest die Rechte am Halterplan beim Freigeben erneut:

| `code`            | `reason`                                        | Wann                                                                                                                                              |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`       | –                                               | wie bei den anderen Aktionen, oder der Halterplan ist dem Konto inzwischen verborgen                                                              |
| `forbidden`       | –                                               | der Lauf gehört einer anderen Person                                                                                                              |
| `forbidden`       | `plan_access_denied`                            | das Konto darf die Reservierung nicht (mehr) freigeben, zum Beispiel weil es nicht mehr Eigentümer oder Administrator des Halterplans ist         |
| `conflict`        | –                                               | `expectedRevision` ist nicht die aktuelle `revision`; `currentRevision` nennt sie                                                                 |
| `conflict`        | `release_target_changed`                        | die Reservierung gibt es nicht mehr oder Pages bietet sie für diesen Lauf nicht mehr an (veraltete Auswahl); `currentRevision` nennt die aktuelle |
| `invalid_request` | `holder_active`                                 | der Halterlauf läuft wieder oder noch                                                                                                             |
| `invalid_request` | `own_run_active`                                | der Lauf, an dem die Freigabe gezeigt wird, hält seinen Arbeitsplatz selbst                                                                       |
| `invalid_request` | `plan_recovery_cleanup_unconfirmed`             | ein Schreibprozess oder eine Sitzung des Halters ist nicht nachweislich beendet; Pages löst nichts                                                |
| `invalid_request` | `plan_recovery_action_unavailable`              | der Halterlauf wurde während der Prüfung wieder aktiv                                                                                             |
| `invalid_request` | `operation_id_reused`                           | die `operationId` gehörte zu einer anderen Anfrage                                                                                                |
| `invalid_request` | übriger Pages-Code, etwa `plan_run_unavailable` | der Dienst der Planseite lehnt die Freigabe ab                                                                                                    |

Eine abgelehnte Anfrage ändert nichts: Beim Abbrechen des Dialogs, bei jeder Ablehnung und bei einem Fehler bleibt die Reservierung bestehen. Die App zeigt den Grund, liest den Lauf mit `plan_get` neu und bietet keine erzwungene Freigabe an.

**Wiederholung.** Pages merkt sich die Freigabe unter der `operationId`. Eine Wiederholung mit derselben `operationId` und demselben `target` löst nichts ein zweites Mal und beantwortet das erste Ergebnis, auch wenn der Lauf sich inzwischen geändert hat; Revision und Angebot prüft Pages dann nicht mehr, die Rechte am Halterplan aber weiterhin. Zwei gleichzeitige Anfragen derselben `operationId` ergeben ein Ergebnis. Dieselbe `operationId` mit einem anderen `target` ist `invalid_request` mit `operation_id_reused`.

## Erweiterung plans.edit.v1

Die Erweiterung ergänzt [plans.v1](#erweiterung-plansv1) um das, was die App braucht, um Agent-Pläne wie die Planseite zu bedienen: einen Plan auch ohne eigenen Lauf lesen (Ablauf, Stapel, Revision, Rechte, Laufzustand und Fortsetzen), Tickets für einen Stapel suchen, die Tickets eines Stapels ausdrücklich speichern und den Plan starten. Pages führt jede Anfrage über dieselben Dienste aus wie die Planseite: dieselbe Sichtbarkeit, dieselben Rechte zum Ändern (`canEdit`) und Ausführen (`canRun`), dasselbe Speichern mit Revisionsprüfung und denselben Befehl `plans.play` wie „Starten“. Die Struktur eines Plans (Schritte, Schleifen, Kanten) ändert die App nicht; Pausieren, Fortsetzen und Stoppen bleiben bei [plans.control.v1](#erweiterung-planscontrolv1).

Pages nennt `plans.edit.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.v1` und nur, solange die Planbearbeitung verfügbar ist. Ohne die Fähigkeit beantwortet Pages die vier Anfragen mit `unknown_type`. Eine App, die die Erweiterung nicht kennt, sieht keine Änderung: `plans.v1`, `plans.flow.v1` und `plans.control.v1` bleiben unverändert, keine ihrer Nachrichten erhält ein neues Feld, und Pages sendet `plan_edit`, `plan_tickets`, `plan_stack_saved` und `plan_started` nur als Antwort auf die Anfragen dieser Erweiterung. Die Anfragen sind nur nach erfolgreichem `auth` zulässig, sonst gilt `authentication_required`. Ein Payload mit unbekannten oder ungültigen Feldern ergibt `invalid_message`.

Für die Modellwahl an Agent-Knoten ergänzt [plans.edit.models.v1](#erweiterung-planseditmodelsv1) diese Anfragen auf Wunsch um die gespeicherten Werte und die letzte Änderung bei einem Konflikt.

### plan_edit_get und plan_edit

```json
{
  "version": 1,
  "type": "plan_edit_get",
  "requestId": "e1",
  "payload": { "planId": "…" }
}
```

Pages antwortet mit dem gespeicherten Plan, auch wenn das Konto keinen eigenen Lauf davon hat:

```json
{
  "version": 1,
  "type": "plan_edit",
  "requestId": "e1",
  "payload": {
    "planId": "…",
    "name": "Pages Session 3",
    "revision": 121,
    "canEdit": true,
    "canRun": true,
    "state": "idle",
    "latestRun": { "runId": "…", "status": "completed" },
    "canPlay": true,
    "canRestart": true,
    "canResume": false,
    "flow": [
      {
        "id": "stage-…",
        "nodes": [{ "id": "…", "kind": "start", "number": 1, "counted": false }]
      },
      {
        "id": "stage-…",
        "nodes": [
          {
            "id": "…",
            "kind": "loop",
            "number": 2,
            "name": "Tickets abarbeiten",
            "counted": true,
            "loop": {
              "stages": [
                {
                  "id": "stage-…",
                  "nodes": [
                    {
                      "id": "…",
                      "kind": "stack",
                      "name": "Tickets",
                      "counted": false
                    }
                  ]
                },
                {
                  "id": "stage-…",
                  "nodes": [
                    {
                      "id": "…",
                      "kind": "agent",
                      "name": "Ticket umsetzen",
                      "counted": false
                    }
                  ]
                }
              ],
              "iterationCount": 0,
              "iterations": []
            }
          }
        ]
      }
    ],
    "stacks": [
      {
        "id": "…",
        "name": "Tickets",
        "entries": [
          {
            "id": "…",
            "type": "task",
            "taskId": "…",
            "ticket": {
              "id": "…",
              "key": "DEMO-12",
              "title": "…",
              "statusKey": "todo",
              "statusName": "To Do",
              "isDone": false
            }
          },
          { "id": "…", "type": "parameter", "name": "Hinweis" },
          { "id": "…", "type": "asset", "name": "spec.pdf" }
        ]
      }
    ]
  }
}
```

| Feld                                 | Inhalt                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revision`                           | Revision des gespeicherten Plans; die `expectedRevision` von `plan_stack_save` und `plan_start`                                                                                                                                                                                                                                   |
| `canEdit`, `canRun`                  | die getrennten Rechte des Kontos, den Plan zu ändern und auszuführen, wie die Planseite sie prüft                                                                                                                                                                                                                                 |
| `state`                              | `running`, `pausing`, `paused` oder `stopping`, solange der neueste Lauf des Plans (gleich wer ihn startete) in diesem Zustand ist, sonst `idle`. In jedem Zustand außer `idle` sind die Stapel gesperrt                                                                                                                          |
| `latestRun`                          | der neueste Lauf des Plans mit `status` (Werte von `plans.v1`); `runId` nur bei einem Lauf, den das Konto steuern darf (ein eigener, für Administratoren jeder); `null` ohne Lauf                                                                                                                                                 |
| `canPlay`, `canRestart`, `canResume` | dieselben Angaben wie die Steuerung der Planseite: ob „Starten“ jetzt möglich ist, ob ein beendeter Lauf neu gestartet werden kann und ob „Fortsetzen“ möglich ist                                                                                                                                                                |
| `resumeKind`                         | welchen Zustand „Fortsetzen“ fortsetzt: `paused`, `failed`, `interrupted`, `blocked`, `closeout_open` oder `stopped`; fehlt, solange es nichts fortzusetzen gibt                                                                                                                                                                  |
| `resumeBlock`                        | warum ein fortsetzbarer Lauf gerade nicht fortgesetzt werden kann: `code` (Pages-Code), `action` (`admin_mode`, `release`, `restart`, `wait` oder `none`) und bei einem belegten Arbeitsbereich `holderRunId`; fehlt sonst                                                                                                        |
| `flow`                               | die Schritte des gespeicherten Plans so, wie ein Lauf sie zeigen würde, in der Form von `run.flow.stages` aus [plans.flow.v1](#runflow-in-plan) ohne jeden Zustand: kein Knoten hat `status`, `pass` oder `branch`. Ein Stapel ist ein Knoten der Art `stack`; eine Schleife nennt die Stufen einer Iteration und keine Iteration |
| `stacks`                             | jeder Stapel des Plans mit seinen Einträgen in der Reihenfolge der Übergabe: Tickets (`task` mit `taskId` und `ticket`), Werte (`parameter`) und Dateien (`asset`) mit ihrem Namen. `ticket` ist `null`, wenn das Ticket fehlt oder das Konto es nicht sehen darf                                                                 |

Lesen braucht weder `canEdit` noch `canRun`; es genügt, dass das Konto den Plan sehen darf. Einen Plan, den es nicht gibt oder den das Konto nicht sehen darf, beantwortet Pages mit `not_found`. Darf das Konto den Arbeitsbereich des Plans nicht nutzen, liest es den Plan ohne Ticket- und Agentnamen. Nach einem erfolgreichen Lauf entfernt Pages die abgearbeiteten Tickets aus dem gespeicherten Stapel, wie auf der Planseite; ein erneutes `plan_edit_get` zeigt sie nicht mehr. Die Namen von Plan, Stapeln und Einträgen und die Tickettitel sind höchstens 200 Zeichen lang.

### plan_ticket_search und plan_tickets

```json
{
  "version": 1,
  "type": "plan_ticket_search",
  "requestId": "q1",
  "payload": { "planId": "…", "query": "stapel", "statusKey": "todo" }
}
```

| Feld        | Inhalt                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `planId`    | ID des Plans, 1 bis 200 Zeichen                                                                                                      |
| `query`     | optional, höchstens 200 Zeichen: Wörter, die alle im Key oder Titel vorkommen müssen, ohne Unterschied von Groß- und Kleinschreibung |
| `statusKey` | optional: der `key` einer Phase aus `phases`, zum Beispiel To Do oder Backlog; ohne das Feld alle Phasen                             |
| `cursor`    | optional: `nextCursor` der vorigen Seite derselben Suche                                                                             |

```json
{
  "version": 1,
  "type": "plan_tickets",
  "requestId": "q1",
  "payload": {
    "planId": "…",
    "tickets": [
      {
        "id": "…",
        "key": "DEMO-12",
        "title": "…",
        "statusKey": "todo",
        "statusName": "To Do",
        "isDone": false
      }
    ],
    "total": 1,
    "nextCursor": null,
    "phases": [
      { "key": "backlog", "name": "Backlog", "isDone": false },
      { "key": "todo", "name": "To Do", "isDone": false }
    ]
  }
}
```

Die Suche liest dieselben Tickets wie die Ticketauswahl der Planseite: Aufgaben und Unteraufgaben des Projekts des Plans, die das Konto sehen darf, zuletzt geänderte zuerst, höchstens 50 je Seite. `total` zählt alle Treffer, `nextCursor` führt zur nächsten Seite und ist auf der letzten `null`; `phases` nennt die Phasen des Projekts in der Reihenfolge des Boards. Pages liest die Liste für jede Seite neu, ein Ticket, das sich zwischen zwei Seiten ändert, kann sich daher verschieben. Ein leeres Ergebnis ist immer `plan_tickets` mit `tickets: []` und `total: 0`, ein Fehler immer `error`: `not_found` für einen Plan, den das Konto nicht sehen darf, `forbidden`, wenn es den Arbeitsbereich des Plans nicht nutzen darf.

### plan_stack_save und plan_stack_saved

```json
{
  "version": 1,
  "type": "plan_stack_save",
  "requestId": "w1",
  "payload": {
    "planId": "…",
    "stackId": "…",
    "expectedRevision": 121,
    "entries": [{ "taskId": "…" }, { "entryId": "…" }, { "taskId": "…" }]
  }
}
```

`entries` ist die vollständige neue Reihenfolge des Stapels, höchstens 200 Einträge; ein leerer Stapel ist erlaubt. Jeder Eintrag nennt genau eines von zwei Feldern:

- `{ "taskId": … }` ist ein Ticket. Hält der Stapel das Ticket schon, behält es seinen Eintrag; jedes andere Ticket wird ein neuer Eintrag und muss eines sein, das `plan_ticket_search` dem Konto anbietet.
- `{ "entryId": … }` behält einen Eintrag des Stapels unverändert, ein Ticket, einen Wert oder eine Datei. Jeder Wert und jede Datei des Stapels muss so genannt werden; die App entfernt oder ändert sie nie.

Tickets, die `entries` nicht nennt, verlassen den Stapel; das Ticket selbst bleibt unberührt. Jedes Ticket und jeder Eintrag darf höchstens einmal vorkommen. 200 Einträge mit UUIDs passen in die Grenze von 16 KiB je Nachricht. Pages antwortet mit dem gespeicherten Stand:

```json
{
  "version": 1,
  "type": "plan_stack_saved",
  "requestId": "w1",
  "payload": {
    "stackId": "…",
    "plan": { "planId": "…", "revision": 122, "…": "…" }
  }
}
```

`plan` ist der Plan wie in `plan_edit` nach dem Speichern; `plan.revision` ist die neue Revision und damit die `expectedRevision` der nächsten Anfrage. Ändert `entries` nichts, speichert Pages keine neue Revision und antwortet mit dem unveränderten Plan.

Pages prüft jede Anfrage frisch in dieser Reihenfolge; eine abgelehnte Anfrage schreibt nichts:

| `code`            | Wann                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`       | Den Plan gibt es nicht oder das Konto darf ihn nicht sehen                                                                                                                                                                                                                                                                                                                                   |
| `forbidden`       | Das Konto darf den Plan nicht ändern (`canEdit` ist `false`)                                                                                                                                                                                                                                                                                                                                 |
| `conflict`        | `expectedRevision` ist nicht die aktuelle `revision` des Plans, oder eine andere Änderung kam dem Speichern zuvor. `currentRevision` nennt die aktuelle Revision, `plan` den Plan, wie er jetzt ist                                                                                                                                                                                          |
| `plan_locked`     | Der neueste Lauf des Plans läuft, pausiert gerade, ist pausiert oder stoppt. Strenger als die Planseite, die einen pausierten Plan ändern lässt: Ein geänderter Plan kann das Fortsetzen sperren. `plan` nennt den Plan                                                                                                                                                                      |
| `not_found`       | Der Plan hat keinen Stapel mit `stackId`                                                                                                                                                                                                                                                                                                                                                     |
| `invalid_request` | `entries` verletzt eine Regel; `reason` nennt sie: `stack_entry_unknown` (der Stapel hat keinen Eintrag mit `entryId`), `stack_entry_repeated`, `stack_ticket_repeated`, `stack_ticket_unavailable` (ein neues Ticket, das das Konto nicht wählen kann) oder `stack_entry_missing` (ein Wert oder eine Datei fehlt). Lehnt die Planprüfung das Speichern ab, nennt `reason` deren Pages-Code |

### plan_start und plan_started

```json
{
  "version": 1,
  "type": "plan_start",
  "requestId": "p1",
  "payload": {
    "planId": "…",
    "operationId": "0f6a3a4e-5f0e-4a43-9a4c-0c1f4f8f1c2d",
    "expectedRevision": 122
  }
}
```

`operationId` ist eine UUID, die die App für jeden Startwunsch einmal wählt und bei einer Wiederholung, etwa nach einem Verbindungsabbruch, unverändert sendet. Pages startet die gespeicherte Revision mit dem Befehl der Planseite; der Lauf läuft mit den Rechten des Kontos, nicht mit denen des Besitzers.

```json
{
  "version": 1,
  "type": "plan_started",
  "requestId": "p1",
  "payload": {
    "planId": "…",
    "runId": "…",
    "status": "running",
    "planRevision": 122
  }
}
```

`status` ist der Zustand des Laufs mit den Werten von `plans.v1`, `planRevision` die Revision des Plans, die er ausführt. Beide nennen den Stand, den Pages beim Antworten für den Lauf gespeichert hat: Ein Start über die Warteschlange bestätigt genau den gespeicherten Lauf, und ein Lauf, der schon beendet ist, kommt mit seinem Endzustand (etwa `completed`) statt als Fehler.

- **Wiederholung.** Dieselbe `operationId` ergibt dieselbe Antwort und nie eine zweite Aktion: einen gestarteten Lauf wieder, eine Ablehnung wieder als Ablehnung. Einen neuen Startversuch nach einer Ablehnung schickt die App mit einer neuen `operationId`.
- **Offener Lauf.** Ist ein eigener Lauf des Plans noch offen (`running`, `pausing`, `paused` oder `stopping`), gibt `plan_start` genau diesen Lauf zurück; ein zweiter Lauf entsteht nicht. Ein offener Lauf einer anderen Person wird nie zurückgegeben, sondern abgelehnt.
- **Revision.** Pages prüft `expectedRevision` unmittelbar vor dem Start.

| `code`            | Wann                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`       | Den Plan gibt es nicht oder das Konto darf ihn nicht sehen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `forbidden`       | Das Konto darf den Plan nicht ausführen (`canRun` ist `false`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `conflict`        | `expectedRevision` ist nicht die aktuelle `revision`; es startet nichts. `currentRevision` und `plan` nennen den aktuellen Stand                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `invalid_request` | Pages lehnt den Start ab; `reason` nennt den Pages-Code, den die Planseite als Startablehnung verzeichnet, zum Beispiel `plan_workspace_conflict` (ein anderer Lauf belegt den Arbeitsbereich), `plan_run_unavailable` (ein offener Lauf einer anderen Person), `plan_invalid` oder `plan_start_end_disconnected` (die Planprüfung) oder `plan_script_approval_required`. Bei einer wiederholten `operationId` nennt `reason` den Code, den Pages zur Operation gespeichert hat, für Planprüfungen `graph_invalid`. `operation_id_reused`: die `operationId` gehörte schon zu einer anderen Anfrage |

### Rechte, Aktualität und Fehler

| Anfrage                               | Nötiges Recht                       |
| ------------------------------------- | ----------------------------------- |
| `plan_edit_get`, `plan_ticket_search` | der Plan ist für das Konto sichtbar |
| `plan_stack_save`                     | `canEdit`                           |
| `plan_start`                          | `canRun`                            |

Pages prüft die Rechte bei jeder Anfrage frisch gegen das Konto der Sitzung; was die App anzeigt, entscheidet nichts. Ein Lauf einer anderen Person bleibt über `plan_run_control` unsteuerbar, `plans.edit.v1` ändert daran nichts. Ein gestarteter Lauf erreicht `plans.v1` wie jede andere Änderung eines eigenen Laufs; die Verbindung, die ihn startete, liest zusätzlich sofort neu. `message` ist englischer Entwicklertext. Kann Pages eine Anfrage nicht entscheiden oder wäre die Antwort größer als 262 144 Zeichen, antwortet es mit `server_unavailable`; endet die Sitzung, mit `authentication_failed` und der Trennung wie bei `plans.v1`. Ein `plan`, der in einer Ablehnung nicht in diese Grenze passt, fehlt; die App liest ihn dann mit `plan_edit_get`. Wie jede Nachricht zählen die Anfragen zum Rate-Limit und, wenn abgelehnt, zu den fünf abgelehnten Nachrichten in Folge.

### Abnahme

Pages ist über eine direkte Ausführung von Nachrichtenprüfung, Verbindung und Dienst mit nachgebildeten Pages-Diensten geprüft: Lesen mit und ohne Lauf und Rechte, Suche mit Phasen, Seiten und leeren Ergebnissen, Speichern mit Umsortieren, neuen und entfernten Tickets, erhaltenen Werten und Dateien, veralteter Revision und Sperre, Start mit Wiederholung, offenem Lauf und Ablehnung sowie eine Verbindung ohne `plans.edit.v1`. Eine Abnahme mit der App Pica Mobile steht aus, bis die App die Erweiterung umsetzt.

## Erweiterung plans.edit.models.v1

Pages nennt `plans.edit.models.v1` in `connected.payload.server.capabilities` nur zusammen mit `plans.edit.v1`. Erst dann verwendet die App die beiden neuen Anfragen und das optionale Feld `models`. Für alle Anfragen gelten die Sitzung, die Fehler und die Größenbegrenzung der [Planbearbeitung](#erweiterung-planseditv1).

### Gespeicherte Auswahl lesen

Mit `plan_edit_get` und dem Payload `{ "planId": "…", "models": true }` erhält die App in `plan_edit.flow` an jedem Agent-Knoten, auch innerhalb einer Schleife, die folgenden zusätzlichen Felder.

```json
{
  "model": {
    "connectionId": "…",
    "connectionName": "Codex",
    "location": "local",
    "provider": "codex_cli",
    "model": "example",
    "label": "Beispiel"
  },
  "reasoningEffort": "high",
  "reasoningOffered": true
}
```

`model` ist `null`, wenn der Knoten keine zuordenbare Auswahl hat. `reasoningEffort: null` bezeichnet den Standard der Verbindung. Ist die Verbindung, das Modell oder die gespeicherte Stufe für das Konto nicht mehr verfügbar, bleibt der gespeicherte Wert erhalten und `reasoningOffered` ist `false`. Die App zeigt den Wert mit einer Warnung. Lesen speichert nichts.

`provider` nennt den Anbieter der Modellverbindung, damit die App das passende Logo zeigt. Pages nimmt ihn vom Modell im Katalog des Kontos. Bietet Pages das Modell nicht mehr an, steht hier der Anbieter, der mit dem Schritt gespeichert ist. Ist keiner bekannt, fehlt das Feld; Pages leitet ihn nie aus dem Modellnamen ab. Die Werte sind dieselben wie in [plan_models](#plan_models_get-und-plan_models).

Auch `plan_stack_save` und `plan_start` akzeptieren `models: true` für die zurückgegebenen Pläne und Konflikte. Ohne dieses Feld behalten die bisherigen Anfragen ihre bisherigen Antworten. Die Ablaufdaten laufender oder beendeter Läufe bleiben unverändert.

### plan_models_get und plan_models

Die App schickt `plan_models_get` mit `{ "planId": "…" }`. Pages prüft das Sichtrecht und den Zugang zum Arbeitsbereich. Der Payload von `plan_models` enthält die für das Konto verfügbaren Verbindungen und Modelle wie auf der Planseite.

```json
{
  "planId": "…",
  "connections": [
    {
      "connectionId": "…",
      "connectionName": "Codex",
      "location": "local",
      "provider": "codex_cli",
      "models": [
        {
          "model": "example",
          "label": "Beispiel",
          "reasoningEfforts": ["low", "high"]
        }
      ]
    },
    {
      "connectionId": "runner-…",
      "connectionName": "Runner / claude",
      "location": "remote",
      "provider": "claude_code",
      "models": [
        {
          "model": "example-remote",
          "label": "Beispiel",
          "reasoningEfforts": []
        }
      ]
    }
  ]
}
```

`location` ist `local` oder `remote`. `provider` ist die Anbieterkennung der Verbindung aus dem Katalog: `claude_code`, `codex_cli`, `antigravity`, `opencode`, `openrouter`, `openai`, `google_ai_studio` oder `anthropic`. Eine Remote-Verbindung sendet denselben Wert wie eine lokale, etwa `claude_code`; Konto und Pfad des Runners nennt das Feld nicht. Ist kein Anbieter bekannt, fehlt das Feld. Die App zeigt dann das allgemeine Symbol. Falls nur bestimmte Knoten die Verbindung verwenden können, enthält sie zusätzlich `nodeIds`. Dann bietet die App sie nur an diesen Knoten an. Dabei gelten das Ausführungsziel des Knotens oder Plans und die Anbieterregel seiner Gruppe. Die App übernimmt `connectionId` unverändert aus der Liste. Bei einem Runner unterscheidet der Schlüssel auch Arbeitsbereich, Werkzeug und Konto.

Neben dem Standard bietet die App nur die genannten `reasoningEfforts` an. Mögliche Werte sind `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` und `ultra`. Eine leere Liste erlaubt nur den Standard. `none` ist eine ausdrückliche Stufe.

### plan_node_save und plan_node_saved

Nur beim ausdrücklichen Speichern schickt die App `plan_node_save` mit der zuletzt gelesenen Revision und beiden Werten.

```json
{
  "planId": "…",
  "nodeId": "…",
  "expectedRevision": 4,
  "model": { "connectionId": "…", "model": "example" },
  "reasoningEffort": null
}
```

`plan_node_saved` enthält `nodeId` und `plan` mit dem gespeicherten Stand einschließlich Modellfeldern samt `provider` und Revision. Eine unveränderte Auswahl erzeugt keine neue Revision. Pages prüft die Auswahl beim Speichern erneut. Bei einer Ablehnung bleibt der Plan unverändert.

- `not_found` schützt fehlende und unsichtbare Pläne gleichermaßen. `forbidden` gilt bei fehlendem Bearbeitungsrecht oder fehlendem Zugang zum Arbeitsbereich.
- `plan_locked` liefert den aktuellen Plan, wenn ein Lauf auf `running`, `pausing`, `paused` oder `stopping` steht.
- `conflict` liefert `currentRevision`, `plan`, `changedBy` mit `id` und `name` sowie `changedAt` als UTC-Zeit im ISO-8601-Format. Fehlende Angaben sind `null`. Entfällt das Sichtrecht während der Konfliktbehandlung, sind beide Änderungsangaben `null` und Plan und Revision entfallen. Die App kann den Entwurf beim Neuladen behalten. Ein erneutes Speichern erfordert eine ausdrückliche Entscheidung.
- `invalid_request` nennt in `reason` unter anderem `not_agent_node`, `agent_unavailable`, `model_not_offered` oder `reasoning_not_offered`. Auch die übrigen Speicherregeln der Planseite gelten.

## Erweiterung chat.v1

Die Erweiterung lässt die App mit Pica chatten, und zwar in **denselben Unterhaltungen** wie den Web-Chat. Sie folgt der vereinbarten Erweiterung; der Vertrag gilt für Pages und Pica Mobile wortgleich. Hülle, Authentifizierung, Heartbeat, Rate-Limit und Fehlerregeln von Version 1 gelten unverändert; `dashboard_get`, `avatar_get` und die übrigen Erweiterungen bleiben unverändert. Antworten laufen wie im Web über den ACP-Pfad von Pica und laufen ohne die App auf dem Server weiter; Kompaktieren und Chat-Befehle bleiben dem Web vorbehalten; das Löschen einer Unterhaltung ergänzt die Erweiterung [chat.delete](#erweiterung-chatdelete). Pages sendet für den Chat nichts von sich aus, jede Antwort trägt die `requestId` ihrer Anfrage.

**Synchron mit dem Web.** Die App fragt im offenen Chat alle 3 Sekunden `chat_state` ab und lädt die Unterhaltung nur bei einer Abweichung neu. Der Web-Chat tut dasselbe mit dem Intent `sessionState` der Route `/chat-api`, solange das Panel offen, die Seite sichtbar und keine eigene Sendung unterwegs ist; Eingabetext und noch nicht gesendete Anhänge bleiben dabei stehen, und eine nicht mehr vorhandene Unterhaltung weicht der zuletzt benutzten.

### Anfragen und Antworten

| App → Pages        | Nutzlast                                                            | Antwort                                                                          |
| ------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `chat_open`        | `{}`                                                                | `chat_view` mit `attachmentLimitBytes`; zuletzt benutzte Unterhaltung            |
| `chat_new`         | `{}`                                                                | `chat_view` einer neuen, leeren Unterhaltung                                     |
| `chat_sessions`    | `{}`                                                                | `chat_sessions`                                                                  |
| `chat_session_get` | `{ sessionId, before? }`                                            | `chat_view`; `before` ist eine Nachrichten-ID und liefert die ältere Seite davor |
| `chat_state`       | `{ sessionId }`                                                     | `chat_state`                                                                     |
| `chat_send`        | `{ sessionId, clientMessageId, text, attachmentIds, resumeJobId? }` | `chat_sent`                                                                      |
| `chat_job_get`     | `{ sessionId, jobId, after }`                                       | `chat_job`                                                                       |
| `chat_stop`        | `{ sessionId }`                                                     | `chat_stopped`                                                                   |

**`chat_view`:** `{ session, messages, hasOlder, pending, job, steers }`

- `session`: `{ id, createdAt, lastMessageAt, preview }`
- `messages`: älteste zuerst, je Seite die neuesten 30, höchstens 400000 Zeichen Inhalt. Eine einzelne Nachricht wird immer geliefert. `hasOlder` sagt, ob es ältere Nachrichten gibt; `chat_session_get` mit `before` (ID der ältesten gelieferten Nachricht) liest die Seite davor. Eine unbekannte `before`-ID ergibt `chat_failed` `invalidInput`.
- Nachricht: `{ id, role, content, createdAt, attachments, isStopped? }`. Passt `content` nicht in den Frame, wird der Text gekürzt und `isCut: true` gesetzt.
- Anhang: `{ id, fileName, contentType, size, origin? }`; `origin: "assistant"` kennzeichnet eine Datei von Pica.
- `pending`: hochgeladene, noch nicht gesendete Anhänge
- `job`: `{ id, state, errorCode }` oder `null`, der neueste Job; `state` ist `running`, `completed`, `failed`, `stopped` oder `interrupted`
- `steers`: `[{ messageId, status }]`; `status` ist `pending`, `delivered`, `accepted`, `followUp` oder `failed`

**`chat_sessions`:** `{ sessions: [{ id, lastMessageAt, preview }] }`, neueste zuerst, höchstens 200, `preview` höchstens 120 Zeichen.

**`chat_state`:** `{ sessionId, lastMessageAt, jobId, jobState }`; ohne Job sind die letzten beiden `null`. Pages liest dafür nur die Unterhaltung und ihren neuesten Job, weder Nachrichten noch Journal.

**`chat_send`:** `clientMessageId` ist eine UUID, die eine Wiederholung derselben Nachricht unverändert behält; Pages speichert eine wiederholte Nachricht nicht doppelt, sondern meldet den Job oder Steer, den sie beim ersten Mal ergab. `text` hat höchstens 20000 Zeichen (sonst `chat_failed` `messageTooLong`), `attachmentIds` höchstens 10 Einträge. Vor dem Senden schützt Pages den Host aus dem Handshake (`http://<Host>`) wie die Web-Route ihren Origin: Picas Browser erreicht diese Adresse nicht. Ein ungültiger `Host` wird übersprungen.

Bei einem unterbrochenen Auftrag mit `chat_view.job.canResume` zeigt die App „Fortsetzen“. Sie sendet die Job-ID als `resumeJobId` mit leerem Text und leerer Anhangsliste. Pages verwendet die gespeicherte Nachricht samt Anhängen. Der neue Auftrag beginnt bei Cursor null.

**`chat_sent`:** `{ kind: "job", messageId, jobId }` oder `{ kind: "steer", messageId, jobId, status }`. Eine direkte Antwort ohne Job kann im Produktionspfad nicht vorkommen und ergibt `server_unavailable`; einmalige Quittungen wie temporäre Passwörter erreichen die App nie.

**`chat_job`:** `{ jobId, state, errorCode, after, cursor, hasMore, events, lastActivityAt? }` oder `{ jobId: null }`, wenn es keinen Job gibt. `lastActivityAt` ist bei laufenden Jobs der letzte Aktivitätszeitpunkt in UTC, auch für Ereignisse außerhalb des mobilen Journals. Nach 15 Minuten ohne Aktivität kann die App die Dauer der Stille anzeigen. Ein Verlust der Sitzung beendet den Job mit `sessionLost`. `after` ist der letzte `cursor`, beim ersten Lesen `0`. `events` enthält nur diese Arten, je `{ sequence, event }`:

| `kind`   | Felder                                                             |
| -------- | ------------------------------------------------------------------ |
| `turn`   | `turn`, `origin` (`message` oder `followUp`), optional `startedAt` |
| `text`   | `turn`, `isReset`, `delta`                                         |
| `steer`  | `messageId`, `status`                                              |
| `answer` | `turn`, `messageId`                                                |
| `end`    | `state`, `errorCode`                                               |

Pages bestätigt in `after` den angefragten Cursor. Nach einer Trennung liest der Client ab dem letzten übernommenen Cursor, verwirft bereits angezeigte Sequenzen und folgt `hasMore` auch bei beendetem Job. Andere Journal-Einträge überträgt Pages nicht, `cursor` zählt sie trotzdem mit. Eine Seite hat höchstens 200 Einträge und höchstens 200000 Zeichen, sonst ist `hasMore` `true`.

**`chat_stopped`:** `{ sessionId }`. Der Job der eigenen Unterhaltung wird gestoppt; das Schließen der App stoppt nichts.

**`chat_failed`:** Antwort auf eine fachlich abgelehnte Chat-Anfrage: `{ code }`. `code` ist ein Wert von `ChatErrorCode`, zum Beispiel `sessionMissing`, `disabled`, `credentialsInText`, `messageTooLong`, `messageAlreadySent` oder `acpProviderUnsupported`. Texte kommen nicht von Pages. Die vorhandenen Codes der Hülle (`invalid_message`, `authentication_required`, `unknown_type`, `rate_limited`, `server_unavailable`) gelten weiter; andere Fehler als `ChatError`, etwa eine noch laufende andere Antwort des Kontos, ergeben `server_unavailable`.

### Dateien

Gleicher Host und Port wie der WebSocket, `http` zu `ws` und `https` zu `wss`, mit `Authorization: Bearer <Sitzungstoken>`. Das Token steht nie in der Adresse und nie im Protokoll.

| Anfrage                                                                                  | Antwort                                             |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `PUT /pica-mobile/chat/attachments?session=<id>&name=<Dateiname, URL-kodiert>`, Rohdaten | 200 `{ ok: true, attachment }`                      |
| `GET /pica-mobile/chat/attachments/<id>`                                                 | 200 mit der Datei                                   |
| `DELETE /pica-mobile/chat/attachments/<id>`                                              | 200 `{ ok: true }`, nur für nicht gesendete Anhänge |

Fehler sind `{ ok: false, error: <ChatErrorCode> }`: Status 404 für `sessionMissing` und `attachmentMissing` (ein fremder und ein fehlender Anhang antworten gleich), 413 für `fileTooLarge`, 400 für andere Fachfehler, 401 mit `accessDenied` für ein fehlendes oder ungültiges Token und eine beendete Sitzung, 429 mit `tooManyTransfers` bei mehr als 4 gleichzeitigen Übertragungen eines Kontos. Ein abgebrochener Transfer gibt seinen Platz frei. Das Token wird wie bei `auth` mit `method: "session"` geprüft und danach wie bei jeder Chat-Anfrage gegen das aktuelle Konto. Beim Hochladen gilt die Grenze des Administrators wie im Web; beim Herunterladen sendet Pages dieselben Kopfzeilen wie der Web-Download (`Content-Disposition: attachment`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-cache`). Alle anderen HTTP-Anfragen am Port antworten weiter mit 426.

### Grenzen von chat.v1

- Text-Frames von Pages an die App haben bei `chat_*` höchstens 524288 UTF-16-Codeeinheiten.
- Frames an Pages haben bis zur Anmeldung höchstens 16 KiB; ein größerer Frame beendet die Verbindung mit 1009. Nach der Anmeldung lehnt Pages einen Frame über 16 KiB mit `invalid_message` ab, außer `chat_send`, das bis 128 KiB groß sein darf. Größere Frames beendet der WebSocket mit 1009.
- Chat-Anfragen zählen wie jede Nachricht zum Rate-Limit (30 in 10 Sekunden) und zu den höchstens 24 unerledigten Nachrichten (weitere erhalten `busy`).

### Rechte, Sitzung und Klartext

- Jede Anfrage prüft zuerst die Sitzung. Ist sie beendet oder das Konto deaktiviert, antwortet Pages mit `authentication_failed` und trennt mit Code 1008 („Session ended“), wie bei `dashboard_get`.
- Die App sieht nur die eigenen Unterhaltungen des angemeldeten Kontos; eine neue Berechtigung, eine Push-Nachricht für Chat-Antworten oder eine neue Datenbankspalte führt die Erweiterung nicht ein.
- **Klartext.** Chat-Inhalte, Dateien und das Sitzungstoken laufen über `ws://` und `http://` im Klartext durch das Netz (siehe [Sicherheit](#sicherheit)). Betreibe den Endpunkt nur in einem vertrauenswürdigen Netz.

## Erweiterung chat.delete

Erweiterung `chat.delete` von Version 1 des Pica-Mobile-Protokolls. Sie ergänzt `chat.v1` um das Löschen einer Unterhaltung. Hülle, Größengrenzen und `requestId` gelten wie bei den übrigen `chat_*`-Nachrichten.

### Capability

- Pages nennt `chat.delete` in `connected.server.capabilities` nur zusammen mit `chat.v1` und nur, wenn es `chat_delete` beantwortet.
- Ein Pages ohne `chat.delete` antwortet auf `chat_delete` mit `error` und dem Code `unknown_type`. Die Verbindung bleibt bestehen.

### Anfrage `chat_delete`

```json
{
  "version": 1,
  "type": "chat_delete",
  "requestId": "<ID>",
  "payload": { "sessionId": "<ID>" }
}
```

`sessionId` hat dieselbe Form wie in `chat_session_get`. Weitere Felder im `payload` sind ungültig (`invalid_message`).

### Antwort `chat_deleted`

```json
{
  "version": 1,
  "type": "chat_deleted",
  "requestId": "<ID>",
  "payload": { "sessionId": "<ID>" }
}
```

- Die Unterhaltung des angemeldeten Kontos ist gelöscht, mit allen Nachrichten und Anhängen. Läuft gerade eine Antwort von Pica, stoppt Pages sie vorher. Das ist dieselbe Löschung wie in der Weboberfläche.
- Scheitert danach nur das Aufräumen von Dateien, antwortet Pages trotzdem mit `chat_deleted`, weil die Unterhaltung nicht mehr existiert.
- Pages legt keine neue Unterhaltung an und sendet nichts von sich aus. Andere Geräte sehen die Löschung beim nächsten `chat_sessions`.

### Fehler

- `chat_failed` mit `{ "code": "sessionMissing" }`: Die Unterhaltung existiert nicht oder gehört einem anderen Konto.
- `chat_failed` mit einem anderen Code des Chats: Die Löschung ist gescheitert, und die Unterhaltung besteht weiter.
- Ein Bestätigungswort gibt es nicht. Pica Mobile fragt vor dem Senden selbst nach.

## Erweiterung conversations.v1

Die Erweiterung gibt der App die gespeicherten Unterhaltungen der Chat-Seite `/chat`: Direktunterhaltungen zwischen zwei Teilnehmern (Mensch oder Agent, je Paar genau eine) und Gruppen mit Namen und Mitgliedern. Pica selbst ist keine dieser Unterhaltungen; dafür bleibt `chat.v1`. Sie läuft über die bestehende, angemeldete Verbindung, ohne neuen Port. Hülle, Authentifizierung, Heartbeat und Fehlerregeln von Version 1 gelten unverändert; eine ungültige Nutzlast ergibt wie überall `error` `invalid_message`. Es gelten dieselben Rechte wie im Web: Nur Mitglieder lesen und schreiben, nur aktive Konten und Agents lassen sich aufnehmen, und jede Anfrage prüft zuerst die Sitzung.

Pages nennt `conversations.v1` in `connected.server.capabilities`, wenn die Verbindung die Erweiterung beantwortet. Ein Pages ohne sie antwortet auf die Anfragen mit `unknown_type`.

### Anfragen und Antworten

| App → Pages                    | Nutzlast                                                        | Antwort                                                                     |
| ------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `conversations_list`           | `{ cursor? }`                                                   | `conversations` `{ items, nextCursor, totalUnread }`                        |
| `conversation_history`         | `{ conversationId, beforeId? }`                                 | `conversation_messages` `{ conversationId, messages, hasMore }`             |
| `conversation_participants`    | `{}`                                                            | `conversation_participant_list` `{ people, agents }`                        |
| `conversation_create`          | `{ kind: "direct" \| "group", participantIds, name? }`          | `conversation_event` `conversation`                                         |
| `conversation_send`            | `{ conversationId, clientMessageId, text }`                     | `conversation_event` `message`                                              |
| `conversation_read`            | `{ conversationId, upToMessageId }`                             | `conversation_event` `read`                                                 |
| `conversation_mute`            | `{ conversationId, isMuted }`                                   | `conversation_event` `conversation`                                         |
| `conversation_avatar_get`      | `{ conversationId, userId, version }`                           | `conversation_avatar` `{ conversationId, userId, version, mimeType, data }` |
| `conversation_retry`           | `{ messageId }`                                                 | `conversation_retried` `{ messageId, isStarted }`                           |
| `conversation_question_answer` | `{ questionId, answers }`                                       | `conversation_question` `{ question }`                                      |
| `conversation_stop`            | `{ conversationId, agentId }`                                   | `conversation_stopped` `{ conversationId, agentId, isStopped }`             |
| `conversation_stream_start`    | `{}`                                                            | `conversation_event` `answer_sync_complete`                                 |
| `conversation_mentions`        | `{ conversationId }`                                            | `conversation_mention_directory` (nur mit `conversations.mentions.v1`)      |
| `voice_start`                  | `{ id, conversationId, clientMessageId, mimeType, durationMs }` | keine; nur eine Ablehnung als `conversation_error`                          |
| `voice_chunk`                  | `{ id, index, data }`                                           | keine; nur eine Ablehnung als `conversation_error`                          |
| `voice_finish`                 | `{ id, chunkCount }`                                            | `conversation_event` `message` mit `voice`                                  |
| `voice_cancel`                 | `{ id }`                                                        | keine                                                                       |

- **Unterhaltung** (`items`, `conversation`): `{ id, kind, name, members, lastMessage, lastActivityAt, unreadCount, isMuted }`. `name` ist der Gruppenname oder bei einer Direktunterhaltung der Name des anderen Teilnehmers; `members` sind `{ id, kind, name, color, username?, role?, avatarVersion?, status?, sessionState? }` (siehe [Profilbilder](#profilbilder-von-mitgliedern-und-absendern) und [Status der Agents](#status-der-agents)). Die Liste ist nach letzter Aktivität sortiert, höchstens 50 je Seite; `nextCursor` setzt sie fort und ist auf der letzten Seite `null`.
- **`totalUnread`** zählt alle ungelesenen Nachrichten anderer, auch aus stummgeschalteten Unterhaltungen; `unreadCount` gilt je Unterhaltung und Mitglied.
- **Nachricht:** `{ id, conversationId, clientMessageId, sender: { id, kind, name, color, username?, role?, avatarVersion? }, text, createdAt, mentions, voice? }`. `kind` ist `human` oder `agent`, `color` die Personenfarbe oder `null`. `username` und `role` (Stellenbezeichnung eines Agents, fehlt ohne eine) sind optional; eine App, die nur `id`, `kind`, `name` und `color` liest, arbeitet unverändert. `mentions` sind die IDs der Mitglieder, die der Text mit `@Name` nennt: `@username`, der volle Anzeigename, auch mit Leerzeichen wie `@All Might`, oder der Anzeigename ohne Leerzeichen bzw. sein erstes Wort, solange kein anderes Mitglied denselben trägt. Der volle Anzeigename geht dabei `@alle`, `@all` und `@team` vor; diese drei allein erwähnen alle verfügbaren Agents der Unterhaltung. Erwähnungen in Inline-Code und in Code-Blöcken (Backticks, Dreifach-Backticks, eingerückter Code) zählen nicht. Unbekannte Namen erwähnen niemanden. Ein Hinweis, warum ein Agent nicht geantwortet hat, trägt `notice` (`agent_inactive`, `agent_cost_limit`, `agent_unavailable`, `agent_interrupted` oder `agent_failed`); `text` sagt ihn dann auf Deutsch, und der Client darf ihn über den Code in seiner Sprache zeigen. Eine Sprachnachricht trägt `voice: { durationMs, transcriptionState, mimeType, sizeBytes }`; `transcriptionState` ist `pending`, `done` oder `failed`, `text` ist bis zur Erkennung leer. Die Antwort eines Agents trägt außerdem `agentAnswer` (siehe [Dauer und Werkzeuge einer Antwort](#dauer-und-werkzeuge-einer-antwort)), die Nachricht mit einer Rückfrage `question` (siehe [Rückfragen mit Knöpfen](#rückfragen-mit-knöpfen)).
- **Verlauf:** älteste zuerst, je Seite die neuesten 50 Nachrichten und höchstens 400000 Zeichen, aber immer mindestens eine. `beforeId` ist die älteste gelieferte Nachricht und liest die Seite davor. Eine Anfrage ohne `beforeId` öffnet die Unterhaltung auf der Verbindung (siehe [Push](#push-bei-neuen-nachrichten)).
- **`conversation_send`:** `clientMessageId` ist eine UUID; eine Wiederholung liefert die gespeicherte Nachricht und erzeugt keine zweite. `text` hat höchstens 16000 Zeichen, sonst `too_long`; ein leerer Text ist `invalid`.
- **`conversation_create`:** `direct` braucht genau einen anderen Teilnehmer und liefert die vorhandene Unterhaltung des Paares, wenn es sie schon gibt. `group` braucht einen Namen (1 bis 80 Zeichen) und 1 bis 49 andere Teilnehmer. Die eigene ID, unbekannte und deaktivierte Konten ergeben `invalid`.
- **`conversation_participants`:** aktive Personen (`people`) und Agents (`agents`) außer dem eigenen Konto, je `{ id, kind, name, color, username, role }`.

### Antworten von Agents

Agents nehmen an Unterhaltungen teil. In einer Direktunterhaltung antwortet der Agent auf jede Nachricht der Person, in einer Gruppe ein Agent nur, wenn die Nachricht ihn mit `@Name` erwähnt; mehrere Erwähnte antworten je einmal. Eine Sprachnachricht wird beantwortet, sobald ihr Text erkannt ist. Ein Agent antwortet nie auf eigene Nachrichten und nicht auf Nachrichten anderer Agents, so entstehen keine Schleifen. Von sich aus schreiben Agents nicht.

- Die Antwort ist eine normale Nachricht mit dem Agent als Absender (`message`). Sie entsteht mit dem Modell, den Anweisungen und den Rechten des Agents, in einer eigenen Sitzung des Agents je Unterhaltung; ein Kostenlimit des Agents gilt auch hier.
- Als Kontext liest der Agent die neuesten Nachrichten der Unterhaltung bis zur beantworteten, höchstens 20 Nachrichten und 12000 Zeichen (`CONVERSATION_AGENT_CONTEXT_MESSAGES`, `CONVERSATION_AGENT_CONTEXT_CHARACTERS`); ältere fallen zuerst weg, die beantwortete bleibt immer. Hinweise bleiben draußen, Zugangsdaten werden geschwärzt.
- Während der Agent arbeitet, erhalten alle Mitglieder `typing`; im Web zeigt die Gruppe „… antwortet“.
- Ist der Agent deaktiviert, sein Kostenlimit erreicht, kein Modell nutzbar oder schlägt die Antwort fehl, erscheint statt der Antwort ein Hinweis mit `notice` im Namen des Agents. Der Agent wird nicht erneut gestartet; je beantworteter Nachricht und Agent gibt es höchstens eine Antwort oder einen Hinweis.
- Für Entwicklung und Prüfung ohne Modell schaltet `PAGES_AGENT_SIMULATION=1` die Agent-Simulation ein; dann geht keine Anfrage an einen Modellanbieter, und der Agent antwortet mit einem festen Text, der die letzte Nachricht nennt. `PAGES_AGENT_SIMULATION_SCENARIO` wählt `ok` (Standard), `failed` (die Antwort schlägt fehl) oder `slow` (Antwort nach fünf Sekunden). Bei `NODE_ENV=production` wird der Schalter ignoriert und das geloggt.

### Ereignisse

`conversation_event` hat die Nutzlast `{ type, data }`. Als Antwort trägt es die `requestId` der Anfrage; was Pages von sich aus sendet, trägt `requestId: null`.

| `type`            | `data`                                                                                                     | Wer es erhält                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `message`         | neue Nachricht, auch aus dem Web                                                                           | alle Mitglieder                                                                     |
| `message_updated` | geänderte Nachricht, etwa der erkannte Text einer Sprachnachricht oder die geänderte Karte einer Rückfrage | alle Mitglieder                                                                     |
| `conversation`    | neue oder geänderte Unterhaltung, wie das Mitglied sie sieht                                               | alle Mitglieder; nach `conversation_mute` nur das Konto                             |
| `read`            | `{ conversationId, upToMessageId, unreadCount, totalUnread }`                                              | nur das Konto selbst                                                                |
| `typing`          | `{ conversationId, participantId, isTyping }`                                                              | alle Mitglieder, wenn ein Agent eine Antwort beginnt (`true`) und beendet (`false`) |

Die Verbindung, die eine Änderung ausgelöst hat, erhält sie als Antwort und nicht noch einmal als Ereignis; andere Verbindungen desselben Kontos erhalten das Ereignis.

### Live-Antworten für die Chat-Seite (`conversations.stream.v1`)

Die Chat-Seite im Browser spricht dasselbe `conversations.v1` über `ws(s)://<Pages-Host>/chat/conversations/socket` am Port von Pages. Die Verbindung nimmt die Sitzung aus dem Cookie der Seite (`auth` mit `{ method: "session", token: "cookie" }`, das echte Token liest die Seite nicht); nur der eigene Origin von Pages darf sie öffnen, und Sitzung und Rechte werden wie bei der App geprüft. Diese Verbindung nennt zusätzlich `conversations.stream.v1` und erhält als `conversation_event` die Teile einer entstehenden Antwort, sobald sie angemeldet ist. Auch der Endpunkt von Pica Mobile nennt `conversations.stream.v1`, sendet die Teile aber nur einer Verbindung, die sie mit `conversation_stream_start` anfordert (siehe [Live-Antworten in der App](#live-antworten-in-der-app)); eine Verbindung ohne diese Anforderung, wie die der bisherigen App, erhält weder Teile noch neue Ereignisse.

Jeder Teil einer Antwort trägt `chatKind` (`agent` für den Direkt-Chat mit einem Agenten, dann ist `chatId` die ID des Agenten; `conversation` für eine gespeicherte Unterhaltung, dann ist `chatId` deren ID), `agentId`, `answerId`, `seq` (zählt je Antwort ab 1; ein Teil mit bekannter oder kleinerer Nummer ist eine Wiederholung), `at` und `answerStartedAt` für den serverseitigen Beginn. In einer gespeicherten Unterhaltung trägt jeder Teil zusätzlich `job` mit `{ roundId, jobId }`: `roundId` ist die Nachricht, die die Antwortrunde eröffnet hat, `jobId` kennzeichnet genau einen Lauf der Antwort dieses Agenten; eine wiederholte Antwort ist ein neuer Auftrag. Dieselbe Angabe steht im Ladezustand der Chat-Seite bei jedem Agenten, der gerade antwortet.

| `type`                 | zusätzliche `data`                                                                                                                             | Wer es erhält                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `answer_text`          | `{ delta, isReset }` (ganze Wörter, Zugangsdaten maskiert)                                                                                     | alle Mitglieder                                              |
| `answer_thought`       | `{ delta, startedAt }`                                                                                                                         | nur die Person des Direkt-Chats bzw. der Besitzer der Gruppe |
| `answer_tool`          | `{ tool: { callId, name, status, input?, output?, error?, startedAt, endedAt? } }`, `status` `running`, `completed`, `failed` oder `cancelled` | alle Mitglieder                                              |
| `answer_steer`         | `{ messageId, delivery }`, `delivery` `injected`, `waiting` oder `failed`                                                                      | alle Mitglieder                                              |
| `answer_end`           | `{ messageId, state, endedAt, errorCode? }`; danach gilt die gespeicherte Nachricht `messageId`                                                | alle Mitglieder                                              |
| `answer_snapshot`      | der Stand einer Antwort beim Start sowie der laufenden und kürzlich beendeten Antworten nach jeder Anmeldung                                   | alle Mitglieder, Gedanken nur für Berechtigte                |
| `answer_sync_complete` | `{}` nach dem vollständigen Versand der Snapshots für die aktuelle Anmeldung                                                                   | das angemeldete Konto                                        |

Auch ein Abgleich ohne Snapshots endet mit `answer_sync_complete`. Überschreitet ein Snapshot das Rahmenlimit, entfallen zuerst Gedanken und Werkzeugaufrufe und bei Bedarf auch der Antworttext. Identität und Abschlusszustand bleiben erhalten. Nach dem Abschlussmarker verwirft die Chat-Seite offene Antworten, die diese Verbindung nicht bestätigt hat, und lädt den Verlauf neu. Eine gespeicherte Nachricht mit derselben `answerId` beendet die Live-Anzeige auch dann, wenn das einzelne `answer_end` fehlt. Ältere Browser ignorieren unbekannte Ereignisse.

Die Zeile „… antwortet …“ einer Gruppe folgt dem Auftrag und seinem Abschluss. Der Ladezustand der Seite nennt einen Agenten noch kurz als antwortend, nachdem seine Antwort beendet ist, weil der Auftrag erst danach abgeschlossen wird. Sobald ein `answer_end`, ein Snapshot mit Abschlusszustand oder die gespeicherte Nachricht den Abschluss genau dieses Auftrags meldet, blendet die Seite den Agenten aus, auch wenn ein Ladezustand aus diesem Zeitraum ihn noch nennt. Ein weiterer Auftrag desselben Agenten trägt eine andere `jobId` und bleibt sichtbar, ebenso jeder parallel antwortende Agent. Ein Auftrag, der vor seinem ersten Teil endet, etwa weil er beim Warten auf einen freien Platz gestoppt wurde oder nicht starten konnte, sendet ebenfalls ein `answer_end` mit `messageId` `null`.

Eine Nachricht, die die Seite während einer Antwort sendet, trägt im Formular `delivery`: `steer` schiebt sie in die laufende Antwort (in Gruppen ohne `@` in die Antworten aller gerade antwortenden Agenten, mit `@Name` nur in die des Genannten), `after` stellt sie hinter die laufende Antwort. Nimmt eine Antwort sie nicht mehr an, wartet sie auf ihre eigene Runde und ist als wartend markiert.

### Fehler

`conversation_error` hat die Nutzlast `{ id, code }`. `id` ist bei `voice_*` die Upload-ID, sonst die genannte Unterhaltung oder `null`; `conversation_retry` und `conversation_question_answer` nennen keine Unterhaltung, ihre Ablehnung trägt `null`. `code` ist `forbidden` (Direktunterhaltung mit einem deaktivierten Konto; bei `conversation_avatar_get` ein Konto, das in der Unterhaltung weder Mitglied noch Absender ist), `not_found` (fehlende Unterhaltung, Nichtmitglied oder unbekannter Upload; ein Nichtmitglied und eine fehlende Unterhaltung antworten gleich), `invalid`, `too_large`, `too_long` oder `unsupported_format`.

### Dauer und Werkzeuge einer Antwort

`conversation_history` und jedes `conversation_event` `message` oder `message_updated` einer Nachricht, die ein Agent geschrieben hat, tragen `agentAnswer: { answerId, durationMs, tools }`, wenn Pages die Antwort gemessen hat. `durationMs` ist die Gesamtdauer der Antwort. `tools` führt je Werkzeugaufruf in der Reihenfolge des Ablaufs `{ callId, name, status, isNative?, startedAt, endedAt? }`; `status` ist `running`, `completed`, `failed` oder `cancelled`, `endedAt` fehlt, solange der Aufruf läuft. Eingaben, Ergebnisse, Zusammenfassungen und Fehlertexte der Werkzeuge gehen nie an die App; sie bleiben der Chat-Seite des Webs vorbehalten. Höchstens 100 Aufrufe je Antwort werden genannt, `name` und `callId` höchstens 100 Zeichen.

Ein Hinweis von Pages (`notice`) und die Nachricht eines Menschen tragen kein `agentAnswer`. Überschreitet eine Seite des Verlaufs mit diesen Angaben das Rahmenlimit, lässt Pages zuerst die Werkzeugaufrufe aller Antworten der Seite weg (`tools: []`), dann `agentAnswer` und `question`, bevor es die Seite ablehnt. Ein Client, der die Felder nicht kennt, ignoriert sie.

### Erneut versuchen

`conversation_retry` mit `{ messageId }` startet die fehlgeschlagene Antwort eines Agents noch einmal, wie der Knopf „Erneut versuchen“ unter dem Hinweis im Web. `messageId` ist die Nachricht mit `notice` `agent_failed` oder `agent_interrupted` („Fortsetzen“). Pages prüft die Sitzung und danach wie das Web, ob die Nachricht ein solcher Hinweis in einer Unterhaltung des Kontos ist, sonst `conversation_error` `not_found`. Der Hinweis wird gelöscht, die Antwort läuft im Hintergrund wie die erste (`typing`, Teile, gespeicherte Nachricht). Die Antwort **`conversation_retried`** trägt `{ messageId, isStarted }`: `isStarted` ist `false`, wenn die Antwort schon wieder lief oder ihre Runde sich nicht mehr herstellen ließ; es startet dann nichts. Ein zweiter Aufruf für denselben Hinweis findet ihn nicht mehr (`not_found`) und startet nichts doppelt. Warum die Antwort fehlschlug, steht im `text` des Hinweises.

### Rückfragen mit Knöpfen

Ein Agent kann den Mitgliedern 1 bis 3 Fragen mit je 2 bis 4 Antworten stellen. Die Frage ist eine Nachricht des Agents; ihr `text` nennt Fragen und Antworten als Liste, `question` trägt die Karte wie im Web:

```json
{
  "id": "…",
  "status": "open",
  "items": [
    {
      "id": "q1",
      "text": "…",
      "options": [{ "id": "o1", "label": "…", "isRecommended": true }],
      "isMultipleChoice": false
    }
  ],
  "confirmsTool": null,
  "answers": [],
  "answeredBy": null,
  "answeredAt": null,
  "expiresAt": "2026-12-14T16:15:00.000Z",
  "canAnswer": true
}
```

`status` ist `open`, `answered`, `expired` oder `cancelled`; `answers` führt je Frage `{ questionId, optionIds, freeText }`; `canAnswer` sagt, ob das angemeldete Konto sie jetzt beantworten darf. Die Karte steht im Verlauf und in `message` und `message_updated`. Ändert sie sich, weil die Frage gestellt, beantwortet, nicht rechtzeitig beantwortet oder mit ihrer Runde beendet wurde, erhalten die Mitglieder `message_updated` mit der Nachricht und der neuen Karte, aber nur mit Verbindungen, die `conversation_stream_start` gesendet haben (siehe [Live-Antworten in der App](#live-antworten-in-der-app)); die antwortende Verbindung nicht, sie erhält die Karte als Antwort. Eine Verbindung ohne diese Anforderung sieht die Karte im Verlauf und in `message`, aber keine Änderung.

`conversation_question_answer` mit `{ questionId, answers }` beantwortet die Frage; `answers` führt je Frage `{ questionId, optionIds, freeText? }`. Jede Frage braucht einen Knopf oder einen freien Text (höchstens 2000 Zeichen, sonst `too_long`), eine Frage ohne Mehrfachauswahl höchstens einen Knopf. Es gelten dieselben Regeln wie im Web: Nur Menschen antworten; in einer Direktunterhaltung die Person, in einer Gruppe die Person, die den Agent angesprochen hat, sonst jedes menschliche Mitglied. Die erste Antwort sperrt die Karte. Die Antwort **`conversation_question`** trägt `{ question }` mit der gesperrten Karte. Ein Nichtmitglied oder eine unbekannte Frage ergibt `conversation_error` `not_found`, ein Konto, das nicht antworten darf, `forbidden`, eine fehlerhafte Antwort oder eine Frage, die nicht mehr offen ist (auch bei einem zweiten Aufruf), `invalid`.

### Antwort stoppen

`conversation_stop` mit `{ conversationId, agentId }` stoppt die laufende Antwort eines Agents in einer Unterhaltung des Kontos, wie „Stopp“ im Web; andere Agents und Unterhaltungen antworten weiter. Die Antwort **`conversation_stopped`** trägt `{ conversationId, agentId, isStopped }`: `isStopped` ist `false`, wenn der Agent nicht antwortete; ein zweiter Aufruf stoppt nichts weiter. Ein Nichtmitglied und eine fehlende Unterhaltung ergeben `conversation_error` `not_found`. Die gestoppte Antwort endet mit `answer_end` `state: "stopped"` und einem Hinweis `agent_stopped`.

### Erwähnungsverzeichnis (`conversations.mentions.v1`)

Pages nennt `conversations.mentions.v1` zusammen mit `conversations.v1`. Die Anfrage **`conversation_mentions`** mit `{ conversationId }` liefert **`conversation_mention_directory`** mit dem Verzeichnis, das die Chat-Seite für die Auswahl nach `@` bekommt, nach den Rechten des angemeldeten Kontos gefiltert wie im Web:

```json
{
  "conversationId": "…",
  "selfId": "…",
  "collective": { "names": ["alle", "all", "team"], "agentCount": 2 },
  "aliases": [
    {
      "name": "a-team",
      "kind": "group",
      "memberIds": ["…"],
      "agentCount": 1
    }
  ],
  "members": [
    {
      "id": "…",
      "name": "All Might",
      "username": "all-might",
      "kind": "agent",
      "role": "…",
      "color": null,
      "isInConversation": true
    }
  ]
}
```

- **`collective`** sind die reservierten Schreibweisen für alle verfügbaren Agents der Unterhaltung; das Web zeigt sie als eine Zeile `@alle` oben in der Liste, wählbar nur mit `agentCount` über 0.
- **`aliases`** sind die sichtbaren Gruppen (`group`) und Abteilungen (`department`) mit `agentCount`, der Zahl der Agents der Unterhaltung, die sie erreichen; wählbar nur über 0.
- **`members`** sind alle aktiven Konten, die das Konto nennen darf, das eigene (`selfId`) eingeschlossen. `isInConversation: false` heißt „Nicht in dieser Gruppe“: Das Konto kann hier nicht antworten und ist nicht wählbar. `role` ist leer für Personen und Agents ohne Stellenbezeichnung. Eingefügt wird `@username`.

Ein Nichtmitglied und eine fehlende Unterhaltung ergeben `conversation_error` `not_found`. Fehlt die Capability, nutzt die App weiter `conversation_participants` und die Mitglieder der Unterhaltung.

### Live-Antworten in der App

Der Endpunkt von Pica Mobile nennt `conversations.stream.v1` in `connected.server.capabilities`. Die Teile der Antworten, die Agents gerade schreiben, erhält eine Verbindung aber nur, wenn sie `conversation_stream_start` mit `{}` sendet. Pages prüft die Sitzung wie bei jeder Anfrage; ohne sie endet die Verbindung wie sonst. Danach sendet Pages als Ereignisse (`requestId: null`) einen `answer_snapshot` je laufender und kürzlich beendeter Antwort, die das Konto lesen darf, und beantwortet die Anfrage mit `conversation_event` `answer_sync_complete` und ihrer `requestId`; erst dann kommen die späteren Teile. Eine zweite Anforderung auf derselben Verbindung ändert nichts. Nach einer Wiederverbindung fordert die App erneut an und erhält den Stand der laufenden Antworten, ohne Teile doppelt: Ein Teil, den ein Snapshot schon enthält, kommt nicht noch einmal, und die `seq` zählt je Antwort ab 1 weiter, sodass die App einen Teil mit bekannter oder kleinerer Nummer ohnehin verwirft.

Die Teile und Snapshots haben die Form der Chat-Seite (siehe oben). Für die App gilt: `answer_thought` gibt es nie, `thought` eines Snapshots ist immer `null`, und ein Werkzeugaufruf in `answer_tool` und in `tools` eines Snapshots trägt nur `{ callId, name, status, isNative?, startedAt, endedAt? }`. Überschreitet ein Snapshot das Rahmenlimit, entfallen wie bei der Chat-Seite zuerst die Werkzeugaufrufe und bei Bedarf der Antworttext. Mit der Anforderung erhält die Verbindung zusätzlich ein `conversation_event` `conversation` mit der geänderten Unterhaltung, wenn ein Agent eine Antwort beginnt oder beendet (zusammen mit `typing`), damit `status` und `sessionState` sich ändern, und `message_updated`, wenn sich die Karte einer Rückfrage ändert. Eine Verbindung ohne Anforderung erhält keines dieser Ereignisse.

### Status der Agents

Jedes Mitglied der Unterhaltungen, die Pages in `conversations` und als `conversation` zeigt, trägt für einen Agent `status`:

| `status`  | Bedeutung                                                      |
| --------- | -------------------------------------------------------------- |
| `active`  | der Agent ist aktiv und antwortet in dieser Unterhaltung nicht |
| `working` | der Agent schreibt in dieser Unterhaltung gerade eine Antwort  |
| `off`     | der Agent ist deaktiviert oder das Konto entfernt              |

Ein Agent in einer Gruppe, die eine Sitzung mit ihm führt, trägt zusätzlich `sessionState` wie im Kopf der Chat-Seite: `working` (antwortet jetzt), `ready` (die Sitzung hält einen laufenden Prozess), `resting` (kein Prozess, die nächste Nachricht setzt die Sitzung fort) oder `restart_needed` (die Sitzung erreichte die Grenze ihres Kontexts und startet mit einer Zusammenfassung neu). In einer Direktunterhaltung und vor der ersten Nachricht des Agents fehlt `sessionState`; Menschen tragen keines der beiden Felder. Kann Pages die Zustände kurzzeitig nicht lesen, kommt die Unterhaltung ohne die Felder.

Wechselt der Zustand, weil ein Agent eine Antwort beginnt oder beendet, erhält eine Verbindung, die `conversation_stream_start` gesendet hat, die Unterhaltung als `conversation_event` `conversation` neu. Andere Wechsel, etwa das Ruhen einer Sitzung nach ihrer Leerlaufzeit oder die Deaktivierung eines Agents, zeigt die nächste Liste oder das nächste `conversation`.

### Profilbilder von Mitgliedern und Absendern

Jedes Mitglied in `members` und jeder `sender` einer Nachricht trägt `avatarVersion`, wenn das Konto ein Profilbild als Avatar gewählt hat und Pages es liefern kann. Das gilt für die Unterhaltungen in `conversations`, für `lastMessage`, für den Verlauf in `conversation_messages` und für jedes `conversation_event` `message`, `message_updated` und `conversation`, auch als Antwort auf `conversation_create`, `conversation_send`, `conversation_mute` und `voice_finish`. Die Direktunterhaltung findet so in der Liste und im Kopf das Bild des anderen Teilnehmers unter dessen Eintrag in `members`. Ohne Bild, bei einem entfernten Konto oder einem Bild, das sich nicht verkleinern lässt, fehlt das Feld; die App zeigt dann wie bisher Initialen und Farbe. `conversation_participants` trägt keine Bildversion.

`avatarVersion` ist ein Digest der gespeicherten Bildbytes wie die `version` von `avatar_get` und ändert sich mit jedem neuen Bild. Kann Pages die Versionen kurzzeitig nicht lesen, kommt die Antwort ohne das Feld; die Unterhaltung kommt trotzdem an.

**`conversation_avatar_get`** holt ein Bild mit `{ conversationId, userId, version }`. `conversationId` und `userId` sind IDs wie in `members`, `version` ist die zuletzt gelieferte `avatarVersion` (1 bis 64 Zeichen aus Buchstaben, Ziffern, `.`, `_`, `:`, `-`). Pages prüft bei jedem Abruf in dieser Reihenfolge:

1. die Sitzung wie bei jeder Anfrage;
2. den Lesezugriff des angemeldeten Kontos auf die Unterhaltung: ein Nichtmitglied und eine fehlende Unterhaltung erhalten `conversation_error` `not_found`;
3. die Sichtbarkeit der angefragten Person in dieser Unterhaltung: Sie ist aktuelles Mitglied oder Absender einer Nachricht der Unterhaltung, sonst `conversation_error` `forbidden`. Das eigene Konto ist als Mitglied immer sichtbar;
4. Bild und Version: Ohne lieferbares Bild oder bei einer anderen als der aktuellen Version antwortet Pages `conversation_error` `not_found`. Die App liest die Unterhaltung dann neu und erhält die aktuelle `avatarVersion` oder keine.

Die Antwort **`conversation_avatar`** trägt dieselbe `requestId` und `{ conversationId, userId, version, mimeType, data }`: `data` ist das verkleinerte Bild in Base64, höchstens 128 KiB dekodiert, `mimeType` `image/jpeg`, `image/png` oder `image/webp`, wie bei `avatar`. `conversation_error` nennt in `id` die angefragte Unterhaltung. Die App kann ein Bild je `userId` und `version` zwischenspeichern; dieselbe Person hat in allen Unterhaltungen dieselbe Version.

Bestehende Clients ignorieren das unbekannte Feld `avatarVersion` und senden `conversation_avatar_get` nicht; für sie ändert sich nichts. Ein Pages, das `avatarVersion` nicht liefert, beantwortet `conversation_avatar_get` mit `unknown_type`. Die App fragt deshalb nur Bilder an, deren `avatarVersion` sie erhalten hat.

### Sprachnachrichten

Audio geht in Stücken, weil der Frame begrenzt bleibt. `voice_start` kündigt die Nachricht an; Pages prüft Mitgliedschaft, Format (`audio/wav` oder `audio/mpeg`, sonst `unsupported_format`) und Dauer (höchstens die längste Aufnahme von Pages, `speechRecognition.maximumRecordingSeconds`, Standard 5 Minuten, sonst `too_long`). Danach folgen die `voice_chunk` in der Reihenfolge `index` 0, 1, 2 …, `data` Base64 mit höchstens 64 KB Rohdaten je Stück, zusammen höchstens 25 MB (`too_large`). `voice_finish` mit der Zahl der Stücke speichert die Nachricht. Pages prüft dann den Inhalt: Er muss zum angekündigten Format passen (`unsupported_format`), und die Länge aus dem WAV-Kopf darf die Höchstdauer nicht überschreiten (`too_long`); bei MP3 gilt die angekündigte Dauer. Das Audio liegt im Dateispeicher von Pages, nicht in der Datenbank.

Eine Ablehnung kommt einmal je Upload; weitere Stücke dieses Uploads verwirft Pages still, und `voice_finish` wiederholt die Ablehnung. Ein Upload, der eine Minute still bleibt, und jeder Upload einer geschlossenen Verbindung verfällt ohne Rest; `voice_cancel` verwirft ihn sofort. Eine Verbindung hat höchstens 2 Uploads gleichzeitig.

Der Text kommt nach dem Senden als `message_updated`. Ohne Spracherkennungsmodell endet die Erkennung mit `failed`, das Audio bleibt abspielbar. Für Entwicklung und Prüfung schaltet `PAGES_STT_SIMULATION=1` eine Simulation ein (`PAGES_STT_SIMULATION_SCENARIO` `ok`, `provider_failed` oder `slow`); bei `NODE_ENV=production` wird der Schalter ignoriert und das geloggt.

Laden: `GET /pica-mobile/conversations/voice/<messageId>` am selben Host und Port, mit `Authorization: Bearer <Sitzungstoken>` wie bei den Chat-Anhängen. Die Mitgliedschaft wird bei jedem Abruf geprüft: 200 mit dem Audio (`Content-Type` `audio/wav` oder `audio/mpeg`), 404 `{ ok: false, error: "not_found" }` für Nichtmitglieder und fehlende Nachrichten, 401 `accessDenied` ohne gültiges Token, 429 bei mehr als 4 gleichzeitigen Abrufen eines Kontos. Im Web spielt die Chat-Seite dieselbe Datei über `/chat/voice/<messageId>` mit derselben Prüfung ab.

### Grenzen

- `conversation_send` und `voice_chunk` dürfen wie `chat_send` bis 128 KiB groß sein (`PICA_MOBILE_MAXIMUM_CHAT_SEND_BYTES`), jeder andere Frame bleibt bei 16 KiB.
- `voice_chunk` zählt nicht zum allgemeinen Rate-Limit (30 Nachrichten in 10 Sekunden, 24 unerledigte), sondern zu einem eigenen: 160 Stücke in 10 Sekunden und 64 unerledigte (ein weiteres Stück erhält `busy`). Ein Frame, der sich als `voice_chunk` ausgibt, aber keiner ist, wird abgelehnt.
- Frames von Pages an die App haben höchstens 524288 UTF-16-Codeeinheiten.

### Push bei neuen Nachrichten

Eine neue Nachricht löst über die vorhandene FCM-Anbindung (siehe [notifications.v1](#erweiterung-notificationsv1-android-fcm)) einen Push an die registrierten Geräte der anderen Mitglieder aus. Kein Push geht an den Absender, für eine stummgeschaltete Unterhaltung, oder solange eine Verbindung des Kontos die Unterhaltung offen hat. Offen ist sie nach `conversation_history` ohne `beforeId`, `conversation_send` oder `conversation_read`; `conversations_list` und das Schließen der Verbindung schließen sie. Vor jedem Push prüft Pages Sitzung und Konto der Registrierung wie bei den Plan-Pushes; ein gescheiterter Push wird nicht wiederholt, die Nachricht wartet in der Unterhaltung.

- Kanal `pica-conversation-messages`, Tag `conversation:<id>`, sodass ein neuerer Push derselben Unterhaltung den älteren ersetzt.
- Mit `preview: "details"` nennt der Titel die Unterhaltung (Gruppenname oder Absender einer Direktunterhaltung) und der Text den Absender („Nachricht von …“, „Sprachnachricht von …“); mit `hidden` bleiben beide allgemein. Der Nachrichtentext geht nie in einen Push.
- `data`: `pica_v`, `pica_type: "conversation_message"`, `pica_instance`, `pica_account`, `pica_conversation`, `pica_message`, `pica_at`, `tag`. Damit öffnet die App die Unterhaltung.
- Für Entwicklung und Prüfung ohne FCM schaltet `PAGES_PUSH_SIMULATION=1` außerhalb von Produktion einen Push-Dienst ein, der nur ausgibt, was er an FCM übergeben würde (ohne Token); jede Übergabe steht als `pica_mobile.conversation_push.handed_over` im Log.

## Erweiterung notifications.v1 (Android, FCM)

Die Erweiterung benachrichtigt eine angemeldete Android-App über die eigenen Läufe des Kontos und, wenn das Konto es mit [`notifications.team.v1`](#erweiterung-notificationsteamv1) einschaltet, über Läufe in Plänen seiner Teams: wenn ein Folgeschritt wirklich startet, ein Lauf bestätigt abgebrochen wird, fehlschlägt oder erfolgreich endet. Zugestellt wird direkt über Firebase Cloud Messaging (FCM HTTP v1). iOS und APNs gehören nicht dazu, es gibt kein Expo-Push-Relay und keine Hintergrundabfrage oder dauerhaft offene Verbindung als Ersatz für Push. Hülle, Authentifizierung, Heartbeat, Rate-Limit und Fehlerregeln von Version 1 gelten unverändert; Pages sendet über die WebSocket-Verbindung nie von sich aus `notification_*`-Nachrichten, die App fragt nur. Betrieb, Konfiguration, Grenzen der Zustellung und die Übergabe an die Geräteprüfung stehen in [PicaMobileNotifications.md](./PicaMobileNotifications.md).

Die Erweiterung ist mit dem Mobile-Vertrag `notifications.v1` (Stand 31.10.2026, Android-Teil) und den ausführbaren Parsern der App abgeglichen. Grundlage ist der unveränderte Quellenstand aus dem damaligen Übergabe-Anhang (Pica-Mobile `main`, Commit `d72631b4cf3fb1a76a0389e7fbf301e61d5ac551`); das Repository selbst lag auf dem Host der Umsetzung nicht vor. Der Abgleich, die behobenen Abweichungen und die Widersprüche im Mobile-Vertrag stehen in [Abgleich mit dem Mobile-Vertrag](#abgleich-mit-dem-mobile-vertrag). Dieser Abgleich ist eine statische Gegenprüfung; eine Prüfung mit der laufenden App ist nicht erfolgt.

### Capabilities

| Capability                | Bedeutung                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `notifications.v1`        | Pages beantwortet `notification_register`, `notification_unregister` und `notification_event_get`. Pages nennt sie, sobald der Vertrag umgesetzt ist, auch ohne FCM.                                                     |
| `notifications.push.fcm`  | Pages hat einen verwendbaren FCM-Sender: eine gültige Schlüsseldatei des Dienstkontos ist konfiguriert und lesbar. Ohne sie nimmt Pages keine Registrierung an.                                                          |
| `notifications.push.apns` | wird nie genannt.                                                                                                                                                                                                        |
| `notifications.team.v1`   | Pages beantwortet `notification_settings_get` und `notification_settings_set` und kennt Team-Benachrichtigungen; siehe [notifications.team.v1](#erweiterung-notificationsteamv1). Immer zusammen mit `notifications.v1`. |

Ein Pages ohne `notifications.v1` beantwortet die drei Nachrichten mit `unknown_type`. Ein Pages mit `notifications.v1`, aber ohne `notifications.push.fcm`, beantwortet `notification_register` mit `server_unavailable` und speichert nichts; die App behandelt das nicht als erfolgreiche Registrierung.

### notification_register und notification_registered

**`notification_register`** (Client → Pages) ist nur nach erfolgreichem `auth` zulässig. Der Empfänger ist ausschließlich das Konto der authentifizierten Sitzung; die Nachricht nimmt weder Konto-, Plan- noch Lauf-Empfänger entgegen.

```json
{
  "version": 1,
  "type": "notification_register",
  "requestId": "n1",
  "payload": {
    "deviceId": "pica-9f2c41b7e0d84c11",
    "platform": "android",
    "provider": "fcm",
    "token": "<nativer FCM-Token>",
    "locale": "de",
    "preview": "hidden"
  }
}
```

| Feld       | Regel                                                                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deviceId` | 16 bis 64 Zeichen aus `A–Z`, `a–z`, `0–9`, `_`, `-`.                                                                                                            |
| `platform` | nur `"android"`; jeder andere Wert ist `invalid_message`.                                                                                                       |
| `provider` | nur `"fcm"`; jeder andere Wert ist `invalid_message`.                                                                                                           |
| `token`    | vertraulicher nativer FCM-Token, 1 bis 4096 Zeichen ohne Leerraum.                                                                                              |
| `locale`   | `"de"` oder `"en"`; fehlt es oder ist es etwas anderes, gilt `"de"`.                                                                                            |
| `preview`  | `"hidden"` (Standard, auch wenn das Feld fehlt) oder `"details"`; jeder andere Wert ist `invalid_message`. Siehe [Datenschutz](#push-nutzlast-und-datenschutz). |

**`notification_registered`** (Pages → Client) antwortet mit derselben `requestId`:

```json
{
  "version": 1,
  "type": "notification_registered",
  "requestId": "n1",
  "payload": {
    "deviceId": "pica-9f2c41b7e0d84c11",
    "instanceId": "k3Qm0x5JrT8w2LzVb9aYcA",
    "accountId": "…",
    "registeredAt": "2026-11-01T10:00:00.000Z",
    "replayTtlSeconds": 900
  }
}
```

`instanceId` kennzeichnet diese Pages-Instanz (`^[\w.:-]{1,128}$`); er steht in der Datenbank und bleibt über Neustarts und den Umzug der Instanz gleich. `accountId` ist immer `connected.payload.user.id`. `registeredAt` ist ein ISO-8601-Zeitpunkt in UTC. `replayTtlSeconds` (60 bis 3600, Standard 900) sagt, wie lange nach einem Ereignis Pages es noch zustellt.

Regeln der Registrierung:

- **Idempotent.** Dieselbe Bindung erneut zu registrieren erneuert sie und behält `registeredAt`. Das gilt für dasselbe Konto auf demselben `deviceId`, auch bei neuem Token (Rotation, der alte Token wird ersetzt) oder neuer Sitzung.
- **Ein Konto, eine Sitzung, ein Gerät.** Registriert ein anderes Konto dasselbe `deviceId`, beginnt dessen Bindung jetzt und die alte endet sofort. Taucht derselbe Token unter einem anderen `deviceId` auf, ersetzt die neue Bindung die alte. Mehrere Geräte eines Kontos bleiben getrennt.
- **Höchstens 10 Registrierungen je Konto.** Bei Überschreitung entfällt die Registrierung, die am längsten nicht erneuert wurde.
- **Keine Ereignisse vor der Registrierung.** Die erste Registrierung beginnt mit der Antwort; nichts, was davor geschah, wird nachgereicht. Bis Pages die Antwort aus der Hand gegeben hat, stellt es nichts zu, und was zwischen dem Speichern der Registrierung und dieser Antwort geschieht, holt es nicht nach. Geht die Antwort verloren, bleibt die Registrierung inaktiv, bis die App sie erneuert; die App registriert nach jedem Verbindungsaufbau erneut.
- **Der Token wird verschlüsselt gespeichert**, mit dem Instanzschlüssel, den Pages auch für seine anderen Verbindungsgeheimnisse nutzt, und an das Gerät gebunden. Er steht weder im Klartext in der Datenbank noch im Protokoll noch in einer Adresse.
- **Die Registrierung hängt an der Sitzung.** Wird die Sitzung widerrufen oder läuft sie ab, wird das Konto deaktiviert oder muss es sein Passwort ändern, stellt Pages nichts mehr zu und entfernt die Registrierung. Pages prüft das unmittelbar vor jedem Zustellversuch und räumt außerdem etwa alle fünf Minuten auf.

### notification_unregister und notification_unregistered

```json
{
  "version": 1,
  "type": "notification_unregister",
  "requestId": "n2",
  "payload": { "deviceId": "pica-9f2c41b7e0d84c11" }
}
```

**`notification_unregistered`** antwortet mit `{ "deviceId": "…" }` und derselben `requestId`. Die Antwort ist für ein bekanntes, ein unbekanntes und ein fremdes `deviceId` gleich; nur eine Registrierung des eigenen Kontos wird entfernt, fremde Daten werden nie berührt. Nach der Entfernung erzeugt Pages keinen neuen Versand mehr. Eine Nachricht, die Pages schon an Google übergeben hat, lässt sich nicht zurückrufen.

Das lokale Abmelden der App ist im Protokoll Version 1 kein bestätigter Server-Logout: Schlägt `notification_unregister` fehl, bleibt die Registrierung bestehen, bis die Sitzung endet oder das Gerät sie erneuert. Die App darf das nicht als sofortige Abmeldung auf dem Server darstellen.

### notification_event_get und notification_event

Eine Push-Nachricht trägt nur die Kennung des Ereignisses. Die App holt die Fakten mit `notification_event_get`:

```json
{
  "version": 1,
  "type": "notification_event_get",
  "requestId": "n3",
  "payload": { "eventId": "Zk3x8Qm0w5JrT2LzVb9aYc" }
}
```

**`notification_event`** antwortet mit derselben `requestId` und wiederholt `eventId`. `access` ist `ok`, `forbidden` oder `gone`; bei den beiden letzten steht nichts weiter im Payload, weder Namen noch Details:

```json
{
  "version": 1,
  "type": "notification_event",
  "requestId": "n3",
  "payload": {
    "eventId": "Zk3x8Qm0w5JrT2LzVb9aYc",
    "access": "ok",
    "event": {
      "type": "step_started",
      "occurredAt": "2026-11-01T10:15:30.123Z",
      "seq": 3,
      "plan": { "id": "…", "name": "Release-Ablauf" },
      "run": { "id": "…", "status": "running" },
      "steps": [
        {
          "instanceId": "…",
          "number": 4,
          "name": "Prüfer A",
          "attempt": 1,
          "iteration": null
        }
      ],
      "stepCount": 1
    }
  }
}
```

| Feld                | Bedeutung                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`              | `step_started`, `run_cancelled`, `run_failed` oder `run_succeeded`.                                                                                                                                                                                                                                                                                    |
| `occurredAt`, `seq` | Zeitpunkt des Übergangs und eine je Lauf streng steigende Nummer ab 1. Pages vergibt sie dauerhaft, auch nach dem Fortsetzen eines Laufs und nach einem Neustart von Pages wird keine Nummer wiederverwendet.                                                                                                                                          |
| `plan`              | `id` und der **aktuelle** Name des Plans (nicht leer, höchstens 500 UTF-16-Codeeinheiten).                                                                                                                                                                                                                                                             |
| `run`               | `id` und der **aktuelle** Zustand im Wortlaut des Runners: `running`, `pausing`, `paused`, `stopping`, `succeeded`, `failed` oder `cancelled`. Pages kennt keinen Zustand `blocked` und nennt nie `completed`.                                                                                                                                         |
| `steps`             | nur bei `step_started`, 1 bis 20 Einträge: `instanceId` (kennzeichnet die Schrittinstanz im Lauf, ohne Leerraum, höchstens 200 Zeichen), `number` (Nummer des Knotens im Ablauf, Start ist 1; `null` ohne Nummer), `name` (höchstens 500 UTF-16-Codeeinheiten oder `null`), `attempt` (ab 1), `iteration` (ab 1 oder `null` außerhalb einer Schleife). |
| `stepCount`         | nur bei `step_started`: alle Schritte des Übergangs, mindestens die Länge von `steps`, höchstens 1000.                                                                                                                                                                                                                                                 |
| `scope`             | nur bei einem Ereignis, das das Konto als Mitglied des Plan-Teams bekommt: `"team"`. Bei eigenen Läufen fehlt das Feld, die Antwort bleibt also für ältere Apps unverändert.                                                                                                                                                                           |
| `reason`            | nur bei `run_failed`: ein Fehlercode von Pages (zum Beispiel `plan_step_failed`) oder `null`. Kein Freitext.                                                                                                                                                                                                                                           |
| `detailUrl`         | Feld des Payloads neben `event` (nicht darin); fehlt immer, siehe [Abgleich](#abgleich-mit-dem-mobile-vertrag).                                                                                                                                                                                                                                        |

`forbidden` bedeutet: das Ereignis ist das des Kontos, aber das Konto darf den Plan oder den Lauf nicht mehr lesen, gehört bei einem Team-Ereignis nicht mehr zum Team des Plans oder hat Team-Benachrichtigungen ausgeschaltet. `gone` bedeutet: es gibt dieses Ereignis nicht (mehr) für das Konto, weil es nie existierte, abgelaufen ist, dem Konto nicht gehört oder der Lauf nicht mehr existiert. Beides fragt Pages beim Eintreffen der Anfrage frisch ab; ein früherer Zugriff gilt nichts. Der Abruf liest nur.

### Wann ein Ereignis entsteht

Quelle sind bestätigte Übergänge des gespeicherten Laufs, nicht die Oberfläche, nicht Modelltext und keine Abfragen:

- **`step_started`**: ein Schritt wechselt tatsächlich von wartend auf laufend. Das gilt nicht für den ersten Schritt eines Laufs (jeden Schritt, in den nur Start führt), nicht für Start und Ende, nicht für einen erneuten Versuch desselben Schritts, nicht für übersprungene Knoten und nicht für den Abschluss eines einzelnen Schritts. Schritte, die in einem Übergang parallel starten, bilden ein Ereignis mit allen Schrittinstanzen; Pages sammelt dafür Starts desselben Laufs bis zu 1 Sekunde, Starts, die weiter auseinanderliegen, gelten als getrennte Übergänge. Eine Schleife meldet ihren Start als Schritt und jede weitere Iteration (ab der zweiten) einmal als neues Ereignis mit `iteration`, beim ersten Schrittstart darin, nicht für jedes Mitglied. Die Mitglieder einer Gruppe sind Schritte; die Zusammenfassungszeile der Gruppe meldet Pages nicht. Jede Schrittinstanz meldet Pages höchstens einmal, auch wenn ein Lauf pausiert und fortgesetzt wird oder Pages neu startet; ein Start, der lief, ohne dass ein Gerät registriert war, wurde nie gemeldet und wird nach einem Fortsetzen erstmals gemeldet.
- **`run_cancelled`**: erst wenn der Lauf bestätigt `cancelled` ist, nicht bei der Stoppanforderung und nicht bei `stopping`.
- **`run_failed`**: wenn der Lauf tatsächlich in `failed` übergeht, nicht bei einem technischen Zwischenversuch, einem Fehler eines Schritts, den der Lauf übersteht, oder einer Pause. Läufe, die Pages selbst unterbricht, weil es endet oder neu startet (Fehlercode `plan_interrupted`), meldet Pages nicht; sie sind danach als unterbrochen fortsetzbar.
- **`run_succeeded`**: erst bei tatsächlichem `succeeded`.

Eine Fortsetzung kann danach neue echte Übergänge erzeugen. Pausieren und Fortsetzen selbst erzeugen nichts.

### Empfänger und Rechte

Empfänger sind:

- **das Konto, das den Lauf gestartet hat**, unabhängig davon, wem der Plan gehört, sofern es den Plan und den Lauf jetzt lesen darf (dieselben Prüfungen wie beim Öffnen des Laufs auf der Planseite);
- **jedes Mitglied und jede Leitung der Abteilung, der der Plan zugeordnet ist** (das Team des Plans), wenn das Konto Team-Benachrichtigungen eingeschaltet hat, ein aktiv registriertes Gerät besitzt, den Plan jetzt lesen darf und selbst jedes Modell, jeden Arbeitsbereich, jedes Ticket, jede Seite und jede Datei lesen darf, die der Lauf benutzt hat. Die Teamzugehörigkeit ersetzt keines dieser Rechte. Ein Plan ohne Team-Abteilung hat keine Team-Empfänger; der Planeigentümer bekommt fremde Läufe nur als Teammitglied.

Läufe in Plänen, zu denen das Konto weder als Starter noch als Teammitglied gehört, kommen nie vor. Hat ein Konto mehrere Gründe (zum Beispiel Starter und Teammitglied), bekommt es je Ereignis genau ein Ereignis und je Gerät höchstens eine Zustellung. Team-Ereignisse entstehen nur für Übergänge nach dem Einschalten; Einschalten spielt nichts nach. Pages prüft Starter- oder Teambeziehung, Einstellung und Rechte beim Anlegen des Ereignisses, unmittelbar vor jedem Zustellversuch und bei jedem `notification_event_get`. Vor jedem Zustellversuch prüft es außerdem, dass die Registrierung, ihre Sitzung und das Konto noch gelten. Wird ein Recht entzogen, verwirft Pages die noch nicht gesendeten Nachrichten und liefert keine Namen mehr. Solange kein Gerät registriert ist, legt Pages gar keine Ereignisse an.

### Push-Nutzlast und Datenschutz

Pages sendet an FCM HTTP v1 eine Nachricht mit `notification.title`, `notification.body` und `data`. Die Nutzlast bleibt unter 4096 Bytes.

`data` enthält nur Textwerte:

| Schlüssel       | Inhalt                                                             |
| --------------- | ------------------------------------------------------------------ |
| `pica_v`        | `"1"`                                                              |
| `pica_event`    | `eventId`                                                          |
| `pica_instance` | `instanceId` der Pages-Instanz                                     |
| `pica_account`  | Konto-ID                                                           |
| `pica_type`     | `step_started`, `run_cancelled`, `run_failed` oder `run_succeeded` |
| `pica_plan`     | Plan-ID                                                            |
| `pica_run`      | Lauf-ID                                                            |
| `pica_seq`      | `seq` als Dezimalzahl ohne führende Null, höchstens 15 Stellen     |
| `pica_at`       | `occurredAt`, ISO-8601 mit Zeitzone                                |
| `tag`           | gleich `android.notification.tag`                                  |

`android` setzt `priority` auf `HIGH`, `ttl` auf die **Restlaufzeit** (nicht mehr als `replayTtlSeconds` nach dem Ereignis), `notification.visibility` auf `PRIVATE`, `notification.channel_id` auf `pica-plan-steps` (Schrittstart) oder `pica-plan-results` (Laufende) und `notification.tag` auf `run:<runId>:step` für Fortschritt oder die `eventId` für ein Laufende. Daher ersetzt eine neuere Fortschrittsmeldung eine ältere desselben Laufs, aber nie eine Meldung zum Laufende; zwei Laufenden ersetzen sich nie. Pages setzt weder `collapse_key` noch Symbol, Farbe, `click_action`, Bild oder Ton; die App bringt Manifest und Kanäle mit.

- **`preview: "hidden"`** (Standard): ein lokalisierter, allgemeiner Titel und der Hinweis, zum Anzeigen der Details zu entsperren. Keine Namen. Der Wortlaut ist der des Mobile-Vertrags: „Agent-Plan: nächster Schritt“, „Agent-Plan abgebrochen“, „Agent-Plan fehlgeschlagen“, „Agent-Plan erfolgreich abgeschlossen“ (`en`: „Agent plan: next step“, „Agent plan cancelled“, „Agent plan failed“, „Agent plan completed successfully“) mit dem Text „Zum Anzeigen der Details entsperren.“ (`en`: „Unlock to view details.“).
- **`preview: "details"`**: nur wenn die App es ausdrücklich so registriert hat **und** Pages Besitz und Lauf-Rechte unmittelbar vorher erneut bestätigt hat, nennt die Meldung Namen. Der Titel bleibt allgemein („Nächster Schritt“, „Plan abgebrochen“, „Plan fehlgeschlagen“, „Plan erfolgreich abgeschlossen“; `en`: „Next step“, „Plan cancelled“, „Plan failed“, „Plan completed successfully“), der Text lautet `<Planname> · Schritt <n>: <Schrittname>`, bei mehreren Schritten `<Planname> · <k> Schritte gestartet` (`en`: `<k> steps started`), bei `run_failed` `<Planname> · <Fehlercode>`, sonst `<Planname>`. Jeder Name ist auf 80 Zeichen gekürzt. Wäre die Nachricht dadurch zu groß, sendet Pages die allgemeine Form.
- **Nie** in einer Push-Nachricht: Prompts, Antworten, Rohprotokolle, Arbeitsverzeichnisse, Sitzungs- oder Providerzugänge.

Was Pages einmal an den Push-Dienst übergeben hat, liegt dort und auf dem Gerät außerhalb seiner Kontrolle: ein anschließender Besitz- oder Sitzungswechsel, ein entzogenes Recht oder eine Entfernung der Registrierung nehmen die schon übergebene Meldung nicht zurück. Die App sollte beim Antippen `notification_event_get` abrufen und nur zeigen, was `access: "ok"` liefert.

### Zustellung

- **Rest-TTL.** Pages stellt nur zu, solange die Gültigkeit des Ereignisses (`replayTtlSeconds`) nicht abgelaufen ist, und übergibt FCM die verbleibende Zeit. Ereignisse, die vor `registeredAt` entstanden, oder verfallene werden nicht gesendet.
- **Wiederholung.** Vorübergehende Fehler von FCM (Quota, Nichterreichbarkeit, Zeitüberschreitung) versucht Pages höchstens sechsmal (der erste Versuch und fünf Wiederholungen) mit wachsendem Abstand (etwa 5 s, 15 s, 45 s, 2 min, 5 min) und bricht bei Ablauf der Gültigkeit ab. Es gibt keine Endlosschleife.
- **Ungültiger Token.** Nur wenn FCM den Token selbst als ungültig meldet (`UNREGISTERED` oder `INVALID_ARGUMENT` mit Feldverstoß auf dem Token), entfernt Pages genau diese Registrierung. Ein `INVALID_ARGUMENT`, der die Nutzlast meint, und eine falsche Projektkonfiguration lassen Registrierungen unberührt.
- **Drosselung.** Ein Lauf sendet an ein Gerät höchstens eine Schrittmeldung je 10 Sekunden; mehrere wartende werden durch die neueste ersetzt. Eine Meldung zum Laufende wird nie gedrosselt, ersetzt oder verworfen; sie verwirft nur noch wartende Schrittmeldungen desselben Laufs.
- **Kein Einfluss auf Läufe.** Ein Ausfall, eine Zeitüberschreitung oder eine fehlende Konfiguration von FCM ändert nie einen Lauf, startet keinen Job und hält keine Ausführung auf.
- **Keine Garantie der Anzeige.** „An FCM übergeben“ heißt nicht „auf dem Gerät angezeigt“. Eine unklare Versandbestätigung kann zu einer zweiten Versendung führen; weil Wiederholungen dieselbe `tag` tragen, ersetzt Android die erste Anzeige durch die zweite, garantiert aber kein genau einmaliges Erscheinen. Die Anzeige kann sich verspäten oder ausbleiben (Energiesparmodus, App-Einstellungen, Google-Dienste).
- **Aufbewahrung.** Pages hält Ereignisse 7 Tage und höchstens 100 je Konto; danach antwortet `notification_event_get` mit `gone`. Es entsteht keine Ereignisflut beim Einschalten.

### Abgleich mit dem Mobile-Vertrag

**Quellen.** Verglichen wurden `docs/notifications-contract.md`, `src/services/notificationProtocol.ts`, `src/services/notifications.ts` und `src/services/pagesClient.ts` aus dem unveränderten Textabzug im damaligen Übergabe-Anhang (Pica-Mobile `main`, Commit `d72631b4cf3fb1a76a0389e7fbf301e61d5ac551`, Arbeitsbaum sauber, Stand 1.11.2026). Die SHA-256-Summen der aus dem Anhang gelösten Dateien stimmen mit der übergebenen Summenliste überein: `docs/notifications-contract.md` `939daea4f702585978ecc113e017f3c624b05d5b5666b3241a3317f119eb68b4`, `src/services/notificationProtocol.ts` `f746f041c45885c70818ea76cf6f13c0e6049e6449f5be2def9fe279d81d0803`, `src/services/notifications.ts` `7b40bcce5c1b055f53af1f2d3029be7815408a80870bfddb9d633b42aa76e72e`, `src/services/pagesClient.ts` `81ce7abaf49d347eb9136028e4875dc1e3961c9287d969a2095a583d7cb7aba9`. Das Repository `/home/igor/Repo/Pica-Mobile` selbst war auf dem Host nicht vorhanden und wurde nicht gelesen. Wer einen neueren Stand von `main` hat, vergleicht diese Summen, bevor er sich auf diese Tabelle verlässt.

**Nicht verglichen.** `src/services/protocol.ts` (Hüllen- und `connected`-Parser, `isDataMessage`), `dashboardProtocol.ts` und `src/features/notifications/notificationController.ts` lagen nicht im Abzug. Die Hülle und `connected` sind der bestätigte Vertrag von Version 1 und wurden nicht verändert; ob der `connected`-Parser die Capability-Namen genau so liest, ist nicht gegengeprüft.

**Methode.** Die ausführbaren Parser des Clients (`parseRegistered`, `parseUnregistered`, `parseEventDetail`, `parsePushData`) wurden unverändert gegen die echten Ausgaben von Pages gehalten: die Encoder der drei Antworten, den Ereignisleser mit einer nachgebildeten Speicherung und Rechteprüfung sowie den Aufbau der Push-Nachricht. Das ist eine **Simulation** ohne Netz, Datenbank, FCM und Gerät. Sie belegt die Formverträglichkeit mit dem Parser, nicht die Zustellung.

**Abweichungen, die der Abgleich gefunden und in Pages behoben hat.**

| Befund                                                                          | Folge für die App                                                                                                               | Korrektur in Pages                                                                                                                                                                              |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Namen wurden nach Unicode-Zeichen gekürzt                                       | Der Parser zählt UTF-16-Codeeinheiten (`length`); 400 Emoji sind 800 Einheiten und verletzten die Grenze von 500                | Kürzung nach UTF-16-Codeeinheiten, ohne ein Ersatzpaar zu zerschneiden (Plan-, Schrittname, Grund)                                                                                              |
| `steps[].instanceId` konnte Leerraum enthalten oder länger als 200 Zeichen sein | Der Parser verwirft die ganze Antwort als `protocol`; betroffen sind Knotenkennungen mit Leerraum und lange Schleifenmitglieder | Genügt die Kennung nicht (`^\S{1,200}$`), sendet Pages `si-` und 32 Hexzeichen eines SHA-256 der Kennung; gleiche Kennung, gleicher Wert                                                        |
| Antwort ohne Größengrenze                                                       | Der Vertrag verlangt höchstens 16384 UTF-16-Codeeinheiten; die App beendet bei mehr die Verbindung                              | `notification_event` bleibt darunter: zuerst entfallen Schritte vom Ende (`stepCount` behält die Gesamtzahl), dann kürzen die Namen auf 80 Zeichen; passt es dann nicht, antwortet Pages `gone` |
| `detailUrl` stand im Typ innerhalb von `event`                                  | Der Parser liest `payload.detailUrl`; ein dort eingebauter Link wäre nie gelesen worden                                         | Typ und Beschreibung: `detailUrl` steht im Payload neben `event`. Pages sendet weiterhin keinen                                                                                                 |
| Sichtbare Texte wichen vom Vertrag ab                                           | Der Vertrag nennt die Titel und den Text verbindlich als [Server-Pflicht]                                                       | Titel, Text und `details`-Format wie im Vertrag (siehe [Push-Nutzlast](#push-nutzlast-und-datenschutz))                                                                                         |

**Widersprüche im Mobile-Vertrag selbst und ihre Auflösung.**

| Widerspruch                                                                                                                                                                                                                                                                                          | Auflösung                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runnerStates` im Parser und die Tabelle `event.run` im Vertrag nennen `blocked`; die Ereignissemantik sagt, `blocked` erzeuge keine Ereignisse und sei kein Laufstatus (`dashboard.v1` kennt `completed` nur als Projektion von `succeeded`), und „Fortsetzen“ spricht von einem „blockierten“ Lauf | Pages hat keinen Laufzustand `blocked` und führt keinen ein. Pages sendet `run.status` nur aus den sieben Zuständen `running`, `pausing`, `paused`, `stopping`, `succeeded`, `failed`, `cancelled`. Dass der Parser `blocked` zusätzlich annimmt, ist eine Obermenge und schadet nicht; die Probe bestätigte alle sieben. Ein fortsetzbarer Lauf ist in Pages ein fehlgeschlagener oder unterbrochener. Der Client kann `blocked` bei Gelegenheit streichen, muss es aber nicht |
| Der Vertrag nennt `reason` „bereinigten Klartext“; Pages hat keinen bereinigten Freitext, der garantiert ohne Prompts, Antworten oder Pfade ist                                                                                                                                                      | Pages sendet den Fehlercode des ersten fehlgeschlagenen Schritts (`^[a-z][a-z0-9_.:-]{0,99}$`, zum Beispiel `plan_step_failed`) oder `null`. Das ist kurzer Klartext im Rahmen des Parsers (höchstens 200 Zeichen) und enthält nie Modell- oder Logtext. In der Meldung mit `details` erscheint der Code                                                                                                                                                                        |
| Der Vertrag nennt Schleifen „jeden echten neuen Durchlauf“ ein Ereignis; die Beschreibung des Starts einer Schleife lässt offen, ob der erste Durchlauf eins ist                                                                                                                                     | Der Start der Schleife meldet Pages als Schritt, jede weitere Iteration ab der zweiten einmal mit `iteration`                                                                                                                                                                                                                                                                                                                                                                   |

**Entscheidungen, wo der Vertrag Spielraum lässt.** Diese Punkte muss der Client bestätigen:

| Punkt                                      | Entscheidung von Pages                                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| iOS und APNs                               | nicht unterstützt; `platform: "ios"` und jeder andere Provider sind `invalid_message`, `notifications.push.apns` wird nie genannt                    |
| Registrierung ohne FCM-Sender              | `server_unavailable`; `notifications.v1` bleibt genannt, `notifications.push.fcm` fehlt (ein Client, der die Capability prüft, sendet dann nichts)   |
| Unbekanntes `preview`                      | `invalid_message`, kein stilles `hidden`; fehlt es, gilt `hidden`                                                                                    |
| Unbekanntes `locale`                       | `de`                                                                                                                                                 |
| `detailUrl`                                | wird nie gesendet: die Weboberfläche von Pages hat keine Adresse, die einen einzelnen Lauf ohne Query-Teil öffnet, und eine erfundene Route entfällt |
| Fremde, unbekannte, abgelaufene Ereignisse | `gone`; `forbidden` nur für ein eigenes Ereignis, dessen Rechte entfallen sind                                                                       |
| `run.status`                               | aktueller Runner-Zustand (`running`, `pausing`, `paused`, `stopping`, `succeeded`, `failed`, `cancelled`), nie `blocked`, nie `completed`            |
| `reason`                                   | Fehlercode von Pages statt Freitext, höchstens 200 Zeichen, sonst `null`                                                                             |
| `steps[].instanceId`                       | Kennung des Knotens im Lauf; für ein Schleifenmitglied `<Schleife>:<Knoten>:<Iteration>`; sonst, wenn unzulässig, der Digest (siehe oben)            |
| `steps[].number`                           | Nummer des Knotens im Ablauf (Start ist 1); `null` für Schleifenmitglieder                                                                           |
| `steps[].attempt`                          | Versuch des Schritts beim Start, ab 1                                                                                                                |
| Englische Titel im Modus `details`         | der Vertrag nennt nur deutsche: „Next step“, „Plan cancelled“, „Plan failed“, „Plan completed successfully“ sind die Wahl von Pages                  |
| Erster Schritt eines Laufs                 | meldet Pages nicht; eine Schleife meldet ihren Start als Schritt, jede Iteration ab der zweiten als eigenes Ereignis                                 |
| Schrittbündelung                           | 1 Sekunde; Drosselung höchstens eine Schrittmeldung je Lauf und Gerät in 10 Sekunden                                                                 |
| Unterbrechung durch Pages                  | wird nicht gemeldet (Fehlercode `plan_interrupted`)                                                                                                  |
| Starts weiter als 1 Sekunde auseinander    | getrennte Ereignisse                                                                                                                                 |
| Aufbewahrung der Ereignisse                | 7 Tage, höchstens 100 je Konto                                                                                                                       |
| Kennungen von Konto, Plan und Lauf         | Pages vergibt UUIDs; die App verlangt Text ohne Leerraum bis 200 Zeichen. Pages prüft das für Konto-, Plan- und Lauf-Kennungen nicht eigens          |

**Feld für Feld bestätigt (kein Befund).** Die Nachrichtentypen und ihre Antworttypen (`notification_register` → `notification_registered` und so weiter), die Hülle `{version, type, requestId, payload}` und die gleiche `requestId`; die Felder und Prüfmuster von `deviceId`, `platform`, `provider`, `token` (≤ 4096), `locale`, `preview`; die Antwort `notification_registered` (`deviceId` wiederholt, `instanceId`, `accountId`, `registeredAt` als ISO-8601 mit Zeitzone, `replayTtlSeconds` 60–3600); `notification_unregistered` mit der wiederholten `deviceId`; die Antwort `notification_event` mit wiederholter `eventId`, `access` `ok`, `forbidden`, `gone` (bei den beiden letzten nur `eventId` und `access`); Ereignistypen, `occurredAt`, `seq` ab 1, `plan.name` nicht leer und höchstens 500, `steps` (1–20 bei `step_started`, bei terminalen Ereignissen ohne `steps` und `stepCount`), `stepCount` zwischen Länge von `steps` und 1000, `reason` nur bei `run_failed`; die Push-Daten `pica_v`, `pica_event`, `pica_instance`, `pica_account`, `pica_type`, `pica_plan`, `pica_run`, `pica_seq`, `pica_at` und `tag` (genau diese zehn Schlüssel), `tag` und Kanal je Ereignisart; die Capability-Namen `notifications.v1` und `notifications.push.fcm`; keine Nachricht von Pages ohne Anfrage.

## Erweiterung notifications.team.v1

Die Erweiterung speichert Benachrichtigungsarten je Konto. Sie ergänzt `notifications.v1` und ändert keine bestehende Push-Nutzlast. Eine ältere App, die nur `teamRuns` sendet, bleibt gültig. Pages nennt `notifications.team.v1` immer zusammen mit `notifications.v1`; ein Pages ohne die Capability beantwortet die beiden Nachrichten mit `unknown_type`.

**`notification_settings_get`** (Client → Pages, nur nach `auth`) hat den Payload `{}`; unbekannte Felder werden ignoriert. **`notification_settings_set`** ändert die genannten Einstellungen; fehlende bleiben, wie sie sind:

```json
{
  "version": 1,
  "type": "notification_settings_set",
  "requestId": "s1",
  "payload": { "teamRuns": true }
}
```

Optionale Felder von `notification_settings_set` sind `teamRuns`, `receiveNotifications`, `chats`, `pica`, `planInterruptions`, `planCompletions` und `planAllStatuses`. Jedes vorhandene Feld muss `true` oder `false` sein, sonst `invalid_message`; fehlende Felder bleiben gespeichert. Die App zeigt den Hauptschalter `receiveNotifications` nur an; er wird in der Pages-Karte bedient. Ein Konto- oder Gerätefeld nimmt die Nachricht nicht an: es gilt immer das Konto der authentifizierten Sitzung, fremde Konten lassen sich nicht einstellen. Beide Anfragen beantwortet Pages mit **`notification_settings`** und derselben `requestId`:

```json
{
  "version": 1,
  "type": "notification_settings",
  "requestId": "s1",
  "payload": {
    "accountId": "…",
    "teamRuns": { "isAvailable": true, "isEnabled": true },
    "receiveNotifications": true,
    "chats": true,
    "pica": true,
    "planInterruptions": true,
    "planCompletions": true,
    "planAllStatuses": false
  }
}
```

| Feld                   | Bedeutung                                                                                                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accountId`            | immer `connected.payload.user.id`.                                                                                                                                                     |
| `teamRuns.isAvailable` | `false`, solange Pages keinen verwendbaren FCM-Sender hat. Dann ist auch `isEnabled` `false`, gleich was das Konto gespeichert hat: Nicht Lieferbares erscheint nie als eingeschaltet. |
| `teamRuns.isEnabled`   | ob Pages dem Konto Team-Läufe meldet.                                                                                                                                                  |

Die sechs neuen Felder sind optional im Protokoll, damit ältere Server und Apps weiter zusammenarbeiten. Für bestehende und neue Konten sind Hauptschalter, Chats, Pica, Abbrüche und Blockaden sowie Fertigstellung an; `planAllStatuses` ist aus. Der Hauptschalter betrifft nur Chats, Pica und Agent-Pläne, nicht E-Mail, Desktop, Erwähnungen, Aufgaben, Fälligkeiten, Kalender oder Automationen. `planAllStatuses` umfasst auch Schrittstarts und überstimmt bei der Zustellung die beiden einzeln gespeicherten Plan-Häkchen, ohne sie zu verändern. `teamRuns` bestimmt nur, ob auch Läufe anderer Teammitglieder berücksichtigt werden; die drei Plan-Häkchen bestimmen für eigene und fremde Läufe dieselben Ereignisarten. Eine Chat-Nachricht gilt als Pica-Nachricht, wenn ihr Autor ein Agent mit dem Namen „Pica“ ist (`isPicaAuthor`, ohne Groß- und Kleinschreibung); für sie entscheidet `pica`, für alle anderen Nachrichten `chats`, im Push ebenso wie im Browser-Toast.

Regeln:

- **Standard aus.** Für bestehende und neue Konten und Registrierungen ist `teamRuns` aus.
- **Je Konto und Pages-Instanz.** Die Einstellung gehört dem Konto auf dieser Pages-Instanz, nicht dem Gerät oder der Sitzung. Sie bleibt bei erneuter Registrierung, neuer Sitzung und Neustart erhalten und gilt für alle Geräte des Kontos.
- **Einschalten ohne FCM** beantwortet Pages mit `server_unavailable` und speichert nichts. Ausschalten geht immer.
- **Kein Nachholen.** Erneutes Einschalten wirkt ab diesem Moment; frühere Läufe und Ereignisse werden weder erzeugt noch zugestellt. Ausschalten verwirft wartende Team-Zustellungen und macht Team-Ereignisse beim Abruf `forbidden`.
- **Sitzung.** Endet die Sitzung oder gilt das Konto nicht mehr, beendet Pages die Sitzung wie bei den anderen Anfragen.

## Erweiterung usage.v1

Pages nennt `usage.v1` in `connected.payload.server.capabilities`, solange
der Kontingentdienst verfügbar ist. Die Erweiterung ergänzt den WebSocket um
die Kontingentkarten der Agents-Seite. Ohne die Fähigkeit beantwortet Pages
beide Anfragen mit `unknown_type`. Nach erfolgreichem `auth` akzeptiert Pages
die unten angegebenen Payloads. Unbekannte oder ungültige Payload-Felder
ergeben `invalid_message`. Vor der Anmeldung gilt `authentication_required`,
sofern die Verbindung die Erweiterung anbietet.

### Anfragen und Antwort

```json
{ "version": 1, "type": "usage_get", "requestId": "u1", "payload": {} }
{ "version": 1, "type": "usage_refresh", "requestId": "u2",
  "payload": { "connectionId": "connection-a" } }
```

Beide Anfragen erhalten `usage` mit der jeweiligen `requestId` und dem
Payload `{ readAt, accounts }`. `readAt` ist die ISO-Zeit des Servers für
die Berechnung der Antwort. `usage_get` liest gespeicherte Werte ohne
Anbieterabfrage. Zuerst kommen die Karten in der gespeicherten Reihenfolge
des Kontos. Weitere Karten folgen nach Verbindungsname.

`usage_refresh` fragt die angegebene Verbindung ab. Die Antwort enthält
zusätzlich `connectionId` und höchstens ihre eine Karte. `accounts: []`
bedeutet, dass die Karte unbekannt oder für das Konto nicht mehr verfügbar
ist. Parallele Aufrufe verschiedener Sockets für dieselbe Verbindung teilen
sich die laufende Abfrage. Eine Pages-Instanz fragt im Mobile-Pfad höchstens
vier verschiedene Verbindungen gleichzeitig ab; einzelne Aktualisierungen
und „alle aktualisieren“ teilen sich diese Grenze. Weitere Abfragen warten
in Ankunftsreihenfolge, und eine fehlgeschlagene Abfrage gibt ihren Platz
ebenso frei wie eine erfolgreiche. Während `usage_refresh` auf die Abfrage
wartet, beantwortet Pages die übrigen Nachrichten des Sockets weiter. Die
Antworten kommen deshalb in der Reihenfolge an, in der ihre Abfragen fertig
werden, nicht in der Reihenfolge der Anfragen; die `requestId` ordnet sie
zu. In den 15 Sekunden nach ihrem Ende liefert Pages
den gespeicherten Stand mit `status.kind: "stored"`. Bei OpenRouter steht
der Zustand unter `openRouter.key.status`. Ein ungültiger Schlüssel behält
dort `invalid_key`. Pages sendet `usage` ausschließlich auf Anfrage.

Pages prüft Sitzung und Nutzungssichtbarkeit bei der Anfrage und erneut vor
der Antwort. Die Nutzungssichtbarkeit gilt auch für Administratoren.
OpenRouter-Guthaben ist nur für Administratoren lesbar, die die Verbindung
nutzen dürfen. Antworten enthalten bis zu 500 Karten und höchstens 262144
UTF-16-Codeeinheiten einschließlich Nachrichtenhülle. Ein längeres
Gesamtergebnis enthält so viele vollständige Karten vom Anfang der
Reihenfolge, wie in den Frame passen.

### Karten und Fenster

```text
{ connectionId, provider, name, plan, executionLocation?, status?, limit,
  groups: [{ name, windows: [Fenster] }], openRouter?, unreadableCount? }
```

- `provider` ist `claude_code`, `codex_cli`, `antigravity`, `openrouter`
  oder `zai_coding_plan`. Der Client kann weitere Werte allgemein darstellen.
- `plan` ist `null` für einen unbekannten Tarif. Claude liefert
  `free|pro|max|ultra`, Codex
  `free|go|plus|pro|prolite|promax|team|business|enterprise|edu`, Z.AI die
  Tarifstufe als freien Text. `executionLocation` ist optional und
  enthält bei belegtem Abrufort `local` oder `remote`.
- `status` ist `{ kind: "stored", at }`, `{ kind: "reported"|"no_windows", at }`,
  `{ kind: "failed"|"skipped", lastSuccessAt }` oder `{ kind: "signed_out" }`.
  `at` und `lastSuccessAt` sind ISO-Zeiten. Bei `stored`, `failed` und
  `skipped` kann die Zeit `null` sein. Nur Antigravity kann `skipped`
  liefern. OpenRouter verwendet den Zustand der Schlüssellesung.
- `limit` ist `null` oder `{ resetsAt, group }`. Bei mehreren erschöpften
  Codex- oder Z.AI-Fenstern bleibt `resetsAt` leer. Antigravity nennt die
  Gruppe des ersten erschöpften Fensters. Claude hat keinen eigenen
  Limit-Zustand.
- Claude, Codex und Z.AI haben je eine unbenannte Gruppe (`name: null`).
  Antigravity liefert bis zu 50 benannte Gruppen. OpenRouter hat `groups: []`.

```text
{ key, kind, durationMinutes, resetsAt, remainingPercent, target, forecast,
  used?, limit?, remaining?, measure?, length? }
```

- `kind` ist `five_hour`, `seven_day`, `primary`, `secondary`, `tokens`,
  `mcp` oder `quota`. `durationMinutes` ist eine ganze Zahl oder `null`.
  `resetsAt` ist eine ISO-Zeit oder `null`.
- `remainingPercent` ist eine ganze Zahl von 0 bis 100 oder `null`, wenn
  der Rest unbekannt ist. Ein positiver Rest bleibt nach dem Runden sichtbar.
- `target` ist der gerundete Anteil der verbleibenden Zeit an der
  Fensterdauer in Prozent, bis zu 100. Bei fehlender Dauer, fehlendem Reset
  oder abgelaufenem Fenster ist er `null`. Der Client kann ihn minütlich
  für seine aktuelle Anzeige neu berechnen.
- `forecast` ist `{ kind: "enough", restAtResetPercent }`,
  `{ kind: "depleting", timeToEmptyMs }` oder ein Objekt mit `kind` gleich
  `steady`, `collecting`, `newWindow`, `unavailable` oder `hidden`.
  `timeToEmptyMs` zählt ab `readAt`. Bei `hidden` entfällt die
  Anzeige. Messdaten zur Berechnung der Verbrauchsrate bleiben auf dem Server.
- Z.AI liefert zusätzlich `used`, `limit` und `remaining` als Zahl oder
  `null`, `measure` als `tokens|quota|mcp` und `length` als
  `{ unit: "hours"|"weeks"|"months", count }` oder `null`. Abgelaufene
  Z.AI-Fenster bleiben in der Antwort. `unreadableCount` an der Karte zählt
  Einträge, aus denen Pages kein Fenster lesen konnte.

### OpenRouter

`openRouter.key` enthält `{ status, reading }`, mit `status` gleich
`stored`, `reported`, `failed` oder `invalid_key`. `reading` ist `null`
oder `{ usage, limit, remaining, reset, at }`. Die Beträge sind in USD.
`reset` ist `daily`, `weekly`, `monthly` oder `null`. `at` ist die
ISO-Zeit der Lesung.

Für Administratoren kann `openRouter.credits` zusätzlich
`{ mode, status, reading }` enthalten. `mode` ist `account` oder `manual`.
`status` ist `stored`, `reported`, `failed`, `invalid_key`, `missing_key`,
`unknown` oder bei `manual` auch `baseline_missing`. `reading` ist
`null` oder enthält `remaining` und `at`. Der Modus `account` liefert
zusätzlich `purchased` und `used` in der Lesung. Änderungen am Guthaben
gehören weiterhin zur Agents-Seite.

## Erweiterung tickets.v1

Pages nennt `tickets.v1` in `connected.payload.server.capabilities` auf dem
Endpunkt von Pica Mobile. Die Erweiterung liest ein einzelnes Ticket mit
seinen sichtbaren Teilaufgaben und ändert keine fachlichen Daten. Ohne die
Fähigkeit beantwortet Pages `ticket_get` mit `unknown_type`; vor der Anmeldung
gilt `authentication_required`. Die Erweiterung ist ein reiner Zusatz: Ein
Client, der `tickets.v1` nicht kennt, sendet `ticket_get` nicht, und alle
anderen Nachrichten bleiben unverändert.

### ticket_get und ticket

```json
{
  "version": 1,
  "type": "ticket_get",
  "requestId": "t1",
  "payload": { "key": "TICKET-12" }
}
```

`key` ist der Schlüssel des Tickets, wie Pages ihn vergibt und etwa in
`dashboard` nennt, 1 bis 200 Zeichen; Groß- und Kleinschreibung zählen. Ein
fehlender oder ungültiger `key` ergibt `invalid_message`, weitere Felder im
Payload ignoriert Pages. Die Antwort ist `ticket` mit derselben `requestId`:

```json
{
  "version": 1,
  "type": "ticket",
  "requestId": "t1",
  "payload": {
    "access": "ok",
    "ticket": {
      "key": "TICKET-12",
      "title": "Rechnungen exportieren",
      "type": "task",
      "status": { "key": "in_progress", "name": "In Arbeit", "isDone": false },
      "project": { "id": "…", "name": "Beispielprojekt" },
      "assignee": { "id": "…", "name": "Anna Beispiel" },
      "archived": false,
      "description": { "text": "…", "truncated": false },
      "children": {
        "items": [
          {
            "key": "TICKET-13",
            "title": "CSV-Format festlegen",
            "status": { "key": "done", "name": "Done", "isDone": true }
          }
        ],
        "total": 3,
        "done": 1
      }
    }
  }
}
```

- `type` ist `initiative`, `epic`, `task` oder `subtask`.
- `status` nennt Schlüssel und Anzeigenamen des Status aus der
  Ablaufdefinition des Projekts und mit `isDone`, ob er als erledigt zählt.
- `project` nennt ID und Namen des Projekts.
- `assignee` ist die zugewiesene Person mit Konto-ID und Anzeigenamen, `null`
  ohne Zuweisung und bei einer Zuweisung an eine Gruppe.
- `archived` ist `true` für ein archiviertes Ticket. Pages liefert es mit dem
  bisherigen Leserecht des Kontos, wie die Ticketansicht im Web, und gibt keinem
  Konto ein archiviertes Ticket, das es dort nicht öffnen könnte.
- `description.text` ist die gespeicherte Beschreibung als Text, also der
  Markdown-Quelltext, mit höchstens 8000 Zeichen. `truncated` ist `true`, wenn
  Pages sie gekürzt hat. Zeichenangaben sind UTF-16-Codeeinheiten; ein
  gekürzter Text endet nie mit einem halben Zeichen.
- `children.items` nennt die ersten höchstens 20 sichtbaren direkten
  Teilaufgaben in der Reihenfolge des Boards, jeweils mit `key`, `title` und
  `status`. `total` zählt alle sichtbaren Teilaufgaben und `done` die davon in
  einem erledigten Status, unabhängig von der Grenze der Liste. Archivierte
  Teilaufgaben und solche, die das Konto nicht sehen darf, fehlen in der Liste
  und in beiden Zählern, wie in der Ticketansicht im Web.

Ein unbekanntes, ein gelöschtes und ein für das Konto nicht sichtbares Ticket
beantwortet Pages gleich und ohne Angaben zum Ticket:

```json
{
  "version": 1,
  "type": "ticket",
  "requestId": "t2",
  "payload": { "access": "gone" }
}
```

### Rechte, Aktualität und Fehler

Pages prüft bei jeder Anfrage die Sitzung und liest Ticket und Teilaufgaben
mit den aktuellen Rechten des Kontos über denselben Ticketdienst wie die
Ticketansicht im Web: nur nicht archivierte Projekte, die das Konto sehen darf,
und nur Tickets ohne Abteilung oder mit einer eigenen Abteilung. Ein entzogenes
Recht gilt deshalb schon beim nächsten `ticket_get`; eine frühere Antwort
ändert daran nichts. Pages sendet `ticket` nie von sich aus. Endet die Sitzung,
antwortet Pages mit `authentication_failed` und trennt die Verbindung; kann es
die Anfrage nicht entscheiden, antwortet es mit `server_unavailable`. Wie jede
Nachricht zählt `ticket_get` zum Rate-Limit. Checklisten, Anhänge, Kommentare,
Verknüpfungen und Änderungen am Ticket gehören nicht zu `tickets.v1`.

## Erweiterung pica.settings.v1

Pages nennt `pica.settings.v1` in `connected.payload.server.capabilities` auf
dem Endpunkt von Pica Mobile nur, wenn der Dienst der Pica-Einstellungen
angebunden ist und das angemeldete Konto Agent-Administrator ist: ein aktives
Administratorkonto im Administratormodus, wie es die Agent-Einstellungen im Web
verlangen. Die Erweiterung liest und speichert die systemweite Pica-Einstellung
(An/Aus, Modell und Reasoning) über denselben Dienst wie die Karte „Pica“ der
Agent-Einstellungen im Web; die Weboberfläche ändert sich dadurch nicht. Ohne
angebundenen Dienst beantwortet Pages beide Anfragen mit `unknown_type`; vor der
Anmeldung gilt `authentication_required`. Die Erweiterung ist ein reiner Zusatz:
Ein Client, dem Pages `pica.settings.v1` nicht nennt, sendet die Anfragen nicht,
und alle anderen Nachrichten bleiben unverändert.

### pica_settings_get und pica_settings

```json
{
  "version": 1,
  "type": "pica_settings_get",
  "requestId": "p1",
  "payload": {}
}
```

Der Payload ist leer; jedes Feld darin ergibt `invalid_message`. Die Antwort ist
`pica_settings` mit derselben `requestId`:

```json
{
  "version": 1,
  "type": "pica_settings",
  "requestId": "p1",
  "payload": {
    "isEnabled": true,
    "revision": 7,
    "selection": {
      "connectionId": "…",
      "connectionName": "Codex",
      "location": "local",
      "provider": "codex_cli",
      "model": "example",
      "label": "Beispiel",
      "reasoningEffort": "high",
      "reasoningOffered": true,
      "isListed": true
    },
    "error": null,
    "connections": [
      {
        "connectionId": "…",
        "connectionName": "Codex",
        "location": "local",
        "provider": "codex_cli",
        "models": [
          {
            "model": "example",
            "label": "Beispiel",
            "reasoningEfforts": ["low", "medium", "high"]
          }
        ]
      }
    ]
  }
}
```

- `isEnabled` sagt, ob Pica systemweit eingeschaltet ist.
- `revision` ist die Revision der gespeicherten Einstellung. Die App schickt sie
  als `expectedRevision` mit `pica_settings_save`.
- `connections` nennt die Verbindungen, die das Konto verwenden darf, mit den
  Modellen, die Pica nach seiner zentralen Modellregel ausführen kann: dieselbe
  Auswahl wie die Modellwahl der Web-Karte. Modelle, die Pica nicht ausführen
  kann, etwa ohne Chat oder Werkzeugaufrufe, reine Sprach- und
  Transkriptionsmodelle oder nicht freigegebene OpenCode-Modelle, fehlen; eine
  Verbindung ohne ein solches Modell fehlt ganz. `location` ist `local` oder
  `remote`, `provider` die Anbieterkennung der Verbindung wie `codex_cli`,
  `claude_code`, `opencode` oder `openrouter`, `label` der Anzeigename des
  Modells. `reasoningEfforts` nennt die Stufen, die neben dem Standard wählbar
  sind; eine leere Liste erlaubt nur den Standard.
- `selection` ist die gespeicherte Auswahl, `null` ohne gespeicherte Auswahl.
  `reasoningEffort: null` bezeichnet den Standard der Verbindung. `isListed` ist
  `true`, wenn das Modell in `connections` steht; `model` nennt dann den Wert
  aus der Liste, ein gespeicherter Familienalias wie `sonnet` erscheint also als
  das Modell, auf das er zeigt. Bietet Pages das Modell nicht mehr an oder kann
  Pica es nicht ausführen, bleibt die Auswahl mit ihrem gespeicherten Wert
  sichtbar, `isListed` und `reasoningOffered` sind `false`, und die App zeigt
  sie mit einem Hinweis. `reasoningOffered` ist auch `false`, wenn das gelistete
  Modell die gespeicherte Stufe nicht mehr anbietet. Sieht das Konto die
  Verbindung nicht mehr, ist `connectionName` die Verbindungs-ID, `location`
  ist `local` und `provider` fehlt.
- `error` ist `null`, solange Pica mit der gespeicherten Auswahl starten kann,
  sonst ein sicherer Code von Pages, etwa `roleMissing` (keine Auswahl),
  `profileSelectionRequired`, `picaModelSelectionRequired`,
  `picaModelUnsupported`, `picaZenUnsupported`, `modelUnavailable`,
  `connectionUnavailable`, `reasoningUnsupported` oder
  `picaCodexConfigurationUnmanaged`. Pages prüft dafür nur gespeicherte Daten
  und fragt keinen Anbieter an.

`pica_settings` enthält keine Pfade, Schlüssel, Tokens und keine Inhalte von
Konfigurationsdateien. Die Ausführungsoptionen des Runners und der
Übernahmevorschlag der Web-Karte gehören nicht dazu.

### pica_settings_save

```json
{
  "version": 1,
  "type": "pica_settings_save",
  "requestId": "p2",
  "payload": {
    "isEnabled": true,
    "model": { "connectionId": "…", "model": "example" },
    "reasoningEffort": null,
    "expectedRevision": 7
  }
}
```

- Alle vier Felder sind Pflicht; ein fehlendes, ungültiges oder zusätzliches
  Feld ergibt `invalid_message`. `connectionId` hat 1 bis 100 Zeichen, `model`
  1 bis 500, `reasoningEffort` 1 bis 100 oder ist `null` für den Standard, und
  `expectedRevision` ist eine ganze Zahl ab 0.
- Mit `isEnabled: true` braucht Pages eine Auswahl: `connectionId` und `model`
  übernimmt die App aus `connections`, `reasoningEffort` ist `null` oder eine
  der `reasoningEfforts` dieses Modells.
- Mit `isEnabled: false` schaltet Pages Pica aus und behält die gespeicherte
  Auswahl. `model` darf dann `null` sein; eine mitgeschickte Auswahl und Stufe
  übernimmt Pages nicht.
- Pages speichert über denselben Dienst wie die Web-Karte. Er prüft Recht,
  Revision und Auswahl erneut und beendet laufende Pica-Sitzungen und
  -Antworten, bevor Pages antwortet, wenn Pica ausgeschaltet wird oder sich die
  Auswahl ändert.

Die Antwort ist `pica_settings` mit derselben `requestId` und dem gespeicherten
Stand samt neuer `revision`; jedes Speichern erhöht die Revision. Eine
Ablehnung kommt als `error` mit derselben `requestId`:

- `forbidden`: Das Konto ist kein Agent-Administrator (mehr).
- `conflict`: `expectedRevision` ist nicht mehr die gespeicherte Revision, zum
  Beispiel nach einer Änderung im Web; `currentRevision` nennt die aktuelle. Die
  App liest mit `pica_settings_get` neu und lässt die Person erneut
  entscheiden.
- `invalid_request` mit `reason`: `model_not_offered`, wenn das Modell für das
  Konto nicht in `connections` steht oder die Verbindung nicht verfügbar ist;
  `reasoning_not_offered`, wenn das Modell die Stufe nicht anbietet; sonst ein
  sicherer Code wie `roleMissing` (eingeschaltet ohne `model`),
  `picaModelUnsupported`, `picaModelSelectionRequired`, `picaZenUnsupported`
  oder `picaCodexConfigurationUnmanaged`, wenn Pica mit der Auswahl nicht
  starten kann.
- `server_unavailable`: Pages kann die Anfrage gerade nicht entscheiden, zum
  Beispiel weil der Dienst noch nicht verfügbar ist; die App versucht es
  später erneut.

Nach `forbidden`, `conflict` und `invalid_request` bleibt die Einstellung
unverändert, und keine Pica-Sitzung wird beendet.

### Rechte, Aktualität und Fehler

Pages prüft bei jeder Anfrage die Sitzung und erneut, ob das Konto
Agent-Administrator ist. Ein entzogenes Recht gilt deshalb schon bei der
nächsten Anfrage und ergibt `forbidden`, auch auf einer Verbindung, die
`pica.settings.v1` noch genannt hat. Einem Konto ohne dieses Recht nennt Pages
die Erweiterung nicht; sendet es die Anfragen trotzdem, antwortet Pages mit
`forbidden`. Endet die Sitzung, antwortet Pages mit `authentication_failed` und
trennt die Verbindung. Pages sendet `pica_settings` nie von sich aus; eine
Änderung im Web oder auf einem anderen Gerät sieht die App beim nächsten
`pica_settings_get` oder als `conflict` beim Speichern. `pica_settings_get`
läuft als reine Leseanfrage neben anderen Leseanfragen,
`pica_settings_save` in der Reihenfolge der übrigen Nachrichten (siehe
[Startanfragen und Warteschlange](#startanfragen-und-warteschlange)). Wie jede
Nachricht zählen beide zum Rate-Limit, und jede Ablehnung zählt zu den fünf
abgelehnten Nachrichten in Folge.

## Authentifizierung und Rechte

Pica Mobile führt keinen eigenen Zugang ein, sondern nutzt die Pages-Konten:

- `method: "password"` ist ein normaler Pages-Login: gleiche Prüfung, gleiche Sperre nach zu vielen Fehlversuchen (pro Benutzername und Adresse), gleiche Sitzung. Die ausgestellte Sitzung erscheint in Einstellungen → Persönlich → Sicherheit und lässt sich dort beenden.
- `method: "session"` weist eine solche Sitzung vor. Sie ist 14 Tage gültig, wie im Browser.
- Konten, die ihr Passwort erst ändern müssen, können sich nicht verbinden (`password_change_required`), ebenso wenig wie sie Pages im Browser nutzen können.

Die Verbindung gehört nach `connected` genau diesem Benutzer. Alle späteren fachlichen Nachrichten prüft der Server bei jeder Nachricht gegen die aktuellen Rechte dieses Benutzers; was die App anzeigt, entscheidet nichts. Fachliche Nachrichten sind `dashboard_get` und `avatar_get` der Erweiterung `dashboard.v1`, `notification_register`, `notification_unregister` und `notification_event_get` der Erweiterung `notifications.v1` , `plans_sync` und `plan_get` der Erweiterung `plans.v1` (auch mit `flow` der Erweiterung `plans.flow.v1` und mit `runId` der Erweiterung `plans.team.v1`), `plan_run_control` der Erweiterung `plans.control.v1`, `plan_edit_get`, `plan_ticket_search`, `plan_stack_save` und `plan_start` der Erweiterung `plans.edit.v1`, `plan_models_get` und `plan_node_save` der Erweiterung `plans.edit.models.v1` sowie die acht `chat_*`-Anfragen und die Datei-Endpunkte der Erweiterung `chat.v1`, `chat_delete` der Erweiterung `chat.delete`, `ticket_get` der Erweiterung `tickets.v1` sowie `pica_settings_get` und `pica_settings_save` der Erweiterung `pica.settings.v1`.

Pages prüft die Sitzung einer Verbindung etwa jede Minute neu. Wurde sie beendet oder das Konto deaktiviert, sendet Pages `authentication_failed` und trennt mit Code 1008 („Session ended“). Schlägt nur die Prüfung selbst fehl (zum Beispiel wegen einer Störung der Datenbank), bleibt die Verbindung bestehen.

## Heartbeat, Abbrüche und Grenzen

| Wert                                    | Größe         | Wirkung                                                                                                                                          |
| --------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| WebSocket-Ping des Servers              | alle 20 s     | Standard-Pings; Browser und React Native antworten selbstständig mit Pong                                                                        |
| Stille einer Verbindung                 | mehr als 45 s | Pages beendet die Verbindung ohne Abschlussaustausch                                                                                             |
| Zeit bis zur Authentifizierung          | 10 s          | danach Close-Code 1008 „Authentication timeout“                                                                                                  |
| Größe einer Nachricht                   | 16 KiB        | vor der Anmeldung beendet ein größerer Frame die Verbindung (Close-Code 1009); danach wird er mit `invalid_message` abgelehnt, außer `chat_send` |
| Größe von `chat_send`                   | 128 KiB       | größere Frames beenden die Verbindung (Close-Code 1009)                                                                                          |
| Nachrichten je 10 Sekunden              | 30            | mehr beenden die Verbindung (1008 „Rate limit exceeded“)                                                                                         |
| unerledigte Nachrichten je Verbindung   | 24            | weitere erhalten `busy` mit ihrer `requestId`, die Verbindung bleibt offen; erst fünf abgelehnte Nachrichten in Folge beenden sie (1008)         |
| Sprach- und Audio-Stücke                | 160 je 10 s   | eigenes Budget (`voice_chunk`, `speech_chunk`); mehr beenden die Verbindung; mehr als 64 unerledigte erhalten `busy`                             |
| Verbindungen insgesamt                  | 100           | weitere Handshakes erhalten HTTP 503                                                                                                             |
| Abschluss-Handshake bei Pages-Schließen | 2 s           | danach wird die Verbindung getrennt                                                                                                              |

Jede Nachricht und jedes Pong des Clients gilt als Lebenszeichen. Eine App sollte zusätzlich ein `ping` senden, wenn sie länger als 30 Sekunden nichts gesendet hat, damit Mobilfunk- und NAT-Zustände offen bleiben, und die Laufzeit des `pong` für ihre Verbindungsanzeige nutzen.

Close-Codes, die Pages sendet:

| Code | Anlass                                                                                                                                         |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1001 | Pages beendet sich oder der Administrator hat den Port gewechselt: verbinde dich mit der Adresse neu                                           |
| 1008 | Verstoß gegen die Regeln: Authentifizierungsfrist, zu viele Fehlversuche, Ablehnungen (auch fünf `busy` in Folge), Rate-Limit, Sitzung beendet |
| 1009 | Nachricht zu groß                                                                                                                              |

Ein Abbruch wegen verlorener Verbindung (1006) oder Pages-Neustart (1001) ist normal. Die App verbindet sich mit wachsendem Abstand (zum Beispiel 1 s, 2 s, 5 s, bis 30 s) neu, authentifiziert sich mit `method: "session"` und beendet den Versuch bei `authentication_failed` durch Anmelden mit dem Passwort. Nach 1008 wartet sie mindestens 30 Sekunden.

### Startanfragen und Warteschlange

Pages bearbeitet die Nachrichten einer Verbindung in der Reihenfolge, in der sie eintreffen. Nur reine Leseanfragen laufen nebeneinander: `dashboard_get`, `avatar_get`, `usage_get`, `ticket_get`, `pica_settings_get`, `calendar_range`, `chat_sessions`, `conversation_participants`, `conversation_avatar_get` und `conversation_mentions`. Eine solche Anfrage beginnt, sobald alle Nachrichten beendet sind, die vor ihr eingetroffen sind (also auch die Anmeldung und jede frühere Schreibanfrage); sie wartet nicht auf andere Leseanfragen, und sie hält keine spätere Nachricht auf. Alle anderen Nachrichten (zum Beispiel `plans_sync`, `plan_get`, `conversations_list`, `conversation_stream_start`, `chat_send` und alle Schreibanfragen) laufen nacheinander. Eine langsame Leseanfrage staut deshalb die übrigen Anfragen nicht mehr über die Grenze.

Die Antworten kommen in der Reihenfolge an, in der die Anfragen fertig werden, nicht in der Reihenfolge der Anfragen. Die App ordnet jede Antwort über die `requestId` ihrer Anfrage zu; sie wartet nicht auf eine bestimmte Reihenfolge.

Zwei Grenzen gelten je Verbindung und bleiben bestehen: höchstens 30 Nachrichten in 10 Sekunden (mehr beenden die Verbindung mit Code 1008) und höchstens 24 unerledigte Nachrichten. Unerledigt ist eine Nachricht von ihrem Eintreffen bis zu ihrer Antwort. Die 24 reichen für alle Startanfragen der App nach `connected` (Dashboard, Profilbild, Nutzung, Kalender, Tickets, Konversationen, Pläne, Erwähnungs-Verzeichnis, Chat-Verlauf, Benachrichtigungen) auf einmal.

Trifft eine Nachricht ein, während schon 24 unerledigt sind, beendet Pages die Verbindung nicht. Es bearbeitet die Nachricht nicht und antwortet mit `error`, `code: "busy"` und der `requestId` der abgewiesenen Nachricht:

```json
{
  "version": 1,
  "type": "error",
  "requestId": "d7",
  "payload": {
    "code": "busy",
    "message": "Too many earlier messages are still being handled. Send the message again shortly."
  }
}
```

`busy` ist wiederholbar: Pages hat nichts getan, die App sendet dieselbe Nachricht unverändert und mit derselben `requestId` noch einmal, sobald eine Antwort eingetroffen ist (spätestens nach einer Sekunde). Die Wiederholung zählt zum Rate-Limit. `busy` zählt wie jede Ablehnung zu den fünf abgelehnten Nachrichten in Folge; erst eine erfolgreiche Antwort setzt den Zähler zurück. Eine App, die dauerhaft weiter über die Grenze hinaus sendet, verliert die Verbindung also weiterhin (Code 1008, „Too many rejected messages“). Damit sie gar nicht erst in `busy` läuft, sendet die App höchstens 24 Anfragen auf einmal und schickt weitere, sobald Antworten eintreffen.

## Sicherheit

- **Kein TLS in Version 1.** Auf `ws://` sind Passwort, Sitzungstoken und alle Nachrichten im Netz lesbar, mit `chat.v1` auch alle Chat-Inhalte; die Datei-Endpunkte übertragen Dateien und das Sitzungstoken (`Authorization`) über `http://` ebenso im Klartext. Betreibe den Endpunkt nur in einem vertrauenswürdigen Netz und gib den Port nicht ins Internet frei. Eine spätere Version ergänzt `wss://`.
- Der Endpunkt liest keine Cookies; fremde Webseiten können über den Browser des Administrators keine Verbindung als er aufbauen.
- Fehlversuche sind pro Verbindung (3) und pro Benutzername und Adresse (Anmeldesperre von Pages) begrenzt.
- Das Protokoll enthält weder Passwörter noch Tokens: Pages protokolliert Start, Portwechsel, Öffnen und Schließen von Verbindungen, Ablehnungsgründe (nur den Code) und Fehler. Die ersten fünf Ablehnungen je Verbindung werden protokolliert, damit ein Client das Protokoll nicht füllen kann. Nachrichteninhalte stehen nie im Protokoll.
- Ein Fehler einer Verbindung beendet nur diese Verbindung; der Server läuft weiter.

## Entwurfsentscheidungen

- **Eigener Port statt Pfad am Webserver.** Die App-Adresse bleibt unabhängig vom Webserver (und von einem späteren Proxy) und der Administrator wählt den Port. Der Endpunkt ist standardmäßig aus.
- **Sitzungen statt neuer Tokenart.** Pica Mobile ist ein Client des Benutzers selbst, deshalb nutzt es dessen Login und Sitzung statt eines eigenen Tokens.
- **`version` in jeder Nachricht.** So lässt sich Version 2 neben Version 1 einführen, ohne dass der Handshake sich ändert; Pages nennt in `unsupported_version` die unterstützten Versionen.
