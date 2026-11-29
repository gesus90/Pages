import { afterEach, expect, it, vi } from "vitest";

const { executablePath, launch, realpath } = vi.hoisted(() => ({
  executablePath: vi.fn(() => "/opt/chrome/chrome"),
  launch: vi.fn(async () => "browser"),
  realpath: vi.fn(async (value: string) => value),
}));

vi.mock("playwright-core", () => ({
  chromium: { executablePath, launch },
}));
vi.mock("node:fs/promises", () => ({ realpath }));

import { PicaAdminError } from "./PicaAdminContracts";
import { launchPicaBrowser } from "./PicaBrowserSandbox";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("launches chromium inside bubblewrap", async () => {
  await expect(launchPicaBrowser()).resolves.toBe("browser");

  const options = launch.mock.calls[0] as unknown as [
    { executablePath: string; args: string[] },
  ];
  expect(options[0].executablePath).toBe("/usr/bin/bwrap");
  expect(options[0].args).toContain("/opt/chrome");
  expect(options[0].args).toContain("/browser/chrome");
});

it("refuses to run as root", async () => {
  vi.spyOn(process, "getuid").mockReturnValue(0);

  await expect(launchPicaBrowser()).rejects.toEqual(
    new PicaAdminError("ISOLATION_UNAVAILABLE"),
  );
});

it("refuses to run on another platform", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");

  await expect(launchPicaBrowser()).rejects.toThrow("ISOLATION_UNAVAILABLE");
});

it("launches when the user id is unavailable", async () => {
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get: (target, key) =>
        key === "getuid" ? undefined : Reflect.get(target, key),
    }),
  );

  await expect(launchPicaBrowser()).resolves.toBe("browser");
});
