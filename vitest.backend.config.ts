import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Every source type Vitest can load as a backend module. Test files use the
// same types, so a test is never measured as product source.
const SOURCE_FILE_EXTENSIONS = ".{ts,tsx,mts,cts,js,mjs,cjs}";
const TEST_FILE_EXTENSIONS = `.{test,spec}${SOURCE_FILE_EXTENSIONS}`;
const SOURCE_FILE_PATTERN = `*${SOURCE_FILE_EXTENSIONS}`;
const TEST_FILE_PATTERN = `*${TEST_FILE_EXTENSIONS}`;
export const BACKEND_SOURCE_GLOB = `backend/**/${SOURCE_FILE_PATTERN}`;
export const BACKEND_TEST_GLOB = `backend/**/${TEST_FILE_PATTERN}`;
export const BACKEND_DECLARATION_GLOB = "backend/**/*.d.{ts,mts,cts}";
export const BACKEND_REPORTS_DIRECTORY = "coverage/backend";
export const BACKEND_TEST_RESULTS_FILE = "test-results.json";
export const BACKEND_COVERAGE_EXCLUDES = [
  BACKEND_DECLARATION_GLOB,
  BACKEND_TEST_GLOB,
];
// The one required minimum for every metric of every measured backend file.
export const BACKEND_COVERAGE_MINIMUM = 100;
// Files no named package selects, such as the files of a new directory.
export const BACKEND_REMAINING_PACKAGE = "backend-remaining-files";
export const FIRST_SECTION_COVERAGE_GLOB = `backend/{discord,cache,concurrency}/**/${SOURCE_FILE_PATTERN}`;
export const SECOND_SECTION_COVERAGE_GLOB = `backend/{github,security,setup}/**/${SOURCE_FILE_PATTERN}`;
export const THIRD_SECTION_COVERAGE_GLOB = `backend/{storage,google,config,remote}/**/${SOURCE_FILE_PATTERN}`;
export const FOURTH_SECTION_COVERAGE_GLOB = `backend/{auth,logging}/**/${SOURCE_FILE_PATTERN}`;
export const FIFTH_SECTION_COVERAGE_GLOB = `backend/runtime/**/${SOURCE_FILE_PATTERN}`;

// Service subdirectories that belong to another package: the agents area and
// the packages with their own directory.
const SERVICE_DIRECTORIES_WITH_OTHER_PACKAGES = [
  "agents",
  "automation",
  "calendar",
  "chat",
  "conversation",
  "design",
  "discord",
  "employee",
  "events",
  "github",
  "google",
  "integrations",
  "interpreters",
  "management",
  "mcp",
  "mobile",
  "project",
  "remote",
  "runner",
  "search",
  "speech",
  "system",
  "task",
  "wiki",
] as const;

