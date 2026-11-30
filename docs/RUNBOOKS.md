# Runbooks de la demo y del piloto sintético

## Inicio y comprobación

1. Iniciá Docker y ejecutá `npm run dev:demo`. Usá la URL que muestra el comando. El token de la demo sirve exclusivamente para el entorno local.
2. Abrí Agenda, Bandeja y Operación. Probá un turno con un paciente ficticio. Revisá el estado de la API en `/healthz`.
3. Para ensayar la regla de despacho, configurá `WHATSAPP_DELIVERY_POLICY=window` antes de ejecutar el worker local.

Si los puertos 35180 o 35181 están ocupados, configurá `TURNOFLOW_DEMO_API_PORT` y `TURNOFLOW_DEMO_WEB_PORT` con puertos libres antes de iniciar la demo.

## Simulador de WhatsApp

1. Abrí [el simulador local](http://127.0.0.1:35181/simulador) después de ejecutar `npm run dev:demo`. Elegí un paciente ficticio y enviá un mensaje. El simulador actualiza el estado y agrega las respuestas cuando el worker las entrega.
2. Para reservar, enviá `Quiero un turno para una consulta`, elegí una de las opciones que te ofrece el asistente y respondé `sí`. Abrí el panel con el token de la terminal y buscá el turno en Agenda, en la fecha ofrecida. También podés responder `no` para ensayar la liberación de la reserva provisoria.
3. Enviá `Quiero cancelar mi turno` o `Quiero hablar con una persona` para derivar la conversación. En Bandeja, elegí esa conversación, tomala y escribí una respuesta. La vas a ver en el simulador. Podés soltar la conversación desde Bandeja para volver al asistente o elegir otro contacto para probar un recorrido independiente.
4. Probá también con texto libre. Por ejemplo, `Tengo una urgencia` ensaya la derivación a recepción. Usá el contacto sin registrar para ver cómo responde el agente cuando no puede vincular al paciente.

Para enviar mensajes desde PowerShell, usá el mismo endpoint que la pantalla. Están disponibles los contactos `valentina`, `joaquin`, `camila` y `nuevo`. Consultá el estado del recibo después de cada mensaje antes de enviar el siguiente.

```powershell
$simulador = 'http://127.0.0.1:35181/api/demo/whatsapp'
$cabeceras = @{ 'X-Turnoflow-Demo' = '1' }
$mensaje = @{ contact = 'valentina'; text = 'Quiero un turno para una consulta' } | ConvertTo-Json
$envio = Invoke-RestMethod $simulador -Method Post -Headers $cabeceras -ContentType 'application/json' -Body $mensaje
Invoke-RestMethod "${simulador}?contact=valentina&receipt=$($envio.receipt)" -Headers $cabeceras
```

El `POST` devuelve `202` y un recibo. Repetí el `GET` mientras el estado sea `queued`, `processing` o `sending`. `sent` indica que la respuesta simulada ya está en `messages`. `handled` indica que se procesó el mensaje sin una respuesta automática, por ejemplo si recepción ya tomó la conversación. El endpoint está habilitado solo en la demo local y ambos proveedores son simulados.

## Incidente de agente o colas

1. En Operación, revisá el estado por sede, avisos persistidos e incidentes. Pausá el agente de la sede si recepción debe tomar las conversaciones.
2. Buscá el UUID de correlación en `webhook.process`, `agent.process` y `message.dispatch`. Usá ese UUID en el expediente del incidente.
3. Reintentá una entrada muerta desde Operación después de resolver su causa. Verificá que el conteo de colas baje y el aviso se resuelva.
4. Para reactivar, activá el agente en la sede y revisá las conversaciones asignadas a recepción. Para liberar una conversación activa, usá Bandeja.

## Recepción y guardia

En Configuración, abrí **Horario de recepción y guardia**. Activá el horario y agregá los tramos semanales de la sede. Los días sin tramos quedan fuera de horario. Para que el asistente mencione el teléfono de guardia, cargalo y marcá la verificación después de comprobar que corresponde a la sede. Editar el número en el formulario desmarca esa verificación. Las urgencias se derivan en cualquier franja y el asistente informa el próximo horario configurado cuando deja una consulta en la cola de recepción.

## Portal y solicitudes de turnos

- Para probar el portal en la demo, habilitalo en **Gestión**, pedí un código desde el enlace del portal y elegí ese contacto ficticio en el **Simulador de WhatsApp**. El código aparece tras el envío y se elimina al verificarlo o vencer. La bandeja del personal conserva solo la conversación asistencial o administrativa.
- El portal muestra y modifica turnos de la sede de la sesión. Si pausás el acceso en una sede, sus sesiones y códigos pendientes se revocan.
- En **Solicitudes del formulario**, verificá que el teléfono corresponde a quien hizo el pedido antes de aprobar. Una solicitud pendiente vence a las 24 horas o al comenzar el turno, lo que ocurra primero.

## Consentimiento y solicitudes de privacidad

- En **Pacientes → Contacto por WhatsApp**, la persona titular o administradora registra el medio y confirma que recibió autorización expresa. El historial guarda fuente, fecha y versión de diseño. Se requiere autorización para recordatorios, avisos de lista de espera y encuestas. El código de acceso al portal se solicita por separado y sigue sujeto a las reglas del canal.
- **Registrar baja** revoca la autorización. El worker vuelve a verificarla al despachar y omite avisos pendientes vinculados a una autorización revocada. Para autorizar avisos futuros, registrá una autorización expresa nueva. La demo permite ensayar este flujo con contactos ficticios.
- Para acceso o exportación, buscá al paciente, registrá la solicitud e iniciá la revisión. Verificá su identidad y descargá el archivo administrativo individual. Incluye contacto, turnos y autorizaciones. Una vez entregado por el medio que corresponda, cerrá la solicitud. Para rectificación, aplicá el cambio verificado antes de cerrar. Las de supresión quedan en revisión hasta contar con el procedimiento aprobado.

## Soporte temporal

Operación vincula una identidad de soporte previamente creada en Supabase mediante `npm run db:bootstrap-support`. Variables de la terminal: `DATABASE_URL`, `BOOTSTRAP_TENANT_ID`, `BOOTSTRAP_SUPABASE_USER_ID` y `BOOTSTRAP_STAFF_EMAIL`. En Equipo, la persona titular concede entre 5 y 60 minutos y puede revocar el acceso. La persona de soporte entra con TOTP y ve los contadores de colas.

## Simulacro de recuperación

Ejecutá `npm run test:restore` con PostgreSQL de Docker Compose. El script crea dos bases temporales y elimina únicamente las que creó. Verifica migraciones, cita, hold, bandeja, auditoría y restricciones de exclusión. En staging, registrá la hora del último cambio recuperado, del incidente y de disponibilidad verificada. Compará RPO y RTO con los objetivos de la especificación (24 h y 8 h).
