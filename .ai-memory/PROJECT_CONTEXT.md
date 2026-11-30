# Project Context — TurnoFlow
- Memory schema: 2.0
- Updated: 2026-11-26 (America/Buenos_Aires)
- Last agent: Codex
- Branch: local `codex/p0-local`, based on `main` at `7afe977`. P0, Docker packaging, CI and delivery documentation are committed through `aa80943`, with a separate memory commit.
- Evidence: VERIFIED against code and local checks this session; GitHub workflow execution NOT_RUN.

## Purpose and scope
B2B multi-tenant administrative scheduling for Argentine dental clinics. P0 only; no production or real patient use. Specification: [proposed product spec](../docs/product/ESPECIFICACION_INTEGRAL_2026.md), not approved. Work packages and decisions: [guide](../docs/CODEX_GUIDE.md).

## Implemented (VERIFIED)
- Domain scheduling/state machines; PostgreSQL migrations 001–022 and tenant-scoped services.
- API hardening and Supabase Auth + TOTP adapter with local session cookies, staff invitation/revocation and practitioner scoping. Runtime identity tested with fake provider only. Signed token remains for synthetic dev mode.
- React reception panel: agenda, booking, cancellation, attendance, human inbox, staff, clinic settings, privacy intake and operations.
- Signed simulated WhatsApp webhook; ingestion, hold expiry, agent and dispatch workers.
- Loopback-only demo chat at `/simulador` and HTTP receipt polling at `/api/demo/whatsapp`. Fixed fictional profiles exercise the same webhook, agent, appointment, intake and dispatch services. [Runbook](../docs/RUNBOOKS.md#simulador-de-whatsapp).
- AI policy/orchestrator with deterministic guards and mock LlmGateway only; mock WhatsAppSender only.
- Approved public address per clinic with draft/publication/withdrawal. The 200-case synthetic evaluation covers the mock agent and output guard fixtures. The worker's automatic technical payload purge is disabled pending legal review.
- Reception hours and manually verified emergency contact per clinic (D-12). When the agent owns the conversation, after-hours and urgent responses are deterministic. Requests to change appointments go to reception (D-06).
- Audited owner-only exports, degraded mode routed to reception, opt-out with optional sandbox delivery window, correlated worker logs, budget metering and persistent alerts, time-limited support grants and aggregate queue health.
- Express WhatsApp authorization/withdrawal and outreach gating, audited administrative patient export, closure for supported privacy requests, and a Compose configuration checker. Extra local growth, patient portal and integrations from T-20261124-016 remain available.
- Portal OTPs use a separate encrypted delivery queue scoped to tenant, clinic and patient. Portal and public intake enforce active tenant/clinic status and public approval is transactional. Webhooks use encrypted keys, explicit host authorization and TLS pinned to the validated address. Production PostgreSQL requires verified TLS and development binds to loopback. [Packaging](../docs/PACKAGING.md).
- OpenAPI with snapshot and shared availability/booking contracts. [Threat model](../docs/THREAT_MODEL.md), [test plan](../docs/testing/TEST_PLAN.md) and [traceability](../docs/testing/TRACEABILITY.md).
- WP0 local tooling and workflows prepared; remote CI acceptance pending publication by the user.
- WP11 images and Compose recipe verified locally with separate migration job, ready/liveness and a synthetic DB outage/recovery. [Packaging](../docs/PACKAGING.md). Panel design and operating context are in [PRODUCT.md](../apps/web/PRODUCT.md) and [DESIGN.md](../apps/web/DESIGN.md).

## Stack and commands
Node 24/npm workspaces, ESM TypeScript/tsx, PostgreSQL 16, Fastify 5, React 18/Vite 8, Vitest 5, Playwright, Zod 4.6.7, ESLint 10, typescript-eslint 8, Prettier 3 (package manifests/lock).
- Setup: npm ci, npm run dev:demo (isolated synthetic DB, API/panel loopback :35180/:35181), or separate README commands.
- Checks: npm run lint, npm run typecheck, npm test, npm run test:stress, npm run test:e2e, npm run test:load, npm run test:restore, npm run build.
- PostgreSQL local port 54329; tests recreate turnoflow_test. No dotenv loading. Dev database is ephemeral.
- Local validation: 465 tests plus the separately executed 10k stress, six Chromium with axe, lint/typecheck/build, setup checks, live demo/readiness, local backup restore, HTTP load, API/web image builds and NGINX CSP PASS in T-20261125-018. Hosted deployment and GitHub CI NOT_RUN.

## Architecture and invariants
[System](architecture/SYSTEM.md), [database](architecture/DATABASE.md), [API](architecture/API.md), [backend](architecture/BACKEND.md), [frontend](architecture/FRONTEND.md).
All SQL in packages/db; verified session supplies tenant; foreign IDs return 404. Scheduling advisory locks + exclusion constraints prevent overlap. AI proposes/backend decides; human takeover suppresses stale bot work. No personal data in logs/audit/model context; migrations are append-only.
[Rules](business/RULES.md), [permissions](business/PERMISSIONS.md), [decisions](history/DECISIONS.md).

## Active/next and risks
[Active task](ACTIVE_TASK.md), [handoff](handoffs/LATEST_HANDOFF.md), [feature state](PROJECT_STATE.md).
User chose Supabase Auth + TOTP. See [staff setup](../docs/STAFF_ACCESS.md) and [runbooks](../docs/RUNBOOKS.md). D-03/04/05/06/10/12/13 approved for synthetic design. Production gates include Argentine privacy counsel for D-03/04/10/13, written Meta/BSP confirmation for D-05, and separate approval before any real gateway or deployment. Hosted Supabase, live privacy operations and service-role/RLS staging validation remain pending.
