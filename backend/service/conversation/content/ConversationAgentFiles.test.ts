import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  AGENT_FILE_ROOTS,
  agentSelectionText,
  ConversationAgentFiles,
  refusedFileLine,
} from "./ConversationAgentFiles";
import { inspectModelFile } from "./ConversationModelFiles";
import { inspectWebPackage } from "./ConversationWebPackageFiles";

import type { AgentFile } from "./ConversationAgentFiles";
import type { InspectedWebPackage } from "./ConversationWebPackageFiles";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./ConversationModelFiles", () => ({ inspectModelFile: vi.fn() }));
vi.mock("./ConversationWebPackageFiles", () => ({
  inspectWebPackage: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

let base = "";
let home = "";
let files = new ConversationAgentFiles({ home: "" });

async function place(
  relative: string,
  content: Buffer | string = "x",
): Promise<string> {
  const target = path.join(home, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

beforeAll(async () => {
  const parent = pagesTempDirectory("conversation-agent-files-test");
  await mkdir(parent, { recursive: true });
  base = await mkdtemp(path.join(parent, "run-"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

beforeEach(async () => {
  home = await mkdtemp(path.join(base, "home-"));
  files = new ConversationAgentFiles({ home });
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(inspectModelFile).mockReset();
  vi.mocked(inspectWebPackage).mockReset();
});

it("lists the allowed roots", () => {
  expect(AGENT_FILE_ROOTS.map((root) => root.depth)).toEqual([1, 0]);
});

it("builds the text of an answer from its lines", () => {
  const lines = ["a", "![x](file:/f)", "![y](file:/g)", "b"];
  const attached = { lineIndex: 1 };
  const failed = { lineIndex: 2 };
  expect(
    agentSelectionText({
      lines,
      files: doubleOf<AgentFile[]>([attached, failed]),
    }),
  ).toBe("a\nb");
  expect(
    agentSelectionText(
      { lines, files: doubleOf<AgentFile[]>([attached, failed]) },
      doubleOf<AgentFile[]>([failed]),
    ),
  ).toBe(
    "a\n![y](file:/g) (Datei nicht angehängt: Speichern fehlgeschlagen)\nb",
  );
  expect(refusedFileLine("x  ", "notFound")).toBe(
    "x (Datei nicht angehängt: Datei nicht gefunden)",
  );
});

it("uses the home directory of the process by default", async () => {
  const defaults = new ConversationAgentFiles();
  expect(await defaults.inspect("/does/not/exist/at/all")).toBe("notFound");
});

it("attaches a file of a Pica session directory and of Results", async () => {
  const session = await place(".pages/pica-sessions/s1/Report.PNG", "png");
  const result = await place("Results/note.md", "# hi");
  const selection = await files.select(
    `Text\n![a](file:${session})\n![b](file://${result})`,
  );
  expect(selection.files.map((file) => file.name)).toEqual([
    "Report.PNG",
    "note.md",
  ]);
  expect(selection.files[0]).toMatchObject({
    mimeType: "image/png",
    sizeBytes: 3,
    lineIndex: 1,
  });
  expect(selection.files[1]?.mimeType).toBe("text/markdown");
  expect(selection.text).toBe("Text");
  const chunks: Uint8Array[] = [];
  for await (const chunk of files.open(selection.files[1])) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("# hi");
});

it("attaches a file once and refuses lines beyond ten files", async () => {
  const first = await place("Results/f0.txt");
  const lines = [`![d](file:${first})`, `![d](file:${first})`];
  for (let index = 1; index <= 10; index += 1) {
    const target = await place(`Results/f${String(index)}.txt`);
    lines.push(`![d](file:${target})`);
  }
  const selection = await files.select(lines.join("\n"));
  expect(selection.files).toHaveLength(10);
  expect(selection.text).toContain("höchstens 10 Anhänge je Nachricht");
});

it("leaves lines inside code blocks untouched", async () => {
  const target = await place("Results/a.txt");
  const text = `\`\`\`\n![d](file:${target})\n\`\`\`\n~~~\nplain\n~~~`;
  const selection = await files.select(text);
  expect(selection.files).toEqual([]);
  expect(selection.text).toBe(text);
});

it("decodes percent-encoded paths and keeps broken ones", async () => {
  const target = await place("Results/with space.txt");
  const encoded = target.replace(" ", "%20");
  expect(await files.inspect(encoded)).toMatchObject({
    name: "with space.txt",
  });
  expect(await files.inspect("/Results/%E0%A4%A")).toBe("notFound");
  expect(await files.inspect("/Results/plain-missing")).toBe("notFound");
});

it("refuses places and names that hold credentials", async () => {
  const cases = [
    "Agents/a/x.txt",
    ".ssh/id.txt",
    ".gnupg/x.txt",
    ".config/pages-mcp/x.txt",
    ".pages/pages.toml",
    "Results/.env",
    "Results/key.PEM",
    "Results/a.jks",
  ];
  for (const relative of cases)
    expect(await files.inspect(await place(relative))).toBe("credentials");
  expect(await files.inspect(await place("Results/x.env.txt"))).toMatchObject({
    name: "x.env.txt",
  });
  expect(await files.inspect(await place("Results/y.toml"))).toMatchObject({
    name: "y.toml",
  });
});

it("refuses an env file with a suffix but not the example", async () => {
  expect(await files.inspect(await place("Results/.env.local"))).toBe(
    "credentials",
  );
  expect(await files.inspect(await place("Results/.env.example"))).toBe(
    "notAllowed",
  );
});

it("follows symbolic links before it decides", async () => {
  const outside = path.join(base, `outside-${path.basename(home)}`);
  await mkdir(path.join(outside, "agents"), { recursive: true });
  await writeFile(path.join(outside, "agents", "k.txt"), "x");
  await symlink(path.join(outside, "agents"), path.join(home, "Agents"));
  expect(await files.inspect(path.join(outside, "agents", "k.txt"))).toBe(
    "credentials",
  );
  await mkdir(path.join(outside, "pages"), { recursive: true });
  await writeFile(path.join(outside, "pages", "c.toml"), "x");
  await symlink(path.join(outside, "pages"), path.join(home, ".pages"));
  expect(await files.inspect(path.join(outside, "pages", "c.toml"))).toBe(
    "credentials",
  );
  await mkdir(path.join(outside, "results"), { recursive: true });
  await writeFile(path.join(outside, "results", "ok.txt"), "x");
  await symlink(path.join(outside, "results"), path.join(home, "Results"));
  expect(
    await files.inspect(path.join(home, "Results", "ok.txt")),
  ).toMatchObject({ name: "ok.txt" });
  expect(
    await files.inspect(path.join(outside, "results", "ok.txt")),
  ).toMatchObject({
    name: "ok.txt",
  });
  await symlink(
    path.join(home, "Agents", "k.txt"),
    path.join(outside, "results", "link.txt"),
  );
  expect(await files.inspect(path.join(home, "Results", "link.txt"))).toBe(
    "credentials",
  );
  await rm(outside, { recursive: true, force: true });
});

it("refuses files outside the allowed places", async () => {
  expect(await files.inspect(await place("other/x.txt"))).toBe("notAllowed");
  expect(await files.inspect(await place(".pages/pica-sessions/x.txt"))).toBe(
    "notAllowed",
  );
  expect(await files.inspect(await place("Results/.hidden/x.txt"))).toBe(
    "notAllowed",
  );
});

it("refuses what is no regular, small, readable file", async () => {
  await mkdir(path.join(home, "Results", "folder"), { recursive: true });
  expect(await files.inspect(path.join(home, "Results", "folder"))).toBe(
    "notRegular",
  );
  const large = await place("Results/large.bin");
  await truncate(large, 512 * 1024 * 1024 + 1);
  expect(await files.inspect(large)).toBe("tooLarge");
  const failure = new Error("unreadable");
  vi.mocked(inspectModelFile).mockRejectedValueOnce(failure);
  expect(await files.inspect(await place("Results/broken.glb"))).toBe(
    "notReadable",
  );
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentFiles",
    failure,
  );
});

it("types files by name and falls back to plain bytes", async () => {
  expect(await files.inspect(await place("Results/a.unknown"))).toMatchObject({
    mimeType: "application/octet-stream",
  });
  expect(await files.inspect(await place("Results/b.CSV"))).toMatchObject({
    mimeType: "text/csv",
  });
});

it("checks a model and finds its start image", async () => {
  const model = await place("Results/chair.glb");
  vi.mocked(inspectModelFile).mockResolvedValue({
    isValid: true,
    meshCount: 1,
    textureCount: 0,
  });
  expect(await files.inspect(model)).not.toHaveProperty("posterPath");
  const poster = await place("Results/chair.png", PNG);
  expect(await files.inspect(model)).toMatchObject({ posterPath: poster });
  await writeFile(poster, "not a png at all");
  expect(await files.inspect(model)).not.toHaveProperty("posterPath");
  await truncate(poster, 1024 * 1024 + 1);
  expect(await files.inspect(model)).not.toHaveProperty("posterPath");
  await rm(poster);
  await mkdir(poster);
  expect(await files.inspect(model)).not.toHaveProperty("posterPath");
});

it.each([
  ["format", "modelInvalid"],
  ["unsupported", "modelInvalid"],
  ["tooLarge", "modelTooLarge"],
  ["reference", "modelReference"],
] as const)("refuses a model for %s", async (refusal, expected) => {
  vi.mocked(inspectModelFile).mockResolvedValue({ isValid: false, refusal });
  expect(await files.inspect(await place("Results/m.glb"))).toBe(expected);
});

it("checks the manifest of a web export", async () => {
  const manifest = await place("Results/site/pages-web-export.json", "{}");
  const inspected = doubleOf<InspectedWebPackage>({ directoryName: "site" });
  vi.mocked(inspectWebPackage).mockResolvedValueOnce(inspected);
  expect(await files.inspect(manifest)).toMatchObject({
    webPackage: inspected,
  });
  for (const [refusal, expected] of [
    ["format", "packageInvalid"],
    ["tooLarge", "packageTooLarge"],
    ["files", "packageFiles"],
    ["checksum", "packageChecksum"],
    ["storeFailed", "storeFailed"],
  ] as const) {
    vi.mocked(inspectWebPackage).mockResolvedValueOnce(refusal);
    expect(await files.inspect(manifest)).toBe(expected);
  }
});
