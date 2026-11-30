# Active task
- Current: T-20261130-019, Claude Code, 2026-11-30: closure. All local work committed on `codex/p0-local` and pushed. Next steps are the user's (accounts, secrets, legal) as listed in docs/CIERRE_PRODUCCION.md. See LATEST_HANDOFF.

- Current: T-20261125-018 / P-20261125-002 and P-20261126-001, Codex, 2026-11-26, DONE locally. Security audit remediations verified, including the live loopback bind after successful restoration of four synthetic databases. See [session](sessions/T-20261125-018.md).
- PASS: 465 tests, six Chromium including axe, typecheck/lint/build, 10k stress, load and restore, API and web image builds, production setup fixtures, CSP and local readiness. Gitleaks and npm audit returned zero on the final local tree and lockfile respectively. External egress enforcement, TLS/identity on the production infrastructure and hosted CI remain unverified.
- Current: T-20261125-017 / P-20261125-001, Codex, 2026-11-25, DONE for the local milestone; production PARTIAL. Migration 020, audited authorization/withdrawal enforced at queue and sending, reviewed patient export and request closure, Compose setup checker, and sandbox handoff. Previous uncommitted work preserved.
- PASS: 460 tests, 6 Chromium scenarios, lint/types/build, 10k stress, local restore with consent, and synthetic setup and localhost demo checks. `/simulador` on port 35190 and API `/readyz` returned 200. See [session](sessions/T-20261125-017.md) and [packaging instructions](../docs/PACKAGING.md).
- Next authorized setup: configure PostgreSQL roles, Supabase sandbox and HTTPS origin, verify access and backups in that sandbox. External gates remain for real WhatsApp/model, erasure, retention and deployment approval.
- Current: T-20261124-016, Claude Code: P1/P2 local features (reminders, waitlist, profile, templates, import, reschedule, metrics). 438 tests pass. See LATEST_HANDOFF.

