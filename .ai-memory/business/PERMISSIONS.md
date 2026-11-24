# Permissions (VERIFIED in apps/api/src/auth.ts; deny by default, enforced server-side)

| Permission | owner | admin_clinic | receptionist | practitioner | support_limited |
|---|---|---|---|---|---|
| schedule.read | yes | yes | yes | yes | no |
| appointment.read (agenda with patient data) | yes | yes | yes | no | no |
| appointment.create | yes | yes | yes | no | no |
| appointment.cancel | yes | yes | yes | no | no |
| patient.read / patient.write | yes | yes | yes | no | no |
| inbox.read / inbox.takeover | yes | yes | yes | no | no |
| override another person's conversation (release/close) | yes | yes | no | no | no |
| clinic.manage (settings, operations, fact publishing, privacy review) | yes | yes | no | no | no |
| record attendance and intake privacy requests | yes | yes | yes | no | no |
| invite or revoke receptionist / practitioner | yes | yes | no | no | no |
| invite or revoke admin_clinic | yes | no | no | no | no |

Managed sessions check active membership, with TOTP required for owner/admin. Linked practitioners can view their own agenda only. Unlinked practitioners cannot use the agenda. Owner revocation/self-revocation are unavailable through the API. Temporary support access and permissions for executing privacy requests remain pending.

Tenant isolation is enforced twice: every query filters by `tenant_id` and composite FKs forbid cross-tenant links. Foreign ids return 404, never 403 (no existence leak). Tests: TC-100 in `packages/db/test/schema.test.ts` and `apps/api/test/api.test.ts`.
