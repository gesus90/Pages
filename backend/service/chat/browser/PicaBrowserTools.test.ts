import { expect, it, vi } from "vitest";

import {
  registerAgentBrowserTools,
  registerPicaBrowserTools,
} from "./PicaBrowserTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { AgentBrowserService } from "./AgentBrowserService";
import type { PicaAdminService } from "../admin/PicaAdminService";

interface Registered {
  readonly id: string;
  readonly access: string;
  readonly description: string;
  readonly execute: (
    parameters: Record<string, unknown>,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function registryOf(): { registry: RuntimeToolRegistry; tools: Registered[] } {
  const tools: Registered[] = [];
  const registry = doubleOf<RuntimeToolRegistry>({
    register: (tool: Registered) => tools.push(tool),
  });
  return { registry, tools };
}

const context = doubleOf<RuntimeExecutionContext>({ userId: "u1" });

it("registers administrator tools that run through the service", async () => {
  const { registry, tools } = registryOf();
  const runBrowser = vi.fn(async () => ({ ok: true }));
  const service = doubleOf<PicaAdminService>({ runBrowser });
  let allowed = true;
  registerPicaBrowserTools(registry, service, () => allowed);
  expect(tools.length).toBeGreaterThan(10);
  expect(tools.every((tool) => tool.access === "administrator")).toBe(true);
  const [tool] = tools;
  await tool?.execute({ a: 1 }, context);
  expect(runBrowser).toHaveBeenCalledWith(tool?.id, { a: 1 }, context);
  allowed = false;
  await expect(tool?.execute({}, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });
});

it("registers own-account tools with guard and budget", async () => {
  const { registry, tools } = registryOf();
  const run = vi.fn(async () => ({ ok: true }));
  const service = doubleOf<AgentBrowserService>({ run });
  let allowed = true;
  let held: unknown = null;
  const guard = vi.fn(async () => held);
  registerAgentBrowserTools(registry, service, () => allowed, doubleOf(guard));
  const [tool] = tools;
  expect(tool?.access).toBe("user");
  expect(tools.some((entry) => entry.description.includes("ADMIN ONLY"))).toBe(
    false,
  );
  await expect(tool?.execute({}, context)).resolves.toEqual({ ok: true });
  held = { ok: false };
  await expect(tool?.execute({}, context)).resolves.toEqual({ ok: false });
  held = null;
  allowed = false;
  await expect(tool?.execute({}, context)).resolves.toMatchObject({
    error: "STEP_LIMIT",
  });
});

it("runs own-account tools without a guard", async () => {
  const { registry, tools } = registryOf();
  const run = vi.fn(async () => ({ ok: true }));
  registerAgentBrowserTools(
    registry,
    doubleOf<AgentBrowserService>({ run }),
    () => true,
  );
  await tools[0]?.execute({}, context);
  expect(run).toHaveBeenCalled();
});
