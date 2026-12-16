import { randomUUID } from "node:crypto";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { translatePlanError } from "@/backend/service/agents/AgentPlanOperationErrors";
import { savedPlanStructure } from "@/backend/service/agents/AgentPlanPreparation";
import { editablePlanInput } from "@/backend/service/agents/AgentPlanWriteOperations";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";
import { planStacks } from "@/definition/AgentPlanStack";
import { canRunPlan } from "@/definition/AgentPlanTeam";
import { PICA_MOBILE_PLAN_TICKET_PAGE_SIZE } from "@/definition/PicaMobilePlanEdit";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { toPicaMobileRunStatus } from "../PicaMobileRunMapping";
import { readCurrentSessionUser } from "../PicaMobileSessionUser";
import { toSavedPlanFlow } from "./PicaMobilePlanFlow";
import { truncatePlanText } from "./PicaMobilePlanRows";

import type { AuthService } from "@/backend/auth/AuthService";
import type { AgentPlanCommandOperations } from "@/backend/service/agents/AgentPlanCommandOperations";
import type { AgentPlanService } from "@/backend/service/agents/AgentPlanService";
import type { AgentDefinitionChoice } from "@/definition/AgentAvailability";
import type {
  AgentPlanSources,
  AgentPlanStep,
  AgentPlanTask,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type {
  AgentPlanCommandResult,
  AgentPlanTemplateCommandResult,
} from "@/definition/AgentPlanOperations";
import type {
  AgentPlanStack,
  AgentPlanStackEntry,
} from "@/definition/AgentPlanStack";
import type {
  PicaMobilePlanEditAnswer,
  PicaMobilePlanEditErrorDetails,
  PicaMobilePlanEditPayload,
  PicaMobilePlanEditRequest,
  PicaMobilePlanStackEntry,
  PicaMobilePlanStartedPayload,
  PicaMobilePlanTicket,
} from "@/definition/PicaMobilePlanEdit";
import type { PicaMobileErrorCode } from "@/definition/PicaMobileProtocol";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";
import type {
  PicaMobilePlanEditOutcome,
  PicaMobilePlanEditor,
} from "./PicaMobilePlansProvider";

/** The Pages services the plan editing goes through; the plan page uses the same ones. */
export interface PicaMobilePlanEditServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly agentPlanService: Pick<
    AgentPlanService,
    "view" | "control" | "sources" | "save"
  >;
  readonly agentPlanCommands: Pick<
    AgentPlanCommandOperations,
    "write" | "isRecorded"
  >;
}

type ServicesResolver = () => Promise<PicaMobilePlanEditServices>;

type Refusal = Extract<PicaMobilePlanEditOutcome, { kind: "refused" }>;

type RequestPayload<Type extends PicaMobilePlanEditRequest["type"]> = Extract<
  PicaMobilePlanEditRequest,
  { readonly type: Type }
>["payload"];

type StackEntryRequest = RequestPayload<"plan_stack_save">["entries"][number];

/** The account a request is answered for, with the services it goes through. */
interface EditContext {
  readonly services: PicaMobilePlanEditServices;
  readonly userId: string;
}

/** What the plan page offers besides the plan: agents, tickets and phases. */
type PlanChoices = Pick<AgentPlanSources, "agents" | "tasks" | "phases">;

/**
 * Why the requested entries cannot become the stack; `reason` names it.
 * @remarks
 * An entry the stack does not hold, an entry or a ticket named twice, a new
 * ticket the account may not see and a value or file entry left out.
 */
type StackEntryProblem =
  | "stack_entry_unknown"
  | "stack_entry_repeated"
  | "stack_ticket_repeated"
  | "stack_ticket_unavailable"
  | "stack_entry_missing";

/** The entries of a stack by identifier and the first entry of each ticket. */
interface StackLookup {
  readonly byId: ReadonlyMap<string, AgentPlanStackEntry>;
  readonly byTicket: ReadonlyMap<string, AgentPlanStackEntry>;
  /** The tickets the account may choose for the plan. */
  readonly visible: ReadonlySet<string>;
}

const NO_CHOICES: PlanChoices = { agents: [], tasks: [], phases: [] };

/** Keys like `DEMO-12` sort by their number. */
const KEY_ORDER = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

/** The refusals of the shared command service, in the codes of the protocol. */
const OPERATION_REFUSALS: Readonly<
  Partial<Record<AgentOperationError["code"], PicaMobileErrorCode>>
