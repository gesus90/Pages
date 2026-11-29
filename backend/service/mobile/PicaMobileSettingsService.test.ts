import { networkInterfaces } from "node:os";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { PicaMobileListenError } from "./PicaMobileGateway";
import {
  PicaMobileSettingsDeniedError,
  PicaMobileSettingsService,
} from "./PicaMobileSettingsService";

import type { PicaMobilePortError } from "@/definition/PicaMobile";
import type { User } from "@/definition/User";
import type { Mock } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("node:os", () => ({ networkInterfaces: vi.fn() }));

type Config = Record<string, unknown> | null;

function stub<T>(value: unknown): T {
  return value as T;
}

const actor = stub<User>({ id: "admin" });

interface RelayDouble {
  port: number;
  confirm: Mock<() => Promise<boolean>>;
  checkPort: Mock<() => Promise<PicaMobilePortError | null>>;
  awaitPort: Mock<() => Promise<boolean>>;
  serialize: Mock<<T>(change: () => Promise<T>) => Promise<T>>;
}

interface Setup {
  readonly service: PicaMobileSettingsService;
  readonly state: { config: Config };
  readonly gateway: Record<string, unknown>;
  readonly relay: RelayDouble;
}

function setup(
  options: {
    config?: Config;
    allowed?: boolean;
    withRelay?: boolean;
    gateway?: Record<string, unknown>;
    readNetworkAddresses?: () => readonly string[];
  } = {},
): Setup {
  const state = { config: options.config ?? null };
  const relay: RelayDouble = {
    port: 4100,
    confirm: vi.fn(async () => true),
    checkPort: vi.fn(async () => null),
    awaitPort: vi.fn(async () => true),
    serialize: vi.fn(<T>(change: () => Promise<T>) => change()),
  };
  const gateway: Record<string, unknown> = {
    port: null,
    failure: null,
    relay: options.withRelay === true ? relay : undefined,
    switchTo: vi.fn(async (port: number, store: () => Promise<void>) => {
      expect(port).toBeGreaterThan(0);
      await store();
    }),
    ...options.gateway,
  };
  const service = new PicaMobileSettingsService({
    configFile: {
      read: async () => state.config,
      update: async (change: (config: Config) => Config) => {
        state.config = change(state.config);
      },
    },
    permissionService: { allows: async () => options.allowed ?? true },
    gateway,
    readNetworkAddresses: options.readNetworkAddresses ?? (() => ["10.0.0.2"]),
  } as unknown as ConstructorParameters<typeof PicaMobileSettingsService>[0]);

  return { service, state, gateway, relay };
}

beforeEach(() => {
  vi.mocked(logEvent).mockReset();
});

describe("PicaMobileSettingsService access", () => {
  it("tells whether an actor may manage", async () => {
    await expect(setup().service.canManage(actor)).resolves.toBe(true);
  });

  it("denies and logs every operation for other users", async () => {
    const { service } = setup({ allowed: false });

    await expect(service.read(actor, "host")).rejects.toBeInstanceOf(
      PicaMobileSettingsDeniedError,
    );
    await expect(service.updatePort(actor, 4000)).rejects.toThrow(
      "not allowed",
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "authorization.pica_mobile.denied" }),
    );
  });
});

describe("PicaMobileSettingsService.read", () => {
  it("describes an unset port", async () => {
    await expect(setup().service.read(actor, "pages.example")).resolves.toEqual(
      {
        port: null,
        isListening: false,
        listenError: null,
        host: "pages.example",
      },
    );
  });

  it("reports a port the gateway holds itself", async () => {
    const { service } = setup({
      config: { picaMobilePort: 4000 },
      gateway: { port: 4000 },
    });

    await expect(service.read(actor, "localhost")).resolves.toEqual({
      port: 4000,
      isListening: true,
      listenError: null,
      host: "10.0.0.2",
    });
  });

  it("names why the port is not bound", async () => {
    const config = { picaMobilePort: 4000 };

    await expect(
      setup({
        config,
        gateway: { failure: { port: 4000, reason: "portInUse" } },
      }).service.read(actor, "h"),
    ).resolves.toMatchObject({ isListening: false, listenError: "portInUse" });
    await expect(
      setup({
        config,
        gateway: { failure: { port: 1, reason: "portInUse" } },
      }).service.read(actor, "h"),
    ).resolves.toMatchObject({ listenError: "listenFailed" });
    await expect(
      setup({ config }).service.read(actor, "h"),
    ).resolves.toMatchObject({ listenError: "listenFailed" });
  });

  it("asks the relay whether the core serves the port", async () => {
    const { service, relay } = setup({
      config: { picaMobilePort: 4000, listenAddress: "10.1.1.1" },
      withRelay: true,
    });

    await expect(service.read(actor, "h")).resolves.toMatchObject({
      isListening: true,
      host: "10.1.1.1",
    });
    expect(relay.confirm).toHaveBeenCalledWith("10.1.1.1", 4000);
  });

  it("reads the machine addresses itself by default", async () => {
    vi.mocked(networkInterfaces).mockReturnValue({
      eth0: [{ family: "IPv4", internal: false, address: "192.168.0.9" }],
    } as unknown as ReturnType<typeof networkInterfaces>);

    const defaultService = new PicaMobileSettingsService({
      configFile: { read: async () => null },
      permissionService: { allows: async () => true },
      gateway: { port: null, failure: null, relay: undefined },
    } as unknown as ConstructorParameters<typeof PicaMobileSettingsService>[0]);

    await expect(
      defaultService.read(actor, "localhost"),
    ).resolves.toMatchObject({ host: "192.168.0.9" });
  });
});

