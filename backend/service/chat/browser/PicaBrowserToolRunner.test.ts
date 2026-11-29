import { beforeEach, expect, it, vi } from "vitest";

import { PicaAdminError } from "../admin/PicaAdminContracts";
import { executeBrowserCall } from "./PicaBrowserToolRunner";

import type { PicaBrowserSession } from "./PicaBrowserSession";

const observePage = vi.hoisted(() => vi.fn());

vi.mock("./PicaBrowserObservation", () => ({ observePage }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface SessionDouble {
  readonly session: PicaBrowserSession;
  readonly record: ReturnType<typeof vi.fn>;
  readonly admit: ReturnType<typeof vi.fn>;
  state: string;
  handover?: string;
}

function sessionOf(): SessionDouble {
  const record = vi.fn();
  const admit = vi.fn(async () => undefined);
  const double: { state: string; handover?: string } = { state: "running" };
  const session = {
    id: "b1",
    admit,
    record,
    queue: { run: async (work: () => Promise<unknown>) => work() },
    takeRefusal: () => null,
    get currentState() {
      return double.state;
    },
    get handoverReason() {
      return double.handover;
    },
  };
  return {
    record,
    admit,
    session: doubleOf<PicaBrowserSession>(session),
    get state() {
      return double.state;
    },
    set state(next: string) {
      double.state = next;
    },
    get handover() {
      return double.handover;
    },
    set handover(next: string | undefined) {
      double.handover = next;
    },
  };
}

const reply = { text: '{"page":1}', images: [] };

beforeEach(() => {
  observePage.mockReset();
  observePage.mockResolvedValue(reply);
});

it("returns the observation after the work", async () => {
  const { session, record } = sessionOf();
  const outcome = await executeBrowserCall(
    session,
    new AbortController().signal,
    { work: async () => "did it" },
  );
  expect(outcome).toMatchObject({ ok: true, result: '{"page":1}' });
  expect(record).toHaveBeenCalledWith("pica", "did it", "completed");
  expect(observePage).toHaveBeenCalledWith(session, { detail: "brief" });
});

it("uses the requested observation and a custom answer", async () => {
  const { session } = sessionOf();
  const signal = new AbortController().signal;
  await executeBrowserCall(session, signal, {
    work: async () => "x",
    observe: { detail: "full" },
  });
  expect(observePage).toHaveBeenCalledWith(session, { detail: "full" });
  const outcome = await executeBrowserCall(session, signal, {
    work: async () => "x",
    answer: async () => ({ text: "list", images: [] }),
  });
  expect(outcome).toMatchObject({ result: "list" });
});

it("answers with the state when the administrator holds the browser", async () => {
  const double = sessionOf();
  double.handover = "sign in";
  double.admit.mockRejectedValue(new PicaAdminError("ADMIN_HAS_CONTROL"));
  const signal = new AbortController().signal;
  const outcome = await executeBrowserCall(double.session, signal, {
    work: async () => "x",
  });
  expect(outcome.error).toBe("ADMIN_HAS_CONTROL");
  expect(outcome.result).toContain("sign in");
  const plain = sessionOf();
  plain.admit.mockRejectedValue(new PicaAdminError("PAUSED_BY_ADMIN"));
  const paused = await executeBrowserCall(plain.session, signal, {
    work: async () => "x",
  });
  expect(paused.result).not.toContain("handoverReason");
});

it("rethrows an admit failure of an aborted job", async () => {
  const double = sessionOf();
  const controller = new AbortController();
  controller.abort();
  double.admit.mockRejectedValue(new Error("aborted"));
  await expect(
    executeBrowserCall(double.session, controller.signal, {
      work: async () => "x",
    }),
  ).rejects.toThrow("aborted");
});

it("observes the page after a failed action", async () => {
  const double = sessionOf();
  const outcome = await executeBrowserCall(
    double.session,
    new AbortController().signal,
    {
      work: async () => {
        throw new PicaAdminError("STALE_REF");
      },
    },
  );
  expect(outcome).toMatchObject({ ok: false, error: "STALE_REF" });
  expect(outcome.result).toContain('"observation"');
  expect(double.record).toHaveBeenCalledWith(
    "pica",
    "Failed: STALE_REF",
    "failed",
  );
  expect(observePage).toHaveBeenCalledWith(double.session, {
    detail: "screen",
  });
});

it("leaves out the observation when it fails or the browser is gone", async () => {
  const signal = new AbortController().signal;
  const double = sessionOf();
  observePage.mockRejectedValue(new Error("gone"));
  const failed = await executeBrowserCall(double.session, signal, {
    work: async () => {
      throw new PicaAdminError("STALE_REF");
    },
  });
  expect(failed.result).not.toContain('"observation"');
  const stopped = sessionOf();
  stopped.state = "paused";
  const outcome = await executeBrowserCall(stopped.session, signal, {
    work: async () => {
      throw new PicaAdminError("STALE_REF");
    },
  });
  expect(outcome.error).toBe("STALE_REF");
  expect(observePage).toHaveBeenCalledTimes(1);
});

it("handles the abort of the job during the work", async () => {
  const controller = new AbortController();
  const double = sessionOf();
  await expect(
    executeBrowserCall(double.session, controller.signal, {
      work: async () => {
        controller.abort();
        throw new Error("boom");
      },
    }),
  ).rejects.toThrow("boom");
  const second = sessionOf();
  const outcome = await executeBrowserCall(second.session, controller.signal, {
    work: async () => {
      throw new PicaAdminError("STALE_REF");
    },
  });
  expect(outcome.error).toBe("STALE_REF");
});
