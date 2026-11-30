# Latest handoff

## T-20261130-019 (Claude Code, 2026-11-30) — closure: commits, push, production checklist

- User approved the closure step (commits, push, CI, Supabase, legal). Codex's 2026-11-25/26 work (migrations 020–022: express consent, encrypted delivery credentials, booking-request safety, CI/Docker hardening) was present uncommitted and was included after review.
- Re-verified on the combined tree (after `npm run db:up`, the container was stopped): 465 tests + 10k stress, 6 Chromium scenarios with axe, lint, typecheck, build, `npm audit --omit=dev` 0. Pattern-based secret scan of the 105 changed files found nothing; gitleaks is not installed locally (security.yml runs it in CI). `ops/.env.example` holds placeholders only.
- Thematic commits on `codex/p0-local`: backend (`3edf666`), web (`a7dc4e3`), build/CI (`fa72da0`), docs (`cc82d0b`), then docs/memory closure. Branch pushed to origin; CI status recorded in the session notes of this task.
- New `docs/CIERRE_PRODUCCION.md`: legal review checklist for Argentina (not legal advice), Supabase, PostgreSQL roles/TLS/btree_gist, key generation commands (RSA-3072 pair verified against `credentials.ts`), `setup:check`, GitHub protection and real providers last.
- Not done by the agent: Supabase project, hosted DB, secrets, domain, legal review, WhatsApp/LLM adapters. They need the user's accounts or decisions.

## T-20261125-018 (Codex, 2026-11-26)

- Completed local remediation of the previous audit. Additive migrations 021–022 isolate OTPs, invalidate legacy portal sessions/credentials and plaintext webhook keys, and add expiring public requests. Portal is scoped to the session clinic. Tenant suspension gates portal, public intake, integrations, and message flow. Approval verifies the contact and commits the booking and request state atomically.
- API seals credentials with its delivery public key. The worker holds the private key and validates HTTPS against an approved host and its validated address. Production PostgreSQL requires verified TLS. CI actions/images pinned and lifecycle scripts disabled. Recreated the development container on `127.0.0.1:54329` after a verified backup of all four synthetic databases. Verified restoration, DDL upgrade and demo readiness. [Operating instructions](../../docs/PACKAGING.md).
- PASS: 465 tests and standalone 10k stress, 6 Chromium including axe, lint/typecheck/build, restore/load, Docker images, setup check, NGINX CSP, npm audit and Gitleaks. Real egress firewall/network enforcement, hosted TLS/Supabase and CI remain unverified. No push, deploy, or real provider use. [Session](../sessions/T-20261125-018.md).

## T-20261125-017 (Codex, 2026-11-25)

- D-04 implemented for synthetic outreach. Clinic managers attest express authorization or record withdrawal. Growth only queues authorized reminders/waitlist offers/surveys, and the dispatcher rechecks the exact consent before sending. Patient-requested portal codes are classified separately. Migration 020 is additive; 013–019 preserved.
- The clinic can audit a patient-specific administrative export after identity verification and close access, export and rectification requests. Erasure stays in review. The setup check validates PostgreSQL URLs and roles, Supabase and HTTPS config, then runs `docker compose config --quiet`. [Runbooks](../../docs/RUNBOOKS.md) and [packaging](../../docs/PACKAGING.md).
- PASS: 460 tests, 6 Chromium including axe, lint/typecheck/build, 10k separate stress, restore and live synthetic demo on 35189/35190. No hosted service or provider connected, no Git writes. External gates remain documented. [Session](../sessions/T-20261125-017.md)

## T-20261124-016 (Claude Code, 2026-11-24)

