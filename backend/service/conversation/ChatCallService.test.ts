import { expect, it, vi } from "vitest";

import { ChatCallService } from "./ChatCallService";

import type { ChatCallSignal } from "@/definition/ChatCall";
import type { User } from "@/definition/User";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const ann = doubleOf<User>({ id: "ann" });
const bob = doubleOf<User>({ id: "bob" });
const eve = doubleOf<User>({ id: "eve" });
const signal = doubleOf<ChatCallSignal>({ type: "offer", sdp: "x" });

interface Account {
  isAvailable: boolean;
  participant: { kind: string; name: string };
  user: { avatarType?: string; avatarImageUrl?: string | null };
}

function human(overrides: Partial<Account> = {}): Account {
  return {
    isAvailable: true,
    participant: { kind: "human", name: "Name" },
    user: {},
    ...overrides,
  };
}

function setup(accounts: Record<string, Account> = {}): {
  service: ChatCallService;
  all: Record<string, Account>;
  clock: { time: number };
  publish: ReturnType<typeof vi.fn>;
  openDirect: ReturnType<typeof vi.fn>;
  configuration: ReturnType<typeof vi.fn>;
} {
  const clock = { time: 1_000_000 };
  const all: Record<string, Account> = {
    ann: human(),
    bob: human({
      participant: { kind: "human", name: "Bob" },
      user: { avatarType: "image", avatarImageUrl: "/b.png" },
    }),
    carl: human(),
    ...accounts,
  };
  const publish = vi.fn();
  const configuration = vi.fn(async () => ({
    iceServers: [],
    isRelayOnly: false,
  }));
  const openDirect = vi.fn(async (person: User, otherId: string) => ({
    id: [person.id, otherId].sort().join(":"),
  }));
  const service = new ChatCallService({
    conversations: doubleOf({ openDirect }),
    directory: doubleOf({
      read: async () => ({ find: (id: string) => all[id] }),
    }),
    publisher: { publish },
    ice: { configuration },
    now: () => clock.time,
  });
  return { service, all, clock, publish, openDirect, configuration };
}

async function activeCall(): Promise<
  ReturnType<typeof setup> & { id: string }
> {
  const context = setup();
  const view = await context.service.start(ann, "bob");
  await context.service.respond(bob, view.id, "accept");
  return { ...context, id: view.id };
}

it("rings a person and returns the running call of the chat", async () => {
  const { service, publish } = setup();

  const view = await service.start(ann, "bob");
  const again = await service.start(ann, "bob");

  expect(view).toMatchObject({
    status: "ringing",
    isOutgoing: true,
    participant: { id: "bob", name: "Bob", avatarImageUrl: "/b.png" },
  });
  expect(again.id).toBe(view.id);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "ann:bob",
  });
});

it("refuses calls to accounts that cannot be called", async () => {
  const { service } = setup({
    agent: human({ participant: { kind: "agent", name: "A" } }),
    off: human({ isAvailable: false }),
  });

  for (const id of ["agent", "off", "missing", "ann"])
    await expect(service.start(ann, id)).rejects.toMatchObject({
      code: "invalid",
    });
});

it("lists the calls of a person with their view", async () => {
  const { service } = setup({ ann: human({ user: { avatarType: "image" } }) });
  expect(await service.list(ann)).toEqual({ calls: [] });
  await service.start(ann, "bob");

  const asRecipient = await service.list(bob);
  const asCaller = await service.list(ann);

  expect(asRecipient.calls[0]).toMatchObject({
    isOutgoing: false,
    participant: { id: "ann", name: "Name", avatarImageUrl: null },
  });
  expect(asCaller.calls).toHaveLength(1);
  expect(await service.list(eve)).toEqual({ calls: [] });
});

it("names an unknown other account with an empty name", async () => {
  const { service, all } = setup();
  await service.start(ann, "bob");
  Reflect.deleteProperty(all, "bob");

  expect((await service.list(ann)).calls[0]?.participant).toEqual({
    id: "bob",
    name: "",
    avatarImageUrl: null,
  });
});

