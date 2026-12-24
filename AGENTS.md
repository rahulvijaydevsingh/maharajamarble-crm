# Project Guidance

## Invariants v2

Changes are governed by three tiers. Tier 1 is permanent and applies to every change. Tier 2 assets are protected and require explicit approval in the PR that changes them. Tier 3 gates are temporary and retire only when their stated condition is met and the retirement is recorded.

### Tier 1 — Permanent Invariants

#### INV-01 — Complete, compilable source and verification gates
- Commit complete, compilable UTF-8 files only. Never submit truncated files, placeholders, TODO-only implementations, omitted sections, or ellipses in place of code.
- Preserve tsconfig.app.json with strictNullChecks: false for legacy application files; still use explicit narrowing for nullable values and asynchronous results so code remains safe and understandable.
- New strict TypeScript modules opt in through tsconfig.strict.json and its explicit include list. Before a PR containing or changing files in that opt-in set is ready for review, pass npm run typecheck:strict in addition to the existing application compiler gate.
- Before a PR is ready for review, pass all mandatory shell gates:
  - `npx tsc --noEmit -p tsconfig.app.json`
  - `npm run typecheck:strict` when strict opt-in files are included or changed
  - `TZ=Asia/Kolkata npx vitest run`
  - `TZ=UTC npx vitest run`
  - `npm run build`
- Keep ordinary Vitest unit tests in the default node environment. DOM-based React Testing Library tests are authorized with a per-file // @vitest-environment jsdom pragma; do not change the global Vitest environment from node.
- Every jsdom RTL test must call cleanup() and vi.restoreAllMocks() in afterEach. Use accessible role-based queries and userEvent for user interaction; do not rely on browser-only globals in node-environment unit tests unless explicitly stubbed.

#### INV-02 — Brand and design tokens
- Preserve the centrally defined Gold (`#C9A84C`) and Navy (`#1A1A2E`) brand tokens; do not redefine, replace, or locally override them.
- New UI must use the established semantic design tokens and existing shared components. Do not introduce ad-hoc raw hex color literals in UI components.

#### INV-03 — Human attribution and table ownership
- Every human-authored or human-triggered attribution must resolve to the canonical `profiles.full_name`. Fail closed when it is missing, blank, email-shaped, UUID-shaped, or a reserved sentinel.
- Never write an email, UUID, `System`, `Staff`, or `__unassigned__` as a human name. Do not use those values as a fallback for a failed human profile lookup.
- The exhaustive non-human sentinel allowlist is `automation` (only as the loop guard in `run-automations`) and `system` (only for explicitly automated background jobs). These sentinels are not substitutes for a missing human profile.
- Every new application table must include `user_id uuid` as its authoritative user foreign key and RLS ownership key. Document any unavoidable legacy exception in the owning ADR before adding a new table.

#### INV-04 — Database and rollout safety
- Production is read-only unless the exact database action has explicit, per-action approval. Approval for one action does not authorize another.
- Migrations are forward-only: never edit a migration that has been deployed. Separate DDL from data backfills.
- Every migration transaction that takes locks must set `SET LOCAL lock_timeout = '5s';` before lock-taking statements.
- Prove migrations on Preview inside an explicit `BEGIN; ... ROLLBACK;` transaction before requesting a Production cutover. A rollback proof is not a deployment.
- Every `SECURITY DEFINER` function must set an explicit safe `search_path` and have intentional `REVOKE`/`GRANT` statements for its execution roles.
- Keep database reads/writes, migrations, RPC execution, and Edge Function deploys outside a frontend-only task unless separately and explicitly approved.

#### INV-05 — Runtime architecture and mobile security
- Keep global Data and Realtime Context Providers at the root of `App.tsx`; never move them below route-level components.
- Under `src/mobile/`, never call `window.confirm()`.
- Under `src/mobile/`, never open raw `supabase.co` signed URLs. Download the object as a Blob and preview or share the local Blob instead.
- All mobile interactive touch targets must be at least `min-h-[44px]`.

### Tier 2 — Change-Controlled Assets (Explicit PR Approval Required)

The following assets are protected by default. A PR must identify the exact intended change and receive explicit approval before modifying them.

- `src/integrations/supabase/types.ts`: regenerate only in a schema-parity PR, from schema-parity Preview/Production. Never pull types for unmerged experimental columns. Lovable (`lovable-dev[bot]`) remains active and may push a post-merge `types.ts` synchronization commit to `main`; always verify and branch from the latest `main`.
- `package.json`, `package-lock.json`, `tsconfig.strict.json`, `bun.lock`, `index.html`, `tsconfig.app.json`, `vite.config.ts`, and `src/main.tsx`: tooling/infra-only changes with explicit approval. New strict TypeScript modules opt in through the explicit include list in `tsconfig.strict.json`. While Lovable is active, preserve `bun.lock` and the `<script src="https://cdn.gpteng.co/gptengineer.js">` bootstrap in `index.html`.
- `supabase/config.toml`: `webhook-lead-capture` must stay deployed with `verify_jwt = false` (authenticated via `WEBHOOK_LEAD_SECRET`; the explicit `[functions.webhook-lead-capture]` declaration is now present in `supabase/config.toml` — never set it to `true`).

### Tier 3 — Temporary Gates

- `GATE-PRE-M0`: Until WhatsApp WA-AKG M0 is deployed to Production, never select `whatsapp_opt_out` and never call `public.normalize_phone_10()`. Retire this gate only after the Production M0 cutover, with a dated changelog entry documenting the retirement.

### Baseline Hygiene

- Treat the TypeScript error baseline as zero; do not preserve or reintroduce obsolete `tsc` error baselines.
- Do not repeat stale pre-PR #173 duplicate-trigger warnings as current issues. Verify actual trigger state only in an explicitly approved database audit; do not infer current database state from old warnings.
- The three tiers above are the canonical governance source. Update the ADR and PR-Agent instructions in the same governance change when the model changes.

### Domain & Module Rules

#### Domain rules

- **PostgREST aliased joins:** When a relationship is selected with an alias (for example, `subscription:kit_subscriptions!inner(...)`), embedded filters and ordering must reference the alias name (`subscription.status`), never the raw table name. Preserve the required `!inner` semantics.
- **Lead soft deletion:** `leads.deleted_at` is the soft-delete field. Active-lead queries must filter `deleted_at IS NULL` and `status <> 'deleted'`; deletion flows must preserve soft-delete semantics rather than hard-deleting lead rows.
- **India time handling:** Business dates and day boundaries use `Asia/Kolkata` (`UTC+05:30`). Use explicit `+05:30` offsets or `Asia/Kolkata` helpers for date comparisons, ranges, and display rather than host-local timezone assumptions or UTC truncation.

#### Module architecture rules

- Keep client-side image resizing in `src/lib/imageCompression.ts` so live attendance camera captures share one bounded, fail-safe compression path.
- Resolve a lead task's supplemental professional link only for professional-designated leads with a verified single active phone match; preserve `tasks.lead_id` so both contexts remain available.
- Centralize lead conversion eligibility in `leadConversionEligibility` so every `LeadDetailView` entry point uses the same converted-state and deleted-lead rules.
- Resolve displayed lead-to-professional associations in `professionalLeadAssociations` so every relationship source is deduplicated consistently.
- Keep mobile lead file uploads in `MobileLeadAttachmentUploader` and route them through `uploadLeadAttachmentFiles` so the shared `lead/{leadId}/` storage contract and attribution are preserved.
