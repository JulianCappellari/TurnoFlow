# Inventario de datos y decisiones de tratamiento

| Datos | Dónde se guardan o procesan | Acceso y ciclo actual |
| --- | --- | --- |
| Nombre y teléfono | `patients` y lecturas administrativas | Personal con permisos del tenant. Rectificación, solicitud de privacidad y exportación administrativa disponibles |
| Agenda, asistencia y reservas | PostgreSQL | El profesional con identidad gestionada ve su agenda. El titular puede exportar datos administrativos del tenant |
| Cuerpo de conversaciones | `messages` y temporalmente en `inbox_events` | Bandeja autorizada. La copia de eventos `DONE` se vacía a los siete días y conserva la clave de deduplicación |
| Preferencia de envíos automáticos | `patients.opt_out` | Titular o administración. Cambio auditado. Se aplica al ensayar la política `window` con el simulador |
| Datos de identidad y accesos | Proveedor de identidad, `users`, `memberships`, `staff_sessions` y `access_grants` | Hash de los tokens locales, caducidad y revocación verificadas |
| Auditoría, alertas y costos | `audit_events`, `operation_alerts` y `usage_ledger` | IDs internos y metadatos. Soporte temporal solo accede a totales de colas |

El recorrido local usa fixtures y proveedores simulados. La exportación administrativa contiene datos de contacto y agenda, con autorización del titular, límite por tenant y auditoría. Las solicitudes se registran y pasan a revisión.

Antes del piloto, resolver D-03, D-04, D-10, D-13 y D-14. Documentar roles de tratamiento, base aprobada, consentimiento y canales de baja, retención por clase de dato, mecanismo de supresión o anonimización, región, contratos y responsables de incidentes. La supresión efectiva y la retención del cuerpo de mensajes están sujetas a esas decisiones.
