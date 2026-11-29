import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  describePicaMobileAuthenticationFailure,
  encodePicaMobileAvatar,
  encodePicaMobileChat,
  encodePicaMobileConnected,
  encodePicaMobileConversation,
  encodePicaMobileDashboard,
  encodePicaMobileError,
  encodePicaMobilePlan,
  encodePicaMobilePlanRunControlled,
  encodePicaMobilePlans,
  encodePicaMobilePong,
  isPicaMobileConversationMessage,
  parsePicaMobileMessage,
} from "./PicaMobileMessages";

import type * as Protocol from "@/definition/PicaMobileProtocol";
import type { PicaMobileAuthOutcome } from "./PicaMobileAuthenticator";
import type { PicaMobileClientMessage } from "./PicaMobileMessages";

/** A controlled double standing in for a payload whose content the test does not read. */
function stub<T>(value: unknown): T {
  return value as T;
}

function frame(
  type: unknown,
  payload: unknown = {},
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    version: 1,
    requestId: "r1",
    type,
    payload,
    ...extra,
  });
}

describe("parsePicaMobileMessage envelope", () => {
  it("rejects text that is not a JSON object", () => {
    for (const text of ["{", "[]", "null", "5"]) {
      expect(parsePicaMobileMessage(text)).toEqual({
        ok: false,
        rejection: {
          code: "invalid_message",
          message: "A message must be a JSON object.",
          requestId: null,
        },
      });
    }
  });

  it("rejects a version that is not an integer", () => {
    for (const version of ["1", 1.5]) {
      expect(
        parsePicaMobileMessage(JSON.stringify({ version, requestId: "r1" })),
      ).toMatchObject({
        ok: false,
        rejection: { code: "invalid_message", requestId: "r1" },
      });
    }
  });

  it("names the supported versions for an unsupported one", () => {
    expect(
      parsePicaMobileMessage(JSON.stringify({ version: 99, requestId: "r1" })),
    ).toMatchObject({
      ok: false,
      rejection: {
        code: "unsupported_version",
        message: "Protocol version 99 is not supported.",
        requestId: "r1",
        supportedVersions: [1],
      },
    });
  });

  it("requires a request id and a type", () => {
    expect(
      parsePicaMobileMessage(JSON.stringify({ version: 1, type: "ping" })),
    ).toMatchObject({
      ok: false,
      rejection: { code: "invalid_message", requestId: null },
    });
    expect(
      parsePicaMobileMessage(JSON.stringify({ version: 1, requestId: "r1" })),
    ).toMatchObject({
      ok: false,
      rejection: { code: "invalid_message", requestId: "r1" },
    });
  });

  it("requires an object payload", () => {
    expect(parsePicaMobileMessage(frame("ping", [1]))).toMatchObject({
      ok: false,
      rejection: {
        message: 'The field "payload" must be an object.',
        requestId: "r1",
      },
    });
  });

  it("rejects an unknown type", () => {
    expect(parsePicaMobileMessage(frame("nothing"))).toMatchObject({
      ok: false,
      rejection: { code: "unknown_type", requestId: "r1" },
    });
  });
});

describe("parsePicaMobileMessage payloads", () => {
  it("reads the messages with their own payloads", () => {
    const valid: [string, unknown][] = [
      ["auth", { method: "session", token: "abc" }],
      ["avatar_get", { version: "v1" }],
      ["plans_sync", { since: null }],
      ["plan_get", { planId: "p1", flow: true }],
      [
        "plan_run_control",
        { planId: "p1", runId: "u1", action: "pause", expectedRevision: 0 },
      ],
    ];

    for (const [type, payload] of valid) {
      expect(parsePicaMobileMessage(frame(type, payload))).toEqual({
        ok: true,
        message: { type, requestId: "r1", payload },
      });
    }
  });

  it("reads messages without a payload", () => {
    for (const type of ["ping", "dashboard_get"]) {
      expect(parsePicaMobileMessage(frame(type))).toEqual({
        ok: true,
        message: { type, requestId: "r1" },
      });
    }
  });

  it("rejects a payload that does not fit its message", () => {
    const types = [
      "auth",
      "avatar_get",
      "plans_sync",
      "plan_get",
      "plan_run_control",
      "chat_send",
      "conversation_send",
      "speech_chunk",
      "calendar_event_save",
      "notification_unregister",
    ];

    for (const type of types) {
      expect(parsePicaMobileMessage(frame(type))).toMatchObject({
        ok: false,
        rejection: { requestId: "r1" },
      });
    }
  });

  it("ignores extra fields of an empty payload", () => {
    expect(parsePicaMobileMessage(frame("ping", { extra: 1 })).ok).toBe(true);
  });
});

describe("parsePicaMobileMessage with an empty-payload schema that refuses", () => {
  afterEach(() => {
    vi.doUnmock("@/definition/PicaMobileProtocol");
    vi.resetModules();
  });

  it("rejects a ping and a dashboard_get whose payload fails the schema", async () => {
    vi.resetModules();
    vi.doMock("@/definition/PicaMobileProtocol", async (importOriginal) => ({
      ...(await importOriginal<typeof Protocol>()),
      picaMobilePingPayloadSchema: z.never(),
      picaMobileDashboardGetPayloadSchema: z.never(),
    }));

    const { parsePicaMobileMessage: parse } =
      await import("./PicaMobileMessages");

    for (const type of ["ping", "dashboard_get"]) {
      expect(parse(frame(type))).toMatchObject({
        ok: false,
        rejection: {
          code: "invalid_message",
          message: `The payload of "${type}" must be an object.`,
          requestId: "r1",
        },
      });
    }
  });
});

