# ADR-0004: Stage strict TypeScript and jsdom RTL testing

**Status:** Accepted
**Date:** 2026-12-23
**Deciders:** Nipun (owner)

## Context

The application currently preserves a legacy TypeScript configuration with strict mode disabled, while new isolated modules need a path to strict checking without forcing an unscoped migration across the existing application. The tooling also needs a small, repeatable DOM testing foundation for React 18 behavior that cannot be exercised in the default Node-only Vitest environment.

The dependency graph includes date-fns 4.x and react-day-picker 8.x. The installed calendar runtime must remain on react-day-picker v8; moving to v9 would introduce a separate Calendar UI migration rather than resolve the npm peer-resolution conflict narrowly. Lovable (lovable-dev[bot]) remains active and continues to own its Bun lockfile and HTML bootstrap synchronization.

## Decision

1. Add a root npm overrides entry for react-day-picker that maps its date-fns dependency to the root $date-fns version. Keep date-fns on its installed v4 line and react-day-picker on its installed v8 line; do not rewrite the Calendar UI or change the Bun lockfile.
2. Add only the four audited DOM test development packages: @testing-library/dom, @testing-library/react, @testing-library/user-event, and jsdom. Pin @testing-library/dom explicitly in devDependencies so that --legacy-peer-deps environments (such as Vercel installs) never strip it as an unlisted peer dependency. Keep all four in devDependencies; do not add Jest, MSW, Playwright, or runtime dependencies.
3. Add tsconfig.strict.json extending tsconfig.app.json. It enables strict and strictNullChecks but includes only src/lib/rtlSmoke.test.tsx initially. Add typecheck:strict as the explicit npm script gate. Legacy application files retain tsconfig.app.json and strictNullChecks: false until a later, separately scoped opt-in. TypeScript strict checking follows imports, so modules opted into tsconfig.strict.json must remain self-contained (or pull only strict-clean dependencies).
4. Keep Vitest's global environment as node. Authorize DOM-based RTL tests only through a per-file // @vitest-environment jsdom pragma, with cleanup() and vi.restoreAllMocks() in afterEach. Use userEvent and accessible role-based queries.
5. Regenerate package-lock.json with a real npm registry resolution: package-lock.json was regenerated via standard npm install (without --legacy-peer-deps) and verified with a clean rm -rf node_modules && npm ci (exit 0).
6. Synchronize AGENTS.md and PR-Agent instructions with the INV-01 and Tier 2 rules in this ADR. This decision supplements and does not replace ADR-0003, which remains the canonical three-tier governance model.

## Options Considered & Trade-offs

| Alternative | Advantages | Disadvantages | Decision |
|---|---|---|---|
| Downgrade date-fns to v3 | Could satisfy older peer ranges without an override | Changes a shared date utility's runtime major version and risks broad date behavior regressions | Rejected |
| Upgrade react-day-picker to v9 | Uses a newer calendar package | Requires a separate Calendar UI/API migration and expands this tooling-only scope | Rejected |
| Enable strict mode globally in tsconfig.app.json | One compiler gate for the whole application | Forces legacy files into an unscoped strict-nullability migration | Rejected |
| Switch the global Vitest environment to jsdom | Makes DOM globals available to every test | Adds browser-like globals to existing Node unit tests and hides environment boundaries | Rejected |
| Use an opt-in strict config and per-file jsdom pragma | Provides scoped strict checking and DOM tests without changing legacy defaults | Requires explicit include-list and per-file test-environment discipline | Chosen |

## Trade-off Analysis

The staged approach introduces a small amount of configuration duplication and requires each future strict module to be deliberately added to tsconfig.strict.json. In return, strict checking can expand by reviewed scope without changing the legacy application compiler contract. Per-file jsdom selection similarly keeps DOM tests explicit and prevents Node-focused unit tests from inheriting browser globals. The npm override is intentionally narrow: it preserves the currently installed date-fns v4 and react-day-picker v8 runtime pairing without implying that a broad dependency upgrade is required.

## Consequences

- **Easier:** new isolated TypeScript modules can opt into strict checking through the include list and use one named typecheck:strict command.
- **Safer:** React DOM behavior can be tested with the official Testing Library stack while existing Vitest tests remain in the default node environment.
- **Controlled:** the dependency override preserves the existing Calendar major version and limits the testing additions to devDependencies.
- **Lockfile verified:** package-lock.json was regenerated via standard npm install (without --legacy-peer-deps) and verified with a clean rm -rf node_modules && npm ci (exit 0).
- **Preserved Lovable assets:** bun.lock and the <script src="https://cdn.gpteng.co/gptengineer.js"> bootstrap in index.html remain protected and unchanged while lovable-dev[bot] is active.
- **Governance relationship:** this ADR extends the implementation guidance in ADR-0003; it does not supersede its permanent invariants, protected-asset approvals, or temporary rollout gates.
