import { describe, expect, it } from "vitest";

import { readMcpStorageInput, readUploadConflict } from "./McpStorageRequest";

describe("readUploadConflict", () => {
  it("defaults to fail and honors both field names", () => {
    expect(readUploadConflict({})).toBe("fail");
    expect(readUploadConflict({ onConflict: "keep_both" })).toBe("keep_both");
    expect(readUploadConflict({ conflict: "rename" })).toBe("keep_both");
    expect(readUploadConflict({ conflict: "fail" })).toBe("fail");
  });

  it("refuses overwrite and unknown policies", () => {
    expect(readUploadConflict({ onConflict: "overwrite" })).toBeNull();
    expect(readUploadConflict({ onConflict: 3 })).toBeNull();
  });
});

describe("readMcpStorageInput", () => {
  it("fills defaults", () => {
    expect(readMcpStorageInput({})).toMatchObject({
      parentRef: "root",
      onConflict: "fail",
      pageSize: null,
      pageToken: null,
      folderRef: null,
      trash: false,
    });
  });

  it("translates the cursor, limit and folder aliases", () => {
    expect(
      readMcpStorageInput({ cursor: "c", limit: "25", folder: "f" }),
    ).toMatchObject({ pageToken: "c", pageSize: 25, folderRef: "f" });
    expect(
      readMcpStorageInput({ pageToken: "t", pageSize: 5, folderRef: "g" }),
    ).toMatchObject({ pageToken: "t", pageSize: 5, folderRef: "g" });
  });

  it("refuses invalid fields", () => {
    expect(readMcpStorageInput({ limit: 0 })).toBeNull();
    expect(readMcpStorageInput({ limit: "abc" })).toBeNull();
    expect(readMcpStorageInput({ onConflict: "x" })).toBeNull();
  });
});
