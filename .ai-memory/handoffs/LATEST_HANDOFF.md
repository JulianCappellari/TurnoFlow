# Latest handoff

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