describe("PicaMobileSettingsService.updatePort without the core", () => {
  it("refuses an invalid port", async () => {
    await expect(setup().service.updatePort(actor, 0)).resolves.toEqual({
      ok: false,
      error: "invalidPort",
    });
  });

  it("switches and stores the port", async () => {
    const { service, state } = setup({ config: { other: true } });

    await expect(service.updatePort(actor, 4000)).resolves.toEqual({
      ok: true,
      port: 4000,
    });
    expect(state.config).toEqual({ other: true, picaMobilePort: 4000 });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "pica_mobile.port.changed" }),
    );
  });

  it("reports a port that cannot be bound and rethrows other failures", async () => {
    const refused = setup({
      gateway: {
        switchTo: async () => {
          throw new PicaMobileListenError("portInUse");
        },
      },
    });
    const broken = setup({
      gateway: {
        switchTo: async () => {
          throw new Error("down");
        },
      },
    });

    await expect(refused.service.updatePort(actor, 4000)).resolves.toEqual({
      ok: false,
      error: "portInUse",
    });
    await expect(broken.service.updatePort(actor, 4000)).rejects.toThrow(
      "down",
    );
  });
});

describe("PicaMobileSettingsService.updatePort with the core", () => {
  it("refuses the port of Pages and of the relay", async () => {
    const { service } = setup({ config: { port: 3000 }, withRelay: true });

    await expect(service.updatePort(actor, 3000)).resolves.toEqual({
      ok: false,
      error: "portOfPages",
    });
    await expect(service.updatePort(actor, 4100)).resolves.toEqual({
      ok: false,
      error: "portOfPages",
    });
  });

  it("stores a free port once the core serves it", async () => {
    const { service, state, relay } = setup({ withRelay: true });

    await expect(service.updatePort(actor, 4000)).resolves.toEqual({
      ok: true,
      port: 4000,
    });
    expect(relay.checkPort).toHaveBeenCalledWith(undefined, 4000);
    expect(state.config).toEqual({ picaMobilePort: 4000 });
    expect(logEvent).toHaveBeenCalledOnce();
  });

  it("skips the check for a port the core already serves", async () => {
    const { service, relay } = setup({
      config: { picaMobilePort: 4000, listenAddress: "10.1.1.1" },
      withRelay: true,
    });

    await expect(service.updatePort(actor, 4000)).resolves.toMatchObject({
      ok: true,
    });
    expect(relay.checkPort).not.toHaveBeenCalled();
  });

  it("refuses a port that cannot be bound", async () => {
    const { service, relay, state } = setup({
      config: { picaMobilePort: 4000 },
      withRelay: true,
    });

    relay.confirm.mockResolvedValue(false);
    relay.checkPort.mockResolvedValue("portInUse");

    await expect(service.updatePort(actor, 4000)).resolves.toEqual({
      ok: false,
      error: "portInUse",
    });
    expect(state.config).toEqual({ picaMobilePort: 4000 });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("restores the previous port when the core does not take the new one", async () => {
    const { service, state, relay } = setup({
      config: { picaMobilePort: 4000 },
      withRelay: true,
    });

    relay.awaitPort.mockResolvedValue(false);

    await expect(service.updatePort(actor, 4500)).resolves.toEqual({
      ok: false,
      error: "listenFailed",
    });
    expect(state.config).toEqual({ picaMobilePort: 4000 });

    const unset = setup({ withRelay: true });

    unset.relay.awaitPort.mockResolvedValue(false);
    await unset.service.updatePort(actor, 4500);

    expect(unset.state.config).toEqual({ picaMobilePort: undefined });
  });
});
