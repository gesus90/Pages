import { expect, it, vi } from "vitest";

import { notePicaNativeTool } from "./PicaAcpNativeToolRecord";

import type { PicaAcpJobDependencies } from "./PicaAcpJobDependencies";
import type { PicaNativeToolEvent } from "./PicaAcpToolCalls";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function eventOf(overrides: Record<string, unknown>): PicaNativeToolEvent {
  return doubleOf<PicaNativeToolEvent>({
    callId: "c1",
    tool: "bash",
    status: "completed",
    ...overrides,
  });
}

function recipesOf(
  note: ReturnType<typeof vi.fn>,
): PicaAcpJobDependencies["recipes"] {
  return doubleOf<PicaAcpJobDependencies["recipes"]>({ note });
}

it("records a finished call once", () => {
  const note = vi.fn();
  const noted = new Set<string>();
  const event = eventOf({ input: "ls", output: "a", error: undefined });

  notePicaNativeTool(event, noted, recipesOf(note));
  notePicaNativeTool(event, noted, recipesOf(note));

  expect(note).toHaveBeenCalledTimes(1);
  expect(note).toHaveBeenCalledWith({
    tool: "host:bash",
    input: "ls",
    output: "a",
    isOk: true,
    error: undefined,
  });
});

it("records a failed call with empty defaults", () => {
  const note = vi.fn();

  notePicaNativeTool(
    eventOf({ status: "failed", error: "boom" }),
    new Set(),
    recipesOf(note),
  );

  expect(note).toHaveBeenCalledWith({
    tool: "host:bash",
    input: "",
    output: "",
    isOk: false,
    error: "boom",
  });
});

it("ignores a running call", () => {
  const note = vi.fn();
  const noted = new Set<string>();

  notePicaNativeTool(eventOf({ status: "running" }), noted, recipesOf(note));

  expect(note).not.toHaveBeenCalled();
  expect(noted.size).toBe(0);
});

it("tolerates a job without a recipe record", () => {
  const noted = new Set<string>();

  notePicaNativeTool(eventOf({}), noted, undefined);

  expect(noted.has("c1")).toBe(true);
});
