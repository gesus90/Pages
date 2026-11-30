import type { Assertion } from "vitest";

declare module "vitest" {
  interface ExpectStatic {
    /**
     * Takes the checked value as `unknown`. The generic overload creates one
     * `Assertion` instantiation per distinct value type, which multiplies the
     * type checker's memory use across thousands of test assertions; this
     * overload comes first and lets every call share a single instantiation.
     *
     * @param actual - The value under test.
     * @param message - Optional text shown when the assertion fails.
     * @returns The assertion chain for the value.
     */
    (actual: unknown, message?: string): Assertion<void, unknown>;
  }
}
