# Inventario de datos y decisiones de tratamiento

| Datos | Dónde se guardan o procesan | Acceso y ciclo actual |
| --- | --- | --- |
| Nombre y teléfono | `patients` y lecturas administrativas | Personal con permisos del tenant. Rectificación, solicitud de privacidad y exportación administrativa disponibles |
| Agenda, asistencia y reservas | PostgreSQL | El profesional con identidad gestionada ve su agenda. El titular puede exportar datos administrativos del tenant |
| Cuerpo de conversaciones | `messages` y eventos técnicos en `inbox_events` | Acceso desde la bandeja autorizada. La eliminación automática queda desactivada durante la revisión legal |
| Preferencia de envíos automáticos | `patients.opt_out` | Titular o administración. Cambio auditado. Se aplica al ensayar la política `window` con el simulador |
| Datos de identidad y accesos | Proveedor de identidad, `users`, `memberships`, `staff_sessions` y `access_grants` | Hash de los tokens locales, caducidad y revocación verificadas |
| Auditoría, alertas y costos | `audit_events`, `operation_alerts` y `usage_ledger` | IDs internos y metadatos. Soporte temporal solo accede a totales de colas |

El recorrido local usa fixtures y proveedores simulados. La exportación administrativa contiene datos de contacto y agenda, con autorización del titular, límite por tenant y auditoría. Las solicitudes se registran y pasan a revisión.

## Diseño aprobado para datos sintéticos

- **D-03.** La clínica es responsable de los datos. TurnoFlow los trata por su cuenta. La revisión previa al piloto cubre el contrato tipo, el registro ante la AAIP si corresponde y los responsables de incidentes (D-14).
- **D-04.** Responder dentro de una conversación iniciada por el paciente. Los avisos que inicia la clínica requieren autorización expresa registrada en `consent_records` por organización y paciente. Se guarda finalidad, versión de diseño, fuente, fecha y alta o revocación. El worker revisa la autorización al poner el aviso en cola y al despacharlo. El texto y el procedimiento para pacientes reales siguen sujetos a validación.
- **D-10.** El diseño distingue el chat administrativo (30 días desde última actividad), los payloads técnicos procesados (7 días con preservación de la deduplicación), los registros de agenda y el material que corresponda conservar como parte de la historia clínica. El plazo de chat excluye agenda y excepciones. Los audios están fuera del P0. La validación legal debe cubrir supresión, excepciones y copias antes de activar el borrado.
- **D-13.** El objetivo de producción es alojar la base y los respaldos en Argentina. El sandbox sintético admite cualquier región. Antes de transferir datos reales a terceros, inventariar destinos y subencargados y validar con asesoría la base y los contratos de transferencia.

D-03, D-04, D-10 y D-13 requieren revisión de un profesional argentino en protección de datos antes del uso con pacientes reales. [Decisiones del piloto](CODEX_GUIDE.md)

El archivo administrativo individual disponible en el panel incluye contacto, turnos y autorizaciones y se prepara después de registrar la verificación de identidad. Los chats, notas y credenciales se mantienen fuera de ese archivo. La persona que atiende la solicitud confirma la entrega antes de cerrarla. Las solicitudes de supresión quedan en revisión. [Flujo de revisión](RUNBOOKS.md#consentimiento-y-solicitudes-de-privacidad)
