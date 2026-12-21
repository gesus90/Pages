# AGENTS.md

# Pages Agent Instructions

Instructions for AI coding agents working in this repository.

## 1. Mandatory Coding Rules

**`GUIDELINES.md` is mandatory.**

Before writing, modifying, or generating source code, every agent MUST read and follow:

```text
GUIDELINES.md
```

The coding rules in `GUIDELINES.md` are not optional recommendations. They are the repository standard for:

- TypeScript
- React
- TypeDoc
- functions
- classes
- naming
- imports
- file structure
- async code
- error handling
- CSS
- SQL
- comments

If generated code conflicts with `GUIDELINES.md`, the code must be changed to comply with it.

The rules that a tool can check are enforced by `pnpm check` and `pnpm lint` (ESLint, no warnings allowed). Chapter 18 of `GUIDELINES.md` lists them. Do not switch a rule off, relax a limit, or add suppression comments to make code pass; change the code instead.

Do not weaken, bypass, reinterpret, or ignore the coding guidelines for convenience.

If an existing implementation conflicts with `GUIDELINES.md`, prefer the guidelines for new code unless the task explicitly requires preserving the existing pattern.

---

## 2. Project Context

Pages is a self-hosted project management and wiki application built with:

- React 19
- TypeScript
- Node.js
- Vite
- React Router
- PostgreSQL
- i18next

The application uses a static browser app with an API server and supports multiple users.

---

## 3. Required Reading Order

Before making changes, read:

1. `AGENTS.md`
2. `GUIDELINES.md`
3. the relevant existing source files
4. nearby implementations that may establish local patterns

`README.md` may be used for general project context.

Do not start implementing before the relevant coding rules and surrounding code are understood.

---

## 4. Architecture Boundaries

Use the intended dependency flow:

```text
Route / Loader
    ↓
Service
    ↓
Repository
    ↓
PostgreSQL executor
```

Responsibilities:

- **Routes / Loaders** handle request and route concerns.
- **Services** contain business logic.
- **Repositories** contain persistence and SQL.
- **React components** contain UI behavior and rendering.
- **Definitions** contain shared types and contracts.

Do not bypass these layers without a clear requirement.

---

## 5. Scope of Changes

When implementing a task:

- Change only what is required.
- Avoid unrelated refactors.
- Do not rename or move files without need.
- Do not rewrite working code because of personal preference.
- Do not add dependencies unless necessary.
- Preserve existing public APIs unless the task requires a change.
- Do not remove existing functionality unless requested.
- Keep local helpers, props and local types, and single-caller subcomponents (or local hooks) unexported in the same file as their sole caller while the file stays within the 600-line file limit (`max-lines: 600`) of `GUIDELINES.md`. Each function, method, and component still obeys the 100-line limit. Create separate files only for cross-module reuse or when a file would exceed 600 lines of code.

Prefer small, focused changes.

---

## 6. Frontend Changes

For frontend work:

- Follow all React, TypeScript, TypeDoc, and CSS rules from `GUIDELINES.md`.
- Preserve the existing visual language.
- Name colors by their semantic token (`bg-surface`, `text-muted-foreground`).
  The tokens carry the light and the dark palette; add a token with a value for
  both instead of a color in a component.
- Reuse existing components and patterns where practical.
- Keep desktop, tablet, and mobile behavior in mind.
- Keep user-facing text compatible with i18next.
- Preserve SSR compatibility.
- Style with Tailwind utility classes; use a CSS Module only for what utilities cannot express.
- Keep a component's props type, local types, local helpers, and single-caller section components or hooks in the same file as their sole caller while staying within the 600-line file limit (`max-lines: 600`).
- Keep every component and function within the 100-line limit of `GUIDELINES.md`; split oversized components into unexported local section components, helpers, and hooks in the same file first.
- Move section components, hooks, or props types into separate files (or a component folder next to the original file) only for cross-module reuse or when the file exceeds 600 lines of code.

Do not introduce a new UI pattern when an existing project pattern already solves the same problem.

Follow the design rules in [`DESIGN.md`](DESIGN.md): theme radii, the
graduation of inner radii, and rounded scroll surfaces as a clipping shell that
carries radius, fill, ring and shadow while the scrolling viewport inside keeps
none of them, so the scrollbar stays inside the rounding.
The sidebar of the agent terminal follows chapter 3 of `DESIGN.md` for every
provider: block order, rhythm, the 60 px Context block, the Usage rows and the
single `–` placeholder. A new provider changes the data, never the layout.

---

## 7. Backend Changes

For backend work:

