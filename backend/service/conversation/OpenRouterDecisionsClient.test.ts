import { afterEach, expect, it, vi } from "vitest";

import { DecisionModelError } from "@/backend/error/DecisionModelError";
import { logEvent } from "@/backend/logging/Logger";

import { OpenRouterDecisionsClient } from "./OpenRouterDecisionsClient";

import type { OpenRouterDecisionsRequest } from "./OpenRouterDecisionsClient";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

const REQUEST: OpenRouterDecisionsRequest = {
  apiKey: "sk-secret",
  model: "vendor/model",
  state: "the state",
  questions: {
    a: { type: "noul", instructions: "Is it?" },
    b: { type: "choice", instructions: "Which?", criteria: { x: "X", y: "Y" } },
  },
};

type Transport = (
  input: URL | RequestInfo,
  init?: RequestInit,
) => Promise<Response>;

function answering(body: unknown, status = 200): Transport {
  return () =>
    Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
      }),
    );
}

async function failureOf(
  client: OpenRouterDecisionsClient,
  request = REQUEST,
): Promise<unknown> {
  try {
    await client.decide(request);
  } catch (error: unknown) {
    return error instanceof DecisionModelError ? error.code : error;
  }
  return "no error";
}

it("sends the question to the alpha endpoint and parses the answers", async () => {
  const transport = vi.fn<Transport>(
    answering({
      model: "vendor/model-2026",
      answers: {
        a: { type: "noul", noul: 0.75, confidence: 0.5 },
        b: {
          type: "choice",
          choice: "x",
          probabilities: { x: 0.9, y: 0.1 },
          confidence: 7,
        },
        c: { type: "choice", choice: "y" },
        d: { type: "noul", noul: 0.1 },
      },
      usage: { cost: 0.002 },
    }),
  );
  const response = await new OpenRouterDecisionsClient(transport).decide(
    REQUEST,
  );
  expect(response).toEqual({
    model: "vendor/model-2026",
    costUsd: 0.002,
    answers: {
      a: { type: "noul", noul: 0.75, confidence: 0.5 },
      b: {
        type: "choice",
        choice: "x",
        probabilities: { x: 0.9, y: 0.1 },
        confidence: null,
      },
      c: { type: "choice", choice: "y", probabilities: null, confidence: null },
      d: { type: "noul", noul: 0.1, confidence: null },
    },
  });
  const [url, init] = transport.mock.calls[0] ?? [];
  expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-secret" });
  expect(JSON.parse(String(init?.body))).toEqual({
    model: "vendor/model",
    state: "the state",
    questions: REQUEST.questions,
  });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      level: "debug",
      metadata: { provider: "openrouter", statusCode: 200 },
    }),
  );
});

it("uses the global fetch by default", async () => {
  const global = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(answering({ model: "m", answers: {} }));
  expect(await new OpenRouterDecisionsClient().decide(REQUEST)).toEqual({
    model: "m",
    answers: {},
    costUsd: null,
  });
  expect(global).toHaveBeenCalledOnce();
  global.mockRestore();
});

it("drops an unusable usage block and cost", async () => {
  const bad = answering({ model: "m", answers: {}, usage: { cost: -1 } });
  expect(
    (await new OpenRouterDecisionsClient(bad).decide(REQUEST)).costUsd,
  ).toBeNull();
  const worse = answering({ model: "m", answers: {}, usage: "free" });
  expect(
    (await new OpenRouterDecisionsClient(worse).decide(REQUEST)).costUsd,
  ).toBeNull();
  const none = answering({ model: "m", answers: {}, usage: {} });
  expect(
    (await new OpenRouterDecisionsClient(none).decide(REQUEST)).costUsd,
  ).toBeNull();
});

