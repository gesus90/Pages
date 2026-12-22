import { z } from "zod";

import { PLAN_STACK_ENTRY_COUNT } from "./AgentPlanStack";
import { PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH } from "./PicaMobileProtocol";

import type {
  AgentConnectionLocation,
  AgentProviderId,
} from "./AgentConnection";
import type { ReasoningBadgeLevel } from "./AgentModelIdentity";
import type { AgentPlanLastChange } from "./AgentPlan";
import type {
  AgentPlanResumeAction,
  AgentPlanResumeKind,
} from "./AgentPlanControl";
import type {
  PicaMobileFlowLoop,
  PicaMobileFlowNode,
  PicaMobileFlowStage,
  PicaMobileRunStatus,
} from "./PicaMobileProtocol";

/** Most tickets one `plan_tickets` page lists. */
export const PICA_MOBILE_PLAN_TICKET_PAGE_SIZE = 50;

/** Identifiers of plans, stacks, entries and tickets, as `plans.v1` bounds them. */
const identifierSchema = z
  .string()
  .min(1)
  .max(PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH);

/** The `revision` of the plan the client read last; `plan_edit` names it. */
const expectedRevisionSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/**
 * One entry of `plan_stack_save`, in the order the stack hands them over.
 * @remarks
 * `taskId` names a ticket: the entry the stack already holds for it keeps its
 * identifier, any other ticket becomes a new entry. `entryId` keeps an entry
 * of the stack as it is; every value and file entry has to be named this
 * way, because the app never removes or changes them.
 */
const stackEntrySchema = z.union([
  z.strictObject({ taskId: identifierSchema }),
  z.strictObject({ entryId: identifierSchema }),
]);

/**
 * The requests of `plans.edit.v1`, each with its payload.
 * @remarks
 * Unknown fields are refused. Whether the plan is visible, the account may
 * change or run it, the revision is current and the tickets exist, Pages
 * decides with the services of the plan page.
 */
export const picaMobilePlanEditRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plan_edit_get"),
    payload: z.strictObject({
      planId: identifierSchema,
      models: z.boolean().optional(),
    }),
  }),
  z.object({
    type: z.literal("plan_models_get"),
    payload: z.strictObject({ planId: identifierSchema }),
  }),
  z.object({
    type: z.literal("plan_node_save"),
    payload: z.strictObject({
      planId: identifierSchema,
      nodeId: identifierSchema,
      expectedRevision: expectedRevisionSchema,
      model: z.strictObject({
        connectionId: identifierSchema,
        model: z.string().min(1).max(500),
      }),
      reasoningEffort: z.string().max(100).nullable(),
    }),
  }),
  z.object({
    type: z.literal("plan_ticket_search"),
    payload: z.strictObject({
      planId: identifierSchema,
      query: z.string().max(PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH).optional(),
      statusKey: identifierSchema.optional(),
      cursor: z
        .string()
        .regex(/^\d{1,6}$/u)
        .optional(),
    }),
  }),
  z.object({
    type: z.literal("plan_stack_save"),
    payload: z.strictObject({
      planId: identifierSchema,
      stackId: identifierSchema,
      expectedRevision: expectedRevisionSchema,
      models: z.boolean().optional(),
      entries: z.array(stackEntrySchema).max(PLAN_STACK_ENTRY_COUNT),
    }),
  }),
  z.object({
    type: z.literal("plan_start"),
    payload: z.strictObject({
      planId: identifierSchema,
      operationId: z.uuid(),
      expectedRevision: expectedRevisionSchema,
      models: z.boolean().optional(),
    }),
  }),
]);

/** A request of `plans.edit.v1` with its checked payload, without the envelope. */
export type PicaMobilePlanEditRequest = z.infer<
  typeof picaMobilePlanEditRequestSchema
>;

/** The type of a request of `plans.edit.v1`. */
export type PicaMobilePlanEditRequestType = PicaMobilePlanEditRequest["type"];

/** A connection in the account's plan picker, with no credentials or paths. */
export interface PicaMobilePlanConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly location: AgentConnectionLocation;
  /**
   * The provider of the connection, such as `claude_code`, also for a remote runner.
   * @remarks
   * Absent when Pages knows no provider; it is never derived from the model name.
   */
  readonly provider?: AgentProviderId;
}

/** A model on an agent node of a saved plan. */
export interface PicaMobilePlanModel extends PicaMobilePlanConnection {
  readonly model: string;
  readonly label: string;
}

/** Selectable models grouped by connection, restricted to the named nodes when necessary. */
export interface PicaMobilePlanModelGroup extends PicaMobilePlanConnection {
  readonly nodeIds?: readonly string[];
  readonly models: readonly {
    readonly model: string;
    readonly label: string;
    readonly reasoningEfforts: readonly ReasoningBadgeLevel[];
  }[];
}

/** Additional fields on agent nodes when the client requests `plans.edit.models.v1`. */
export interface PicaMobilePlanAgentFields {
  readonly model: PicaMobilePlanModel | null;
  readonly reasoningEffort: string | null;
  /** A withdrawn choice stays visible until explicitly replaced. */
  readonly reasoningOffered: boolean;
}

/** The saved flow can show model choices in loops as well as in outer stages. */
export interface PicaMobilePlanEditStage extends PicaMobileFlowStage {
  readonly nodes: readonly PicaMobilePlanEditNode[];
}

/** A loop in a saved plan carries the editable stages of one iteration. */
interface PlanEditLoop extends PicaMobileFlowLoop {
  readonly stages: readonly PicaMobilePlanEditStage[];
}

/** Run snapshots keep the original flow contract. Only saved plans add these fields. */
export interface PicaMobilePlanEditNode
  extends PicaMobileFlowNode, Partial<PicaMobilePlanAgentFields> {
  readonly loop?: PlanEditLoop;
}

