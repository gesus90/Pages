import { beforeEach, expect, it, vi } from "vitest";

import { readPicaInvocationFile } from "./PicaInvocationFile";
import { invokePicaNativeTool, invokePicaTool } from "./PicaToolClient";

import type { PicaToolClientBinding } from "./PicaToolClient";

vi.mock("./PicaInvocationFile", () => ({ readPicaInvocationFile: vi.fn() }));
vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(async () => undefined),
}));

const binding: PicaToolClientBinding = {
  descriptorFile: "/workspace/.pica-x/invocation.json",
  expectedUrl: "http://127.0.0.1:1/tool",
};
const fetchDouble = vi.fn<typeof fetch>();
const signal = new AbortController().signal;

function respond(body: string | null, status = 200): void {
  fetchDouble.mockResolvedValueOnce(new Response(body, { status }));
}

beforeEach(() => {
  fetchDouble.mockReset();
  vi.stubGlobal("fetch", fetchDouble);
  vi.mocked(readPicaInvocationFile).mockReset();
  vi.mocked(readPicaInvocationFile).mockReturnValue({
    authorization: "Bearer token",
    url: binding.expectedUrl,
  });
});

it("posts a catalog request with the descriptor credentials", async () => {
  respond('{"tools":[]}');
  const input = '{"action":"catalog"}';
  await expect(invokePicaTool(binding, input, signal)).resolves.toBe(
    '{"tools":[]}',
  );
  expect(readPicaInvocationFile).toHaveBeenCalledWith(
    binding.descriptorFile,
    binding.expectedUrl,
  );
  expect(fetchDouble).toHaveBeenCalledWith(
    binding.expectedUrl,
    expect.objectContaining({
      body: input,
      headers: {
        Authorization: "Bearer token",
        "Content-Type": "application/json",
      },
      method: "POST",
      redirect: "error",
    }),
  );
});

it("accepts a valid tool call", async () => {
  respond("{}");
  await expect(
    invokePicaTool(
      binding,
      '{"action":"call","name":"read_page","arguments":{}}',
      signal,
    ),
  ).resolves.toBe("{}");
});

it("rejects malformed requests before any network use", async () => {
  const rejected = async (input: string): Promise<unknown> =>
    invokePicaTool(binding, input, signal).catch((error: unknown) => {
      if (error instanceof Error) return error.message;
      throw error;
    });
  await expect(rejected("x".repeat(1024 * 1024 + 1))).resolves.toBe(
    "REQUEST_TOO_LARGE",
  );
  for (const input of [
    "[]",
    "null",
    "1",
    '{"action":"catalog","extra":1}',
    '{"action":"call","name":"bad name"}',
    '{"action":"call","name":5}',
    '{"action":"call","name":"a","other":1}',
    '{"action":"other"}',
    '{"action":"native_call","name":"a"}',
  ])
    await expect(rejected(input)).resolves.toBe("INVALID_REQUEST");
  expect(fetchDouble).not.toHaveBeenCalled();
});

it("rejects invalid responses", async () => {
  const input = '{"action":"catalog"}';
  for (const body of ["[]", "null", '{"images":[]}', "1"]) {
    respond(body);
    await expect(invokePicaTool(binding, input, signal)).rejects.toThrow(
      "INVALID_RESPONSE",
    );
  }
  respond(null);
  await expect(invokePicaTool(binding, input, signal)).rejects.toThrow();
});

it("rejects failing and oversized responses", async () => {
  const input = '{"action":"catalog"}';
  respond("{}", 500);
  await expect(invokePicaTool(binding, input, signal)).rejects.toThrow(
    "TOOL_HTTP_500",
  );
  respond("a".repeat(1024 * 1024 + 1));
  await expect(invokePicaTool(binding, input, signal)).rejects.toThrow(
    "RESPONSE_TOO_LARGE",
  );
});

it("retries only the explicit pending response", async () => {
  respond('{"error":"TURN_PENDING"}', 409);
  respond("{}");
  await expect(
    invokePicaTool(binding, '{"action":"catalog"}', signal),
  ).resolves.toBe("{}");
  expect(fetchDouble).toHaveBeenCalledTimes(2);
});

it("rejects any other conflict", async () => {
  for (const body of ["1", "null", "{}", '{"error":"OTHER"}']) {
    respond(body, 409);
    await expect(
      invokePicaTool(binding, '{"action":"catalog"}', signal),
    ).rejects.toThrow("TOOL_HTTP_409");
  }
});

it("stops when the caller aborted", async () => {
  await expect(
    invokePicaTool(binding, '{"action":"catalog"}', AbortSignal.abort()),
  ).rejects.toThrow();
  expect(fetchDouble).not.toHaveBeenCalled();
});

it("invokes a native tool and drops attachments", async () => {
  respond('{"ok":true,"result":"r","error":null,"attachments":[1]}');
  await expect(
    invokePicaNativeTool(
      binding,
      { arguments: { a: 1 }, name: "read" },
      signal,
    ),
  ).resolves.toEqual({ error: null, ok: true, result: "r" });
  expect(fetchDouble.mock.calls[0]?.[1]?.body).toBe(
    '{"action":"native_call","name":"read","arguments":{"a":1}}',
  );
});

it("gives the waiting chat tool a longer deadline", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  respond('{"ok":false,"result":null,"error":"E"}');
  await invokePicaNativeTool(
    binding,
    { arguments: {}, name: "chat_send" },
    signal,
  );
  respond('{"ok":false,"result":null,"error":"E"}');
  await invokePicaNativeTool(binding, { arguments: {}, name: "other" }, signal);
  expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([
    11 * 60_000,
    15_000,
  ]);
  timeout.mockRestore();
});

it("rejects a native response that is no object", async () => {
  for (const body of ["[]", "null", "1"]) {
    respond(body);
    await expect(
      invokePicaNativeTool(binding, { arguments: {}, name: "read" }, signal),
    ).rejects.toThrow("INVALID_RESPONSE");
  }
});
