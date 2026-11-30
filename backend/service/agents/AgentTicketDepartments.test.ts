import { describe, expect, it } from "vitest";

import { describeTicketDepartments } from "./AgentTicketDepartments";

describe("describeTicketDepartments", () => {
  it("names departments and keeps the first as department", () => {
    const result = describeTicketDepartments([{ id: "d1", name: "Dev" }], {
      departmentIds: ["d1", "gone"],
    });

    expect(result.departments).toEqual([
      { id: "d1", name: "Dev" },
      { id: "gone", name: "" },
    ]);
    expect(result.department).toEqual({ id: "d1", name: "Dev" });
  });

  it("returns null without departments", () => {
    expect(describeTicketDepartments([], { departmentIds: [] })).toEqual({
      department: null,
      departments: [],
    });
  });
});