- Local P1/P2 features on synthetic data: migration 014, GrowthService (packages/db/src/growth), API routes (apps/api/src/growth.ts), worker steps, agent CONFIRMO/CANCELO handling and web view "Gestión". Covers appointment reminders with attendance confirmation, waitlist with automatic offers, patient notes/tags/profile, reply templates, CSV patient import with dry run, reschedule by reception and clinic metrics.
- CANCELO never cancels: it records the request and hands off to reception (D-06). Reminders respect opt-out. Waitlist offers are notices; booking still needs hold + explicit yes.
- PASS: 438 tests (1 stress skipped), typecheck, lint, build. NOT done: Chromium e2e for the new view, reminder templates outside the 24 h window (D-04), payments, coverage matrix, Google Calendar, audio, public form, other channels, billing, public API, PWA, portal. Push, CI, Supabase and legal review left for last, as requested.
- Uncommitted on codex/p0-local.
- Sixth block (missing screens, 2026-11-25): `Integrations.tsx` (API keys and webhooks, one-time reveal with copy, confirm before revoking) at the end of Configuración, and `ServiceOverrides.tsx` (per professional duration and buffer, empty = practice default) under Profesionales. `AdminService.settings()` now returns `overrides`. Status pills use a unique `.tag` class (`.chip` and `.badge` already existed elsewhere). 456 tests + 6 Chromium scenarios (new one covers keys, private-webhook rejection, duration override, axe light/dark 1280/375), lint, typecheck, build pass. Nothing left without a screen except reception-side approval of booking requests, which lives in Gestión.
- Fifth block (UX/UI pass, driven in a real browser against `npm run dev:demo`): skills installed globally with `npx skills add`: accessibility (addyosmani), playwright-best-practices (currents-dev), fastify-best-practices (mcollina). Redesigned Gestión (grouped KPI stats, accessible switches with optimistic update, list rows, empty states, file drop), the patient portal (own mobile-first layout, appointment cards, slots grouped by professional) and the patient profile (timeline, notes, tags). Portal availability now returns `professionalName`. Verified live: OTP login, booking, note saving, reschedule from the agenda. Axe found and fixed a real `definition-list` violation. New Chromium scenario covers Gestión and the portal in light/dark and 1280/375px. 456 tests + 5 Chromium scenarios, lint, typecheck, build pass. Still without screens: API keys, webhooks, per-professional duration, booking-request approval from reception beyond Gestión.
- Fourth block: patient portal (migration 019, `PortalService`, apps/api/src/portal.ts, `/portal?clinic=<id>` page, toggle in Gestión). OTP by WhatsApp (6 digits, 10 min, 5 attempts, 3 per hour, identical answer for unknown numbers), bearer session 30 min kept in memory, own appointments only (list, cancel within the clinic window, confirm attendance, book). Off by default per clinic. Cancelling from the portal relies on OTP verification: confirm with D-06 before enabling for real patients. OTP text is stored in the conversation history; outside the 24 h window it needs an approved template (D-04). 456 tests, lint, typecheck, build pass. Portal page not exercised in a browser.
- Third block: UI for patient profile (notes, tags, history) and reschedule from the appointment dialog; PWA (manifest, icon, shell-only service worker that never caches /api); migration 017 per professional duration/buffer overrides (kept when a professional is saved); migration 018 read-only API keys (`/api/v1/ext/*`, ids only, tenant from the key) and signed outbound webhooks with SSRF guard (https, port 443, public IPs rechecked at delivery). Worker sends webhooks only with `WEBHOOK_DELIVERY=http` (default off). Webhook secrets are stored in clear (HMAC needs them); revisit encryption at rest before production. 449 tests, stress, lint, typecheck, build pass; 3 of 4 Chromium scenarios on first run (the simulator one failed on window focus and passed alone).
- Second block (same task): migrations 015 (post-attendance surveys, tamper-evident audit hash chain with `verify_audit_chain`, new rows only) and 016 (public "Pedí tu turno" form as approvable requests, `PublicBookingService`). Public routes are unauthenticated, rate limited, tenant derived from the clinic, off by default; they never book by themselves. 443 tests, 10k stress, typecheck, lint, build pass. Consent text for the public form still depends on D-03/D-04.

## T-20261124-015 (Codex, 2026-11-24)

