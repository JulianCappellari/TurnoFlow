# TurnoFlow

Administrative scheduling automation for dental clinics (spec: `TurnoFlow_Especificacion_Integral_2026.md`).
Current scope: **P0 only**. Build order follows spec 24.1: database + scheduling engine first, AI/WhatsApp last.

## Layout

| Path | Purpose |
|---|---|
| `packages/domain` | Pure TypeScript: slot generation (timezone/DST safe), appointment and hold state machines, error codes |
| `packages/db` | PostgreSQL migrations, migrator, `SchedulingService` (availability, holds, confirm, cancel, blocks) |
| `apps/api` | Fastify HTTP API: availability, holds, confirm, cancel (problem+json, RBAC, idempotency) |
| `apps/web` | Vite + React reception panel (agenda, new appointment, cancel) |
| inbox | `InboxService` (conversations, human takeover, guarded bot replies) in `packages/db`; `Bandeja` tab in the panel |
| `apps/worker` | Background loops: apply webhook events, deliver queued messages (mock provider only) |
| `packages/ai-policy` | AI agent: guards, allowlisted tools, orchestrator, job runner, rule-based mock model (no real model connected) |
| `docs/adr` | Architecture decisions |
| `.ai-memory` | Shared project memory for Claude Code / Codex |

## Run

With Node 24 and Docker Desktop running, `npm ci` then `npm run dev:demo` starts PostgreSQL, creates and seeds the synthetic database, and starts the API, panel and worker on loopback. Open `http://127.0.0.1:35181` and paste the demo owner token printed in the terminal. Ctrl+C stops the application processes. PostgreSQL remains available for the next run.

Open [Simulador de WhatsApp](http://127.0.0.1:35181/simulador) to send messages as a fictional patient and see delivered replies. To book a test appointment, send `Quiero un turno para una consulta`, pick an offered number and reply `sí`. Then check Agenda in the panel. The simulator and its local HTTP endpoint use the demo database and simulated providers. See [the runbook](docs/RUNBOOKS.md#simulador-de-whatsapp) for testing a human handoff and calling the endpoint directly.

The [packaging guide](docs/PACKAGING.md) covers the Docker build, migration job and readiness endpoints. The existing panel is documented in [PRODUCT.md](apps/web/PRODUCT.md) and [DESIGN.md](apps/web/DESIGN.md).

For an authorized sandbox, the packaging guide also covers the configuration template and `npm run setup:check`. The check validates settings and Docker Compose without starting services.

```powershell
npm ci              # Node 24 (see .nvmrc)
npm run db:up        # PostgreSQL 16 in Docker on port 54329 (synthetic data only)
npm test             # unit + integration + concurrency (TC-020, TC-021, TC-022, TC-040, TC-100)
npm run test:stress  # 10,000 concurrent attempts (RNF-004), about 50 s
npm run typecheck
npm run lint
npm run build
npx playwright install chromium
npm run test:e2e
npm audit --omit=dev --audit-level=high
```

## Guarantees implemented so far

- No two active appointments overlap for a professional: advisory lock per agenda plus `EXCLUDE USING gist` backstop.
- Holds expire; confirmation requires a valid one-time token and an `Idempotency-Key`.
- Every query is tenant-scoped, and composite foreign keys block cross-tenant references.
- `audit_events` is append-only at database level; business events go through a transactional outbox.
- Slots are computed only by the backend from rules, blocks and existing bookings; nothing is inferred by text.

API: `DATABASE_URL=... AUTH_SECRET=<32+ chars> tsx apps/api/src/server.ts` (tokens are interim HS256; tenant and role come only from the token).

Panel (development): `npm run dev:db`, then in separate terminals `npm run dev:api` (env `DATABASE_URL`, `AUTH_SECRET`) and `npm run dev:web`; get a login token with `npm run dev:seed` (creates a synthetic demo tenant).

AI agent (development): the demo clinic has it enabled (`clinics.agent_enabled` is OFF by default); the worker runs a rule-based stand-in model, not a real one. Try `npm run dev:wa -- "Quiero un turno para una consulta" 5491155550101`.

WhatsApp webhook (development, simulated provider): set `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` (16+ chars) for the API, run `npm run dev:worker`, then `npm run dev:wa -- "texto" 5491166660001` to send a signed message. No real WhatsApp client exists yet.

Tooling: typed ESLint checks promises and equality (`== null` / `!= null` remain allowed). Prettier is available for explicit file paths: `npm run format -- path/to/file.ts` and `npm run format:check -- path/to/file.ts`. Existing files are not reformatted in bulk; applied SQL migrations are excluded.

GitHub workflows: CI checks lint, types, tests, build and production dependency audit on push/PR. Scheduling stress runs separately every night at 03:23 Argentina and can also be run manually. Each job uses its own PostgreSQL 16 service. Weekly Dependabot covers npm and GitHub Actions. Remote execution remains unverified until these files are published.

The production and full dependency audits passed locally after upgrading Vite and Vitest.

Staff access supports Supabase Auth with TOTP and TurnoFlow invitations. See [staff setup](docs/STAFF_ACCESS.md). The demo supports clinic administration, appointments, the human inbox, patient directory, privacy request intake, operations and approved public addresses for the simulated agent. WhatsApp and the language model use mocked providers. The current state and prerequisites for a pilot are tracked in the [P0 guide](docs/CODEX_GUIDE.md).
