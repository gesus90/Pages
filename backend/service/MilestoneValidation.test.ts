import { describe, expect, it } from "vitest";

import { WorkItemValidationError } from "@/backend/error/WorkItemErrors";

import { validateMilestoneInput } from "./MilestoneValidation";

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (caughtError: unknown) {
    return caughtError instanceof WorkItemValidationError
      ? caughtError.code
      : undefined;
  }
  return undefined;
}

describe("validateMilestoneInput", () => {
  it("returns every missing value as null and trims the name", () => {
    expect(validateMilestoneInput({ name: "  Release  " })).toEqual({
      colorCustom: null,
      colorKey: null,
      dueAt: null,
      iconKey: null,
      name: "Release",
      startAt: null,
    });
  });

  it("treats blank and null dates as missing", () => {
    expect(
      validateMilestoneInput({ dueAt: "  ", name: "A", startAt: null }),
    ).toMatchObject({ dueAt: null, startAt: null });
  });

  it("keeps valid dates, look and custom color", () => {
    expect(
      validateMilestoneInput({
        colorCustom: "#A1b2C3",
        colorKey: "release",
        dueAt: "2026-02-01",
        iconKey: "rocket",
        name: "A",
        startAt: " 2026-01-01 ",
      }),
    ).toEqual({
      colorCustom: "#A1b2C3",
      colorKey: "release",
      dueAt: "2026-02-01",
      iconKey: "rocket",
      name: "A",
      startAt: "2026-01-01",
    });
  });

  it("accepts equal start and due dates", () => {
    expect(
      validateMilestoneInput({
        dueAt: "2026-01-01",
        name: "A",
        startAt: "2026-01-01",
      }).dueAt,
    ).toBe("2026-01-01");
  });

  it("rejects malformed dates", () => {
    expect(
      codeOf(() => validateMilestoneInput({ name: "A", startAt: "1.1." })),
    ).toBe("milestoneStartDateFormat");
    expect(
      codeOf(() => validateMilestoneInput({ dueAt: "x", name: "A" })),
    ).toBe("milestoneDueDateFormat");
  });

  it("rejects an empty or too long name", () => {
    expect(codeOf(() => validateMilestoneInput({ name: " " }))).toBe(
      "milestoneNameLength",
    );
    expect(
      codeOf(() => validateMilestoneInput({ name: "a".repeat(201) })),
    ).toBe("milestoneNameLength");
  });

  it("rejects a due date before the start date", () => {
    expect(
      codeOf(() =>
        validateMilestoneInput({
          dueAt: "2026-01-01",
          name: "A",
          startAt: "2026-02-01",
        }),
      ),
    ).toBe("milestoneDateOrder");
  });

  it("rejects unsupported look values", () => {
    expect(
      codeOf(() => validateMilestoneInput({ colorCustom: "red", name: "A" })),
    ).toBe("milestoneCustomColorFormat");
    expect(
      codeOf(() =>
        validateMilestoneInput({
          colorKey: "nope" as unknown as "release",
          name: "A",
        }),
      ),
    ).toBe("milestoneColorUnsupported");
    expect(
      codeOf(() =>
        validateMilestoneInput({
          iconKey: "nope" as unknown as "rocket",
          name: "A",
        }),
      ),
    ).toBe("milestoneIconUnsupported");
  });
});
