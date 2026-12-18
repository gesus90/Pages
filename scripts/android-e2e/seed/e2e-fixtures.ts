/**
 * The fixed test data of the Android E2E instance: the dataset `pica-e2e`
 * version 1 of the Pica Mobile end-to-end runner.
 * @remarks
 * Every identifier and every text is fixed, so two runs of the same commit
 * produce the same data and the runner can name what it expects. Names,
 * ticket keys, plan and connection identifiers follow the dataset of the
 * runner (`scripts/e2e/dataset.mjs` of Pica Mobile); a change here needs a new
 * dataset version there. Times are offsets from the start of the run (see
 * `SeedClock`). The data describes no real person, project or customer.
 */

/** The dataset of the Pica Mobile runner this instance holds. */
export const E2E_DATASET = { name: "pica-e2e", version: 1 } as const;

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
} as const;

export { GROUP as E2E_ID_GROUP };

/** The four test accounts of the runner; their passwords are made per run. */
export const E2E_ACCOUNTS = {
  admin: {
    id: fixedId(GROUP.user, 1),
    username: "e2e-admin",
    displayName: "E2E Admin",
    firstName: "Admin",
    lastName: "E2E",
    mustChangePassword: false,
    purpose:
      "Administrator: sees every project, plan and quota card, the OpenRouter credit and the hidden project.",
  },
  userA: {
    id: fixedId(GROUP.user, 2),
    username: "e2e-anna",
    displayName: "E2E Anna",
    firstName: "Anna",
    lastName: "E2E",
    mustChangePassword: false,
    purpose:
      "Employee of E2E Entwicklung: open tickets and one in review, own running, blocked and failed runs, the Claude card and two unread chats.",
  },
  userB: {
    id: fixedId(GROUP.user, 3),
    username: "e2e-ben",
    displayName: "E2E Ben",
    firstName: "Ben",
    lastName: "E2E",
    mustChangePassword: false,
    purpose:
      "Employee of E2E Entwicklung: the running run of E2E Plan Team and the direct chat with E2E Anna; no Claude card.",
  },
  userChange: {
    id: fixedId(GROUP.user, 4),
    username: "e2e-wechsel",
    displayName: "E2E Wechsel",
    firstName: "Wechsel",
    lastName: "E2E",
    mustChangePassword: true,
    purpose:
      "Employee whose password Pages marks as to be changed: the app asks for the change in Pages.",
  },
} as const;

export type E2eAccountKey = keyof typeof E2E_ACCOUNTS;

/** Every account of the fixtures, in the order the seed writes them. */
export const E2E_ACCOUNT_KEYS: readonly E2eAccountKey[] = [
  "admin",
  "userA",
  "userB",
  "userChange",
];

/** The agent employee that answers in the agent chat through the simulation. */
export const E2E_AGENT = {
  id: fixedId(GROUP.user, 11),
  username: "e2e-agent",
  displayName: "E2E Agent",
} as const;

/** Departments that carry the different shares. */
export const E2E_DEPARTMENTS = {
  development: { id: fixedId(GROUP.department, 1), name: "E2E Entwicklung" },
  /** Only the administrator belongs to it; a project without a department would be open to everyone. */
  administration: {
    id: fixedId(GROUP.department, 2),
    name: "E2E Verwaltung",
  },
} as const;

/** The role of the employees: they may write. */
export const E2E_ROLES = {
  employee: {
    id: "e2e-role-employee",
    name: "E2E Mitarbeiter",
    rank: 20,
    permissions: ["write"],
  },
} as const;

/** The group the plans are shared with. */
export const E2E_GROUPS = {
  planTeam: { id: fixedId(GROUP.group, 1), name: "E2E Plan-Team" },
} as const;

/** The visible project of the employees and the project only the administrator sees. */
export const E2E_PROJECTS = {
  visible: {
    id: fixedId(GROUP.project, 1),
    name: "E2E Projekt Sichtbar",
    key: "E2E",
    description: "Project of the department E2E Entwicklung.",
    status: "active",
    color: "#D9EAF7",
  },
  hidden: {
    id: fixedId(GROUP.project, 2),
    name: "E2E Projekt Verborgen",
    key: "EPV",
    description: "Only the administrator is a member.",
    status: "active",
    color: "#F4E1F0",
  },
} as const;

export type E2eProjectKey = keyof typeof E2E_PROJECTS;

