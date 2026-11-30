# Project State (2026-11-24)

| Area | Status | Evidence |
|---|---|---|
| Monorepo + local tooling | DONE, VERIFIED | Node 24, typed ESLint 10, Prettier; lint/types/build and npm ci pass (T-20261123-008) |
| P0 DB schema (migration 001) | DONE, VERIFIED | migrates on PG16; constraint tests |
| Scheduling domain (slots, states) | DONE, VERIFIED | 12 unit tests incl. DST |
| SchedulingService | DONE, VERIFIED | 22 service tests + 7 concurrency tests |
| TC-020 / TC-021 / TC-022 / TC-040 / TC-100 | PASS | packages/db/test |
| RNF-004 (10,000 concurrent attempts) | PASS, 2026-11-23 | `npm run test:stress`, 100 confirmations, 9,900 expected conflicts |
| RBAC (deny by default) + interim HS256 token | DONE, VERIFIED (interim) | apps/api/test |
| Identity provider, MFA, invitations | PARTIAL, local paths verified | Supabase Auth/TOTP, tenant membership, invitations, revocation and expiring support verified with simulated identity. Hosted setup and account recovery pending |
| apps/api (HTTP: availability, hold, confirm, cancel) | DONE, VERIFIED | 10 HTTP tests |
| Reception panel | DONE locally | Playwright exercises appointment booking, cancellation, patient updates, config, operations, and second-factor login against a stub |
| Clinic administration and attendance | DONE locally | HTTP tests for ACL, rollback of invalid weekly hours, holds released, appointments preserved; attendance guards and audit |
| Privacy and operations | PARTIAL | Request intake and review, rectification, administrative export and opt-out. Dashboard, alert persistence, budget, degraded mode and correlation. D-04 and D-10 approved for design, automatic purges disabled until legal validation |
| Reception hours / emergency contact (D-12) | DONE locally | Per-clinic admin controls, verified contact or generic fallback, clinic-local weekly hours and deterministic escalation. API, agent and browser tests |
| Cancel or change appointments by chat (D-06) | VERIFIED handoff | Recognized change requests route before model calls, cancel tool also hands off. Reception verifies ownership and acts. Rescheduling remains P1 |
| Approved agent facts | PARTIAL | Draft/publish/withdraw public address; other policies require approval/source |
| Inbox / takeover (RF-020/022, TC-030) | DONE, VERIFIED (DB + API tests, manual UI) | packages/db/test/inbox.test.ts |
| Signed WhatsApp webhook + ingest worker + outbound dispatcher (mock provider) | DONE, VERIFIED | packages/db/test/messaging.test.ts, apps/api/test/whatsapp.test.ts, live run |
| Real WhatsApp client | NOT STARTED (blocked on D-05/D-13/legal + authorization) | — |
| Agent orchestration (mock model): tools, policy, guards, jobs | DONE, VERIFIED | packages/ai-policy/test (97 tests), live run |
| Real LLM gateway client | NOT STARTED (blocked: D-05, D-13, legal, authorization) | - |
| LLM evaluation set (RNF-019, 200 conversations) | DONE with simulated gateway | `packages/ai-policy/evals/cases.ts` and `packages/ai-policy/test/eval.test.ts`. Repeat with approved model candidate |
| Appointment outbox events (confirmed/cancelled) | accumulate undispatched | no consumer until reminders (P1) or sync |
| Directory API (clinics, catalog, agenda, patients) | DONE, VERIFIED | 3 HTTP tests |
| CI and scheduled stress configuration | DONE locally; hosted execution NOT_RUN | .github/workflows/ci.yml and stress.yml; local CI commands and 10k stress PASS |
| Contracts, load and recovery | DONE locally | OpenAPI snapshot, shared agenda contracts and loopback load/restore. Staging recovery objectives pending |
| Security workflow | CONFIGURED | Gitleaks locally verified on Git history. CodeQL and hosted CI NOT_RUN. [Threat model](../docs/THREAT_MODEL.md) documents RLS evaluation |
| Dependency maintenance | PASS locally | Full audit clean after Zod, Vite 8 and Vitest 5 updates; weekly Dependabot configured |
| Identity provider choice | USER APPROVED | Supabase Auth + TOTP (P-20261123-012) |
| Deployment/CD | NOT STARTED | Requires explicit authorization |
