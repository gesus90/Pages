import { describe, expect, it } from "vitest";

import {
  remoteAccountModels,
  remoteCliModels,
  remoteOpenRouterModels,
} from "./AgentPlanRemoteCatalog";

import type { AgentPlanRemoteTarget } from "@/definition/AgentPlanExecution";
import type { ToolInventory } from "@/definition/RemoteSetup";
import type { RunnerOpenRouterResult } from "@/definition/RunnerOpenRouter";

const target = {
  connectionId: "conn",
  connectionName: "Host",
  workspaceId: "ws",
  workspaceName: "Work",
} as unknown as AgentPlanRemoteTarget;

function tool(parts: object): ToolInventory {
  return {
    authentication: "authenticated",
    catalogRevision: "rev",
    models: [],
    ...parts,
  } as unknown as ToolInventory;
}

describe("remoteOpenRouterModels", () => {
  it("projects free models and hides named moderation models", () => {
    const catalog = {
      operation: "catalog",
      syncedAt: "2026-01-01",
      freeModels: [
        {
          id: "a/b",
          name: "B",
          contextLength: 10,
          maxOutputTokens: 5,
        },
        { id: "meta-llama/llama-guard-4-12b", name: "Guard" },
      ],
    } as unknown as Extract<RunnerOpenRouterResult, { operation: "catalog" }>;
    const [first, guard] = remoteOpenRouterModels(target, catalog);
    expect(first).toMatchObject({
      model: "a/b",
      contextWindow: 10,
      maxOutputTokens: 5,
      isFree: true,
      name: "Host / Work / B",
    });
    expect(first).not.toHaveProperty("isChatCapable");
    expect(guard).toMatchObject({
      isChatCapable: false,
      contextWindow: null,
      maxOutputTokens: null,
    });
  });
});

describe("remoteCliModels", () => {
  it("skips unauthenticated tools and tools without a revision", () => {
    expect(
      remoteCliModels(target, [
        tool({ authentication: "none", tool: "claude" }),
        tool({ catalogRevision: undefined, tool: "claude" }),
      ]),
    ).toEqual([]);
  });

  it("lists the models of a CLI tool with levels or unknown reasoning", () => {
    const models = remoteCliModels(target, [
      tool({
        tool: "claude",
        models: [
          {
            id: "claude-sonnet-4-5",
            name: "Sonnet",
            reasoningEfforts: ["low"],
          },
          { id: "x", name: "X", reasoningEfforts: [] },
        ],
      }),
      tool({ tool: "codex", catalogRevision: "r2", models: undefined }),
    ]);
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      reasoning: "levels",
      runnerRoute: { tool: "claude", catalogRevision: "rev" },
    });
    expect(models[1]).toMatchObject({ reasoning: "unknown", modelName: "X" });
  });

  it("offers antigravity only with a verified ACP contract", () => {
    const models = [{ id: "m", name: "M", reasoningEfforts: [] }];
    expect(
      remoteCliModels(target, [
        tool({ tool: "antigravity", models, acp: { status: "other" } }),
        tool({ tool: "antigravity", models }),
      ]),
    ).toEqual([]);
    expect(
      remoteCliModels(target, [
        tool({ tool: "antigravity", models, acp: { status: "verified" } }),
      ]),
    ).toHaveLength(1);
  });
});

describe("remoteCliModels (tool catalogs)", () => {
  it("offers OpenCode models only with access and a compatible contract", () => {
    const openCode = tool({
      tool: "opencode",
      acp: { status: "verified" },
      models: [
        {
          id: "ok",
          name: "Ok",
          reasoningEfforts: ["low"],
          isFree: true,
          toolCall: true,
        },
        { id: "plain", name: "Plain", reasoningEfforts: [] },
        {
          id: "openai/gpt-oss-safeguard-20b",
          name: "Safe",
          reasoningEfforts: [],
        },
        {
          id: "inactive",
          name: "Off",
          reasoningEfforts: [],
          status: "deprecated",
        },
        {
          id: "withOutputs",
          name: "Out",
          reasoningEfforts: [],
          outputs: ["text"],
        },
      ],
    });
    expect(remoteCliModels(target, [openCode])).toEqual([]);
    const listed = remoteCliModels(target, [openCode], true);
    expect(listed.map((model) => model.model)).toEqual([
      "ok",
      "plain",
      "openai/gpt-oss-safeguard-20b",
      "withOutputs",
    ]);
    expect(listed[0]).toMatchObject({
      isFree: true,
      isToolCapable: true,
      reasoning: "levels",
    });
    expect(listed[1]).not.toHaveProperty("isFree");
    expect(listed[2]).toMatchObject({ isChatCapable: false });
    expect(
      remoteCliModels(target, [tool({ ...openCode, acp: undefined })], true),
    ).toEqual([]);
    expect(
      remoteCliModels(
        target,
        [tool({ ...openCode, acp: { status: "incompatible" } })],
        true,
      ),
    ).toEqual([]);
    expect(
      remoteCliModels(
        target,
        [
          tool({
            tool: "opencode",
            acp: { status: "verified" },
            models: undefined,
          }),
        ],
        true,
      ),
    ).toEqual([]);
  });

  it("keeps the catalog revision in the route", () => {
    const withoutRevision = tool({
      tool: "opencode",
      acp: { status: "verified" },
      catalogRevision: "r",
      models: [{ id: "m", name: "M", reasoningEfforts: [] }],
    });
    const [model] = remoteCliModels(target, [withoutRevision], true);
    expect(model?.runnerRoute?.catalogRevision).toBe("r");
  });
});

describe("remoteAccountModels", () => {
  it("marks each model with its account", () => {
    const models = remoteAccountModels(
      target,
      [
        {
          id: "acc",
          tools: [
            tool({
              tool: "claude",
              models: [{ id: "m", name: "M", reasoningEfforts: [] }],
            }),
          ],
        },
      ],
      false,
    );
    expect(models[0]).toMatchObject({
      connectionName: "acc / Host / claude",
      runnerRoute: { accountId: "acc" },
    });
    expect(models[0]?.name.startsWith("acc / ")).toBe(true);
  });
});
