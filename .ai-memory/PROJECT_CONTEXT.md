# Project Context — TurnoFlow
- Memory schema: 2.0
- Updated: 2026-11-24 (America/Buenos_Aires)
- Last agent: Codex
- Branch: local `codex/p0-local`, based on `main` at `7afe977`. P0, Docker packaging, CI and delivery documentation are committed through `aa80943`, with a separate memory commit.
- Evidence: VERIFIED against code and local checks this session; GitHub workflow execution NOT_RUN.

## Purpose and scope
B2B multi-tenant administrative scheduling for Argentine dental clinics. P0 only; no production or real patient use. Specification: [proposed product spec](../docs/product/ESPECIFICACION_INTEGRAL_2026.md), not approved. Work packages and decisions: [guide](../docs/CODEX_GUIDE.md).

## Implemented (VERIFIED)
- Domain scheduling/state machines; PostgreSQL migrations 001–012 and tenant-scoped services.
- API hardening and Supabase Auth + TOTP adapter with local session cookies, staff invitation/revocation and practitioner scoping. Runtime identity tested with fake provider only. Signed token remains for synthetic dev mode.
- React reception panel: agenda, booking, cancellation, attendance, human inbox, staff, clinic settings, privacy intake and operations.
- Signed simulated WhatsApp webhook; ingestion, hold expiry, agent and dispatch workers.
- AI policy/orchestrator with deterministic guards and mock LlmGateway only; mock WhatsAppSender only.
- Approved public address per clinic with draft/publication/withdrawal. Processed webhook payload retention preserves event keys. The 200-case synthetic evaluation covers the mock agent and output guard fixtures.
- Audited owner-only exports, degraded mode routed to reception, opt-out with optional sandbox delivery window, correlated worker logs, budget metering and persistent alerts, time-limited support grants and aggregate queue health.
- OpenAPI with snapshot and shared availability/booking contracts. [Threat model](../docs/THREAT_MODEL.md), [test plan](../docs/testing/TEST_PLAN.md) and [traceability](../docs/testing/TRACEABILITY.md).
- WP0 local tooling and workflows prepared; remote CI acceptance pending publication by the user.
- WP11 images and Compose recipe verified locally with separate migration job, ready/liveness and a synthetic DB outage/recovery. [Packaging](../docs/PACKAGING.md). Panel design and operating context are in [PRODUCT.md](../apps/web/PRODUCT.md) and [DESIGN.md](../apps/web/DESIGN.md).

## Stack and commands
Node 24/npm workspaces, ESM TypeScript/tsx, PostgreSQL 16, Fastify 5, React 18/Vite 8, Vitest 5, Playwright, Zod 4.6.7, ESLint 10, typescript-eslint 8, Prettier 3 (package manifests/lock).
- Setup: npm ci, npm run dev:demo (isolated synthetic DB, API/panel loopback :35180/:35181), or separate README commands.
- Checks: npm run lint, npm run typecheck, npm test, npm run test:stress, npm run test:e2e, npm run test:load, npm run test:restore, npm run build.
- PostgreSQL local port 54329; tests recreate turnoflow_test. No dotenv loading. Dev database is ephemeral.
- Local validation: 420 passed / 1 separate stress test. Three Chromium E2E scenarios including keyboard/axe, lint/types/build, full npm audit and Compose smoke PASS in T-20261123-012. The 10,000-attempt stress, load and restore passed in T-20261123-011.

## Architecture and invariants
[System](architecture/SYSTEM.md), [database](architecture/DATABASE.md), [API](architecture/API.md), [backend](architecture/BACKEND.md), [frontend](architecture/FRONTEND.md).
All SQL in packages/db; verified session supplies tenant; foreign IDs return 404. Scheduling advisory locks + exclusion constraints prevent overlap. AI proposes/backend decides; human takeover suppresses stale bot work. No personal data in logs/audit/model context; migrations are append-only.
[Rules](business/RULES.md), [permissions](business/PERMISSIONS.md), [decisions](history/DECISIONS.md).

## Active/next and risks
[Active task](ACTIVE_TASK.md), [handoff](handoffs/LATEST_HANDOFF.md), [feature state](PROJECT_STATE.md).
User chose Supabase Auth + TOTP. See [staff setup](../docs/STAFF_ACCESS.md) and [runbooks](../docs/RUNBOOKS.md). Hosted Supabase, destructive privacy execution, service-role/RLS staging evaluation, real gateways and deployment remain pending. Decisions remain unresolved. Approval covers local commits only. Checkout remains under OneDrive.
