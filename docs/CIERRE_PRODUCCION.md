# Cierre: pasos para salir a producción

Esta lista reúne lo que falta para atender pacientes reales. El código está listo y probado con datos sintéticos (465 pruebas, 10.000 reservas concurrentes, 6 escenarios de navegador con accesibilidad). Lo que sigue requiere **tus cuentas, tus credenciales o una decisión legal**, y no se puede completar desde el repositorio.

Orden sugerido: 1) revisión legal en paralelo con 2) a 4), después 5) y 6), y recién al final 7).

## 1. Revisión legal (Argentina)

> Esto es una lista de temas para llevarle a un abogado o abogada con experiencia en protección de datos y salud. No es asesoramiento legal.

Llevá también [DATA_PROCESSING.md](DATA_PROCESSING.md) y las decisiones D-03, D-04, D-10, D-13 y D-14 de la [guía](CODEX_GUIDE.md).

**Protección de datos (Ley 25.326 y normativa de la AAIP)**
- [ ] Roles: la clínica como responsable y TurnoFlow como encargado del tratamiento (D-03). Contrato de encargo de tratamiento entre TurnoFlow y cada clínica.
- [ ] Si turnos de una clínica odontológica cuentan como **datos de salud** (sensibles). Define el nivel de consentimiento y de seguridad exigible.
- [ ] Inscripción de las bases de datos ante la AAIP: quién inscribe qué (clínica y TurnoFlow).
- [ ] Medidas de seguridad exigidas por la AAIP frente a lo implementado (aislamiento por clínica, auditoría encadenada, cifrado de credenciales, TLS verificado).
- [ ] **Transferencia internacional:** Supabase, el hosting, Meta (WhatsApp) y el proveedor del modelo de IA pueden estar fuera del país (D-13). Requiere base legal y cláusulas contractuales.
- [ ] Plazos de conservación y borrado del chat (30 días propuestos), de los payloads técnicos (7 días) y de la agenda (D-10). El borrado automático está **apagado** hasta esta validación.
- [ ] Procedimiento de acceso, rectificación y supresión: el panel ya registra las solicitudes y prepara el archivo individual.
- [ ] Procedimiento y plazos ante incidentes de seguridad, y quién avisa a quién (D-14).

**Pacientes y canales**
- [ ] Texto del consentimiento para avisos que inicia la clínica: recordatorios, ofertas de la lista de espera, encuestas y código del portal (D-04). El sistema ya registra finalidad, versión, fuente y fecha.
- [ ] Pacientes menores de edad: quién da el consentimiento y quién usa el portal.
- [ ] Política de privacidad y términos para el portal del paciente y el formulario "Pedí tu turno".
- [ ] **Cancelación desde el portal** sin pasar por recepción, tras verificar el teléfono con un código (relacionado con D-06). Hoy el portal viene apagado por defecto.
- [ ] Transparencia sobre el asistente con IA: aviso de que es automático, y que no da indicaciones de salud.
- [ ] Campañas o recordatorios de controles periódicos (no implementados): consentimiento específico y Registro Nacional "No Llame" (Ley 26.951), si aplica.
- [ ] Historia clínica (Ley 26.529): confirmar que TurnoFlow no la reemplaza. Las notas del panel son solo administrativas y la pantalla lo advierte.

**Comercial**
- [ ] Términos de servicio del SaaS, acuerdo de nivel de servicio y defensa del consumidor (Ley 24.240) si se vende a profesionales individuales.
- [ ] Facturación del servicio (no implementada).

## 2. Supabase (identidad del personal con TOTP)

Los pasos detallados están en [STAFF_ACCESS.md](STAFF_ACCESS.md). En resumen:
- [ ] Crear el proyecto, idealmente en una región que acepte la revisión legal (punto 1).
- [ ] Activar correo y contraseña, confirmación de correo y **TOTP**.
- [ ] Copiar `SUPABASE_URL` y la clave **publicable** (`sb_publishable_…`). Nunca uses la clave `service_role` ni la secreta en TurnoFlow.
- [ ] Dar de alta la primera persona titular con `npm run db:bootstrap-owner` (variables en STAFF_ACCESS.md).