it("accepts, declines, cancels and hangs up under the rules", async () => {
  const { service, publish } = setup();
  const view = await service.start(ann, "bob");

  await expect(service.respond(eve, view.id, "accept")).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.respond(ann, view.id, "accept")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(service.respond(bob, view.id, "cancel")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(service.respond(ann, view.id, "decline")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(service.respond(ann, view.id, "hangup")).rejects.toMatchObject({
    code: "invalid",
  });

  await service.respond(bob, view.id, "accept");
  await expect(service.respond(bob, view.id, "decline")).rejects.toMatchObject({
    code: "invalid",
  });
  await service.respond(ann, view.id, "hangup");

  expect(await service.list(ann)).toEqual({ calls: [] });
  expect(publish).toHaveBeenCalledTimes(3);
});

it("declines and cancels a ringing call", async () => {
  const { service } = setup();
  const first = await service.start(ann, "bob");
  await service.respond(bob, first.id, "decline");
  const second = await service.start(ann, "bob");
  await service.respond(ann, second.id, "cancel");

  expect(await service.list(ann)).toEqual({ calls: [] });
});

it("refuses to accept while a side is in another running call", async () => {
  const { service } = setup();
  const first = await service.start(ann, "bob");
  await service.respond(bob, first.id, "accept");
  const second = await service.start(carlCaller(), "bob");

  await expect(service.respond(bob, second.id, "accept")).rejects.toMatchObject(
    { code: "invalid" },
  );
});

function carlCaller(): User {
  return doubleOf<User>({ id: "carl" });
}

it("allows accepting next to a call of other people", async () => {
  const { service } = setup({ dan: human(), erin: human() });
  const first = await service.start(ann, "bob");
  await service.respond(bob, first.id, "accept");
  const second = await service.start(doubleOf<User>({ id: "dan" }), "erin");

  await service.respond(doubleOf<User>({ id: "erin" }), second.id, "accept");

  expect((await service.list(ann)).calls[0]?.status).toBe("active");
});

it("passes signals between the members of a running call", async () => {
  const { service, id } = await activeCall();

  await service.signal(ann, id, signal);

  expect(
    await service.readSignals(bob, id, {
      after: 0,
      abort: new AbortController().signal,
    }),
  ).toEqual({
    signals: [{ sequence: 1, signal }],
    isEnded: false,
  });
});

it("refuses signals for a missing or ringing call", async () => {
  const { service } = setup();
  const view = await service.start(ann, "bob");

  await expect(service.signal(eve, view.id, signal)).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.signal(ann, view.id, signal)).rejects.toMatchObject({
    code: "invalid",
  });
});

it("waits for news and answers with what arrived", async () => {
  const { service, id } = await activeCall();
  const pending = service.readSignals(bob, id, {
    after: 0,
    abort: new AbortController().signal,
  });

  await service.signal(ann, id, signal);

  expect(await pending).toEqual({
    signals: [{ sequence: 1, signal }],
    isEnded: false,
  });
});

it("answers empty when the wait is dropped and ended when the call is over", async () => {
  const { service, id } = await activeCall();
  const abort = new AbortController();
  const dropped = service.readSignals(bob, id, {
    after: 0,
    abort: abort.signal,
  });
  abort.abort();
  expect(await dropped).toEqual({ signals: [], isEnded: false });

  const pending = service.readSignals(bob, id, {
    after: 0,
    abort: new AbortController().signal,
  });
  await service.respond(ann, id, "hangup");
  expect(await pending).toEqual({ signals: [], isEnded: true });
});

it("ends a call whose side has been silent", async () => {
  const { service, clock, publish, id } = await activeCall();
  clock.time += 61_000;
  publish.mockClear();

  expect(await service.list(ann)).toEqual({ calls: [] });
  expect(publish).toHaveBeenCalledTimes(1);
  await expect(service.signal(ann, id, signal)).rejects.toMatchObject({
    code: "not_found",
  });
});

it("keeps a call alive while its sides read, and a ringing call never idles", async () => {
  const { service, clock, id } = await activeCall();
  clock.time += 50_000;
  await service.signal(ann, id, signal);
  await service.signal(bob, id, signal);
  clock.time += 50_000;
  const ringing = await service.start(carlCaller(), "ann");

  expect((await service.list(ann)).calls.map((call) => call.id)).toContain(id);
  expect(ringing.status).toBe("ringing");
});

it("issues the ice servers of a running call", async () => {
  const { service, configuration, id } = await activeCall();

  expect(await service.iceServers(ann, id)).toEqual({
    iceServers: [],
    isRelayOnly: false,
  });
  expect(configuration).toHaveBeenCalledWith(id);
  await expect(service.iceServers(eve, id)).rejects.toMatchObject({
    code: "not_found",
  });
});

it("uses the system clock by default", async () => {
  const service = new ChatCallService({
    conversations: doubleOf({ openDirect: async () => ({ id: "c" }) }),
    directory: doubleOf({
      read: async () => ({ find: () => human() }),
    }),
    publisher: { publish: vi.fn() },
    ice: { configuration: vi.fn() },
  });
  const view = await service.start(ann, "bob");
  await service.respond(bob, view.id, "accept");

  expect((await service.list(ann)).calls[0]?.status).toBe("active");
});