- Current: T-20261124-015 / P-20261124-003, Codex, 2026-11-24, DONE locally. Added the loopback-only WhatsApp-shaped endpoint and patient chat. Uses fixtures, signed webhook, inbox, agent and dispatch queues. All D-06/D-12 work preserved. See [session](sessions/T-20261124-015.md) and the [runbook](../docs/RUNBOOKS.md#simulador-de-whatsapp).
- PASS: 423 PostgreSQL/unit tests, 4 Chromium scenarios including booking, handoff, human reply, urgency, refresh and axe, types/lint/build, and live loopback HTTP smoke through the worker. Standalone stress skipped by the regular suite. No real providers, commits or push.
- Run `npm run dev:demo` and open the `/simulador` link printed in the terminal. Use the demo owner session in the printed panel URL to see Agenda and Bandeja.

## Previous decisions checkpoint
- Current: T-20261124-014 / P-20261124-002, Codex, 2026-11-24, DONE locally. Recorded D-03/04/05/06/10/12/13 as approved for synthetic design, preserved external gates, hardened human-only cancellation and added a per-clinic weekly reception schedule and verified emergency contact. See [session](sessions/T-20261124-014.md).
- PASS: 423 tests plus one standalone stress case skipped, three Chromium scenarios, typecheck, lint, build and local restore. Automatic message and payload purges disabled pending validation. No real provider, deployment, commit or push in this task.

## Previous Git checkpoint
- Current: T-20261123-013 / P-20261123-016 and P-20261124-001, Codex, 2026-11-24. Local P0 commits grouped on `codex/p0-local`. Tests, types, lint and staged-tree secret scans pass. No remote update authorized. See [session](sessions/T-20261123-013.md).
- Decision proposals D-03/04/05/06/10/12/13 are ready for the user. They remain open. Legal and provider terms require review before a real-patient pilot.

## Previous packaging checkpoint
- Current: T-20261123-012 / P-20261123-015, Codex, 2026-11-23. DONE locally for WP11 packaging and readiness, keyboard/axe coverage of staff and appointment details, documentation of the current panel, and HTTP fault rehearsal for fixture providers. See [session](sessions/T-20261123-012.md).
- PASS: 420 integration/unit tests (one stress test skipped), 3 Chromium scenarios, typecheck/lint/build, npm ci dry run, npm audit zero, four Docker images and isolated Compose startup, idempotent migrations, readiness 503 during DB outage and 200 after recovery.
- Pending: screen-reader validation and hosted Supabase. Git commit/push authorization requested once, awaiting answer. Staging, runtime provider implementations, live data, OneDrive relocation and unresolved product/legal decisions remain external gates.

## Previous local P0 checkpoint
- Latest: T-20261123-011 / P-20261123-013 and P-20261123-014, Codex, 2026-11-23. DONE for implemented local P0 work. Production and real-patient readiness remain partial. The attached specification matches the in-repo reference.
- Delivered: RF-049 owner export, RF-052 degraded mode, 200-case synthetic agent suite, documented OpenAPI and shared booking contracts, metering and budget alerts, end-to-end correlation, simulated WhatsApp window and opt-out, temporary support with TOTP, Chromium/axe, load and restore checks, scanner workflow and pilot documentation. See [session](sessions/T-20261123-011.md).
- Verified: 416 passed and one separately executed stress test, three Chromium scenarios, lint/types/build, 10k stress, load p95 22–24.3 ms availability and 7.9–8.3 ms webhook, local restore 403 ms, audit zero. Gitleaks scanned Git history and local Git-visible files with no findings after generating fixture tokens at runtime. Demo health, web and proxy verified on alternate ports. CI execution and hosted identity are unverified.
- Next: hosted Supabase in a configured sandbox, legal and business decisions, RLS with real service roles and staging recovery objectives. D-03/04/05/06/10/13/14 and explicit authorization gate real providers and destructive privacy execution. Working changes remain uncommitted.
- Session: [record](sessions/T-20261123-011.md).

## Previous P0 checkpoint
- Latest task: T-20261123-010 / P-20261123-011/012 — PARTIAL overall P0; operational demo delivered. Codex, 2026-11-23.
- User requests functional P0 and selected Supabase Auth + TOTP. Local implementation includes clinic setup, staff access, appointment attendance, patient directory and privacy intake, operations, approved public address and single-command synthetic demo.
- Verification: 207 integration/unit tests pass, one stress test skipped in the normal suite; 10k stress PASS separately, two Chromium E2E PASS, lint/types/build PASS, full audit zero findings. Demo API reachable through Vite on :35181 with PostgreSQL, worker and simulated providers.
- Scope remaining: hosted Supabase verification, automatic invitation delivery/recovery/support grants, privacy execution and consent decisions, end-to-end ops tracing and durable alerts, OpenAPI, load/backup restoration, 200-case eval and approved real provider wiring. Decisions D-03/04/05/06/10/13/14 remain open. No production use or real patient data.
- Next safe action: hosted Supabase sandbox verification once configured, or independently implement OpenAPI and load/restore evidence. Preserve the local functional path and do not claim production readiness.
- Session: [record](sessions/T-20261123-010.md).

## Previous hook triage
- Latest task: T-20261123-009 / P-20261123-010 — DONE hook triage; Codex, 2026-11-23.
- Findings: styles.css L66 appointment status stripe retained as domain-specific UI; L109 selected-tab underline is a false positive (only top corners rounded). CSS unchanged from HEAD.
- Persisted via impeccable hooks: side-tab=* and border-accent-on-rounded=* scoped only to apps/web/src/styles.css in .impeccable/config.json. No global rule/file exclusions. Re-scan PASS, zero findings in this regex-only CSS scan; no rendered accessibility/visual claim.
- Changed paths: .impeccable/config.json and memory. No runtime changes or test reruns needed; earlier code validation remains applicable. Next remains user identity-provider choice / independent dev-tool updates.
- Session: [triage record](sessions/T-20261123-009.md).

## Previous completed checkpoint
- Task ID: T-20261123-008 — WP0 tooling and WP1 provider comparison
- Prompt IDs: P-20261123-008, P-20261123-009
- Agent: Codex. Updated: 2026-11-23 (America/Buenos_Aires).
- Status: DONE (local deliverables); WP0 remote acceptance PARTIAL, requires publication and successful GitHub run.
- Intent: continue P0 in recommended order; compare identity providers before selecting WP1 implementation.
- Acceptance: Node 24 declared, typed lint clean, Prettier available, CI/stress/Dependabot prepared, local checks pass, comparison sourced, no real integrations or Git writes.
- Git: main at 7afe977, tracks origin/main; changes below remain uncommitted. External Git/memory updates occurred during discovery (base commit/publication); preserved and reconciled. No Git writes by Codex.
- Changes: package.json/lock, apps/api/package.json, packages/ai-policy/package.json, apps/web/src/App.tsx (explicit void only), .nvmrc, eslint.config.mjs, .prettierrc.json/.prettierignore, .github/workflows/{ci,stress}.yml, .github/dependabot.yml, README.md, docs/CODEX_GUIDE.md, docs/IDENTITY_PROVIDER_COMPARISON.md, memory indexes/session.
- Decisions: scoped formatting avoids bulk churn; lint allows nullish equality; CI limits file workers to two for PostgreSQL connection budget, retains within-file concurrency; Zod 4.6.7 fixes production audit. Provider recommendation is not approval.
- PASS: npm ci; npm run lint; rule detection smoke checks in both TS projects; scoped format check; npm run typecheck; npm test (198 passed/1 skipped); exact CI test invocation (same); npm run build; npm run test:stress (10,000 attempts, 100 successes/9,900 conflicts/no duplicates, 44.69 s); production dependency audit (zero findings); git diff --check.
- Known FAIL: full npm audit reports six dev-tool findings (3 moderate, 1 high, 2 critical) in Vite/Vitest dependency tree. Major-version upgrades deferred and documented.
- NOT_RUN: hosted GitHub CI/Dependabot, browser checks (no visible UI change), real identity/LLM/WhatsApp.
- Errors: initial sandbox EACCES to PostgreSQL; elevated retry passed. No current test failures.
- Next: present provider comparison for user choice; do not implement a provider based on recommendation alone. Independently, upgrade Vite/Vitest with full validation; publish WP0 only if authorized. OneDrive relocation remains optional/user-directed.
- Session: [record](sessions/T-20261123-008.md). Handoff: [latest](handoffs/LATEST_HANDOFF.md).