> = {
  FORBIDDEN: PICA_MOBILE_ERROR_CODE.FORBIDDEN,
  NOT_FOUND: PICA_MOBILE_ERROR_CODE.NOT_FOUND,
  CONFLICT: PICA_MOBILE_ERROR_CODE.CONFLICT,
  INVALID_REQUEST: PICA_MOBILE_ERROR_CODE.INVALID_REQUEST,
};

const CONFLICT = {
  code: PICA_MOBILE_ERROR_CODE.CONFLICT,
  message: "The plan changed since the named revision; read it again.",
} as const;

const LOCKED = {
  code: PICA_MOBILE_ERROR_CODE.PLAN_LOCKED,
  message: "A run of the plan is running or paused; its stacks are locked.",
} as const;

function refuse(
  code: PicaMobileErrorCode,
  message: string,
  details?: PicaMobilePlanEditErrorDetails,
): Refusal {
  return {
    kind: "refused",
    code,
    message,
    ...(details === undefined ? {} : { details }),
  };
}

function answered(answer: PicaMobilePlanEditAnswer): PicaMobilePlanEditOutcome {
  return { kind: "answered", answer };
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;

  return left < right ? -1 : 1;
}

/** The reason an agent API refusal names, when it names one. */
function operationReason(error: AgentOperationError): string | undefined {
  const { details } = error;

  return details !== undefined &&
    "reason" in details &&
    typeof details.reason === "string"
    ? details.reason
    : undefined;
}

/**
 * Translates a refusal of the plan services; `null` for a failure of Pages itself.
 * @remarks
 * An `invalid_request` names the code Pages records for the refusal, such as
 * the error of a start rejection; a repeated start answers with the reason
 * the stored operation keeps.
 */
function translateEditError(error: unknown): Refusal | null {
  const translated = translatePlanError(error);

  if (!(translated instanceof AgentOperationError)) return null;

  const code = OPERATION_REFUSALS[translated.code];

  if (code === undefined) return null;

  if (code !== PICA_MOBILE_ERROR_CODE.INVALID_REQUEST) {
    return refuse(
      code,
      "The plan does not exist or the account may not do this.",
    );
  }

  const reason =
    error instanceof AgentError ? error.code : operationReason(translated);

  return reason === undefined
    ? refuse(code, "The plan service refused the request.")
    : refuse(code, `The plan service refused the request (${reason}).`, {
        reason,
      });
}

function toTicket(task: AgentPlanTask): PicaMobilePlanTicket {
  return {
    id: task.id,
    key: task.key,
    title: truncatePlanText(task.title),
    statusKey: task.statusKey,
    statusName: task.statusName,
    isDone: task.isDone,
  };
}

function toStackEntry(
  entry: AgentPlanStackEntry,
  tasks: ReadonlyMap<string, AgentPlanTask>,
): PicaMobilePlanStackEntry {
  if (entry.type === "task") {
    const task = tasks.get(entry.taskId);

    return {
      id: entry.id,
      type: "task",
      taskId: entry.taskId,
      ticket: task === undefined ? null : toTicket(task),
    };
  }

  if (entry.type === "parameter") {
    return {
      id: entry.id,
      type: "parameter",
      name: truncatePlanText(entry.name),
    };
  }

  return {
    id: entry.id,
    type: "asset",
    name: truncatePlanText(entry.file.fileName),
  };
}

/** The name an agent node shows on the plan page: its pinned name, else its agent's. */
function agentName(
  step: AgentPlanStep,
  agents: readonly AgentDefinitionChoice[],
): string | null {
  return (
    step.configuration?.name ??
    agents.find((agent) => agent.id === step.agentId)?.name ??
    null
  );
}

/** State, newest run and the continuation of the plan page's control. */
function controlFields(
  control: AgentPlanControl,
): Omit<
  PicaMobilePlanEditPayload,
  "planId" | "name" | "revision" | "canEdit" | "canRun" | "flow" | "stacks"
> {
  const { status, resumeBlock } = control;

  return {
    state: isActivePlanRun(status) ? status : "idle",
    latestRun:
      status === "idle"
        ? null
        : {
            ...(control.runId === null ? {} : { runId: control.runId }),
            status: toPicaMobileRunStatus(status),
          },
    canPlay: control.canPlay,
    canRestart: control.canRestart === true,
    canResume: control.canResume,
    ...(control.resumeKind === undefined
      ? {}
      : { resumeKind: control.resumeKind }),
    ...(resumeBlock === undefined
      ? {}
      : {
          resumeBlock: {
            code: resumeBlock.code,
            action: resumeBlock.action,
            ...(resumeBlock.holderRunId === undefined
              ? {}
              : { holderRunId: resumeBlock.holderRunId }),
          },
        }),
  };
}

