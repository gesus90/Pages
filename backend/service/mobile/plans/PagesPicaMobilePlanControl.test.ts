import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { PagesPicaMobilePlanControl } from "./PagesPicaMobilePlanControl";

import type { Mock } from "vitest";
import type { PicaMobilePlanRunControlPayload } from "@/definition/PicaMobilePlanControl";
import type { PicaMobilePlanControlServices } from "./PagesPicaMobilePlanControl";

function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "user", sessionToken: "token" };
const activeUser = { id: "user", isActive: true, mustChangePassword: false };

function request(
  overrides: Partial<PicaMobilePlanRunControlPayload> = {},
): PicaMobilePlanRunControlPayload {
  return stub<PicaMobilePlanRunControlPayload>({
    planId: "plan",
    runId: "run",
    action: "pause",
    expectedRevision: 4,
    ...overrides,
  });
}

function own(overrides: Record<string, unknown> = {}): unknown {
  return {
    kind: "ok",
    run: {
      run: { id: "run", status: "running" },
      canResume: true,
      revision: 4,
      ...overrides,
    },
  };
}

type WriteCommand = (
  userId: string,
  operation: string,
  command: unknown,
) => Promise<void>;

interface Setup {
  readonly control: PagesPicaMobilePlanControl;
  readonly auth: { getAuthenticatedUser: ReturnType<typeof vi.fn> };
  readonly readPlan: ReturnType<typeof vi.fn>;
  readonly plans: Record<"view" | "run" | "control", ReturnType<typeof vi.fn>>;
  readonly write: Mock<WriteCommand>;
}

function setup(): Setup {
  const auth = { getAuthenticatedUser: vi.fn(async () => activeUser) };
  const readPlan = vi.fn(async () => own());
  const plans = {
    view: vi.fn(async () => ({ canEdit: true })),
    run: vi.fn(),
    control: vi.fn(async () => ({
      runId: "run",
      canPause: true,
      canResume: true,
      canStop: true,
    })),
  };
  const write = vi.fn<WriteCommand>(async () => undefined);
  const services = stub<PicaMobilePlanControlServices>({
    authService: auth,
    agentPlanOverviewService: { readPlan },
    agentPlanService: plans,
    agentPlanCommands: { write },
  });

  return {
    control: new PagesPicaMobilePlanControl(async () => services),
    auth,
    readPlan,
    plans,
    write,
  };
}

describe("PagesPicaMobilePlanControl success", () => {
  it("ends the session for an account that no longer holds", async () => {
    const held = setup();
    held.auth.getAuthenticatedUser.mockResolvedValue(null);

    expect(await held.control.control(session, request())).toEqual({
      kind: "sessionEnded",
    });
  });

  it.each([
    ["pause", "plans.pause"],
    ["resume", "plans.resume"],
    ["stop", "plans.stop"],
  ] as const)(
    "runs the %s command and reads the run",
    async (action, operation) => {
      const held = setup();

      const outcome = await held.control.control(session, request({ action }));

      const [userId, written, command] = held.write.mock.calls[0] ?? [];
      expect([userId, written]).toEqual(["user", operation]);
      expect(command).toMatchObject({ planId: "plan", runId: "run" });
      expect(outcome).toEqual({
        kind: "controlled",
        payload: {
          planId: "plan",
          runId: "run",
          action,
          status: "running",
          canResume: true,
          revision: 4,
        },
      });
    },
  );

  it("reports revision 0 when the read has none", async () => {
    const held = setup();
    held.readPlan.mockResolvedValueOnce(own({ revision: undefined }));
    held.readPlan.mockResolvedValueOnce(own({ revision: undefined }));

    const outcome = await held.control.control(
      session,
      request({ expectedRevision: undefined }),
    );

    expect(outcome).toMatchObject({ payload: { revision: 0 } });
  });

  it("fails when the run is no longer readable after the action", async () => {
    const held = setup();
    held.readPlan.mockResolvedValueOnce(own());
    held.readPlan.mockResolvedValueOnce({ kind: "gone" });

    await expect(held.control.control(session, request())).rejects.toThrow(
      "no longer readable",
    );

    held.readPlan.mockResolvedValueOnce(own());
    held.readPlan.mockResolvedValueOnce({ kind: "ok", run: null });
    await expect(held.control.control(session, request())).rejects.toThrow(
      "no longer readable",
    );
  });
});

