import { beforeEach, describe, expect, it, vi } from "vitest";

import { detectTicketFileType } from "@/backend/storage/TicketFileType";

import { detectPlanAssetType } from "./PlanAssetFileType";

vi.mock("@/backend/storage/TicketFileType", () => ({
  detectTicketFileType: vi.fn(),
}));

const GENERIC = "application/octet-stream";
const detect = vi.mocked(detectTicketFileType);

function detected(contentType: string): void {
  detect.mockReturnValue({
    kind: "file",
    contentType,
    isEmbeddable: false,
    extension: "bin",
  });
}

describe("detectPlanAssetType", () => {
  beforeEach(() => {
    detected(GENERIC);
  });

  it("keeps html as a download family", () => {
    detected("text/html");

    expect(detectPlanAssetType(Buffer.from("x"), "a.html")).toEqual({
      mediaType: "text/html",
      kind: "other",
    });
  });

  it.each([
    ["image/png", "image"],
    ["video/mp4", "video"],
    ["audio/mpeg", "audio"],
    ["application/zip", "archive"],
    ["application/pdf", "document"],
    ["text/plain", "document"],
    ["application/vnd.ms-excel", "document"],
    ["application/json", "document"],
    ["application/epub+zip", "document"],
    ["application/x-tar", "other"],
  ])("classifies the detected type %s as %s", (type, kind) => {
    detected(type);

    expect(detectPlanAssetType(Buffer.alloc(16), "f").kind).toBe(kind);
  });

  it("tells matroska from webm", () => {
    detected("video/webm");

    expect(
      detectPlanAssetType(Buffer.from("....matroska...."), "a.mkv").mediaType,
    ).toBe("video/x-matroska");
    expect(
      detectPlanAssetType(Buffer.from("webm doc"), "a.webm").mediaType,
    ).toBe("video/webm");
  });

  it("tells mp4 brands apart", () => {
    detected("video/mp4");
    const withBrand = (brand: string): Buffer =>
      Buffer.concat([Buffer.alloc(8), Buffer.from(brand), Buffer.alloc(4)]);

    expect(detectPlanAssetType(withBrand("qt  "), "a").mediaType).toBe(
      "video/quicktime",
    );
    expect(detectPlanAssetType(withBrand("M4A "), "a")).toEqual({
      mediaType: "audio/mp4",
      kind: "audio",
    });
    expect(detectPlanAssetType(withBrand("M4B "), "a").mediaType).toBe(
      "audio/mp4",
    );
    expect(detectPlanAssetType(withBrand("isom"), "a").mediaType).toBe(
      "video/mp4",
    );
  });

  it("recognizes office containers by name and plain zip otherwise", () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2]);

    expect(detectPlanAssetType(zip, "Report.DOCX")).toEqual({
      mediaType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      kind: "document",
    });
    expect(detectPlanAssetType(zip, "a.zip")).toEqual({
      mediaType: "application/zip",
      kind: "archive",
    });
    expect(detectPlanAssetType(zip, "noextension").mediaType).toBe(
      "application/zip",
    );
  });

  it("recognizes text by extension", () => {
    expect(detectPlanAssetType(Buffer.from("a,b\n1,2"), "x.csv")).toEqual({
      mediaType: "text/csv",
      kind: "document",
    });
    expect(detectPlanAssetType(Buffer.from("hello"), "x.unknown")).toEqual({
      mediaType: "text/plain",
      kind: "document",
    });
    expect(
      detectPlanAssetType(Buffer.from("a: 1 äö, ten chars"), "x.yml").mediaType,
    ).toBe("application/yaml");
  });

  it("checks only the complete part of a long head", () => {
    const head = Buffer.concat([
      Buffer.from("abcdef"),
      Buffer.from([0xe2, 0x82]),
    ]);

    expect(detectPlanAssetType(head, "x.txt").mediaType).toBe("text/plain");
  });

  it("treats binary, invalid and empty content as other", () => {
    const other = { mediaType: GENERIC, kind: "other" };

    expect(detectPlanAssetType(Buffer.from([1, 2, 3]), "x")).toEqual(other);
    expect(detectPlanAssetType(Buffer.from("ab\u0001cdefghij"), "x")).toEqual(
      other,
    );
    expect(
      detectPlanAssetType(Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0xfb]), "x"),
    ).toEqual(other);
    expect(detectPlanAssetType(Buffer.alloc(0), "x")).toEqual(other);
  });
});
