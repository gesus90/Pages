import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentChatCommandService } from "./AgentChatCommandService";

import type { AgentChatCommandDependencies } from "./AgentChatCommandService";

import type { AgentChatModelChoice } from "@/definition/AgentChatControl";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({ parse: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

vi.mock("@/definition/AgentChatControl", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  mocks.parse.mockImplementation(
    doubleOf<(text: string) => unknown>(actual["parseAgentChatCommand"]),
  );
  return { ...actual, parseAgentChatCommand: mocks.parse };
});

const person = doubleOf<User>({ id: "p", isAgent: false });

function choice(
  model: string,
  efforts: string[] = ["low", "high"],
): AgentChatModelChoice {
  return doubleOf<AgentChatModelChoice>({
    connectionId: `c-${model}`,
    model,
    name: `Claude ${model}`,
    aliases: [],
    reasoningEfforts: efforts,
  });
}

function build(choices: AgentChatModelChoice[] = [choice("opus")]): {
  service: AgentChatCommandService;
  control: Record<string, ReturnType<typeof vi.fn>>;
} {
  const agents: Record<string, User | null> = {
    a1: doubleOf<User>({
      id: "a1",
      isAgent: true,
      username: "bot",
      displayName: "Bot",
    }),
    a2: doubleOf<User>({
      id: "a2",
      isAgent: true,
      username: "bob",
      displayName: "Bob",
    }),
    h: doubleOf<User>({ id: "h", isAgent: false }),
    gone: null,
  };
  const control = {
    overview: vi.fn(async () => ({ agentName: "Bot", choices })),
    setModel: vi.fn(async () => undefined),
    renew: vi.fn(async () => ({ agent: { displayName: "Bot" } })),
    compact: vi.fn(async () => ({ agent: { displayName: "Bot" } })),
  };
  const service = new AgentChatCommandService({
    users: { findById: vi.fn(async (id: string) => agents[id] ?? null) },
    access: { groupMembers: vi.fn(async () => ["a1", "a2", "h", "gone"]) },
    control: doubleOf<AgentChatCommandDependencies["control"]>(control),
  });
  return { service, control };
}

const direct = { kind: "direct", agentId: "a1" } as const;
const group = { kind: "group", conversationId: "g" } as const;

it("rejects text that is no command", async () => {
  await expect(build().service.run(person, direct, "hello")).rejects.toThrow(
    AgentEmployeeError,
  );
});

it("refuses commands of agents", async () => {
  const result = await build().service.run(
    { ...person, isAgent: true },
    direct,
    "/new",
  );

  expect(result).toEqual({ status: "forbidden" });
});

it("renews and compacts", async () => {
  const { service } = build();

  expect(await service.run(person, direct, "/new")).toEqual({
    status: "done",
    command: "new",
    agentName: "Bot",
  });
  expect(await service.run(person, direct, "/compact")).toMatchObject({
    command: "compact",
  });
});

it("maps a forbidden error to an outcome and rethrows others", async () => {
  const { service, control } = build();
  control.renew.mockRejectedValueOnce(new AgentEmployeeError("forbidden"));

  expect(await service.run(person, direct, "/new")).toEqual({
    status: "forbidden",
  });

  control.renew.mockRejectedValueOnce(new AgentEmployeeError("notFound"));
  await expect(service.run(person, direct, "/new")).rejects.toThrow();
  control.renew.mockRejectedValueOnce(new Error("boom"));
  await expect(service.run(person, direct, "/new")).rejects.toThrow("boom");
});

it("lists the models for a bare command, naming the mention in a group", async () => {
  const { service } = build();

  expect(await service.run(person, direct, "/model")).toMatchObject({
    status: "chooseModel",
    query: "",
    mention: null,
  });
  expect(await service.run(person, group, "/model @bot")).toMatchObject({
    status: "chooseModel",
    mention: "bot",
  });
  expect(await service.run(person, direct, "/model @x")).toMatchObject({
    mention: null,
  });
});

it("resets the model", async () => {
  const { service, control } = build();

  await service.run(person, direct, "/model RESET");

  expect(control.setModel).toHaveBeenCalledWith(person, direct, null);
});

it("sets a model with and without a level", async () => {
  const { service, control } = build();

  await service.run(person, direct, "/model opus");
  await service.run(person, direct, "/model opus hoch");

  expect(control.setModel).toHaveBeenNthCalledWith(1, person, direct, {
    connectionId: "c-opus",
    model: "opus",
    reasoningEffort: null,
  });
  expect(control.setModel).toHaveBeenNthCalledWith(
    2,
    person,
    direct,
    expect.objectContaining({ reasoningEffort: "high" }),
  );
});

it("reports unknown models and levels and ambiguous names", async () => {
  const { service } = build([choice("opus"), choice("opus-two")]);

  expect(await service.run(person, direct, "/model nothing")).toMatchObject({
    status: "unknownModel",
    query: "nothing",
  });
  expect(await service.run(person, direct, "/model opus xx")).toMatchObject({
    status: "unknownEffort",
    effort: "xx",
  });
  expect(await service.run(person, direct, "/model opu")).toMatchObject({
    status: "chooseModel",
    query: "opu",
  });
  expect(await service.run(person, direct, "/model claude")).toMatchObject({
    status: "chooseModel",
  });
});

it("asks which agent a group command means", async () => {
  const result = await build().service.run(person, group, "/new");

  expect(result).toEqual({
    status: "chooseAgent",
    command: "new",
    agents: [
      { id: "a1", name: "Bot", username: "bot" },
      { id: "a2", name: "Bob", username: "bob" },
    ],
  });
});

it("finds a group agent by username or display name", async () => {
  const { service, control } = build();

  await service.run(person, group, "/new @BOT");
  await service.run(person, group, "/new @bob");

  expect(control.renew).toHaveBeenNthCalledWith(1, person, {
    kind: "group",
    agentId: "a1",
    conversationId: "g",
  });
  expect(control.renew).toHaveBeenNthCalledWith(
    2,
    person,
    expect.objectContaining({ agentId: "a2" }),
  );
  expect(await service.run(person, group, "/new @zed")).toEqual({
    status: "unknownAgent",
    mention: "zed",
  });
});

it("treats a missing last word of a malformed command as no level", async () => {
  const { service } = build();
  mocks.parse.mockReturnValueOnce({
    command: "model",
    mention: null,
    words: ["nothing", undefined],
  });

  expect(await service.run(person, direct, "/model")).toMatchObject({
    status: "unknownModel",
  });
});
