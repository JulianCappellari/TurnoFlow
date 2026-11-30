# Modelo de amenazas de TurnoFlow

Alcance del 23 de noviembre de 2026. Aplicación local P0 con datos sintéticos. Identidad alojada, mensajería, IA e infraestructura requieren validaciones separadas antes de usar datos reales.

## Activos y límites de confianza

- La sesión local identifica al tenant y al usuario. El proveedor de identidad entrega una identidad verificada y su nivel de autenticación.
- El webhook conserva el evento firmado. Una asignación interna del canal determina el tenant. El worker separa ingestión, agente y despacho.
- PostgreSQL guarda datos identificables, agenda, conversaciones, auditoría y sesiones opacas. Migraciones, copias y restauraciones requieren privilegios de operación.
- Las propuestas del agente pasan por herramientas autorizadas que ejecutan las reglas de agenda y de derivación.

| Riesgo | Control comprobable | Validación pendiente para piloto |
| --- | --- | --- |
| Acceso entre tenants o agenda ajena | Sesión identifica tenant, consultas con alcance explícito, relaciones compuestas donde corresponde y pruebas A/B | Roles mínimos de PostgreSQL por servicio y ensayo de RLS |
| Sesión robada o invitación reutilizada | Cookies `HttpOnly` / `SameSite=Lax`, TLS requerido en producción, control de origen, TOTP para roles sensibles, invitaciones de un uso y revocación local | Supabase alojado, recuperación de cuentas y controles del proveedor |
| Acceso de soporte fuera de plazo | Cuenta aprovisionada por operación, concesión temporal del titular, TOTP, revocación y consulta de contadores auditada | Prueba con identidades de sandbox |
| Webhook falsificado, repetido o saturado | Firma del cuerpo crudo, límites de cuerpo y tasa, ventana de ingreso en modo endurecido y deduplicación SQL | Contrato del proveedor, reintentos y estados reales |
| Mensaje automático durante intervención humana o baja | Versión de conversación, pausa, guardas al despachar y ensayo de ventana de texto libre | Consentimiento, plantillas aprobadas e idempotencia del proveedor |
| Confirmación sin autorización o doble reserva | Validación del mensaje, idempotencia, bloqueo por profesional y restricciones de exclusión | Repetir test de estrés en infraestructura de piloto |
| Exposición de contenido en logs, exportaciones o copias | Trazas con metadatos, exportación del titular auditada y limitada, copias sintéticas | Revisión de tratamiento, cifrado, retención y respuesta a incidentes |
| Agente inventa disponibilidad o accede a datos de terceros | Validación de salida y herramientas, ofertas del backend, derivación para cancelación por chat y 200 casos sintéticos | Evaluación con el modelo candidato aprobado |

## Evaluación de RLS

Las migraciones actuales usan filtros explícitos y restricciones relacionales. La conexión local del Compose usa privilegios amplios, el worker reclama trabajo de múltiples tenants y algunos eventos carecen de tenant. RLS exige adaptar las transacciones y los roles de servicio antes de habilitarla.

Para ensayar en staging, separar al propietario de migraciones de los roles de API y worker. Mantener los roles de aplicación sin `BYPASSRLS`. En las rutas transaccionales, declarar el tenant con `SET LOCAL` tras verificar la sesión. Cubrir lectura y `WITH CHECK` para escritura. Probar tenant ausente, acceso cruzado, reuso del pool y operaciones válidas del worker. Conservar los filtros de aplicación.

## Análisis automatizado

El workflow `security.yml` incluye Gitleaks con salida redactada y CodeQL para repos públicos o repos privados con Code Security y la variable `CODEQL_ENABLED=true`. Su ejecución en GitHub queda pendiente de publicación. [CodeQL](https://github.com/github/codeql-action) · [Disponibilidad de Code Security](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configuring-advanced-setup-for-code-scanning) · [Gitleaks](https://github.com/gitleaks/gitleaks/pkgs/container/gitleaks)