- Follow all TypeScript, TypeDoc, function, class, and error-handling rules from `GUIDELINES.md`.
- Keep business logic in services.
- Keep SQL in repositories.
- Keep request-specific logic out of repositories.
- Validate external input before use.
- Keep authorization checks server-side.
- Do not expose backend-only data to the client.
- Put temporary files in `~/.pages/tmp`, each kind in its own subfolder, through
  `pagesTempDirectory()` from `backend/config/PagesTempDirectory.ts`. Never use
  `tmpdir()` or `/tmp`: the Pages services run with a private `/tmp`, so agents,
  script owners and worker units in the account's service manager cannot see it.
- Keep local helper functions and single-module types in the same file as their sole caller while the file stays within the 600-line file limit (`max-lines: 600`).
- Keep every function and method within the 100-line limit of `GUIDELINES.md`.
- Split a repository or service into separate files (one small class per aggregate, keeping the original class as a thin facade when other code depends on its public API) only for cross-module reuse or when the file exceeds 600 lines of code.
- `backend/service/chat/pica/AGENTS.md` and `SOUL.md` are runtime instructions of the Pica chatbot, not instructions for coding agents. Change them only when a task asks to change Pica's identity or rules.

---

## 8. Database Changes

For database work:

- Follow all SQL formatting and structure rules from `GUIDELINES.md`.
- PostgreSQL is the only runtime database and `databaseUrl` is required after
  setup. Do not add another runtime database driver, dialect or fallback.
- Add schema changes as a numbered `.sql` file in
  `backend/database/postgres/migrations/`. The DuckDB development dependency is
  retained only for the offline transfer command (`scripts/db-transfer/`), which
  checks the frozen source migration names directly without historical DuckDB
  SQL files.
- Do not rewrite previously applied migrations.
- Keep SQL explicit and readable.
- Parameterize dynamic values.
- Update related repository code and shared types when required.

---

## 9. Validation during the test and CI restart

The previous test suites, test runners, fixtures, coverage tooling and CI
workflows have been removed and are rebuilt in separate steps. The backend
unit-test foundation provides `pnpm run test:backend`; behavior tests and
additional suites require their own assignment. The repository CI workflow
`.github/workflows/backend-tests.yml` runs on a push to `main`, installs
from the frozen lockfile and runs `pnpm run test:backend`. Test, coverage and
setup errors fail the job; the coverage tables and machine-readable reports
stay available as artifacts. The workflow has no pull-request, tag, schedule
or manual trigger.

The [frontend suite](docs/FrontendTesting.md) has its own command
`pnpm run test:frontend` and workflow `.github/workflows/frontend-tests.yml`.
Only a push to `main` triggers it. Keep frontend tests next to their sources in
`app/` or `definition/`. Use the shared helpers in `scripts/frontend-testing/`
for jsdom, React, hooks, SSR and controlled dependencies. Mock server calls,
network, time and randomness. Use no real browser, database or live service.
Keep discovery and measurement complete. Add each required directory to
`FRONTEND_COVERAGE_SECTIONS` in `vitest.frontend.config.ts` with 100% required
per file for statements, branches, functions and lines. Preserve untested
sources in `coverage/frontend/` reports. Empty runs fail. Do not skip cases,
suppress warnings or add coverage ignores.

The PostgreSQL integration suite (`pnpm run test:integration`,
`docs/PostgresIntegration.md`) is a separate command with its own workflow
`.github/workflows/postgres-integration.yml` and its own report; it does not
replace the unit coverage. Do not invoke removed test commands or reintroduce
old suites as a fallback.

On every push to `main`, the `Pages check` job in `.github/workflows/ci.yml`
runs `pnpm run check` and `pnpm run lint`. The test suites run in their own
workflows.

`pnpm run check` and `pnpm run lint` remain static checks; neither proves
functional behavior. Follow the validation scope of the current assignment,
use isolated checks with mocked external boundaries where appropriate, and
report only commands actually executed. Do not start live services or access
live data for validation without authorization.

Dependency setup and source fingerprints remain available to general agent
plans:

- `node scripts/qa-evidence.mjs preflight --scope pages --install` repairs
  dependencies from the frozen lockfile.
- `node scripts/qa-evidence.mjs fingerprint --scope pages [--manifest <file>]`
  identifies the source population and installed dependency state.
- `node scripts/qa-evidence.mjs gate --scope pages [--evidence <file>] [--previous <file>]`
  runs `corepack pnpm --version`, `check` and `lint` once on the clean,
  committed HEAD and writes evidence with exit codes, signals, start errors
  and log paths. Exit 1 means code findings a repair can fix; exit 3 means a
  start, signal, resource, package manager or address space failure, a dirty
  tree, or a repeat on the HEAD of a failed `--previous` run, which no code
  repair can fix. Run it in the native agent context: the script runtime
  limits the address space to 1 GiB, under which the checks cannot start.
