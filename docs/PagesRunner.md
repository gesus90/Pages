# Pages-Runner

> Current control contract: [Agent Plan control and Runner synchronization](./AgentPlanControlAndRunnerSync.md) documents
> Pages plan contract 13, Runner 1.15.0, business acceptance for every CLI,
> upper control actions, actual writer queues and logical workspace removal.
> The versioned historical sections below describe their original releases.
>
> Runner **1.16.0** adds `continuationVersion: 1`: resumable native
> sessions and proven tool activity for writing CLI jobs, see
> [Runner 1.16.0: continuation](#runner-1160-continuation).
>
> Runner **1.17.0** reports `pagesAccessVersion: 3`: files above the
> 10-MiB memory budget of a step, up to 512 MiB in all, are written to disk chunk
> by chunk, see [Dateiübergabe bis 512 MiB](#dateiübergabe-bis-512-mib-runner-1170).

Der lokale Teil stellt Protokoll v1, persistente Kopplung und Skriptübertragung bereit. Einstellungen → Agents zeigt API, Lokal und Remote direkt hintereinander vor den Pica-Einstellungen. Die CLI-Pfade sind aufklappbar; Remote verwendet dieselben Tabellenspalten mit tatsächlicher SSH-Prüfzeit und Abteilungsfreigabe. Remote enthält ausschließlich gespeicherte SSH-Anbindungen. Es werden keine Remote-Agenten aus einer Hostliste abgeleitet.

## Setup und Berechtigungen

> Seit dem geführten Setup startet das Kontextmenü einer Remote-Verbindung („Setup → Runner einrichten“) das Skript in einem Fokuspanel, richtet den Dienst ein und koppelt den Runner; siehe [RemoteSetup.md](./RemoteSetup.md). Die folgenden Absätze beschreiben die reine Übertragung in Einstellungen → Agents, die weiterhin nichts startet.

Ein Administrator im aktiven Admin-Modus öffnet die registrierte Verbindung mit „Verbinden“. Nach mindestens fünf Sekunden verbundener SSH-Sitzung, erfolgreicher letzter Prüfung und bestätigtem Hostschlüssel erscheint bei fehlender Runner-Registrierung „Setup“. Der Server prüft dieselben Bedingungen erneut.

„Setup“ überträgt ausschließlich das aus `scripts/pages_setup.sh` und `scripts/runner/*.mjs` zusammengesetzte Setup-Artefakt über den vorhandenen OpenSSH-Control-Socket. Das Ziel ist standardmäßig `~/pages_setup.sh`, Modus 0600. Eine bestehende identische Datei wird wiederverwendet; eine andere Datei oder ein symbolischer Link wird abgelehnt. Temporäre Datei, SHA-256-Prüfung, `bash -n` und atomisches Verlinken verhindern eine unvollständige Zieldatei. Es erfolgt kein Start des Skripts. Der authentifizierte Download unter `/settings-api/runners` liefert dieselben Bytes.

Für eingeschränkte Übertragungen kann der Betreiber vor dem Start `PAGES_RUNNER_SETUP_DIRECTORY=pages-queue-test` setzen. Erlaubt ist ein einzelner Verzeichnisname relativ zum Home, kein absoluter Pfad. Die Abnahme verwendet das Home, wenn die Übertragung dorthin ausdrücklich freigegeben ist.

Das Skript wird erst später vom Betreiber nach Prüfung manuell mit Bash gestartet. Es unterstützt Ubuntu, apt und x86_64/aarch64, prüft vorhandene Pakete und Node.js >=22 und erklärt die Änderungen. Ein ungeeigneter apt-Kandidat führt zum Abbruch. Codex, Claude Code und OpenCode werden einzeln abgefragt; vorhandene Installationen und Anmeldungen bleiben erhalten. Anschließend wird der Runner ausgewählt. Eine gemeinsame Übersicht nennt die benötigten apt-Pakete, alle gewählten CLI-Pakete und die Runner-Dateien. Erst die abschließende Bestätigung mit Nein als Vorgabe erlaubt Schreibzugriffe. Ohne gewählte Änderung beendet sich das Skript ohne Installation. npm-Installationen liegen unter dem Benutzerverzeichnis. Vorhandene CLIs bleiben erhalten. Es gibt keine curl-pipe-sh-Aufrufe, automatischen Account-Anmeldungen oder Änderungen an Shell-Profilen. Phase 4 erklärt die CLI-Anmeldung, ohne sie zu starten. Provider-API-Keys werden vom Setup nicht abgefragt oder gespeichert. Dienstregistrierung und Kopplung erfolgen nur in den ausdrücklich bestätigten Phasen des geführten Setups; die reine Übertragung startet nichts. Workspace-Registrierung und CLI-Anmeldung bleiben eigene Schritte.

## Registrierung und WebSocket

`POST /settings-api/runners` akzeptiert ausschließlich authentifizierte Administratoren im Admin-Modus. `intent=authorize` mit `connectionId` liefert eine einmalige, zwei Minuten gültige Registrierungsfreigabe. Sie ist an Benutzer und SSH-Konfigurationsrevision gebunden. Im Speicher liegt nur ihr SHA-256-Digest. `intent=revoke` widerruft die gespeicherte Runner-Identität und offene Freigaben ausdrücklich. Der Widerruf verwirft auch das bisherige Jobjournal; er ist kein Wiederverbindungsschritt.

Der Runner wird separat mit `node ~/.local/share/pages-runner/runner.mjs` gestartet. Beim ersten Start fragt er die WS/WSS-URL und Freigabe im lokalen Terminal ab. Es folgt ausschließlich eine ausgehende Verbindung:

`wss://PAGES/runner/v1/channel/CONNECTION-ID`

Auf ausdrückliche Betreiberentscheidung für die LAN-Inbetriebnahme ist auch `ws://PAGES/runner/v1/channel/CONNECTION-ID` zulässig. Dabei werden die Maschinen-Credentials unverschlüsselt übertragen; die ausdrückliche LAN-Auswahl und die sichtbare Warnung sind erforderlich. Standard ist `wss://` mit normaler Zertifikatsprüfung.

WebSocket-Subprotokolle: `pages-runner.v1` und `credential.FREIGABE` beziehungsweise `credential.RUNNER-TOKEN`. Der Server wählt ausschließlich `pages-runner.v1` als Antwort. Credentials stehen weder in URL noch Browser-Speicher. Browser-Origin wird abgelehnt. Bei TLS-Terminierung muss der Proxy WebSocket-Upgrades weiterleiten und Authentifizierungsheader aus Logs fernhalten.

Die einmalige `registered`-Nachricht liefert Runner-ID, Session-ID und bei neuer Registrierung das dauerhafte Runner-Token über den authentifizierten Kanal. Pages speichert nur dessen Digest. Der Runner speichert das Token als private Datei unter `~/.config/pages-runner/config.json`. Das ist eine Maschinenkopplung, kein Provider-API-Key. Geht diese einmalige Antwort verloren, ist eine ausdrückliche Widerruf-/Neuregistrierung erforderlich. Host-, Port-, Benutzer-, Hostschlüssel-, Authentifizierungsart- oder Abteilungswechsel entwerten bestehende Kopplungen; vor dem Speichern erklärt der Verbindungsdialog dies. Einstellungen → Agents zeigt „Identität ungültig – neu koppeln“ mit Widerruf und anschließender einmaliger Freigabe. Name, erlaubte Verzeichnisse und erneuerte Secrets bei gleicher Authentifizierungsart erhalten ausschließlich eine zuvor gültige Kopplung atomar mit der neuen Revision; eine bereits ungültige Identität wird nie übernommen. Löschen entfernt die Verbindung.

Vor jeder weiteren Nachricht muss der Runner `reconcile` senden. Heartbeats laufen alle 15 Sekunden; nach spätestens 60 Sekunden ohne gültige Nachricht beendet Pages den Kanal. Die Oberfläche bewertet den Runner nach 45 Sekunden ohne Nachricht als offline. Der Runner ab Version 1.3.0 verbindet sich dauerhaft mit begrenztem Backoff neu (siehe [RemoteSetup.md](./RemoteSetup.md#dauerhafte-ausgehende-verbindung)); frühere Versionen gaben nach fünf Versuchen auf. Nach einem Pages-Neustart bleiben Identität, Session und bestätigtes Journal in DuckDB erhalten, Live-Status und Registrierungsfreigaben verfallen.

## Protokoll und Arbeitsumfang

`definition/RunnerProtocol.ts` enthält validierte v1-Verträge für UUID-Job-, Session- und Ereignis-IDs, monotone Ereignisfolgen, Jobzustände, Heartbeat, kumulative Bestätigung und Wiederabgleich. Ereignisse werden erst nach dem DuckDB-Checkpoint bestätigt. Das zuletzt bestätigte Ereignis kann verlustfrei wiederholt werden. Lücken, falsche Sessions und ungültige Zustandsübergänge werden abgelehnt; bei älteren Ereignissen ist ein Wiederabgleich erforderlich. Beim Wiederabgleich bleibt Pages maßgeblich. Auf dem Runner fehlende aktive Jobs werden als `lost` gespeichert, niemals automatisch erneut gestartet.

`RunnerService.enqueue` speichert den einmaligen Start-Claim mit unveränderlicher Planbindung und Ausführungsbefehl, bevor `dispatch` ausgeliefert wird. Runner 1.2.0 bestätigt den gestarteten Worker mit Launch-ID und Linux-Prozessidentität. Er hält genau ein unbestätigtes Ereignis dauerhaft zurück und sendet es bis zum DuckDB-Ack erneut. Wiederabgleich startet bestätigte Claims niemals neu.

Der Worker läuft in einer getrennten Prozessgruppe weiter, wenn der Transport endet. Fehlen Worker und Exit-Datei, wird der Job nach einer Prüfung eigener Prozessreste als `lost` beendet. Abbruch und Timeout erzeugen einen terminalen Status mit bestätigter oder fehlgeschlagener Bereinigung. CLI-Anmeldungen bleiben separate Einrichtungsschritte. Den Dienst (systemd-Unit oder supervisord-Programm, je nach erkanntem Dienstmanager) legt nur das geführte Setup an; die reine Übertragung legt keinen an. Der Endpunkt gehört zum Produktionsserver, nicht zum Vite-Entwicklungsserver.

## OpenRouter auf dem Runner

Ab Runner-Version `1.2.0` (aktuell `1.25.5`) unterstützt der Runner OpenRouter einschließlich der Modell-IDs mit `~`-Präfix; `node ~/.local/share/pages-runner/runner.mjs --version` zeigt die Version ohne Kopplung. Aktualisierungen erfolgen über den unten beschriebenen authentifizierten Paketvertrag; neue Installationen verwenden bereits dessen Startschicht.

`POST /settings-api/runners` mit `intent=store-provider-key`, `connectionId`, `provider=openrouter` und `apiKey` verlangt eine aktive Administrator-Sitzung, Admin-Modus, denselben Origin sowie einen online gekoppelten Runner mit aktueller SSH-Revision. Pages übergibt den Schlüssel ausschließlich im authentifizierten Runner-Kanal, ohne ihn in DuckDB oder dem Jobjournal zu speichern. Pro Verbindung ist eine Provider-Anfrage gleichzeitig zulässig, mit 90 Sekunden Antwortfrist. Bei fehlendem Kanal erfolgt keine ersatzweise SSH-Übertragung.

Der Runner prüft den Schlüssel authentifiziert über `GET https://openrouter.ai/api/v1/key` und liest danach `/models`. Erst nach beiden erfolgreichen Schritten ersetzt er `~/.config/pages-runner/openrouter.json` atomar mit Modus 0600 im Verzeichnis 0700. Dieser Runner-Speicher enthält den Schlüssel, Katalogmetadaten und den Synchronisationszeitpunkt. Eine abgelehnte Authentifizierung überschreibt den bisherigen Speicher nicht. Als kostenlos gelten Modelle, deren explizite Prompt- und Completion-Preise jeweils numerisch null sind. Die Route liefert Gesamtzahl, kostenlose Modell-IDs und Namen sowie Zeitpunkt und HTTP-Status; Schlüssel und rohe Provider-Antworten werden niemals zurückgegeben oder protokolliert.

`intent=check-provider` mit `connectionId`, `provider=openrouter` und optional `model` (Standard `openrouter/free`) prüft den gespeicherten Schlüssel erneut und sendet einen auf 64 Ausgabetokens begrenzten Chat-Aufruf. Zugelassen sind ausschließlich synchronisierte kostenlose Modelle. Die Antwort enthält HTTP-Status, Modell-ID und die booleschen Angaben `hasReply` und `isOkReply`; Chat-Inhalte bleiben auf dem Runner. Fehler liefern nur einen optionalen Upstream-HTTP-Status, ohne Fehlertext des Providers. Jeder Provider-Aufruf hat ein Timeout von 30 Sekunden und folgt keinen Weiterleitungen. Heartbeats laufen währenddessen weiter.

Grundlage sind die offiziellen OpenRouter-Verträge für [Schlüsselprüfung](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key), [Modellkatalog](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties) und [Chat](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion). Bei freigegebenem `ws://` werden auch Provider-Schlüssel im LAN unverschlüsselt transportiert; für den dauerhaften Betrieb kann derselbe Kanal mit `wss://` verwendet werden.

## GitHub-Deploy-Keys

`RunnerGitHubClient` hat genau die Operationen Schlüssel anlegen, Schlüssel prüfen und Zugriff prüfen. `RunnerDeployKeyService` prüft vorher die bestehenden Projektverwaltungsrechte und validiert öffentliche SSH-Schlüssel. Die authentifizierte Admin-Route bietet `intent=deploy-key` mit `projectId`, `publicKey`, `title` und `intent=repository-access` mit `projectId`.

- `PAGES_RUNNER_GITHUB_MODE=offline` ist Standard. Der produktive Offline-Client registriert Schlüssel ausschließlich in `runner_deploy_keys`, liest die Projekt-Repository-Konfiguration und liefert `mode: "offline"`. `accessible: null` bedeutet: echter Zugriff unbekannt. Er entschlüsselt keine Tokens und verwendet keinen Netzwerkclient.
- `PAGES_RUNNER_GITHUB_MODE=http` aktiviert ausdrücklich den echten Client. Dieser liest vor jedem Aufruf den verschlüsselt gespeicherten Projekt-Token, entschlüsselt ihn ausschließlich serverseitig und verwendet die feste GitHub-API mit Timeout, ohne Weiterleitungen. Er legt ausschließlich lesende Deploy-Keys an, findet vorhandene Schlüssel mit Seitennavigation, prüft Schlüssel-ID und Lesepolicy und prüft authentifizierten Zugriff auf Repository-Metadaten. Das beweist keinen SSH-Clone mit dem privaten Deploy-Key. Andere Konfigurationswerte werden abgelehnt.

Die HTTP-Schlüsselverwaltung bleibt getrennt von der unten beschriebenen Runner-SSH-Prüfung. Grundlage des HTTP-Vertrags ist die [GitHub-Dokumentation zu Deploy-Keys](https://docs.github.com/en/rest/deploy-keys/deploy-keys). Die CLI-Pakete entsprechen den offiziellen Installationsangaben für [Codex](https://developers.openai.com/codex/cli/), [Claude Code](https://docs.anthropic.com/en/docs/claude-code/getting-started) und [OpenCode 1](https://opencode.ai/docs/). Die tatsächliche Installation und Anmeldung bleibt separat zu prüfen.

## Remote-Pläne

Der Planeditor liest die freigegebenen Modellmetadaten aus demselben OpenRouter-Speicher und Runner-Kanal wie die bestehende Verwaltungsroute. Auswahl und Start verlangen Admin-Modus, aktuelle Projekt-/Workspace-Rechte, tatsächliche Verbindungsabteilungsmitgliedschaft, eine aktuelle Runner-Registrierung und einen ausführenden Runner. Modellrouten binden Verbindung, Workspace und Katalogrevision; erneute Synchronisation entwertet ältere Auswahlen. Es gibt keinen lokalen Ersatz.

Standalone-Remote-Agenten verwenden den gewählten OpenRouter-Chatweg oder ab Runner 1.4.0 Codex CLI bzw. Claude Code als native CLI-Einzelsitzung. Remote-Scripts verwenden die Runner-Identitäten Bash, Python 3 oder Node.js mit geprüftem Binärdigest. Gruppen und Schleifen mit Remote-Ziel und interaktive ACP-Gruppensitzungen bleiben gesperrt. Ressourcenparameter und Pages-Werkzeuge benötigen Runner 1.6.0 (siehe unten). Resultatbindungen werden erst beim Dispatch aus erfolgreichen Vorgängern ergänzt. Ein Pages-Prozessneustart stellt keine DAG-Fortsetzung her; der dauerhafte Jobstand bleibt erhalten und wird weiterhin abgeglichen.

Die Script-Prozessgruppe erhält ausschließlich eine erlaubte Umgebung, private Quell-/HOME-Dateien, JSON-stdin, endliche Laufzeit, maximal 64 KiB Gesamtausgabe, CPU-, Dateigrößen-, Deskriptor-, Prozess- und Adressraumgrenzen. Jeder Script-Prozess erhält 1 GiB Adressraum; jeder Node-Prozess eines Scripts läuft ohne JIT/Wasm mit 128-MiB-Heap, auch wenn ihn ein Bash- oder Python-Script startet (`NODE_OPTIONS`). Der Adressraum wird an alle Kindprozesse vererbt, und Node reserviert allein rund 620 MiB davon; ein kleinerer Wert ließ ein verschachteltes `node` beim Start abbrechen. Der Suchpfad eines Scripts enthält neben `/usr/local/bin:/usr/bin:/bin` das Verzeichnis der Node-Programmdatei, die der Runner als Node.js-Profil meldet (meist eine Versionsverwaltung außerhalb der Systempfade); der Login-PATH und andere Umgebungsvariablen des Runner-Dienstes werden nicht übernommen. Dies ist keine Sandbox gegen bösartigen Code desselben Betriebssystemkontos und keine aggregierte Cgroup-Speicherquote. Vor Ressourcensignalen werden PID-Startzeit und eigene Prozessmarker geprüft. Bestätigtes Cleanup entfernt die privaten Laufzeitdateien. Terminale Claim-/Ergebnisjournale bleiben zur Verhinderung einer Wiederholung bestehen; pro Kopplung sind höchstens 1000 Jobs zulässig.

## Remote-CLI-Agenten (Runner 1.4.0)

Der bestehende Jobvertrag ergänzt `program.kind=cli`. Die Route pinnt Werkzeug, Verbindung, Workspace und einen Digest des vom Werkzeug selbst gelesenen Modellkatalogs. `reconcile.cliExecutorVersion=1` bestätigt die Implementierung; ältere Runner werden für CLI-Aufträge nicht angeboten. Codex wird über `login status` und `debug models`, Claude über `auth status --json` und die SDK-Initialisierung ohne Benutzerprompt geprüft. Nur bestätigte Abonnement-Anmeldungen und Modelle dieses Pickers erscheinen. Dies prüft lokale Anmeldung und Metadaten, nicht Guthaben oder serverseitige Gültigkeit einer Sitzung.

Die Person meldet sich selbst auf dem Remote-Host an. Das Setup erklärt die offiziellen Befehle, startet aber keinen Login. Pages überträgt weder CLI-Credentials noch Sitzungen, API-Schlüssel oder lokale MCP-Credentials für diese Agenten. Der Runner verwendet standardmäßig sein eigenes HOME für die CLI. Eine ausdrücklich vom Betreiber gesetzte absolute Umgebungsvariable `PAGES_RUNNER_CLI_HOME` kann das vorhandene CLI-HOME auf **demselben Remote-Host** auswählen, etwa bei einem isolierten Runner. Sie ist kein Planfeld und wird nicht von Pages übertragen. „Inventar aktualisieren“ liest Status und Picker beim erneuten Kanalabgleich neu.

Neue CLI-Knoten verwenden **Lesend**. Dabei bleiben bei Codex Shell-/Patch-Ausführung gesperrt und die CLI-Sandbox lesend; Claude erhält ausschließlich Read, Glob, Grep, WebSearch und WebFetch, mit strikt begrenzter MCP-Konfiguration und `dontAsk`. Lesend-Jobs laufen weiter im Job-Namespace. **YOLO** wird ausschließlich aus der ausdrücklich gespeicherten Zugriffsstufe des Knotens übernommen und läuft nativ unter dem Konto des Runners: ohne bubblewrap, in einer eigenen Scope-Unit des Benutzer-Dienstmanagers (`systemd-run --user --scope`), deren Control-Group alle Kind- und Enkelprozesse sowie stdio-MCP-Server hält. Pause friert die Unit ein, Stop beendet sie vollständig und bestätigt das Ende; ohne Benutzer-Dienstmanager wird der YOLO-Job mit `acp_worker_unit_unavailable` abgelehnt, nie in einer Sandbox gestartet. YOLO erhält den PATH der Login-Shell des Kontos und behält dessen eigene MCP-Server, Apps, Plugins und Einstellungen von Codex und Claude Code. Es gibt keine automatische Hochstufung. Der frühere `workspace_write`-Modus bleibt gesperrt, bis Lesend oder YOLO gewählt wurde; Browser-MCP ist remote nicht angebunden. Diese Grenzen erscheinen als konkreter Knotenbefund.

Der native CLI-Prozess läuft ohne Shell im kanonischen Remote-Workspace. Ab Runner 1.5.1 startet Claude Code mit `CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK=1` und `CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP=1`, damit die CLI weder auf ein anderes Modell ausweicht noch einen alten Modellnamen umschreibt; `--model` trägt die konkrete Modell-ID des Pickers, zum Beispiel `claude-haiku-5-5`. Ein Claude-Job ist genau ein `claude -p`-Zug mit genau einem terminalen `result`. Deshalb startet Claude Code außerdem mit `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` und ohne die Werkzeuge `Monitor`, `ScheduleWakeup` und `CronCreate`: Ein Hintergrundbefehl ließe den Zug enden, während er noch läuft, und sein Abschluss startete einen zweiten Zug mit einem zweiten `result`, den der Runner als widersprüchlich verwirft und mit dem Ende des Jobs beantwortet. Lange Projektprüfungen laufen im Vordergrund; `BASH_DEFAULT_TIMEOUT_MS` (30 Minuten) und `BASH_MAX_TIMEOUT_MS` (2 Stunden) lassen ihnen dafür Zeit. Die Modellnamen der Auswahl bildet Pages aus dieser ID (`Haiku 5.5`), auch für ältere Runner, die nur die Familie melden. Der Worker prüft Anmeldung, Modell, Reasoning, Katalogdigest und Verzeichnis erneut. Eine Modelländerung oder fehlende Anmeldung führt zum Fehler, nie zu einem anderen Modell oder Host. CLI-Ausgaben werden auf die finale Antwort projiziert und vor Dateispeicherung und Kanalübertragung redigiert; rohe Tool-Traces werden nicht gespeichert. Die Antwort erhält Hostname und Workspace-Pfad vom Runner. Ergebnisbindungen verwenden diese bereinigte Ausgabe. Der bestehende Pages-Bericht mit Todos und Kriterien wird angefordert und diagnostisch im Session-Datensatz ausgewertet; es gibt keinen neuen Abnahmevertrag. Remote-Tickettexte können als Textparameter gebunden werden. Ab Runner 1.6.0 stehen außerdem typisierte Ressourcenparameter und der unten beschriebene schrittgebundene Pages-Zugang zur Verfügung.

Die Laufzeitgrenze stammt vom Knoten; 0 bedeutet wie lokal kein Zeitlimit. Abbruch und Timeout beenden markierte Prozesse über den bisherigen Cleanup-Pfad und liefern Exit-/Signal-/Grund-/Cleanup-Belege. Eine Pause stoppt die Freigabe weiterer Knoten und wartet auf das Ende bereits disponierter Remote-Knoten. Fortsetzen führt die übrigen Knoten als neue native Einzelsitzungen aus; es wird keine interaktive CLI-Sitzung eingefroren oder wieder aufgenommen. Ein Kanalverlust startet keinen Claim erneut. Ein Pages-Neustart bietet weiterhin keine automatische DAG-Fortsetzung.

Die Problemliste benennt je Knoten fehlendes Werkzeug, unbestätigte oder fehlende Anmeldung, fehlenden Katalog, fehlendes bzw. veraltetes Modell, getrennten Runner, ungültige Identität, unbrauchbaren Workspace und ein nicht zum Ziel passendes Interpreter-Profil. Ein Zielwechsel schreibt keine Host- oder Berechtigungswahl um. Scripts mit lokalem Profil bleiben mit dem konkreten Interpreter-Befund gesperrt, bis ein Profil des Ziel-Workspaces gewählt wurde.

### Katalog und GitHub-Rechte

Nach Neu-Kopplung wird ein vorhandener OpenRouter-Speicher wieder über den neuen authentifizierten Kanal gelesen. Fehlt er oder enthält er keine freien Modelle, erklärt der Node-Dialog den Zustand und verlinkt die Runner-Verwaltung. „OpenRouter synchronisieren“ (`intent=sync-provider`) aktualisiert mit dem bereits auf dem Runner gespeicherten Schlüssel; fehlt dieser, kann er ausdrücklich im separaten Passwortfeld hinterlegt werden. Die Synchronisation ruft ausschließlich Schlüsselprüfung und Modellliste auf, keinen Chat.

Die Remote-Workspace-Zeile bietet „Runner-Schlüssel prüfen“ (`intent=runner-repository-access`, `workspaceId`). Der Server prüft Admin-, Projekt- und SSH-Rechte und löst ausschließlich den Repository-Namen aus dem Projekt auf. Runner 1.5.0 meldet `reconcile.githubAccessVersion=1`; ältere oder getrennte Runner bleiben **nicht prüfbar**. Der authentifizierte Kanal überträgt `github-access` mit Request-ID und Repository, die Antwort `github-access-result` enthält je Probe ausschließlich `allowed: true | false | null` und `reason: verified | denied | unavailable`. Kein HTTP-Token und kein öffentlicher oder privater Schlüssel werden für diese Prüfung übertragen.

Der Runner verwendet standardmäßig `~/.config/pages-runner/github_ed25519` und `github_known_hosts`. Absolute Betreiber-Variablen `PAGES_RUNNER_GITHUB_KEY` und `PAGES_RUNNER_GITHUB_KNOWN_HOSTS` können bestehende Dateien auf demselben Host referenzieren; sie sind keine Planfelder. Das Setup legt neue Schlüssel und bestätigte Hostdaten an diesen Standardpfaden an. Bestehende Schlüssel werden nicht automatisch migriert. SSH verwendet `-F /dev/null`, `IdentitiesOnly=yes`, `IdentityAgent=none`, `BatchMode=yes`, `StrictHostKeyChecking=yes`, die explizite Hostdatei und keinen SSH-Multiplexer. Die Git-Umgebung verwendet keine globalen Git-Konfigurationen oder interaktiven Credentials.

Lesen prüft `git ls-remote`. Schreiben prüft ausschließlich `git push --dry-run --no-verify --porcelain` in einem privaten temporären Bare-Repository gegen einen zufälligen, zuvor als nicht vorhanden geprüften `refs/heads/pages-access-probe-…`-Namen. Der lokale leere Commit wird nicht übertragen; keine Remote-Referenz wird angelegt. Hooks bleiben abgeschaltet; temporäre Dateien werden im `finally` entfernt. Jede Git-Ausführung ist auf 20 Sekunden und 64 KiB Ausgabe begrenzt. Rohe Git-/SSH-Ausgaben werden verworfen und verlassen den Runner nicht.

Die Oberfläche trennt Lesen und Schreiben und unterscheidet **nur lesend**, **kein Zugriff**, **Lesen und Schreiben belegt** und **nicht prüfbar**. Explizite Repository-/Schlüsselablehnungen ergeben `false`; fehlender Schlüssel, unbekannter Host, Netzwerkfehler oder abgelaufene Frist bleiben `null`. Ein erfolgreicher Leseaufruf mit abgelehntem Dry-run ergibt `read_only`. Ein positiver Dry-run belegt die Annahme des Receive-Pack-Zugangs, nicht das erfolgreiche Schreiben bestimmter geschützter Branches. Es werden keine Schreibrechte vergeben.

Diese ausdrücklich ausgelöste Runner-SSH-Prüfung ist unabhängig von `PAGES_RUNNER_GITHUB_MODE`: `offline` bleibt der Standard für die bisherigen Schlüsselregistrierungs-/Repository-Metadatenoperationen und verwendet dort weiterhin kein Netzwerk und keine Tokens. Die Oberfläche kennzeichnet deren unbekannte Rechte weiterhin als **nicht belegt**. `http` bleibt für ausdrücklich konfigurierte HTTP-Schlüsselverwaltung erhalten; seine Richtlinienmetadaten ersetzen keine SSH-Probe.

Bei Resume bleiben erfolgreiche Remote-Versuche und ihre Checkpoints unverändert. Offene Remote-Knoten erhalten neue Versuchs-IDs im angehängten Fortsetzungssnapshot; Ereignisse werden gegen diesen aktuellen Snapshot geprüft. Der Job behält die ursprüngliche Run-Bindung in `revision`, während `sourceRevision` die ausdrücklich übernommene Planrevision nennt. Bericht, Todos und technische Completion werden gemeinsam in der Runner-Ereignistransaktion gespeichert, bevor der Erfolg unveränderlich wird. Abbruch vor einem dauerhaften Claim heißt `cancelled/not_started`; Abbruch und Timeout während CLI-Status-/Katalogprüfung brechen auch diese Unterprozesse ab, ohne danach noch eine Modellanfrage zu starten.

Bei einer bewussten Neu-Kopplung den alten Runner beenden, ausschließlich seine alte Maschinenkopplung ersetzen und die neue einmalige Freigabe verwenden. Ein vorhandenes `openrouter.json` getrennt davon behalten. Der Runner übernimmt keine andere Gegenstellenidentität stillschweigend.

## Ressourcenparameter und Pages-Zugang (Runner 1.6.0)

Runner **1.6.0** meldet `reconcile.pagesAccessVersion=1`. Ticket-, Wiki- und Workspace-Parameter eines eigenständigen Remote-CLI-Knotens verwenden die bestehenden Pages-Rechteprüfungen. Das Ticket enthält Schlüssel, Titel, vollständige Beschreibung und Checkliste; die Wiki-Seite ihr vollständiges Markdown. Inhalt und Version werden im privaten Run-Snapshot gepinnt. Das Laufdetail zeigt Parameter, Ressource und Version. Eine spätere Änderung ersetzt den gepinnten Inhalt nicht. Archivierte, gelöschte und nicht sichtbare Ressourcen werden abgelehnt. Workspace-Parameter wählen einen registrierten Remote-Arbeitsbereich desselben Hosts und liefern ausschließlich dessen Namen und Remote-Pfad.

Ab Runner 1.12.0 meldet der bestehende Pages-Zugang zusätzlich Asset-Vertrag v2. PNG, JPEG und WebP bleiben bytegleiche Bildquellen mit echtem MIME-Typ. SVG/HTML/Code und vollständiges UTF-8 werden ausschließlich als Quelle gelesen. PDF nutzt den bestehenden begrenzten Textleser; Auszüge sind ausdrücklich als solche und bei Bedarf als unvollständig markiert. Ohne Textschicht, bei Verschlüsselung oder nicht lesbarem Dokument bleibt das Original mit konkretem Status verfügbar. Beliebige Binärdateien erhalten keinen vorgetäuschten Modellinhalt. Eine sichere SVG-Rastervorschau ist nicht Bestandteil des Dateilesers; verfügbare autorisierte Werkzeuge können eine eigene, getrennt bezeichnete Ableitung erstellen.

Die Übergabe ist lokal wie remote auf **64 Dateien und insgesamt 512 MiB (536.870.912 Bytes) Originalbytes** pro Schritt begrenzt ([Dateiübergabe bis 512 MiB](#dateiübergabe-bis-512-mib-runner-1170)). Ein Original darf höchstens 512 MiB haben. Der Metadaten-/PDF-Auszug-Manifest ist zusätzlich auf 1 MiB begrenzt. Überschreitungen benennen die betroffene Datei und führen nicht zu stiller Kürzung. Jede Übertragung prüft Rechte und SHA-256 erneut. Ticket-Anhänge stammen lokal und remote aus den geprüften Startkopien: spätere neue, geänderte oder entfernte Anhänge erzeugen eine Info-Zeile im Lauf-Log und ändern weder Manifest noch Bytes, auch bei weiteren Versuchen. Wiki- und direkt gebundene Plan-Dateien behalten ihre bisherigen Referenzprüfungen. Die Laufkopien liegen kollisionsfrei als `.pages-assets-<Laufkennung>/<Index>-<Name>` im autorisierten Arbeitsbereich, mit ursprünglichem Namen, Pages-ID, Herkunft, MIME, Größe und Digest im Manifest. Der zufällige Verzeichnisname verhindert parallele Kollisionen. Es werden keine Hostpfade von Pages auf den Runner übertragen. Dateien sind Daten und werden nicht ausgeführt. `read_parameter_file` unterscheidet Modellbild, Quelle, PDF-Auszug und Originaldatei; reine Textmodelle erhalten einen ausdrücklichen Hinweis statt einer behaupteten Bildverarbeitung. Native OpenRouter-Remote-Aufrufe verwenden dieselben Originalbytes und Repräsentationen. Externe Markdown-Bilder bleiben nicht abgerufene Quellen; Codebeispiele lösen keine Downloads aus.

### Dateiübergabe bis 512 MiB (Runner 1.17.0)

Dasselbe Budget gilt für die Dateien, die ein Plan selbst besitzt (Asset-Knoten, Stapel-Dateien): Der Upload nimmt eine Datei bis einschließlich **512 MiB = 512 × 1024 × 1024 Bytes** an, die Übergabe an einen Schritt ebenso. Was darüber liegt, lehnt die Plan-Seite vor dem Senden mit der Meldung des Servers ab; der Server prüft die angekündigte Länge und zählt danach die eintreffenden Bytes mit, schneidet also nie still und speichert nichts. Ticket-/Wiki-Uploads, Chat-Anhänge, Modellinhalte und die von Agenten zurückgegebenen oder heruntergeladenen Dateien behalten ihre eigenen, kleineren Grenzen (`return_asset` und `read_asset`: 10 MiB).

Damit große Dateien Speicher und Modellkontext nicht sprengen, gilt je Schritt ein Speicherbudget von **10 MiB**: Die ersten Dateien innerhalb dieses Budgets werden wie bisher vollständig gelesen und als Modellinhalt angeboten. Jede weitere Datei wird als Strom vermessen (Länge und SHA-256 bei konstantem Speicher) und erreicht den Agenten nur als Originaldatei (`modelContent=too-large-for-model`); lokale CLI-/ACP-Sitzungen erhalten sie als Kopie im Arbeitsbereich, die beim Kopieren gegen die gepinnte Prüfsumme geprüft wird.

Remote liest Pages eine solche Datei einmal von vorn nach hinten und liefert sie in 512-KiB-Blöcken über den Runner-Kanal; die Prüfsumme wird am Ende gegen den gepinnten Wert verglichen, Rechte und Referenzen werden bei jedem Block erneut geprüft. Der Runner schreibt jeden Block sofort auf die Platte (ein Block im Speicher), vergleicht am Ende SHA-256 und entfernt eine fehlerhafte Datei. Runner **1.17.0** meldet dafür `reconcile.pagesAccessVersion=3`; ältere Runner erhalten keine Datei oberhalb des 10-MiB-Speicherbudgets, der Schritt startet dann mit dem Befund `remoteAssetRunner`.

`return_asset` überträgt eine Ergebnisdatei aus genau diesem Workspace über den authentifizierten binären Runner-Kanal an den bestehenden Upload-Dienst. Symlinks, Verzeichnisausbruch, geänderte Dateien, ungültige Prüfsummen und mehr als 10 MiB/64 Ausgaben werden verweigert. Der Agent benötigt passende bestehende Schreib-/YOLO-Rechte und ein tatsächlich verfügbares Bearbeitungswerkzeug; Pica und Read-only erhalten dadurch keine Schreibrechte. `ticketId` oder `pageId`, Dateiname und `operationId` bestimmen das dauerhafte Ziel. Die Operation liefert erst nach dem Commit den echten Downloadlink. Dieselbe Operations-ID mit denselben Bytes/Metadaten liefert dasselbe Ergebnis nach Antwortverlust. `sourceAttachmentId` und `expectedDigest` halten die Herkunft fest; `replace: true` wählt ausdrücklich die nächste unveränderliche Revision und verweigert eine veraltete oder schon ersetzte Quelle. Das Original bleibt erhalten und herunterladbar. Die neue Migration speichert ausschließlich diese Revisionsbeziehung; sie verändert keine alten Migrationen.

Erst bestätigtes Prozessende/Cleanup entfernt die laufgebundenen Workspace-Kopien und das private Laufzeitmanifest. Bereits veröffentlichte Ticket-/Wiki-Anhänge bleiben erhalten. Runner ohne Asset-Vertrag v2 können weiterhin ihre bisherigen Aufgaben ausführen; Asset-Pläne verlangen eine ausdrückliche kompatible Aktualisierung, ohne Ausführung auf dem Pages-Host. Eine hostübergreifende Live-Freigabe bleibt eine gesonderte Integrationsprüfung.

Bei Claude wird für diesen Zugang `--safe-mode` durch leere Einstellungsquellen, deaktivierte Hooks, Skills/Slash-Kommandos und Auto-Memory ersetzt, weil Safe Mode auch den ausdrücklich konfigurierten MCP-Server abschaltet. `--strict-mcp-config` bleibt aktiv; nur die Schrittbrücke wird konfiguriert. Ohne Pages-Zugang bleibt der bisherige Safe Mode erhalten.

Der Runner stellt einen privaten Unix-Socket bereit und startet je CLI einen eigenen schlanken MCP-stdio-Prozess (`pages.mjs`). Seine CLI-Konfiguration enthält ausschließlich Node-/Skript-/Socketpfad und Job-ID. Dieser Prozess leitet Werkzeugaufrufe über den bestehenden authentifizierten Runner-WebSocket an Pages weiter. **Kein persönliches Pages-Token, Passwort, API-Schlüssel oder Login gelangt dafür auf den Remote-Host**, auch nicht als Umgebungsvariable, CLI-Argument oder Datei. Die bestehende Maschinenkopplung des Runners und die separat eingerichteten Remote-CLI-Anmeldungen bleiben eigene Verträge.

Pages hält den Zugang im Arbeitsspeicher für genau einen Run, Schritt und Versuch. Eine nur serverseitig gehaltene Session-Credential verwendet denselben Operationskatalog und dieselben aktuellen Benutzerrechte wie eine lokale CLI: Nur Lesen bietet die Leseoperationen, ausdrücklich gewähltes YOLO die erlaubten Schreiboperationen, einschließlich Ticketstatus und Checkliste. Jeder Aufruf prüft erneut Runzustand, Versuch, Plan-/Projekt-/Remote-Rechte, aktuelle Benutzerrechte und die angebotenen Operationen. Die Zugangsdaten bleiben auf Pages; gespeichert wird dort nur ihr Hash. Runende, Stop und der Abschluss eines pausierenden Schritts sperren den Zugang; seine Laufzeit ist zusätzlich durch das Knotentimeout begrenzt. Ein neuer Pages-Prozess übernimmt keinen alten Zugang. Der Worker überwacht die Erreichbarkeit mit einer Lease und beendet sich nach verlorenem Zugang. Werkzeuge werden nicht über einen Ersatzkanal ausgeführt.

Das Laufdetail protokolliert auf Pages Werkzeugname, validierte Zielreferenz und Ergebnis, ohne Argumente oder Antwortinhalte. Die Diagnose enthält außerdem den aktiven oder geschlossenen Zugang. Die Dateien und Werkzeugprozesse leben höchstens bis zum Ende des Schritts; dadurch bleiben auch bei langen Plänen keine Ressourcen erfolgreicher Vorgänger liegen. Unix-Socket und Laufverzeichnisse sind privat. Wie die bestehende Ausführung ist dies keine Isolation gegen einen bösartigen Prozess desselben Betriebssystemkontos.

Ein älterer Runner erhält für Ressourcenparameter eine konkrete Meldung **„Runner aktualisieren“** mit Knoten und Parameter. Seine bestehenden Textpläne und Script-Ergebnisbindungen bleiben ausführbar. Remote-API-Modelle besitzen keinen CLI-Werkzeugprozess und werden für Ressourcenparameter mit entsprechendem Grund abgelehnt. Gruppen, Schleifen, Browser-MCP und der Arbeitsbereich-Schreibmodus bleiben durch ihre bestehenden Regeln begrenzt. Ein Remote-Ziel wechselt niemals still auf den Pages-Host.

Die bestehende Grenze von 100000 Zeichen für einen Remote-Prompt gilt auch nach der vollständigen Parameterauflösung einschließlich der Knotenanweisung. Überschreitet die vollständige Aufgabe diese Grenze, nennt die Vorbereitung Knoten, beteiligte Parameter und Größenlimit, bevor ein Lauf startet. Inhalte werden nicht gekürzt. Erst zur Laufzeit verfügbare Vorgängerergebnisse werden beim Dispatch mit derselben Meldung geprüft.

Die statischen Pages-Werkzeugverträge liegen gemeinsam unter `definition/AgentTools/`. Runner-Zugang, die Plan-Bridge lokaler Sitzungen (`/api/v1/plan-bridge`) und Pica verwenden dieselben Beschreibungen und Schemata. Pages startet dafür keinen MCP-Prozess.

## OpenCode über ACP (Runner 1.7.0)

Runner **1.7.0** meldet `reconcile.openCodeExecutorVersion=1`. Sein Inventar nennt für OpenCode die Version, die auf dem Host eingerichteten Provider und die nutzbaren Modelle aus `opencode models --verbose` mit OpenCodes eigenen Angaben (Status, Ausgabemodalitäten, Tool-Aufrufe, Preis 0, Varianten als Effort-Stufen). Pages wendet darauf denselben globalen Modellfilter an wie lokal: nur aktive Modelle mit Textausgabe ohne Bild-, Video- oder Audioausgabe; Agent-Knoten zusätzlich nur Modelle mit Tool-Aufrufen. Die Klassifikations- und Moderationsmodelle (`openai/gpt-oss-safeguard-20b`, `meta-llama/llama-guard-4-12b`) blendet die Modellauswahl nach ihrer exakten ID aus, weil kein Katalog den Zweck eines Modells nennt. Der Agent-Plan zeigt genau diese Modelle des Ziels als `HOST / ARBEITSBEREICH / opencode · Provider · Modell`, auch wenn die lokale Instanz für ihren Provider keinen Schlüssel hat. Lokaler und Remote-Katalog sowie die OpenCode-Versionen sind getrennt; Unterschiede sind kein Fehler.

OpenCode nutzt auf dem Host ausschließlich die dort eingerichteten Provider und Schlüssel. **Pages überträgt keine Schlüssel, Tokens oder Anmeldungen.** Der Runner startet OpenCode nur mit `OPENCODE_DISABLE_AUTOUPDATE=1`, `autoupdate=false` und `share=disabled`; die vorhandene OpenCode-Installation des Hosts wird nicht verändert.

Weicht die OpenCode-Version von der geprüften **1.18.34** ab, prüft der Runner den ACP-Vertrag ausdrücklich und ohne Modellaufruf: Handshake (`initialize`), Agent-Kennung `OpenCode` mit derselben Version, Protokoll 1 und die Sitzungsauswahl für Modell und Modus (`session/new`). Das Ergebnis (`verified`, `compatible` oder `incompatible` mit Grund) steht in Einstellungen → Agents an der Runner-Zeile und in der Remote-Statusanzeige des Plans. Ein inkompatibler Host bietet keine OpenCode-Modelle an; ein gespeicherter Knoten nennt den Grund und startet nicht. Geprüft am 25.10.2026: OpenCode **1.19.4** auf dem Testhost ist **kompatibel** (Handshake, Agent-Kennung, Protokoll 1, Modell- und Modusauswahl).

Ein OpenCode-Knoten läuft im Worker als eigene ACP-Sitzung (`opencode.mjs`): Modus `pages-read-only` oder `pages-yolo` mit denselben nativen Regeln wie lokal; das exakte Modell und die gespeicherte Effort-Stufe werden vor dem Prompt gesetzt und bestätigt. Eine abgelehnte Auswahl beendet den Knoten mit `plan_model_unavailable` bzw. `plan_reasoning_unsupported`, nie mit einem anderen Modell. Mit Pages-Zugang erhält die Sitzung nur die Schrittbrücke (`pages.mjs`) als stdio-MCP-Server. Fehler kommen als stabile Codes (`event.result.failureCode`) zurück, etwa Anmeldung, Kontingent, Modell, Ratenlimit oder der abgelehnte kostenlose Zen-Tarif; Anbietertexte verlassen den Host nicht.

Ein älterer Runner meldet OpenCode nur mit Version. Pages zeigt dann **„Runner aktualisieren: OpenCode über ACP und sein Modellkatalog benötigen Runner 1.7.0 oder neuer.“** und blockiert OpenCode-Knoten mit `remoteRunnerUpdate`; Codex-, Claude- und Script-Knoten bleiben unverändert ausführbar.

## Remote-Live-Verlauf und Zuschauer (Runner 1.8.0)

Runner **1.8.0** meldet `reconcile.liveHistoryVersion=1`. Pages erneuert nur aus der geöffneten Planansicht eine flüchtige Zuschauer-Lease von höchstens **30 Sekunden**. Beim Öffnen werden vollständige aktuelle Ansichten sofort gelesen und der Runner wird sofort um Fortschritt gebeten. Danach fragen die Browser-Hooks alle **2 Sekunden**; unveränderte autorisierte Ansichten beantworten sie mit ETag/304 ohne Nutzlast. Nach dem Verlassen laufen keine Planabfragen dieses Editors weiter. Mehrere Tabs oder Personen erneuern dieselbe Plan-Lease; spätestens 30 Sekunden nach dem letzten Signal verfällt sie auch ohne Abmeldung. Bei einem erneuten Kanalabgleich werden noch gültige Zuschauer erneut gemeldet. Rechte werden vor jedem Browserabruf geprüft. Auch der bestehende 15-Sekunden-Katalogabgleich prüft nur einen bedingten Änderungsmarker: Sein ETag stammt aus dem autorisierten Seitenkontext ohne Lauf-/Kontrollfortschritt. Unveränderter Kontext liefert 304 ohne Katalog oder Routerzustand; nur echte Änderungen und Fensterfokus laden die Seite neu. Das erhält die Aktualisierung von Quellen, Arbeitsbereichen, Planliste und Rechten, ohne unveränderte vollständige Kataloge pro Takt zu übertragen.

Der Runner prüft Fortschritt je Plan beobachtet alle **2 Sekunden**, unbeobachtet mit aktivem Job alle **15 Sekunden**, ohne aktive Jobs alle **60 Sekunden**. Ein neuer Dispatch beansprucht seinen dauerhaften Job sofort. Unveränderte Fortschritte erzeugen keine Ereignisnachricht. Die kleinen Heartbeats bleiben unabhängig davon alle **15 Sekunden**; die bisherige Offline-Grenze von **45 Sekunden** bleibt bestehen. Ein endgültig geschlossener Kanal wird sofort als offline geführt. Ein Taktwechsel beendet keinen Worker und wiederholt keinen Claim.

Seit Runner **1.9.0** bleiben die obigen Beobachtungs- und Heartbeat-Takte erhalten. `exec --json` (Codex), `stream-json` (Claude) und die verifizierte OpenCode-ACP-Sitzung liefern öffentliche Agent-Nachrichten, Werkzeugereignisse und Pläne. Vollständige öffentliche Textfelder werden vor der Aufteilung redigiert. Gedanken, Account-/Anmeldemetadaten und rohe Diagnostik verlassen den privaten Runner nicht.

Ein Paket enthält weiterhin höchstens **16 Ereignisse / 32 KiB**. Pro Job bleibt genau ein unbestätigtes Paket dauerhaft gespeichert. Der Kanal begrenzt einzelne Nachrichten auf 2 MiB, ausstehende Sendebytes auf 4 MiB und die Empfangsqueue auf 32 Aufgaben; bei Überlast wird aus bestätigten Positionen abgeglichen. Ein neuer Kanal wartet auf das Ende laufender Journalwrites des alten Kanals. Pages bestätigt erst nach der Transaktion für Ereignisbeleg, Session-Journal und Runner-/Plan-Checkpoint. `historyCursor` nummeriert Ereignisse ohne 2.000-Ereignis-Abbruch; `historyLength` fixiert beim Abschluss die noch nachzuliefernde Anzahl. Spätere Pakete verändern ausschließlich den Verlauf, niemals Ergebnis oder Erfolgscheckpoint. Nach einem verlorenen ACK wird derselbe Beleg bestätigt oder der bestätigte Stand abgeglichen. Ein neuer Agent wird dadurch nicht gestartet.

Die bisherigen 2.000 aktuellen `agent_session_events` bleiben ein kurzer Bestand für vorhandene Leser. Neue öffentliche Verläufe liegen zusätzlich als **4-MiB-Zielchunks** in `agent_session_history_chunks` (Migration 076), atomar mit denselben Belegen. Ganze JSON-Ereignisse bleiben zusammen; ein Chunk ist deshalb höchstens 4.194.304 Bytes groß und kann um eine Ereignislänge kleiner sein. Versuch, Launch, Sequenz, Byteposition und SHA-256-Kette sind gebunden. Alte Daten behalten ihren tatsächlichen `retainedFrom`-/Legacy-Hinweis; fehlende historische Ausgabe wird nicht erfunden.

Neue CLI-Nodes benötigen ausdrücklich Runner **1.9.0**, `reconcile.outputJournalVersion=2` und die passende Pages-Version. Alte Runner werden in den Einstellungen als eingeschränkt angezeigt und mit `plan_runner_update_required` abgewiesen; gespeicherte Jobs und alte Verläufe bleiben lesbar. Ein neuer Runner lehnt eine Pages-Gegenstelle ohne Chunk-Fähigkeit ab. Aktualisieren und Neustarten erfolgen über den unten beschriebenen Paketvertrag; es gibt keinen lokalen Ausführungs-Fallback. OpenCode ist jetzt auch an den öffentlichen Live-Verlauf angebunden. API- und Script-Ergebnisgrenzen bleiben separat.

Abbruchwiederholungen werden im Kanal auf höchstens einen Befehl je zwei Sekunden zusammengefasst; die erste Anforderung bleibt sofortig. Eine vorhandene private Abbruchdatei wird nicht erneut geschrieben. Beim erneuten Verbinden warten Zugriffsanfragen auf den abgeschlossenen Wiederabgleich, innerhalb ihrer bisherigen 20-Sekunden-Anfragefrist. Geschlossene Kanäle starten keine späteren Poll-/Heartbeat-Timer mehr. Die bestehenden Prozessgruppen, Claims, Sicherheitsprüfungen und die Bestätigung nach dem DuckDB-Checkpoint bleiben maßgeblich. Der bestehende kleine Pages-Zugangs-Lease eines aktiven CLI-Schritts bleibt unabhängig vom Fortschrittstakt erhalten.

Nach dauerhaftem Schreiben eines terminalen Ergebnisses weckt der Worker den Transport einmal über den bereits privaten lokalen Unix-Socket (`job-completed`). Diese Nachricht benennt nur die eigene Job-ID; der Transport liest den unveränderten Ergebnisbeleg selbst. So dürfen wichtige Abschlüsse sofort übertragen werden, während gewöhnlicher Fortschritt im 2-/15-/60-Sekunden-Takt bleibt. Ein fehlender lokaler Hinweis ist unschädlich: Der nächste reguläre Takt bzw. Wiederabgleich liest denselben dauerhaften Beleg. Es entsteht kein neuer Server-Endpunkt und kein neues Persistenzformat.

## Fortlaufende Ausgabe und getrenntes Ergebnis (Runner 1.9.0)

Der private Jobordner enthält `history/raw/` und die öffentliche Projektion `history/events/`. Rohpakete werden in ihrer Empfangsreihenfolge mit Kanal, Länge und Datensatzsequenz gerahmt. Rohchunks enthalten genau **4.194.304 Bytes**, bis auf den letzten Teil. Je Strom ist höchstens ein Datendeskriptor offen. Die Dateischreibvorgänge behandeln Teilwrites und üben über eine Writable mit zwei Paketen Backpressure auf beide Prozesspipes aus. Es gibt keinen vollständigen stdout-/stderr-String und keinen kumulativen Roh-Ausgabe-Abbruch.

Ein Chunk wird synchronisiert, abgeschlossen und umbenannt; Indexdateien werden synchronisiert und atomar veröffentlicht. Beim laufenden Teil bezeichnet der Index nur einen bestätigten Präfix. Ein Crashrest jenseits davon, ein unvollständiger gerahmter Datensatz, fehlende/ungeordnete Chunks und falsche Hashes sind unterscheidbar. Die Besitzbindung umfasst Run, Schritt, Versuch, Job und Launch. Verlust eines Workers ohne Exitbeleg bleibt `lost`. Ein History-Lesefehler erzeugt einen ausdrücklichen Fehlerhinweis; er wird nicht als vollständiger Verlauf dargestellt.

Die Einzelgrenzen sind eigenständig: **8 MiB UTF-8 pro CLI-/ACP-Zeile** (`event_limit`, lokal `acp_output_overflow`; eine lokal zu große ausgehende Promptnachricht wird vor dem Schreiben mit `acp_input_too_large` abgelehnt), **1 MiB pro zusammengesetzter OpenCode-/lokaler Recorder-Nachricht**, höchstens **64 KiB für das finale Remote-Ergebnis** (`result_limit`; bei alten unversionierten Aufträgen einschließlich des früheren Herkunftsvorspanns) und **200.000 Zeichen für eine lokale finale ACP-Antwort** (`acp_result_limit`). Der redigierte stderr-Schwanz hält höchstens 16.384 Zeichen und verbraucht kein finales Ergebnisbudget. Öffentliche Ereignisse haben höchstens 4.000 UTF-8-Bytes; große erlaubte Remote-Textfelder werden nach vollständiger Redigierung in fortlaufende Ereignisse zerlegt. Lokale bestehende Einzelereignisse behalten ihren ausdrücklichen Kürzungshinweis. Deduplizierung hält nur 64 Fingerabdrücke; lokale aktive Werkzeugtitel sind auf 512 begrenzt. Lokale native Reads warten auf die Verarbeitung der jeweiligen ACP-Mitteilung und die Journalwrites; ein Schreibfehler beendet den betroffenen Versuch.

Codex bindet die letzte Agent-Antwort an `turn.completed` und die native Thread-ID; neue Werkzeugaktivität entwertet eine vorherige Zwischenantwort. Claude verwendet ausschließlich seinen terminalen `result` mit Erfolgssubtyp und nativer Session-ID. OpenCode verwendet ausschließlich den bestätigten ACP-`session/prompt`-Abschluss und dessen Stopgrund; ein ähnlich aussehender CLI-JSON-Stream genügt nicht. Session-ID, Status, berichtete Usage sowie Terminal- und Antwort-Digest sind separat gespeichert. Widersprüchliche oder fehlende Terminalbelege, Prozessabbruch und unbestätigter Closeout sind kein Erfolg. Bei neuen versionierten CLI-Aufträgen erhalten nachfolgende Nodes den redigierten Ergebnistext ohne Herkunftsvorspann; Logs werden nicht hineinkopiert. Bereits zugestellte unversionierte Aufträge behalten das frühere Format und geben es nach dem Upgrade nicht als erfolgreichen Datenwert frei.

Bei einem Remote-OpenCode-Auftrag speichert Pages den gesendeten Prüfvertrag
einschließlich der gebundenen Ticketanforderungen vor dem Dispatch. Nach
bestätigtem Closeout prüft Pages den `pages-report` und die aktuell mit den
Rechten des Ausführenden lesbaren Ticketlisten, bevor ein Erfolgs-Checkpoint
entsteht. Ein unvollständiger Bericht, nicht lesbare Anforderungen, ein fehlender
historischer Vertrag oder Verlust der ausführenden Engine gibt keinen Nachfolger
frei. Die tatsächliche Prozessausgabe und der Closeout bleiben diagnostizierbar;
der Lauf wird nicht automatisch erneut gestartet.

Der vorgesehene Weg für das Ergebnis ist das MCP-Werkzeug `report_step_result`,
das die Runner-Brücke wie jedes Werkzeug zu Pages weiterleitet. Pages hält das
Ergebnis je Versuch in `agent_plan_step_reports`, damit es einen Pages-Neustart
während des Remote-Auftrags übersteht, und bevorzugt es vor dem Text. Der
`pages-report` bleibt als Rückfall, auch für ältere Runner.

Die Konsole liest zunächst ein aktuelles Fenster und hält höchstens **150 Ereignisse** in Zustand und DOM. Frühere Abschnitte kommen per exklusivem `before`-Cursor; SSE-Reconnect verwendet den letzten bestätigten Sequenzwert. Manuelles Lesen oder Textauswahl hält das Fenster fest. „Neueste Ausgabe verfolgen“ springt wieder zum Ende. Laden, Retention und Lesefehler werden angezeigt. Der Download unter dem bestehenden Session-Pfad (`/download`) liest höchstens 32 öffentliche Ereignisse je Pull aus den Chunks. Er bildet keinen vollständigen JSON-String oder Browser-Blob. Jede Seite prüft die aktuellen Run-/Ressourcenrechte erneut; private Rohchunks und deren Indizes haben keinen Browser-Endpunkt.

Keine feste Gesamtausgabegrenze bedeutet **keine unendliche Platte**. Vor einem neuen privaten Chunk prüft der Runner 4 MiB Platz plus 8 MiB Reserve; ENOSPC, EDQUOT, EACCES, EROFS und EIO sind Fehler mit erhaltenem bestätigtem Präfix. Pages-Schreibfehler lassen die Transaktion zurückrollen und halten das ACK zurück; der Runner behält den Beleg. Abgeschlossene Chunks gehören weiterhin zum jeweiligen Job-/Run-Lebenszyklus; die Projektlöschung entfernt auch dessen öffentliche Chunks. Es werden keine fremden Läufe oder Dateien zur Platzbeschaffung gelöscht. Für isolierte Nachweise kann `PAGES_RUNNER_DIRECTORY` einen neuen absoluten privaten Runnerordner wählen; der Standard bleibt `~/.config/pages-runner`.

## Remote-Kommunikation, parallele Läufe und Stop (Runner 1.10.0)

Runner **1.10.0** bleibt im Wire-Protokoll v1 und meldet zusätzlich `reconcile.communicationVersion=1` und `runnerVersion`. Pages antwortet im Abgleich ebenfalls mit `communicationVersion=1`. Ein Runner 1.10 lehnt eine Pages-Gegenstelle ohne diesen Vertrag ab und endet mit Status 78, den systemd nicht neu startet. Ein älterer Runner bleibt verbunden; seine vorhandenen Jobs werden weiter abgeglichen und können gestoppt werden. Neue Remote-Starts verweigert Pages aber mit `remoteRunnerUpdate` am Knoten bzw. `plan_runner_update_required`. Einstellungen → Agents zeigt für einen solchen Runner die gemeldete Version und den Upgradehinweis.

### Identitäten und Diagnose

Ein Remote-Schritt ist über Run, Schritt, Versuch (`attemptId`), Job, Runner-Sitzung und Verbindung gebunden. Die Planansicht des Ausführenden zeigt diese IDs mit dem zuletzt bestätigten Jobzustand. Sie zeigt außerdem den Verbindungszustand (`connected`/`lost`), den letzten bestätigten Kontakt und die letzte Worker-Bestätigung (`observedAt`). Ein offener Socket gilt nicht als Beweis für einen gesunden Prozess. Bleibt die Worker-Bestätigung eines laufenden Jobs länger als **45 Sekunden** aus, heißt der Prozesszustand „unbekannt“, auch bei verbundener Leitung. Ein Kontaktverlust beweist weder Fortsetzung noch Ende eines Prozesses.

### Katalog und Interpreterprofile

Der Runner meldet Interpreter und CLI-Werkzeuge als einen atomaren Katalog mit fortlaufender `generation`, `checkedAt` und getrennten Vollständigkeitsangaben für Interpreter und Werkzeuge (Nachricht `catalog`, Antwort `catalog-ack`). Pages speichert ihn im Runner-Zustand in DuckDB; ein Verbindungsabbruch löscht ihn nicht. Eine ältere oder wiederholte Generation ersetzt keinen neueren Stand. Liegt die Generation des Runners hinter Pages, etwa nach einer wiederhergestellten `config.json`, übernimmt der Runner beim Abgleich die bekannte Generation. Eine unvollständige Meldung behält bekannte Profile. Erst eine vollständige Meldung ohne das Profil kennzeichnet es als entfernt.

Interpreter werden nach jeder Registrierung und danach alle **5 Minuten** neu geprüft. Die CLI-Werkzeuge werden nach der Registrierung geprüft (Ergebnis 10 Minuten zwischengespeichert) und sonst nur über „Inventar aktualisieren“. Periodisch laufen also keine Anmelde- oder Modellkatalogabfragen. Ein Katalog gilt für Starts als aktuell, wenn er vollständig und jünger als **10 Minuten** ist; das ist die doppelte Refresh-Frist. Ein Script-Profil zeigt einen der Zustände aktuell, „Runner vorübergehend nicht erreichbar“, „Inventar veraltet oder unvollständig“, „entfernt“ oder „Runner 1.10 erforderlich“. Die zugehörigen Knotenbefunde sind `remoteOffline`, `remoteCatalogStale`, `remoteInterpreterRemoved` und `remoteRunnerUpdate`. Editor, Startprüfung und Dispatch lesen denselben Katalog. Vor dem Start prüft der Worker Pfad und SHA-256 des Interpreters erneut; ein Wechsel endet mit `plan_script_interpreter_unavailable`, ohne Ersatz-Host oder lokalen Fallback. `read_plan_control` nennt bei `plan_invalid` jeden betroffenen Knoten mit Grund (`issues`).

### Parallelität, Warteschlange und Konflikte

Jeder Job hat eigenen Claim, Worker, Prozessgruppe, Journal, Ergebnis und eigene Stop-Datei. Es gibt keinen globalen „aktuellen Run“. Je OS-Konto und Host laufen höchstens **4 Jobs** gleichzeitig. Die Grenze gilt für alle Runner dieses Kontos und begrenzt CPU-, Datei- und Prozesslast, ohne drei parallele Prüfläufe auszuschließen. Die Reservierungen liegen in `~/.local/state/pages-runner-admission` (`PAGES_RUNNER_ADMISSION_DIRECTORY` für isolierte Prüfungen) und werden über `flock` vergeben. Eine Reservierung wird erst entfernt, wenn der ursprüngliche Worker nicht mehr lebt und sein Closeout bestätigt ist; unbekannte oder unbestätigte Zustände bleiben gesperrt. Pages selbst begrenzt Remote-Schritte nicht mehr über seine zwei lokalen Ausführungsplätze für Scripts und API-Agenten. Diese Plätze ließen früher zwei lange Remote-Läufe alle weiteren Remote-Läufe ohne Grund warten; jetzt wartet ein Remote-Job nur noch auf dem Host, mit Grund. Startet ein zweiter Lauf auf demselben Arbeitsbereich, lehnt Pages ihn vor jeder Runner-Zulassung mit `plan_workspace_conflict` ab. Überlappende Arbeitsbereiche derselben Verbindung lassen sich gar nicht registrieren.

Ein wartender Job bleibt `queued` und nennt seinen Grund: `capacity` (alle Plätze belegt) oder `workspace`. `workspace` bedeutet, dass ein laufender Job ein überlappendes kanonisches Arbeitsverzeichnis oder denselben Git-Branch desselben Repositorys nutzt. Unabhängige Workspaces laufen parallel. Wartende Jobs werden reihum erneut geprüft und behalten Versuch und Befehl; eine strenge FIFO-Reihenfolge garantiert der Runner nicht. Kann der Host die Reservierung selbst nicht ausführen, endet nur dieser Job mit `plan_runner_admission_failed`; der Kanal bleibt bestehen. Ein Script erhält als Prozessgrenze (`RLIMIT_NPROC`) die aktuelle Thread-Zahl des Kontos plus 256. Die frühere feste Grenze von 128 zählte alle Threads des Kontos; sobald parallele Agenten liefen, scheiterte jeder `fork` eines Scripts mit Exitcode 254.

Im Runner umgehen Heartbeats und Stop-Befehle die serielle Empfangskette und werden auch unter Ausgabelast sofort verarbeitet. Pages beantwortet Heartbeats außerhalb der Checkpoint-Kette; eine Stop-Absicht speichert es in derselben seriellen Schreibfolge wie Ereignisse, die je Verbindung auf 32 wartende Nachrichten begrenzt ist. Ereignisse werden reihum über die Jobs gesendet. Ein unbestätigtes Ereignis wird alle **2 Sekunden** erneut gesendet und von Pages über Sequenz, Ereignis-ID und Digest dedupliziert. Wiederholte `dispatch`-Nachrichten derselben Job-ID mit gleichem Befehl erzeugen keinen zweiten Worker; der dauerhafte Claim (`mkdir`) bleibt die einzige Startstelle. Ein Runner-Fakt zu einem in Pages bereits abgeschlossenen Plan-Schritt wird bestätigt und als `runner.plan_event.settled_step` protokolliert. Er verändert den Plan nicht und blockiert die Ereignisse anderer Läufe derselben Verbindung nicht mehr.

### Fristen

| Frist                                        | Wert                                          | Grund                                                                  |
| -------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Heartbeat (beide Richtungen)                 | 15 s                                          | kleines Lebenszeichen unabhängig von Ausgabe                           |
| Offline-/Kanalfrist                          | 45 s                                          | drei verpasste Heartbeats                                              |
| Worker-Bestätigung eines stillen Laufs       | 15–30 s                                       | unbeobachteter Takt 15 s, unveränderte Bestätigung höchstens alle 15 s |
| Prozesszustand „unbekannt“                   | 45 s ohne Worker-Bestätigung                  | mindestens eine verpasste Bestätigung Puffer                           |
| Wiederholung eines unbestätigten Ereignisses | 2 s                                           | zeitnahe Zustellung nach ACK-Verlust                                   |
| Katalog-Refresh / Katalog-Gültigkeit         | 5 min / 10 min                                | ein verlorener Refresh macht keinen verbundenen Runner veraltet        |
| Stop-Prüfung im Worker                       | 250 ms                                        | zeitnahe Reaktion ohne Kanal                                           |
| Prozessende nach Stop                        | TERM, 2 s, dann KILL                          | kontrolliertes Ende nur eigener Prozesse                               |
| Reconnect                                    | 1 s × 2ⁿ, höchstens 60 s, plus bis 1 s Zufall | begrenzte Rate, keine Gleichzeitigkeit vieler Runner                   |
| Pages-Zugangsanfrage eines Workers           | 20 s                                          | bestehende Frist                                                       |

Der Runner verbindet sich dauerhaft neu und gibt nicht nach einer festen Zahl von Versuchen auf. Begrenzt ist die Rate. Pages beendet bei einer neuen Verbindung den alten Socket. Nachrichten und späte Antworten eines alten Sockets steuern keinen neueren Abgleich (`isCurrent`, Socketvergleich im Runner).

### Stop

Stop prüft serverseitig Ausführenden, Run und Bearbeitungsrecht; eine bloße Plan-Lesefreigabe genügt nicht. Pages speichert die Stop-Absicht (`cancellation.requestedAt`) zuerst am ursprünglichen Job im Runner-Zustand und stellt sie dann mit Job-, Sitzungs- und Versuchs-ID zu. Bei getrenntem Runner bleibt die Absicht gespeichert. Nach dem Wiederabgleich wird sie vor jeder Warteschlangenzulassung zugestellt. Der Runner bestätigt den Empfang (`receivedAt`) in einer eigenen Datei `jobs/<job>.cancel.json`. Ein wartender Job endet dann ohne Worker als abgebrochen. Ein laufender Worker beendet die Prozessgruppe seines eigenen Kindprozesses und die mit seiner Job-Markierung versehenen Prozesse (TERM, 2 s, KILL). Andere Jobs und deren Kinder sind nicht betroffen. Die Oberfläche trennt die Zustände „angefordert und gespeichert“, „vom Runner empfangen“, „beendet, Bereinigung bestätigt“ und „abgebrochen, Bereinigung nicht bestätigt“. Ohne Runner-Bestätigung zeigt sie keinen erfolgreichen Stop.

Ein Run, der einen Pages-Neustart wegen eines noch laufenden Remote-Jobs überdauert, gehört keiner Engine mehr. Stop beendet seine offenen Knoten ohne Start und stellt die Stop-Absicht an jeden Remote-Versuch zu. Der Run wird `cancelled`, sobald der Runner das Ende jedes Versuchs meldet, oder sofort, wenn keiner mehr läuft. Ohne Stop schließt ein solcher Run ab, sobald kein Schritt mehr läuft: nach einem Neustart oder Absturz wie ein unterbrochener Lauf (`failed`, Wiederherstellung „unterbrochen“, fortsetzbar). Das geschieht mit dem letzten Runner-Fakt oder, wenn die Jobs schon vorher endeten, beim nächsten Pages-Start. Es gibt keinen Ersatzstart. Ein geordnetes Herunterfahren von Pages bricht laufende Remote-Jobs weiterhin ab, wie bisher. Die Stop-Absicht bleibt dabei gespeichert und wird nach dem Neustart zugestellt; vorher blieb ein solcher Lauf dauerhaft in „Stoppt …“ mit gesperrten Bedienelementen. Ist der Host nicht erreichbar oder abgestürzt, bleibt der Stop ausstehend. Sichere nächste Schritte sind dann: Runner wieder verbinden oder den Host prüfen. Pages beendet nie pauschal Runner- oder CLI-Prozesse und löscht keine Arbeitskopie.

### Paketierung, Upgrade und Rollback

Die Runner-Dateien unter `scripts/runner/` werden beim Pages-Build in das Setup-Artefakt eingebettet (`RunnerSetupService`, Platzhalter in `scripts/pages_setup.sh`). Neu sind `jobs.mjs`, `admission.mjs`, `interpreters.mjs` und `processes.mjs`. Das Artefakt ist größer als 128 KiB (Base64 254 KB), die Linux-Grenze für ein einzelnes Kommandoargument. Pages überträgt es deshalb in Teilen von 64 KiB in eine eindeutig benannte Upload-Datei und prüft dann wie bisher SHA-256 und `bash -n`, bevor es atomar ersetzt; die Upload-Datei wird immer entfernt. Vorher scheiterte die Übertragung schon bei Runner 1.9.0 mit `E2BIG`. Ein Runner 1.10 kommt daher immer aus einer Pages-Version mit demselben Vertrag. `node ~/.local/share/pages-runner/runner.mjs --version` meldet `pages-runner 1.10.0`.

1. Pages aktualisieren. Verbundene ältere Runner melden danach „Runner 1.10 erforderlich“; ihre laufenden Jobs werden weiter abgeglichen.
2. Je Verbindung abwarten, bis keine Remote-Läufe mehr aktiv sind, oder sie stoppen. Ein Neustart des Runner-Dienstes beendet auch seine Worker (systemd-Standard `KillMode`); solche Jobs erscheinen danach als `lost` und werden nicht automatisch neu gestartet.
3. In Einstellungen → Agents „Setup“ wählen (Übertragung und Prüfung, kein Start). Das Skript dann über Arbeitsverzeichnis → Verbindung → „Runner einrichten“ starten oder, wenn dort „Bereits installiert“ steht, in „Konsole öffnen“ mit `~/pages_setup.sh` ausführen. In Phase 8 die vorhandene Kopplung behalten. Danach den Runner ausdrücklich neu starten (`systemctl restart pages-runner…`, supervisord bzw. Hintergrundprozess entsprechend). Version und Upgradehinweis in den Einstellungen prüfen.

Rollback: Pages auf die vorige Version zurücksetzen und den Runner über deren Setup neu installieren. Ein Runner 1.10 verweigert eine ältere Pages-Gegenstelle („Pages does not support Runner 1.10 communication; upgrade Pages explicitly.“) und endet mit Status 78. Es gibt keine Datenbankmigration. Gespeicherte Plan-Läufe behalten das Format der Vorversion: Warte-, Beobachtungs- und Stop-Fakten liegen nur im Runner-Journal und werden beim Lesen ergänzt. Ältere Versionen verwerfen beim Lesen des Runner-Zustands die zusätzlichen Felder (`catalog`, `cancellation`, `queueReason`, `observedAt`). Ein noch nicht zugestellter Stop geht dabei verloren; nach einem erneuten Upgrade meldet der Runner seinen Katalog wieder. Die Dateien `jobs/<job>.cancel.json` und `~/.local/state/pages-runner-admission` ignorieren ältere Runner.

## Verbindlicher Stop und getrennte Historienübernahme (Runner 1.11.0)

Neue Ausführungen benötigen zusätzlich `executionLeaseVersion: 1`. Ältere Runner
werden weiter abgeglichen, nehmen aber keine neuen Aufträge an. Das Setup enthält
jetzt auch `revocation.mjs`; Installation und Neustart des Runners sind weiterhin
explizite Administrationsschritte. Ein Versionswechsel setzt weder Kopplung noch
Jobs, Ergebnisse oder Historie zurück.

Pages bestätigt ein Historienpaket erst nach einer dauerhaften Transaktion für
Kontrollzustand, Ereignisbeleg und vollständiges Paket in
`runner_history_recovery` (Migration 077). Die Übernahme ins öffentliche Archiv
läuft außerhalb der Kontrollwarteschlange. `history-deferred` bezeichnet die
nachgewiesene dauerhafte Verwahrung mit noch ausstehendem Archivimport; es ist
kein erfolgreicher Archiv-ACK. Die Oberfläche zeigt die Zahl ausstehender Pakete.
Runner 1.11 versteht diesen Beleg; ein älterer Runner mit einem solchen Fehler
muss aktualisiert werden und behält bis dahin sein Pending-Paket. Ein gesunder
Archivimport erhält weiterhin `ack`.

Pro Job wird ausschließlich das älteste ausstehende Paket übernommen. Erfolgreiche
Pakete führen nach 250 ms zum nächsten Import, fehlgeschlagene Köpfe frühestens
nach 30 s. Andere Jobs können weiter importieren. Nach Pages-Neustart wird die
Wiederherstellung auch ohne Runner-Reconnect aufgenommen. Die ursprünglichen
Pakete bleiben erhalten. Diagnosefelder sind erlaubte Feldpfade, Fehlercode,
erwarteter Typ, Vertragsversion und Run-/Attempt-/Job-Korrelation; Werte,
Historientexte und rohe Zod-Meldungen werden nicht protokolliert.

Ein gültiger Wire-Text mit 4.000 Zeichen kann durch Redaktionsmarker wachsen.
Das Archiv erlaubt deshalb begrenzt 8.000 Zeichen; das Wire-Limit bleibt 4.000.
Dies behebt einen lokal reproduzierten Fehler, beweist aber nicht das verletzte
Feld der produktiven NAS-Pakete.

Stop bleibt an Job, Run, Attempt und Runner-Session gebunden. Pages speichert
zuerst den Widerruf und prüft ihn auch in der Dispatch-Transaktion. Reconciliation
spielt Widerrufe vor jeder Zulassung ab. `stop-result` übermittelt die
Prozessbereinigung unabhängig vom sequenzierten Historienkanal. Ein bestätigter
Abschluss wird durch spätere schwächere Nachrichten nicht zurückgenommen.

Auf Linux erhält sicher zugeordnete Arbeit TERM, nach 2 s zwingend KILL. Weitere
3 s dienen der Exit-Prüfung. Der Runner verfolgt Gruppen, markierte Prozesse und
beobachtete Nachkommen; PID-Identitäten enthalten Boot-ID und Start-Ticks.
Vor dem Spawn wird die Dispatcher-Abstammung mit diesen Identitäten dauerhaft
gesichert. Ein unlesbarer Prozess in einem nachweislich unabhängigen, schon
vorher bestehenden Zweig blockiert die Bereinigung nicht. Ohne diesen Beleg
bleibt die Prozesslage unbekannt.
Zombies zählen nicht als lebende Arbeit. Unlesbare relevante Prozesse,
Signalfehler und nicht sicher zuordenbare lebende Legacy-Wurzeln ergeben einen
fehlgeschlagenen Abschluss mit `process_scan_unavailable`, `signal_denied`
oder `exit_timeout`. Unabhängige Prozesse werden nicht signalisiert.
Dies ist keine Sicherheitsgrenze gegen absichtliches Entfernen der Markierung
und unbeobachtetes Reparenting; ohne stärkere Host-Containment-Mechanik darf eine
solche Ausführung nicht als vollständig eingegrenzt bewertet werden.

Authentifizierter Kontakt erneuert eine bootgebundene monotone Ausführungslease
von 45 s. Der Worker prüft sie alle 250 ms; der Transport überwacht sie unabhängig
von der Ereignisübernahme jede Sekunde. Abgelaufene Arbeit wird lokal dauerhaft
widerrufen. Reconnect erneuert die Lease erst nach dieser Prüfung. Eine bereits
beendete Ausführung wird nie automatisch neu gestartet. Terminale lokale
Benachrichtigungen warten höchstens 500 ms; das Ergebnis ist vorher dauerhaft
abgelegt. Betriebssystem-Stillstand, gesperrte Signale und gleichzeitig angehaltene
Transport- und Worker-Prozesse sind dadurch nicht physisch beherrschbar.

Nach 60 s ohne bestätigten Stop beendet Pages den betreffenden Schritt als
`plan_stop_unconfirmed`; unbekannte Remote-Reste behalten ihre Reservierungen.
Offline bedeutet niemals bestätigt beendet. Später belegte Bereinigung darf die
Reservierung freigeben, aber keinen beendeten Run wieder starten. Eine autorisierte
Recovery prüft Rechte, Revision und Prozessfreiheit. Release kann einen nicht mehr
von einer Engine geführten gestoppten Waisenlauf abschließen; Entscheidung,
Terminalisierung und Freigabe werden zusammen transaktional geschrieben. Eine
falsche Revision wird vor Bereinigungsaktionen und erneut beim Commit abgewiesen.
Verlauf, Ergebnisse, Arbeitskopien und Kopplung werden nicht gelöscht.

Die begrenzten isolierten Befunde und offenen NAS-/Provider-Kriterien stehen in
[remote acceptance notes](./PAGE-169.md). Sie sind keine allgemeine Remote-Zuverlässigkeitsgarantie.

Neue Ableitungen können `sourceType` (`ticket`, `wiki`, `agent`) mit `sourceAttachmentId` und `expectedDigest` angeben, wenn Herkunft und Ziel verschieden sind. Der Server autorisiert die Quelle separat und liefert `sourceType`/`sourceLink` zurück. Explizite Ersetzungen bleiben auf den gewählten Anhang und dessen Ziel beschränkt. PDF-Auszugstext wird ausschließlich vorübergehend übertragen und nicht im öffentlichen Ressourcenmanifest gespeichert.

## Getrennte CLI-Ergebnisse (Runner 1.13.0)

Neue Remote-CLI-Aufträge verlangen beim Start den vom verbundenen Runner
gemeldeten Vertrag `resultPayloadVersion: 1`. Der finale Antworttext enthält
dann keinen Host- oder Workspace-Vorspann; Ziel und Arbeitsverzeichnis bleiben
als separate Ausführungsmetadaten sichtbar. Die Ergebnisgrenze und der Digest
gelten für den redigierten Nutztext. Ein zu großes Ergebnis wird abgewiesen,
nicht als vollständiges Ergebnis gekürzt. stderr bleibt getrennte Diagnose.

Ältere Runner erhalten keine neuen CLI-Aufträge mit diesem Vertrag. Das Start-
panel und MCP nennen die erforderliche Version. Bereits gestartete ältere
Aufträge behalten ihr ursprüngliches Format und ihre Protokolle; eine nach
dem Upgrade eintreffende unversionierte CLI-Antwort bleibt zur Diagnose
erhalten, gibt aber keine Nachfolger als erfolgreiches Ergebnis frei. Ein
älterer Runner darf ausstehende versionierte Aufträge nicht übernehmen;
aktualisieren Sie ihn ausdrücklich und prüfen Sie danach den Laufzustand.
Scripts und API-Modellaufrufe verwenden ihren bestehenden Ergebnisvertrag.

## Runner 1.16.0: continuation

A runner announces `continuationVersion: 1` in its `reconcile`. Pages then adds
`continuation: { version: 1, resumeSessionId? }` to the command of a writing
(`yolo`) CLI job; a runner without the announcement never receives it, and a
downgrade while such a job is outstanding is refused.

| Tool        | First attempt                                  | Retry after a technical session failure |
| ----------- | ---------------------------------------------- | --------------------------------------- |
| Claude Code | `claude -p` without `--no-session-persistence` | `claude -p --resume <session>`          |
| Codex       | `codex exec` without `--ephemeral`             | `codex exec … resume <session>`         |
| OpenCode    | ACP `session/new`                              | ACP `session/resume` when announced     |
| Antigravity | ACP `session/new`; no resume (not verified)    | none; a new session only without tools  |

The job result then carries `continuation`: the native `sessionId` (also for a
failed or cut job), `canResume`, and `tools` (`none`, `observed`, `unknown`) with
a call count. `none` is reported only when the event stream began and showed no
tool call; a cut or malformed stream says `unknown`. Pages stores this as the
session record's `effects` and continuation capabilities.

The transcripts stay in the host account's own CLI homes (`~/.claude`,
`~/.codex`, OpenCode's data folder), governed by that CLI's retention. A remote
job already runs as that account with full access to those homes, so persisting a
plan session adds no access; Pages never copies or deletes them and keeps only
the session ID.

Failure codes: a resume that never began returns `acp_session_resume_failed`;
a Claude or Codex job that began and then broke off without a sign-in, quota,
rate-limit, model, permission or policy cause returns
`plan_runner_session_failed`. Both are session-retry codes (three total
attempts, ten seconds apart); everything else keeps its previous code.

Delivery is separate from the server release: deploy Pages first (it accepts old
and new runners), then update each runner from the same source through the
checked setup artifact and restart it. Until then `remote_evidence_missing` stops
the retry of a writing job with a named cause.

## Runner 1.19.0: cgroups, Agent-Konten und strukturierter Fortschritt

Das Wire-Protokoll bleibt `pages-runner.v1`. Die optionalen Felder im
`reconcile` und im gespeicherten Runner-Zustand kündigen die Erweiterungen an:

| Feld                      | Bedeutung bei Wert `1`                                                       |
| ------------------------- | ---------------------------------------------------------------------------- |
| `isolationVersion`        | bwrap mit eigenem PID-Namespace; cgroup-Scope, wenn verfügbar                |
| `executionControlVersion` | bestätigte Ausführungssteuerung über `execution-pause` und `execution-state` |
| `cgroupVersion`           | cgroup v2 und User-systemd ab Version 246 verfügbar                          |
| `agentAccountsVersion`    | getrennte lokale Agent-Homes und Konto-Kataloge                              |
| `browserVersion`          | ein administrativ eingerichteter Browser-MCP ist verfügbar                   |
| `progressVersion`         | strukturierte native TODO- und Token-Ereignisse                              |

Pages setzt `agentAccount: { version: 1, id }`, `browser: 1` und
`progressVersion: 1` im Ausführungsauftrag nur bei angekündigter Unterstützung.
Ein Downgrade mit noch offenen solchen Aufträgen wird abgewiesen. Ältere Runner
behalten ihre bisherigen Aufträge und unversionierten Historien; Pages sendet
ihnen keine neue Ausführungssteuerung. GitHub-, OpenRouter-, Datei- und
Continuation-Verträge behalten ihre bisherigen Versionsfelder.

### Prozessgrenze und Steuerung

Jeder neue Schritt startet bwrap in einer eigenen
`pages-runner-job-<job-id>.scope` über `systemd-run --user --scope`. Die Scope
begrenzt den ganzen Prozessbaum auf 8 GiB Speicher, keinen Swap, 512 Tasks und
200 Prozent CPU. Die bestehenden engeren Script-Limits bleiben wirksam. Der
Worker erhält seine Startfreigabe erst, nachdem die Scope-Zuordnung dauerhaft
festgehalten wurde. Im Worker sind der cgroup-Baum schreibgeschützt und der
Zugang zum User-systemd ausgeblendet.

`launch.isolation` meldet die tatsächlich gewählte Grenze (`cgroup_v2` oder
`pid_namespace`). Ohne cgroup v2, ausführbares systemd-run oder erreichbaren
User-systemd mit Freeze-Unterstützung startet weiterhin die bisherige
PID-Namespace-Grenze. Pages zeigt dann „Pause mitten im Zug nicht verfügbar“;
wartende Schritte können weiterhin pausiert werden. Eine fehlgeschlagene
Scope-Zuordnung gibt keinen Agent-Zug frei.

Pages speichert `isPaused` und `executionPauseRequestedAt` vor dem Senden von
`execution-pause`. Der Runner friert die ganze Scope ein beziehungsweise taut
sie auf und wartet auf `cgroup.events` (`frozen 1` bzw. `frozen 0`). Die Antwort
`execution-state` enthält Sitzungs-, Job- und Versuchs-ID sowie `control`:
`requestedAt`, `isPaused` (gewünschter Zustand), `observedAt` und den tatsächlich
beobachteten Zustand `frozen`, `thawed`, `terminated`, `unavailable` oder `failed`.
Veraltete Antworten und Antworten nach Stop überschreiben keinen neueren
Steuerwunsch. Die Antworten umgehen die sequenzierte Historienübertragung.
Reconnect spielt den gespeicherten Steuerwunsch erneut ab. Eingefrorene Zeit
zählt nicht gegen die Schrittfrist; die Transport-Lease wird weiter überwacht.

Stop bleibt die bereits gebundene `cancel`-Nachricht. Bei cgroups beendet der
Runner über `cgroup.kill` alle Mitglieder einschließlich eingefrorener und
umgehängter Kindprozesse. Wo dieses Kernel-Interface fehlt oder nicht beschreibbar
ist, wiederholt er `systemctl kill --kill-who=all --signal=SIGKILL`. Erst
`populated 0` und das Ende des ursprünglichen Supervisors erlauben einen
bestätigten Abschluss. `stop-result` meldet weiterhin die tatsächliche Bereinigung
(`confirmed` oder `failed`); ein Fehler behält die Reservierung. Ohne cgroup
bleibt die vorhandene Namespace-Bereinigung zuständig.

### Agent-Konten und Browser einrichten

Konten werden ausschließlich auf dem Runner eingerichtet. Dieser Befehl legt
ein privates Home für eine frei gewählte Konto-ID an und gibt dessen Pfad aus:

```sh
node ~/.local/share/pages-runner/runner.mjs --agent-home agent-name
```

Das Home liegt unter dem Runner-Konfigurationsverzeichnis in
`agents/<sha256-der-konto-id>/`. Die native Anmeldung erfolgt vor Ort mit diesem
`HOME`, `CODEX_HOME=<home>/.codex`, `CLAUDE_CONFIG_DIR=<home>/.claude`,
`XDG_CONFIG_HOME=<home>/.config`, `XDG_DATA_HOME=<home>/.local/share` und
`XDG_CACHE_HOME=<home>/.cache`. Claude speichert dort seine eigene
`.claude/.credentials.json`; Codex und OpenCode behalten ebenfalls ihre eigenen
Anmeldungen und Transkripte. Antigravity verwendet das konto-eigene
`.pages-antigravity`-Verzeichnis. Es werden keine Maschinen-Anmeldedaten kopiert.

Der nächste Inventar-Refresh meldet bis zu 32 Konten als
`catalog.accounts: [{ id, tools }]`. Die Modellauswahl nennt das Konto und
speichert es als `runnerRoute.accountId`. Ohne explizites Konto verwendet ein
neuer kontofähiger Auftrag die Agent-ID, bei einem unabhängigen Knoten
`<plan-id>:<step-id>`. Dieses Konto muss ebenfalls vor Ort angemeldet sein;
eine fehlende Anmeldung fällt niemals auf das Maschinen-Konto zurück.
Im Namespace sind die anderen Agent-Homes und die bekannten Maschinen-
Anmeldeverzeichnisse ausgeblendet. Die Runner-Konfiguration wird nicht gemountet.
Anmeldedaten werden nur lokal benutzt. Bekannte Credential-Felder werden vor
privaten CLI-Journalen und öffentlichen Ereignissen redigiert, auch wenn ein
Ausgabestrom den Text auf mehrere Chunks verteilt.

Für Browser-Zugang setzt der Administrator beim Runner
`PAGES_RUNNER_BROWSER_COMMAND` auf das absolute ausführbare Playwright-MCP und
`PAGES_RUNNER_BROWSERS_PATH` auf die installierten Chromium-Browser. Der Runner
kündigt `browserVersion` nur an, wenn beides zugänglich ist. Der Knoten muss
Browser-Zugang ausdrücklich aktivieren und YOLO verwenden. Alle vier CLI-Wege
bekommen denselben stdio-MCP-Eintrag mit `--headless --browser chromium
--isolated --sandbox --save-session`. Browser und MCP laufen im Agent-Konto
innerhalb der Scope; Artefakte liegen unter
`<workspace>/.pages-artifacts/<job-id>/`. Es wird kein Browserprofil der Maschine
übernommen und keine Software während eines Schritts nachinstalliert.

Die Pages-/Pica-Werkzeugbrücke nutzt weiterhin den vorhandenen kurzlebigen
Pages-Zugang und dessen serverseitig geprüfte Schrittberechtigung
(`pagesAccessVersion`). Der Runner erhält keinen Pages-Benutzer-Token. Browser
und Pages-Brücke können gleichzeitig in derselben Sitzung verwendet werden.

### TODOs und Token

Mit `progressVersion: 1` enthält ein `plan`-Historienereignis begrenztes JSON
`{ entries: [{ content, status }] }` statt einer frei formatierten Liste.
Codex-TODOs, Claude `TodoWrite` und ACP-Pläne werden auf dieses gemeinsame Format
abgebildet. Die Übernahme verwendet dieselbe TODO-Zusammenführung und dieselbe
Tabelle wie lokale Sitzungen; abgeschlossene Einträge bleiben abgeschlossen.

`usage`-Ereignisse enthalten ausschließlich gemeldete numerische Zähler für
Eingabe, Ausgabe, Cache-Lesen, Cache-Schreiben und Gesamt-Tokens; der
Zwischenstand eines laufenden Codex- oder Claude-Zugs trägt zusätzlich
`isInterim: true`.
Fehlende Zähler bleiben `null`. Claude-Meldungen werden nach nativer Nachrichten-ID ersetzt,
nicht bei jeder Aktualisierung erneut addiert; abschließende Modell-Summen
schließen Unteragenten ein. Die gemeinsame Auswertung berücksichtigt die
Cache-Semantik des Providers und kennzeichnet unvollständige OpenCode- und
Antigravity-Zahlen. Live-Zähler und der abschließende native Beleg aktualisieren
dieselbe Versuch-/Zug-Zeile. Eine verspätete Historie ersetzt keinen bereits
gespeicherten Abschlussbeleg.

Ein Antigravity-Job liest während des offenen Prompts jede Sekunde die
abgeschlossenen Modellaufrufe aus dem eigenen Gesprächsspeicher von `agy acp`
(`antigravity-usage.mjs`): nur lesend, nur Zahlen, nur die Sitzung dieses
Prozesses und nur die Zeilen, die nach dem Absenden des Prompts entstanden sind.
Jede geänderte Summe wird als `usage`-Ereignis mit Eingabe, Ausgabe und
Cache-Lesen gemeldet; Cache-Schreiben und Gesamt-Tokens bleiben darin `null` und
kommen erst mit der Antwort des Prompts, deren Zähler den Zwischenstand
ersetzen.

Ein OpenCode-Job liest ab Runner 1.25.4 während des offenen Prompts jede
Sekunde die Modellschritte seiner Sitzung und ihrer Untersitzungen aus der
eigenen Sitzungsdatenbank von OpenCode (`opencode-usage.mjs`): nur lesend, nur
Zahlen und Kennungen, aus `opencode/opencode.db` unter dem `XDG_DATA_HOME` des
gestarteten Prozesses. OpenCode legt die Zeile eines Schritts beim Start mit
Nullen an und schreibt Eingabe, Ausgabe, Reasoning, Cache-Lesen,
Cache-Schreiben und Kosten erst mit dem Ende des Schritts; eine Zeile ohne
Messung wird nicht gemeldet. Jeder beendete Schritt ist ein `usage`-Ereignis
`{"openCodeMessage": {…}}` mit der Kennung seiner nativen Nachricht und wird
nur bei geänderter Zeile erneut gesendet. Zeilen, die vor dem Absenden des
Prompts bestanden, gehören zu früheren Prompts einer fortgesetzten Sitzung und
bleiben außen vor. Pages speichert jeden Schritt einmal unter seiner
Nachrichtenkennung beim meldenden Versuch; die Summe der Schritte ist der
Verbrauch des Versuchs im Plan-Terminal. Die Antwort des Prompts nennt
weiterhin nur den letzten Modellschritt und bleibt als Zähler des Zugs und im
Abschlussbeleg getrennt davon. Ohne lesbare Datenbank (Node.js ohne
`node:sqlite`, fortgesetzte Sitzung ohne lesbaren Vorstand) meldet der Job
keine Schritte.

Eine Liste, die ein OpenCode-Modell in seinem eigenen Werkzeug `todowrite`
führt, meldet der Job ab Runner 1.25.4 als `plan`-Ereignis statt als
Werkzeugzeilen; der Lesemodus des Jobs erlaubt `todowrite`, weil es nichts am
Host ändert.

Ein Codex-Job mit Fortsetzung liest ab Runner 1.25.2 aus dem Rollout seines
Threads (`codex-session.mjs`) neben Modell und Kontextbelegung auch
`info.total_token_usage` jedes `token_count`: nur lesend und nur Zahlen. Jede
geänderte Summe wird als `usage`-Ereignis mit Eingabe, Ausgabe, Cache-Lesen,
Cache-Schreiben und Gesamt-Tokens gemeldet. Codex zählt je Thread, im Rollout
wie in `turn.completed`. Bei einem fortgesetzten Thread zieht der Runner
deshalb die Summe ab, die der Rollout vor dem Start des Jobs nannte, auch von
den Zählern des Zugendes im `usage`-Ereignis und im Abschlussbeleg. Die Eingabe
enthält das Cache-Lesen; `cache_write_input_tokens` wird als Cache-Schreiben
übernommen, auch als gemeldete 0. Die Zähler des Zugendes ersetzen den
Zwischenstand. Ein Job ohne Rollout (`--ephemeral`) und ein fortgesetzter
Thread, dessen Rollout fehlt, melden nur die Zähler des Zugendes.

Ein Claude-Job zählt ab Runner 1.25.3 jede Antwort seines Zugs vollständig
(`usage.mjs`). Die CLI meldet eine Antwort dreimal: `message_start` nennt
Eingabe, Cache-Lesen, Cache-Schreiben und die bis dahin gezählte Ausgabe, die
`assistant`-Ereignisse wiederholen diese Zähler, und erst `message_delta` nennt
die endgültige Ausgabe. Der Runner führt die Zähler je Nachrichten-ID
zusammen, ordnet `message_delta` der zuletzt begonnenen Antwort seines Stroms
zu und meldet jede geänderte Summe des Jobs als `usage`-Ereignis mit
`isInterim: true`. Zuvor stand die Ausgabe eines laufenden Zugs auf dem Wert
des Antwortbeginns. Antworten von Unteragenten erscheinen nur als
`assistant`-Ereignis; ihre Ausgabe bleibt bis zum Zugende unvollständig, der
Zwischenstand ist deshalb ein Teilstand. Banner der CLI (`<synthetic>`) zählen
nicht.

Der Job eines Plan-Knotens hängt an jeden Zwischenstand die Summe eines
Modells als Beobachtung für das Sitzungsbuch von Pages an, je Job und Modell
unter einem festen Namen: Die nächste Meldung ersetzt sie, nichts wird addiert. Das
`result` des Zugs nennt in `modelUsage` die Summen der ganzen nativen Sitzung,
auch über alle Jobs hinweg, die sie mit `--resume` fortgesetzt haben. Der
Runner meldet sie deshalb als Sitzungsstand (`kind: "total"`); Pages rechnet
dem Zug nur die Differenz zum Stand davor zu. Die einfachen Zähler eines
fortgesetzten Jobs im `usage`-Ereignis und im Abschlussbeleg stammen aus
`result.usage`, den Zählern des eigenen Zugs ohne Unteragenten, damit frühere
Züge der Sitzung nicht erneut gezählt werden. Ein Zug ohne `result` behält
seinen letzten Zwischenstand. Meldet ein Job nach dem Ende einer
Hintergrundaufgabe ein weiteres `result`, zählt der Runner von dem bereits
abgeschlossenen Stand aus weiter: Die folgenden Antworten bilden einen neuen
Zwischenstand, und die einfachen Zähler setzen die Summe des Jobs fort.

Das Setup-Artefakt enthält zusätzlich `cgroups.mjs`, `accounts.mjs`,
`browser.mjs`, `usage.mjs`, `antigravity-usage.mjs`, `launch.mjs`, `ssh.mjs`,
`worker-control.mjs` und `scripts.mjs`. Installation und Neustart
bleiben ausdrückliche Administrationsschritte; die Quelländerung startet oder
ändert keinen laufenden Dienst.

### Runner 1.19.1: Pause und Wiederverbindung

Pause-Abfragen und Fortsetzen verwenden dieselbe Warteschlange je Job. Ein
älterer Steuerwunsch überschreibt keinen neueren Wunsch; dieselbe Zeitmarke
mit widersprüchlichem Zustand wird abgewiesen. Ein pausierter Schritt ohne
Launch bleibt in der Warteschlange, ohne einen Worker oder dessen Dateien
vorauszusetzen. Abgeschlossene Jobs werden nicht weiter eingefroren.

Die hostseitige Lease-Überwachung erfasst auch eingefrorene Jobs, deren
Worker seine eigenen Timer während der Pause nicht ausführen kann. Beim
Reconnect erfolgt der Widerruf abgelaufener Arbeit vor einem möglichen
Auftauen. Auch ein lokal widerrufener pausierter Warteschlangeneintrag meldet
seinen bestätigten Abschluss. Stop und bestätigte Bereinigung bleiben unabhängig von der Pause.
Die Oberfläche übernimmt die tatsächlich gemeldete Prozessgrenze, auch wenn
der Host seit der Einplanung auf den PID-Namespace zurückfallen musste.

Bei älteren Runnern ohne `executionControlVersion` verwendet Pages weiterhin
`pause-queued`; laufende Züge behalten das bisherige Verhalten. Der lokale
Antigravity-Zugang verwendet das bereits konfigurierte Agent-Verzeichnis
auch beim Inventarabruf und im ACP-Worker.

## Adresse und sichere Runner-Updates

Einstellungen → Agents enthält die Pages-Adresse für Runner, eine ausdrücklich
anzukreuzende LAN-Ausnahme sowie die standardmäßig eingeschaltete Updateautomatik.
Ein leerer Adresswert übernimmt `PAGES_RUNNER_PUBLIC_URL`, anschließend
`publicUrl` aus der Pages-Konfiguration. Beim Setup steht zusätzlich der
Browser-Ursprung zur Verfügung. Der Ursprung enthält weder Pfad noch Benutzer,
Passwort, Query oder Fragment. HTTP-Eingaben werden im Standard zu WSS;
`ws://` verlangt ausdrücklich `allowInsecureLan: true`.

Beispiel der privaten Runner-Konfiguration (Token hier nur ein Platzhalter):

```json
{
  "endpoint": "wss://pages.example.org/runner/v1/channel/00000000-0000-4000-8000-000000000002",
  "allowInsecureLan": false,
  "token": "<bei der Kopplung erhaltenes Maschinen-Token>",
  "sessionId": null,
  "sequence": 0,
  "jobs": []
}
```

Für das LAN ist beispielsweise `ws://192.168.10.20:3000/runner/v1/channel/…`
mit `allowInsecureLan: true` zulässig. Die Oberfläche und das Setup warnen vor
unverschlüsselter Übertragung von Token, Provider-Schlüsseln und Auftragsinhalten.
TLS benutzt die normale Node-Zertifikatsprüfung. Ein geerbtes
`NODE_TLS_REJECT_UNAUTHORIZED=0` wird abgewiesen. Es gibt keinen automatischen
Wechsel zu WS und keine Ausnahme von Maschinen-Token, Session-ID, SSH-Revision
oder bestehenden Administrator- und Abteilungsrechten.

Der bestehende Pages-Eingang und das Subprotokoll `pages-runner.v1` bleiben
unverändert. Erst nach Registrierung und dauerhaftem Wiederabgleich sendet der
Runner `maintenance` mit `updateVersion: 1`, Session-ID, tatsächlich laufender
Version und Status. Pages gleicht Session und Version mit dem authentifizierten
Runner-Journal ab und prüft die weiterhin gültige Kopplung. Die Antwort enthält
die aktuelle Adresse, die LAN-Auswahl und gegebenenfalls ein Updateangebot.
Adressänderungen werden beim nächsten Heartbeat übernommen und vor dem
Neuverbinden atomar gespeichert. Ein erreichbarer alter Kanal ist dafür nötig;
ein bereits offline befindlicher Runner kann keine neue Adresse empfangen. Bei
einer falsch konfigurierten oder unerreichbaren Adresse ist die private
`config.json` am Host zu korrigieren; die Kopplung bleibt erhalten.

Das Angebot besteht aus Version, SHA-256 und einem Base64-kodierten JSON-Paket
mit den mitgelieferten `.mjs`-Modulen. Das dekodierte Paket ist auf 1 MiB begrenzt
und passt einschließlich Kodierung unter die bestehende 2-MiB-Nachrichtengrenze.
Es gibt keine frei wählbare Downloadadresse. Digest, kanonische Kodierung,
Manifest, flache Modulnamen und Pflichtmodule werden geprüft. Das Paket enthält
keine Token, Provider-Konfiguration oder Auftragsjournale. SHA-256 schützt die
Integrität des übertragenen Pakets; seine Herkunft beruht auf dem bestehenden
authentifizierten Kanal und bei WSS auf TLS, nicht auf einer separaten Signatur.

Im privaten Runner-Verzeichnis werden vollständige Releases unter
`releases/<digest>-<zufällige-id>/` geschrieben und synchronisiert. Der echte
Aufruf `node transport.mjs --version` muss die angebotene Version melden. Erst
danach aktiviert eine atomar umbenannte, synchronisierte `active-release.json`
den Kandidaten; der vorherige Release bleibt unverändert vorhanden. Ungültige
Pakete und fehlgeschlagene Vorbereitung ändern den aktiven Zeiger nicht.
Vorbereitete, aber nicht aktivierte Releases können bei einem Speicherfehler
liegen bleiben; sie starten nicht automatisch. Alte Releases werden zur
Wiederherstellung aufbewahrt und benötigen entsprechend Plattenplatz.

Die kleine stabile Startschicht startet den aktiven Transport. Ein erfolgreich
vorbereitetes Update beendet ihn kontrolliert mit Status 75. Die Startschicht
startet den Kandidaten und erwartet innerhalb von 60 Sekunden einen erfolgreichen
authentifizierten Wiederabgleich samt passender Versionsmeldung. Fehlt diese
Bestätigung oder endet der Kandidat vorher, stellt sie den vorherigen Zeiger
wieder her und startet den bisherigen Transport. Ein hängender Kandidat erhält
zunächst SIGTERM, nach weiteren fünf Sekunden SIGKILL. Ein Neustart des
Dienstmanagers erkennt denselben gespeicherten Kandidatenzustand; Identität und
Jobjournal bleiben außerhalb der Releases. Die Startschicht selbst gehört zur
Installation und bleibt während Kanalupdates stabil.

`idle`, `deferred`, `restarting`, `failed`, `verified` und `rolled-back` erscheinen
mit dem letzten bekannten Grund in den Einstellungen. Eine manuelle Anforderung
bleibt bis zur Versionsbestätigung oder einem gemeldeten Fehler gespeichert.
Nach Paket- oder Startfehlern wird dieselbe Version nicht automatisch endlos
wieder angeboten; die manuelle Auslösung erlaubt einen erneuten Versuch. Ein
verlorener Kanal während des Neustarts bedeutet noch keinen Updateerfolg. Die
Bestätigung erfolgt erst mit der real zurückgemeldeten aktuellen Version.

Aktive, wartende und pausierte Schritte müssen zuerst regulär enden; auch
unbestätigte Ereignisse, Closeouts und restliche Verlaufsdaten verschieben das
Update. Die Einstellungen zeigen den Grund sowie die Anzahl offener Aufträge,
ausstehender Verlaufsereignisse und zur Wiederherstellung zurückgehaltener
Verlaufspakete. Pages bestätigt Zustellungen für gelöschte Läufe im Journal,
verwirft deren Verlauf und entfernt ihre beendeten Aufträge beim Abgleich.
Der Updatepfad beendet keine produktive
Sitzung und erzwingt keine native Fortsetzung. Er verwendet bewusst den sicheren
Aufschub statt einer Übernahme laufender Worker. Derselbe Vertrag gilt für
„Dieser Server“ bei einem Pages-Update: Die Erstinstallation pinnt den Code in
einem privaten Release, spätere Pages-Versionen bieten ihn über den lokalen,
authentifizierten Kanal an. Der Installer startet einen bereits aktiven Runner
nicht pauschal neu. Die lokale Loopback-Adresse bleibt unverändert.

Ab Version `1.25.7` liest der lokale Runner für Codex und Claude bei jeder
Inventaraktualisierung `members[cli].current` aus `tools/pairs/<cli>.json`.
Nur wenn diese Datei fehlt, nutzt er `tools/<cli>/active.json`. Er überspringt
ungültige oder fehlende Programmverzeichnisse. Die verwalteten Verzeichnisse
stehen für Inventar und Jobstart vor dem Suchpfad des Hosts.

Lehnt der Runner eine CLI-Auswahl beim Katalogabgleich vor dem Start ab, meldet er
`plan_model_unavailable` für ein fehlendes Modell, `plan_reasoning_unsupported`
für eine nicht unterstützte Reasoning-Stufe und `plan_context_changed` für eine
abweichende Katalogrevision oder eine unzulässige Zugriffsstufe.

Unterstützt werden die aktuelle Version `1.25.7` und die vorherigen Versionen
`1.25.6`, `1.25.5`, `1.25.4`, `1.25.3`, `1.25.2`, `1.25.1`, `1.25.0`, `1.24.1`
und `1.24.0`, jeweils für ihre tatsächlich gemeldeten Fähigkeiten.
Antigravity-Jobs nimmt Pages erst ab Runner `1.25.5` an: Ein Runner behält das
Worker-Skript seiner installierten Version, und das Skript älterer Versionen
fordert mit `eagerMcpServers` jedes Pages-Werkzeug vorab an. `agy acp` verwirft
dann alle Werkzeuge jenseits seines Budgets, darunter `update_step_progress`
und `report_step_result`. Ein älterer Runner erhält für einen solchen Job
`antigravity_runner_update_required`. Eine Änderung an einem Skript unter
`scripts/runner/` erreicht einen installierten Runner nur mit einer neuen
Runner-Version, weil Pages das Paket nur einem Runner anbietet, der eine andere
Version meldet.
Noch ältere Runner können ihre vorhandenen Aufträge und Historien abgleichen,
aber keine neue Arbeit erhalten. Ein Runner ohne den Updateempfänger benötigt
einmal die aktuelle Installation mit Startschicht; die vorhandene Kopplung wird
weiterverwendet. Dieser Einrichtungsbedarf ist sichtbar und wird nicht als
erfolgreiches Kanalupdate dargestellt. Updates neuer Installationen benötigen
weder SSH noch eine erneute Kopplung. Ein direkter Start von `transport.mjs`
ohne Startschicht meldet `restart_unavailable` und aktualisiert nicht.
