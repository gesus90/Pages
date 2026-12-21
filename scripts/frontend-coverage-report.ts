import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FRONTEND_COVERAGE_EXCLUDES,
  FRONTEND_COVERAGE_SECTIONS,
  FRONTEND_REPORTS_DIRECTORY,
  FRONTEND_SOURCE_GLOB,
  FRONTEND_TEST_GLOB,
  FRONTEND_TEST_RESULTS_FILE,
} from "../vitest.frontend.config";
import {
  describeCoverage,
  formatCoverageTable,
  summarySchema,
  testResultsSchema,
  toPosixPath,
} from "./coverage-report";

import type { CoverageEntry } from "./coverage-report";

interface FrontendCoverageEntry extends CoverageEntry {
  readonly section: string | null;
}

function readReport(file: string, problems: string[]): unknown {
  if (!existsSync(file)) {
    problems.push(`Missing report: ${file}`);
    return undefined;
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeTestCounts(
  root: string,
  directory: string,
  problems: string[],
): void {
  const report = readReport(
    path.join(directory, FRONTEND_TEST_RESULTS_FILE),
    problems,
  );
  const { testResults } = testResultsSchema.parse(
    report ?? { testResults: [] },
  );
  const expected = new Set(
    globSync(FRONTEND_TEST_GLOB, { cwd: root }).map(toPosixPath),
  );
  const rows = ["File\tTests\tPassed\tFailed\tNot run"];
  let executed = 0;
  for (const { name, assertionResults } of testResults) {
    const file = toPosixPath(path.relative(root, path.resolve(root, name)));
    if (!expected.delete(file)) {
      problems.push(`Unexpected frontend test result: ${file}`);
    }
    const total = assertionResults.length;
    const passed = assertionResults.filter(
      ({ status }) => status === "passed",
    ).length;
    const failed = assertionResults.filter(
      ({ status }) => status === "failed",
    ).length;
    const notRun = total - passed - failed;
    executed += passed + failed;
    if (total === 0 || passed !== total) {
      problems.push(`Empty, failed or incomplete frontend test file: ${file}`);
    }
    rows.push([file, total, passed, failed, notRun].join("\t"));
  }
  for (const file of expected) {
    problems.push(`Missing frontend test result: ${file}`);
  }
  if (executed === 0) problems.push("No frontend tests were executed.");
  writeFileSync(path.join(directory, "file-tests.tsv"), rows.join("\n") + "\n");
  console.info(
    `[frontend tests] ${executed} executed in ${testResults.length} files`,
  );
}

/** Lists production sources independently of which modules the suite imports. */
export function collectFrontendCoverageSources(root: string): string[] {
  return globSync(FRONTEND_SOURCE_GLOB, {
    cwd: root,
    exclude: FRONTEND_COVERAGE_EXCLUDES,
  })
    .map(toPosixPath)
    .sort();
}

/** Labels every source with its measurement and optional required package. */
export function buildFrontendCoverageInventory(
  root: string,
  summary: unknown,
): FrontendCoverageEntry[] {
  const parsed = summarySchema.parse(summary);
  return collectFrontendCoverageSources(root).map((file) => {
    const section = FRONTEND_COVERAGE_SECTIONS.find(({ include }) =>
      path.matchesGlob(file, include),
    );
    return {
      ...describeCoverage(root, file, parsed),
      section: section?.name ?? null,
    };
  });
}

function isUntested(entry: FrontendCoverageEntry): boolean {
  if (entry.status === "missing") return true;
  if (entry.status !== "open" || !entry.metrics) return false;
  return Object.values(entry.metrics).every(({ covered }) => covered === 0);
}

function writeSourceTables(
  directory: string,
  entries: readonly FrontendCoverageEntry[],
  problems: string[],
): void {
  function writeTable(name: string, rows: readonly CoverageEntry[]): void {
    writeFileSync(path.join(directory, name), formatCoverageTable(rows));
  }

  writeFileSync(
    path.join(directory, "scope-inventory.json"),
    `${JSON.stringify(entries, null, 2)}\n`,
  );
  const untested = entries.filter(isUntested);
  const required = entries.filter(({ section }) => section !== null);
  writeTable("frontend-files.tsv", entries);
  writeTable("untested-frontend.tsv", untested);
  writeTable("adopted-frontend.tsv", required);
  writeTable(
    "frontend-remaining-files.tsv",
    entries.filter(({ section }) => section === null),
  );
  for (const { name } of FRONTEND_COVERAGE_SECTIONS) {
    const selected = required.filter(({ section }) => section === name);
    writeTable(`${name}.tsv`, selected);
    if (!selected.some(({ status }) => status !== "not-applicable")) {
      problems.push(`No executable sources in required package: ${name}`);
    }
  }
  for (const { file, status } of required) {
    if (status === "missing" || status === "open") {
      problems.push(`Required frontend coverage ${status}: ${file}`);
    }
  }
  console.info(
    `[frontend coverage] ${entries.length} sources, ${required.length} required, ${untested.length} untested. See ${FRONTEND_REPORTS_DIRECTORY}/untested-frontend.tsv`,
  );
  console.info(formatCoverageTable(required));
}

/** Writes the inventory even if an empty or failed run left no measurements. */
export function writeFrontendCoverageInventory(root: string): void {
  const directory = path.join(root, FRONTEND_REPORTS_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const problems: string[] = [];
  const summary = readReport(
    path.join(directory, "coverage-summary.json"),
    problems,
  );
  const entries = buildFrontendCoverageInventory(root, summary ?? {});
  if (entries.length === 0)
    problems.push("The frontend source scope is empty.");
  writeSourceTables(directory, entries, problems);
  writeTestCounts(root, directory, problems);
  if (problems.length > 0) throw new Error(problems.join("\n"));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    writeFrontendCoverageInventory(
      fileURLToPath(new URL("../", import.meta.url)),
    );
  } catch (error: unknown) {
    console.error(error);
    process.exitCode = 1;
  }
}
