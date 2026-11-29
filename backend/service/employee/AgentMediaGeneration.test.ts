import { beforeEach, expect, it, vi } from "vitest";

import { AgentMediaGeneration } from "./AgentMediaGeneration";

import type {
  AgentMediaGenerationDependencies,
  AgentMediaRequest,
  AgentMediaRound,
} from "./AgentMediaGeneration";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  route: vi.fn(),
  ownKey: vi.fn(),
  released: vi.fn(),
  hasKey: vi.fn(),
  readKey: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentProviderKeys", () => ({
  AgentProviderKeys: class {
    public hasKey = mocks.hasKey;
    public readKey = mocks.readKey;
  },
  generationRoute: mocks.route,
  isOwnOpenCodeKey: mocks.ownKey,
  isReleasedGenerationModel: mocks.released,
}));

const connection = { id: "c1", provider: "openrouter", cliAccountLabel: null };
const route = { provider: "openrouter", model: "m-real" };

interface Setup {
  media: AgentMediaGeneration;
  generate: ReturnType<typeof vi.fn>;
  record: ReturnType<typeof vi.fn>;
  models: ReturnType<typeof vi.fn>;
}

function setup(
  options: {
    catalog?: { id: string; name?: string; outputModalities?: string[] }[];
    kinds?: string[];
    answer?: unknown;
  } = {},
): Setup {
  const generate = vi.fn().mockResolvedValue(
    options.answer ?? {
      media: [{ mimeType: "video/mp4" }],
      text: "t",
      costUsd: 0.5,
    },
  );
  const record = vi.fn().mockResolvedValue(undefined);
  const models = vi.fn().mockResolvedValue([]);
  const dependencies = {
    connections: {
      catalogs: () => ({
        find: async () => ({
          models: options.catalog ?? [
            { id: "m1", name: "Model One", outputModalities: ["video"] },
          ],
        }),
      }),
    },
    models: { models },
    store: { activity: () => ({ record }) },
    clients: {
      openrouter: { kinds: options.kinds ?? ["video", "audio"], generate },
    },
  } as unknown as AgentMediaGenerationDependencies;
  return {
    media: new AgentMediaGeneration(dependencies),
    generate,
    record,
    models,
  };
}

function round(kind: "video" | "audio" = "video"): AgentMediaRound {
  return {
    employee: { userId: "a1", access: "standard" },
    assignment: { connection, model: "m1" },
    kind,
  } as unknown as AgentMediaRound;
}

function request(extra: Partial<AgentMediaRequest> = {}): AgentMediaRequest {
  return {
    ...round(),
    prompt: "p",
    signal: new AbortController().signal,
    ...extra,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.route.mockReturnValue(route);
  mocks.ownKey.mockReturnValue(false);
  mocks.released.mockReturnValue(true);
  mocks.hasKey.mockResolvedValue(true);
  mocks.readKey.mockResolvedValue("key");
});

it("can generate with a model that outputs the kind", async () => {
  expect(await setup().media.capability(round())).toEqual({
    canGenerate: true,
    modelName: "Model One",
  });
});

it("refuses a model the catalog does not list or that has no such output", async () => {
  const unlisted = await setup({ catalog: [] }).media.capability(round());
  const wrongKind = await setup().media.capability(round("audio"));

  expect(unlisted).toEqual({
    canGenerate: false,
    modelName: "m1",
    reason: "no_media_output",
    alternatives: [],
  });
  expect(wrongKind).toMatchObject({
    reason: "no_media_output",
    modelName: "Model One",
  });
});

it("refuses without a route, a client or a key", async () => {
  mocks.route.mockReturnValue(null);
  expect(await setup().media.capability(round())).toMatchObject({
    reason: "no_media_interface",
  });
  mocks.ownKey.mockReturnValue(true);
  expect(await setup().media.capability(round())).toMatchObject({
    reason: "no_key",
  });
  mocks.route.mockReturnValue(route);
  expect(
    await setup({ kinds: ["audio"] }).media.capability(round()),
  ).toMatchObject({ reason: "no_media_interface" });
  mocks.hasKey.mockResolvedValue(false);
  expect(await setup().media.capability(round())).toMatchObject({
    reason: "no_key",
  });
});

