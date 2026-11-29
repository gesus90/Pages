import { beforeEach, expect, it, vi } from "vitest";

import { AdministrationError } from "@/backend/error/AdministrationError";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import {
  AgentTemplateService,
  readAgentTemplateInput,
} from "./AgentTemplateService";

import type { AgentTemplateServiceDependencies } from "./AgentTemplateService";

const mocks = vi.hoisted(() => ({
  canEnter: vi.fn(),
  has: vi.fn(),
  channels: [] as string[],
  activeAccount: vi.fn(),
  isUnique: vi.fn(),
}));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public canEnter = mocks.canEnter;
    public has = mocks.has;
    public constructor(channel: string) {
      mocks.channels.push(channel);
    }
  },
}));
vi.mock("../AdministrationAccess", () => ({
  activeAccount: mocks.activeAccount,
}));
vi.mock("@/backend/database/Database", () => ({
  isUniqueViolationOn: mocks.isUnique,
}));

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof AgentEmployeeError) return error.code;
    throw error;
  }
  return "none";
}

interface Doubles {
  service: AgentTemplateService;
  templates: Record<
    | "list"
    | "find"
    | "insert"
    | "update"
    | "remove"
    | "isSeeded"
    | "claimSeeding",
    ReturnType<typeof vi.fn>
  >;
  findByUserId: ReturnType<typeof vi.fn>;
  defaults: ReturnType<typeof vi.fn>;
}

function setup(): Doubles {
  const templates = {
    list: vi.fn().mockResolvedValue([{ id: "t" }]),
    find: vi.fn().mockResolvedValue({ id: "t" }),
    insert: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(true),
    isSeeded: vi.fn().mockResolvedValue(true),
    claimSeeding: vi.fn().mockResolvedValue(true),
  };
  const store = {
    templates: () => templates,
    transaction: async (work: (inner: unknown) => Promise<void>) => work(store),
  };
  const findByUserId = vi.fn().mockResolvedValue({ language: "en" });
  const defaults = vi.fn((template: string) => ({
    name: template,
    description: "d",
    content: "c",
  }));
  const dependencies = {
    store,
    authorization: { snapshot: async () => ({}) },
    languages: { findByUserId },
    defaults,
  } as unknown as AgentTemplateServiceDependencies;
  return {
    service: new AgentTemplateService(dependencies),
    templates,
    findByUserId,
    defaults,
  };
}

beforeEach(() => {
  mocks.canEnter.mockReset().mockReturnValue(true);
  mocks.has.mockReset().mockReturnValue(true);
  mocks.channels.length = 0;
  mocks.activeAccount.mockReset().mockReturnValue({ id: "actor" });
  mocks.isUnique.mockReset().mockReturnValue(false);
});

it("reads and trims the template fields", () => {
  expect(
    readAgentTemplateInput({
      name: " N ",
      description: " D ",
      content: "a\r\nb",
    }),
  ).toEqual({
    name: "N",
    description: "D",
    content: "a\nb",
  });
  expect(readAgentTemplateInput({ name: "N" })).toEqual({
    name: "N",
    description: "",
    content: "",
  });
});

it("rejects invalid template fields", () => {
  const invalid = [
    null,
    "text",
    {},
    { name: "  " },
    { name: 5 },
    { name: "a\u0000b" },
    { name: "n".repeat(81) },
    { name: "n", description: "d".repeat(201) },
    { name: "n", content: "c".repeat(12_001) },
  ];
  for (const input of invalid)
    expect(() => readAgentTemplateInput(input)).toThrow(AgentEmployeeError);
});

it("lists the templates and seeds the defaults once", async () => {
  const doubles = setup();
  doubles.templates.isSeeded.mockResolvedValue(false);

  const result = await doubles.service.list("actor");

  expect(result).toEqual({ templates: [{ id: "t" }], canManage: true });
  expect(doubles.templates.insert).toHaveBeenCalledTimes(3);
  expect(doubles.defaults).toHaveBeenCalledWith("coder", "en");
  expect(doubles.templates.insert).toHaveBeenCalledWith(
    expect.objectContaining({ isDefault: true, name: "coder" }),
  );
});

