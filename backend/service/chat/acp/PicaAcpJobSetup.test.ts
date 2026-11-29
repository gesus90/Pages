import { expect, it, vi } from "vitest";

import {
  employeeJobDependencies,
  employeeToolDependencies,
  keptPicaSession,
} from "./PicaAcpJobSetup";

import type { PicaAcpRun } from "./PicaAcpJob";
import type {
  PicaAcpEmployeeRun,
  PicaAcpServiceDependencies,
  PicaAcpStart,
} from "./PicaAcpService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const signal = new AbortController().signal;

it("binds no tools without an employee or without tool functions", () => {
  expect(employeeToolDependencies(undefined, "/d")).toEqual({});
  expect(employeeToolDependencies(doubleOf({}), "/d")).toEqual({});
});

it("binds each host tool to the working directory", () => {
  const attachFile = vi.fn(() => "attached");
  const generateImages = vi.fn(() => "images");
  const generateMedia = vi.fn(() => "media");
  const readAttachments = vi.fn(() => "read");
  const tools = employeeToolDependencies(
    doubleOf<PicaAcpEmployeeRun>({
      attachFile,
      generateImages,
      generateMedia,
      readAttachments,
    }),
    "/d",
  );
  const bound = doubleOf<{
    attachHostFile: (target: string, file: string) => unknown;
    generateImages: (parameters: unknown, signal: AbortSignal) => unknown;
    generateMedia: (
      kind: string,
      parameters: unknown,
      signal: AbortSignal,
    ) => unknown;
    readAttachments: (
      action: string,
      parameters: unknown,
      signal: AbortSignal,
    ) => unknown;
  }>(tools);

  expect(bound.attachHostFile("t", "f")).toBe("attached");
  expect(bound.generateImages("p", signal)).toBe("images");
  expect(bound.generateMedia("video", "p", signal)).toBe("media");
  expect(bound.readAttachments("search", "p", signal)).toBe("read");
  expect(attachFile).toHaveBeenCalledWith("/d", "t", "f");
  expect(generateImages).toHaveBeenCalledWith("/d", "p", signal);
  expect(generateMedia).toHaveBeenCalledWith("video", "/d", "p", signal);
  expect(readAttachments).toHaveBeenCalledWith("search", "/d", "p", signal);
});

const job = {
  sessionId: "s1",
  directory: "/d",
  run: doubleOf<PicaAcpRun>({
    runner: { profile: "p", hostMcpServers: [] },
    options: { access: "yolo" },
  }),
};

function startOf(employee: unknown): PicaAcpStart {
  return doubleOf<PicaAcpStart>({
    agent: {
      connection: { id: "c1", provider: "codex_cli", cliLoggedInAt: "t" },
      model: "m",
      reasoningEffort: "high",
    },
    actor: { id: "a1", displayName: "Agent" },
    employee,
  });
}

const pool = doubleOf<PicaAcpServiceDependencies["pool"]>({ open: vi.fn() });

it("keeps no session without an employee, a kept session or a pool", () => {
  expect(keptPicaSession(startOf(undefined), pool, job)).toBeUndefined();
  expect(keptPicaSession(startOf({}), pool, job)).toBeUndefined();
  expect(
    keptPicaSession(
      startOf({ keptSession: { conversation: "c" } }),
      undefined,
      job,
    ),
  ).toBeUndefined();
});

it("fingerprints everything that shapes the native session", () => {
  const kept = keptPicaSession(
    startOf({
      keptSession: { conversation: "conv" },
      hasAdministratorRights: true,
    }),
    pool,
    job,
  );

  expect(kept?.sessions).toBe(pool);
  expect(kept?.session).toMatchObject({
    conversationId: "s1",
    agentId: "a1",
    agentName: "Agent",
    conversation: "conv",
  });
  expect(JSON.parse(kept?.session.fingerprint ?? "[]")).toEqual([
    "c1",
    "m",
    "high",
    "p",
    { access: "yolo" },
    "/d",
    "codex_cli",
    "t",
    [],
    true,
  ]);
});

it("fingerprints missing administrator rights as false", () => {
  const kept = keptPicaSession(
    startOf({ keptSession: { conversation: "conv" } }),
    pool,
    job,
  );

  expect(JSON.parse(kept?.session.fingerprint ?? "[]").at(-1)).toBe(false);
});

const base = doubleOf<PicaAcpServiceDependencies>({
  agentBrowsers: "browsers",
  base: true,
});

it("keeps the dependencies of Pica without an employee", () => {
  const deletions = doubleOf<PicaAcpServiceDependencies["agentDeletions"]>("d");

  expect(employeeJobDependencies(base, undefined, deletions)).toEqual({
    base: true,
    agentBrowsers: undefined,
    agentDeletions: "d",
  });
});

it("binds the dependencies to a minimal employee", async () => {
  const requireCurrent = vi.fn(async () => undefined);
  const searchMemory = vi.fn(async () => "found");
  const requireConnection = vi.fn(async () => "connection");
  const dependencies = employeeJobDependencies(
    base,
    doubleOf<PicaAcpEmployeeRun>({
      hasBrowser: false,
      requireCurrent,
      searchMemory,
      requireConnection,
    }),
    undefined,
  );

  expect(dependencies.agentBrowsers).toBeUndefined();
  expect(dependencies.agentDeletions).toBeUndefined();
  expect(dependencies).not.toHaveProperty("readConversationContext");
  expect(dependencies).not.toHaveProperty("readOwnChat");
  expect(dependencies).not.toHaveProperty("logbook");
  expect(dependencies).not.toHaveProperty("recipes");
  expect(dependencies).not.toHaveProperty("agentChat");
  expect(dependencies).not.toHaveProperty("liveAnswer");
  expect(dependencies).not.toHaveProperty("answerFiles");

  await dependencies.requireCurrent?.("u", doubleOf({}));
  await expect(dependencies.searchMemory?.("q")).resolves.toBe("found");
  await dependencies.access.requireUser(doubleOf({}), "c9");
  expect(requireCurrent).toHaveBeenCalledTimes(1);
  expect(searchMemory).toHaveBeenCalledWith("q");
  expect(requireConnection).toHaveBeenCalledWith("c9");
});

it("passes every optional tool of a full employee", () => {
  const employee = doubleOf<PicaAcpEmployeeRun>({
    hasBrowser: true,
    readConversationContext: "context",
    readOwnChat: "chat",
    logbook: "logbook",
    recipes: "recipes",
    agentChat: "agentChat",
    liveAnswer: "live",
    answerFiles: "files",
  });

  expect(employeeJobDependencies(base, employee, undefined)).toMatchObject({
    agentBrowsers: "browsers",
    readConversationContext: "context",
    readOwnChat: "chat",
    logbook: "logbook",
    recipes: "recipes",
    agentChat: "agentChat",
    liveAnswer: "live",
    answerFiles: "files",
  });
});

it("turns an answer file store of null into none", () => {
  const dependencies = employeeJobDependencies(
    base,
    doubleOf<PicaAcpEmployeeRun>({ answerFiles: null }),
    undefined,
  );

  expect(dependencies).toHaveProperty("answerFiles", undefined);
});
