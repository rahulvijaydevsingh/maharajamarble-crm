# ADR-0003: Adopt the Invariants v2 three-tier governance model

**Status:** Accepted
**Date:** 2026-12-22
**Deciders:** Nipun (owner)

## Context

The repository accumulated invariant references across code comments, PR reviews, and governance notes over multiple releases. Legacy labels such as `INVARIANT-02` and `INVARIANT-04` drifted in meaning and scope, making it difficult to distinguish permanent engineering rules from protected files and temporary rollout gates. In particular, attribution and database safety were not always described with one stable identifier, and old PR-era warnings could remain visible after their underlying remediation.

The repository also remains actively synchronized by Lovable (`lovable-dev[bot]`). A merge may be followed by a generated Supabase type synchronization commit, so a branch based on a stale `main` can unintentionally omit generated schema parity changes.

## Decision

Adopt a canonical three-tier model:

1. **Tier 1 — Permanent Invariants:** INV-01 complete, compilable source and mandatory TypeScript / dual-time-zone Vitest / build gates; INV-02 centralized brand tokens and semantic UI styling; INV-03 canonical human attribution from `profiles.full_name`, fail-closed handling, the narrow `automation` / `system` non-human sentinel allowlist, and `user_id uuid` on new tables; INV-04 forward-only database and rollout safety; and INV-05 root provider placement plus mobile security and touch-target rules.
2. **Tier 2 — Change-Controlled Assets:** generated Supabase types, package and tooling files, the Lovable bootstrap, and the specified Supabase function JWT settings are protected by default and require explicit PR-specific approval. Schema types are regenerated only from schema-parity environments. While Lovable remains active, contributors must branch from the verified latest `main` and preserve its bootstrap and lockfile.
3. **Tier 3 — Temporary Gates:** `GATE-PRE-M0` blocks the WhatsApp opt-out column and phone-normalization RPC until WA-AKG M0 reaches Production. The gate retires only after that cutover and a dated changelog entry.

The canonical detailed rules live in `AGENTS.md`; PR-Agent receives the same three tiers in `.pr_agent.toml`. Existing `[ignore].glob` entries remain unchanged. The TypeScript error baseline is zero, and obsolete pre-PR #173 duplicate-trigger warnings are not treated as current findings.

## Options Considered

| Alternative | Advantages | Disadvantages | Decision |
|---|---|---|---|
| Keep the legacy flat invariant list | Minimal documentation work | Continued numbering drift; permanent rules, approvals, and temporary gates remain mixed | Rejected |
| Move all rules into PR-Agent only | One review prompt | Review instructions are not a contributor-facing source of truth and are easy to omit from local workflows | Rejected |
| Separate permanent invariants, protected assets, and temporary gates | Clear ownership, review scope, retirement conditions, and bot compatibility | Requires synchronized governance, ADR, and PR-Agent updates | Chosen |

## Trade-off Analysis

The three-tier model is more explicit and requires contributors to classify a change before editing protected assets or retiring a temporary gate. In return, it avoids treating an approval for one file or environment as blanket permission, distinguishes durable safeguards from temporary rollout restrictions, and gives human contributors and PR-Agent one stable vocabulary. The model is compatible with ongoing Lovable pushes because it requires a fresh `main` check at branch creation and permits only post-merge schema-parity type synchronization.

## Consequences

- **Easier:** reviewers can identify permanent code requirements, protected files, and temporary release gates without relying on historical PR context.
- **Safer:** profile attribution fails closed; database rollout approval is scoped per action; generated types cannot accidentally include experimental schema.
- **More disciplined:** every PR must pass the same compile, dual-TZ test, and build gates before review readiness.
- **Operational requirement:** when WA-AKG M0 is deployed to Production, its owner must retire `GATE-PRE-M0` with a dated changelog entry.
- **To revisit:** add or retire a Tier 3 gate only with an explicit condition, owner, and retirement evidence; update `AGENTS.md`, `.pr_agent.toml`, and an ADR together when the permanent model changes.