function toPlanEdit(
  plan: AgentPlanView,
  control: AgentPlanControl,
  choices: PlanChoices,
): PicaMobilePlanEditPayload {
  const tasks = new Map(choices.tasks.map((task) => [task.id, task]));
  const structure = savedPlanStructure(plan, (step) =>
    agentName(step, choices.agents),
  );

  return {
    planId: plan.id,
    name: truncatePlanText(plan.name),
    revision: plan.revision,
    canEdit: plan.canEdit,
    canRun: canRunPlan(plan),
    ...controlFields(control),
    flow: toSavedPlanFlow(structure),
    stacks: planStacks(plan).map((stack) => ({
      id: stack.id,
      name: truncatePlanText(stack.name),
      entries: stack.entries.map((entry) => toStackEntry(entry, tasks)),
    })),
  };
}

/** The choices of the plan page; none while the account may not use the plan's workspace. */
async function readChoices(
  context: EditContext,
  plan: AgentPlanView,
): Promise<PlanChoices> {
  try {
    return await context.services.agentPlanService.sources(
      context.userId,
      plan.workspaceId,
    );
  } catch (error: unknown) {
    // The plan stays readable; its tickets and agents then show no names.
    if (error instanceof AgentError) return NO_CHOICES;
    throw error;
  }
}

async function readPlanEdit(
  context: EditContext,
  planId: string,
): Promise<PicaMobilePlanEditPayload> {
  const { services, userId } = context;
  const plan = await services.agentPlanService.view(userId, planId);
  const [control, choices] = await Promise.all([
    services.agentPlanService.control(userId, plan.id),
    readChoices(context, plan),
  ]);

  return toPlanEdit(plan, control, choices);
}

/** A refusal that carries the plan as it is now, so the app decides again. */
async function refuseWithPlan(
  context: EditContext,
  planId: string,
  refusal: typeof CONFLICT | typeof LOCKED,
): Promise<Refusal> {
  const plan = await readPlanEdit(context, planId);

  return {
    ...refuse(refusal.code, refusal.message, { plan }),
    ...(refusal.code === PICA_MOBILE_ERROR_CODE.CONFLICT
      ? { currentRevision: plan.revision }
      : {}),
  };
}

/** The tickets that match the search, the last changed first, as the ticket choice orders them. */
function findTickets(
  tasks: readonly AgentPlanTask[],
  request: RequestPayload<"plan_ticket_search">,
): AgentPlanTask[] {
  const terms = (request.query ?? "")
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/u)
    .filter(Boolean);

  return tasks
    .filter(
      (task) =>
        (request.statusKey === undefined ||
          task.statusKey === request.statusKey) &&
        terms.every((term) =>
          `${task.key} ${task.title}`.toLocaleLowerCase().includes(term),
        ),
    )
    .sort(
      (left, right) =>
        compareText(right.updatedAt, left.updatedAt) ||
        KEY_ORDER.compare(left.key, right.key) ||
        compareText(left.id, right.id),
    );
}

async function searchTickets(
  context: EditContext,
  request: RequestPayload<"plan_ticket_search">,
): Promise<PicaMobilePlanEditOutcome> {
  const { services, userId } = context;
  const plan = await services.agentPlanService.view(userId, request.planId);
  const choices = await readChoices(context, plan);

  if (choices === NO_CHOICES) {
    return refuse(
      PICA_MOBILE_ERROR_CODE.FORBIDDEN,
      "The account may not choose tickets in the workspace of this plan.",
    );
  }

  const matches = findTickets(choices.tasks, request);
  const offset = Number(request.cursor ?? "0");
  const end = offset + PICA_MOBILE_PLAN_TICKET_PAGE_SIZE;

  return answered({
    type: "plan_tickets",
    payload: {
      planId: plan.id,
      tickets: matches.slice(offset, end).map(toTicket),
      total: matches.length,
      nextCursor: end < matches.length ? String(end) : null,
      phases: (choices.phases ?? []).map((phase) => ({
        key: phase.key,
        name: phase.name,
        isDone: phase.isDone,
      })),
    },
  });
}

function stackLookup(
  stack: AgentPlanStack,
  visible: ReadonlySet<string>,
): StackLookup {
  const byTicket = new Map<string, AgentPlanStackEntry>();

  for (const entry of stack.entries) {
    if (entry.type === "task" && !byTicket.has(entry.taskId)) {
      byTicket.set(entry.taskId, entry);
    }
  }

  return {
    byId: new Map(stack.entries.map((entry) => [entry.id, entry])),
    byTicket,
    visible,
  };
}