it("reads a chat request", () => {
  expect(parsePicaMobileMessage(frame("chat_sessions"))).toMatchObject({
    ok: true,
    message: { type: "chat_sessions", requestId: "r1" },
  });
});

it("reads a conversation request", () => {
  expect(parsePicaMobileMessage(frame("conversations_list"))).toMatchObject({
    ok: true,
    message: { type: "conversations_list", requestId: "r1" },
  });
});

it("hands the notification, speech and calendar types to their readers", () => {
  expect(
    parsePicaMobileMessage(frame("notification_settings_get")),
  ).toMatchObject({ ok: true });
  expect(parsePicaMobileMessage(frame("speech_config_get"))).toMatchObject({
    ok: true,
  });
  expect(parsePicaMobileMessage(frame("calendar_targets"))).toMatchObject({
    ok: true,
  });
});

describe("isPicaMobileConversationMessage", () => {
  it("tells conversation requests from other messages", () => {
    expect(
      isPicaMobileConversationMessage(
        stub<PicaMobileClientMessage>({ type: "voice_cancel" }),
      ),
    ).toBe(true);
    expect(
      isPicaMobileConversationMessage(
        stub<PicaMobileClientMessage>({ type: "ping" }),
      ),
    ).toBe(false);
  });
});

describe("describePicaMobileAuthenticationFailure", () => {
  function failure(
    outcome: Record<string, unknown>,
  ): ReturnType<typeof describePicaMobileAuthenticationFailure> {
    return describePicaMobileAuthenticationFailure(
      "r1",
      stub<Extract<PicaMobileAuthOutcome, { ok: false }>>({
        ok: false,
        ...outcome,
      }),
    );
  }

  it("reports the wait after too many attempts", () => {
    expect(
      failure({ reason: "tooManyAttempts", retryAfterSeconds: 30 }),
    ).toMatchObject({
      code: "too_many_attempts",
      requestId: "r1",
      retryAfterSeconds: 30,
    });
  });

  it("leaves the wait out when it is unknown", () => {
    expect(failure({ reason: "tooManyAttempts" })).not.toHaveProperty(
      "retryAfterSeconds",
    );
  });

  it("asks for a password change", () => {
    expect(failure({ reason: "passwordChangeRequired" })).toMatchObject({
      code: "password_change_required",
      requestId: "r1",
    });
  });

  it("reports invalid credentials otherwise", () => {
    expect(failure({ reason: "invalidCredentials" })).toMatchObject({
      code: "authentication_failed",
      message: "The credentials are not valid.",
    });
  });
});

describe("encoders", () => {
  it("encodes an error with only the hints that are set", () => {
    expect(
      JSON.parse(
        encodePicaMobileError({
          code: stub("invalid_message"),
          message: "m",
          requestId: null,
        }),
      ),
    ).toEqual({
      version: 1,
      type: "error",
      requestId: null,
      payload: { code: "invalid_message", message: "m" },
    });
    expect(
      JSON.parse(
        encodePicaMobileError({
          code: stub("rate_limited"),
          message: "m",
          requestId: "r1",
          supportedVersions: [1],
          retryAfterSeconds: 5,
          currentRevision: 7,
        }),
      ).payload,
    ).toEqual({
      code: "rate_limited",
      message: "m",
      supportedVersions: [1],
      retryAfterSeconds: 5,
      currentRevision: 7,
    });
  });

  it("encodes the answers with the version, type and request id", () => {
    const payload = { value: 1 };
    const frames = [
      [encodePicaMobileConnected("r1", stub(payload)), "connected"],
      [encodePicaMobileDashboard("r1", stub(payload)), "dashboard"],
      [encodePicaMobileAvatar("r1", stub(payload)), "avatar"],
      [encodePicaMobilePlans("r1", stub(payload)), "plans"],
      [encodePicaMobilePlan("r1", stub(payload)), "plan"],
      [
        encodePicaMobilePlanRunControlled("r1", stub(payload)),
        "plan_run_controlled",
      ],
    ] as const;

    for (const [text, type] of frames) {
      expect(JSON.parse(text)).toEqual({
        version: 1,
        type,
        requestId: "r1",
        payload,
      });
    }

    expect(
      JSON.parse(encodePicaMobilePlans(null, stub(payload))).requestId,
    ).toBe(null);
  });

  it("encodes a pong with the server time", () => {
    expect(JSON.parse(encodePicaMobilePong("r1", new Date(0))).payload).toEqual(
      { serverTime: "1970-01-01T00:00:00.000Z" },
    );
  });

  it("spreads chat and conversation answers into the frame", () => {
    const answer = { type: "x", payload: { a: 1 } };

    expect(JSON.parse(encodePicaMobileChat("r1", stub(answer)))).toEqual({
      version: 1,
      requestId: "r1",
      ...answer,
    });
    expect(
      JSON.parse(encodePicaMobileConversation(null, stub(answer))),
    ).toEqual({ version: 1, requestId: null, ...answer });
  });
});
