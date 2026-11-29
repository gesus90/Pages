import { beforeEach, expect, it, vi } from "vitest";

import { AgentImageError } from "@/backend/error/AgentImageError";

import { AgentImageGeneration } from "./AgentImageGeneration";

import type { AgentImageRequest } from "./AgentImageGeneration";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  route: vi.fn(),
  isOwn: vi.fn(),
  isReleased: vi.fn(),
  hasKey: vi.fn(),
  readKey: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentProviderKeys", () => ({
  generationRoute: mocks.route,
  isOwnOpenCodeKey: mocks.isOwn,
  isReleasedGenerationModel: mocks.isReleased,
  AgentProviderKeys: class {
    public hasKey = mocks.hasKey;
    public readKey = mocks.readKey;
  },
}));

const connection = { id: "c1", provider: "openrouter" };
const request = {
  employee: { userId: "agent", access: "standard" },
  assignment: { connection, model: "img" },
  prompt: "a cat",
  count: 2,
  templates: [],
  signal: new AbortController().signal,
} as unknown as AgentImageRequest;

const png = { mimeType: "image/png", data: "x" };

function setup(
  options: {
    readonly catalog?: readonly Record<string, unknown>[];
    readonly models?: () => Promise<readonly Record<string, unknown>[]>;
    readonly record?: () => Promise<void>;
  } = {},
): {
  readonly generation: AgentImageGeneration;
  readonly generate: ReturnType<typeof vi.fn>;
  readonly record: ReturnType<typeof vi.fn>;
} {
  const generate = vi.fn();
  const record = vi.fn(options.record ?? (() => Promise.resolve()));
  const catalog = options.catalog ?? [
    { id: "img", name: "Image Model", outputModalities: ["text", "image"] },
  ];
  const generation = new AgentImageGeneration({
    connections: {
      catalogs: () => ({ find: () => Promise.resolve({ models: catalog }) }),
    },
    models: { models: options.models ?? (() => Promise.resolve([])) },
    store: { activity: () => ({ record }) },
    clients: { openrouter: { generate }, google_ai_studio: { generate } },
  } as unknown as ConstructorParameters<typeof AgentImageGeneration>[0]);
  return { generation, generate, record };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.route.mockReturnValue({ provider: "openrouter", model: "m" });
  mocks.hasKey.mockResolvedValue(true);
  mocks.readKey.mockResolvedValue("key");
  mocks.isReleased.mockReturnValue(true);
});

it("can generate with an image model and a key", async () => {
  const { generation } = setup();

  expect(await generation.capability(request)).toEqual({
    canGenerate: true,
    modelName: "Image Model",
  });
});

it("names the model by its ID when the catalog does not list it", async () => {
  const { generation } = setup({ catalog: [] });

  expect(await generation.capability(request)).toMatchObject({
    canGenerate: false,
    modelName: "img",
    reason: "no_image_output",
  });
});

it("refuses a listed model without image output", async () => {
  const { generation } = setup({ catalog: [{ id: "img", name: "Text" }] });

  expect(await generation.capability(request)).toMatchObject({
    reason: "no_image_output",
    alternatives: [],
  });
});

it("tells a missing interface from an own key without a route", async () => {
  const { generation } = setup();
  mocks.route.mockReturnValue(null);
  mocks.isOwn.mockReturnValueOnce(false).mockReturnValueOnce(true);

  const first = await generation.capability(request);
  const second = await generation.capability(request);

  expect(first).toMatchObject({ reason: "no_image_interface" });
  expect(second).toMatchObject({ reason: "no_key" });
});

