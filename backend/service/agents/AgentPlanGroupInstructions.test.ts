import { beforeEach, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  JOURNAL_ONLY,
  offerGroupInstructions,
  offerTurnInput,
} from "./AgentPlanGroupInstructions";

import type {
  AgentPlanSessionInput,
  PlanSession,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { GroupInstructionOffer } from "./AgentPlanGroupInstructions";
import type { PlanInstructionControl } from "./AgentPlanInstructionControl";
import type {
  AgentSessionLiveTurn,
  AgentSessionService,
} from "./sessions/AgentSessionService";

function isRecord(value: unknown): value is AgentPlanSessionRecord {
  return typeof value === "object" && value !== null;
}

function isInput(value: unknown): value is AgentPlanSessionInput {
  return typeof value === "object" && value !== null;
}

function isTurn(value: unknown): value is PlanSessionTurn {
  return typeof value === "object" && value !== null;
}

function recordOf(value: unknown): AgentPlanSessionRecord {
  if (!isRecord(value)) throw new Error("fixture");
  return value;
}

function inputOf(value: unknown): AgentPlanSessionInput {
  if (!isInput(value)) throw new Error("fixture");
  return value;
}

function turnOf(value: unknown): PlanSessionTurn {
  if (!isTurn(value)) throw new Error("fixture");
  return value;
}

const offerSpy = vi.fn<AgentSessionService["offer"]>(() => () => undefined);
const listen = vi.fn<AgentSessionService["listen"]>();
const settle = vi.fn<AgentSessionService["settle"]>(async () => {});
const instructGroup = vi.fn<(request: unknown) => Promise<PlanSessionTurn>>();
const sessions = { offer: offerSpy, listen, settle };
const groups = {
  instruct: async (request: Parameters<typeof instructGroup>[0]) =>
    instructGroup(request),
};

const finished = turnOf({ failure: null, errorCode: null });

async function startTurn(request: unknown): Promise<PlanSessionTurn> {
  const prepared = inputOf(
    typeof request === "object" && request !== null && "input" in request
      ? request.input
      : null,
  );
  await prepared.beforeStart?.();
  return finished;
}

function liveTurn(): AgentSessionLiveTurn {
  const offered = offerSpy.mock.calls[0]?.[1];
  if (!offered) throw new Error("nothing offered");
  return offered;
}

function offerOf(
  overrides: Partial<GroupInstructionOffer> & {
    readonly control?: GroupInstructionOffer["node"]["control"];
  } = {},
): GroupInstructionOffer {
  const { control, ...rest } = overrides;
  return {
    sessions,
    groups,
    node: {
      run: { id: "run", planId: "plan", userId: "user" },
      step: { step: { id: "step" } },
      record: recordOf({ attemptId: "attempt", instanceId: "instance" }),
      control: control ?? { signal: new AbortController().signal },
    },
    key: "run/group",
    input: inputOf({ prompt: "member", instanceId: "instance" }),
    ...rest,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  instructGroup.mockImplementation(startTurn);
});

it("does not observe the node of a finished instruction turn", () => {
  expect(
    JOURNAL_ONLY.started({
      mode: "one_shot",
      processId: null,
      startedAt: "",
      arguments: [],
      unattended: "",
    }),
  ).toBeUndefined();
  expect(JOURNAL_ONLY.identified("session")).toBeUndefined();
});

it("offers nothing for a node without an attempt", () => {
  const base = offerOf();
  offerGroupInstructions({ ...base, node: { ...base.node, record: null } });
  offerGroupInstructions({
    ...base,
    node: { ...base.node, record: recordOf({ instanceId: "instance" }) },
  });
  expect(offerSpy).not.toHaveBeenCalled();
});

it("runs an instruction as its own turn of the group and settles the node", async () => {
  offerGroupInstructions(offerOf());
  expect(offerSpy.mock.calls[0]?.[0]).toEqual({
    attemptId: "attempt",
    instanceId: "instance",
  });
  await liveTurn().instruct("do more");
  const request = instructGroup.mock.calls[0]?.[0];
  expect(request).toMatchObject({
    key: "run/group",
    input: {
      prompt: "do more",
      journal: undefined,
      resourceContext: undefined,
    },
    observer: JOURNAL_ONLY,
  });
  expect(settle).toHaveBeenCalledWith(expect.anything(), finished);
});

it("records the journal, marks the resources local and claims the start", async () => {
  listen.mockReturnValue(undefined);
  const beforeStart = vi.fn(async () => {});
  const runInstruction = vi.fn(
    async (
      work: (control: PlanInstructionControl) => Promise<PlanSessionTurn>,
    ) => work({ signal: new AbortController().signal, claimStart: claim }),
  );
  const claim = vi.fn();
  const input = async (): Promise<AgentPlanSessionInput> =>
    inputOf({
      prompt: "member",
      instanceId: "instance",
      journal: {},
      resourceContext: { stepId: "step" },
      beforeStart,
    });
  offerGroupInstructions(
    offerOf({
      input,
      control: { signal: new AbortController().signal, runInstruction },
    }),
  );
  await liveTurn().instruct("again");
  expect(listen).toHaveBeenCalledWith(expect.anything(), "instance");
  expect(beforeStart).toHaveBeenCalledTimes(1);
  expect(claim).toHaveBeenCalledTimes(1);
  expect(instructGroup.mock.calls[0]?.[0]).toMatchObject({
    input: { resourceContext: { stepId: "step", isLocalInstruction: true } },
  });
});

it("refuses an instruction once the node was aborted", async () => {
  const controller = new AbortController();
  offerGroupInstructions(offerOf({ control: { signal: controller.signal } }));
  controller.abort();
  await expect(liveTurn().instruct("late")).rejects.toThrow(AgentError);
  expect(instructGroup).not.toHaveBeenCalled();
});

function sessionOf(
  steer: PlanSession["steer"],
  interrupt: PlanSession["interrupt"],
): Pick<PlanSession, "steer" | "interrupt"> {
  return { steer, interrupt };
}

it("offers nothing for input without a record, an attempt or steering", () => {
  const steerable = sessionOf(async () => "injected", undefined);
  offerTurnInput(sessions, { record: null }, steerable);
  offerTurnInput(
    sessions,
    { record: recordOf({ instanceId: "instance" }) },
    steerable,
  );
  offerTurnInput(
    sessions,
    { record: recordOf({ attemptId: "attempt", instanceId: "instance" }) },
    sessionOf(undefined, undefined),
  );
  expect(offerSpy).not.toHaveBeenCalled();
});

it("lets the executor steer and interrupt the running turn", async () => {
  const steer = vi
    .fn<NonNullable<PlanSession["steer"]>>()
    .mockResolvedValueOnce("injected")
    .mockResolvedValueOnce("startedNewTurn")
    .mockResolvedValueOnce("failed");
  const interrupt = vi.fn(async () => true);
  offerTurnInput(
    sessions,
    { record: recordOf({ attemptId: "attempt", instanceId: "instance" }) },
    sessionOf(steer, interrupt),
  );
  const live = liveTurn();
  await expect(live.instruct("x")).rejects.toThrow(AgentError);
  expect(await live.steer?.("a")).toBe(true);
  expect(await live.steer?.("b")).toBe(true);
  expect(await live.steer?.("c")).toBe(false);
  expect(await live.cancelTurn?.()).toBe(true);
});

it("offers no cancellation when the session cannot be interrupted", () => {
  offerTurnInput(
    sessions,
    { record: recordOf({ attemptId: "attempt", instanceId: "instance" }) },
    sessionOf(async () => "injected", undefined),
  );
  expect(liveTurn().cancelTurn).toBeUndefined();
});
