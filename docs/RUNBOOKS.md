# Runbooks de la demo y del piloto sintético

## Inicio y comprobación

1. Iniciá Docker y ejecutá `npm run dev:demo`. Usá la URL que muestra el comando. El token de la demo sirve exclusivamente para el entorno local.
2. Abrí Agenda, Bandeja y Operación. Probá un turno con un paciente ficticio. Revisá el estado de la API en `/healthz`.
3. Para ensayar la regla de despacho, configurá `WHATSAPP_DELIVERY_POLICY=window` antes de ejecutar el worker local.

Si los puertos 35180 o 35181 están ocupados, configurá `TURNOFLOW_DEMO_API_PORT` y `TURNOFLOW_DEMO_WEB_PORT` con puertos libres antes de iniciar la demo.

## Incidente de agente o colas

1. En Operación, revisá el estado por sede, avisos persistidos e incidentes. Pausá el agente de la sede si recepción debe tomar las conversaciones.
2. Buscá el UUID de correlación en `webhook.process`, `agent.process` y `message.dispatch`. Usá ese UUID en el expediente del incidente.
3. Reintentá una entrada muerta desde Operación después de resolver su causa. Verificá que el conteo de colas baje y el aviso se resuelva.
4. Para reactivar, activá el agente en la sede y revisá las conversaciones asignadas a recepción. Para liberar una conversación activa, usá Bandeja.

## Soporte temporal

Operación vincula una identidad de soporte previamente creada en Supabase mediante `npm run db:bootstrap-support`. Variables de la terminal: `DATABASE_URL`, `BOOTSTRAP_TENANT_ID`, `BOOTSTRAP_SUPABASE_USER_ID` y `BOOTSTRAP_STAFF_EMAIL`. En Equipo, la persona titular concede entre 5 y 60 minutos y puede revocar el acceso. La persona de soporte entra con TOTP y ve los contadores de colas.

## Simulacro de recuperación

Ejecutá `npm run test:restore` con PostgreSQL de Docker Compose. El script crea dos bases temporales y elimina únicamente las que creó. Verifica migraciones, cita, hold, bandeja, auditoría y restricciones de exclusión. En staging, registrá la hora del último cambio recuperado, del incidente y de disponibilidad verificada. Compará RPO y RTO con los objetivos de la especificación (24 h y 8 h).