it("names released alternatives that can output the kind", async () => {
  const doubles = setup({ kinds: ["audio"] });
  mocks.hasKey.mockResolvedValue(false);
  const model = (extra: Record<string, unknown>): Record<string, unknown> => ({
    isVideoOutputCapable: true,
    isAudioOutputCapable: true,
    connectionId: "c2",
    model: "x",
    provider: "openrouter",
    name: "N",
    ...extra,
  });
  doubles.models.mockResolvedValue([
    model({ modelName: "Alpha", connectionName: "Conn" }),
    model({ name: "Beta" }),
    model({ isAudioOutputCapable: false }),
    model({ isVideoOutputCapable: false, modelName: "Gamma" }),
    model({ connectionId: "c1", model: "m1" }),
    model({ model: "unrouted" }),
  ]);
  mocks.route.mockImplementation((connectionArgument: unknown, id: string) =>
    id === "unrouted" ? null : route,
  );
  mocks.released.mockImplementation(
    (entry: { modelName?: string }) => entry.modelName !== "Gamma",
  );

  const result = await doubles.media.capability(round("audio"));

  expect(result).toMatchObject({
    canGenerate: false,
    alternatives: ["Alpha (Conn)", "Beta (openrouter)"],
  });
});

it("skips alternatives that lack the client or release", async () => {
  const doubles = setup({ kinds: ["audio"] });
  mocks.hasKey.mockResolvedValue(false);
  doubles.models.mockResolvedValue([
    {
      isVideoOutputCapable: true,
      connectionId: "c2",
      model: "x",
      provider: "openrouter",
      name: "N",
    },
    {
      isVideoOutputCapable: true,
      connectionId: "c2",
      model: "y",
      provider: "openrouter",
      name: "O",
    },
  ]);
  mocks.released.mockImplementation(
    (entry: { model: string }) => entry.model === "x",
  );

  const result = await doubles.media.capability(round());

  expect(result).toMatchObject({ alternatives: [] });
});

it("returns no alternatives when the model list fails", async () => {
  const doubles = setup({ catalog: [] });
  doubles.models.mockRejectedValue(new Error("down"));

  expect(await doubles.media.capability(round())).toMatchObject({
    alternatives: [],
  });
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("generates a video with the optional parameters", async () => {
  const doubles = setup();

  const result = await doubles.media.generate(
    request({ aspectRatio: "16:9", durationSeconds: 5, voice: "v" }),
  );

  expect(result).toEqual({
    media: { mimeType: "video/mp4" },
    text: "t",
    costUsd: 0.5,
    modelName: "Model One",
  });
  expect(doubles.generate).toHaveBeenCalledWith(
    expect.objectContaining({
      apiKey: "key",
      model: "m-real",
      kind: "video",
      aspectRatio: "16:9",
      durationSeconds: 5,
      voice: "v",
    }),
  );
  expect(doubles.record).toHaveBeenCalledWith(
    "a1",
    expect.objectContaining({
      kind: "video",
      cost: { state: "known", amount: 0.5, isEstimated: false },
    }),
  );
});

it("generates a sound without optional parameters and records an unknown cost", async () => {
  const doubles = setup({
    catalog: [{ id: "m1", outputModalities: ["audio"] }],
    answer: { media: [{ mimeType: "audio/wav" }], text: "", costUsd: null },
  });

  const result = await doubles.media.generate(request({ ...round("audio") }));

  expect(result.modelName).toBe("m1");
  expect(doubles.generate.mock.calls[0]?.[0]).not.toHaveProperty("aspectRatio");
  expect(doubles.generate.mock.calls[0]?.[0]).not.toHaveProperty(
    "durationSeconds",
  );
  expect(doubles.generate.mock.calls[0]?.[0]).not.toHaveProperty("voice");
  expect(doubles.record).toHaveBeenCalledWith(
    "a1",
    expect.objectContaining({
      cost: { state: "unknown", amount: null, isEstimated: false },
    }),
  );
});

it("fails when the model cannot generate", async () => {
  mocks.hasKey.mockResolvedValue(false);

  await expect(setup().media.generate(request())).rejects.toMatchObject({
    code: "no_key",
  });
});

it("fails without a route or key at generation", async () => {
  mocks.route.mockReturnValueOnce(route).mockReturnValueOnce(null);
  await expect(setup().media.generate(request())).rejects.toMatchObject({
    code: "no_key",
  });

  mocks.readKey.mockResolvedValue(null);
  await expect(setup().media.generate(request())).rejects.toMatchObject({
    code: "no_key",
  });
});

it("fails when no file came back, still recording the call", async () => {
  const doubles = setup({
    answer: {
      media: [{ mimeType: "text/plain" }],
      text: "sorry",
      costUsd: null,
    },
  });

  await expect(doubles.media.generate(request())).rejects.toMatchObject({
    code: "no_media",
    detail: "sorry",
  });
  expect(doubles.record.mock.calls[0]?.[1]).toMatchObject({
    detail: '{"count":0,"model":"Model One"}',
  });
});

it("keeps the file when the cost cannot be recorded", async () => {
  const doubles = setup();
  doubles.record.mockRejectedValue(new Error("db"));

  await expect(doubles.media.generate(request())).resolves.toMatchObject({
    text: "t",
  });
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});
