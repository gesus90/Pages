/**
 * The fixed test data of the Android E2E instance.
 * @remarks
 * Every identifier and every text is fixed, so two runs of the same commit
 * produce the same data and a harness can name what it expects. Times are
 * offsets from the start of the run (see `SeedClock`). The data describes no
 * real person, project or customer.
 */

/** Builds an identifier that is the same in every run. */
export function fixedId(group: number, index: number): string {
  const groupText = group.toString(16).padStart(5, "0");
  const indexText = index.toString(16).padStart(12, "0");
  return `e2e${groupText}-0000-4000-8000-${indexText}`;
}

const GROUP = {
  user: 1,
  department: 2,
  project: 3,
  ticket: 4,
  group: 5,
  plan: 6,
  conversation: 7,
  calendar: 8,
  notification: 9,
} as const;

/** The three test accounts; their passwords are made per run. */
export const E2E_ACCOUNTS = {
  admin: {
    id: fixedId(GROUP.user, 1),
    username: "e2e-admin",
    displayName: "Erika Admin",
    firstName: "Erika",
    lastName: "Admin",
    purpose:
      "Administrator: sees every project, plan and quota and may run all plans.",
  },
  user: {
    id: fixedId(GROUP.user, 2),
    username: "e2e-user",
    displayName: "Uwe Nutzer",
    firstName: "Uwe",
    lastName: "Nutzer",
    purpose:
      "Employee of the department E2E Entwicklung: member of the project E2E Plattform only, may write, edits and runs the shared plan.",
  },
  reader: {
    id: fixedId(GROUP.user, 3),
    username: "e2e-reader",
    displayName: "Rita Leserin",
    firstName: "Rita",
    lastName: "Leserin",
    purpose:
      "Reader of the department E2E Vertrieb: member of the project E2E Vertrieb only, sees nothing of the plans of E2E Plattform.",
  },
} as const;

export type E2eAccountKey = keyof typeof E2E_ACCOUNTS;

/** Departments that carry the different shares. */
export const E2E_DEPARTMENTS = {
  development: { id: fixedId(GROUP.department, 1), name: "E2E Entwicklung" },
  sales: { id: fixedId(GROUP.department, 2), name: "E2E Vertrieb" },
  /** Only the administrator belongs to it; a project without a department would be open to everyone. */
  administration: {
    id: fixedId(GROUP.department, 3),
    name: "E2E Verwaltung",
  },
} as const;

/** Roles of the non-administrators: one may write, one may only read. */
export const E2E_ROLES = {
  employee: {
    id: "e2e-role-employee",
    name: "E2E Mitarbeiter",
    rank: 20,
    permissions: ["write"],
  },
  reader: {
    id: "e2e-role-reader",
    name: "E2E Leser",
    rank: 10,
    permissions: [],
  },
} as const;

/** The group that shares the plan with the department of the user. */
export const E2E_GROUPS = {
  platformTeam: {
    id: fixedId(GROUP.group, 1),
    name: "E2E Plattform-Team",
  },
} as const;

/** The three projects: two shared by department, one for the administrator only. */
export const E2E_PROJECTS = {
  platform: {
    id: fixedId(GROUP.project, 1),
    name: "E2E Plattform",
    key: "EPL",
    description: "Shared project of the department E2E Entwicklung.",
    status: "active",
    color: "#D9EAF7",
  },
  sales: {
    id: fixedId(GROUP.project, 2),
    name: "E2E Vertrieb",
    key: "EVT",
    description: "Project of the department E2E Vertrieb.",
    status: "active",
    color: "#E8F3DC",
  },
  internal: {
    id: fixedId(GROUP.project, 3),
    name: "E2E Intern",
    key: "EIN",
    description: "Only the administrator is a member.",
    status: "planned",
    color: "#F4E1F0",
  },
} as const;

/** A ticket of the fixed set; `assignee` names an account key. */
export interface E2eTicket {
  readonly id: string;
  readonly project: keyof typeof E2E_PROJECTS;
  readonly title: string;
  readonly description: string;
  readonly statusId: string;
  readonly priority: "low" | "normal" | "high";
  readonly assignee: E2eAccountKey | null;
  readonly dueInDays: number | null;
}

/** Tickets of the three projects; the dashboard counts and lists them. */
export const E2E_TICKETS: readonly E2eTicket[] = [
  {
    id: fixedId(GROUP.ticket, 1),
    project: "platform",
    title: "Login-Maske für die App prüfen",
    description: "Anmeldung mit Passwort und Sitzungstoken in der App prüfen.",
    statusId: "status-in-progress",
    priority: "high",
    assignee: "user",
    dueInDays: 2,
  },
  {
    id: fixedId(GROUP.ticket, 2),
    project: "platform",
    title: "Kontingentkarten in der Übersicht anzeigen",
    description: "Die Kontingente der KI-Konten erscheinen in der App.",
    statusId: "status-todo",
    priority: "normal",
    assignee: "user",
    dueInDays: 5,
  },
  {
    id: fixedId(GROUP.ticket, 3),
    project: "platform",
    title: "Plan für den nächtlichen Abgleich vorbereiten",
    description: "Der gemeinsame Plan wird aus der App gestartet.",
    statusId: "status-review",
    priority: "normal",
    assignee: "admin",
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 4),
    project: "platform",
    title: "Altes Protokoll aufräumen",
    description:
      "Erledigt, bleibt als Beispiel für ein abgeschlossenes Ticket.",
    statusId: "status-done",
    priority: "low",
    assignee: "admin",
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 5),
    project: "platform",
    title: "Backlog-Idee ohne Zuständigen",
    description: "Ticket ohne Bearbeiter und ohne Termin.",
    statusId: "status-backlog",
    priority: "low",
    assignee: null,
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 6),
    project: "sales",
    title: "Angebotsvorlage aktualisieren",
    description: "Ticket des Projekts E2E Vertrieb.",
    statusId: "status-in-progress",
    priority: "normal",
    assignee: "reader",
    dueInDays: 3,
  },
  {
    id: fixedId(GROUP.ticket, 7),
    project: "sales",
    title: "Kundentermin vorbereiten",
    description: "Ticket des Projekts E2E Vertrieb.",
    statusId: "status-todo",
    priority: "high",
    assignee: "admin",
    dueInDays: 1,
  },
  {
    id: fixedId(GROUP.ticket, 8),
    project: "internal",
    title: "Nur für den Administrator sichtbar",
    description: "Beweist, dass fremde Projekte dem Nutzer verborgen bleiben.",
    statusId: "status-todo",
    priority: "low",
    assignee: "admin",
    dueInDays: null,
  },
];

