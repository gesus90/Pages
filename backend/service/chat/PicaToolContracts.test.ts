import { expect, it } from "vitest";

import { nativeToolInputSchema } from "./PicaToolContracts";

import type { PicaToolContract } from "./PicaToolContract";

function contractOf(
  properties: Record<string, unknown> | undefined,
  required?: string[],
): PicaToolContract {
  return {
    name: "tool",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      ...(properties === undefined ? {} : { properties }),
      ...(required === undefined ? {} : { required }),
    },
  };
}

it("drops the server-owned keys from schema and requirements", () => {
  const schema = nativeToolInputSchema(
    contractOf(
      {
        name: { type: "string" },
        operationId: { type: "string" },
        confirmation: { type: "string" },
      },
      ["name", "operationId"],
    ),
  );

  expect(schema.safeParse({ name: "a" }).success).toBe(true);
  expect(schema.safeParse({}).success).toBe(false);
  expect(schema.safeParse({ name: "a", operationId: "o" }).success).toBe(false);
});

it("accepts a contract without properties and requirements", () => {
  const schema = nativeToolInputSchema(contractOf(undefined));

  expect(schema.safeParse({}).success).toBe(true);
});

it("refuses a property that is no schema object", () => {
  expect(() => nativeToolInputSchema(contractOf({ a: "string" }))).toThrow(
    "Invalid static tool schema",
  );
  expect(() => nativeToolInputSchema(contractOf({ a: null }))).toThrow(
    "Invalid static tool schema",
  );
  expect(() => nativeToolInputSchema(contractOf({ a: [] }))).toThrow(
    "Invalid static tool schema",
  );
});