- `node scripts/qa-evidence.mjs verify --scope pages --evidence <file>` exits
  0 only when that evidence shows every step green on exactly the current,
  clean HEAD; a used-up loop count never replaces it.

Backup restoration verification and offline database transfer remain operating
commands. They are not an automated behavior suite. See
[PostgreSQL operations](docs/PostgresMigration.md) and the
[removal inventory](docs/TestCiRemoval.md) for retained uses and external
plan dependencies.

Generated output never belongs in a source path. Keep existing reports;
ignores for generated output remain explicit in `scripts/source-population.mjs`
and `eslint.config.js`.

---

## 10. Generated and Local Files

Do not intentionally modify or commit generated or local-only files such as:

```text
dist/
node_modules/
coverage/
.env
*.log
```

Modify source files instead of generated output.

---

## 11. When Requirements Are Unclear

If a requirement is ambiguous:

1. follow `GUIDELINES.md`,
2. follow the existing repository structure,
3. preserve current behavior,
4. choose the smallest reasonable implementation,
5. avoid speculative features or abstractions.

Do not use ambiguity as a reason to ignore the coding guidelines.

---

## 12. Completion Rules

Before considering a task complete:

- Confirm the requested behavior is implemented.
- Confirm changed code follows `GUIDELINES.md`.
- Run `pnpm run check` and `pnpm run lint` unless the current assignment explicitly prohibits execution. These static checks do not demonstrate functional behavior. Document the checks actually run and any validation handed to a separate QA step.
- Confirm no unrelated code was changed.
- Confirm types and interfaces match the implementation.
- Update documentation only when documented behavior changed.
- When documented behavior changed, name the affected Pages wiki pages in the report so they can be checked; the wiki maintenance rules are linked from `docs/wiki/WikiPflege.md`.
- Clearly mention unresolved assumptions or limitations.

A task is not complete if the implementation violates `GUIDELINES.md`.

---

## 13. Forbidden Agent Behavior

Do not:

- ignore or partially apply `GUIDELINES.md`
- generate code before reading the relevant guidelines
- introduce `any`, unsafe casts, weak naming, or undocumented public APIs contrary to the guidelines
- perform broad refactors without request
- add speculative features
- present placeholder implementations as complete
- duplicate existing abstractions
- add unnecessary dependencies
- bypass architecture layers without need
- weaken types to silence errors
- remove tests to make changes pass
- hardcode secrets or environment-specific values
- edit generated files instead of their sources
- invent a new coding style when `GUIDELINES.md` already defines one
- split single-caller local helpers, props types, or subcomponents into separate files while the enclosing file fits within the 600-line limit and no cross-module reuse requires it

---

## 14. Pica Mobile

The native Pica app lives in its own GitHub project "Pica Mobile" and is no
part of this repository. The Pages side of the app (`backend/service/mobile/`,
the mobile connection settings, push notifications and the WebSocket protocols
`chat.v1`, `plans.v1`, `plans.flow.v1`, `plans.control.v1`, `plans.edit.v1`, `conversations.v1` and `calendar.v1`) is ordinary Pages source and follows this file and
`GUIDELINES.md`. Do not add app code or an app dependency to Pages.

## 15. Planning References in Project Content

Do not add references to tickets, epics, initiatives, subtasks, milestones or
their keys and numbers to new or changed project content. This includes links
to ticket pages and phrases such as "siehe Ticket …", "gemäß Epic …" and
"seit Ticket …". A ticket key consists of a project prefix, a separator and a
running number. The ban covers every capitalization, hyphens, underscores and
spaces as separators, ranges and lists.

Also ban all other internal planning numbers: work packages (a letter with a
running number and subnumber, including "Arbeitspaket …", "… Nachlauf" and
ranges), and decisions, topics and functions (a letter with a running number).
They remain banned in square or round brackets, table columns, legends and
page titles, and in phrases such as "umgesetzt in Arbeitspaket …",
"gemäß Entscheidung …" and "Stand nach …".

Apply this rule throughout the project: repository Markdown and other
documentation; wiki pages, titles and link texts; the GitHub project and
repository, including issues and pull requests with titles, descriptions
and comments, commits, branches, tags, releases and release descriptions;
source code and comments; test files, names and descriptions; interface
and translation texts; error messages; and file and directory names.

Describe the behavior, rule or reason directly so readers without access to
the team's planning can understand it. Use keys and planning numbers in
assignments only to understand the task; never copy them into content outside
the ticket system.

Tickets in the ticket system itself may contain keys and references to other
tickets in their titles, descriptions, comments, links and epic or subtask
hierarchy, because they serve planning. The product's own ticket system may
process ticket keys as domain data in code, fields and sample data and use
neutral example keys when required for that function; these must never refer
to or explain a real development planning ticket. Product version numbers and
database migration numbers are technical product numbers, not planning numbers.