export { GROUP as E2E_ID_GROUP };

/** The two AI accounts whose quota cards the app shows. */
export const E2E_CONNECTIONS = {
  codex: {
    id: fixedId(GROUP.plan, 101),
    name: "E2E Codex",
    provider: "codex_cli",
    accountLabel: "e2e-codex@example.test",
    /** Visible to every account. */
    scope: "global",
  },
  claude: {
    id: fixedId(GROUP.plan, 102),
    name: "E2E Claude",
    provider: "claude_code",
    accountLabel: "e2e-claude@example.test",
    /** Visible to the administrator only. */
    scope: "restricted",
  },
} as const;

/** Pica chats of the accounts, with an answer, an attachment and a media file. */
export const E2E_CHAT = {
  adminSession: fixedId(GROUP.conversation, 1),
  userSession: fixedId(GROUP.conversation, 2),
  textAttachment: {
    id: fixedId(GROUP.conversation, 11),
    fileName: "e2e-notizen.txt",
    contentType: "text/plain",
    text: "Notizen der E2E-Instanz.\nDiese Datei prüft den Download über den lokalen Eingang.\n",
  },
  imageAttachment: {
    id: fixedId(GROUP.conversation, 12),
    fileName: "e2e-bild.png",
    contentType: "image/png",
  },
} as const;

/** Saved conversations between people, with a media file in the group. */
export const E2E_CONVERSATIONS = {
  direct: {
    id: fixedId(GROUP.conversation, 21),
    kind: "direct",
    name: "",
  },
  group: {
    id: fixedId(GROUP.conversation, 22),
    kind: "group",
    name: "E2E Plattform-Chat",
  },
  groupImage: {
    id: fixedId(GROUP.conversation, 31),
    name: "e2e-bild.png",
    mimeType: "image/png",
  },
} as const;

/** Calendar entries; offsets are minutes after the start of the run. */
export const E2E_CALENDAR = {
  planning: {
    id: fixedId(GROUP.calendar, 1),
    title: "E2E Sprint-Planung",
    description: "Termin des Projekts E2E Plattform mit dem Nutzer eingeladen.",
  },
  standup: {
    id: fixedId(GROUP.calendar, 2),
    title: "E2E Tägliches Standup",
    description:
      "Wöchentliche Serie Montag bis Freitag für das Plattform-Team.",
  },
  releaseWindow: {
    id: fixedId(GROUP.calendar, 3),
    title: "E2E Release-Fenster",
    description: "Ganztägiger Termin des Projekts E2E Plattform.",
  },
  private: {
    id: fixedId(GROUP.calendar, 4),
    title: "E2E Nur Administrator",
    description: "Ohne Einladung: nur der Ersteller sieht den Termin.",
  },
  salesVisit: {
    id: fixedId(GROUP.calendar, 5),
    title: "E2E Kundentermin Vertrieb",
    description: "Termin des Projekts E2E Vertrieb mit der Leserin eingeladen.",
  },
} as const;

/** The bytes of the picture used in chat and conversation: a valid 1×1 PNG. */
export const E2E_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The simulated provider every plan step of the fixtures runs on. */
export const E2E_SIMULATION = {
  connectionId: "pages-simulation",
  model: "simulation",
} as const;

/** The agent definition, the workspace and the three plans. */
export const E2E_PLANS = {
  profile: {
    id: fixedId(GROUP.plan, 1),
    name: "E2E Simulierter Agent",
  },
  workspace: {
    id: fixedId(GROUP.plan, 2),
    name: "E2E Arbeitsbereich",
  },
  /** Start and End only: a run finishes on its own. */
  shared: {
    id: fixedId(GROUP.plan, 11),
    name: "E2E Gemeinsamer Plan",
  },
  /** Start and End only; no team, so only administrators see it. */
  adminOnly: {
    id: fixedId(GROUP.plan, 12),
    name: "E2E Plan nur für Administratoren",
  },
  /** With one simulated agent step; the simulation refuses its session, so a run fails. */
  agentStep: {
    id: fixedId(GROUP.plan, 13),
    name: "E2E Plan mit Agentenschritt",
    instruction:
      "Fasse den Stand des Projekts E2E Plattform in einem Satz zusammen.",
  },
} as const;
