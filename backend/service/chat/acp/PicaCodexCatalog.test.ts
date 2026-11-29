import { beforeEach, expect, it, vi } from "vitest";

import { readPicaCodexCatalog } from "./PicaCodexCatalog";
import { invokePicaTool } from "./PicaToolClient";

import type { PicaToolClientBinding } from "./PicaToolClient";

vi.mock("./PicaToolClient", () => ({ invokePicaTool: vi.fn() }));

const binding: PicaToolClientBinding = {
  descriptorFile: "/descriptor",
  expectedUrl: "http://localhost/tool",
};

beforeEach(() => {
  vi.mocked(invokePicaTool).mockReset();
});

it("maps the catalog entries to Codex tools", async () => {
  const signal = new AbortController().signal;
  vi.mocked(invokePicaTool).mockResolvedValue(
    JSON.stringify({
      tools: [
        {
          access: "user",
          description: "Reads",
          id: "read_page",
          inputSchema: { type: "object" },
        },
      ],
    }),
  );
  await expect(readPicaCodexCatalog(binding, signal)).resolves.toEqual([
    {
      description: "Reads",
      inputSchema: { type: "object" },
      name: "read_page",
    },
  ]);
  expect(invokePicaTool).toHaveBeenCalledWith(
    binding,
    '{"action":"catalog"}',
    signal,
  );
});

it("rejects a malformed catalog", async () => {
  vi.mocked(invokePicaTool).mockResolvedValue(JSON.stringify({ tools: [] }));
  await expect(
    readPicaCodexCatalog(binding, new AbortController().signal),
  ).rejects.toThrow();
});