// Packages that group whole directories or named root files for the reports.
const DIRECTORY_PACKAGES = [
  {
    name: "first-section",
    include: FIRST_SECTION_COVERAGE_GLOB,
  },
  {
    name: "second-section",
    include: SECOND_SECTION_COVERAGE_GLOB,
  },
  {
    name: "third-section",
    include: THIRD_SECTION_COVERAGE_GLOB,
  },
  {
    name: "fourth-section",
    include: FOURTH_SECTION_COVERAGE_GLOB,
  },
  {
    name: "fifth-section",
    include: FIFTH_SECTION_COVERAGE_GLOB,
  },
  {
    name: "errors",
    include: `backend/error/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "agent-catalog-runtime-simulation",
    include: `backend/agents/{catalog,runtime,simulation}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "agent-providers",
    include: `backend/agents/providers/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "local-agent-sessions",
    include: `backend/agents/local/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "agent-acp",
    include: `backend/agents/acp/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "agent-cli",
    include: `backend/agents/cli/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "agent-base",
    include: `backend/agents/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-core-executor-postgres",
    include: `backend/database/{,executor/,postgres/}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-project-task-wiki-repositories",
    include: `backend/database/repositories/{{project,task,wiki}/**/,{Project,Task,Wiki}Repository}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-chat-conversation-repositories",
    include: `backend/database/repositories/{{chat,conversation}/**/,LiveChangeNotificationRepository}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-agent-repositories",
    include: `backend/database/repositories/{agents/**/,AgentConnectionRepository,agent/!(AgentPlan|Plan)*}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-agent-plan-repositories",
    include: `backend/database/repositories/agent/{AgentPlan{AccessRepository,AuditRepository,ChangeNotification,DeletionGuard,OneShotRepository,RemoteAccessRepository,Repository,ScriptApprovalRepository,StoredReferences,TeamRepository,TemplateRepository,WorkspaceRepository},PlanBridgeGrantRepository}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-runner-plan-run-repositories",
    include: `backend/database/repositories/{runner/**/,agent/{AgentPlan!(AccessRepository|AuditRepository|ChangeNotification|DeletionGuard|OneShotRepository|RemoteAccessRepository|Repository|ScriptApprovalRepository|StoredReferences|TeamRepository|TemplateRepository|WorkspaceRepository),Plan!(BridgeGrantRepository)}}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-automation-repositories",
    include: `backend/database/repositories/automation/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-employee-repositories",
    include: `backend/database/repositories/employee/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-calendar-event-repositories",
    include: `backend/database/repositories/{calendar,events}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-integration-repositories",
    include: `backend/database/repositories/{{mobile,remote,integrations,discord,google,mcp,speech}/**/,GitHubRepository}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-search-diagnosis-storage-repositories",
    include: `backend/database/repositories/{{search,diagnosis,storage}/**/,{StoredTextForm,SystemMetricsRepository}}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "database-remaining-repositories",
    include: `backend/database/repositories/{AdministrationActivityRepository,AuthorizationRepository,InstanceSettingsRepository,LegacyAccountProvisioning,ManagementAuditRepository,ManagementRepository,SessionRepository,User{,BoardPreferences,Group,Settings}Repository}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-wiki",
    include: `backend/service/wiki/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-task",
    include: `backend/service/task/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-project",
    include: `backend/service/project/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-calendar-events",
    include: `backend/service/{calendar,events}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-automation",
    include: `backend/service/automation/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-external-providers",
    include: `backend/service/{github,google,discord}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-remote-integrations",
    include: `backend/service/{remote,integrations}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-management-system-search",
    include: `backend/service/{management,system,interpreters,search}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-chat",
    include: `backend/service/chat/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-conversation",
    include: `backend/service/conversation/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-employee",
    include: `backend/service/employee/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-mcp",
    include: `backend/service/mcp/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-mobile",
    include: `backend/service/mobile/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-runner",
    include: `backend/service/runner/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-design",
    include: `backend/service/design/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-speech",
    include: `backend/service/speech/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-root-before-m",
    include: `backend/service/[0-9A-L]${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-root-from-m-and-remaining-directories",
    include: `backend/service/{[^0-9A-L],!(${SERVICE_DIRECTORIES_WITH_OTHER_PACKAGES.join("|")})/**/}${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-assets-branching-bridge",
    include: `backend/service/agents/{assets,branching,bridge}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-diagnosis-invocation",
    include: `backend/service/agents/{diagnosis,invocation}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-loop-recovery",
    include: `backend/service/agents/{loop,recovery}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-resources",
    include: `backend/service/agents/resources/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-runs",
    include: `backend/service/agents/runs/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-sessions",
    include: `backend/service/agents/sessions/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-stack-swarm",
    include: `backend/service/agents/{stack,swarm}/**/${SOURCE_FILE_PATTERN}`,
  },
  {
    name: "service-agent-tools-usage",
    include: `backend/service/agents/{tools,usage}/**/${SOURCE_FILE_PATTERN}`,
  },
] as const;

// File names cannot contain U+0000, so U+0001 is the lowest code point a name
// can hold. Starting every lower range there keeps the intervals gapless.
const LOWEST_FILE_NAME_CHARACTER = "\u0001";
const INTERVAL_BOUND_PATTERN = /^[A-Za-z]+$/;

function shiftCodePoint(character: string, offset: number): string {
  return String.fromCodePoint((character.codePointAt(0) ?? 0) + offset);
}

// Names that sort before `bound` by code points. A name whose stem is a proper
// prefix of `bound` needs its own alternative, because the dot of its
// extension is the character that sorts lower.
function namesBefore(bound: string): string[] {
  return [...bound].flatMap((character, index) => [
    `${bound.slice(0, index)}${SOURCE_FILE_EXTENSIONS}`,
    `${bound.slice(0, index)}[${LOWEST_FILE_NAME_CHARACTER}-${shiftCodePoint(character, -1)}]${SOURCE_FILE_PATTERN}`,
  ]);
}

// Names that sort at or after `bound` by code points.
function namesFrom(bound: string): string[] {
  return [
    `${bound}${SOURCE_FILE_PATTERN}`,
    ...[...bound].map(
      (character, index) =>
        `${bound.slice(0, index)}[^${LOWEST_FILE_NAME_CHARACTER}-${character}]${SOURCE_FILE_PATTERN}`,
    ),
  ];
}

// Names from `lower` (inclusive) up to `upper` (exclusive) by code points.
function namesBetween(lower: string, upper: string): string[] {
  let shared = 0;
  while (shared < lower.length && lower[shared] === upper[shared]) {
    shared++;
  }
  const prefix = upper.slice(0, shared);
  const first = lower.charAt(shared);
  const last = upper.charAt(shared);
  if (first === "") {
    return namesBefore(upper.slice(shared)).map((name) => prefix + name);
  }
  const middleFirst = shiftCodePoint(first, 1);
  const middleLast = shiftCodePoint(last, -1);
  const middle =
    middleFirst <= middleLast
      ? [`[${middleFirst}-${middleLast}]${SOURCE_FILE_PATTERN}`]
      : [];
  return [
    ...namesFrom(lower.slice(shared + 1)).map((name) => first + name),
    ...middle,
    ...namesBefore(upper.slice(shared + 1)).map((name) => last + name),
  ].map((name) => prefix + name);
}

// Selects the source files directly in `backend/service/agents/` whose names
// sort from `lower` (inclusive) up to `upper` (exclusive) by Unicode code
// points. An empty lower bound starts at the lowest name; without an upper
// bound the interval is open. Bounds are ASCII letters, which keeps every
// generated character range free of glob syntax.
function agentServiceRootIntervalGlob(lower: string, upper?: string): string {
  const bounds = upper === undefined ? [lower] : [lower, upper];
  const isValid =
    bounds.every(
      (bound) => bound === "" || INTERVAL_BOUND_PATTERN.test(bound),
    ) &&
    (upper === undefined || lower < upper);
  if (!isValid) {
    throw new Error(`Invalid agent service interval: ${bounds.join(" to ")}`);
  }
  const names =
    upper === undefined ? namesFrom(lower) : namesBetween(lower, upper);
  return `backend/service/agents/{${names.join(",")}}`;
}

// Packages that divide the files directly in `backend/service/agents/`.
const AGENT_SERVICE_ROOT_PACKAGES = [
  {
    name: "service-agent-root-before-plan-n",
    include: agentServiceRootIntervalGlob("", "AgentPlanN"),
  },
  {
    name: "service-agent-root-plan-n-to-q",
    include: agentServiceRootIntervalGlob("AgentPlanN", "AgentQ"),
  },
  {
    name: "service-agent-root-q-to-d",
    include: agentServiceRootIntervalGlob("AgentQ", "D"),
  },
  {
    name: "service-agent-root-d-to-p",
    include: agentServiceRootIntervalGlob("D", "P"),
  },
  {
    name: "service-agent-root-p-to-s",
    include: agentServiceRootIntervalGlob("P", "S"),
  },
  {
    name: "service-agent-root-from-s",
    include: agentServiceRootIntervalGlob("S"),
  },
] as const;

// Package assignment for the reports: a file belongs to the first package
// whose glob matches it. The last package matches every backend source, so a
// file in a new directory is measured and reported without a registration.
export const BACKEND_COVERAGE_SECTIONS = [
  ...DIRECTORY_PACKAGES,
  ...AGENT_SERVICE_ROOT_PACKAGES,
  { name: BACKEND_REMAINING_PACKAGE, include: BACKEND_SOURCE_GLOB },
] as const;

function testGlob(include: string): string {
  return include.replaceAll(SOURCE_FILE_EXTENSIONS, TEST_FILE_EXTENSIONS);
}

export const BACKEND_TEST_SECTIONS = BACKEND_COVERAGE_SECTIONS.map(
  ({ name, include }) => ({ name, include: testGlob(include) }),
);

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    name: "backend",
    environment: "node",
    include: [BACKEND_TEST_GLOB],
    reporters: ["default", "json"],
    outputFile: {
      json: `${BACKEND_REPORTS_DIRECTORY}/${BACKEND_TEST_RESULTS_FILE}`,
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
      include: [BACKEND_SOURCE_GLOB],
      exclude: BACKEND_COVERAGE_EXCLUDES,
      reportsDirectory: BACKEND_REPORTS_DIRECTORY,
      reporter: ["json", "json-summary"],
      skipFull: false,
      clean: true,
      reportOnFailure: true,
      processingConcurrency: 2,
      // Global thresholds apply to every measured file, so no file escapes the
      // per-file gate by falling outside a package glob.
      thresholds: {
        perFile: true,
        statements: BACKEND_COVERAGE_MINIMUM,
        branches: BACKEND_COVERAGE_MINIMUM,
        functions: BACKEND_COVERAGE_MINIMUM,
        lines: BACKEND_COVERAGE_MINIMUM,
      },
    },
  },
});
