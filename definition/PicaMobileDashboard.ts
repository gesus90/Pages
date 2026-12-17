import type {
  PicaMobileDashboardRun,
  PicaMobileRunStatus,
} from "./PicaMobileProtocol";

/** Longest `dashboard` frame the app takes, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_DASHBOARD_FRAME_LENGTH = 262_144;

/** The current avatar image of an account as the dashboard announces it. */
export interface PicaMobileAvatarReference {
  /** Changes with every new image; `avatar_get` names it. */
  readonly version: string;
  readonly mimeType: string;
}

/** The answer to `avatar_get`: the shrunken current image of the signed-in account. */
export interface PicaMobileAvatarPayload extends PicaMobileAvatarReference {
  /** The image bytes in Base64; at most 131072 bytes decoded. */
  readonly data: string;
}

/** The signed-in account as the dashboard shows it. */
export interface PicaMobileDashboardProfile {
  /** Always the identifier of the account the connection authenticated. */
  readonly accountId: string;
  readonly displayName: string;
  /** `null` without a usable image. */
  readonly avatar: PicaMobileAvatarReference | null;
}

/**
 * The result of one dashboard section.
 * @remarks
 * `ready` with no items is a successful empty list; `forbidden` means the
 * account may not read the section and `error` that Pages could not deliver
 * it. The three never stand in for each other.
 */
export type PicaMobileDashboardSection<Item> =
  | { readonly status: "ready"; readonly items: readonly Item[] }
  | { readonly status: "forbidden" | "error" };

/** Numbers a project reports; every number is one Pages stores or counts. */
export interface PicaMobileProjectProgress {
  readonly percent: number;
  readonly completed: number;
  readonly total: number;
}

/** The tickets of a project in one status of its board. */
export interface PicaMobileProjectStatusCount {
  /** Key of the workflow status, such as `in_progress`. */
  readonly key: string;
  /** Display name of the status. */
  readonly name: string;
  /** Tickets of the project in this status, archived ones excluded. */
  readonly count: number;
}

/**
 * A project the account may read.
 * @remarks
 * `progress` counts the tickets of the project the way the web dashboard
 * does: `completed` tickets in a done status of `total` tickets, `percent`
 * rounded. `statuses` lists every status of the board in board order with
 * its ticket count; a server without the numbers leaves it out.
 */
export interface PicaMobileDashboardProject {
  readonly id: string;
  readonly name: string;
  /** Pages stores project icons as images only, so there is no icon name to send. */
  readonly icon: string | null;
  /** `true` for a project the account is a member of, `false` for any other project it may read. */
  readonly assigned: boolean;
  /** `null` while the project has no ticket to count. */
  readonly progress: PicaMobileProjectProgress | null;
  readonly statuses?: readonly PicaMobileProjectStatusCount[];
}

/** An unfinished plan run of a plan the account may read, whoever started it. */
export interface PicaMobileDashboardTeamRun {
  /** Identifier of the run; `plan_get` names it as `runId`. */
  readonly id: string;
  readonly planId: string;
  readonly planName: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly status: Extract<
    PicaMobileRunStatus,
    "running" | "pausing" | "paused" | "stopping"
  >;
  /** ISO-8601 time the run started. */
  readonly startedAt: string;
  /** The account started the run itself. */
  readonly isOwn: boolean;
  readonly startedByName: string;
  /** The run waits for a workspace before it starts a step. */
  readonly waitingForWorkspace: boolean;
  /** `plan_get` with this run answers `ok`; otherwise the account may not read all of its content. */
  readonly canOpen: boolean;
  /** The step that runs now; absent when the account may not read the run in full. */
  readonly step?: string;
  /** Completed steps, counted like `done` of a plan row; absent like `step`. */
  readonly done?: number;
  /** Every step of the run, counted like `done`. */
  readonly total?: number;
}

/** A ticket of the account that stands in review. */
export interface PicaMobileDashboardReviewTicket {
  readonly id: string;
  /** Key of the ticket, such as `PAGE-12`. */
  readonly key: string;
  readonly title: string;
  /** Name of the project of the ticket. */
  readonly project?: string;
}

/** An open ticket assigned to the account, in the order of the web dashboard. */
export interface PicaMobileDashboardTask {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  /** Display name of the status. */
  readonly status: string;
  /** Present, `true`, only while the status is `in_progress`. */
  readonly inProgress?: true;
  /** Name of the project of the ticket. */
  readonly project?: string;
}

/**
 * The answer to `dashboard_get`.
 * @remarks
 * `teamRuns`, `reviewTickets` and `tasks` are additions of the same
 * extension: at most 5 items each, and a client that does not know a section
 * ignores it. A section a server cannot deliver is still sent, as
 * `forbidden` or `error`.
 */
export interface PicaMobileDashboardPayload {
  readonly profile: PicaMobileDashboardProfile;
  readonly runs: PicaMobileDashboardSection<PicaMobileDashboardRun>;
  readonly projects: PicaMobileDashboardSection<PicaMobileDashboardProject>;
  readonly teamRuns?: PicaMobileDashboardSection<PicaMobileDashboardTeamRun>;
  readonly reviewTickets?: PicaMobileDashboardSection<PicaMobileDashboardReviewTicket>;
  readonly tasks?: PicaMobileDashboardSection<PicaMobileDashboardTask>;
}