- The user can send test WhatsApp messages from the local browser chat or the demo-only API and see replies after dispatch. The same synthetic messages can create real appointments in the local demo database and be answered by reception from Bandeja. Start with `npm run dev:demo` and follow the printed `/simulador` URL. [Browser and API runbook](../../docs/RUNBOOKS.md#simulador-de-whatsapp).
- PASS: 423 tests, 4 Chromium scenarios including mobile axe light/dark, types/lint/build, and a real localhost HTTP send/receipt/delivery smoke from the demo launcher on ports 35189/35190. Smoke requested offered times without confirming a booking. The production bundle excludes the simulator code.
- Dedicated PostgreSQL demo database and mocked providers only. Working changes uncommitted on `codex/p0-local` at `de4b416`, previous D-06/D-12 changes preserved. See [session](../sessions/T-20261124-015.md).

## T-20261124-014 (Codex, 2026-11-24)

- D-03/04/05/06/10/12/13 approved for local synthetic design and documented in the decision log and guide. Real workflows still require Argentine privacy review for D-03/04/10/13, written Meta/BSP confirmation for D-05 and separate authorization.
- D-06 recognized change requests hand off before calling the model. D-12 adds local-time weekly reception intervals and independently verified clinic emergency phone. Urgency wins over the after-hours branch. Both use the existing versioned handoff to guard human takeover.
- Automatic technical payload purge was unscheduled pending legal review. The existing isolated purge test still proves deduplication is preserved. Chat purge has not been enabled. D-04 consent remains design-only.
- PASS: 423 tests, 3 Chromium scenarios, types/lint/build, 13 migrations and isolated local restore. Working changes are uncommitted on `codex/p0-local` at `de4b416`. See [session](../sessions/T-20261124-014.md).

## T-20261123-013 (Codex, 2026-11-23 to 2026-11-24)

- User authorized thematic local commits. New branch `codex/p0-local` from `7afe977`. Implementation `fa16e00`, packaging `48cf59f`, CI `19d9b31`, docs `aa80943` and this separate memory commit. No push authorized.
- Before committing, `npm test` passed 420 tests with the standalone stress test skipped. Typecheck, lint and diff check passed. Gitleaks scans of Git-visible files and staged trees found no leaks. `.env` variants are ignored and only the template is versioned.
- Proposals for D-03/04/05/06/10/12/13 are pending user approval. Relevant public law and current WhatsApp Platform sources were reviewed. No operational or legal decisions changed. See [session](../sessions/T-20261123-013.md).

## T-20261123-012 (Codex, 2026-11-23)

- Added the API, worker, web and migration image targets and Compose recipe for a local packaging rehearsal. `/healthz` measures HTTP liveness; `/readyz` checks PostgreSQL access and migration names, returning a generic 503 during an outage. The job still checks checksums separately. API and worker use synthetic providers in the rehearsal. [Packaging](../../docs/PACKAGING.md)
- Verified fresh PostgreSQL with all 12 migrations and no-op re-run, API/worker/static web and proxy, plus database pause, readiness 503 and recovery. Test containers/network cleaned up. No staging or cloud resources used.
- Closed appointment detail keyboard focus and extended axe coverage to Equipo and appointment detail in both themes and widths. Documented existing design and product in apps/web. A real screen-reader pass remains pending.
- Fixture-only HTTP rehearsals verify transient retry, permanent rejection, timeout, deduplication and circuit recovery. They use a local wire format and do not imply the external providers accept it.
- 420 tests and 3 Chromium scenarios pass. Lint, typecheck, build, npm ci dry run and npm audit pass. Main remains at 7afe977 with working tree changes. Commit and push authorization pending. See [session](../sessions/T-20261123-012.md).

## T-20261123-011 (Codex, 2026-11-23)

- Status: implemented independent local P0 milestones against the repository copy of the user attachment. main tracks origin/main at 7afe977, changes uncommitted; prior UI work preserved.
- RF-049 streams an owner-only, repeatable-read, tenant-scoped administrative JSON export with audit and quota. RF-052 routes paused clinic conversations to reception and blocks new agent confirmations. The urgent agent notice and handoff commit together.
- Migrations 009–012 add WhatsApp-window/opt-out controls (mock policy default), the cost ledger and active/resolved alerts, UUID correlation, and expiring support grants. Managed support requires prior provisioning, owner grant and MFA and reads audited aggregate queue counts.
- OpenAPI snapshot and shared booking contracts, 200 synthetic agent conversations, loopback HTTP load, PostgreSQL restore, and Chromium mobile handoff with axe verified. npm CI dry run, lint/types/build/audit, 416 tests and standalone 10k stress passed. Gitleaks found zero leaks across the two committed revisions and local Git-visible files. CodeQL and workflow execution in GitHub are pending.
- Local demo detects occupied ports before seeding and accepts TURNOFLOW_DEMO_API_PORT and TURNOFLOW_DEMO_WEB_PORT. Verified web, API health, proxy and mock worker on separate ports. The existing listener on 35181 was left in place.
- Next gates: hosted Supabase sandbox and business/legal decisions D-03/04/05/06/10/13/14. Authorization for actual providers and production deployment remains pending. RLS was evaluated in the threat model; validate with minimal service roles in staging. Staging RPO/RTO, whole-API schema details and actual provider usage pricing remain unverified. [Session](../sessions/T-20261123-011.md) and [runbooks](../../docs/RUNBOOKS.md).

## UI/UX redesign (Claude Code, 2026-11-23) — DONE, uncommitted
- apps/web restyled as an Operate-mode design system: tokens + Geist Variable font, dark-teal sidebar (bottom nav under 900px), lucide icons, status-toned agenda cards with "now" line and legend, skeleton loading, empty states, avatars in inbox, CSS dialog entrance, motion toast (LazyMotion, reduced-motion respected). Logic, API and accessible names unchanged.
- Deps added to apps/web (all permissive: lucide-react ISC, motion MIT, @fontsource-variable/geist OFL). GSAP/Lenis/3D deliberately not used (operational tool).
- Verified: typecheck, lint, build, 210 unit/integration tests, 2 Chromium E2E, prod audit 0; visually checked desktop (dark+light) and 375px for Agenda/Bandeja. NOT checked: Settings/Patients/Operations/Staff/booking dialog visually, axe audit, thread view, Lighthouse.
- Follow-up: viewed Settings, Patients, Operations, Inbox thread. Fixed Operations rows spacing. Added @axe-core/playwright (dev) scan in e2e/panel.spec.ts: WCAG 2.2 AA, light+dark, 1280/375px, 5 views + booking dialog: 0 violations. Automated axe only; no manual screen-reader/keyboard pass, no Staff view or appointment-detail dialog scan.
- Impeccable PRODUCT.md/DESIGN.md still missing (offer `/impeccable init` + `document`).

- Latest task: T-20261123-010, prompts P-20261123-011/012. Codex, 2026-11-23. PARTIAL P0; functional synthetic demo delivered.
- Git main at 7afe977, existing WP0/hook edits preserved, this turn's changes uncommitted.
- User chose Supabase Auth + TOTP. Tests verify cookie exchange, second factor, organization selection, one-use invite, immediate membership revocation, practitioner scoping and first-clinic bootstrap. Hosted Supabase remains unverified.
- Added admin and operations views, audited schedule changes and attendance, privacy intake and name rectification, webhook payload purge, approved address for the mock agent, demo startup and Chromium in CI.
- PASS: 207 tests + separate stress 10,000 attempts; two Chromium E2E including managed stub; lint, typecheck, build, audit (zero findings), npm ci dry run, diff check. Demo health verified. Checkout remains in OneDrive.
- Next: finish remaining independent P0 checks/interfaces (OpenAPI, load/restore, AI eval), verify hosted identity in configured synthetic sandbox, resolve D-03/04/05/06/10/13/14 before live traffic or destructive privacy execution. No production or real patients/providers authorized. See [session](../sessions/T-20261123-010.md) and [guide](../../docs/CODEX_GUIDE.md).

## Earlier hook follow-up
- Latest follow-up: T-20261123-009 / P-20261123-010, Codex, 2026-11-23 — DONE hook triage.
- Retained existing calendar status stripe and selected-tab underline; CSS unchanged. Registered only two rule/file exceptions via supported impeccable hooks in .impeccable/config.json. Scan PASS (regex-only CSS, not a rendered audit). No blanket ignores; zero findings remain in scoped scan. See [triage record](../sessions/T-20261123-009.md).
- No runtime changes; no tests rerun. Previous WP0 validation and next steps below remain valid. Configuration/memory and prior WP0 changes are uncommitted.

## Previous WP0 handoff (still applicable)
- From: Codex -> any agent. Updated: 2026-11-23 (America/Buenos_Aires).
- Task: T-20261123-008; prompts P-20261123-008/009.
- Status: DONE local WP0 tooling and identity comparison; hosted CI acceptance remains unverified.
- Git: main at 7afe977, tracking origin/main. WP0 edits uncommitted; no commit/push/deploy by Codex. Git initialization/publication and memory Git fields were changed externally during onboarding; reconciled with observed source state.

## Completed and verified
- Node 24 engines/.nvmrc; ESLint 10 with typed no-floating-promises + eqeqeq (nullish comparisons allowed); Prettier available for explicit paths.
- CI: PostgreSQL 16 on 5432, npm ci, lint, types, tests, build, production audit. Test file workers capped at two to stay within PostgreSQL's default capacity; concurrent requests inside suites unchanged.
- Separate scheduled/manual stress workflow (03:23 Argentina), weekly npm/Actions Dependabot; workflows have read-only contents permissions.
- Zod upgraded from 3 to 4.6.7 in API/agent due to production audit finding. Existing strict schema and security tests pass without source adaptations.
- Sole runtime source edit: explicit void on an already guarded async React effect; no behavior/layout change.
- Corrected stale fast memory, feature state and README claims. Detailed prior architecture/business documentation remains in place.
- User has no identity provider selected and requested comparison. [Comparison](../../docs/IDENTITY_PROVIDER_COMPARISON.md) proposes Supabase Auth + TOTP, Clerk as a UI-focused alternative and Auth0 for future enterprise requirements. No provider choice or service activation authorized.

## Validation
PASS: npm ci; npm run lint; rule smoke checks for root/web; scoped Prettier; npm run typecheck; npm test (198 passed/1 skipped); CI worker-limited test invocation (same); npm run build; npm run test:stress (10,000 attempts, 100 confirmations, 9,900 conflicts, zero duplicates; 44.69 s); production audit zero findings; diff whitespace check.
FAIL (known pending): full audit reports six development-tool findings (3 moderate/1 high/2 critical) involving Vite/Vitest/transitives; upgrades require separate validation. Production audit intentionally does not cover them.
NOT_RUN: hosted CI/Dependabot, browser regression (no visible change), real integrations. Memory checker result is in the session record.

## Next exact actions / constraints
1. Obtain user choice after presenting provider comparison; recommendation alone does not select a provider. WP1 needs identity/MFA/invitations, local memberships + session revocation, cookies/CSRF and isolation tests.
2. Independent next work: upgrade development tooling to resolve full audit findings, validate workflow in GitHub after authorized publication; checkout remains in OneDrive.
3. Preserve P0, tenant, scheduling, privacy and human-takeover invariants. No real patients/services or costly integrations. D-04/05/06/10/13 remain open; consult guide for other decision blockers.

Start with [context](../PROJECT_CONTEXT.md), [active checkpoint](../ACTIVE_TASK.md), [session record](../sessions/T-20261123-008.md), [guide](../../docs/CODEX_GUIDE.md), [decisions](../history/DECISIONS.md). Do not load full historical logs unless necessary.
