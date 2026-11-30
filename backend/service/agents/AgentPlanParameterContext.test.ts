import { describe, expect, it } from "vitest";

import { validatePlanParameterContext } from "./AgentPlanParameterContext";

function resource(overrides: Record<string, unknown> = {}): object {
  return {
    id: "w",
    projectId: "p",
    path: "/w",
    directoryIdentity: "d",
    github: null,
    ...overrides,
  };
}

interface Options {
  readonly previous?: object[];
  readonly live?: object[];
  readonly previousAssets?: object[];
  readonly liveAssets?: object[];
  readonly tickets?: Record<string, unknown>;
}

function validate(options: Options = {}): void {
  const step = {
    prepared: {
      workspace: resource(),
      references: options.previous ?? [],
      parameters: { assetInputs: options.previousAssets },
    },
  };
  const live = {
    workspace: resource(),
    references: options.live ?? [],
    parameters: {
      assetInputs: options.liveAssets ?? [],
      tickets: options.tickets ?? {},
    },
  };
  validatePlanParameterContext(step as never, live as never);
}

function expectChanged(options: Options): void {
  expect(() => validate(options)).toThrow(
    expect.objectContaining({ code: "plan_context_changed" }),
  );
}

describe("resource identities", () => {
  it("accepts unchanged resources", () => {
    expect(() =>
      validate({
        previous: [resource({ id: "r", github: { a: 1 } })],
        live: [resource({ id: "r", github: { a: 1 } })],
      }),
    ).not.toThrow();
  });

  it("refuses a missing reference", () => {
    expectChanged({ previous: [resource({ id: "r" })] });
  });

  it.each([
    { projectId: "other" },
    { path: "/other" },
    { directoryIdentity: "other" },
    { github: { a: 1 } },
  ])("refuses a changed %j", (change) => {
    expectChanged({
      previous: [resource({ id: "r" })],
      live: [resource({ id: "r", ...change })],
    });
  });
});

describe("asset inputs", () => {
  const ticket = { id: "t", assets: ["a"] };

  function ticketInput(overrides: Record<string, unknown> = {}): object {
    return { parameter: "p", ticket, ...overrides };
  }

  function expectCode(options: Options, code: string): void {
    expect(() => validate(options)).toThrow(expect.objectContaining({ code }));
  }

  it("accepts unchanged ticket assets and missing asset inputs", () => {
    expect(() =>
      validate({
        previousAssets: [ticketInput({ originals: ["o"] })],
        liveAssets: [ticketInput({ originals: ["o"] })],
        tickets: { p: { id: "t", assets: ["a"] } },
      }),
    ).not.toThrow();
  });

  it("refuses changed ticket assets", () => {
    expectCode(
      {
        previousAssets: [ticketInput()],
        tickets: { p: { id: "t", assets: ["b"] } },
      },
      "parameter_ticket_changed",
    );
  });

  it("refuses a vanished ticket", () => {
    expectCode({ previousAssets: [ticketInput()] }, "parameter_ticket_changed");
  });

  it("refuses changed originals", () => {
    expectCode(
      {
        previousAssets: [ticketInput({ originals: ["o"] })],
        liveAssets: [ticketInput({ originals: ["x"] })],
        tickets: { p: ticket },
      },
      "parameter_ticket_changed",
    );
    expectCode(
      {
        previousAssets: [ticketInput({ originals: ["o"] })],
        tickets: { p: ticket },
      },
      "parameter_ticket_changed",
    );
  });

  it("checks snapshots against the current owner", () => {
    const snapshots = { previousAssets: [ticketInput({ snapshots: [] })] };
    expect(() =>
      validate({ ...snapshots, tickets: { p: ticket } }),
    ).not.toThrow();
    expectCode(snapshots, "parameter_ticket_unavailable");
    expectCode(
      { ...snapshots, tickets: { p: { id: "other", assets: [] } } },
      "parameter_ticket_unavailable",
    );
  });

  it("reads wiki and asset owners from the live input", () => {
    const wiki = ticketInput({ owner: "wiki" });
    expect(() =>
      validate({ previousAssets: [wiki], liveAssets: [wiki] }),
    ).not.toThrow();
    expectCode({ previousAssets: [wiki] }, "parameter_ticket_changed");
    expectCode(
      {
        previousAssets: [wiki],
        liveAssets: [ticketInput({ owner: "asset" })],
      },
      "parameter_ticket_changed",
    );
  });
});
