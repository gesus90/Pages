import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { z } from "zod";

const METRIC_NAMES = ["statements", "branches", "functions", "lines"] as const;
const metricSchema = z.object({
  total: z.number().int().nonnegative(),
  covered: z.number().int().nonnegative(),
  pct: z.union([z.number(), z.literal("Unknown")]),
});
export const summarySchema = z.record(
  z.string(),
  z.object({
    statements: metricSchema,
    branches: metricSchema,
    functions: metricSchema,
    lines: metricSchema,
  }),
);
export const testResultsSchema = z.object({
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

type ModuleCoverage = z.infer<typeof summarySchema>[string];

/** One source module, including modules absent from the provider's report. */
export interface CoverageEntry {
  readonly file: string;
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

/** Normalizes local paths for the glob patterns and report tables. */
export function toPosixPath(file: string): string {
  return file.split(path.sep).join("/");
}

function moduleStatus(
  metrics: ModuleCoverage | undefined,
): CoverageEntry["status"] {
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

/** Keeps missing measurements distinct from sources without executable code. */
export function describeCoverage(
  root: string,
  file: string,
  summary: z.infer<typeof summarySchema>,
): CoverageEntry {
  const absolutePath = path.resolve(root, file);
  const metrics = summary[absolutePath];
  const reason =
    declarationReason(absolutePath) ?? emptyClassReason(absolutePath, metrics);
  return {
    file,
    status: reason ? "not-applicable" : moduleStatus(metrics),
    metrics: metrics ?? null,
    ...(reason ? { reason } : {}),
  };
}

/** Formats all four metrics, retaining absent measurements and zero-item metrics. */
export function formatCoverageTable(entries: readonly CoverageEntry[]): string {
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