/** The stack entry one requested entry stands for, or why there is none. */
function resolveEntry(
  requested: StackEntryRequest,
  lookup: StackLookup,
): AgentPlanStackEntry | StackEntryProblem {
  if ("entryId" in requested) {
    return lookup.byId.get(requested.entryId) ?? "stack_entry_unknown";
  }

  const kept = lookup.byTicket.get(requested.taskId);

  if (kept !== undefined) return kept;

  return lookup.visible.has(requested.taskId)
    ? { id: randomUUID(), type: "task", taskId: requested.taskId }
    : "stack_ticket_unavailable";
}

/**
 * The entries the stack holds after the save, in the requested order.
 * @remarks
 * A ticket the stack holds keeps its entry; a new ticket must be one the
 * account may choose. Every value and file entry must be named, so the app
 * never drops what it did not add; each entry and each ticket at most once.
 */
function resolveStackEntries(
  stack: AgentPlanStack,
  requested: readonly StackEntryRequest[],
  visible: ReadonlySet<string>,
): readonly AgentPlanStackEntry[] | StackEntryProblem {
  const lookup = stackLookup(stack, visible);
  const entries: AgentPlanStackEntry[] = [];
  const ids = new Set<string>();
  const tickets = new Set<string>();

  for (const item of requested) {
    const entry = resolveEntry(item, lookup);

    if (typeof entry === "string") return entry;
    if (entry.type === "task" && tickets.has(entry.taskId)) {
      return "stack_ticket_repeated";
    }
    if (ids.has(entry.id)) return "stack_entry_repeated";
    if (entry.type === "task") tickets.add(entry.taskId);
    ids.add(entry.id);
    entries.push(entry);
  }

  const isComplete = stack.entries.every(
    (entry) => entry.type === "task" || ids.has(entry.id),
  );

  return isComplete ? entries : "stack_entry_missing";
}

/**
 * Saves the plan with the stack's new entries, as the plan page saves an edit.
 * @returns `null` once saved, or the refusal of a save that lost to a change
 * or to a run that started in between.
 */
async function writeStack(
  context: EditContext,
  plan: AgentPlanView,
  stack: AgentPlanStack,
): Promise<Refusal | null> {
  const proposed = editablePlanInput(plan);

  try {
    await context.services.agentPlanService.save(context.userId, plan.id, {
      ...proposed,
      nodes: proposed.nodes.map((node) =>
        node.id === stack.id ? stack : node,
      ),
    });

    return null;
  } catch (error: unknown) {
    if (!(error instanceof AgentError)) throw error;
    if (error.code === "plan_conflict") {
      return refuseWithPlan(context, plan.id, CONFLICT);
    }
    if (error.code === "plan_pause_required") {
      return refuseWithPlan(context, plan.id, LOCKED);
    }
    throw error;
  }
}

/**
 * Checks a stack save in the order right, revision, lock, stack and entries,
 * then saves it.
 */
async function saveStack(
  context: EditContext,
  request: RequestPayload<"plan_stack_save">,
): Promise<PicaMobilePlanEditOutcome> {
  const { services, userId } = context;
  const plan = await services.agentPlanService.view(userId, request.planId);

  if (!plan.canEdit) {
    return refuse(
      PICA_MOBILE_ERROR_CODE.FORBIDDEN,
      "The account may not change this plan.",
    );
  }

  if (plan.revision !== request.expectedRevision) {
    return refuseWithPlan(context, plan.id, CONFLICT);
  }

  const control = await services.agentPlanService.control(userId, plan.id);

  if (isActivePlanRun(control.status)) {
    return refuseWithPlan(context, plan.id, LOCKED);
  }

  const stack = planStacks(plan).find((node) => node.id === request.stackId);

  if (stack === undefined) {
    return refuse(
      PICA_MOBILE_ERROR_CODE.NOT_FOUND,
      "The plan has no such stack.",
    );
  }

  const choices = await readChoices(context, plan);
  const entries = resolveStackEntries(
    stack,
    request.entries,
    new Set(choices.tasks.map((task) => task.id)),
  );

  if (typeof entries === "string") {
    return refuse(
      PICA_MOBILE_ERROR_CODE.INVALID_REQUEST,
      `The stack cannot hold these entries (${entries}).`,
      { reason: entries },
    );
  }

  // An unchanged stack is no new revision, as an unchanged edit on the plan page.
  if (JSON.stringify(entries) !== JSON.stringify(stack.entries)) {
    const refusal = await writeStack(context, plan, { ...stack, entries });

    if (refusal !== null) return refusal;
  }

  return answered({
    type: "plan_stack_saved",
    payload: { stackId: stack.id, plan: await readPlanEdit(context, plan.id) },
  });
}

