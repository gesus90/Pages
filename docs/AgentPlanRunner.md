# Agent Plans, snapshots and runner events

[Documentation index](README.md). The current access and cloning contract is
[Cloning and teams](#klonen-und-teams-vertragsversion-19). Older
descriptions below describe the legacy department default; explicit
`teams` grants and current owner/admin rules take precedence.

- [Plan editor and execution](#agent-plans)
- [Ticket parameters and assets](#ticket-parameters-and-assets)
- [Recovery](#restart-and-resume-after-a-disturbance)
- [Remote runner](PagesRunner.md)
- [Script runtime](../backend/service/agents/ScriptRuntime.md)
- [Runtime installation and adapters](AgentRuntime.md)
- [Access modes: Lesend and YOLO](#access-modes-lesend-and-yolo)

## Access modes: Lesend and YOLO

Agent employees in direct and group chats and in their own jobs, plan nodes,
the main agent of a swarm and its helpers know exactly two modes with the same
meaning everywhere: `read_only` (**Lesend**) and `yolo` (**YOLO**). The
contract lives in `definition/AgentAccessMode.ts`; `effectiveAgentAccess()`
resolves the effective rights for every caller, and every ACP session —
chat, own job, plan node, swarm — starts through `CliSessionExecution`. The
place an agent runs in changes only the context adapter (chat rounds, plan
attempts, journal), never the rights.

| Fact              | Lesend                                                                                                                                               | YOLO                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Process           | provider read-only profile; inside the read-only bubblewrap namespace where it works                                                                 | native process of the executing Linux account, no bubblewrap, no namespace, no container                                           |
| Files             | read every path the account may read, also outside the workspace; only the Pages instance folder (`~/.pages`) and the data/agent folders stay hidden | read, create, change, delete wherever the account may; absolute paths, other repositories, home files and links work               |
| Shell, sudo       | refused before execution                                                                                                                             | available; `sudo` only by task, password only on stdin                                                                             |
| HOME / PATH       | connection allowlist                                                                                                                                 | real home, PATH of the account's login shell (`$SHELL -lc`), started from a minimal environment so no Pages service variable leaks |
| Host MCP servers  | none (not classified as reading)                                                                                                                     | handed to chats, own jobs, plan nodes and swarms alike; the Pages bridge keeps its name                                            |
| Provider settings | managed only                                                                                                                                         | Codex apps on, Claude user/project/local settings, OpenCode skills/plugins/user config, no `.env` ban                              |
| Pages tools       | read                                                                                                                                                 | every tool, always with the rights of the acting account; YOLO grants no Pages administrator role                                  |

The earlier values are readable but never run: `workspace` (agent
employees), `workspace_write` (plan nodes, swarms) need a choice of Lesend or
YOLO before the next start and never become YOLO on their own. An explicitly
stored `full_environment` is read as YOLO; migration
`069_agent_access_two_modes.sql` rewrites it in stored plans and profiles.
Run records keep the rights they were recorded with. Every stored `yolo`
takes the native meaning with this version.

### Provider and start-path matrix

| Start path                                | Codex CLI                                                                | Claude Code           | OpenCode (incl. OpenRouter) | Antigravity           |
| ----------------------------------------- | ------------------------------------------------------------------------ | --------------------- | --------------------------- | --------------------- |
| Agent chat (`AgentEmployeeSessionLaunch`) | shared launcher, native in YOLO                                          | shared launcher       | shared launcher             | shared launcher       |
| Agent own job (`AgentEmployeeJobRun`)     | same as chat via `employeeAccessRun`                                     | same                  | same                        | same                  |
| Local plan node, swarm main and helpers   | `CliSessionExecution`                                                    | `CliSessionExecution` | `CliSessionExecution`       | `CliSessionExecution` |
| Durable local owner session               | same launcher inside the owner unit                                      | same                  | same                        | same                  |
| Remote runner (`scripts/runner`)          | YOLO in a `systemd-run --user --scope` unit; Lesend in the job namespace | same                  | same                        | same                  |

OpenCode reads its host configuration (MCP servers included) natively in YOLO,
so Pages hands it no host server a second time. Lesend for OpenCode,
Antigravity and legacy Pica conversations needs the read-only namespace.
Managed [Pica Codex](Pica.md#pica-over-codex-acp) uses its own Codex permission
profile for sandboxed commands. If a required read-only namespace is
unavailable, Pages refuses the session with `cli_isolation_unavailable`.

### Process ownership, pause and stop without a namespace

A YOLO session never starts without a transient systemd user unit
(`acp_worker_unit_unavailable` otherwise). The unit is recorded before the
spawn; its control group holds every child, grandchild and stdio MCP server
(`KillMode=control-group`). Pause and continue freeze and thaw the unit, stop
kills the whole unit and confirms its end; a reservation is released only
after a confirmed end. Such sessions are recorded with containment
`worker_unit`; no `pid_namespace` marker is written for them. The remote
runner does the same with one scope unit per YOLO job and refuses the job
where the user service manager cannot start one. Shell runs of the Pages
toolkit end their whole process group, also leftovers of a finished command,
and confirm the end when the job ends.

The access mode and its policy version (`AGENT_ACCESS_POLICY_VERSION`) belong
to the identity of a session: chat sessions carry it in their profile, plan
records in `effective.accessPolicy`. A session of another mode or an earlier
meaning is never resumed. A change of an agent's level ends its resting
sessions and their bridge credentials at once; a round that is still running
ends after it instead of resting.

### Secrets

Output of a YOLO session masks the values of secret-named host variables and
recognizable tokens, keys and credential assignments before it is recorded.
Login-shell failures are replaced with a stable error code. The run contract
and the agent instructions tell the agent that a task-named credential file
may be used, never copied into chat, tickets, wiki, commits, process
arguments or logs, and that sudo reads a password only from stdin.
Attachment and publication functions keep their own secret checks.

The repository wiki wording is in [the wiki notes](wiki/PAGE-407.md); its design
context is in [the feature notes](reports/PAGE-407.md).

Agent Plan supports direct Bash, Python and Node.js script steps through configured
interpreter profiles. See the [script runtime contract](../backend/service/agents/ScriptRuntime.md)
for authorization, stdin/stdout, limits, parallel joins, pause/stop and recovery.
Its [three-review repair example](../backend/service/agents/ScriptRuntime.md#example-three-reviews-repair-recheck-and-finish)
shows explicit report bindings and a separate passing recheck gate.

## Groups own loop sessions

A session group may hold complete loops in its optional `loops` array alongside
its direct agent `steps` and separate `decisions`. Loop membership stays in the
loop's `steps`; all member coordinates remain relative to their immediate
frame's member area. The editor and existing structured `placeNode` mutation
move a whole loop into or out of a group. Settings, parameter and stack bindings,
internal edges and external edges are retained. Flow enters/leaves the loop at
its loop boundary; grouping does not open new result or flow paths across an
iteration boundary. Unsupported deeper container nesting and duplicate node
identities are rejected. Existing groups inside loops keep their former meaning.

Preparation expands the outer group into the scheduling graph, preserves each
loop as a scheduler node, and freezes the original group ownership separately
in `snapshot.groups`. Every enclosed agent snapshot has the same `groupId`,
including agents in multiple loops. Runtime compatibility checks compare all
these agents' adapter, connection, model, effort, workspace, permissions, tools
and isolation. A mismatch is refused without adjusting an agent or borrowing
credentials.

The first agent that actually runs creates the native session under
`runId/groupId`. Each later agent execution reserves a turn in that owner's
existing serial queue. Flow edges determine readiness; coordinates never add
dependencies. Inner loops inherit the group session regardless of their stored
`fresh/reuse` setting. The editor displays **Sitzung der Gruppe übernehmen**
and hides the conflicting switch. That stored setting remains available when
the loop leaves the group. Scripts take no agent turn; model decisions retain
their separate sessions. Each turn carries its current assignment and inputs,
including previous-iteration result bindings, with an explicit reminder that
prior instructions are historical context and facts remain usable.

Groups containing loops retain their owner through all iterations and later
turns until the run scheduler's existing idle closeout. Neither the first visit
to every agent nor an individual loop's completion closes this owner. Loop
cleanup records mark their own cleanup as unnecessary while their inherited
session remains open; the final group closeout updates each retained attempt and
iteration and its session summary. Pause keeps the holder. Same-run adoption
reconstructs the key from the persisted group link; an unavailable owner is
remembered and fails with `plan_group_session_lost` instead of opening an empty
replacement. Stop and final cleanup address only keys belonging to that run.
Every independent full start has a fresh run key and fresh session.

Group/loop links, ACP/native identifiers and turn numbers are recorded alongside
the individual step attempts and iterations. Group progress counts agent turns
separately from loop controller results; no consumption counters are aggregated
into the group holder. Existing per-attempt accounting and TODO acceptance stay
in force. No cross-run memory or new external MCP access is introduced.

## Plan snapshots and runner events

Lokale ACP-Planagenten verwenden einen unabhängigen nativen Sitzungsbesitzer mit dauerhaftem Journal und Wiederanbindung desselben Runs/Versuchs. Normaler Pages-Shutdown trennt die Beobachtung; Nutzer-Stop bleibt wirksam. Eigentumsprüfung, Kompatibilität und Abnahmegrenzen stehen in [LocalAgentSessions.md](./LocalAgentSessions.md).

> Current control contract: [Agent Plan control and Runner synchronization](./AgentPlanControlAndRunnerSync.md) documents
> Pages plan contract 13, Runner 1.15.0, business acceptance for every CLI,
> upper control actions, actual writer queues and logical workspace removal.
> The versioned historical sections below describe their original releases.

Planänderungen über Editor, MCP und Pica speichern ausschließlich eine neue Planrevision. Ein aktiver Run behält seine ursprüngliche Plan-/Node-Konfiguration. Nur die ausdrücklichen Aktionen Play und Resume dürfen Ausführung anfordern. Ein ausdrücklich fortgesetzter pausierter Run kann wie bisher eine neue, angehängte Ausführungsgrundlage übernehmen; die ursprüngliche Grundlage und erfolgreiche Checkpoints werden dabei nicht überschrieben.

## Starten und Zwangsfreigabe

Play und Neu starten ermitteln vor der Reservierung die Besitzer der tatsächlichen Schreibverzeichnisse, Git-Branches und Remote-Workspaces. Offene Besitzer werden gestoppt, auch wenn sie zu einem anderen Plan gehören; der Bestätigungsdialog nennt ihre Plannamen und Lauf-IDs. Die Bereinigung nutzt die Sitzungs-, Namespace-, Script- und Runner-Grenzen der Wiederherstellungsfreigabe. Ein unbestätigtes Prozessende oder ein unerreichbarer alter Runner hält den neuen Lauf nicht auf: Sitzungsbesitzer, Kapazität und Schreibsperren werden zwangsweise freigegeben, die Unsicherheit erscheint als Hinweis.

Der alte Lauf behält seine Ergebnisse und erhält unter `resourceReleases` einen dauerhaften Nachweis mit ausführender Person, Zeitpunkt, Ressourcen, Prozessidentitäten und bestätigtem oder unbestätigtem Prozessende. Die Ereignisse stehen auch im Laufjournal. Verspätete Fortschrittsmeldungen können den Nachweis nicht überschreiben und der alte Scheduler kann seine Schreibressourcen nicht erneut reservieren. Die automatische Bereinigung früherer Läufe durch Play lässt diese Läufe erhalten; eine ausdrückliche Planlöschung bleibt möglich. Bei getrenntem API-/Runner-Betrieb überträgt der Kontrollsocket nur Startidentität und Ressourcenschlüssel; private Snapshots bleiben im bestehenden Speicherpfad.

## Snapshot und Anzeige

Seit der aktuellen Startprüfung ist die einzige fachliche Startbedingung ein durchgehender Ablaufpfad von Start nach End. Daten- und Ereignisverbindungen allein erfüllen sie nicht. Fehlt der Pfad, lautet die Meldung „Start ist nicht mit End verbunden.“ Knoten außerhalb vollständiger Ablaufpfade werden weder vorbereitet noch ausgeführt; benötigte Datenquellen bleiben erhalten. Das gilt auch für Neu starten und die gemeinsamen Startwege von Automation, Pica und Agent-/MCP-Werkzeugen.

Fehlende oder ungültige Werte und Bindungen sind Warnungen mit Knoten und Feld. Der Editor zeigt sie am Knoten mit Tooltip und gesammelt beim Startklick; der Klick sendet den Start ohne weiteren Warndialog. Agent-Platzhalter bleiben bei fehlenden Eingaben leer, deklarierte Script-Eingaben erhalten leeren Text. Konfigurationsfehler werden beim betroffenen Schritt gemeldet; nach Korrektur kann Fortsetzen erfolgreiche Vorgänger übernehmen. Ein leerer Ticket-Stack ergibt null Schleifendurchläufe und setzt den Ablauf danach fort. Endet ein Lauf als `succeeded`, entfernt Pages im selben Schreibvorgang genau die Ticket-Einträge aus den gespeicherten Stacks des Plans, die der Lauf übergeben und nachweislich verarbeitet hat; ein Eintrag zählt nur, wenn die Knoten, die ihn erhalten haben, ohne Fehler und ohne offenen Bericht endeten (in einer Schleife nach dem Ergebnis der eigenen Iteration). Nicht ausgelöste oder durch einen Zweig übersprungene Einträge, Parameter, Dateien, Tickets selbst und die Läufe samt Übergabeprotokoll bleiben unverändert; ein später hinzugefügter Eintrag, ein unter derselben Eintrags-ID geänderter Ticketverweis und dasselbe Ticket unter neuer Eintrags-ID bleiben ebenfalls stehen. Fehlgeschlagene, abgebrochene und pausierte Läufe sowie `work_done_closeout_open` ändern keinen Stack; ein fortgesetzter Lauf bereinigt beim eigenen Erfolg genau einmal. Offene Planseiten erhalten die neue Revision über die Plan-Änderungsmeldung. Zugriffsrechte und Script-Freigaben gelten weiterhin. Die Plan-API trennt harte `status.issues` von beratenden `status.warnings`.

Vor dem Speichern eines Runs wird die vorbereitete Konfiguration nochmals strukturiert kopiert. `snapshot_json.execution` enthält Schema v1, Plan-ID, Run-ID, Planrevision und je Agent-/Script-Schritt eine initiale Versuchs-ID mit Schritt-ID. Das Modell, Reasoning, der Modellzugang und der Workspace werden als angeforderte Metadaten festgehalten. Die erste lokale Ausführung verwendet diese Versuchs-ID; weitere Versuche haben eigene IDs im vorhandenen Session-/Retry-Journal. Historische Runs ohne diese zusätzlichen Metadaten bleiben lesbar.

Ticket-Anhänge werden vor dem Start als private, nach SHA-256 deduplizierte Originalkopien im Datenverzeichnis unter `ticket-asset-snapshots/` gesichert. Der private Snapshot enthält nur Dateinamen und Originalmetadaten, keine Binärinhalte oder Hostpfade. Weitere Versuche und Fortsetzungen derselben Ticket-Eingabe behalten diesen ersten Stand, auch wenn er leer war. Neue Anhänge werden nicht übergeben; geänderte oder entfernte Originale ersetzen die geprüften Kopien nicht. Eine Info-Zeile im Lauf-Log nennt die Abweichung, beispielsweise „1 Anhang kam nach dem Start dazu und ist nicht in diesem Lauf.“ Die aktuellen Ticketrechte bleiben erforderlich. Beschädigte, fehlende oder durch Symlinks ersetzte eigene Kopien führen weiterhin zu `parameter_ticket_changed`. Die privaten Originalkopien bleiben für Wiederaufnahmen erhalten; die bestätigte Prozessbereinigung entfernt nur die Workspace-Kopien. Historische Snapshots ohne gesicherte Kopien behalten ihre bisherige Prüfung.

Die Node-Konfiguration kann `executionTarget` enthalten: `{kind:"local"}` oder `{kind:"remote",workspaceId}`. Remote-Ziele stammen ausschließlich aus den registrierten Arbeitsbereichen, für die die Person Projektzugriff und die tatsächliche Abteilungsmitgliedschaft der SSH-Verbindung hat. Speichern prüft dies erneut, ohne SSH-Verbindung oder Verzeichnisprüfung auszulösen. Die Vorbereitung pinnt Workspace- und Verbindungsrevision, Namen und Pfad. Ein ausdrücklich gewähltes Remote-Ziel fällt niemals still auf lokale Ausführung zurück.

Die Referenzaggregation eines Laufs erhält das ursprüngliche Remote-Planziel und alle Remote-Arbeitsbereiche aus Knoten und Parametern. Damit prüft die Laufansicht deren aktuelle Rechte, und eine Pause vergleicht beim Fortsetzen den tatsächlichen Zielkontext statt einen fehlenden Zielwert.

Der Node-Dialog zeigt Ziel und Modellzugang, die Node-Karte kennzeichnet Remote. Laufdetails zeigen Plan-/Run-/Schritt-/Versuchs-ID, Revision, Ziel, Workspace, Modellzugang und Reasoning. Zugang bedeutet hier ausschließlich Verbindungs-ID, Name und Provider; weder SSH-Geheimnisse noch Provider-Schlüssel werden kopiert. Gemeldete effektive Session-Einstellungen bleiben von diesen angeforderten Einstellungen getrennt. Die obere Leiste zeigt Planname und Entwurfsrevision mit einer direkten Speichern-Aktion. Während eines aktiven Runs bleibt dessen Snapshot getrennt sichtbar; neue Revisionen gelten für den nächsten Run. Agent- und Script-Dialoge bearbeiten eine Kopie, die erst „In Plan übernehmen“ in den Entwurf schreibt. Abbrechen verwirft die Dialogänderungen. Zusätzliche Optionen bleiben aufklappbar. Revisionskonflikte behalten den Entwurf und zeigen einen Dialog mit Entwurfs- und gespeicherter Revision sowie der Möglichkeit zum Neuladen. Die Node-Karten nennen Host, Arbeitsbereich und beim Agent den Modellzugang. Scripts können ein eigenes registriertes Remote-Ziel auswählen; nur dessen Runner-Interpreter stehen dafür bereit.

Remote-Play verwendet seit der ausdrücklich freigegebenen Scope-Erweiterung den ausführenden Dispatcher von Runner 1.2.0. Start-Claim, Quellinhalt, Textparameter, Workspace-/SSH-Revision, Modellroute bzw. Binärdigest und Grenzen werden dauerhaft gebunden. Nicht bereite Remote-Ziele bleiben gesperrt. Die verfügbaren Betriebsarten und Grenzen beschreibt [PagesRunner.md](./PagesRunner.md#remote-pläne).

## Ereignisübernahme

Das Protokoll bleibt versioniert als v1. Ein Job kann eine von Pages autorisierte `plan`-Bindung tragen: `planId,runId,stepId,attemptId,planRevision`. `RunnerService.enqueue` akzeptiert diese Bindung ausschließlich für den privaten aktiven Run der berechtigten Person, passende Snapshot-Ziele und aktuelle Modell-/Remote-Rechte. Derselbe Versuch bekommt beim erneuten Einreihen dieselbe Job-ID. Einreihen speichert den vollständigen privaten Befehl vor der Auslieferung an den Runner.

Runner-Ereignisse müssen die gespeicherte Bindung unverändert mitführen. Terminale Planereignisse tragen `result:{output,stderr,closeout,exitCode,signal,reason}`, wobei `closeout` `confirmed`, `pending` oder `failed` ist. Ein erfolgreicher Abschluss benötigt bestätigtes Cleanup. Ausgabe wird vor der Run-Übernahme redigiert. Erfolgreiche Schritte erhalten einen unveränderlichen Checkpoint in der bestehenden Tabelle `agent_plan_checkpoints`; andere Zustände aktualisieren die vorhandene Run-Ansicht.

Migration `072_runner_plan_events.sql` ergänzt ausschließlich Ereignisbelege: Verbindung, Session, Sequenz, Ereignis-ID und kanonischen Digest. Ereignisbeleg, Run-Fortschritt, erfolgreicher Checkpoint und Runner-Checkpoint committen gemeinsam. Erst danach wird bestätigt. Auch ältere identische Ereignisse werden anhand ihres Belegs erneut bestätigt, ohne nochmals übernommen zu werden. Geänderte Payload bei gleicher ID, eine fremde Session, andere Bindung, ein falscher Versuch oder eine Sequenzlücke werden abgewiesen. Historische Ereignisse ohne Digest erfordern Wiederabgleich.

Beim Wiederabgleich bleibt Pages maßgeblich; fehlende akzeptierte/laufende Jobs werden als `lost` abgeschlossen. Unbestätigtes Remote-Cleanup behält Workspace-Reservierungen. Startup-Recovery behandelt Remote-Runs nicht als lokale Prozesse. Ereignisübernahme und Wiederabgleich wiederholen keinen Launch. Noch nicht ausgelieferte Start-Claims behalten ihre ID; der Runner startet nur einen bislang nicht beanspruchten Claim. Die bestehende DAG-Engine disponiert nach dem bestätigten Ergebnis den nächsten Schritt.

## Parität zwischen Editor, Agentenwerkzeugen und Pica

Der gemeinsame Vertrag umfasst:

| Editor-Funktion                                                                                    | Agentenwerkzeug / natives Pica-Werkzeug                                                                                                     | Gemeinsame Prüfung                                                                                           |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Pläne finden, lesen, Quellen und eigene Runs/Berichte                                              | `list_plans`, `read_plan`, `read_plan_sources`, `list_plan_runs`, `read_plan_run`, `read_plan_run_reports`                                  | Sichtbarkeit, Ressourcen, private Runs                                                                       |
| Erstellen, Name/Freigabe/Workspace ändern, Nodes und Verbindungen bearbeiten                       | `create_plan`, `update_plan`                                                                                                                | Planservice, Graph, Rechte, erwartete Revision, Operationsjournal                                            |
| Parameter anlegen/ändern/entfernen                                                                 | `create_plan_parameter`, `update_plan_parameter`, `remove_plan_parameter`                                                                   | derselbe Schreibpfad                                                                                         |
| Schleifen erstellen, konfigurieren, Mitglieder/Verbindungen/Previous-Bindungen ändern und auflösen | gezielte `changes` in `create_plan`/`update_plan`                                                                                           | gemeinsame Editor-Funktionen und Graphprüfung                                                                |
| Vorlagen auflisten/lesen/speichern/einfügen; eigene Vorlagen ändern/löschen                        | `list_plan_templates`, `read_plan_template`, `save_plan_template`, `update_plan_template`, `delete_plan_template`, `changes.insertTemplate` | vorhandener Vorlagenservice, nur Eigentümer ändert/löscht, unabhängige Kopien                                |
| Löschen, Laufaktionen und Verfügbarkeit                                                            | `delete_plan`, `play_plan`, `pause_plan`, `resume_plan`, `stop_plan`, `read_plan_control`                                                   | Eigentum bzw. eigene Runs, aktuelle Revision und Rechte                                                      |
| Remote-Ziel am Agent-Node                                                                          | `updateNode.fields.executionTarget`                                                                                                         | sichtbarer registrierter Workspace im Planprojekt; ausführender Runner und passende Modellroute erforderlich |

Pica registriert diese Werkzeuge nativ im Pages-Backend. Die statischen Schemata und Beschreibungen kommen aus demselben Planwerkzeugkatalog; es wird kein MCP-Client, Serverprozess oder Transport gestartet. Die Aufrufe gehen über den vorhandenen `ChatToolExecutor` und denselben Planservice mit frischen Benutzerrechten. Pages setzt die Operations-ID; der Modellaufruf darf keine Identität vorgeben. Löschen folgt nur einer ausdrücklichen aktuellen Bitte der Person. Das vorhandene Aktionsbudget und die Sperre unverändert wiederholter fehlgeschlagener Schreibaufrufe bleiben wirksam.

Vorlagen ändern und löschen (`plans.templates.update`, `plans.templates.delete`) gibt es für Agentenwerkzeuge, Pica und die Plan-API von Pages MCP. Im Editor löscht nur der Eigentümer eine Vorlage über das Kontextmenü ihrer Zeile im Tab „Vorlagen“ (Rechtsklick, Menütaste, Umschalt+F10 oder langes Drücken): „Löschen“ wirkt ohne Rückfrage, die Zeile bleibt bis zur Bestätigung des Servers gedimmt stehen und zeigt bei einem Fehler „Nicht gelöscht“. Für Vorlagen anderer Personen, auch geteilte, bleibt „Löschen“ deaktiviert; der Server prüft das Eigentum unabhängig davon. Umbenennen und Ersetzen bietet der Editor weiterhin nicht an. Plan und Vorlage werden nach ausdrücklicher aktueller Bitte der Person ohne Bestätigungswort gelöscht; Eigentum und gelesener Stand werden geprüft. Planänderungen, Vorlagenoperationen und reine Lesezugriffe starten keinen Run.

## Klonen und Teams (Vertragsversion 19)

`clone_plan` und `POST /api/mcp/v1/plans/{planId}/clone` verwenden wie der
Klon-Dialog `AgentPlanCloning`. Die Quelle muss sichtbar sein. Kopiert wird
die aktuelle Revision; eine veraltete `expectedRevision` verhindert die Kopie
nicht. Ein leerer Name wird „Kopie von <Name>“, ein belegter Name bekommt eine
Zahl. Ist der Quellworkspace nicht nutzbar, wird der erste nutzbare Workspace
desselben Projekts gewählt; fehlt einer, lautet der Fehler `workspace_unavailable`.
Nicht nutzbare Agenten-, Modell- und Verbindungswahlen sowie nicht lesbare
Ticket-, Wiki- und Workspace-Verweise werden geleert. Alte Ticket-Flusskanten,
`git_closeout` und unbekannte alte Felder werden bereinigt. Zugangsdaten im
Quelltext bleiben ein Fehler (`credentials_in_text`).

Aufrufe zwischen Plänen (siehe [Pläne rufen Pläne auf](#pläne-rufen-pläne-auf-jump-und-signal))
bleiben beim Klonen erhalten: Jeder Node der Kopie bekommt eine neue ID, auch
der Start und jeder Jump IN. Ein Jump OUT der Kopie zeigt weiter auf den Plan
und den Einstieg, die die Quelle gerufen hat; sein Ziel wird nie auf IDs der
Kopie umgeschrieben. Aufrufbarer Start, freigegebene Jump IN, Eingaben,
Rückgaben und Bindungen (auch `port`-Bindungen auf die neuen Node-IDs) bleiben
wie in der Quelle. Standardwerte und feste Werte, die die kopierende Person
nicht lesen darf, werden wie bei jedem anderen Node geleert und als
`reference_cleared` gemeldet. Andere Pläne rufen weiter das Original; die
Kopie teilt mit ihm nichts. Jump, Signal, Start und End sind keine
Vorlagen.

Die Antwort enthält `adjustments` mit `workspace_replaced`, `name_suffixed`,
`source_revision_updated`, `legacy_form_cleaned` oder `reference_cleared` und,
wo zutreffend, der neuen `nodeId`. Diese Antwort wird mit der Kopie gespeichert
und bei einer Wiederholung derselben Operations-ID wiedergegeben. Im Editor
zeigen Text, Symbol und Rahmen offene Agenten- oder Modellwahlen an.

Klonen und `update_plan` nehmen optional `ownerId` und `teams` entgegen.
`ownerId` setzt nur ein aktiver Administrator. Teams enthalten höchstens 50
Einträge mit `kind`, `targetId`, `canRead`, `canEdit` und `canRun`. `kind` ist
`group`, `department` oder `user`. Eine Person muss aktiv sein und das Projekt
sehen dürfen; sie kann ausschließlich lesen. Änderungs- oder Startrechte für
eine Person werden mit `plan_user_team_read_only` abgelehnt. Der frühere
Werkzeug-Eingang `{kind, id, read?, edit?, run?}` bleibt lesbar. Ohne `teams`
bekommt die Kopie die normale Vorgabe des Anlegens. Die alte Freigabe
`usage`/`sharing` bleibt unverändert und wird nicht von der Quelle übernommen.

Zugriffs-, Klon- und Bearbeitendialog nutzen dieselbe Team-Suche, Team-Zeilen
und Besitzerwahl. Die kompakten Dialoge zeigen zunächst nur Name und „Weitere
Optionen“. Klonen bleibt verfügbar. Ein nur lesbarer Plan erklärt Besitzer
und fehlendes Änderungsrecht und bietet Klonen an. Nach erfolgreichem Klonen
öffnet die gespeicherte Kopie direkt; lokale ungespeicherte Änderungen der
Quelle werden dabei weder gespeichert noch übernommen. Ein Speichern von
Graph und Freigaben im Bearbeitendialog ist atomar; es zählt die Graphrevision
und, falls vorhanden, die gesonderte Zugriffsrevision samt Audit.

## Native Remote-CLI-Knoten

Runner 1.4.0 erweitert die bestehende Remote-Route um Codex und Claude Code. Nur Modelle aus dem authentifizierten CLI-Picker dieses Remote-Hosts sind auswählbar. Arbeitsverzeichnis, Werkzeug, Modell, Reasoning, Zugriffsstufe und Timeout stammen aus dem eingefrorenen Knoten. Ein neuer Knoten ist lesend; YOLO verlangt die ausdrückliche Wahl am Knoten. `workspace_write` bleibt entsprechend den lokalen ACP-Verträgen gesperrt. Lokale Ausführung bleibt unverändert.

Die Modellliste eines Knotens gehört zum Ziel: Sie entsteht aus dem Picker der Claude Code bzw. Codex CLI des Remote-Hosts und kann daher andere Versionen und Reasoning-Stufen nennen als die lokale CLI. Claude-Modelle tragen ihre Version im Namen (`Sonnet 5.5`) und zeigen die konkrete Modell-ID, die der Knoten speichert und als `--model` übergibt. Eine Stufe, die das Ziel nur für andere Modelle meldet, bleibt sichtbar, ist gesperrt und nennt das Modell als Grund. Wird das gespeicherte Modell oder die Stufe nicht mehr gemeldet, bleibt der Knoten unverändert, nennt den Grund und startet nicht.

Die neue Programmart ist eine native Einzelsitzung über den vorhandenen dauerhaften Runner-Job, keine interaktive ACP-Gruppensitzung. Finale Antworten enthalten Hostname und Remote-Pfad. Bereinigte Ergebnisse gehen über dieselben Resultatbindungen an Nachfolger. Bericht-/Todo-Diagnostik benutzt die vorhandenen Pages-Verträge. Pause wartet auf disponierte Knoten, Resume startet verbleibende Knoten neu; laufende native Sitzungen werden nicht eingefroren. Gruppen/Schleifen mit Remote-Ziel und Browser-MCP bleiben konkret gesperrt. Ab Runner 1.6.0 bietet der schrittgebundene Pages-Zugang auch Ticketänderungen entsprechend der Zugriffsstufe.

Die bestehende Problemliste erhält Knotenbefunde für Werkzeug, Anmeldung, Katalog, Modellrevision, Runner-Verbindung, Identität, Workspace und Interpreter. Beim Plan-/Knotenzielwechsel blockiert ein lokales Script-Profil mit dem konkreten Interpreter-Hinweis, bis die Person ein Profil des Remote-Workspaces wählt. Die Modellauswahl erklärt auch leere Kataloge mit einem Link zur Synchronisation. Details und die getrennte GitHub-Schlüsselprüfung stehen in [PagesRunner.md](./PagesRunner.md#remote-cli-agenten-runner-140).

Ab Runner 1.7.0 kommt OpenCode als dritter Remote-Werkzeugweg hinzu. Der Runner führt ihn über ACP aus, mit den auf dem Remote-Host eingerichteten Providern; die Modellliste des Knotens stammt aus dem OpenCode-Inventar des Hosts und durchläuft den globalen Modellfilter. Die geprüfte OpenCode-Version, der ACP-Vertragscheck anderer Versionen und die Meldung „Runner aktualisieren“ für ältere Runner beschreibt [PagesRunner.md](./PagesRunner.md#opencode-über-acp-runner-170).

Auch Remote-Fortsetzungen besitzen aktuelle Versuchsmetadaten im angehängten Snapshot. Bereits erfolgreiche Ergebnisse bleiben unverändert. Die Auswertung des CLI-Abschlussberichts erfolgt atomar mit dem Runner-Ereignis und dem unveränderlichen Erfolgscheckpoint; spätere Engine-Schreibvorgänge übernehmen diesen Remote-Session-Datensatz unverändert. Ein Stop vor dem dauerhaften Start-Claim wird als nicht gestartet abgebrochen.

## Remote-Ressourcen

Der private Snapshot eines Remote-Agent-Knotens enthält nun seine typisierten Parameter, autorisierte Ticket-/Wiki-Inhalte, Versionen, Remote-Workspace-Referenzen und Dateimetadaten mit Digest. Binärdateien und persönliche Zugangsdaten sind ausgeschlossen. Die öffentliche Ausführungsbasis enthält ausschließlich die gepinnten Ressourcenmetadaten. Übertragene Dateimetadaten sowie Werkzeug, Ziel und Ergebnis stehen im vorhandenen Run-JSON; eine neue Datenbankmigration ist dafür nicht erforderlich. Fortschrittsschreibvorgänge übernehmen dieses Pages-seitige Protokoll, statt es durch einen älteren Engine-Stand zu ersetzen.

Der Runner-Job trägt bei neuer CLI-Unterstützung `pagesAccess:1`. Flüchtige `pages-request`/`pages-result`-Nachrichten sind vom dauerhaften Job-/Ereignisjournal getrennt. Pages prüft Verbindung, Job, aktuelle Versuchs-ID, Run-/Schrittzustand und live Rechte, bevor es Dateien oder Werkzeugergebnisse überträgt. Die Session-Credential wird ausschließlich auf Pages ausgestellt, gehalten und widerrufen. Sie wird niemals an den Runner gesendet. Beendete, gestoppte oder abgelaufene Versuche können den Kanal nicht wiederverwenden.

Editor- und Startprüfungen nennen Knoten, Parameter und Ursache für nicht verfügbare Tickets, Wiki-Seiten, Workspace-Referenzen, Dateiübergabe und fehlende Runner-Fähigkeit. Die Übersetzungen liegen für Deutsch und Englisch vor. Ein Zielwechsel überschreibt keine Bindung und keinen Modellzugang. Ältere Runner bleiben für bestehende Textpläne nutzbar; Ressourcenparameter verlangen eine Aktualisierung auf 1.6.0. Details zu Dateiarten, Grenzen und Bereinigung stehen in [PagesRunner.md](./PagesRunner.md#ressourcenparameter-und-pages-zugang-runner-160).

## Beobachtung und Remote-Verlauf

Runner 1.8.0 ergänzt eine flüchtige, nach 30 Sekunden verfallende Plan-Beobachtung und bestätigte, begrenzte CLI-Verlaufspakete. Die Planansicht liest beim Öffnen sofort, danach bei einem aktiven Lauf alle 2 Sekunden und ohne aktiven Lauf alle 16 Sekunden; nach einer eigenen Aktion liest sie sofort neu. Ein verborgener Tab liest nicht, seine Beobachtung verfällt, und beim Zurückkehren öffnet die Ansicht sie mit einer sofortigen Abfrage neu. Unveränderte autorisierte Antworten übertragen keinen Zustand (ETag/304). Ohne Planansicht gibt es keine Browser-Planabfragen. Der Runner prüft beobachtete Pläne alle 2 Sekunden, unbeobachtete aktive Jobs alle 15 Sekunden und leeren Betrieb alle 60 Sekunden; Heartbeats und die Offline-Grenze bleiben unverändert.

Der neue Verlauf wird im vorhandenen Sitzungsjournal atomar mit Ereignisbeleg und Runner-/Plan-Checkpoint gespeichert. Ein Fortschrittspaket enthält nur die Änderungen und verwendet den bereits dauerhaft gebundenen Ausführungsauftrag. Der eigene Verlaufscursor wächst strikt; Bestätigung und Wiederabgleich benutzen weiter die bisherige Ereignisfolge. Text, Werkzeuge und TODOs bleiben diagnostisch, die finale Antwort bleibt maßgeblich. Ältere Runner erhalten keine neue Nachricht und zeigen für Codex/Claude „Runner aktualisieren“. Größenlimits, Redigierung, Ereignisgrenze und Anzeige stehen in [PagesRunner.md](./PagesRunner.md#remote-live-verlauf-und-zuschauer-runner-180).

## Lange CLI-Läufe

Neue Remote-CLI-Knoten benötigen Runner 1.9.0 und dessen Chunk-Fähigkeit. Die private Rohhistory wird während des Laufs in 4-MiB-Chunks geschrieben; eine kumulative 32-MiB-Grenze gibt es nicht mehr. Native terminale Ergebnisse und bestätigter Closeout bleiben separat und erzeugen höchstens einen Erfolgscheckpoint. Der bestehende Ergebnisstring samt Remote-Herkunft bleibt für Parameterbindungen erhalten.

Die öffentliche Konsole hält 150 Ereignisse, lädt frühere Abschnitte über Sequenzcursor und streamt den erlaubten vollständigen Download aus dem Session-Journal. Alte Retention, fehlender Verlauf und konkrete Lesefehler werden angezeigt. Einzelereignis-, Ergebnis- und Dateisystemgrenzen sowie Upgrade und Recovery stehen in [PagesRunner.md](./PagesRunner.md#fortlaufende-ausgabe-und-getrenntes-ergebnis-runner-190). Eine History-Abfrage startet und rekonstruiert keinen Agenten.

## Remote-Kommunikation

Runner 1.10.0 ist für neue Remote-Starts erforderlich. Mehrere Remote-Läufe laufen unabhängig parallel, höchstens vier je Host-Konto; wartende Jobs nennen `capacity` oder `workspace`. Profile verschwinden bei Verbindungsproblemen nicht mehr, sondern zeigen ihren Zustand. Stop wird dauerhaft gespeichert, versuchsgebunden zugestellt und getrennt nach angefordert, empfangen und bestätigt angezeigt. Fristen, Zustände, Upgrade und Rollback beschreibt [PagesRunner.md](./PagesRunner.md#remote-kommunikation-parallele-läufe-und-stop-runner-1100).

## Decision, boolesches Ergebnis und Ereignis-Eingang

Die Node **Decision** verzweigt einen Plan anhand des booleschen Ergebnisses eines Agenten. Ein Agent mit verbundenem Ergebnis-Ausgang `passed-out` meldet `true`, wenn sein Abschlussbericht angenommen wurde, und `false`, wenn der Bericht gültig ist und nur nicht erfüllte Kriterien oder offene TODOs enthält. Fehlende, unlesbare oder widersprüchliche Berichte und technische Fehler bleiben Fehler des Agenten und werden nie zu `false`. Der Scheduler wertet die Decision selbst aus (kein Modell, kein Provider) und aktiviert genau einen der Ausgänge `true-out` oder `false-out`; der nicht gewählte Zweig und alles dahinter gilt als `skipped`.

Bei **jedem** Durchlauf liest die Decision das Ergebnis des zugehörigen Agentenstarts neu (`Quelle#Start`); ein früherer Wert, ein bereits gelesener Start oder eine verspätete Antwort einer älteren Runde wird nie als neues Ergebnis verwendet, ein fehlender Wert lässt die Decision mit `plan_decision_input_invalid` fehlschlagen. Der **Ereignis-Eingang** `event-in` eines Agenten startet einen bereits gelaufenen Agenten erneut: Das Textergebnis des Senders wird als Folge-Prompt in dieselbe offene ACP-Sitzung gesendet, nicht als erneute Hauptanweisung (`created`/`continued`/`recovered`; fehlt die Sitzung, startet eine neue und wird als `recovered` gekennzeichnet). Ein Sender ohne nutzbaren Text (`plan_event_prompt_empty`), mehr als 100000 Zeichen, mehr als 25 Starts je Knoten (`plan_activation_limit`) und nicht unterstützte Orte (Gruppen, Schleifen, Remote, Nicht-ACP-Runner, Tickets mit Completion-Gate) werden mit konkreten Gründen abgelehnt.

Vertrag, Randfälle, Pause/Fortsetzen, Persistenz und Grenzen stehen in [backend/service/agents/branching/README.md](../backend/service/agents/branching/README.md). Im Editor tragen die Ports eigene Farben und Beschriftungen (Bedingung/Boolean violett, `true` grün, `false` bernstein, Ereignis blau); eine Kante endet exakt auf der Mitte ihres Ports, auch nach Zoom und Größenänderung.

## Pläne rufen Pläne auf (Jump und Signal)

Ab Vertragsversion 19 kann ein Plan an einem benannten Einstieg eines anderen
Plans einen neuen Run starten und, je nach Einstellung, auf dessen Ende oder auf
eine Zwischenmeldung warten. Der gerufene Run ist ein gewöhnlicher, eigener Run
des Zielplans mit eigener Run-ID, eigenem Verlauf und eigenem Schutz des
Workspaces. Drei Nodes tragen den Aufruf: **Jump IN** (Einstieg), **Jump OUT**
(Aufruf) und **Signal senden**. Start und End tragen den Vertrag des Einstiegs.

### Einstiege

Ein Einstieg ist ein Node, an dem ein Run beginnen kann:

- Der **Start** hat den Schalter **Von anderen Plänen aufrufbar**, standardmäßig
  aus. Er trägt optional einen Namen und die Eingaben, die ein Aufruf annimmt;
  die Eingaben bleiben auch bei ausgeschaltetem Schalter gespeichert.
  Pläne, die vor den Einstiegen gespeichert wurden, haben nichts davon und
  starten nur von Hand.
- Der **Jump IN** ist ein benannter Einstieg ohne Flusseingang: Name (bis 120
  Zeichen), ein Schalter, ob andere Pläne ihn rufen dürfen (bei der Anlage an)
  und seine Eingaben. Er steht nur auf der äußersten Ebene, nie in einer Gruppe
  oder Schleife.

Ein Aufruf startet den Plan genau an dem gewählten Einstieg; die anderen
Einstiege nehmen an diesem Run nicht teil, und nur was von ihm bis zu einem End
führt, läuft. Ein ausgeschalteter Einstieg lässt sich nicht rufen. Ein Plan, der
nur Jump IN enthält, lässt sich nicht von Hand starten: Das Starten meldet
`plan_manual_start_unavailable`, die Prüfung den Befund `manualStart`.

### Eingaben und Rückgaben

- Eine **Eingabe** hat einen Namen (Buchstabe zuerst, dann Buchstaben, Ziffern
  und `_`, höchstens 64 Zeichen, je Einstieg eindeutig), einen Typ (`text`,
  `number`, `ticket`, `workspace`, `wiki` oder `asset`), eine Pflichtangabe und
  optional einen Standardwert desselben Typs. Eine Pflichteingabe mit
  Standardwert ist durch ihn erfüllt. Ein Einstieg hat höchstens 16 Eingaben.
- Eine **Rückgabe** wird am End deklariert (Name und Typ, höchstens 16) und dort
  durch die Bindung gleichen Namens gefüllt. Alle Ends, die ein Einstieg
  erreicht, deklarieren dieselben Rückgaben (sonst Befund `returnContract`). Nur
  ein gerufener Run, der erfolgreich endet, gibt sie zurück. Kann ein End einen
  deklarierten Wert nicht liefern, scheitert der Run mit
  `plan_jump_input_invalid`, statt weniger zurückzugeben.
- Der **Jump OUT** trägt Eingaben und Rückgaben des Ziels so, wie sie waren, als
  der Einstieg gewählt wurde; jede Eingabe füllt eine Bindung gleichen Namens.
  Beim Aufruf prüft Pages sie gegen den aktuellen Einstieg und friert Revision
  und Schnittstelle des Ziels in den Aufruf ein. Weicht der Einstieg inzwischen
  ab, scheitert der Aufruf mit `plan_jump_interface_changed`; eine spätere
  Änderung des Zielplans ändert einen laufenden Aufruf nicht.

Werte eines Einstiegs und eines Aufrufs lesen andere Nodes über Bindungen der
Art `port`: `entry:<Name>` am Start und am Jump IN (die angenommene Eingabe),
`run-id-out` (Run-ID des gerufenen Runs), `reason-out` (sicherer Fehlergrund),
`payload-out` (Nutzlast des Signals, nur bei `signal`) und `return:<Name>` (eine
Rückgabe, nur bei `completion`) am Jump OUT. Der Typ des Ports muss zur Eingabe
passen; die Werte eines Jump OUT liest ein Node nur, wenn er im Ablauf hinter
ihm liegt.

### Warten

Der Jump OUT wartet auf eine von drei Bedingungen (`wait`):

- `continue`: Der Plan geht weiter, sobald der Aufruf dauerhaft angenommen ist.
  Das sagt nichts darüber, ob das Ziel schon gestartet ist oder Erfolg hat.
- `completion`: Der Plan wartet, bis genau der gerufene Run erfolgreich endet und
  sein Cleanup bestätigt ist. Danach stehen die Rückgaben bereit.
- `signal`: Der Plan wartet auf das benannte Signal dieses Aufrufs. Das sagt
  nichts über das Ende des Ziels; es läuft danach unabhängig weiter.

Der Node hat die Ausgänge `flow-out`, `error-out` und, bei endlicher Frist,
`timeout-out`. Ist ein Fehler- oder Fristausgang verbunden, gilt der Node als
erfolgreich und der Run geht dort weiter; ist er nicht verbunden, scheitert der
Node und damit der Run mit dem Grund des Aufrufs.

### Fristen

Ein wartender Jump OUT wartet standardmäßig 60 Minuten ab der dauerhaften
Annahme des Aufrufs. Wählbar sind 1 Minute bis 30 Tage (43 200 Minuten) oder
**Unbegrenzt**; bei `continue` gibt es keine Frist. Läuft die Frist ab, ist der
Grund `plan_jump_timeout`. Pausiert der aufrufende Run, läuft die Frist weiter;
der Ausgang wird nach dem Fortsetzen genommen.

### Signale

Der Node **Signal senden** schickt eine Zwischenmeldung ausschließlich an den
Aufrufer des eigenen Runs; ein anderes Ziel gibt es nicht. Er hat einen
Signalnamen (Buchstabe zuerst; Buchstaben, Ziffern, `_`, `.` und `-`; höchstens
64 Zeichen) und optional eine Nutzlast: Typ und Bindung `payload`. Dass die
Meldung nicht zugestellt wird, lässt den Plan nicht scheitern. Das Ergebnis des
Nodes sagt in `signal`, ob die Meldung angenommen wurde (`delivered`), warum
nicht (`reason`) und unter welchem Namen (`name`):

- `delivered`: Die Meldung ist angenommen.
- `duplicate`: Der Aufruf hat ein Signal dieses Namens schon; das erste Signal
  eines Namens gewinnt, jedes spätere wird nicht gezählt.
- `closed`: Der Aufruf ist bereits entschieden.
- `no_caller`: Der Run hat keinen Aufrufer, etwa weil eine Person ihn gestartet
  hat. Er läuft ohne Zustellung weiter (`delivered` ist `false`).

Ein angenommenes Signal bleibt gespeichert, auch wenn der Aufrufer noch nicht
darauf wartet. Wartet ein Aufruf auf `signal` und erhält sein Signal, löst sich
das Ziel vom Aufrufer und läuft weiter.

### Aufrufregister und Identität

Jeder Aufruf wird in einem dauerhaften Register gespeichert, bevor der gerufene
Run entsteht. Seine Identität ist abgeleitet, nicht gezogen: aufrufender Run,
Jump-Node und Start des Nodes (in einer Schleife zusätzlich die Iteration). Ein
neuer Start des Nodes oder eine neue Iteration ist ein neuer Aufruf; ein
wiederholter oder nach einem Absturz wiederaufgenommener Versand desselben
Starts findet seinen Aufruf wieder und legt keinen zweiten an. Der Aufruf hält
das eingefrorene Ziel, die Eingaben, die Wartebedingung, die Frist, den Zustand
(`queued`, `starting`, `running`, danach `succeeded`, `failed`, `timed_out`,
`cancelled`, `accepted` oder `signalled`) und die Run-ID des gerufenen Runs.
Entschieden wird ein Aufruf genau einmal; ein gleichzeitig eintreffendes Signal,
eine Frist oder ein Fehler können einander die Entscheidung nicht streitig machen.
Der gerufene Run entsteht höchstens einmal je Aufruf, auch nach einem Neustart
von Pages.

Die Lauf-Ansicht des aufrufenden Runs zeigt am Jump-Node nur den Stand des
Aufrufs (Ziel, Zustand, Run-ID, Frist, Grund). Die Ansicht des gerufenen Runs
nennt den Aufruf, der ihn gestartet hat; der Link zum aufrufenden Run erscheint
nur für Personen, die diesen Run lesen dürfen. Eingabewerte, Rückgaben und
Nutzlasten stehen nicht in diesen Ansichten.

### Start, Warteschlange und Fehlerfälle

Gerufene Runs starten über die Engine von Pages, nie durch Verdrängen eines
anderen Runs. Ein Aufruf, dessen Zielplan oder benötigter Workspace noch von
einem anderen Run belegt ist, bleibt in der Warteschlange (`plan_jump_start_blocked`
beschreibt das Warten) und wird beim Ende eines Runs und danach alle fünf
Sekunden erneut versucht. Je Zielplan wird pro Durchgang der älteste Aufruf
versucht.
Wartet ein Aufruf auf einen Run, der selbst auf den aufrufenden Run wartet,
scheitert er mit `plan_jump_resource_cycle`, statt ewig zu warten.

### Pause, Stopp und Neustart

Stoppt der aufrufende Run oder endet er, bricht Pages seine offenen Aufrufe ab
(`plan_jump_cancelled`): ein noch nicht gestarteter Start wird zurückgezogen,
ein laufender gerufener Run wird gestoppt. Gestoppt werden nur die an den
aufrufenden Run **gebundenen** Ziele. Ein Aufruf mit `continue` und ein Ziel, das
nach einem Signal weiterläuft, gehören dem aufrufenden Run nicht mehr; sie laufen
weiter. Endet ein gerufener Run, ohne dass sein Cleanup bestätigt ist, gilt der
Aufruf nicht als Erfolg; der Grund ist `plan_jump_cleanup_open`.

Nach einem Neustart von Pages werden Aufrufe, deren aufrufender Run nicht mehr
aktiv ist, abgebrochen; alle anderen offenen Aufrufe nimmt der wartende
Jump-Node oder die Warteschlange wieder auf. Ein Aufruf, der ausgelaufen oder
abgebrochen ist, bevor sein Ziel gestartet wurde, startet nie.

### Workspace gemeinsam nutzen

Standardmäßig bekommt das Ziel einen eigenen Workspace-Schutz. Mit **Gemeinsam
mit diesem Plan** (`workspace: shared`) übergibt der aufrufende Plan seinen
Workspace für die Dauer des Aufrufs; das geht nur mit den beiden wartenden
Bedingungen `completion` und `signal`. Pages bringt den aufrufenden Run vorher
zur Ruhe: Es wird nichts Neues gestartet, die übrigen laufenden Nodes laufen
aus und werden nie abgebrochen. Danach gehen seine Schreibreservierungen, die
die Ressourcen des Ziels berühren, an den gerufenen Run und nach dessen
bestätigtem Cleanup an den aufrufenden Run zurück; ein bereits beendeter Aufrufer
bekommt sie nicht zurück. Ressourcen, die ein anderer Run hält, bleiben dort, und
das Ziel wartet darauf wie jeder Run. Offene Sitzungen, ein zweiter gleichzeitig
wartender Aufruf oder Arbeit, die vor der Frist nicht zur Ruhe kommt, verweigern
die Übergabe mit `plan_jump_handover_unavailable`.

### Grenzen

- Die Eingaben, die Rückgaben und jede Nutzlast eines Signals sind je auf 200 000
  Zeichen serialisierter Werte begrenzt. Pages weist zu große Werte ab
  (`plan_jump_payload_limit`) und kürzt nie.
- Höchstens 16 Eingaben und 16 Rückgaben je Einstieg und End; Namen von Einstiegen
  und Jump OUT bis 120 Zeichen.
- **Zyklen werden abgelehnt**, direkte wie indirekte: Ein Plan darf weder sich
  selbst noch einen Plan rufen, der ihn über eine Kette von Aufrufen gerufen hat.
  Pages liest die Kette beim Aufruf aus dem Register der tatsächlich laufenden
  Aufrufe, auch bei `continue`; der Grund ist `plan_jump_cycle`, in der
  Planprüfung der Befund `jumpCycle`.

### Rechte

Der gerufene Run läuft mit den Rechten der Person, die den aufrufenden Plan
ausführt, nie mit denen des Besitzers. Pages liest und beurteilt den Zielplan als
diese Person und prüft Lese- und Startrecht, Revision, Ressourcen, Workspaces,
Maschinen und Scripts beim Anlegen des gerufenen Runs erneut wie bei einem Start
durch eine Person. Ein Plan, den die Person nicht lesen oder starten darf, ist
nicht rufbar (`plan_jump_target_unavailable`).

### Fehlercodes

Die Codes eines Aufrufs tragen das Präfix `plan_jump_`:

- `plan_jump_invalid`: Ein Jump- oder Signal-Node ist nicht richtig eingestellt.
- `plan_jump_target_unavailable`: Der Zielplan fehlt, ist der Person nicht
  freigegeben oder nicht startbar.
- `plan_jump_entry_unavailable`: Der Einstieg fehlt, ist nicht freigegeben oder
  führt nicht zu einem End.
- `plan_jump_interface_changed`: Der Einstieg hat sich seit der Wahl geändert.
- `plan_jump_input_invalid`: Ein Wert fehlt oder hat den falschen Typ.
- `plan_jump_payload_limit`: Die Werte überschreiten die Grenze.
- `plan_jump_cycle`: Der Aufruf würde einen Kreis schließen.
- `plan_jump_timeout`: Die Frist ist abgelaufen.
- `plan_jump_target_failed`: Der gerufene Run ist gescheitert.
- `plan_jump_target_cancelled`: Der gerufene Run wurde gestoppt.
- `plan_jump_no_signal`: Der gerufene Run endete ohne das erwartete Signal.
- `plan_jump_cleanup_open`: Das Cleanup des gerufenen Runs ist nicht bestätigt.
- `plan_jump_handover_unavailable`: Der Workspace lässt sich nicht sicher
  übergeben.
- `plan_jump_resource_cycle`: Aufrufer und Ziel warten gegenseitig auf einen
  Workspace.
- `plan_jump_cancelled`: Der aufrufende Run wurde gestoppt oder beendet.
- `plan_jump_start_conflict`: Der gerufene Run existiert schon, oder der Aufruf
  wurde zurückgezogen.
- `plan_jump_start_blocked`: Das Ziel muss warten, weil Plan oder Workspace
  belegt sind.
- `plan_jump_invocation_missing`: Der gespeicherte Aufruf wurde nicht gefunden.

Die Agentenwerkzeuge und Pica melden einen nicht lesbaren Jump- oder
Signal-Node als `graph_invalid`. Die Planprüfung nennt ihre Befunde mit
`jumpTarget`, `jumpEntry`, `jumpInterface`, `jumpWait`, `jumpTimeout`,
`jumpWorkspace`, `jumpInput`, `jumpBoundary`, `jumpCycle`, `returnContract`,
`signalName` und `manualStart`.

### Agentenwerkzeuge und Notation

`create_plan` und `update_plan` legen die Nodes mit `addNode` an
(`type: jump` mit `direction: in` oder `out`, `type: signal`) und ändern sie mit
`updateNode`; Start (`name`, `callable`, `inputs`) und End (`returns`,
`bindings`) tragen ihre Felder ebenso. Listen und `bindings` werden als Ganzes
ersetzt. Ein neuer Jump IN ist aufrufbar; ein neuer Jump OUT hat noch kein Ziel, geht
ohne Warten weiter (`continue`), hat eine Frist von 60 Minuten und behält seinen
Workspace. Die
Ausgänge `error-out` und `timeout-out` verbindet `connect` mit `fromPort` und
`toPort: flow-in`; ein Wertport (`entry:<Name>`, `run-id-out`, `reason-out`,
`payload-out`, `return:<Name>`) an `input:<Name>` eines Nodes mit Eingaben oder
an `payload-in` eines Signals ist die Bindung `port` dieser Eingabe.

In der Plan-Notation heißen die Nodes `type=jump` (mit `direction=in|out`) und
`type=signal`. Die Attribute tragen die Namen der Felder: `name`, `isEnabled`
(nur bei `false` geschrieben), `inputs` und `returns` (als `name`, `name:typ`,
bei Eingaben `name!` für Pflicht, bei Standardwerten als JSON), `target` (JSON),
`wait`, `signalName`, `timeoutMinutes` (Minuten oder `unlimited`), `workspace`,
`payloadType`; am Start `name`, `callable` und `inputs`, am End `returns`. Kanten
verlassen einen Jump OUT mit `[branch=error]` oder `[branch=timeout]`; ein
Wertport wird als `[in=<Eingabe>, port="entry:<Name>"]` gelesen. Was ein Plan
ohne diese Felder nicht hat, schreibt die Notation auch nicht, und sie liest
jede geschriebene Form unverändert zurück.

## Sequenzanzeige des Laufs

Die untere Lauffortschrittsanzeige nummeriert ausschließlich Ausführungen von Agents und Scripts. Start, Ende, Decision, Stack, Parameter sowie Loop- und Group-Container erhöhen den Zähler nicht; sie bestimmen nur Reihenfolge, Wiederholung und Auswahl. Jede Ausführung ist ein eigener Block: jeder Start eines Knotens (`activation`, frühere Starts aus `history`) und jedes Mitglied je Loop-Durchlauf (`run.loops[].iterations[].nodes`). Der Blockschlüssel ist `Knoten#Start` bzw. `Loop#Durchlauf/Mitglied` und damit derselbe, wenn ein geplanter Block später tatsächlich startet. Die Auswahl öffnet den Datensatz genau dieser Ausführung; ein früherer Start zeigt den in `history` gespeicherten Stand.

Die Projektion (`app/components/agents/plans/plan-step-sequence*.ts`) wird bei jedem Polling-Stand vollständig aus dem aktuellen Run-Datensatz und der ausgeführten Planrevision berechnet. Mehrfach zugestellte oder wiederholt gelesene Stände ergeben dieselben Blöcke. Verspätete Ergebnisse älterer Starts verwirft bereits der Scheduler (`isStaleStart`). Ein fortgesetzter Run (`origin.kind = "resume"`) übernimmt die bestätigten Ergebnisse und ergibt damit dieselbe Historie ohne Doppelblöcke. Ein Neustart ist ein eigener Run mit eigener Sequenz.

Tatsächlich gestartete Blöcke stehen zuerst, in Flussreihenfolge. Die Knoten eines Ereigniszyklus werden Runde für Runde verschränkt: Das Ziel des Ereignisses und alle Knoten seiner Region, die zum Sender führen, wiederholen sich je Runde. Danach folgen geplante (sichere) und angenommene (unsichere, schraffierte) Blöcke. Schätzungen verschieben deshalb nie die Nummer eines gestarteten Blocks. Regeln der Vorschau:

- Count-Loop mit bekannter Anzahl: alle Durchläufe geplant. Bei `max` mit aktiver Endbedingung ist nur der erste Durchlauf sicher, die übrigen sind Annahmen. Eine erst im Lauf bekannte Anzahl gilt bis dahin als ein angenommener Durchlauf.
- While-Loop: Nur der nächste Durchlauf nach dem letzten bekannten Check wird angenommen. Ein `false`-Check entfernt ihn, ein weiterer Durchlauf fügt den nächsten hinzu.
- Offene Decision: Der `true`-Zweig wird als Annahme fortgeschrieben, Knoten nur des `false`-Zweigs fehlen. Nach der Entscheidung zählt nur der gewählte Zweig; übersprungene Knoten verschwinden aus der Vorschau. Läuft oder lief der Sender eines Ereignisses in dieser Runde sicher, folgt die nächste Runde als Annahme.
- Ein beendeter Lauf zeigt keine Annahmen mehr; nicht erreichte geplante Knoten bleiben als nicht gestartet sichtbar.

Der Zähler zeigt die aktuelle Position und den Gesamtumfang, bei Annahmen als `3 / ca. 9`. Darunter steht getrennt die Zahl tatsächlich erfolgreich abgeschlossener Ausführungen. Wiederholungen tragen die Durchlaufnummer (`↻2`, im Namen „Durchlauf 2“).

## Ticket parameters and assets

Declare a single parameter of type `ticket`, for example `ticket` or `referenz`.
Its saved value stays `{ "type": "ticket", "ticketId": "…" }`; users do not
select an additional asset parameter. At execution, Pages resolves it to:

```ts
{
  id: "ticket-id",
  key: "PROJ-42",
  title: "Ticket title",
  description: "The complete, untrimmed ticket description",
  assets: [
    { source: "ticket", id: "attachment-id", link: "/aufgaben/attachments/attachment-id" }
  ],
  markdown: "# PROJ-42: Ticket title\n\nDescription and stored acceptance criteria",
  version: "opaque revision"
}
```

| Placeholder              | Instruction text                                                     | Separate file delivery |
| ------------------------ | -------------------------------------------------------------------- | ---------------------- |
| `{{ticket.description}}` | Exact complete description                                           | None                   |
| `{{ticket.assets}}`      | Asset references with parameter name, ticket ID and key              | All ticket assets      |
| `{{ticket}}`             | Compatible complete ticket text, including title and stored criteria | All ticket assets      |

The same syntax works with any declared ticket parameter name, such as
`{{referenz.description}}` and `{{referenz.assets}}`. Substitution happens only
once: placeholders inside a description or file are literal data. Repeated
placeholders do not duplicate the files within a parameter. Each delivered file
carries its parameter name, ticket ID/key, original reference and filename;
two parameters selecting the same ticket retain two distinct associations.
An empty asset list is valid and leaves the full description available.

Assets include every ticket attachment and used Markdown image/file references
to `/aufgaben/attachments/<id>`, `/wiki/attachments/<id>` and
`/agent-assets/<id>`, including reference-style Markdown links. As with Pages
wiki references, a server address or deployment prefix can precede these paths;
only the Pages identifier is resolved, never an external network resource.
Duplicate references are delivered once per parameter. Code examples do not
request files. External or relative PNG/TXT links and images must first be
uploaded to Pages; they fail explicitly instead of becoming filename-only input.
PNG images and complete UTF-8 text files are supported (including TXT uploaded
as `application/octet-stream`); other binary formats fail explicitly. A plan
step receives at most 64 files and 512 MiB (536,870,912 bytes) of unencoded
file contents in all. The first 10 MiB are read into memory and
offered to the model as before; every further file is measured as a stream and
reaches the agent as an original file only, in a copy inside its workspace, so
memory and model content stay bounded. Files an agent downloads or returns keep
their own limit of 10 MiB. Exceeding a limit fails the run without truncating
or omitting a file.

Direct runs and Agent Plans share this resolution and delivery path.
OpenAI, OpenRouter, Anthropic and Google API agents receive native image blocks
and separate complete text blocks. Codex, Claude and OpenCode ACP sessions receive PNG
image blocks after the adapter advertises image support; text is an embedded
resource when supported, otherwise a complete separate text block. Standalone
text-only CLI requests do not support file delivery and report
`parameter_asset_transfer_unsupported` when files are selected. A model/provider that rejects image input fails the run;
Pages never silently falls back to metadata or another model.

For a following agent in a plan, bind the same ticket source to its ticket
parameter. Pages resolves that ticket again under the executing user's current
rights and retains the description, asset references and parameter association.
An agent result is text: a result-to-ticket connection is refused with the
explicit `ticketHandoff` graph finding. A text result derived from ticket assets
also requires those same tickets and asset lists to be bound to the receiving
agent; otherwise the runtime reports `parameter_asset_transfer_unsupported`.
Runtime-native subagent delegation is
outside Pages' structured handoff contract; it is not a way to obtain additional
Pages permissions or a guaranteed asset transfer.

Every file read uses its original ticket, wiki or staged-asset access policy.
Ticket selection and sharing never grant file rights. Plan snapshots contain
references, not file bytes or reusable download credentials. Immediately before
the API/ACP prompt, Pages rechecks the executor, ticket and each file. Changed
asset references between preparation and transmission require a new run. Text,
status and checkbox revisions alone do not invalidate the file handoff; ticket
and file authorization are still checked against current state. Missing,
deleted, inaccessible, unreadable, invalid-UTF-8 and oversized
files produce an explicit error; the prompt is not sent partially. Historical
run reads also reauthorize the original asset references, even after their
links have been removed from the ticket description.

## Agent Plans

Under **Agents → Agent Plan** (`/agents/plans`) the plan editor is one
[React Flow](https://reactflow.dev/) canvas over the whole content area beside
the global navigation, from the global header to the bottom of the window.
It shows only the nodes, their connections and one compact zoom bar
at the top left: **−**, the current zoom in percent, **+** and **Fit all nodes**.
An expandable plan/run panel floats inside the editor, alongside the zoom bar
on wide canvases and below it on narrow ones. It is independent of
the graph and its zoom. There are no permanent side/bottom panels or MiniMap;
the canvas has no frame and no scroll area of its own. The Pages background and its
dotted raster continue under the graph in the light/dark semantic palette; the
dots fade out towards the edges. Drag the empty area to pan; the wheel or pinch
gesture zooms. Fitting keeps the existing positions and leaves room for the zoom
bar. The initial fit runs when the graph opens; run-status updates keep the
viewport and selection, and the canvas follows window and sidebar resizing.

Without a `planId` in the address the editor opens the plan named **Task2**
among the plans you may read, your own one first. This is a provisional
default, not a stored setting, and nothing is created for it. A `planId` in the
address takes precedence. If the requested plan or Task2 is missing or not
readable, the canvas stays empty and says so; no other plan is opened instead.
The panel starts collapsed on every page opening; its state is not stored.
Its header shows project, workspace, server status and Play/Pause/Resume/Stop.
Expand it to choose a plan, rename it, select a project and one of its
workspaces, and explicitly save. Full context names stay available in the
expanded panel. Workspace administration uses the existing management page.
The existing Pica plan operations and their save paths remain: the owner and
the members and leaders of a plan's team (see Team plans and templates) save and run it.
Readers a plan is only shared with see control metadata without private run
outputs and cannot edit or run the plan.
Polling failures leave the editor and local draft mounted. Run actions remain
disabled until the server can be reached again; reconnect only reads state and
never resends a mutation. The panel's controls stay visible while its expanded
content scrolls.
The zoom bar sits directly below the panel in the same floating stack and
follows its expanded or collapsed height. The stack stays inside the editor
when the navigation or window changes size; pan and zoom move only the graph.

Move nodes, frames, starts and ends by their header or checkpoint symbol.
Canvas coordinates range from 0 to 6000 and are stored as whole numbers;
fractional pointer coordinates round to the nearest whole number, without
snapping to the dotted raster. Pan and zoom change the view, not the saved
coordinates. Names, instructions, parameters and supported run options are
edited directly on each agent node.

An ACP group is a yellow session container on the grid, with no
flow, input, result or session ports. Agent connections determine execution;
the frame is never an additional executable step. The first member sets the
technical runner class: Codex, Claude Code or OpenCode over ACP. Other runner
classes and API agents are refused without reconfiguration. Empty groups remain
neutral drafts and may be saved, but cannot run.

Members keep their own ports and may connect to agents inside or outside any
frame. Moving an agent across a frame preserves its connections and bindings.
Only explicit flow edges add dependencies; the group's positions and membership
order add none. Simultaneously ready turns of the same group queue in the
scheduler's stored frontier order. Independent groups keep their own concurrency.
The common workspace of one group is protected by this serial turn queue.

A loop-boundary move is refused when it would discard flow connections, result
bindings or the loop's condition. Disconnect or unbind the affected items, or
clear the condition, before moving the member. Dissolving a group or loop keeps
its members and internal connections; connected frame edges, frame input aliases
and previous-iteration bindings must be repaired explicitly first. Pages does not
invent replacement flow connections. The editor and the agent tools apply the same rule.

The header shows the runner, a readable status and successful agent steps over
the known group membership of the selected run. Failures and blocked inputs
precede activity; unfinished groups reflect pause and stop controls. Failed or
cancelled steps never count as successful. Missing run membership or access
errors show an unknown total; an empty total paints no completed ring. The finite
DAG scheduler does not implement dynamic iterations.

When a recorded failed or cancelled predecessor prevents a node from running,
the run details name that predecessor. Older runs and branches without a proven
dependency may have no recorded source; Pages does not guess one.

The chevron collapses the frame into a compact card with a small ring and its
count beside it. This is local React state, initially open and reset by a new
visit/reload; it neither saves the plan nor controls execution. Hidden members
remain in the graph. External lines keep their original agent names and link
identities, ending at noninteractive visual anchors on the compact card. These
anchors are not group ports and cannot create new connections. Dense external
links have spaced labels naming the actual agents and short leader lines to
their noninteractive anchors; the frame stays compact. Expanding restores
the same member positions, internal/external edges and selection without moving
the viewport. Names remain available through focus and tooltips.

Older JSON plans are upgraded idempotently when read and before saving or run
preparation. A legacy frame edge is resolved only when exactly one entering or
leaving member exists. Otherwise the original edge remains and blocks execution;
the group editor offers an explicit agent endpoint choice. Legacy input aliases
become their actual member bindings/defaults; original boundary definitions stay
readable as provenance. No historical run snapshot is rewritten. The existing
JSON schema needs no SQL migration. Removing only a frame requires unresolved
legacy frame edges to be repaired first and keeps all member connections.

Every member must resolve to the same adapter, connection, model, reasoning,
workspace/directory, tools, permissions and sandbox; inherited defaults are
resolved first. Conflicts identify the agent and setting. The first member that
actually runs opens one ACP session per group and run. Subsequent members send
turn-scoped instructions through `AcpSession.next` and `session/prompt` to that
same session in the same process. The session is retained until every actual
member has succeeded, or run closeout/Stop ends it. This includes a later
frontier whose member depends on work outside the group. A failed
opening, missing continuation method, changed effective runtime or lost process
never permits a silent replacement session. Each turn reauthorizes access.

The footer's read-only ACP identifier belongs to the selected run and group;
without a real recorded identifier it says "not created yet". ACP identifiers
are not native thread IDs, process IDs or durable restart handles. After a
process exit or host restart, continuation of a lost retained session blocks rather
than opening an empty context. A deliberately new run gets a new session. Every
group turn still requires accepted business progress. Pause drains active work
and preserves retained sessions; Stop revokes access
and closes active or idle retained sessions. Credentialed provider continuation
must be verified separately for each installed runner version; a local dummy ACP
peer proves only Pages' protocol, queue and error handling.

An earlier practical example used a standalone proof script with transient
definitions, in-memory plan storage and the Codex adapter. That script was
removed with the former test infrastructure; the example cannot be rerun from
this checkout. Credentialed provider continuation still requires separate
authorized verification.

A parameter node contains one name and one value: string, finite number or a
single valid JSON value, including an object or array. Invalid JSON is rejected
without creating fields from its properties. Numbers and JSON are passed as
text to the existing agent text parameters. Workspace and wiki references are
single values of their existing types and require matching input ports and
current resource access.

Drag from an **OUT** port to a compatible **IN** port, or click the OUT and
then the IN. While a connection is open, INs that accept it are marked green
and the others dashed; a release on the empty grid or Escape adds nothing:

- Solid **Flow OUT → Flow IN** edges control order. Agents have both ports;
  a **Start** has only OUT and an **End** only IN.
- Dashed **Data OUT → named Data IN** connections bind values directly to an
  agent parameter. Data alone never schedules a node.
- A ticket node is a value source, not a step: it has one **Ticket OUT** and no
  flow ports, and needs no Start. Connected to a ticket parameter, the agent
  receives the complete ticket as that parameter's value when the plan runs; a
  text parameter of an earlier plan still receives the ticket markdown. Plans
  that used tickets as flow checkpoints open with direct edges between the
  neighbours of those tickets. A ticket's status never changes implicitly.
- The ticket field of a ticket node opens a large choice below it:
  search by key or title, a **Kanban phase** filter from the project's own
  workflow (menu and chips share one state; several phases combine with OR,
  the search with AND), and an order by title, creation or change time in
  either direction, newest change first by default. Opening it reads the
  project's visible, active tasks and subtasks again; archived, hidden and
  other projects' tickets never appear, also not in the count. Only choosing a
  row changes the node's ticket; arrows move, Enter chooses, Escape closes, and
  keys typed there never reach the canvas.
- A data IN accepts one source. Disconnect before rebinding. Wrong directions,
  unknown ports, incompatible types, duplicate connections and flow cycles
  are rejected. Predecessor-result connections are optional and require a flow
  path from the producing agent to the consuming agent. A flow edge alone
  passes no result: the result reaches an agent only through a declared text
  input bound to that result whose placeholder, such as `{{ergebnis}}`, its
  AGENT.md uses, once and as plain text. A bound result that AGENT.md does not
  use is marked unused and passes nothing. A placeholder without a source is
  refused before Play, named as ambiguous when several earlier agents could
  provide it; a result is never picked by itself.

Click a connection or its labelled chip, then use its **Disconnect** button to
remove it alone; both nodes stay.
Square flow handles and round data handles have larger pointer hit areas;
labelled port buttons offer the same validated connections from the keyboard.
Every connection is a soft Bezier curve, also its preview while it is drawn and
while nodes move: flow connections are solid, data connections dashed; both
have directional arrows, labels and visible selection. Invalid targets are
marked in the preview, and a refused IN chosen with the port buttons is named
below the zoom bar.
The node menu holds only **Delete**: it removes the node together
with its own connections, never the referenced ticket, agent or run history.
Delete or Backspace removes the selected
node or connection while the grid or the selected node's header has focus, but
never while a field, menu or dialog has it.

An executable plan needs at least one usable agent, an explicit Start and a
reachable End. Every flow node must be reachable from a Start and lead to an
End; every required flow IN/OUT must be connected. Required agent inputs,
including a configured working directory, need connected, nonempty values.
Adding an agent node asks for a permitted connection/model pair and creates an
independent node configuration. Its working-directory input binds to the plan's
workspace. The pencil edits its name, instructions, typed parameters, run
options, model and reasoning level. Changing a model keeps instructions, inputs,
bindings and run options; unsupported options need an explicit correction.
Node templates remain optional independent copies, subject to current model
and resource rights at save and insertion. A withdrawn selection remains visible
and is refused at save and Play without a fallback. Inside an ACP group, models
of another runner are not listed; detach the node to select them.
In the node editor the execution target stands once above the
model choice. Pica, agent profiles, plan nodes, the palette, node cards and
page agents use this one choice with the same fixed measures: 40 px
fields, 36 px rows and 20 × 20 provider tiles, with model and reasoning side by
side. On the 320 px agent node card (310 px in a group's compact card) the
footer holds two equally wide fields that name the choice by badges: the
model's tile and short name, cut with an ellipsis and complete in its
tooltip, and the reasoning level's badge. Claude models are outlined in
Claude's orange, OpenAI models in the green of the ChatGPT tile; an OpenAI
name drops its leading "GPT-" there (`6.2 Astra`), so the end that tells the
models apart stays visible, while the tooltip and screen readers keep the full
name. Antigravity models are outlined in Antigravity's blue; a name that does
not fit drops its family word (`Gemini`, `Claude` or `GPT-`, such as `4 Argon`
or `Sonnet 5.5`), and a name that still does not fit is cut. Choosing another
model or level changes only the badge, never the field or its arrow. The
levels come from the model's catalog entry: a model with a single level shows
it without an arrow, a model without levels keeps a greyed level field with a
dash and no arrow, and a missing model reads "Modell fehlt" in the warning
color. A saved model that the node can no longer use, such as one that cannot
call the tools of an agent plan, reads "Modell nicht nutzbar" there and names
its reason in the tooltip; it is neither replaced nor offered as a new choice.
Its panel starts with a search field and lists the target's models under
collapsible provider groups in a fixed order (Claude Code, Codex, Antigravity,
OpenCode, Z.AI Coding Plan, OpenRouter, then other API connections), each
header naming the access and model count. OpenRouter is an independent agent
provider with the catalog of its own API connections and model IDs without an
added runtime prefix. The Z.AI Coding Plan is a provider group of its own with
the Z tile: it holds exactly the `zai-coding-plan/…` models of the OpenCode
connections that store a Coding Plan key, and such a connection stands there
even while it lists no model. The group OpenCode lists only OpenCode Zen
models (`opencode/…`) whose catalog states a prompt and completion price of
exactly zero, including when its connection has an explicitly stored key; a
model with a price or without a stated price is neither offered nor accepted
for a new choice on the server (`modelConsumerRefusal`,
`isOpenCodeConnectionModel`). The search keeps both groups apart: a Coding
Plan model does not carry OpenCode's name in its search text. Pages never
attaches keys from other API connections to an OpenCode connection. The
OpenCode inventory of a remote runner is the host's own and keeps its models. Rows show the short catalog name without
a trailing "Free". A green Free badge marks only a model whose catalog states a
prompt and completion price of exactly zero for that very variant; a missing
price is never free. Only chat models are listed: text in, text out, no image,
video or audio output, and tool calls, as the stored catalog states them. No
catalog states a model's purpose, so the classification and moderation models
the ticket names (`openai/gpt-oss-safeguard-20b`, `meta-llama/llama-guard-4-12b`,
also under an OpenCode provider prefix) are left out by their exact ID; the
safeguard model states text in and out and tool calls like a chat model. A
saved assignment to a hidden model stays and shows as unavailable. The search
covers name, model ID, tool, connection, access and source of every model,
without regard to case or accents, also in closed tools. It opens the tools
with matches, names their matches ("n Treffer"), highlights the matching text
and restores the previous collapsed state when cleared. The field shows the
match count and a clear button. Arrow keys move, Enter chooses or folds,
Left/Right fold while the search is empty, the first Escape clears the search
and the second closes the panel. The models come complete with the page. The
panel also reads the stored catalog state of every connection the person may
use (`GET /agent-api/model-catalogs`, no provider is asked): each such
connection stands as a source in its tool, also with no listed model. An empty,
failed or unconfirmed catalog gets a status line in its source, which the
search keeps; a catalog that offers models of which none fits the place gets a
neutral line instead. Only administrators see "Erneut laden", which reloads
exactly that connection (`POST /agent-api/model-catalogs`); an API connection
whose access is not confirmed gets its access checked first (metadata only, no
model call), because a listing alone never confirms access, and a passed check
lists its models; a check that did not pass leaves the line and says the
catalog could not be reloaded. Other accounts see the note that an
administrator can reload. A saved model that is no longer
available shows a warning ring, its ID, the reason and a row at the top of the
panel; it stays saved until another model is chosen. A place whose connections
follow another account than the viewer's, the model dialog of an agent in a
chat, receives the states of exactly the connections of the agent's account
that an agent can run with its model overview, so a connection without a model
stands there too; an administrator's reload makes the dialog read that
overview again. OpenRouter and the other direct API connections have no chat
adapter: they appear for plan nodes and (OpenRouter for speech recognition,
speech output and decisions), but not for Pica, agent profiles and the chat.
The selection stores the listed model's full connection, route, model and
provider. Every model choice, the list and its search alike, holds only the
models its place can use, judged by the one rule the server applies when it
saves or starts the model: a node of an agent plan needs a model that calls
tools and is no decision, speech output or transcription model; decision models
appear only for group chat decisions and model decisions; Pica and agents need
a model with a chat adapter; speech recognition and speech output take only
their own models. A Free mark changes none of this. A connection that is off or
unverified, another execution target or another runner in an ACP group removes
its models from the list as well, and switching the connection, the access or
the target updates it.
Double-clicking an
agent node opens its PageAgentCLI console instead: the fixed ticket panel over
the dimmed plan with the node's session history, workspace and Git state,
requested and confirmed model and reasoning, context occupancy, token and cache
counts, and an instruction field. Opening it starts no process and closing it
stops neither the session nor the run. A group asks which of its agent steps to
open, and runs other than the newest active one are read only. Template edits, including
edits during an active run, never change existing nodes. Inserting the same
template again uses its current defaults. Existing saved plans receive their
independent copies once at server startup, under their normal revision checks.
Earlier plans keep their values and bindings. They need explicit Start/End
nodes and connected required parameters before Play.

**Ctrl+S** (**Cmd+S** on macOS) saves the plan wherever the focus is in the
editor; nothing is saved automatically. A save persists the metadata,
positions, port references, connections and values. Incomplete drafts can be
saved; invalid connections cannot. Revision checks reject conflicting writes.
During a drag, the shortcut saves the current position in its current frame;
moving farther or dropping it into another frame is a new unsaved edit.
Navigation and tab closing warn about unsaved changes, and run polling does not
replace an edited draft. A stored plan is confirmed by a toast; a running save,
a refused save and a read-only plan are named in a short notice below the zoom
bar. An agent whose current template cannot be loaded is not inserted, and the
group dialog says so. Read-only access also disables React Flow
dragging and connection creation; selection, pan/zoom, the agent console and
the existing read-only node dialog stay available.

Deleting a plan removes it for everyone it is shared with. Only its owner may,
and the server refuses anyone else; the editor offers no delete action. A plan
with a running or paused run cannot be deleted; finished runs stay in the run
records of the agents.

**Play** in the panel requires an explicitly saved draft and always starts a
new run. The server also retains its combined save-and-play action: unsaved
changes of the owner are saved first, under
the same plan, as the next revision, and that revision is started; the new
revision and the run are stored together, so a refused save starts nothing and
a refused start leaves the plan unchanged and the edits in the editor. A plan
that changed elsewhere in the meantime is a conflict and is never replaced by
the older version. Every Play is a new run with its own ID and fresh node
states: results, errors and blocked nodes of earlier runs carry over neither
into the run nor into the parameters of its nodes, and earlier runs keep their
snapshot. During Run, Pausing, Paused and Stop closeout, Play is disabled
with a stop-first explanation. Concurrent starts are rejected for the entire
plan, and working-copy reservations also protect other plans. Solid branches run independently. Non-ACP execution has at most two
concurrent nodes across the service; native ACP starts share the separate global
resource queue described below. A join waits for every incoming predecessor to succeed; a
failed predecessor blocks its continuation. Independent CLI branches may not
write to the same working copy. Within one run, parallel ACP nodes in the
supported read-only mode may inspect the same copy. A direct script is treated
as a writer: order it after any other script or local CLI node that uses the
same resolved copy, so a review cannot observe a simultaneous write. The existing
reservation between separate runs remains exclusive, including read-only runs.
A server restart reconciles interrupted runs and their process state; a remote
job can outlive the Pages process. Working copies are released only after the
original attempt's cleanup is confirmed.

If a workspace conflict refuses Play before a run exists, Pages records the
requester's most recent refusal with its time, attempted revision, affected
authorized nodes and targets when known, and the reservation observation.
The panel labels this as past evidence separately from current Play availability.
A refused save-and-play does not save its draft; a remote registered path is
not presented as a proven canonical identity. Details are hidden if the
requester no longer has access to the target. `read_plan_control` exposes the
same personal refusal to agents. Stable preparation failures, including an
unavailable interpreter and bounded graph-validation findings, are also recorded.
The editor's older-entry action and `read_plan_control` with
`includeStartRejections: true` read one personal entry at a time; pass
`nextBefore` as `beforeRejectionId` for the next page. Entries retain
the attempted revision and remain historical after repair. Findings are limited
to 50; filtering is marked explicitly. Failures outside preparation are not
invented as pre-run history.

For a newly prepared remote run, the reservation also covers the registered
canonical path paired with its connection and, when available, its confirmed
SSH host key. This conservatively rejects matching aliases before dispatch;
the runner independently checks the actual path and coordinates workspaces
for runners of the same operating-system account. A shared host key is not
proof that two paths are the same physical filesystem, and reservations of
older runs may not include these additional keys. Different host identities,
accounts or filesystem namespaces need independent coordination.

The connection of an agent decides its runner: a Codex CLI or Claude Code
connection runs the node as an Agent Client Protocol (ACP) session through the
adapter of its CLI (`codex-acp` or `claude-agent-acp`, installed for the server
account next to the CLI, whose sign-in it reuses; see
[ACP adapters](AgentRuntime.md#acp-adapters-for-the-cli-runners)); an OpenCode connection starts
its native `opencode acp` session in the node's workspace, without an adapter
package or a fallback to `opencode run`. OpenRouter plan nodes use
that same installed OpenCode ACP runtime internally. At the process boundary
Pages prefixes their catalog model IDs with `openrouter/` and supplies
only the selected connection's verified key in the isolated child environment.
The editor, run panel, usage and journal retain OpenRouter and the unprefixed
catalog ID. It offers Lesend and YOLO with the same meaning as every other ACP agent, native files,
shell, TODO events, pause, resume and stop. YOLO keeps `enabled_providers` on
the connection's model provider, so host logins cannot switch the session to
another provider key. Other API providers
remain requests without tools; chat and Pica keep their existing API policy.

Migration 061 moves editable definitions, nodes in all saved plans (including
groups and loops), decision/swarm assignments and pinned node templates from
OpenCode plus `openrouter/<id>` (and earlier `zai/<id>`) to the matching active API
connection whose access check passed. Reasoning stays unchanged. If several
connections qualify, the first by case-insensitive name and ID wins. Without
a qualifying connection the assignment stays and reports Model unavailable;
`opencode/…` assignments and completed runs with their snapshots stay unchanged.

### Retired provider: Z.AI

Z.AI is no longer an agent provider. Pages offers no direct connection,
account type, quota card or speech model for it, and OpenCode's own `zai`,
`zhipuai` and `zhipuai-coding-plan` models are neither listed nor run. The
Z.AI Coding Plan is the one exception, described below. A request to create a connection with the provider ID
`zai` is refused as an unsupported provider. Existing Z.AI connections stay in
the database, but every connection read leaves them out
(`AgentConnectionRepository.list` and `find`), so a request to check, change,
delete or use one reports a missing connection, no catalog refresh visits it
and nothing runs on it.

### Z.AI Coding Plan over OpenCode

A named OpenCode connection can hold a Z.AI Coding Plan subscription key.
In the OpenCode key form the key provider "Z.AI Coding Plan" follows OpenCode
Zen and OpenRouter; the explicit choice is stored with the connection on the
server (the native provider `zai-coding-plan`) and never guessed from the key.
One connection holds exactly one key, so two connections keep separate
subscriptions and replacing or removing a key changes only its own connection.

- The key is encrypted by the existing OpenCode credential store and reaches
  only the isolated child of this connection, as the native credential of
  `zai-coding-plan`; no other provider and no other connection receives it.
- The catalog refresh lists `opencode models zai-coding-plan` with that key and
  keeps the IDs with their `zai-coding-plan/` prefix. Subscription models are
  neither free nor priced per token. A listing without a matching model is an
  incomplete catalog.
- The model choice and the start of a session apply one rule
  (`isOpenCodeConnectionModel`): such a connection admits only
  `zai-coding-plan/` models, every other OpenCode connection only the free
  models of OpenCode's own provider. The start also requires the native
  provider among the connection's credentials, so a stored model ID of another
  connection or provider is refused. Access scope, runner and connection
  checks are the shared ones; nothing falls back to another connection or to
  pay-per-token billing.
- A connection check of such a connection waits 20 seconds. The result names a
  rejected key, an exhausted quota only when the provider states it (HTTP 429
  alone is a rate limit), no answer within 20 seconds (the stored key stays),
  or an unclear failure with its error code. The catalog and connection check
  and the ACP run of a model are separate evidence.
- A console shows the badge "Z.AI | Coding Plan" for these models. The context
  window of an attempt comes from the ACP usage report of that attempt, and
  only without one from the catalog entry of the same model; without either the
  window is shown as unknown.
- Every model choice lists these models as the provider group "Z.AI Coding
  Plan", apart from OpenCode. A chosen model shows the Z tile in its field,
  and the model badge of a chat head and of an answer reads "Z.AI Coding
  Plan" with the catalog name. Connection and model stay the stored pair of
  connection ID and `zai-coding-plan/…` model ID, so saving and reloading
  never changes the group.
- A saved choice the connection does not admit stays stored and is marked as
  unavailable with its reason: OpenCode offers only free OpenCode Zen models,
  a Coding Plan connection runs only Coding Plan models, or the saved
  connection holds no subscription key for a Coding Plan model. The server
  refuses to save or start it; no other model, provider or billing is used.
  The saved model of an OpenCode connection itself follows the same rule:
  changing it to a model the connection does not offer and testing an earlier
  saved one fail with `opencode_model_not_offered`.

Saved plans, templates, automations, agent assignments and chat settings that
still name such a connection keep loading. A plan node of it reads "Model or
connection unavailable", can be saved unchanged (its provider is stored empty)
and starts only after another model is chosen; Pages never substitutes a
provider. Finished sessions, run reports and chats stay readable: a stored
runner `zai` reads as the OpenCode session it ran on, without a Z.AI badge.
Their identifiers are recognized only through `RETIRED_PROVIDER_IDS` and
`historicalRunnerOf` in `definition/AgentConnection.ts`. The encrypted keys of
the old connections are not touched; removing those rows is a separate,
explicitly approved operation on live data.

### Z.AI Coding Plan over OpenCode

An OpenCode connection can hold a Z.AI Coding Plan subscription key. The key
form lists the provider "Z.AI Coding Plan" (`zai-coding-plan`) as its third
entry after OpenCode Zen and OpenRouter; the choice is explicit, never guessed
from the key, and is stored with the encrypted key in the connection's private
credential folder. One connection holds exactly one key, so storing, replacing
or removing it changes only that connection.

Such a connection lists and runs only OpenCode's native `zai-coding-plan`
provider: its catalog is read with `opencode models zai-coding-plan` and the
connection's own key, the model IDs keep the `zai-coding-plan/` prefix, and
OpenCode's free models are not offered beside it. The models carry neither a
price nor a "Free" mark because the subscription pays for them; the first
listed model becomes the connection's default. Catalog, model test and ACP
start check the same rule: a `zai-coding-plan/…` model runs only on the
connection whose own key belongs to that provider, and the key reaches the
isolated process only as `OPENCODE_AUTH_CONTENT` for that one provider. There
is no fallback to another connection or to a per-token provider. A catalog
without a usable model fails with `opencode_provider_no_models`.

"Verbindung prüfen" lists the Coding Plan models and asks the saved, or else
the first listed, model for one word. The result names the available models,
a rejected key (HTTP 401), an exhausted quota only on Z.AI's own business
codes 1113, 1308 or 1310 (HTTP 429 alone stays a rate limit), or no answer
within 20 seconds (`check_timeout`); any other cause reads "Prüfung
fehlgeschlagen" with its error code. The stored key stays in place in every
case. The catalog check and an actual ACP run are separate evidence.

Sessions of a Coding Plan model run on the runner `opencode`; the console
reads the provider badge "Z.AI │ Coding Plan" with the Z tile in the `zai`
token, and model badges show the catalog name. The context window follows the
shared rule: a window the ACP adapter confirmed for the same attempt wins over
the catalog window of the same model, and a missing window reads as unknown.

Under **Agents → Kontingente und Guthaben** every active OpenCode connection
whose stored key belongs to `zai-coding-plan` and whose usage scope admits the
reader has its own card "Z.AI Coding Plan" with the connection name, the
"Z.AI │ Coding Plan" badge and the shared card frame, windows and status line.
The server reads the connection's own encrypted key, the one OpenCode ACP runs
with, and sends the model-free `GET https://api.z.ai/api/monitor/usage/quota/limit`
of the official usage client (`ZaiCodingPlanUsageClient`). The query starts no
OpenCode process and no model turn and does not touch the files of a running
session, so it also runs while the connection answers. Neither the key nor the
answer body reaches the browser or the log; the log names only the HTTP status.

- Each `TOKENS_LIMIT` entry becomes a token window and the `TIME_LIMIT` entry an
  MCP tool window; the MCP window appears only when the entry names its own
  length or reset. Other entry types and entries without a used share are left
  out. The used share is `percentage` (or `currentValue` of `usage` when no
  share is reported); `usage`, `currentValue` and `remaining` stand as limit,
  used and remaining counts when reported, and a reported 0 stays 0.
- Z.AI documents no unit codes. Pages reads `unit` 3 as hours, 6 as weeks and
  5 as months, as a captured answer shows them for the 5-hour, weekly and MCP
  windows; any other code reads "Fenster unbekannt". The reset is
  `nextResetTime` in epoch milliseconds; without it the window reads
  "Rücksetzzeit nicht gemeldet". Pages derives neither a reset from the query
  time nor a value from price lists. `data.level` names the plan; without it the
  card reads "Tarif unbekannt".
- A missing or rejected key reads "Nicht angemeldet" with a link to the
  connection. A timeout or provider failure keeps the last answer for the same
  key with its time ("Stand …") and offers another attempt. The last answer is
  kept in the server's memory per connection and confirmed key; a restart or a
  new key starts without figures. A right withdrawn meanwhile hides the card and
  its kept figures with the next answer.
- Each answer feeds the shared consumption measurement, so a window with a
  reported length in hours or weeks and a reset gets the forecast of the other
  cards; a month window or one without a reset shows no forecast.
- The card is read on opening, by its retry button and by the page's minute
  push like every other card; leaving the page ends the push.

The remaining occurrences of the provider in the repository are the retired
identifiers above, the historical migrations and the frozen migration names
of the offline transfer command, the `zai_account_type` and `zai_reading`
columns that no code reads or writes any more, and the exported wiki
snapshots under `docs/wiki`.

Play stores a stable snapshot of each node's effective
configuration. Before a node starts, Pages uses that snapshot and binds every
parameter (a placeholder is never sent unresolved) and fixes the node's **todo list** (task list items of the node
instruction and of the bound tickets' descriptions) and **acceptance criteria**
(the acceptance criteria of the bound tickets). Both are stored with the run and
appended to the prompt together with an optional progress report. Later template
or saved-node edits leave the run unchanged; current template usage, model grants
and referenced resource permissions are still checked before execution. The sent
prompt and requested model, reasoning and run options remain available in the run
record. The exact model, reasoning effort and the agent's run options (workspace access, shell,
web, time limit) are passed with fixed, verified switches; a combination a
runner cannot enforce, including the retired workspace-write mode of a CLI
agent, blocks the start. The ACP adapter must offer and confirm the stored model,
effort and mode before the prompt is sent, and an adapter that maps the model
to a choice of its own (Claude) is checked against the model it reports with
its first usage update; otherwise the node fails with its own reason, and
Pages never switches to another model, to an API connection or back to an
earlier runner. Every runner works unattended:
nothing waits for a person, and an action the options do not allow is refused
instead of asked.

A local ACP agent chooses Lesend or YOLO on its Agent Plan node, with the
meaning of [Access modes](#access-modes-lesend-and-yolo). **Lesend** reads
Pages content, the workspace and every other readable path of the host, and
may search the web, but creates, changes and deletes no files, runs no
commands and calls only reading Pages tool operations; the server offers no
changing tool to it, and inside bubblewrap the whole host is mounted
read-only. For Claude Code the model gets no tool but Read, Glob, Grep,
WebSearch and WebFetch, which Pages approves on any path, so no file change
and no command exists for it, and Pages refuses every other request. Codex
reads files only through its shell, which Lesend switches off, so a Codex node
in Lesend works with Pages content and the web; give it YOLO, or Claude Code,
when it has to read files. In Lesend a Codex configuration file Pages does not
manage (`config.toml` in the connection's Codex folder, or `.codex/config.toml`
of the workspace's project) blocks the start, because it could add servers or
providers; a Claude session ignores user and workspace settings and reaches
only its own Pages MCP server. **YOLO** runs natively on the host and gives the
session every tool of the runner without approval prompts, the user and
project configuration of the runner, the host MCP servers and the full Pages
tool catalog with the executor's rights. An agent without run options reads
only; an agent saved with the earlier workspace write mode does not start
until one of the two modes is chosen, and it never becomes YOLO on its own.
The node card shows the mode as the shared access badge, YOLO in the warning
color and READ in the information color; the sentence explaining the mode is
its tooltip on hover and keyboard focus and its name for screen readers. A
node with the earlier write mode keeps its visible notice.

Codex CLI, Claude Code and OpenCode YOLO plan nodes can use the GitHub connection stored
in the selected workspace's Pages project. Pages rechecks the executor's
workspace access and project management rights (the existing GitHub write
permission) before decrypting that project's token. The agent connection,
model, plan bindings and prompt contain no GitHub secret. Read only nodes do
not receive GitHub credentials. Switching project GitHub synchronization off
keeps the connection available for these explicitly authorized repository
operations; synchronization settings are independent of repository access.

Install `gh` for the server account and configure the repository URL and token
in the project's GitHub settings. Prefer a fine-grained token restricted on
GitHub to that repository, with **Contents: read and write** for branch pushes
and **Pull requests: read and write** when the task needs pull requests; grant
other permissions only as needed. Organization approval, SSO, repository rules
and token expiry still apply. Pages does not borrow `GH_TOKEN`, `GITHUB_TOKEN`,
the server's `gh` login or desktop keyring. Missing tokens, decryption failures,
missing `gh` or missing project write rights appear in the node's effective
`github` diagnostic, while unrelated YOLO work can continue. Configure the
connection and explicitly start a new run after correcting such a problem.
A Git command that needs GitHub also names the problem and this repair on its
error output: when the session has no credential, and when GitHub answers 401
for the stored token.

Before a session starts, Pages asks GitHub for the Git push advertisement of the
repository with the stored token, which changes nothing. The answer appears in
the `github` diagnostic and in `PAGES_GITHUB_ACCESS` inside the session. It only
describes the token: the token stays in place whatever GitHub answers, and Git's
own answer decides. A scheduled synchronization that gets a 401 also clears the
connected state of the integration, so the panel no longer shows a rejected
token as connected; saving a token and testing the connection sets it again. The
connection test reads the repository, so it does not prove push access.

`sh "$PAGES_GIT_PUBLISH" <branch>` is the publish command of a session with a
credential. `origin` must name the repository of the project connection: either
its managed address or an SSH host whose `ssh -G` hostname is `github.com` or
`ssh.github.com`, with exactly that `owner/name`. Anything else stops with exit
code 64 before any transfer. Every transfer then goes to the managed address,
never to `origin` itself, so an alias only identifies the repository and its
key is not used. A bridge session also stops before any transfer when the
branch is not one of its `pushRefs`.

The command reads the remote branch first. When it already holds HEAD, nothing
is pushed and the command prints `PUBLISHED` again, so a repeated closeout
causes no further push. When HEAD does not contain the remote branch, it stops
with exit code 78 before a push. Otherwise it pushes HEAD without force, repeats
only transport failures, at most three times, and prints `PUBLISHED` only after
reading the remote branch back and finding HEAD there. It never forces, deletes
or changes local commits or branches; it only moves the tracking branch of
`origin` to the published commit. Pages tells the agent to use it and to report
anything else as not published, but does not check that claim itself.

An operator can give one plan step a Git route over a host SSH identity, for a
repository whose project token cannot serve. There is no default: without a
complete entry in `config.toml` no session gets this route.

```toml
[[agentGitBridges]]
projectId = "<project>"
planId = "<plan>"
stepId = "<step>"
repository = "owner/name" # exactly the repository of the project's integration
sshAlias = "<Host of the server account's SSH configuration>"
pushRefs = ["refs/heads/main"] # empty or missing: fetching only
```

Pages reads the entry at start. It applies only to a local YOLO session of
exactly that step outside a group, while the executor manages the project. No
key, SSH configuration, home or agent socket enters the namespace. The session
gets a private socket and a small client that Git starts instead of `ssh`. The
Pages server decides each request before anything reaches its SSH client: only
this session's capability, destination `git@github.com`, that repository, and
`git-upload-pack` or, with `pushRefs`, `git-receive-pack`. It then runs a fixed
`ssh` call of the alias with strict host key checking, checks live access again
and relays protocol bytes. For a push it reads the update commands first and
forwards nothing unless each names a listed branch and none deletes one. The
alias must resolve to GitHub, or the session does not start. Ending the session
closes the socket. Each transfer is logged with its service, exit code and
updated branches.

**The route carries the write authority of that SSH identity.** A listed branch
can be force-pushed: whether an update is a fast-forward depends on objects the
bridge does not have, so protect the branch on GitHub. The agent decides what to
push, like any YOLO agent holding a credential.

Each ACP session gets a temporary `GH_CONFIG_DIR` outside its connection HOME,
with directory mode 0700 and file mode 0600. Only that directory is mounted
read-only into its namespace. A destination filter delegates HTTPS Git
credential responses for `https://github.com/` to native `gh auth git-credential`.
The connected repository (with or without `.git`) additionally keeps its
diagnostics; any other repository gets the same stored token, so `git fetch` of
a private repository the token can read works over an `https://github.com/…`
remote. GitHub's answer decides about access; without a stored token Git still
fails without a prompt and shows Pages' hint. The token lives only in the
session's temporary directory, which ends with the step. SSH aliases and push
rights for other repositories are not part of this route. Matching SSH remote
URLs of the connected repository are rewritten to HTTPS for the process. Git settings travel through the environment and never
change the working copy's `.git/config`. Normal closeout and cancellation end
session processes before removing the directory; failed launches clean it up,
and startup recovery removes interrupted sessions' credential directories.
Each leftover directory is handled on its own. When Pages cannot confirm that
every process of its session ended, or cannot remove it, the directory stays,
the server log names it, the server starts normally and the next start tries
again. Until then the session keeps its ACP capacity and its run keeps the
working copy reserved. A file system without a creation time for the directory
cannot bound the process scan, so an unreadable process of the server account
then leaves the cleanup unconfirmed, unless the directory predates the last
boot.
Codex shells preserve the environment Pages has already allowlisted, including
`GIT_CONFIG_KEY_*`, without loading a user shell profile.

The destination filter and `GH_REPO` default are **not a restriction of the
token itself**. A YOLO process can read its own temporary token, invoke `gh`
with another repository or use the API directly, up to the token's native
GitHub permissions. Pages does not downscope a classic or otherwise broad
token. Use a token restricted by GitHub when repository isolation is required.
The handoff exposes only the selected project's token, never credentials of
another Pages project or connection.

Every Codex CLI, Claude Code or OpenCode plan node gets the Pages tools of its
step through the plan bridge, an HTTP MCP endpoint of Pages itself
(`/api/v1/plan-bridge`), with its own credential: in Read only with every
reading operation, in YOLO with every operation of the executor, both under the
executor's current rights. The session gets a random bearer of exactly this
step. The API process that serves the bridge holds it in memory only; it never
reaches the database, a manifest, a journal, a log, an argument list or an
environment. A local native owner receives it once over its private socket
and keeps it in memory, and the adapter gets it only in the `session/new`
request. Behind it stands the step credential, which Pages keeps as a hash for
the upload and attachment checks and whose clear text never leaves the API
process. The API admits a call only while the stored run runs (or is pausing) and a
step of the bearer's session (the members of a retained group share it) is
`running`, checked anew for every call; so the bearer is refused as soon as its
step has finished, failed, been cancelled, paused or recovered, even while other
steps of the run continue, and it is refused after every restart of the API
(a native session that survives the restart keeps running without Pages tools).
With `runsMode = "separate"` the engine asks the API for the bearer over the
private run API socket and receives the bearer only. The default address is
the loopback port of the process itself (`PAGES_AGENT_API_URL` overrides it); several API instances behind one shared
address are not supported, because each instance only knows its own bearers. This
internal bridge starts no separate MCP process. The paired-device API is a
separate access path, described below.

Every session node requires a regular runner turn and a clean, confirmed
closeout. **OpenCode nodes and all internal group members additionally
require business acceptance**: the closing `pages-report` must prove every todo and
criterion, with real evidence for criteria. A missing, invalid or incomplete
report fails these nodes and blocks successors. Read-only OpenCode nodes report
ticket todos because their credential cannot tick the checkboxes. YOLO ticket
todos must also be checked in Pages. Standalone Codex and Claude nodes retain
their existing diagnostic-only progress behavior. Runner failures, incomplete
turns, permission denials, timeouts, failed process exits, unavailable resources
and failed cleanup remain execution failures. A remote OpenCode command pins
its report contract and bound ticket requirements before dispatch. Pages checks
them again after confirmed runner closeout and before recording a successful
checkpoint. If the engine is lost or an older dispatched command has no pinned
contract, the result is retained for diagnosis and cannot release successors.
No manual acceptance step is added.

After an OpenCode or local session turn, Pages rereads the authorized ticket checklists in both report
scopes and reconciles current requirements with the original report IDs. New or
edited requirements receive new IDs, so earlier evidence cannot prove different
work. A bound todo normally follows its current ticket checkbox; read-only
OpenCode nodes instead need the completed todo in their report. Without a ticket
entry, the report supplies the status. Open, missing
and unknown work remains visible, including when the report is absent. Criteria
keep the reported assessment, evidence diagnostics and current ticket checkbox.
For standalone Codex and Claude nodes, execution success makes no claim that
all business work was completed. OpenCode acceptance checks the report and
current checklist; it cannot independently prove the truth of reported evidence. Agents
may tick completed items under the existing server-side rights and optimistic
revision checks; after a conflict they reread and reconcile the current list.
A failure to authorize or read the ticket leaves the assessment unavailable;
remote OpenCode fails the node without inventing a report verdict.

When a completed execution has an open or rejected recorded report, its node
and run progress use a warning instead of the success color. The details show
the recorded assessment, summary and reported issues. This display does not
change the stored process result or add a new execution gate.

The run view shows per node the runner, session mode, session and process
identity, times, actual process exit, closeout, requested and effective
configuration, diagnostic progress and a link to the original sent prompt. The
normalized **execution result** is `0` after regular completion and clean
closeout, and `-1` for technical failure or cancellation. Internal group turns
release the next step after regular turn completion, retaining the same native
session after accepted business progress; their process result remains pending
until its shared closeout. A
process crash is never inferred to be success from a favorable progress report.

The existing `completion` field selects only the progress scope: `report`
(default) describes todos and acceptance criteria; `todos` describes the current
todo list without criteria or synthetic defaults. Both scopes require an
accepted report for OpenCode and group members; other standalone nodes retain
diagnostic progress. In the todo scope, a writing agent moves the ticket to
in-progress, ticks completed todos live and moves it to review when all current
todos are done. Read only cannot change tickets. Legacy OpenCode workspace-write
settings require an explicit mode choice before a new run; saved model IDs and
historical results are not rewritten.

Run status distinguishes Running, Pausing, stable Paused, Stopping, Succeeded,
Failed and Cancelled. Blocked details explain validation failures and execution
errors. **Pause** closes the dispatch gate: queued work yields without starting,
while every dispatched branch and console turn drains. Only then is the full
stable-ID frontier persisted and editing enabled. Failures remain failures;
terminal End markers acknowledge completed work without a pointless Resume.
**Resume** reauthorizes the executor and prepares the saved plan revision.
It atomically checks the paused boundary and current draft revision, reserves
any additional writing copies, and appends an immutable continuation basis in
`agent_plan_continuations` (migration 060). The original snapshot, successful
step contracts, inputs and results remain unchanged. The panel distinguishes
unsaved edits, the saved draft revision and the adopted continuation revision.
Changed pending inputs and connections apply to the same run without replay.
Edits to already completed node configurations only affect a new Play run.
Deleting a required frontier node blocks Resume with a restart explanation;
changing dependencies of completed work also requires a restart. Existing
group sessions retain their runtime identity; incompatible changes are refused.
A paused run cannot move to another project or workspace through Resume.
**Stop** persists its irreversible request first, exposes closeout while owned
work settles, and releases reservations only after confirmed cleanup. An
unconfirmed closeout remains a visible failure and keeps its reservations.
Stopping never rolls back external changes. Reload preserves server state.
After a server interruption, unfinished runs are marked failed
rather than silently replaying work; processes and step credentials the
interrupted sessions left behind are ended at startup. These scans skip
unreadable processes of the server account that started before the run, such
as its service manager; a later unreadable process keeps the cleanup
unconfirmed. A new run is an explicit action. Historical runs that failed only
because of report or business findings retain their stored failure and blocked
successors. They are not rewritten or restarted. Resume applies only to an
active paused run and does not retry failed nodes; an ended historical run
requires an explicitly started new Play run, which uses the current
diagnostic-only completion rule.

Plans may be private, global, or shared with Pages groups and departments
using OR/AND membership. Global sharing still requires access to the plan's
project and workspace. Only the owner and the members and leaders of the plan's team may edit or start a run;
everyone else a plan is shared with only reads it. A department target of a share
matches members and leaders alike. Every executor needs their own
current agent/model and ticket/wiki permissions; sharing never delegates
credentials. Only the executor may read, pause, resume or stop their run, and
resource access is rechecked on the server before execution and disclosure.

### Team plans and templates

A person who is a member or the leader of exactly one department creates plans
and node templates for the team of that department. Leading a department
(`managed_departments`) counts like being a member (`department_members`) here
and only in the agent plan area: the union of both relations decides, each
department once, so someone who is member and leader of the same department
belongs to one department, while a member of one and leader of another belongs
to two. The department is stored with the object when it is created and is never
derived again from whoever saves it later. A person with no or several
departments creates objects without a team, which stay as private as before; no
department is guessed for them.

- **Access.** The members and leaders of the department who can also open the
  project of the plan read, change and run the same plan, and list and insert the same
  templates in the Templates tab (after a normal reload; there is no live
  co-editing). Both conditions are checked again on every server operation and
  for every access path: the plan page, the plan tools of agents and Pica. A project
  access alone, a membership or leadership alone, and an administrator role
  never count (an administrator who neither belongs to nor leads the department
  has no access to its plans; project access itself stays as the project rules
  define it, so a leader who is not a member of a department-bound project needs
  that access from elsewhere). The existing share of a plan with departments
  reads the same departments: a leader matches a department target without the
  `manage_users` capability that sharing an agent asks for. A revoked membership or leadership, a revoked project access or a
  deactivated account takes effect in an editor that is already open: its next
  save is refused. Templates stored before teams were introduced have no team and stay
  personal.
- **Plans of before teams.** Migration 062 marks the plans that exist when it
  runs (`legacy_share_pending`; plans created later are never marked). Each
  server start decides the marked plans once with the rule that applies when a
  plan is created: an owner who now belongs (as member or leader) to exactly one department brings
  the plan into that department, and it is a normal team plan afterwards
  (owner, revision, content, runs and the recorded editor unchanged). An owner
  without a department keeps the plan marked, so a later start shares it once
  the owner has joined or leads one; an owner with several distinct departments keeps it private
  and the mark is dropped (no department is guessed), as does a name the
  department already uses in the project. Nothing is renamed, merged or deleted.
  Plans competing for one name in one department are decided by ascending plan
  ID, so the smallest ID wins; plan IDs are random and no creation time is
  stored, so this is only reproducible, not a judgement of age. A plan created
  after the migration is never shared retroactively. The step is idempotent and
  logs only counts; a failure never stops the server from starting.
- **Saving.** A save by another member raises the revision of the same plan; plan
  ID, owner, team and project stay. Every team member may also change the
  workspace of the plan to another workspace **of the same project** that the
  person may use (checked for the person who saves, never through the owner's
  access) and may change the usage and the share, with the same validation as
  the owner; a share only lets others read the plan, never change it. Moving
  the plan to a workspace of **another project** and deleting the plan stay with
  the owner: project and department form the shared area and the name space,
  so a move would shift who sees the plan and which names it collides with
  (`plan_project_owner_only`, HTTP 403). The plan page has no share editor, so
  the share is changed through the plan tools of agents and Pica; a save from the plan
  page carries the share unchanged. Runs, workspace reservations and the
  pause rules are unchanged: a paused run keeps its original workspace and
  cannot resume on a plan that was moved. The person who saved
  last is recorded (`updated_by`, `updated_at` of `agent_plans`) and not shown. A
  stale revision is a conflict that overwrites nothing and copies nothing; the
  editor offers to reload the plan and asks before it drops unsaved edits.
- **Names.** The name of a plan is compared trimmed, NFC-normalized and without
  case (`agentPlanNameKey`), by the plan page as an early warning, by the server
  and by a unique index on project, department and normalized name. Two plans of
  one team and project cannot share a name, whoever created them; a parallel
  creation or rename has exactly one winner, and the other gets a localized
  message at the name field (`plan_name_taken`) that names no plan, department or
  person. Nothing is renamed or numbered. Plans without a team are outside this
  rule, so existing duplicates stay as they are and cannot make the migration
  fail; a legacy plan whose name a team already uses stays without a team. Template
  names stay unique per owner, as before.
- **Credentials.** A team never lends access. Whoever saves or starts a plan needs
  their own current agent, model, ticket and wiki rights; there is no fallback to
  the creator or the last editor, and every run belongs to the person who
  started it.

### React Flow migration inventory and acceptance

Historical evidence from 2026-10-17, retained for traceability. The UI comparison,
SSR/hydration description and then-current permissions below are not the current
product contract: the app is static; current canvas behavior is above,
and current access/cloning is described at the start of this document.

The inventory below is from the domain definitions, editor, input readers,
repository, permission service and run views on the earlier base. It describes
the preserved contracts, not a claim that a live database roundtrip was run.

| Model or behavior      | Preserved contract                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start / End            | Stored IDs and coordinates; only Flow OUT / IN respectively; completed checkpoints turn green, other checkpoints stay neutral.                                                                                                                                                  |
| Agent                  | Independent configuration (name/revision, model grant, model, provider, reasoning, complete template and run options), personal assignment, instruction, completion scope and bindings.                                                                                         |
| Ticket                 | Task reference and live workflow badge; a value source with no flow ports; legacy ticket-to-text bindings remain supported.                                                                                                                                                     |
| Parameter              | Name, format (string/number/JSON), typed text/number/ticket/workspace/wiki value and data output.                                                                                                                                                                               |
| Variable               | Legacy named global text value and data output.                                                                                                                                                                                                                                 |
| Group                  | Name, position, ordered membership records, member-relative coordinates, explicit internal edges (or existing legacy-chain reading), retained legacy boundary metadata, direct member bindings and shared-session display.                                                      |
| Flow                   | Outer and internal edges remain separate; only same-level flow ports connect; duplicate edges and cycles are refused.                                                                                                                                                           |
| Data                   | Literal bindings stay in the model; source bindings refer directly to value nodes; legacy group aliases are resolved on read; result bindings retain predecessor/path requirements. Data never becomes a scheduling edge.                                                       |
| Editing                | Existing source filters, button/drag insertion, copied template defaults, movement, selection, node dialog, inspector, group assignment/removal choice, disconnect and node removal remain attached to domain actions. Double-click still opens the earlier node/group console. |
| Runs                   | Waiting/running/succeeded/failed/paused/cancelled, blocked/cancellation diagnostics, group sessions, historical runs, progress, console and run controls keep their existing meanings.                                                                                          |
| Access and persistence | Owner-only editing, executor-only run access, server authorization, optimistic revisions, Save/Play payloads, dirty-draft leave guard, in-flight edit preservation and run polling retain their existing implementations.                                                       |

`plan-flow-model.ts` is a one-way rendering projection, not a new save format.
It keeps references to Pages domain nodes and maps members to React Flow
`parentId` with the existing member-area offset. A committed move uses the
existing move/place actions; connection events use the existing domain validator
with an explicit source and target, avoiding a state-update race between
starting and completing a connection. Measurements, drag previews, selection
metadata, viewport and MiniMap state never enter the saved plan. Opening or
polling a plan performs no layout or replacement of pinned configurations.
No schema, backend execution, scheduler or authorization change is part
of this migration. Project/milestone diagram implementations remain unchanged.

Source comparison of the implemented interface (not screenshot evidence):

| Before the migration                                          | After the migration                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Custom transformed canvas, pointer gestures and SVG curves    | React Flow canvas, measured handles, native dragging, zoom/fit controls and MiniMap                                        |
| Floating configuration/source/run panels over a fading raster | Framed canvas with separate configuration, selection/source and run areas; collapsible narrow-screen panels                |
| Node title/type and custom port buttons                       | Symbol plus type/title hierarchy, semantic type border, existing run badge, 24px pointer handles and keyboard port buttons |
| Custom curves for both connection kinds                       | Solid flow curves, dashed data paths, direction markers, named chips and a connection inspector                            |
| Selection details inside the tab of the selected type         | One inspector above independently usable source tabs; explicit draft/save/read-only/loading feedback                       |

The superseded plan SVG renderer, line-action positioning, pointer/link/move
gesture hooks and viewport implementation are removed. Shared domain editing,
source dropping, geometry for group membership and the keyboard deletion guard
remain because they enforce Pages behavior rather than implement a parallel
canvas engine. React Flow 12.12.0 is pinned; its declared React/React DOM peers
accept the repository's React 19 versions. The library supports
[SSR](https://reactflow.dev/learn/advanced-use/ssr-ssg-configuration): the provider
receives the initial graph and nodes have initial dimensions; client hydration
measures their handles and draws the edges. The Pages static type gate checks
the integration against the installed types.
The React Flow migration used the free built-in components and attribution and linked the MIT
notice from canvas help; a later change replaced them with the zoom bar, hid the
attribution and keeps the notice with the source (see License).

Verification boundaries on 2026-10-17:

- Final static gates: `pnpm run check` exited **0** (React Router typegen,
  `tsc --noEmit`, `prettier --check .`); the subsequent
  `node --max-old-space-size=3072 node_modules/eslint/bin/eslint.js . --max-warnings=0`
  exited **0**. These results establish no runtime or visual acceptance.
- Only the required static `check` (route type generation, TypeScript and
  Prettier) and ESLint gates are run. Existing tests remain unchanged; no tests,
  coverage, harness, build, provider/model call or real agent execution is run.
- Read-only port inspection found existing listeners on both 3000 and 3100.
  Neither is started, stopped, replaced or used for mutations. The current
  task forbids server changes and test runs, and an existing 3100 listener is
  not evidence that it serves this implementation from an isolated snapshot.
- No database is opened/copied/migrated, no test-user credential is read, and
  no external service or original dataset is changed.
- TODO 1 (inventory), 2 (dependency/license) and 8 (old renderer removal and
  affected documentation) are implemented. TODO 3–6 have their code changes,
  but their live acceptance remains open: actual save/reload comparison of
  larger plans, all editing/connection/group actions, read-only gestures,
  conflict/in-flight-edit handling and status-update viewport stability.
- TODO 7 is **not performed**: login to a task-owned isolated copy, browser
  console inspection, Light/Dark and desktop/tablet/narrow visual inspection,
  keyboard/pointer checks and real before/after screenshots are outstanding.
  No screenshots or successful runtime/model execution are inferred from the
  source comparison or the static gates. Existing tests that describe details
  of the former renderer have neither been adapted nor executed in this task.

### Restart and resume after a disturbance

When the newest run of a plan failed or was stopped, its executor sees a
**Recover the run** section in the run panel: the state (recoverable,
interrupted by a server stop, failure not classified, stopped on purpose), the
failure point with its reason, the last verified checkpoint, the plan revision
the run executed and the one saved now, the origin of a run that came from an
earlier one, and every concrete blocker. Two separate actions follow:

- **Start from the start** creates a new run with a new identity from the
  saved revision shown on the button. The earlier run, its results,
  checkpoints and journal stay unchanged and link to the new run. Files and
  branches are not reset; the executor confirms that every node runs again,
  including actions that may already have taken effect.
- **Continue from the last safe state** creates a new run linked to the
  earlier one. Successful results whose checkpoint names the same output
  digest are taken over unchanged; nothing else counts as done. Only open,
  failed or interrupted work runs again, each as a new attempt with the saved
  revision, which must keep every completed node, its dependencies, its group
  and every started loop unchanged (`plan_completed_changed`). A script that
  was disabled and skipped in the earlier run must stay disabled: enabling it
  again refuses Continue and Resume with `plan_skipped_step_enabled` and its
  node ID, because running it now would invalidate the completed steps after
  it; only a new run with Play executes it. A loop keeps its
  completed iterations and the completed members of its unfinished iteration.
  Every node that had started — an agent session or a script process — needs
  the executor's explicit reviewed decision first (`review_required`); its
  prompt then begins with a recovery notice. **Continue the earlier agent
  session** is offered only where the adapter announced `session/resume`, the
  session ID is known and the profile keeps sessions on disk: Codex plan nodes,
  Claude Code plan nodes (private plan home, kept seven days after a failed run
  and moved to the recovery run) and Pica; loops start fresh sessions, so they
  offer **New attempt** only. A refused
  native resume fails the node visibly (`acp_session_resume_failed`); there is
  no silent fallback. A run stopped on purpose can also continue through this
  reviewed action; the stopped original stays unchanged. Only the newest run
  of a plan can be continued, once.

Before anything starts, current plan, agent, workspace, ticket and asset
rights are checked again and processes of the earlier run must be proven
gone: every session and script whose end was not confirmed is ended by its own
tag and unit, then its working copies and ACP leases are released; otherwise
the action fails with `cleanup_unconfirmed` and nothing starts. **Release**
does this alone. For an unconfirmed remote attempt it requests cleanup of the
original job even when the failed run was never stopped; retry the release
after the runner has confirmed closeout. Each cleanup attempt reads the
runner jobs of the earlier run together, sends one stop to each job that is
still open and checks only those again; a job whose claim or runner record is
missing counts as unconfirmed, and so does the closeout of another attempt of
the same node. The runner retains its working-copy
reservation while a worker is alive or a closeout is missing or failed.
A local script whose earlier cleanup failed is checked again by its original
instance tag; its private script resources are removed only after the process
has ended. The release journal records the decision without rewriting the
earlier run. A local agent or loop session whose closeout remains unconfirmed
can still block release; ask an administrator to investigate its processes
and resource cleanup. The recovery panel names recorded local sessions,
scripts, remote attempts and loops with unconfirmed closeout while a reservation
is held. A process scan alone does not prove that every temporary session
resource was cleaned up. A terminal status alone does not release an active engine.
A failed local cleanup or process scan names the affected node and reports a
fixed reason such as denied scan access, an unavailable scan, remaining
processes or a resource cleanup failure. The decision remains refused and can
be retried after the cause is addressed. The last bounded cleanup failure is
persisted with its time, original run/revision, known attempt and requested
action. The panel and the agent tools show it as historical even after release or a server
restart. A diagnostic-storage failure is reported separately and never claims
release. Only the latest recorded failure is exposed; this is not a paginated
process-scan history.
A server shutdown records running work as interrupted; nothing is resumed
automatically at startup.

Agents can read these decisions with `read_plan_run_recovery`,
request cleanup with `release_plan_run`, or explicitly request a new linked run
with `restart_plan_run` or `continue_plan_run`. Restart requires confirmation
that all steps can repeat; continuation requires the selected mode and reviewed
step IDs. These commands use the same recovery checks and never start a run as a
side effect of reading, saving or cleanup.
`read_plan_run_diagnostics` reads one authorized attempt with separate result,
stdout and stderr, recorded exit and closeout, and a completeness indication.
For remote scripts, stdout is retained even without a declared result port;
the runner's stderr is a bounded diagnostic tail and upstream filtering cannot
always be detected by Pages.
Long diagnostics are returned as snapshot-bound chunks; the operation does not
provide the complete session-event history or the checkpoint itself.
`read_plan_run_checkpoint` separately reads an authorized, filtered checkpoint
in snapshot-bound chunks, with the original stored digests.
`read_plan_run_session_events` separately reads retained session events using
the authorized plan/run/node/attempt key. It returns up to 32 events per page
(default 16), with exclusive `after`/`before` sequence bounds and optional
snapshot-bound text chunks. The run and diagnostic reads expose the current
attempt key; diagnostic retry summaries name prior recorded attempts. Reading
an earlier retry requires its stored journal and the original owner/run/node
binding. Missing journals are reported as unavailable, not reconstructed.
These reads do not offer native-session steering or replay.

Agent Plan retries known temporary provider failures up to ten times with
increasing delays. Technical ACP session failures get exactly three total
attempts, each at least ten seconds apart, and continue through the adapter's
native resume where it is confirmed. A new session is used only when no tool
activity could have changed external state; shared sessions without native
resume stay blocked as a concrete safety boundary. Writing remote jobs follow the
same contract through Runner 1.16.0 (`continuationVersion`), which reports the
native session and the proven tool activity; an older runner keeps them blocked
as `remote_evidence_missing`. Every stop before the budget is spent names its own
cause (`closeout_unconfirmed`, `resume_unavailable`, `session_not_kept`,
`remote_evidence_missing`, `effect_unknown`) apart from `exhausted`.
An exhausted quota with an explicit reset waits until one minute after that
reset; an unknown reset stays blocked. The run details and `read_plan_run`
retain the policy, attempts, cause, attempt count and scheduled time. Routing
never switches models. See the [plan retry contract](../backend/service/agents/PlanRetries.md).

`POST /agent-api/plan-runs/:runId/recovery` accepts the same actions with the
run's current recovery `revision` and an idempotency key:
`{"action":"restart","revision":4,"confirmRepeat":true}`,
`{"action":"resume","mode":"native_resume"|"new_session","reviewedStepIds":[…]}`
or `{"action":"release"}`. The decision is journaled in the transaction that
creates the new run; a repeated key returns the first result, an older
revision is refused, and a plan with an active run starts nothing second. The
answer names the new run (`runId`). `GET` on the same path returns the view
the panel shows.

### Plans in the Pica chat and for plan agents

Pica reaches the plans under the same rules as the plan page: list and read
visible plans with their nodes, connections and status (`idle`, `running` or
`paused`, latest run, and whether the plan could start), create plans, change
their structure (nodes, flow connections and agent inputs) and their parameter
nodes one by one, list one's own runs of a plan newest or oldest first in pages,
select the newest, the first or a named run, and read the reports of a run, each
tied to its run and node. Only the owner and the members and leaders of the plan's team
change a plan, its share and its workspace within the project (another project and deleting only the owner); a hidden plan answers
like a missing one, and runs stay private to the person who started them. Pica
finds a plan by name, asks back when several match, shows run dates and statuses
in plain words, and cannot start, stop or delete plans. The plan agents of a
running step reach the same tools through the plan bridge, narrowed to their
step.

### MCP access and internal bridges

The earlier removal of an external MCP server is historical. The current
repository implements a paired-device HTTP API under `/api/mcp/v1/`
(see [User management API](McpUserManagement.md) and
[Storage API](StorageApi.md#pages-mcp-api)).
The standalone MCP client lives outside this repository; its installation
and external-client compatibility were not verified in this checkout. Pica keeps
its job-token bridge, plan agents their step-bound bridge, and remote runners
their own pairing and channel.

The optional `listenAddress` and `publicUrl` in the TOML file name the
interface the server listens on and the origin users reach it at; Pica's
operator browser reads the origin as a Pages origin. Earlier files that name it
as `[mcpHttp].publicUrl` are still read and are rewritten as `publicUrl` when
Pages saves the file.

## Lokale Codex-Steuerung

Pläne mit ausschließlich lokalen Codex-Agent-Schritten halten beim Pausieren den laufenden ACP-Aufruf offen. Der unabhängige Sitzungsbesitzer friert die Worker-cgroup ein; Skripte werden vor dem Freigeben ihres Startsignals registriert und ihre eigenen Namespace-Prozesse über geprüfte pidfds angehalten. Die Ausführungsfristen zählen währenddessen nicht weiter. Die Engine speichert erst nach der Bestätigung `paused` und behält laufende Versuche, die aktuelle Iteration, Sitzungskennungen, Ergebnisse, TODOs und Reservierungen. Fortsetzen taut dieselben Prozesse auf; eine während des angehaltenen Zuges geänderte Planrevision wird abgewiesen. Die bestehende Wiederanbindung unabhängiger Sitzungsbesitzer stellt nach einem Pages-Neustart denselben pausierten Agent-Zug wieder her. Remote- und gemischte Provider-Pläne behalten ihren bisherigen Pausepfad.

Die native Planpflicht für Codex gilt nur, wenn für den aktuellen Versuch ein nativer ACP-`plan` gespeichert wurde. Ein leerer Plan oder offene native TODOs verhindern dann einen erfolgreichen Abschlussbericht und werden über die vorhandenen Korrekturzüge an dieselbe Sitzung zurückgegeben. Ohne solchen Fähigkeitsbeleg entscheiden Ticket-TODOs, Kriterien und `report_step_result`; der Providername allein begründet keine native Planpflicht. Beim Sitzungsstart gibt es keinen pauschalen Auftrag für natives `update_plan`: Das gleichnamige Pages-Werkzeug bearbeitet Agent-Pläne und ist kein Ersatz dafür. Die Ticket-Checkboxen werden weiterhin durch `update_step_progress` gesetzt. Das Lauf-Panel übernimmt native Codex-Statusänderungen auch dann, wenn die passende Ticket-Aufgabe bereits abgehakt war; aktive Ansichten lesen im Sekundentakt. Gespeicherte Läufe und Berichte werden nicht umgeschrieben.

Für Schritte mit einem Meldeweg fordert der gemeinsame Laufvertrag zu Beginn konkrete, überprüfbare To-dos. Agenten melden Fortschritt, Änderungen und Blockaden sofort, bei längerer Arbeit mindestens alle fünf Minuten. Vor dem Abschluss aktualisieren sie die Liste und begründen offene Punkte. Mit Pages-MCP aktualisiert `update_step_progress` die zugewiesenen IDs. Die eigene Arbeitsliste meldet der Agent im Feld `plan` desselben Werkzeugs (Status `open`, `active`, `done` oder `failed`; `pending`, `in_progress` und `completed` aus den eingebauten Aufgabenlisten gelten als `open`, `active` und `done`, wie OpenCode sie sendet, auch im Feld `todos`; eine mitgeschickte `priority` wird ignoriert): konkrete Arbeitsschritte statt des Node-Namens, bei festen Nodes aus dem Auftrag abgeleitet oder eine vorgegebene Checkliste übernommen, bei Ticket-Nodes je Ticket aus Ziel, Anforderungen und Abnahmekriterien. Der Vertrag fasst diese Regeln im eigenen Abschnitt „Your work list“ vor den Arbeitsregeln zusammen: Die Liste kommt vor dem ersten Befehl mit offenen Einträgen und dem ersten in Arbeit, nach jedem erledigten Eintrag sofort erneut, und der Abschlussbericht ist kein Eintrag, weil seine Prüfung jeden Eintrag erledigt verlangt. Claude Code bietet in `claude -p` keine eigene Aufgabenliste an und meldet die Liste deshalb nur über `plan`. Antigravity (`agy acp` 1.5.9) hat kein Aufgabenlisten-Werkzeug und sendet keine ACP-Plan-Ereignisse; es meldet die Liste nur über `plan`, und eine Sitzung ohne Pages-MCP erhält keine Regeln für eine eigene Liste. Antigravity (`agy acp` ab 1.5.26) bietet die Werkzeuge eines MCP-Servers auf Abruf an: Sein Prompt nennt sie, das Modell liest das Schema eines Werkzeugs aus einer Datei und ruft es über `call_mcp_tool` auf; ein Modell, das dort nie nachsieht, riefe `update_step_progress` nie auf und arbeitete den ganzen Zug ohne Liste. Der Hinweis `eagerMcpServers` von `session/new` würde dagegen jedes Werkzeug vorab deklarieren und alle jenseits des Budgets der CLI für die ganze Sitzung verwerfen, die größten zuerst; so fehlten `update_step_progress` und `report_step_result` in einem vollen Katalog. Pages sendet diesen Hinweis deshalb nicht und markiert die Werkzeuge des Laufvertrags (Ticket- und Checklistenwerkzeuge, `set_ticket_status`, `update_step_progress`, `report_step_result` und die Swarm-Werkzeuge) in jeder `tools/list`-Antwort mit `_meta` `antigravity/alwaysLoad`; der übrige Katalog einer Sitzung mit Lese- oder Vollzugriff bleibt auf Abruf, andere Clients ignorieren den Schlüssel. Das Worker-Skript eines Runners vor 1.25.5 sendet den Hinweis noch; Pages lehnt einen Antigravity-Schritt auf einem solchen Runner mit `antigravity_runner_update_required` ab, bis der Runner aktualisiert ist. Jede Auswahl dieser Werkzeuge nennt neben `enum` den Typ `string`: Eine Gemini-Funktionsdeklaration lässt `enum` nur an einer Zeichenketten-Eigenschaft zu, und eine Antigravity-Sitzung hatte keine Deklaration von `update_step_progress` und `report_step_result`, solange deren Auswahlen ohne Typ waren, obwohl sie markierte Werkzeuge ohne solche Auswahl aufrief. OpenCode (auch mit OpenRouter-Modellen) führt die Liste oft in seinem eigenen Werkzeug `todowrite`, das sein ACP-Adapter (1.18.34) nur als Tool-Aufruf meldet; Pages übernimmt dessen Liste als Plan des Versuchs, und „Lesend“ erlaubt `todowrite`, weil es nichts am Host ändert; ein Runner-Job meldet die Liste ab Runner 1.25.4 ebenso als Plan statt als Werkzeugzeilen. Pages speichert sie wie einen nativen Plan in der Liste des laufenden Versuchs; der jüngste Bericht beider Wege gilt, Wiederholungen erzeugen keine doppelten Einträge. Hat ein Versuch nie eine eigene Liste gemeldet, lehnt `report_step_result` einen Bericht `done` ab und nennt die fehlende Liste, damit der Agent sie nachreicht; ein Fortschrittsaufruf ohne `plan` nennt sie bis dahin im Feld `notice` der Antwort, und jede andere Pages-Antwort des Schritts trägt bis dahin dasselbe Feld `notice` neben ihrem Ergebnis, sodass auch ein Modell, das das Fortschrittswerkzeug nie aufruft, den Hinweis mit seiner ersten Pages-Antwort liest. Bei Antigravity mit tatsächlich gebundenem Pages-MCP gilt dieselbe Pflicht auch für einen Abschluss als Text (`pages-report`): Die Bewertung nach dem Zug lässt die fehlende Liste offen, statt 0 von 0 To-dos als erledigt zu werten, und gibt den Zug mit der fehlenden Liste an dieselbe Sitzung zurück, auch in einer gemeinsamen ACP-Gruppe am Schritt des laufenden Versuchs; bleibt die Liste nach drei Rückgaben aus, scheitert der Schritt. Bei anderen Runnern und ohne Pages-MCP bleibt die Bewertung nach dem Zug unverändert. Nennt ein Fortschritts- oder Ergebnisaufruf die Pflicht `PAGES_PLAN` selbst als To-do, lehnt Pages ihn deshalb nicht ab; erfüllt ist sie nur durch die gespeicherte Liste. Ein Aufruf mit `todos: []` und einer kurzen `activity` meldet den Arbeitsstand auch bei leerer Checkliste. Eine Blockade steht in `activity`, während das betroffene To-do als aktiv gemeldet ist.

Schritte ohne Pages-MCP verwenden die native Aufgabenliste, sofern der Runner und die gewählte Berechtigungsstufe sie anbieten. Die Konsole zeigt die Zeit der jüngsten tatsächlichen Meldung an.

Terminal, Laufleiste und deren Detailansicht lesen dieselbe Liste eines Nodes. Zuerst steht die eigene Arbeitsliste des laufenden Versuchs. Bis sie eintrifft, stehen die To-dos des Auftrags dort, also die Aufgabenzeilen der Anweisung und die Checklisten der gebundenen Tickets; ohne solche To-dos stehen die Abnahmekriterien dort. Eine Liste eines früheren Versuchs und eine Beobachtung eines anderen Versuchs zählen nicht. Pages speichert die eigene Liste über den Berichtsplatz des laufenden Versuchs, sodass ein erster Bericht, der vor dem ersten Verlauf einer Runner-Sitzung eintrifft, nicht verloren geht; ein Bericht, der älter ist als die gespeicherte Liste, ersetzt sie nie. Ein mehrfach gemeldeter Eintrag erscheint einmal, die serverseitige Pflicht zur eigenen Liste nie. Ohne Eintrag melden Terminal und Laufleiste gleich „Keine TODOs“; der Node-Name bleibt die Überschrift und erscheint nie als Eintrag. „Letzte Aktivität“ der Laufleiste zählt wie das Terminal Aktivitätsmeldungen von `update_step_progress`, die eigene Liste und strukturierte ACP-Pläne. So zeigt auch Antigravity, das keine ACP-Plan-Ereignisse sendet, seine Meldungszeit. Die Antwort von `update_step_progress` führt eine mit demselben Aufruf gesendete Liste bereits in `todos`.

Stop beendet einen Codex-Prozessrahmen bereits mit dem ersten Signal per SIGKILL. Ein gestoppter Codex-Lauf kann weder über Fortsetzen noch über den Recovery-Zugang wiederaufgenommen werden. Nach einem Endzustand schickt Start unmittelbar einen neuen Lauf ab; dessen bestehende Ressourcenbereinigung übernimmt alte Besitzer. Andere Provider behalten ihre bisherigen Fortsetzungs- und Bestätigungsregeln.

Die isolierte Quelleninstanz und der getrennte Prozessversuch waren mit zwei inzwischen entfernten Probeskripten reproduzierbar. Beide räumten ihre temporären Daten auf. Der Quellen-Probe prüft nur Start, PostgreSQL-Setup und den nativen Prozess-Owner; er startet keinen Provider und ist kein echter Codex-Planlauf. Am 14.11.2026 gelang laut historischem Protokoll das Setup auf den Ports 37771 und 46251, aber der Benutzer-D-Bus fehlte; zusätzlich verweigerte Bubblewrap neue Namespaces. Aus diesem früheren Versuch stammen die Prozessmessungen Pause 38/29/26 ms und Stop aus Pause 5 ms, ohne Provider. Diese Angaben wurden beim Wiederanlauf nicht erneut gemessen. Echte Provider-/Planprüfungen sind seit Igors Entscheidung vom 14.11.2026 kein Abschlusskriterium; ihr Fehlen gilt weiterhin als unbestätigt, nicht als bestanden.

### Ergänzungen und technische Nachweise des Wiederanlaufs

Der vorhandene lokale Commit `6fe71f33` bleibt erhalten. Zusätzlich schützt die Besitzersteuerung Pause/Fortsetzen durch dieselbe serielle Warteschlange vor verspäteten Zustandsabfragen. `pausing` allein friert keinen Codex-Zug ein: Lokale reine Codex-Pläne geben dafür einen ausdrücklichen IPC-Auftrag; gemischte Pläne können ihre bereits gestarteten Züge weiterhin beenden. Ein Remote-Knoten mit eigenem Ziel wird auch bei lokalem Planziel erkannt und behält seinen bisherigen Runner-Vertrag.

Beim Wiederanbinden eines lokalen Codex-Laufs wird eine vor dem HTTP-Neustart angeforderte Pause erneut nativ bestätigt, bevor der Lauf als `paused` übernommen wird. Dabei bleiben Lauf-, Versuchs- und Sitzungskennungen erhalten. Ein noch pausierter Start wartet vor dem nativen Dispatch; Stop beendet auch dieses Warten ohne Providerstart.

Der unabhängige Besitzer zählt bei Codex-Planarbeitern die konfigurierte Frist, ohne konfigurierte Frist 24 Stunden, als aktive Zeit. Das zusätzliche systemd-Wandzeitlimit würde auch eingefrorene Prozesse beenden und wird deshalb für diese Arbeiter durch die pausierbare Besitzerfrist ersetzt. cgroup-Ressourcengrenzen und Namespace-Isolation bleiben erhalten. Die Trennung zwischen systemd-[Prozesspause](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html) und [maximaler Laufzeit](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#RuntimeMaxSec=) ist dabei maßgeblich. Andere Provider und Codex-Chats behalten ihre bisherigen Fristen. Token- und Kostenrechnung werden nicht geändert.

Die historischen Prüfungen deckten native Planpflicht, Korrekturzüge, Ticket-Haken, Iterationsisolation, Pausen und Fristen, Stop, Wiederanbindung und die gemeinsame Zustandsabbildung ab. Ein Teil lief mit gemockten Dateisystem-, Datenbank- und Providergrenzen und jsdom; systemd und Bubblewrap wurden in Units simuliert. Ein echter HTTP-Neustart mit einem Codex-Thread, eine vollständige Prozessliste eines echten Providerlaufs und ein zeitgleicher Live-Vergleich zwischen UI, MCP und PostgreSQL wurden nicht ausgeführt.

Ergebnis des Wiederanlaufs: **278 Backend-Tests in 23 ausgewählten Dateien bestanden**, einschließlich der neuen Regressionen für pausierten Start/Stop, verspätete Besitzerabfragen, Besitzerfrist und Neustart-Wiederanbindung. **98 Frontend-Tests in 5 ausgewählten Dateien bestanden**. Die Auswahl umfasste die im historischen Bericht genannten Dateien und zusätzliche Regressionen für Neustart, Worker-Budget, Worker-Grenzen und Wiederanbindung. Zwei zunächst rote neue Start-Regressionen wurden korrigiert und sind in den 278 bestandenen Tests enthalten. Ein asynchroner Journalnachlauf wird im Test abgewartet; Stop beim pausierten Start wird nun tatsächlich als Abbruch erfasst.

Im Wiederanlauf wurden keine Prüfserver, Datenbanken, ACP-Adapter oder Provider gestartet. Alle selbst gestarteten Vitest-Prozesse sind beendet; es wurden keine temporären Instanzdaten angelegt. Die historische Bereinigung wird ausschließlich dem früheren Bericht zugeordnet.

Lint, Check, Typecheck, Formatprüfung, Build, vollständige Suiten und Coverage: **an die Abschluss-QA übergeben**, im Wiederanlauf ausdrücklich nicht ausgeführt. Der historische Bericht bleibt unverändert; seine damaligen Live-Blocker bestimmen die technische Abnahme nicht mehr. Kein Push, Deployment, Zugriff auf Live-Dienste, Live-Daten oder Zugangsdaten.
