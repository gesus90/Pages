import type {
  PicaMobileErrorCode,
  PicaMobilePlanPayload,
  PicaMobilePlanRow,
  PicaMobilePlanRunControlledPayload,
} from "@/definition/PicaMobileProtocol";
import type { PicaMobilePlanRunControlPayload } from "@/definition/PicaMobilePlanControl";
import type {
  PicaMobilePlanEditAnswer,
  PicaMobilePlanEditErrorDetails,
  PicaMobilePlanEditRequest,
} from "@/definition/PicaMobilePlanEdit";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";

/**
 * The answer to a read of the plan rows.
 * @remarks
 * `sessionEnded` means the session or the account no longer holds; the
 * connection ends as it does when its regular session check fails.
 */
export type PicaMobilePlansOutcome =
  | { readonly kind: "ready"; readonly rows: readonly PicaMobilePlanRow[] }
  | { readonly kind: "sessionEnded" };

/** How the plan rows are read. */
export interface PicaMobilePlansReadOptions {
  /** Whether every row of a run carries its `state` key (`plans.flow.v1`). */
  readonly withState: boolean;
  /** Whether the state key also covers the requested attempt details. */
  readonly withDetails?: boolean;
}

/** How one plan is read. */
export interface PicaMobilePlanReadOptions {
  /** Whether the run carries its `flow` (`plans.flow.v1`). */
  readonly withFlow: boolean;
  /** Includes per-attempt details only in a requested flow. */
  readonly withDetails?: boolean;
  /**
   * Adds the reservations the account may release (`plans.control.release.v1`)
   * to the flow of the latest own run; only together with `withDetails`.
   */
  readonly withRelease?: boolean;
  /**
   * The run to read, whoever started it (`plans.team.v1`); absent, the latest
   * own run of the plan.
   */
  readonly runId?: string;
}

/** The answer to a read of one plan. */
export type PicaMobilePlanOutcome =
  | { readonly kind: "ready"; readonly payload: PicaMobilePlanPayload }
  | { readonly kind: "sessionEnded" };

/**
 * Reads plans for one connection.
 * @remarks
 * A reader keeps what it checked for its connection, so a run is checked
 * again only when it changed or its last check expired. Both reads start
 * with the session and reject only when Pages cannot decide right now.
 */
export interface PicaMobilePlansReader {
  /** Reads every row of the account, unordered and not yet limited. */
  readPlans(
    session: PicaMobileSessionIdentity,
    options: PicaMobilePlansReadOptions,
  ): Promise<PicaMobilePlansOutcome>;
  /** Reads the latest own run of one plan of the account, or the run `runId` names. */
  readPlan(
    session: PicaMobileSessionIdentity,
    planId: string,
    options: PicaMobilePlanReadOptions,
  ): Promise<PicaMobilePlanOutcome>;
}

/**
 * What the run control answers to one `plan_run_control`.
 * @remarks
 * `refused` carries `forbidden`, `not_found`, `conflict` or
 * `invalid_request` and a message without foreign data; a refused action
 * changed nothing. `sessionEnded` means the session or the account no longer
 * holds; the connection ends then.
 */
export type PicaMobilePlanControlOutcome =
  | {
      readonly kind: "controlled";
      readonly payload: PicaMobilePlanRunControlledPayload;
    }
  | {
      readonly kind: "refused";
      readonly code: PicaMobileErrorCode;
      readonly message: string;
      /** The revision the run has now; only for `conflict`. */
      readonly currentRevision?: number;
      /** The Pages code of a refused `release`; never free text. */
      readonly reason?: string;
    }
  | { readonly kind: "sessionEnded" };

/** Pauses, resumes and stops own runs for Pica Mobile (`plans.control.v1`). */
export interface PicaMobilePlanControl {
  /** Releases the reservation of an ended run, which `plans.control.release.v1` announces. */
  readonly supportsRelease?: boolean;
  /** Applies one action to one own run of the account behind the session. */
  control(
    session: PicaMobileSessionIdentity,
    request: PicaMobilePlanRunControlPayload,
  ): Promise<PicaMobilePlanControlOutcome>;
}

/**
 * What the plan editing answers to one request of `plans.edit.v1`.
 * @remarks
 * `refused` carries `forbidden`, `not_found`, `conflict`, `invalid_request`
 * or `plan_locked` and a message without foreign data; a refused request
 * changed nothing. `sessionEnded` means the session or the account no longer
 * holds; the connection ends then.
 */
export type PicaMobilePlanEditOutcome =
  | { readonly kind: "answered"; readonly answer: PicaMobilePlanEditAnswer }
  | {
      readonly kind: "refused";
      readonly code: PicaMobileErrorCode;
      readonly message: string;
      /** The revision the plan has now; only for `conflict`. */
      readonly currentRevision?: number;
      readonly details?: PicaMobilePlanEditErrorDetails;
    }
  | { readonly kind: "sessionEnded" };

/** Reads plans, chooses the tickets of their stacks and starts them for Pica Mobile (`plans.edit.v1`). */
export interface PicaMobilePlanEditor {
  /** Offers the saved agent fields, model list and explicit node save together. */
  readonly supportsModels?: boolean;
  /** Answers one request for the account behind the session. */
  answer(
    session: PicaMobileSessionIdentity,
    request: PicaMobilePlanEditRequest,
  ): Promise<PicaMobilePlanEditOutcome>;
}

/**
 * The business answers of an authenticated Pica Mobile connection for `plans.v1`.
 * @remarks
 * A connection without a provider does not announce `plans.v1` and answers
 * `plans_sync` and `plan_get` as unknown.
 */
export interface PicaMobilePlansProvider {
  /** Offers step details and their state changes under `plans.flow.details.v1`. */
  readonly supportsFlowDetails?: boolean;
  /**
   * Controls own runs; without it the connection does not announce
   * `plans.control.v1` and answers `plan_run_control` as unknown.
   */
  readonly control?: PicaMobilePlanControl;
  /**
   * Reads and edits plans and starts them; without it the connection does
   * not announce `plans.edit.v1` and answers its requests as unknown.
   */
  readonly edit?: PicaMobilePlanEditor;
  /**
   * Whether a read can name the run of a plan, whoever started it; without it
   * the connection does not announce `plans.team.v1` and refuses a `runId`.
   */
  readonly readsTeamRuns?: boolean;
  /** Creates the reader of one connection. */
  open(): PicaMobilePlansReader;
  /**
   * Calls the listener whenever a run of the account may have changed in a way the rows show.
   * @returns Stops the calls.
   */
  watch(userId: string, listener: () => void): () => void;
}