/** A ticket the account may see, as the ticket choice of the plan page lists it. */
export interface PicaMobilePlanTicket {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  /** The key of its workflow phase, as `phases` and `statusKey` name it. */
  readonly statusKey: string;
  readonly statusName: string;
  readonly isDone: boolean;
}

/** A phase of the workflow of the plan's project, in board order. */
export interface PicaMobilePlanPhase {
  readonly key: string;
  readonly name: string;
  readonly isDone: boolean;
}

/**
 * One entry of a stack, in the order the stack hands them over.
 * @remarks
 * Only ticket entries are the app's to choose; value and file entries show
 * their name and stay as they are.
 */
export type PicaMobilePlanStackEntry =
  | {
      readonly id: string;
      readonly type: "task";
      readonly taskId: string;
      /** `null` when the ticket is gone or the account may not see it. */
      readonly ticket: PicaMobilePlanTicket | null;
    }
  | { readonly id: string; readonly type: "parameter"; readonly name: string }
  | { readonly id: string; readonly type: "asset"; readonly name: string };

/** A stack of the plan with the entries it holds now. */
export interface PicaMobilePlanStack {
  readonly id: string;
  readonly name: string;
  readonly entries: readonly PicaMobilePlanStackEntry[];
}

/** The newest run of the plan, whoever started it. */
export interface PicaMobilePlanLatestRun {
  /** Present only for a run the account may control: its own, or any for an administrator. */
  readonly runId?: string;
  readonly status: Exclude<PicaMobileRunStatus, "blocked">;
}

/** Why the newest run cannot be continued now, and what lifts it, as on the plan page. */
export interface PicaMobilePlanResumeBlock {
  readonly code: string;
  readonly action: AgentPlanResumeAction;
  /** The run that holds the workspace, when another run is the reason. */
  readonly holderRunId?: string;
}

/**
 * The answer to `plan_edit_get`: a plan as it is saved, also without an own run.
 * @remarks
 * `state` is the state of the newest run of the plan, whoever started it,
 * while it is running, pausing, paused or stopping, otherwise `idle`; in
 * any state but `idle` the stacks are locked. `flow` holds the steps of the
 * saved plan as a run of it would show them, without any state; a loop
 * lists the stages of one iteration and no iteration.
 */
export interface PicaMobilePlanEditPayload {
  readonly planId: string;
  readonly name: string;
  /** The `expectedRevision` of a save or start. */
  readonly revision: number;
  readonly canEdit: boolean;
  readonly canRun: boolean;
  readonly state: "idle" | "running" | "pausing" | "paused" | "stopping";
  readonly latestRun: PicaMobilePlanLatestRun | null;
  readonly canPlay: boolean;
  readonly canRestart: boolean;
  readonly canResume: boolean;
  /** Which state "Fortsetzen" continues; absent while there is nothing to continue. */
  readonly resumeKind?: AgentPlanResumeKind;
  readonly resumeBlock?: PicaMobilePlanResumeBlock;
  readonly flow: readonly PicaMobilePlanEditStage[];
  readonly stacks: readonly PicaMobilePlanStack[];
}

/** The answer to `plan_ticket_search`: one page of the matching tickets. */
export interface PicaMobilePlanTicketsPayload {
  readonly planId: string;
  /** At most {@link PICA_MOBILE_PLAN_TICKET_PAGE_SIZE}, the last changed first. */
  readonly tickets: readonly PicaMobilePlanTicket[];
  /** Every matching ticket over all pages. */
  readonly total: number;
  /** The `cursor` of the next page with the same query; `null` on the last page. */
  readonly nextCursor: string | null;
  readonly phases: readonly PicaMobilePlanPhase[];
}

/** The answer to `plan_stack_save`: the plan as it is saved now. */
export interface PicaMobilePlanStackSavedPayload {
  readonly stackId: string;
  readonly plan: PicaMobilePlanEditPayload;
}

/** The answer to `plan_start`: the run that started, or the open run of the account. */
export interface PicaMobilePlanStartedPayload {
  readonly planId: string;
  readonly runId: string;
  readonly status: Exclude<PicaMobileRunStatus, "blocked">;
  /** The revision of the plan the run executes. */
  readonly planRevision: number;
}

/**
 * What an `error` adds when it refuses a request of `plans.edit.v1`.
 * @remarks
 * `reason` names the Pages code of an `invalid_request`, such as
 * `plan_workspace_conflict` for a start or `stack_ticket_repeated` for a
 * stack. `plan` carries the plan as it is now with `conflict` and
 * `plan_locked`, unless it would not fit into the frame.
 */
export interface PicaMobilePlanEditErrorDetails extends Partial<AgentPlanLastChange> {
  readonly reason?: string;
  readonly plan?: PicaMobilePlanEditPayload;
}

/** A message of `plans.edit.v1` the server sends, without its envelope. */
export type PicaMobilePlanEditAnswer =
  | { readonly type: "plan_edit"; readonly payload: PicaMobilePlanEditPayload }
  | {
      readonly type: "plan_models";
      readonly payload: {
        readonly planId: string;
        readonly connections: readonly PicaMobilePlanModelGroup[];
      };
    }
  | {
      readonly type: "plan_node_saved";
      readonly payload: {
        readonly nodeId: string;
        readonly plan: PicaMobilePlanEditPayload;
      };
    }
  | {
      readonly type: "plan_tickets";
      readonly payload: PicaMobilePlanTicketsPayload;
    }
  | {
      readonly type: "plan_stack_saved";
      readonly payload: PicaMobilePlanStackSavedPayload;
    }
  | {
      readonly type: "plan_started";
      readonly payload: PicaMobilePlanStartedPayload;
    };
