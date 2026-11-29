import { beforeEach, expect, it, vi } from "vitest";

import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import { PicaAcpUsage } from "./PicaAcpUsage";

import type { PicaAcpJournal } from "./PicaAcpJournal";
import type { Mock } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const tokens = { input: 1, output: 2, total: 3 };
const context = doubleOf<Parameters<PicaAcpUsage["recordContext"]>[0]>({
  used: 5,
});
const cost = doubleOf<Parameters<PicaAcpUsage["recordContext"]>[1]>({
  amount: 1,
});

function usageOf(hasPartialTokenUsage = false): {
  record: Mock<() => Promise<void>>;
  saveContext: Mock<() => Promise<void>>;
  saveTurn: Mock<() => Promise<void>>;
  usage: PicaAcpUsage;
} {
  const saveContext = vi.fn(async () => undefined);
  const saveTurn = vi.fn(async () => undefined);
  const record = vi.fn(async () => undefined);
  const usage = new PicaAcpUsage(
    { saveContext, saveTurn },
    doubleOf<PicaAcpJournal>({ record }),
    "job-1",
    hasPartialTokenUsage,
  );
  return { record, saveContext, saveTurn, usage };
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
  vi.mocked(logDiagnostic).mockClear();
});

it("stores the context and journals the summed usage", async () => {
  const { record, saveContext, usage } = usageOf();
  usage.recordContext(context, cost);
  usage.recordContext(null, null);
  await usage.idle();
  expect(saveContext).toHaveBeenNthCalledWith(1, "job-1", context, cost);
  expect(saveContext).toHaveBeenNthCalledWith(2, "job-1", null, cost);
  expect(record).toHaveBeenLastCalledWith({
    kind: "usage",
    usage: { context: null, cost, tokens: null },
  });
});

it("keeps one token entry per turn", async () => {
  const { record, saveTurn, usage } = usageOf(true);
  usage.recordTokens(1, tokens);
  usage.recordTokens(1, tokens);
  usage.recordTokens(2, null);
  await usage.idle();
  expect(saveTurn).toHaveBeenCalledWith("job-1", 2, null, true);
  expect(record).toHaveBeenLastCalledWith({
    kind: "usage",
    usage: {
      context: null,
      cost: null,
      tokens: { ...tokens, isPartial: true },
    },
  });
});

it("logs a failed write without content", async () => {
  const { saveTurn, usage } = usageOf();
  saveTurn.mockRejectedValueOnce(new Error("secret"));
  usage.recordTokens(1, tokens);
  await usage.idle();
  expect(logCaughtError).toHaveBeenCalledWith("PicaAcpJob", expect.any(Error));
  expect(logDiagnostic).toHaveBeenCalledWith(
    "PicaAcpJob",
    "error",
    "[pages] The usage of a Pica job could not be stored.",
  );
});