it("refuses without a stored key and lists the alternatives", async () => {
  const { generation } = setup({
    models: () =>
      Promise.resolve([
        {
          name: "Same",
          provider: "openrouter",
          connectionId: "c1",
          model: "img",
          isImageOutputCapable: true,
        },
        {
          name: "Sibling",
          provider: "openrouter",
          connectionId: "c1",
          model: "z",
          isImageOutputCapable: true,
        },
        {
          name: "Plain",
          provider: "openrouter",
          connectionId: "c2",
          model: "p",
          isImageOutputCapable: false,
        },
        {
          name: "Good",
          modelName: "Good Name",
          connectionName: "Main",
          provider: "openrouter",
          connectionId: "c2",
          model: "g",
          isImageOutputCapable: true,
        },
        {
          name: "Other",
          provider: "google_ai_studio",
          connectionId: "c3",
          model: "o",
          isImageOutputCapable: true,
        },
        {
          name: "Unreleased",
          provider: "openrouter",
          connectionId: "c4",
          model: "u",
          isImageOutputCapable: true,
        },
      ]),
  });
  mocks.hasKey.mockResolvedValue(false);
  mocks.isReleased.mockImplementation(
    (model: { name: string }) => model.name !== "Unreleased",
  );
  mocks.route.mockImplementation((entry: { provider: string }) =>
    entry.provider === "google_ai_studio"
      ? null
      : { provider: "openrouter", model: "m" },
  );

  const result = await generation.capability(request);

  expect(result).toMatchObject({ reason: "no_key" });
  expect(result.canGenerate ? [] : result.alternatives).toEqual([
    "Sibling (openrouter)",
    "Good Name (Main)",
  ]);
});

it("answers without hints when the models cannot be read", async () => {
  const { generation } = setup({
    models: () => Promise.reject(new Error("down")),
  });
  mocks.hasKey.mockResolvedValue(false);

  const result = await generation.capability(request);

  expect(result).toMatchObject({ reason: "no_key", alternatives: [] });
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("generates one image per call and records the cost", async () => {
  const { generation, generate, record } = setup();
  generate
    .mockResolvedValueOnce({ images: [png], text: "", costUsd: 0.5 })
    .mockResolvedValueOnce({
      images: [png, { mimeType: "text/plain", data: "y" }],
      text: "made",
      costUsd: 0.25,
    });

  const result = await generation.generate({
    ...request,
    aspectRatio: "16:9",
  });

  expect(result).toEqual({
    images: [png, png],
    text: "made",
    costUsd: 0.75,
    modelName: "Image Model",
  });
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({ apiKey: "key", aspectRatio: "16:9" }),
  );
  expect(record).toHaveBeenCalledWith(
    "agent",
    expect.objectContaining({
      kind: "image",
      cost: { state: "known", amount: 0.75, isEstimated: false },
    }),
  );
});

it("records an unknown cost and keeps going when recording fails", async () => {
  const { generation, generate } = setup({
    record: () => Promise.reject(new Error("db")),
  });
  generate.mockResolvedValue({ images: [png], text: "", costUsd: null });

  const result = await generation.generate({ ...request, count: 1 });

  expect(result.costUsd).toBeNull();
  expect(result.text).toBe("");
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("records an unknown cost state", async () => {
  const { generation, generate, record } = setup();
  generate.mockResolvedValue({ images: [png], text: "", costUsd: null });

  await generation.generate({ ...request, count: 1 });

  expect(record).toHaveBeenCalledWith(
    "agent",
    expect.objectContaining({
      cost: { state: "unknown", amount: null, isEstimated: false },
    }),
  );
});

it("refuses when the model cannot generate", async () => {
  const { generation } = setup({ catalog: [] });

  await expect(generation.generate(request)).rejects.toMatchObject({
    code: "no_image_output",
  });
});

it("refuses when the key cannot be read or the route vanished", async () => {
  const { generation } = setup();
  mocks.readKey.mockResolvedValueOnce(null);

  await expect(generation.generate(request)).rejects.toMatchObject({
    code: "no_key",
  });

  mocks.route
    .mockReturnValueOnce({ provider: "openrouter", model: "m" })
    .mockReturnValueOnce(null);
  await expect(generation.generate(request)).rejects.toBeInstanceOf(
    AgentImageError,
  );
});

it("fails with the text of the model when no image comes back", async () => {
  const { generation, generate } = setup();
  generate.mockResolvedValue({ images: [], text: "sorry", costUsd: null });

  await expect(generation.generate(request)).rejects.toMatchObject({
    code: "no_images",
    detail: "sorry",
  });
});

it("counts a cost the provider left out as zero", async () => {
  const { generation, generate } = setup();
  generate.mockResolvedValue({ images: [png], text: "" });

  const result = await generation.generate({ ...request, count: 1 });

  expect(result.costUsd).toBe(0);
});
