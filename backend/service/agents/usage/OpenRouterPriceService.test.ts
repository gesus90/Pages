import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { OpenRouterPriceService } from "./OpenRouterPriceService";

import type { OpenRouterPrices } from "./OpenRouterPrices";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const PAYLOAD = {
  data: [{ id: "openai/a", pricing: { prompt: "1", completion: "2" } }],
};
const DAY = 24 * 60 * 60 * 1_000;

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("OpenRouterPriceService", () => {
  const save = vi.fn<(prices: OpenRouterPrices) => Promise<void>>();
  const request = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-05T00:00:00.000Z"));
    save.mockReset().mockResolvedValue();
    request.mockReset().mockResolvedValue(respond(PAYLOAD));
    vi.mocked(logCaughtError).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the validated catalog with the fetch time", async () => {
    const service = new OpenRouterPriceService({ save }, request);
    await service.refresh();
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe("https://openrouter.ai/api/v1/models");
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(save).toHaveBeenCalledWith({
      fetchedAt: "2026-05-05T00:00:00.000Z",
      models: [
        {
          id: "openai/a",
          pricing: { prompt: 1, completion: 2 },
        },
      ],
    });
  });

  it("logs a failing status and keeps the stored catalog", async () => {
    request.mockResolvedValue(respond(null, 503));
    await new OpenRouterPriceService({ save }, request).refresh();
    expect(save).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledWith(
      "OpenRouterPriceService",
      expect.objectContaining({
        message: "OpenRouter price catalog: HTTP 503",
      }),
    );
  });

  it("logs network and validation failures", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    const service = new OpenRouterPriceService({ save }, request);
    await service.refresh();
    request.mockResolvedValueOnce(respond({ data: [] }));
    await service.refresh();
    expect(save).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("refreshes at startup and then daily, once per start", async () => {
    const service = new OpenRouterPriceService({ save }, request);
    await service.start();
    await service.start();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(request).toHaveBeenCalledTimes(2);
    service.stop();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not start the timer when stopped during the first refresh", async () => {
    const service = new OpenRouterPriceService({ save }, request);
    request.mockImplementation(async () => {
      service.stop();
      return respond(PAYLOAD);
    });
    await service.start();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the global fetch by default", async () => {
    const global = vi.fn<typeof fetch>().mockResolvedValue(respond(PAYLOAD));
    vi.stubGlobal("fetch", global);
    try {
      await new OpenRouterPriceService({ save }).refresh();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(global).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  });

  it("can stop without having started", () => {
    expect(() => {
      new OpenRouterPriceService({ save }, request).stop();
    }).not.toThrow();
  });
});