it("maps http statuses to error codes and logs only the status", async () => {
  const expected: Record<number, string> = {
    401: "decision_key_invalid",
    403: "decision_key_invalid",
    402: "decision_no_credit",
    400: "decision_unsupported",
    404: "decision_unsupported",
    422: "decision_unsupported",
    429: "decision_failed",
    500: "decision_failed",
  };
  for (const [status, code] of Object.entries(expected))
    expect(
      await failureOf(
        new OpenRouterDecisionsClient(answering("secret body", Number(status))),
      ),
    ).toBe(code);
  const noBody = new OpenRouterDecisionsClient(() =>
    Promise.resolve(new Response(null, { status: 500 })),
  );
  expect(await failureOf(noBody)).toBe("decision_failed");
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      level: "warn",
      metadata: { provider: "openrouter", statusCode: 500 },
    }),
  );
  expect(JSON.stringify(vi.mocked(logEvent).mock.calls)).not.toContain(
    "secret",
  );
});

it("rejects invalid answers", async () => {
  const invalid = async (body: unknown): Promise<unknown> =>
    failureOf(new OpenRouterDecisionsClient(answering(body)));
  expect(await invalid("not json")).toBe("decision_invalid");
  expect(await invalid({ model: "", answers: {} })).toBe("decision_invalid");
  expect(
    await invalid({ model: "m", answers: { a: { type: "noul", noul: 2 } } }),
  ).toBe("decision_invalid");
  expect(
    await invalid({ model: "m", answers: { a: { type: "refusal" } } }),
  ).toBe("decision_refused");
});

it("rejects a response without a body or with a body above the limit", async () => {
  const empty = { ok: true, status: 200, body: null } as unknown as Response;
  expect(
    await failureOf(
      new OpenRouterDecisionsClient(() => Promise.resolve(empty)),
    ),
  ).toBe("decision_invalid");
  const large = answering("x".repeat(256 * 1024 + 1));
  expect(await failureOf(new OpenRouterDecisionsClient(large))).toBe(
    "decision_invalid",
  );
});

it("reports an unreachable provider", async () => {
  const refusing = new OpenRouterDecisionsClient(() =>
    Promise.reject(new Error("socket key sk-secret")),
  );
  expect(await failureOf(refusing)).toBe("decision_unreachable");
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      level: "warn",
      metadata: { provider: "openrouter", statusCode: null },
    }),
  );
});

it("reports a timeout before the answer arrives", async () => {
  const waiting: Transport = (url, init) =>
    new Promise((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
    });
  expect(
    await failureOf(new OpenRouterDecisionsClient(waiting), {
      ...REQUEST,
      timeoutMs: 5,
    }),
  ).toBe("decision_timeout");
});

function stallingBody(
  signal: AbortSignal | null | undefined,
  headStatus = 200,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener("abort", () => {
        controller.error(new Error("cut"));
      });
    },
  });
  return new Response(body, { status: headStatus });
}

it("reports a timeout or a broken stream while the body is read", async () => {
  const stalling = new OpenRouterDecisionsClient((url, init) =>
    Promise.resolve(stallingBody(init?.signal)),
  );
  expect(await failureOf(stalling, { ...REQUEST, timeoutMs: 5 })).toBe(
    "decision_timeout",
  );
  const cut = new OpenRouterDecisionsClient(() => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("cut"));
      },
    });
    return Promise.resolve(new Response(body));
  });
  expect(await failureOf(cut)).toBe("decision_unreachable");
});

it("rethrows a cancellation by the caller", async () => {
  const controller = new AbortController();
  const reason = new Error("caller gave up");
  const sending = new OpenRouterDecisionsClient(() => {
    controller.abort(reason);
    return Promise.reject(new Error("aborted"));
  });
  expect(
    await failureOf(sending, { ...REQUEST, signal: controller.signal }),
  ).toBe(reason);
  const reading = new OpenRouterDecisionsClient(() => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        controller2.abort(reason);
        stream.error(new Error("cut"));
      },
    });
    return Promise.resolve(new Response(body));
  });
  const controller2 = new AbortController();
  expect(
    await failureOf(reading, { ...REQUEST, signal: controller2.signal }),
  ).toBe(reason);
});

it("answers with the caller's signal not yet aborted", async () => {
  const controller = new AbortController();
  const client = new OpenRouterDecisionsClient(
    answering({ model: "m", answers: {} }),
  );
  expect(
    (await client.decide({ ...REQUEST, signal: controller.signal })).model,
  ).toBe("m");
});