it("does not seed twice", async () => {
  const doubles = setup();

  await doubles.service.list("actor");

  expect(doubles.findByUserId).not.toHaveBeenCalled();
});

it("seeds in German without settings and skips a lost claim", async () => {
  const doubles = setup();
  doubles.templates.isSeeded.mockResolvedValue(false);
  doubles.findByUserId.mockResolvedValue(null);
  await doubles.service.list("actor");
  expect(doubles.defaults).toHaveBeenCalledWith("coder", "de");

  const lost = setup();
  lost.templates.isSeeded.mockResolvedValue(false);
  lost.templates.claimSeeding.mockResolvedValue(false);
  await lost.service.list("actor");
  expect(lost.templates.insert).not.toHaveBeenCalled();
});

it("refuses to list for those outside the administration", async () => {
  mocks.canEnter.mockReturnValue(false);

  expect(await codeOf(setup().service.list("actor"))).toBe("forbidden");
});

it("finds a template by a valid identifier only", async () => {
  const doubles = setup();

  expect(await doubles.service.find("bad id")).toBeNull();
  expect(await doubles.service.find("good-id")).toEqual({ id: "t" });
});

it("creates a template", async () => {
  const doubles = setup();

  const id = await doubles.service.create("actor", { name: "N" });

  expect(id).toMatch(/^[0-9a-f-]{36}$/u);
  expect(doubles.templates.insert).toHaveBeenCalledWith(
    expect.objectContaining({ id, isDefault: false, name: "N" }),
  );
});

it("maps a taken name and passes other errors on", async () => {
  const doubles = setup();
  doubles.templates.insert.mockRejectedValue(new Error("taken"));
  mocks.isUnique.mockReturnValue(true);
  expect(await codeOf(doubles.service.create("actor", { name: "N" }))).toBe(
    "templateNameTaken",
  );

  mocks.isUnique.mockReturnValue(false);
  await expect(doubles.service.create("actor", { name: "N" })).rejects.toThrow(
    "taken",
  );
});

it("requires the management right", async () => {
  mocks.has.mockReturnValue(false);

  expect(await codeOf(setup().service.create("actor", { name: "N" }))).toBe(
    "forbidden",
  );
});

it("maps inactive accounts to forbidden and passes other errors on", async () => {
  mocks.activeAccount.mockImplementation(() => {
    throw new AdministrationError("notFound");
  });
  expect(await codeOf(setup().service.remove("actor", "t"))).toBe("forbidden");

  mocks.activeAccount.mockImplementation(() => {
    throw new TypeError("odd");
  });
  await expect(setup().service.remove("actor", "t")).rejects.toThrow(TypeError);
});

it("updates a template", async () => {
  const doubles = setup();

  await doubles.service.update("actor", "t-1", { name: "N" });

  expect(doubles.templates.update).toHaveBeenCalledWith("t-1", {
    name: "N",
    description: "",
    content: "",
  });
  doubles.templates.update.mockResolvedValue(false);
  expect(
    await codeOf(doubles.service.update("actor", "t-1", { name: "N" })),
  ).toBe("notFound");
  expect(await codeOf(doubles.service.update("actor", 5, { name: "N" }))).toBe(
    "invalidInput",
  );
  expect(
    await codeOf(doubles.service.update("actor", "bad id", { name: "N" })),
  ).toBe("invalidInput");
});

it("removes a template", async () => {
  const doubles = setup();

  await doubles.service.remove("actor", "t-1");
  doubles.templates.remove.mockResolvedValue(false);

  expect(doubles.templates.remove).toHaveBeenCalledWith("t-1");
  expect(await codeOf(doubles.service.remove("actor", "t-1"))).toBe("notFound");
});

it("builds a service for another channel", () => {
  const service = setup().service.forChannel("mcp");

  expect(service).toBeInstanceOf(AgentTemplateService);
  expect(mocks.channels).toEqual(["ui", "mcp"]);
});
