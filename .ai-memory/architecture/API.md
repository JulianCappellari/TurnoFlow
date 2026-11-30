# API (VERIFIED in apps/api/src/app.ts and whatsapp.ts)

Base `/api/v1`. Errors are RFC 7807 `application/problem+json` with `title` = error code and `correlationId`. `X-Correlation-ID` is accepted/echoed. Strict Zod business bodies reject unknown fields. Tenant and actor come from the verified session. The auth exchange accepts a requested tenant and checks it against an active, verified membership before issuing any session.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | /healthz | none | HTTP liveness, independent of database health |
| GET | /readyz | none | PostgreSQL connection and required schema migrations, response is 200 or 503, no-cache |
| GET | /availability?clinicId&serviceId&from&to[&professionalId] | schedule.read | max 31 days, UTC |
| POST | /booking-holds | appointment.create | 201 {holdId, confirmationToken, expiresAt...}; 409 SLOT_TAKEN, 422 SLOT_NOT_OFFERED |
| POST | /appointments/confirm | appointment.create | header `Idempotency-Key` required; body {holdId, patientId, confirmationToken}; 201, replay adds `Idempotent-Replayed: true`; 410 HOLD_EXPIRED; 409 mismatch |
| POST | /appointments/:id/cancel | appointment.cancel | repeat is idempotent |
| POST | /appointments/:id/attendance | appointment.cancel | starts at scheduled start, final attendance at end of occupied interval |
| GET | /clinics, /catalog?clinicId | schedule.read | |
| GET | /agenda?clinicId&from&to | appointment.read or linked practitioner | max 8 days; practitioner restricted to own professional id |
| GET, POST | /patients?q= , /patients | patient.read / patient.write | phone must be E.164-able, 409 on duplicate |
| GET | /inbox/conversations[?mode&before&limit] | inbox.read | |
| GET | /inbox/conversations/:id/messages | inbox.read | |
| POST | /inbox/conversations/:id/takeover, /release, /close | inbox.takeover | owner/admin may override another person's lock |
| POST | /inbox/conversations/:id/messages | inbox.takeover | only the assignee; queued via outbox |
| GET, POST | /webhooks/whatsapp | public, signed | only registered when WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN are set; HMAC-SHA256 over raw body, 256 KB cap |
| GET, PUT | /clinics/:clinicId/reception | clinic.manage | Weekly reception intervals and manually verified emergency contact. Audit records only non-contact metadata |

Current routes also include `/auth/*` (managed local sessions, staff invitations, revocation, professional assignment), clinic administration (`/clinics`, nested `settings`, `professionals`, `schedule-exceptions`, `agent-address`, `/services`, `/professionals/:id/schedule`), privacy request intake/review and `/metrics/operations`. See apps/api/src/app.ts and docs/STAFF_ACCESS.md. Cookie-authenticated mutations verify Origin and a custom request header. `/api/v1/openapi.json` is generated from the registered routes and snapshot-tested.

Managed auth uses Supabase identity and an opaque local session. The interim HS256 bearer token remains available in the development demo. Real provider provisioning and rescheduling by chat remain pending. The container recipe enables managed identity and exposes the application through one trusted reverse proxy. See [packaging](../../docs/PACKAGING.md).

`npm run dev:demo` enables `POST /api/demo/whatsapp` for fixed fictional profiles and `GET /api/demo/whatsapp?contact=…&receipt=…` for delivered message transcripts and receipt status. The endpoint requires `X-Turnoflow-Demo: 1` and permitted loopback hosts and origins. The POST enters the existing signed webhook. The worker processes and dispatches asynchronously. See [local usage](../../docs/RUNBOOKS.md#simulador-de-whatsapp).
