# Frontend testing

Run `pnpm run test:frontend` from the repository root. It runs Vitest with
`vitest.frontend.config.ts` and V8, then processes the JSON results with
`scripts/frontend-coverage-report.ts`. Both commands must succeed. The
[backend suite](BackendTesting.md) has its own discovery and output directory.

## Writing a case

Place `*.test.*` or `*.spec.*` files next to their sources under `app/` or
`definition/`. The supported extensions are `.ts`, `.tsx`, `.mts`, `.cts`,
`.js`, `.jsx`, `.mjs` and `.cjs`. Import Vitest functions explicitly. For a
focused run, pass a file path to
`pnpm exec vitest run --config vitest.frontend.config.ts`. Use the full
command for the complete inventory.

The default environment is jsdom. Import helpers from
`@/scripts/frontend-testing/render` and `@/scripts/frontend-testing/boundaries`.

- For a pure function, call it with ordinary, boundary and invalid inputs.
  Check the observable result or error.
- For a component, `renderFrontend(element, options)` returns Testing Library
  queries and a `user` session from user-event. Await interactions and check
  visible behavior, including keyboard use, permissions, loading and errors.
- For a hook, `renderFrontendHook(callback, options)` supports `initialProps`,
  `result.current`, `rerender` and `unmount`. Wrap updates in Testing Library's
  `act` when calling a state-changing callback directly.
- For server rendering, put `// @vitest-environment node` at the top of the
  file so browser globals are absent even during imports. Await
  `renderFrontendSsr(element, options)` for a complete HTML string. The
  static router resolves its root loader in memory.

All render helpers accept `route`, `language` and `theme`. Defaults are `/`,
the application's default language and color mode, and the standard design.
Each render has its own router and i18next instance. The DOM helpers expose
the settings on the document root and in the router's `root` loader data.

Use `stubFrontendFetch()` to queue responses or errors on the returned mock.
Pass a local implementation for request-dependent responses. Unconfigured
requests reject. Mock server modules at the import boundary before the
subject loads. Use `setFrontendTime(instant)` for a fixed date with working
interaction timers and `stubFrontendRandom(fraction, uuid)` for deterministic
numbers, bytes and UUIDs. The setup unmounts React trees and restores
document attributes, translations, clocks, spies and global stubs after
each case. Keep external services, browsers and databases out of this suite.

## Coverage and failure conditions

Every source in both trees is listed, including unimported modules. Only
test files and TypeScript declaration files are outside measurement.
`FRONTEND_COVERAGE_SECTIONS` starts with `app/service-worker/`. Add a named
directory glob to this list when adopting another area. The same list drives
the Vitest thresholds and report validation. Each required file must reach
100% of statements, branches, functions and lines. Keep the discovery and
source globs unchanged.

A metric with no measurable items is `n/a`. Files containing only types or
named re-exports, and empty classes without measurement points, receive a
reason and the status `not-applicable`. An executable file with no measurement
or only zero totals is `missing`. A partial measurement is `open`. Both fail
in a required area. An empty required package also fails.

Empty runs, missing results, failed or skipped cases, pending work, and
setup or report errors fail the command. Do not ignore coverage, lower
thresholds, focus or skip cases, or suppress warnings.

## Reports

The command writes to `coverage/frontend/`.

- `test-results.json`, `coverage-final.json` and `coverage-summary.json` are
  the raw Vitest and V8 reports. `file-tests.tsv` counts cases by test file.
- `frontend-files.tsv` shows all four metrics for every source.
  `scope-inventory.json` retains counts, status, package and reason.
- `untested-frontend.tsv` lists missing measurements and files with no hits.
- `adopted-frontend.tsv` and each named package table show the required
  sources. `frontend-remaining-files.tsv` lists everything awaiting adoption.

Only a push to `main` triggers `.github/workflows/frontend-tests.yml`. It
installs the frozen lockfile on Node.js 24 and runs `pnpm run test:frontend`.
The job summary shows the checked-out revision and available tables. Even
on failure, the workflow uploads `checked-out-commit.txt` and available
reports as `frontend-coverage-<commit>`.