function toStarted(
  planId: string,
  result: AgentPlanCommandResult | AgentPlanTemplateCommandResult,
): PicaMobilePlanStartedPayload {
  const runId = "runId" in result ? result.runId : undefined;
  const status = "status" in result ? result.status : undefined;

  if (
    !("revision" in result) ||
    runId === undefined ||
    status === undefined ||
    status === "idle" ||
    status === "deleted"
  ) {
    throw new Error("The start of the plan answered without its run.");
  }

  return {
    planId,
    runId,
    status: toPicaMobileRunStatus(status),
    planRevision: result.planRevision ?? result.revision,
  };
}

/**
 * Starts the plan with the command of the plan page's Play.
 * @remarks
 * The command service keeps the operation, so a repetition with the same
 * `operationId` returns the run it started, and a start while an own run is
 * open returns that run. An `operationId` that named another request is
 * refused with `invalid_request` and `operation_id_reused`.
 */
async function startPlan(
  context: EditContext,
  request: RequestPayload<"plan_start">,
): Promise<PicaMobilePlanEditOutcome> {
  const { services, userId } = context;
  const plan = await services.agentPlanService.view(userId, request.planId);

  if (!canRunPlan(plan)) {
    return refuse(
      PICA_MOBILE_ERROR_CODE.FORBIDDEN,
      "The account may not run this plan.",
    );
  }

  // A repetition answers its first outcome, also after the plan changed.
  if (
    plan.revision !== request.expectedRevision &&
    !(await services.agentPlanCommands.isRecorded(userId, request.operationId))
  ) {
    return refuseWithPlan(context, plan.id, CONFLICT);
  }

  try {
    const result = await services.agentPlanCommands.write(
      userId,
      "plans.play",
      {
        operationId: request.operationId,
        planId: plan.id,
      },
    );

    return answered({
      type: "plan_started",
      payload: toStarted(plan.id, result),
    });
  } catch (error: unknown) {
    // Play skips the revision, so only a reused operation conflicts here.
    if (error instanceof AgentOperationError && error.code === "CONFLICT") {
      return refuse(
        PICA_MOBILE_ERROR_CODE.INVALID_REQUEST,
        "The operationId already named another request.",
        { reason: "operation_id_reused" },
      );
    }
    throw error;
  }
}

async function answerRequest(
  context: EditContext,
  request: PicaMobilePlanEditRequest,
): Promise<PicaMobilePlanEditOutcome> {
  switch (request.type) {
    case "plan_edit_get":
      return answered({
        type: "plan_edit",
        payload: await readPlanEdit(context, request.payload.planId),
      });
    case "plan_ticket_search":
      return searchTickets(context, request.payload);
    case "plan_stack_save":
      return saveStack(context, request.payload);
    case "plan_start":
      return startPlan(context, request.payload);
  }
}

/**
 * Reads plans, chooses the tickets of their stacks and starts them for Pica
 * Mobile (`plans.edit.v1`).
 * @remarks
 * Every request starts from the account the session belongs to right now and
 * goes through the services of the plan page: the same visibility, the same
 * rights to change (`canEdit`) and to run (`canRun`) a plan, the same save
 * with its revision check and the same Play command. A plan the account may
 * not read is `not_found`. A stack is saved only while no run of the plan is
 * running, pausing, paused or stopping, stricter than the plan page, which
 * lets a paused plan change. Changing the structure of a plan and
 * controlling runs are no part of it.
 */
export class PagesPicaMobilePlanEdit implements PicaMobilePlanEditor {
  private readonly resolveServices: ServicesResolver;

  /**
   * Creates the plan editing.
   * @param resolveServices - Resolves the Pages services when a request
   * needs them, so the listener works before the database does.
   */
  public constructor(resolveServices: ServicesResolver) {
    this.resolveServices = resolveServices;
  }

  /**
   * Answers one request of `plans.edit.v1` for the account behind the session.
   * @param session - The account and session of the connection.
   * @param request - The checked request.
   * @returns The answer, the refusal, or the ended session.
   */
  public async answer(
    session: PicaMobileSessionIdentity,
    request: PicaMobilePlanEditRequest,
  ): Promise<PicaMobilePlanEditOutcome> {
    const services = await this.resolveServices();
    const user = await readCurrentSessionUser(services.authService, session);

    if (user === null) {
      return { kind: "sessionEnded" };
    }

    try {
      return await answerRequest({ services, userId: user.id }, request);
    } catch (error: unknown) {
      const refusal = translateEditError(error);

      if (refusal === null) throw error;

      return refusal;
    }
  }
}
