import { globSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { z } from "zod";

import {
  BACKEND_COVERAGE_EXCLUDES,
  BACKEND_COVERAGE_SECTIONS,
  BACKEND_DECLARATION_GLOB,
  BACKEND_REMAINING_PACKAGE,
  BACKEND_REPORTS_DIRECTORY,
  BACKEND_SOURCE_GLOB,
  BACKEND_TEST_GLOB,
  BACKEND_TEST_RESULTS_FILE,
  BACKEND_TEST_SECTIONS,
} from "../vitest.backend.config";

const METRIC_NAMES = ["statements", "branches", "functions", "lines"] as const;
// Backend files that no test runner executes as code, each with its reason.
// Every other file must be a source, test or declaration file.
const NON_EXECUTABLE_BACKEND_FILES = [
  {
    include: "backend/database/postgres/migrations/*.sql",
    reason: "SQL migration; checked by the PostgreSQL integration suite",
  },
  {
    include: "backend/**/*.md",
    reason: "Documentation or runtime instructions",
  },
  {
    include: "backend/agents/*-patch/{LICENSE,manifest.json,*.patch}",
    reason: "Patch artifact for an external agent build",
  },
] as const;
const metricSchema = z.object({
  total: z.number().int().nonnegative(),
  covered: z.number().int().nonnegative(),
  pct: z.union([z.number(), z.literal("Unknown")]),
});
const summarySchema = z.record(
  z.string(),
  z.object({
    statements: metricSchema,
    branches: metricSchema,
    functions: metricSchema,
    lines: metricSchema,
  }),
);
const testResultsSchema = z.object({
  testResults: z.array(
    z.object({
      name: z.string(),
      assertionResults: z.array(
        z.object({
          status: z.enum(["passed", "failed", "skipped", "todo", "pending"]),
        }),
      ),
    }),
  ),
});

type BackendCoverageSection =
  (typeof BACKEND_COVERAGE_SECTIONS)[number]["name"];
type BackendTestSection = (typeof BACKEND_TEST_SECTIONS)[number]["name"];
type ModuleCoverage = z.infer<typeof summarySchema>[string];

interface InventoryEvidence {
  readonly files: readonly BackendFileEntry[];
  readonly executedTests: ReadonlySet<string>;
  readonly summary: z.infer<typeof summarySchema>;
  readonly entries: readonly BackendCoverageEntry[];
}

interface BackendSectionTestCounts {
  readonly section: BackendTestSection;
  files: number;
  total: number;
  passed: number;
  failed: number;
  notRun: number;
}

/** One file below `backend/` and the way the backend suite handles it. */
export interface BackendFileEntry {
  readonly file: string;
  readonly kind:
    "source" | "test" | "declaration" | "not-executable" | "unclassified";
  readonly section?: string;
  readonly reason?: string;
}

/** One source module, including modules absent from the provider's report. */
export interface BackendCoverageEntry {
  readonly file: string;
  readonly section: BackendCoverageSection;
  readonly status: "covered" | "open" | "not-applicable" | "missing";
  readonly metrics: ModuleCoverage | null;
  readonly reason?: string;
}

function isTypeOnlyStatement(statement: ts.Statement): boolean {
  if (
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEmptyStatement(statement)
  ) {
    return true;
  }
  if (ts.isImportDeclaration(statement)) {
    return statement.importClause?.isTypeOnly === true;
  }
  if (ts.isExportDeclaration(statement)) {
    return (
      statement.isTypeOnly ||
      (statement.moduleSpecifier === undefined &&
        statement.exportClause !== undefined &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.length === 0)
    );
  }
  return false;
}

function declarationReason(file: string): string | undefined {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  if (source.statements.every(isTypeOnlyStatement)) {
    return "Type declarations only";
  }
  if (
    source.statements.every(
      (statement) =>
        isTypeOnlyStatement(statement) ||
        (ts.isExportDeclaration(statement) &&
          statement.moduleSpecifier !== undefined &&
          statement.exportClause !== undefined &&
          ts.isNamedExports(statement.exportClause)),
    )
  ) {
    return "Named re-exports with no implementation in this file";
  }
  return undefined;
}

function isEmptyClassStatement(statement: ts.Statement): boolean {
  return ts.isClassDeclaration(statement) && statement.members.length === 0;
}

/** An entry without any measurement point is unmeasurable only for a source of empty classes. */
function emptyClassReason(
  file: string,
  metrics: ModuleCoverage | undefined,
): string | undefined {
  if (!metrics || METRIC_NAMES.some((name) => metrics[name].total !== 0)) {
    return undefined;
  }
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  return source.statements.every(
    (statement) =>
      isTypeOnlyStatement(statement) || isEmptyClassStatement(statement),
  )
    ? "Empty class declarations only; no measurable code"
    : undefined;
}

function toPosixPath(file: string): string {
  return file.split(path.sep).join("/");
}

function sectionForFile<Section extends string>(
  file: string,
  sections: readonly { name: Section; include: string }[],
): Section {
  const section = sections.find((entry) =>
    path.matchesGlob(file, entry.include),
  );
  if (!section) throw new Error(`File outside the backend test scope: ${file}`);
  return section.name;
}

function moduleStatus(
  metrics: ModuleCoverage | undefined,
): BackendCoverageEntry["status"] {
  if (metrics) {
    if (METRIC_NAMES.every((name) => metrics[name].total === 0))
      return "missing";
    return METRIC_NAMES.every(
      (name) => metrics[name].covered === metrics[name].total,
    )
      ? "covered"
      : "open";
  }
  return "missing";
}

function writeTable(directory: string, name: string, table: string): void {
  writeFileSync(path.join(directory, name), table);
}

/** Writes the per-section test counts and returns the files Vitest reported. */
function writeBackendTestCounts(root: string, directory: string): Set<string> {
  const report: unknown = JSON.parse(
    readFileSync(path.join(directory, BACKEND_TEST_RESULTS_FILE), "utf8"),
  );
  const sections = countBackendTests(root, report);
  const table = [
    "Section\tFiles\tTests\tPassed\tFailed\tNot run",
    ...sections.map(({ section, files, total, passed, failed, notRun }) =>
      [section, files, total, passed, failed, notRun].join("\t"),
    ),
    "",
  ].join("\n");
  writeTable(directory, "section-tests.tsv", table);
  writeTable(
    directory,
    "section-tests.json",
    `${JSON.stringify(sections, null, 2)}\n`,
  );
  console.info("[backend tests] Test counts by section");
  console.info(table);
  return new Set(
    testResultsSchema
      .parse(report)
      .testResults.map(({ name }) =>
        toPosixPath(path.relative(root, path.resolve(root, name))),
      ),
  );
}

/** Counts collected Vitest cases by the section that selected their test file. */
export function countBackendTests(
  root: string,
  report: unknown,
): BackendSectionTestCounts[] {
  const { testResults } = testResultsSchema.parse(report);
  const counts = new Map<BackendTestSection, BackendSectionTestCounts>(
    BACKEND_TEST_SECTIONS.map(({ name }) => [
      name,
      { section: name, files: 0, total: 0, passed: 0, failed: 0, notRun: 0 },
    ]),
  );
  for (const { name, assertionResults } of testResults) {
    const file = toPosixPath(path.relative(root, path.resolve(root, name)));
    const section = sectionForFile(file, BACKEND_TEST_SECTIONS);
    const sectionCounts = counts.get(section);
    if (!sectionCounts) {
      throw new Error(`Unknown backend test section: ${section}`);
    }
    sectionCounts.files++;
    sectionCounts.total += assertionResults.length;
    for (const { status } of assertionResults) {
      if (status === "passed") sectionCounts.passed++;
      else if (status === "failed") sectionCounts.failed++;
      else sectionCounts.notRun++;
    }
  }
  return [...counts.values()];
}

/** Lists the full measurement scope without loading any application module. */
export function collectBackendCoverageSources(root: string): string[] {
  return globSync(BACKEND_SOURCE_GLOB, {
    cwd: root,
    exclude: BACKEND_COVERAGE_EXCLUDES,
  })
    .map(toPosixPath)
    .sort();
}

function classifyBackendFile(file: string): BackendFileEntry {
  if (path.matchesGlob(file, BACKEND_TEST_GLOB)) {
    return {
      file,
      kind: "test",
      section: sectionForFile(file, BACKEND_TEST_SECTIONS),
    };
  }
  if (path.matchesGlob(file, BACKEND_DECLARATION_GLOB)) {
    return {
      file,
      kind: "declaration",
      reason: "TypeScript declaration file; no executable code",
    };
  }
  if (path.matchesGlob(file, BACKEND_SOURCE_GLOB)) {
    return {
      file,
      kind: "source",
      section: sectionForFile(file, BACKEND_COVERAGE_SECTIONS),
    };
  }
  const rule = NON_EXECUTABLE_BACKEND_FILES.find((entry) =>
    path.matchesGlob(file, entry.include),
  );
  return rule
    ? { file, kind: "not-executable", reason: rule.reason }
    : {
        file,
        kind: "unclassified",
        reason: "No source, test or documented non-executable file type",
      };
}

/** Classifies every file below `backend/`, so no file leaves the suite unseen. */
export function buildBackendFileInventory(root: string): BackendFileEntry[] {
  return readdirSync(path.join(root, "backend"), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      toPosixPath(path.relative(root, path.join(entry.parentPath, entry.name))),
    )
    .sort()
    .map(classifyBackendFile);
}

/** Formats the complete backend file inventory with package and reason. */
export function formatBackendFileTable(
  entries: readonly BackendFileEntry[],
): string {
  return [
    "File\tKind\tPackage\tReason",
    ...entries.map((entry) =>
      [entry.file, entry.kind, entry.section ?? "", entry.reason ?? ""].join(
        "\t",
      ),
    ),
    "",
  ].join("\n");
}

/** Reconciles measured modules with the source scope and preserves every metric. */
export function buildBackendCoverageInventory(
  root: string,
  summary: unknown,
): BackendCoverageEntry[] {
  const parsedSummary = summarySchema.parse(summary);
  return collectBackendCoverageSources(root).map((file) => {
    const absolutePath = path.resolve(root, file);
    const metrics = parsedSummary[absolutePath];
    const section = sectionForFile(file, BACKEND_COVERAGE_SECTIONS);
    const reason =
      declarationReason(absolutePath) ??
      emptyClassReason(absolutePath, metrics);
    return {
      file,
      section,
      status: reason ? "not-applicable" : moduleStatus(metrics),
      metrics: metrics ?? null,
      ...(reason ? { reason } : {}),
    };
  });
}

/** Formats all four metrics, retaining absent measurements and zero-item metrics. */
export function formatBackendCoverageTable(
  entries: readonly BackendCoverageEntry[],
): string {
  const rows = entries.map((entry) => {
    const percentages = METRIC_NAMES.map((name) => {
      const metric = entry.metrics?.[name];
      if (entry.reason || !metric || metric.total === 0) return "n/a";
      return `${metric.pct}% (${metric.covered}/${metric.total})`;
    });
    return [entry.file, entry.status, ...percentages, entry.reason ?? ""].join(
      "\t",
    );
  });
  return [
    "File\tStatus\tStatements\tBranches\tFunctions\tLines\tReason",
    ...rows,
    "",
  ].join("\n");
}

function writeBackendFileInventory(
  directory: string,
  files: readonly BackendFileEntry[],
): void {
  writeTable(directory, "backend-files.tsv", formatBackendFileTable(files));
  writeTable(
    directory,
    "backend-files.json",
    `${JSON.stringify(files, null, 2)}\n`,
  );
  const kinds = [...new Set(files.map((entry) => entry.kind))].sort();
  const counts = kinds.map(
    (kind) => `${files.filter((entry) => entry.kind === kind).length} ${kind}`,
  );
  console.info(
    `[backend files] ${files.length} files: ${counts.join(", ")}; ${BACKEND_REPORTS_DIRECTORY}/backend-files.tsv`,
  );
}

function writeSectionReports(
  directory: string,
  entries: readonly BackendCoverageEntry[],
): void {
  for (const { name } of BACKEND_COVERAGE_SECTIONS) {
    const selected = entries.filter((entry) => entry.section === name);
    writeTable(directory, `${name}.tsv`, formatBackendCoverageTable(selected));
    console.info(
      `[backend coverage] ${name}: ${selected.length} modules, ${selected.filter((entry) => entry.status === "open").length} open; ${BACKEND_REPORTS_DIRECTORY}/${name}.tsv`,
    );
  }
  const remaining = entries.filter(
    (entry) => entry.section === BACKEND_REMAINING_PACKAGE,
  );
  if (remaining.length > 0) {
    console.warn(
      `[backend coverage] ${remaining.length} modules belong to no named package and are reported in ${BACKEND_REMAINING_PACKAGE}: ${remaining.map((entry) => entry.file).join(", ")}`,
    );
  }
}

function fileNames(selected: readonly { readonly file: string }[]): string[] {
  return selected.map((entry) => entry.file);
}

function describeProblem(label: string, files: readonly string[]): string[] {
  return files.length > 0 ? [`${label}: ${files.join(", ")}`] : [];
}

/** Lists every gap between the backend files, the test results and the coverage report. */
function collectInventoryProblems(
  root: string,
  inventory: InventoryEvidence,
): string[] {
  const { files, executedTests, summary, entries } = inventory;
  const sources = new Set(entries.map((entry) => entry.file));
  const measuredOutside = Object.keys(summary)
    .filter((key) => key !== "total")
    .map((key) => toPosixPath(path.relative(root, key)))
    .filter((file) => !sources.has(file));
  return [
    ...describeProblem(
      "Backend files of no known kind",
      fileNames(files.filter((entry) => entry.kind === "unclassified")),
    ),
    ...describeProblem(
      "Discovered test files without test results",
      fileNames(
        files.filter(
          (entry) => entry.kind === "test" && !executedTests.has(entry.file),
        ),
      ),
    ),
    ...describeProblem(
      "Measured files outside the source inventory",
      measuredOutside,
    ),
    ...describeProblem(
      "Executable modules missing coverage measurements",
      fileNames(entries.filter((entry) => entry.status === "missing")),
    ),
    ...describeProblem(
      "Required modules below complete coverage",
      fileNames(entries.filter((entry) => entry.status === "open")),
    ),
  ];
}

/** Reads the generated coverage artifacts and writes separate complete scope inventories. */
export function writeBackendCoverageInventory(root: string): void {
  const directory = path.join(root, BACKEND_REPORTS_DIRECTORY);
  const files = buildBackendFileInventory(root);
  writeBackendFileInventory(directory, files);
  const executedTests = writeBackendTestCounts(root, directory);
  const summary = summarySchema.parse(
    JSON.parse(
      readFileSync(path.join(directory, "coverage-summary.json"), "utf8"),
    ),
  );
  const entries = buildBackendCoverageInventory(root, summary);
  if (entries.length === 0) {
    throw new Error("The backend coverage source scope is empty.");
  }
  writeTable(
    directory,
    "scope-inventory.json",
    `${JSON.stringify(entries, null, 2)}\n`,
  );
  writeSectionReports(directory, entries);
  const table = formatBackendCoverageTable(entries);
  writeTable(directory, "adopted-backend.tsv", table);
  const problems = collectInventoryProblems(root, {
    files,
    executedTests,
    summary,
    entries,
  });
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
  console.info("[backend coverage] Adopted modules (per-file thresholds)");
  console.info(table);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    writeBackendCoverageInventory(
      fileURLToPath(new URL("../", import.meta.url)),
    );
  } catch (error: unknown) {
    console.error(error);
    process.exitCode = 1;
  }
}