describe("PagesPicaMobilePlanControl checks", () => {
  it("refuses a plan that is gone", async () => {
    const held = setup();
    held.readPlan.mockResolvedValue({ kind: "gone" });

    expect(await held.control.control(session, request())).toMatchObject({
      kind: "refused",
      code: "not_found",
    });
    expect(held.write).not.toHaveBeenCalled();
  });

  it("refuses the run of another person that the account may read", async () => {
    const held = setup();
    held.readPlan.mockResolvedValue({ kind: "ok", run: null });
    held.plans.run.mockResolvedValue({ planId: "plan", userId: "other" });

    expect(await held.control.control(session, request())).toMatchObject({
      code: "forbidden",
    });
  });

  it("answers not found for an older own run, a foreign plan or a hidden run", async () => {
    const held = setup();
    held.readPlan.mockResolvedValue(own({ run: { id: "newer" } }));
    held.plans.run.mockResolvedValueOnce({ planId: "plan", userId: "user" });
    expect(await held.control.control(session, request())).toMatchObject({
      code: "not_found",
    });

    held.plans.run.mockResolvedValueOnce({ planId: "x", userId: "other" });
    expect(await held.control.control(session, request())).toMatchObject({
      code: "not_found",
    });

    held.plans.run.mockRejectedValueOnce(new AgentError("plan_access_denied"));
    expect(await held.control.control(session, request())).toMatchObject({
      code: "not_found",
    });
  });

  it("rethrows an unexpected failure while reading another run", async () => {
    const held = setup();
    held.readPlan.mockResolvedValue({ kind: "ok", run: null });
    held.plans.run.mockRejectedValue(new Error("down"));

    await expect(held.control.control(session, request())).rejects.toThrow(
      "down",
    );
  });

  it("refuses an account that may not run the plan", async () => {
    const held = setup();
    held.plans.view.mockResolvedValue({
      canEdit: true,
      rights: { canRun: false },
    });

    expect(await held.control.control(session, request())).toMatchObject({
      code: "forbidden",
      message: "The account may not run this plan.",
    });
  });

  it("answers a conflict with the current revision when there is one", async () => {
    const held = setup();

    expect(
      await held.control.control(session, request({ expectedRevision: 1 })),
    ).toMatchObject({ code: "conflict", currentRevision: 4 });

    held.readPlan.mockResolvedValue(own({ revision: undefined }));
    const outcome = await held.control.control(
      session,
      request({ expectedRevision: 1 }),
    );
    expect(outcome).toMatchObject({ code: "conflict" });
    expect(outcome).not.toHaveProperty("currentRevision");
  });

  it("refuses an action the plan page does not offer", async () => {
    const held = setup();
    held.plans.control.mockResolvedValueOnce({
      runId: "run",
      canPause: false,
    });
    const refused = await held.control.control(session, request());
    expect(refused).toMatchObject({ code: "invalid_request" });
    expect(JSON.stringify(refused)).toContain('\\"pause\\"');

    held.plans.control.mockResolvedValueOnce({
      runId: "other",
      canPause: true,
    });
    expect(await held.control.control(session, request())).toMatchObject({
      code: "invalid_request",
    });
  });
});

describe("PagesPicaMobilePlanControl refusals of the command", () => {
  it.each([
    ["FORBIDDEN", "forbidden"],
    ["NOT_FOUND", "not_found"],
    ["CONFLICT", "conflict"],
    ["INVALID_REQUEST", "invalid_request"],
  ] as const)("translates the %s refusal", async (code, expected) => {
    const held = setup();
    held.write.mockRejectedValue(new AgentOperationError(code));

    expect(await held.control.control(session, request())).toMatchObject({
      kind: "refused",
      code: expected,
    });
  });

  it("rethrows an operation error the protocol has no code for", async () => {
    const held = setup();
    held.write.mockRejectedValue(new AgentOperationError("AMBIGUOUS"));

    await expect(held.control.control(session, request())).rejects.toThrow();
  });

  it("translates a denied plan and the state refusals", async () => {
    const held = setup();
    held.write.mockRejectedValueOnce(new AgentError("plan_access_denied"));
    expect(await held.control.control(session, request())).toMatchObject({
      code: "forbidden",
    });

    held.write.mockRejectedValueOnce(new AgentError("plan_running"));
    const refused = await held.control.control(session, request());
    expect(refused).toMatchObject({ code: "invalid_request" });
    expect(JSON.stringify(refused)).toContain("plan_running");
  });

  it("rethrows other failures", async () => {
    const held = setup();
    held.write.mockRejectedValueOnce(new AgentError("plan_invalid"));
    await expect(held.control.control(session, request())).rejects.toThrow();

    held.write.mockRejectedValueOnce(new Error("down"));
    await expect(held.control.control(session, request())).rejects.toThrow(
      "down",
    );
  });
});