/** A ticket of the fixed set; `assignee` names an account key. */
export interface E2eTicket {
  readonly id: string;
  readonly project: E2eProjectKey;
  /** The number of the key, such as 101 for `E2E-101`. */
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly statusId: string;
  readonly priority: "low" | "normal" | "high";
  readonly assignee: E2eAccountKey | null;
  readonly dueInDays: number | null;
}

/**
 * The tickets: E2E-101 and E2E-102 are the open tasks of E2E Anna in the
 * order of "Meine Aufgaben", E2E-103 her ticket in review, E2E-210 to
 * E2E-212 the tickets of the stack and the search of E2E Plan Frisch.
 */
export const E2E_TICKETS: readonly E2eTicket[] = [
  {
    id: fixedId(GROUP.ticket, 101),
    project: "visible",
    number: 101,
    title: "Release-Notizen schreiben",
    description: "Die Änderungen der Version für die App zusammenfassen.",
    statusId: "status-in-progress",
    priority: "high",
    assignee: "userA",
    dueInDays: 2,
  },
  {
    id: fixedId(GROUP.ticket, 102),
    project: "visible",
    number: 102,
    title: "Testlauf auswerten",
    description: "Die Ergebnisse des letzten Testlaufs ansehen.",
    statusId: "status-todo",
    priority: "normal",
    assignee: "userA",
    dueInDays: 5,
  },
  {
    id: fixedId(GROUP.ticket, 103),
    project: "visible",
    number: 103,
    title: "Änderungen der App prüfen",
    description: "Wartet auf die Prüfung durch E2E Anna.",
    statusId: "status-review",
    priority: "normal",
    assignee: "userA",
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 104),
    project: "visible",
    number: 104,
    title: "Altes Protokoll aufräumen",
    description:
      "Erledigt, bleibt als Beispiel für ein abgeschlossenes Ticket.",
    statusId: "status-done",
    priority: "low",
    assignee: "userA",
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 210),
    project: "visible",
    number: 210,
    title: "Sternkarte aktualisieren",
    description: "Erster Eintrag im Stapel von E2E Plan Frisch.",
    statusId: "status-todo",
    priority: "normal",
    assignee: null,
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 211),
    project: "visible",
    number: 211,
    title: "Mondphasen prüfen",
    description: "Das einzige Ticket, das die Suche nach „Mond“ findet.",
    statusId: "status-todo",
    priority: "normal",
    assignee: null,
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 212),
    project: "visible",
    number: 212,
    title: "Sonnenstand messen",
    description: "Zweiter Eintrag im Stapel von E2E Plan Frisch.",
    statusId: "status-todo",
    priority: "normal",
    assignee: null,
    dueInDays: null,
  },
  {
    id: fixedId(GROUP.ticket, 1),
    project: "hidden",
    number: 1,
    title: "Nur für den Administrator sichtbar",
    description: "Beweist, dass fremde Projekte verborgen bleiben.",
    statusId: "status-todo",
    priority: "low",
    assignee: "admin",
    dueInDays: null,
  },
];

/** The key of a ticket, such as `E2E-101`. */
export function ticketKey(ticket: E2eTicket): string {
  return `${E2E_PROJECTS[ticket.project].key}-${String(ticket.number)}`;
}

/**
 * The two AI accounts whose quota cards the app shows. The identifiers are
 * those of the dataset; nothing on the quota path needs a UUID.
 */
export const E2E_CONNECTIONS = {
  claude: {
    id: "e2e-claude",
    name: "E2E Claude",
    provider: "claude_code",
    accountLabel: "e2e-claude@example.test",
  },
  openRouter: {
    id: "e2e-openrouter",
    name: "E2E OpenRouter",
    provider: "openrouter",
    accountLabel: null,
  },
} as const;

/**
 * The stored readings of the Claude card. The 5-hour window has a measured
 * pace that leaves 40.5 percent at its reset, which Pages sends unrounded;
 * the forecast is shown for 30 minutes after the measurement.
 */
export const E2E_CLAUDE_READING = {
  fiveHourUsedPercent: 48.5,
  /** Percentage points per millisecond; over 5,500,000 ms they make 11. */
  fiveHourRate: 0.000002,
  /** Time from the measurement to the reset of the 5-hour window. */
  fiveHourResetAfterMs: 5_500_000,
  sevenDayUsedPercent: 21,
  forecastRestPercent: 40.5,
} as const;

