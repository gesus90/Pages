import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notePicaNativeTool: vi.fn(),
  PicaAcpUpdates: vi.fn(),
}));

vi.mock("./PicaAcpNativeToolRecord", () => ({
  notePicaNativeTool: mocks.notePicaNativeTool,
}));
vi.mock("./PicaAcpUpdates", () => ({ PicaAcpUpdates: mocks.PicaAcpUpdates }));

import { createPicaAcpUpdates } from "./PicaAcpJobUpdates";

import type { PicaAcpJobUpdateTarget } from "./PicaAcpJobUpdates";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface Hooks {
  picaCodex: { catalog: () => unknown; capture: () => unknown };
  picaHelper?: () => unknown;
  steering: (canSteer: boolean, capabilities: unknown) => void;
  text: (turn: number, isReset: boolean, delta: string) => void;
  thought: (turn: number, delta: string) => void;
  context: (context: unknown, cost: unknown) => void;
  compaction: (compaction: Record<string, unknown>) => void;
  promptEnded: (turn: number, tokens: unknown) => void;
  threadStatus: (isActive: boolean) => void;
  content: (turn: number, block: unknown) => void;
  closed: () => void;
  nativeTool?: (event: Record<string, unknown>) => void;
}

function buildOf(
  options: {
    provider?: string;
    access?: string;
    boundTurn?: number;
    liveAnswer?: unknown;
  } = {},
): {
  context: { signal: AbortSignal };
  created: ReturnType<typeof createPicaAcpUpdates>;
  hooks: Hooks;
  runner: unknown;
  signal: AbortSignal;
  target: {
    credential: {
      catalog: ReturnType<typeof vi.fn>;
      capture: ReturnType<typeof vi.fn>;
      revoke: ReturnType<typeof vi.fn>;
    };
    prompt: { negotiated: ReturnType<typeof vi.fn> };
    journal: { note: ReturnType<typeof vi.fn>; text: ReturnType<typeof vi.fn> };
    usage: {
      recordContext: ReturnType<typeof vi.fn>;
      recordTokens: ReturnType<typeof vi.fn>;
    };
    thread: {
      observe: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    };
    answerOutput: { take: ReturnType<typeof vi.fn> };
    notedNativeCalls: Set<string>;
    onSteering: ReturnType<typeof vi.fn>;
    onPromptEnded: ReturnType<typeof vi.fn>;
  };
} {
  const signal = new AbortController().signal;
  const context = { signal };
  const target = {
    specification: {
      agent: { connection: { provider: options.provider ?? "codex_cli" } },
      run: {
        options: { access: options.access ?? "read_only" },
        runner: { name: "runner" },
      },
    },
    dependencies: {
      liveAnswer: options.liveAnswer,
      recipes: { name: "recipes" },
    },
    credential: {
      boundTurn: options.boundTurn,
      catalog: vi.fn(() => "catalog"),
      capture: vi.fn(() => "capture"),
      helperPath: vi.fn(() => "/helper"),
      revoke: vi.fn(),
    },
    prompt: { negotiated: vi.fn() },
    journal: { note: vi.fn(), text: vi.fn() },
    usage: { recordContext: vi.fn(), recordTokens: vi.fn() },
    thread: { observe: vi.fn(), close: vi.fn() },
    answerOutput: { take: vi.fn() },
    notedNativeCalls: new Set<string>(),
    context: () => context,
    onSteering: vi.fn(),
    onPromptEnded: vi.fn(),
  };
  const created = createPicaAcpUpdates(
    doubleOf<PicaAcpJobUpdateTarget>(target),
  );
  const [hooks, runner] = mocks.PicaAcpUpdates.mock.calls.at(-1) as [
    Hooks,
    unknown,
  ];
  return { context, created, hooks, runner, signal, target };
}

it("builds the listener with the runner of the job", () => {
  const { created, runner } = buildOf();

  expect(created).toBe(mocks.PicaAcpUpdates.mock.instances.at(-1));
  expect(runner).toEqual({ name: "runner" });
});

it("hands Codex its catalog and capture and Claude Code its helper", () => {
  const codex = buildOf();
  expect(codex.hooks.picaCodex.catalog()).toBe("catalog");
  expect(codex.hooks.picaCodex.capture()).toBe("capture");
  expect(codex.target.credential.catalog).toHaveBeenCalledWith(codex.signal);
  expect(codex.target.credential.capture).toHaveBeenCalledWith(codex.context);
  expect(codex.hooks.picaHelper).toBeUndefined();

  const claude = buildOf({ provider: "claude_code" });
  expect(claude.hooks.picaHelper?.()).toBe("/helper");
});

it("negotiates steering and journals the capabilities", () => {
  const { hooks, target } = buildOf();

  hooks.steering(true, { image: true });

  expect(target.prompt.negotiated).toHaveBeenCalledWith({ image: true });
  expect(target.onSteering).toHaveBeenCalledWith(true);
  expect(target.journal.note).toHaveBeenCalledWith({
    kind: "capabilities",
    canSteer: true,
  });
});

it("routes text, thoughts, context, compaction, content, thread and close", () => {
  const thought = vi.fn();
  const { hooks, target } = buildOf({ liveAnswer: { thought } });

  hooks.text(1, false, "d");
  hooks.thought(1, "t");
  hooks.context("ctx", "cost");
  hooks.compaction({ before: 1 });
  hooks.content(2, "block");
  hooks.threadStatus(true);
  hooks.closed();

  expect(target.journal.text).toHaveBeenCalledWith(1, false, "d");
  expect(thought).toHaveBeenCalledWith(1, "t");
  expect(target.usage.recordContext).toHaveBeenCalledWith("ctx", "cost");
  expect(target.journal.note).toHaveBeenCalledWith({
    kind: "compaction",
    before: 1,
  });
  expect(target.answerOutput.take).toHaveBeenCalledWith(2, "block");
  expect(target.thread.observe).toHaveBeenCalledWith(true);
  expect(target.thread.close).toHaveBeenCalledTimes(1);
});

it("ignores a thought without a live answer", () => {
  const { hooks } = buildOf();

  expect(() => hooks.thought(1, "t")).not.toThrow();
});

it("revokes the credential at the end of its bound turn only", () => {
  const bound = buildOf({ boundTurn: 3 });
  bound.hooks.promptEnded(3, "tokens");
  expect(bound.target.credential.revoke).toHaveBeenCalledTimes(1);
  expect(bound.target.onPromptEnded).toHaveBeenCalledWith(3);
  expect(bound.target.usage.recordTokens).toHaveBeenCalledWith(3, "tokens");

  const other = buildOf({ boundTurn: 3 });
  other.hooks.promptEnded(4, "tokens");
  expect(other.target.credential.revoke).not.toHaveBeenCalled();
});

it("records the host tools of a YOLO job", () => {
  const { hooks, target } = buildOf({ access: "yolo" });
  const event = { callId: "c1", tool: "bash", status: "completed" };

  hooks.nativeTool?.(event);

  expect(target.journal.note).toHaveBeenCalledWith({ kind: "tool", ...event });
  expect(mocks.notePicaNativeTool).toHaveBeenCalledWith(
    event,
    target.notedNativeCalls,
    { name: "recipes" },
  );
});

it("shows no host tools outside YOLO", () => {
  expect(buildOf().hooks.nativeTool).toBeUndefined();
});
