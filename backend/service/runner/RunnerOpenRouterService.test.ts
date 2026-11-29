import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerLogSecret } from "@/backend/logging/LogRedaction";

import { RunnerOpenRouterService } from "./RunnerOpenRouterService";

import type {
  RunnerOpenRouterCommand,
  RunnerOpenRouterResult,
} from "@/definition/RunnerOpenRouter";
import type { RunnerService } from "./RunnerService";

vi.mock("@/backend/logging/LogRedaction", () => ({
  registerLogSecret: vi.fn(),
}));

const catalogResult: RunnerOpenRouterResult = {
  operation: "catalog",
  ok: true,
  freeModels: [],
  syncedAt: "2026-01-01T00:00:00.000Z",
};

const failedResult: RunnerOpenRouterResult = {
  operation: "failed",
  ok: false,
  upstreamStatus: 500,
};

interface Harness {
  readonly service: RunnerOpenRouterService;
  readonly runners: Record<string, ReturnType<typeof vi.fn>>;
  readonly sent: RunnerOpenRouterCommand[];
  readonly detach: () => void;
  readonly reply: (result: RunnerOpenRouterResult, index?: number) => void;
}

function build(): Harness {
  const runners = {
    ready: vi.fn().mockResolvedValue(undefined),
    requireOnline: vi.fn().mockResolvedValue(undefined),
  };
  const service = new RunnerOpenRouterService(
    runners as unknown as RunnerService,
  );
  const sent: RunnerOpenRouterCommand[] = [];
  const detach = service.attach("c", (command) => sent.push(command));
  const reply = (result: RunnerOpenRouterResult, index = 0): void =>
    service.receive("c", {
      version: 1,
      type: "openrouter-result",
      requestId: sent[index]?.requestId,
      result,
    });
  return { service, runners, sent, detach, reply };
}

beforeEach(() => {
  vi.mocked(registerLogSecret).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerOpenRouterService.execute", () => {
  it("sends the command and resolves with the matching reply", async () => {
    const { service, runners, sent, reply } = build();
    const pending = service.execute("u", "c", {
      operation: "check",
      model: "vendor/model",
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(runners.requireOnline).toHaveBeenCalledWith("u", "c");
    reply(failedResult);
    await expect(pending).resolves.toEqual(failedResult);
  });

  it("registers a sync key as a log secret", async () => {
    const { service, sent, reply } = build();
    const pending = service.execute("u", "c", {
      operation: "sync",
      apiKey: "sk-or-0123456789abcdef",
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(registerLogSecret).toHaveBeenCalledWith("sk-or-0123456789abcdef");
    reply(failedResult);
    await pending;
  });

  it("does not register a missing sync key", async () => {
    const { service, sent, reply } = build();
    const pending = service.execute("u", "c", { operation: "sync" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(registerLogSecret).not.toHaveBeenCalled();
    reply(failedResult);
    await pending;
  });

  it("rejects input that is not an object", async () => {
    const { service } = build();
    await expect(service.execute("u", "c", "catalog")).rejects.toThrow();
  });

  it("rejects without a channel or while another request is pending", async () => {
    const { service, sent } = build();
    await expect(
      service.execute("u", "other", { operation: "catalog" }),
    ).rejects.toThrow("Runner provider channel unavailable");
    const first = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await expect(
      service.execute("u", "c", { operation: "catalog" }),
    ).rejects.toThrow("Runner provider channel unavailable");
    service.receive("c", {
      version: 1,
      type: "openrouter-result",
      requestId: sent[0]?.requestId,
      result: failedResult,
    });
    await first;
  });

  it("times out after ninety seconds", async () => {
    vi.useFakeTimers();
    const { service } = build();
    const pending = service.execute("u", "c", { operation: "catalog" });
    const outcome = expect(pending).rejects.toThrow(
      "Runner provider request timed out",
    );
    await vi.advanceTimersByTimeAsync(90_000);
    await outcome;
  });
});

describe("RunnerOpenRouterService.receive", () => {
  it("ignores replies without a channel, pending request or matching id", async () => {
    const { service, sent, reply } = build();
    const unknown = {
      version: 1,
      type: "openrouter-result",
      requestId: "123e4567-e89b-12d3-a456-426614174000",
      result: failedResult,
    };
    service.receive("missing", unknown);
    service.receive("c", unknown);
    const pending = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    service.receive("c", unknown);
    reply(failedResult);
    await expect(pending).resolves.toEqual(failedResult);
  });

  it("rejects a malformed reply", () => {
    const { service } = build();
    expect(() => service.receive("c", {})).toThrow();
  });

  it("throws when the operation differs from the pending request", async () => {
    const { service, sent, reply } = build();
    const pending = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(() =>
      reply({
        operation: "check",
        ok: true,
        keyStatus: 200,
        chatStatus: 200,
        model: "m",
        hasReply: true,
        isOkReply: true,
      }),
    ).toThrow("Runner provider operation mismatch");
    reply(failedResult);
    await expect(pending).resolves.toEqual(failedResult);
  });
});

describe("RunnerOpenRouterService.catalog", () => {
  it("shares concurrent reads and starts a new one afterwards", async () => {
    const { service, runners, sent, reply } = build();
    const first = service.catalog("u", "c");
    const second = service.catalog("u", "c");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(runners.ready).toHaveBeenCalledTimes(2);
    reply(catalogResult);
    await expect(first).resolves.toEqual(catalogResult);
    await expect(second).resolves.toEqual(catalogResult);

    const third = service.catalog("u", "c");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    reply(catalogResult, 1);
    await third;
  });
});

describe("RunnerOpenRouterService.catalog bookkeeping", () => {
  it("keeps a read registered by someone else when its own read ends", async () => {
    const { service, sent, reply } = build();
    const first = service.catalog("u", "c");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const reads = Reflect.get(service, "catalogReads") as Map<
      string,
      Promise<RunnerOpenRouterResult>
    >;
    const foreign = new Promise<RunnerOpenRouterResult>(() => undefined);
    reads.set("c", foreign);
    reply(catalogResult);
    await first;
    expect(reads.get("c")).toBe(foreign);
  });
});

describe("RunnerOpenRouterService.attach", () => {
  it("rejects the pending request of a replaced channel", async () => {
    const { service, sent } = build();
    const pending = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    service.attach("c", vi.fn());
    await expect(pending).rejects.toThrow("Runner channel replaced");
  });

  it("rejects the pending request when the channel closes", async () => {
    const { service, sent, detach } = build();
    const pending = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    detach();
    await expect(pending).rejects.toThrow("Runner channel closed");
    await expect(
      service.execute("u", "c", { operation: "catalog" }),
    ).rejects.toThrow("Runner provider channel unavailable");
  });

  it("keeps a newer channel when an older one closes", async () => {
    const { service, detach } = build();
    const send = vi.fn<(command: RunnerOpenRouterCommand) => void>();
    service.attach("c", send);
    detach();
    const pending = service.execute("u", "c", { operation: "catalog" });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    service.receive("c", {
      version: 1,
      type: "openrouter-result",
      requestId: send.mock.calls[0]?.[0].requestId,
      result: failedResult,
    });
    await pending;
  });
});
