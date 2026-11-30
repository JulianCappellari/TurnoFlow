# Trazabilidad P0

| Requisito | Implementación | Evidencia |
| --- | --- | --- |
| RF-003–005, US-003 | `packages/db/src/identity/`, `apps/api/src/identity.ts`, `StaffLogin.tsx` | `apps/api/test/identity.test.ts`, E2E de acceso |
| RF-016/017, RNF-007 | `apps/api/src/whatsapp.ts`, `packages/db/src/messaging/ingest.ts` | `apps/api/test/whatsapp.test.ts`, `npm run test:load` |
| RF-020–023, RN-021/022 | `packages/db/src/inbox/service.ts`, `packages/db/src/messaging/outbound.ts` | `whatsapp.test.ts`, evaluación sintética y E2E de bandeja |
| RF-012/023, D-04 | Autorización y baja auditadas en `privacy/service.ts`, elegibilidad al crear y despachar avisos de la clínica | `admin.test.ts`, `growth.test.ts` y E2E de Pacientes |
| D-06, D-12 y RN-023 | `packages/ai-policy/src/orchestrator.ts`, `packages/ai-policy/src/reception.ts`, Configuración de la sede | `agent.test.ts`, `admin.test.ts` y Chromium |
| RF-025 parcial, RN-006 | `packages/db/src/agent/facts.ts`, `packages/ai-policy/src/tools.ts` | `agent.test.ts`, `admin.test.ts`, `eval.test.ts` |
| RF-030, RN-012/013, TC-100 y RNF-006 | `packages/db/src/scheduling/service.ts`, contratos agenda | Tests de agenda, estrés y carga |
| RF-047/048, RNF-015 | `packages/db/src/operations/service.ts`, `apps/worker/src/main.ts` | `admin.test.ts` y traza de `whatsapp.test.ts` |
| RF-049/050, TC-101 y RN-024 parcial | `packages/db/src/privacy/`, `apps/web/src/Patients.tsx`, exportación por tenant y por solicitud individual | `admin.test.ts`, E2E de exportación y revisión. Supresión pendiente de aprobación |
| RF-051/052 | Expiración en PostgreSQL y cola humana en modo degradado | Tests de agenda, `admin.test.ts` y E2E de Operación |
| RNF-014 | `apps/api/src/openapi.ts`, `packages/contracts` | Snapshot OpenAPI y typecheck del panel |
| RNF-009, TC-104 parcial | `packages/db/src/dev/restore-smoke.ts` | `npm run test:restore`, pendiente de réplica en staging |
| Remediaciones de seguridad del portal e integraciones | Migraciones 021–022, `portal/service.ts`, `public/service.ts`, `webhooks/service.ts` y `security/` de `packages/db` | `portal.test.ts`, `growth.test.ts`, `integrations.test.ts`, `credentials.test.ts` y Chromium del portal. Verificación de egreso en infraestructura pendiente |

Este inventario cubre los controles verificados en este ciclo. Consultá `docs/CODEX_GUIDE.md` para los criterios restantes y los bloqueos de piloto.