## 3. Base de datos PostgreSQL 16

- [ ] Elegir el proveedor (puede ser el mismo Supabase o un PostgreSQL administrado en Argentina, según D-13).
- [ ] Crear dos roles sobre la misma base: uno de migración (`MIGRATION_DATABASE_URL`) y otro de ejecución (`DATABASE_URL`), con `sslmode=verify-full`.
- [ ] Verificar que la extensión `btree_gist` esté disponible: la usa la restricción que impide los turnos superpuestos.
- [ ] Respaldos automáticos y una prueba de restauración (`npm run test:restore` sirve de guía).

## 4. Claves propias de TurnoFlow

Generalas en una máquina segura y guardalas solo en el gestor de secretos del hosting, nunca en Git.

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- [ ] `TURNOFLOW_PUBLIC_BOOKING_RATE_KEY`: una clave como la de arriba (solo para la API).
- [ ] `TURNOFLOW_PORTAL_VERIFIER_KEY`: **otra** clave distinta (solo para la API). Hace falta para activar el portal.
- [ ] `TURNOFLOW_DELIVERY_PUBLIC_KEY` y `TURNOFLOW_DELIVERY_PRIVATE_KEY`: un par RSA de 3072 bits, cada clave PEM codificada en base64. La pública va a la API; la privada, solo al worker.

```powershell
node -e "const c=require('crypto');const k=c.generateKeyPairSync('rsa',{modulusLength:3072});console.log('PUBLIC='+Buffer.from(k.publicKey.export({type:'spki',format:'pem'})).toString('base64'));console.log('PRIVATE='+Buffer.from(k.privateKey.export({type:'pkcs8',format:'pem'})).toString('base64'))"
```

Al rotar el par, la privada anterior va a `TURNOFLOW_DELIVERY_PREVIOUS_PRIVATE_KEY` hasta que no queden mensajes pendientes.

## 5. Configuración y verificación previa

- [ ] Copiar `ops/.env.example` a `.env.production.local` (Git lo ignora) y completar los valores.
- [ ] Ejecutar `npm run setup:check`: valida las variables, el origen HTTPS y los roles sin arrancar nada.
- [ ] Dominio con HTTPS para el panel (`WEB_ORIGIN`). El panel, la API y el portal comparten ese origen.
- [ ] Desplegar con `docker-compose.prod.yml` (ver [PACKAGING.md](PACKAGING.md)) y comprobar `/readyz`.

## 6. GitHub y CI

- [ ] Revisar que los tres workflows (`ci`, `security` y `stress`) pasen en GitHub para la rama publicada.
- [ ] Proteger `main`: que exija la CI en verde y una revisión antes de fusionar.
- [ ] Fusionar la rama cuando la CI esté en verde.

## 7. Proveedores reales (solo después de 1 a 6)

- [ ] **WhatsApp:** cuenta de WhatsApp Business con Meta o un proveedor oficial (BSP), número verificado y **plantillas aprobadas** para recordatorios, ofertas, encuestas y el código del portal. Fuera de la ventana de 24 horas, WhatsApp solo acepta plantillas. El adaptador real todavía no está implementado: hoy el sistema usa `WhatsAppSender` simulado (D-05).
- [ ] **Modelo de lenguaje:** elegir proveedor, firmar su contrato de tratamiento y conectar el adaptador detrás de `LlmGateway`. Hoy funciona con un modelo simulado basado en reglas.
- [ ] **Webhooks salientes:** `WEBHOOK_DELIVERY=http` y la lista exacta de hosts permitidos en `WEBHOOK_ALLOWED_HOSTS`, más una política de red que bloquee destinos internos.
- [ ] Piloto con una sola clínica, monitoreo de la pestaña Operación y del presupuesto mensual antes de ampliar.

## Fuera de alcance por ahora

Pagos y seña, obras sociales, Google Calendar, audios de WhatsApp, Instagram y Messenger, campañas, facturación y planes del SaaS. Cada uno requiere cuentas externas o decisiones de negocio.