/** The Pica chat of E2E Anna; session identifiers follow the five-word form of Pages. */
export const E2E_CHAT = {
  userSession: "abend-acker-adler-ahorn-akte",
  adminSession: "bach-bahn-ball-bank-baum",
  textAttachment: {
    id: fixedId(GROUP.conversation, 11),
    fileName: "e2e-notizen.txt",
    contentType: "text/plain",
    text: "Notizen der E2E-Instanz.\nDiese Datei prüft den Download über den lokalen Eingang.\n",
  },
} as const;

/** Conversations: the group, the direct chat of E2E Anna and E2E Ben, and the agent chat. */
export const E2E_CONVERSATIONS = {
  group: {
    id: fixedId(GROUP.conversation, 22),
    kind: "group",
    name: "E2E Gruppe",
  },
  direct: {
    id: fixedId(GROUP.conversation, 21),
    kind: "direct",
    name: "",
  },
  agent: {
    id: fixedId(GROUP.conversation, 23),
    kind: "direct",
    name: "",
  },
  groupImage: {
    id: fixedId(GROUP.conversation, 31),
    name: "e2e-bild.png",
    mimeType: "image/png",
  },
} as const;

/**
 * Calendar entries; offsets are minutes after the start of the run. No title
 * equals one the runner creates (`E2E Termin`, `E2E Serie`, `E2E Einladung`).
 */
export const E2E_CALENDAR = {
  planning: {
    id: fixedId(GROUP.calendar, 1),
    title: "E2E Planungsrunde",
    description: "Termin des Projekts mit E2E Anna eingeladen.",
  },
  standup: {
    id: fixedId(GROUP.calendar, 2),
    title: "E2E Standup",
    description: "Wöchentliche Serie Montag bis Freitag für das Plan-Team.",
  },
  releaseWindow: {
    id: fixedId(GROUP.calendar, 3),
    title: "E2E Release-Fenster",
    description: "Ganztägiger Termin des Projekts E2E Projekt Sichtbar.",
  },
  private: {
    id: fixedId(GROUP.calendar, 4),
    title: "E2E Nur Administrator",
    description: "Ohne Einladung: nur der Ersteller sieht den Termin.",
  },
} as const;

/** The time zone of every account, which the calendar of Pages uses. */
export const E2E_TIME_ZONE = "Europe/Berlin";

/** The bytes of the picture used in the group conversation: a valid 1×1 PNG. */
export const E2E_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The simulated provider every plan step of the fixtures runs on. */
export const E2E_SIMULATION = {
  connectionId: "pages-simulation",
  model: "simulation",
} as const;

/**
 * The agent definition, the workspace and the plans. The plan identifiers
 * of E2E Plan Frisch, Steuerung and Team are those of the dataset, because
 * the runner opens them by identifier.
 */
export const E2E_PLANS = {
  profile: { id: fixedId(GROUP.plan, 1), name: "E2E Simulierter Agent" },
  workspace: { id: fixedId(GROUP.plan, 2), name: "E2E Arbeitsbereich" },
  /** Holds the workspace: its failed run keeps the write reservation. */
  holder: { id: "e2e-plan-workspace", name: "E2E Plan Arbeitsbereich" },
  /** The own run of E2E Anna waits for the workspace, so it keeps running. */
  running: { id: "e2e-plan-running", name: "E2E Plan Lauf" },
  /** The own run of E2E Anna is refused by the simulation: blocked. */
  blocked: { id: "e2e-plan-blocked", name: "E2E Plan Blockiert" },
  /** The own run of E2E Anna ended as failed. */
  failed: { id: "e2e-plan-failed", name: "E2E Plan Fehler" },
  /** The running run of E2E Ben, which E2E Anna may only look at. */
  team: { id: "e2e-plan-team", name: "E2E Plan Team" },
  /** Never ran; its stack holds E2E-210 and E2E-212. */
  fresh: {
    id: "e2e-plan-fresh",
    name: "E2E Plan Frisch",
    stackId: "e2e-stack-fresh",
    stackName: "E2E Stapel",
  },
  /** The own running run of E2E Anna to pause, resume and stop. */
  control: { id: "e2e-plan-control", name: "E2E Plan Steuerung" },
} as const;

export type E2ePlanKey = Exclude<
  keyof typeof E2E_PLANS,
  "profile" | "workspace"
>;
