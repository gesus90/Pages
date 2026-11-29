import { expect, it, vi } from "vitest";

import { AGENT_SHELL_TOOLS, isConsequentialCommand } from "./AgentShellTools";

import type {
  AgentToolkitJob,
  AgentToolkitTool,
} from "./AgentToolkitContracts";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({
  signal: new AbortController().signal,
});
const jobId = "0b6f1d5e-1c0a-4a0e-8f55-6b1f7e4a9c11";

function toolOf(id: string): AgentToolkitTool {
  const found = AGENT_SHELL_TOOLS.find((tool) => tool.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

function jobOf(overrides: {
  readonly launch?: unknown;
  readonly shellJobs?: unknown;
}): AgentToolkitJob {
  return doubleOf<AgentToolkitJob>({
    root: "/work",
    launcher: vi.fn(async () =>
      "launch" in overrides ? overrides.launch : { file: "sh" },
    ),
    shellJobs: overrides.shellJobs ?? {},
  });
}

it.each([
  ["rm -rf x", true],
  ["git push origin", true],
  ["curl -X POST http://x", true],
  ["ls -la", false],
])("classifies %s", (command, expected) => {
  expect(isConsequentialCommand(command)).toBe(expected);
});

it("derives the consequence from the parsed command", () => {
  const isConsequential = toolOf("shell_ausfuehren").isConsequential;
  expect(isConsequential?.({ command: "rm a" })).toBe(true);
  expect(isConsequential?.({ command: "echo" })).toBe(false);
  expect(toolOf("shell_status").isConsequential).toBeUndefined();
});

it("refuses when the host environment is unavailable", async () => {
  await expect(
    toolOf("shell_ausfuehren").execute(
      { command: "ls" },
      jobOf({ launch: null }),
      context,
    ),
  ).resolves.toEqual({
    ok: false,
    result: null,
    error: "HOST_ENVIRONMENT_UNAVAILABLE",
  });
});

it("starts a background run or refuses at the limit", async () => {
  const startBackground = vi
    .fn()
    .mockReturnValueOnce("job-1")
    .mockReturnValueOnce(null);
  const job = jobOf({ shellJobs: { startBackground } });
  const parameters = { command: "sleep 1", background: true };
  await expect(
    toolOf("shell_ausfuehren").execute(parameters, job, context),
  ).resolves.toEqual({
    ok: true,
    result: JSON.stringify({ jobId: "job-1", state: "running" }),
    error: null,
  });
  await expect(
    toolOf("shell_ausfuehren").execute(parameters, job, context),
  ).resolves.toMatchObject({ error: "TOO_MANY_BACKGROUND_RUNS" });
});

it("runs in the foreground with the default and the given timeout", async () => {
  const runForeground = vi.fn<
    (launch: unknown, timeout: number) => Promise<{ state: string }>
  >(async () => ({ state: "exited" }));
  const job = jobOf({ shellJobs: { runForeground } });
  await toolOf("shell_ausfuehren").execute({ command: "ls" }, job, context);
  await toolOf("shell_ausfuehren").execute(
    { command: "ls", timeoutSeconds: 5 },
    job,
    context,
  );
  expect(runForeground.mock.calls.map((call) => call[1])).toEqual([
    120_000, 5000,
  ]);
});

it("reports the status of a run or NOT_FOUND", async () => {
  const status = vi
    .fn()
    .mockReturnValueOnce({ state: "running" })
    .mockReturnValueOnce(null);
  const job = jobOf({ shellJobs: { status } });
  await expect(
    toolOf("shell_status").execute({ jobId, offset: 3 }, job, context),
  ).resolves.toMatchObject({ ok: true });
  expect(status).toHaveBeenCalledWith(jobId, 3);
  await expect(
    toolOf("shell_status").execute({ jobId }, job, context),
  ).resolves.toMatchObject({ error: "NOT_FOUND" });
});

it("stops a run or reports NOT_FOUND", async () => {
  const stop = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const job = jobOf({ shellJobs: { stop } });
  await expect(
    toolOf("shell_beenden").execute({ jobId }, job, context),
  ).resolves.toEqual({
    ok: true,
    result: JSON.stringify({ jobId, stopped: true }),
    error: null,
  });
  await expect(
    toolOf("shell_beenden").execute({ jobId }, job, context),
  ).resolves.toMatchObject({ error: "NOT_FOUND" });
});
