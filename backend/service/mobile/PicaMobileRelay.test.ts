import { EventEmitter } from "node:events";
import { createServer, request } from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGES_CORE_RELAY_HEADERS } from "@/definition/PagesCoreContract";
import { PICA_MOBILE_PATH } from "@/definition/PicaMobile";

import { PicaMobileRelay } from "./PicaMobileRelay";

import type { IncomingMessage } from "node:http";
import type { Mock } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("node:http", () => ({ createServer: vi.fn(), request: vi.fn() }));

interface RequestOptions {
  host: string;
  port: number;
  path: string;
}

type AnswerHandler = (answer: EventEmitter & { resume: () => void }) => void;

interface RequestContext {
  readonly options: RequestOptions;
  readonly probe: EventEmitter;
  readonly answer: AnswerHandler;
}

type RequestBehavior = (context: RequestContext) => void;

interface ServerDouble extends EventEmitter {
  listen: Mock<(port: number, address: unknown, ready: () => void) => void>;
  close: Mock<(closed: () => void) => void>;
}

const SECRET = "shared-secret";

function relay(): PicaMobileRelay {
  return new PicaMobileRelay({ secret: SECRET, port: 4100 });
}

function relayed(headers: Record<string, unknown>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

function validHeaders(): Record<string, unknown> {
  return {
    [PAGES_CORE_RELAY_HEADERS.secret]: `Bearer ${SECRET}`,
    [PAGES_CORE_RELAY_HEADERS.contract]: "1",
    [PAGES_CORE_RELAY_HEADERS.client]: "10.0.0.7",
  };
}

function useRequest(behavior: RequestBehavior): RequestOptions[] {
  const seen: RequestOptions[] = [];

  vi.mocked(request).mockImplementation(((
    options: RequestOptions,
    answer: AnswerHandler,
  ) => {
    const probe = Object.assign(new EventEmitter(), {
      destroy: (error: Error) => probe.emit("error", error),
      end: () => {
        seen.push(options);
        behavior({ options, probe, answer });
      },
    });

    return probe;
  }) as never);

  return seen;
}

/** Answers every probe and tells the relay the probe arrived. */
function arrivingProbe(target: () => PicaMobileRelay): RequestBehavior {
  return ({ options, answer }) => {
    target().receiveProbe(options.path);
    const response = Object.assign(new EventEmitter(), { resume: vi.fn() });

    answer(response);
    response.emit("end");
  };
}

beforeEach(() => {
  vi.mocked(request).mockReset();
  vi.mocked(createServer).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileRelay.admit", () => {
  it("admits a request with secret, contract and address", () => {
    expect(relay().admit(relayed(validHeaders()))).toBe("10.0.0.7");
  });

  it("refuses a wrong secret, a wrong length and a non-text header", () => {
    for (const secret of ["Bearer wrong-secret", "short", ["a"], undefined]) {
      expect(
        relay().admit(
          relayed({
            ...validHeaders(),
            [PAGES_CORE_RELAY_HEADERS.secret]: secret,
          }),
        ),
      ).toBeNull();
    }
  });

  it("refuses another contract version and invalid addresses", () => {
    const contract = PAGES_CORE_RELAY_HEADERS.contract;
    const client = PAGES_CORE_RELAY_HEADERS.client;

    expect(
      relay().admit(relayed({ ...validHeaders(), [contract]: "2" })),
    ).toBeNull();
    expect(
      relay().admit(relayed({ ...validHeaders(), [client]: undefined })),
    ).toBeNull();
    expect(
      relay().admit(relayed({ ...validHeaders(), [client]: "not-an-ip" })),
    ).toBeNull();
  });
});

describe("PicaMobileRelay.serialize", () => {
  it("runs a change and returns its result", async () => {
    await expect(relay().serialize(async () => 7)).resolves.toBe(7);
  });
});

describe("PicaMobileRelay.receiveProbe", () => {
  it("refuses unparsable, foreign and unknown requests", () => {
    const target = relay();

    expect(target.receiveProbe("//[")).toBe(false);
    expect(target.receiveProbe(undefined)).toBe(false);
    expect(target.receiveProbe(`${PICA_MOBILE_PATH}`)).toBe(false);
    expect(target.receiveProbe(`${PICA_MOBILE_PATH}?relayProbe=nope`)).toBe(
      false,
    );
    expect(target.receiveProbe(`/other?relayProbe=nope`)).toBe(false);
  });
});

describe("PicaMobileRelay.confirm", () => {
  it("confirms a probe that arrived at the listener", async () => {
    const target = relay();
    const seen = useRequest(arrivingProbe(() => target));

    await expect(target.confirm(undefined, 4200)).resolves.toBe(true);
    await expect(target.confirm("0.0.0.0", 4200)).resolves.toBe(true);
    await expect(target.confirm("::", 4200)).resolves.toBe(true);
    await expect(target.confirm("192.168.1.2", 4200)).resolves.toBe(true);
    expect(seen.map((options) => options.host)).toEqual([
      "127.0.0.1",
      "127.0.0.1",
      "127.0.0.1",
      "192.168.1.2",
    ]);
    expect(target.receiveProbe(seen[0]?.path)).toBe(false);
  });

  it("does not confirm an answer that never passed the listener", async () => {
    useRequest(({ answer }) => {
      const response = Object.assign(new EventEmitter(), { resume: vi.fn() });

      answer(response);
      response.emit("end");
    });

    await expect(relay().confirm(undefined, 4200)).resolves.toBe(false);
  });

  it("does not confirm when the request or answer fails", async () => {
    useRequest(({ probe }) => probe.emit("error", new Error("refused")));
    await expect(relay().confirm(undefined, 4200)).resolves.toBe(false);

    useRequest(({ answer }) => {
      const response = Object.assign(new EventEmitter(), { resume: vi.fn() });

      answer(response);
      response.emit("error", new Error("reset"));
    });
    await expect(relay().confirm(undefined, 4200)).resolves.toBe(false);

    useRequest(({ probe }) => probe.emit("timeout"));
    await expect(relay().confirm(undefined, 4200)).resolves.toBe(false);
  });
});

describe("PicaMobileRelay.awaitPort", () => {
  it("returns as soon as the core serves the port", async () => {
    vi.useFakeTimers();

    const target = relay();
    let attempts = 0;

    useRequest((context) => {
      attempts += 1;

      if (attempts >= 2) {
        arrivingProbe(() => target)(context);
      } else {
        const response = Object.assign(new EventEmitter(), {
          resume: vi.fn(),
        });

        context.answer(response);
        response.emit("end");
      }
    });

    const waiting = target.awaitPort(undefined, 4200);

    await vi.advanceTimersByTimeAsync(1_000);

    await expect(waiting).resolves.toBe(true);
    expect(attempts).toBe(2);
  });

  it("gives up after the deadline", async () => {
    vi.useFakeTimers();

    useRequest(({ probe }) => probe.emit("error", new Error("refused")));

    const waiting = relay().awaitPort(undefined, 4200);

    await vi.advanceTimersByTimeAsync(6_000);

    await expect(waiting).resolves.toBe(false);
  });
});

describe("PicaMobileRelay.checkPort", () => {
  function useServer(outcome: unknown): ServerDouble {
    const server = Object.assign(new EventEmitter(), {
      listen: vi.fn((...[, , ready]: [number, unknown, () => void]) => {
        if (outcome === "free") {
          ready();
        } else {
          server.emit("error", outcome);
        }
      }),
      close: vi.fn((closed: () => void) => closed()),
    });

    vi.mocked(createServer).mockReturnValue(server as never);

    return server;
  }

  it("reports a free port", async () => {
    const server = useServer("free");

    await expect(relay().checkPort("127.0.0.1", 4200)).resolves.toBeNull();
    expect(server.listen).toHaveBeenCalledWith(
      4200,
      "127.0.0.1",
      expect.any(Function),
    );
  });

  it("classifies why a port cannot be bound", async () => {
    const failure = (code?: string): Error =>
      Object.assign(new Error("bind"), code === undefined ? {} : { code });
    const cases: [unknown, string][] = [
      [failure("EADDRINUSE"), "portInUse"],
      [failure("EACCES"), "permissionDenied"],
      [failure("EOTHER"), "listenFailed"],
      [failure(), "listenFailed"],
      ["text", "listenFailed"],
      [null, "listenFailed"],
    ];

    for (const [error, reason] of cases) {
      useServer(error);
      await expect(relay().checkPort(undefined, 4200)).resolves.toBe(reason);
    }
  });
});
