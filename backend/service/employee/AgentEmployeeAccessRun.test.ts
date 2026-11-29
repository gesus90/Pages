import { expect, it, vi } from "vitest";

import { employeeAccessRun } from "./AgentEmployeeAccessRun";

import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { User } from "@/definition/User";
import type { AgentEmployeeSessionDependencies } from "./AgentEmployeeSessionTypes";
import type { ResolvedAgentAssignment } from "../agents/AgentAssignmentResolution";

const mocks = vi.hoisted(() => ({
  runner: vi.fn((...input: unknown[]) => `runner${String(input.length)}`),
  toolkit: vi.fn((...input: unknown[]) => `toolkit${String(input.length)}`),
}));

vi.mock("../chat/acp/EmployeeAcpRunners", () => ({
  employeeAcpRunner: mocks.runner,
}));
vi.mock("../chat/toolkit/AgentToolkit", () => ({
  createAgentToolkitJob: mocks.toolkit,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const agent = doubleOf<User>({ id: "agent" });
const job = {
  assignment: doubleOf<ResolvedAgentAssignment>({
    connection: { provider: "codex" },
  }),
  chatTools: { history: doubleOf<never>("h") },
};

function employee(access: string): StoredAgentEmployee {
  return doubleOf<StoredAgentEmployee>({
    access,
    disabledToolGroups: [],
    hasAdministratorRights: true,
  });
}

function dependenciesOf(
  parts: Record<string, unknown>,
): AgentEmployeeSessionDependencies {
  return doubleOf<AgentEmployeeSessionDependencies>(parts);
}

it("refuses the earlier workspace mode", async () => {
  await expect(
    employeeAccessRun(
      dependenciesOf({}),
      { agent, employee: employee("workspace") },
      job,
    ),
  ).rejects.toMatchObject({ code: "accessModeRequired" });
});

it("gives read mode a protected toolkit and no host files", async () => {
  const run = await employeeAccessRun(
    dependenciesOf({
      toolkitHiddenDirectories: ["/x"],
      hostFiles: { attach: vi.fn(() => "attached") },
    }),
    { agent, employee: employee("read_only") },
    job,
  );

  expect(run.toolkit?.("/dir")).toBe("toolkit1");
  expect(mocks.toolkit).toHaveBeenCalledWith(
    expect.objectContaining({ protectedDirectories: ["/x"] }),
  );
  expect(run.attachFile).toBeUndefined();
  expect(run.hasAdministratorRights).toBe(true);
});

it("gives read mode no protection without hidden directories", async () => {
  const run = await employeeAccessRun(
    dependenciesOf({}),
    { agent, employee: employee("read_only") },
    job,
  );

  run.toolkit?.("/dir");

  expect(mocks.toolkit.mock.lastCall?.[0]).not.toHaveProperty(
    "protectedDirectories",
  );
});

it("gives YOLO host servers and file attachment", async () => {
  const attach = vi.fn(() => "attached");
  const chatServers = vi.fn(async () => ["server"]);

  const run = await employeeAccessRun(
    dependenciesOf({
      accessEnvironment: { chatServers },
      hostFiles: { attach },
    }),
    { agent, employee: employee("yolo") },
    job,
  );

  expect(chatServers).toHaveBeenCalledWith("codex", "yolo");
  expect(mocks.runner.mock.lastCall?.slice(1)).toEqual(["yolo", ["server"]]);
  expect(
    run.attachFile?.("/d", doubleOf<never>("t"), doubleOf<never>("f")),
  ).toBe("attached");
});

it("gives YOLO without environment no servers", async () => {
  await employeeAccessRun(
    dependenciesOf({}),
    { agent, employee: employee("yolo") },
    job,
  );

  expect(mocks.runner.mock.lastCall?.slice(1)).toEqual(["yolo", []]);
});

it("gives YOLO without host files no attachment", async () => {
  const run = await employeeAccessRun(
    dependenciesOf({}),
    { agent, employee: employee("yolo") },
    job,
  );

  expect(run.attachFile).toBeUndefined();
});
