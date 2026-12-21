import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const EXTENSIONS = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const SOURCE_PATTERN = `*.${EXTENSIONS}`;
const FRONTEND_ROOTS = "{app,definition}";

export const FRONTEND_SOURCE_GLOB = `${FRONTEND_ROOTS}/**/${SOURCE_PATTERN}`;
export const FRONTEND_TEST_GLOB = `${FRONTEND_ROOTS}/**/*.{test,spec}.${EXTENSIONS}`;
export const FRONTEND_COVERAGE_EXCLUDES = [
  `${FRONTEND_ROOTS}/**/*.d.{ts,mts,cts}`,
  FRONTEND_TEST_GLOB,
];
export const FRONTEND_REPORTS_DIRECTORY = "coverage/frontend";
export const FRONTEND_TEST_RESULTS_FILE = "test-results.json";

// Extend the required packages without narrowing discovery or measurement.
export const FRONTEND_COVERAGE_SECTIONS = [
  {
    name: "service-worker",
    include: `app/service-worker/**/${SOURCE_PATTERN}`,
  },
] as const;

const REQUIRED_COVERAGE = {
  perFile: true,
  statements: 100,
  branches: 100,
  functions: 100,
  lines: 100,
} as const;

export default defineConfig({
  root: ROOT,
  resolve: { alias: { "@": ROOT } },
  test: {
    name: "frontend",
    environment: "jsdom",
    include: [FRONTEND_TEST_GLOB],
    setupFiles: ["./scripts/frontend-testing/setup.ts"],
    reporters: ["default", "json"],
    outputFile: {
      json: `${FRONTEND_REPORTS_DIRECTORY}/${FRONTEND_TEST_RESULTS_FILE}`,
    },
    pool: "forks",
    maxWorkers: 2,
    isolate: true,
    allowOnly: false,
    passWithNoTests: false,
    clearMocks: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: "v8",
      include: [FRONTEND_SOURCE_GLOB],
      exclude: FRONTEND_COVERAGE_EXCLUDES,
      reportsDirectory: FRONTEND_REPORTS_DIRECTORY,
      reporter: ["json", "json-summary"],
      skipFull: false,
      clean: true,
      reportOnFailure: true,
      processingConcurrency: 2,
      thresholds: Object.fromEntries(
        FRONTEND_COVERAGE_SECTIONS.map(
          ({ include }) => [include, REQUIRED_COVERAGE] as const,
        ),
      ),
    },
  },
});
