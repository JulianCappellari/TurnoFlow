# Plan de pruebas P0

| Comando | Evidencia |
| --- | --- |
| `npm test` | Agenda, API A/B, autenticación, privacidad, webhook, agente, costos y contratos |
| `npm test -- packages/ai-policy/test/eval.test.ts` | 200 conversaciones sintéticas, incluidas urgencias, derivación, salidas inventadas, reserva y redacción de datos personales |
| `npm run test:e2e` | Chromium con MFA simulado, Equipo, panel administrativo y agenda, baja y descarga, recepción móvil, axe y teclado en escritorio y móvil |
| `npm test -- packages/ai-policy/test/provider-http.test.ts` | Servidor HTTP ficticio en loopback. Respuesta inválida, rechazo permanente, timeout, reintento con la misma clave y recuperación del circuito |
| `npm run test:stress` | 10.000 intentos concurrentes en 100 horarios, sin solapamientos |
| `npm run test:load` | Disponibilidad HTTP y webhook firmado, 120 muestras por ruta, concurrencia 12 |
| `npm run test:restore` | Restauración desde dump PostgreSQL en una base separada y verificaciones de integridad |

La carga usa PostgreSQL local con 4 tenants, 1 profesional y 1 cita por tenant, y una semana de disponibilidad. En dos ejecuciones, el p95 estuvo entre 22 y 24,3 ms para disponibilidad y entre 7,9 y 8,3 ms para el webhook, con límites de 500 y 1.000 ms. El webhook mide aceptación durable. Las suites de integración comprueban el procesamiento posterior.

La restauración local completó dump, restore y comprobaciones en 403 ms en la corrida final con fixtures. El RPO y el RTO deben medirse en staging con una copia representativa y el procedimiento de recuperación de infraestructura. El escaneo axe cubre los estados del recorrido.

En Equipo se verifica el acceso por teclado a la creación de invitaciones. En el detalle de turno se verifica el foco inicial, el orden de tabulación, el cierre por Escape y el retorno del foco después de salir de la confirmación. Axe cubre ambas vistas en tema claro y oscuro a 375 y 1280 px. La comprobación con un lector de pantalla real queda pendiente. [Pruebas de accesibilidad en Playwright](https://playwright.dev/docs/accessibility-testing)

El transporte de prueba de proveedores valida los contratos internos con servidores ficticios. El servidor de mensajería del ensayo deduplica por clave. Los adaptadores reales tendrán que comprobar idempotencia, formato y semántica de errores de cada proveedor antes de decidir qué operaciones pueden reintentarse.

El snapshot OpenAPI refleja rutas con todas las opciones habilitadas. Para un cambio intencional, actualizalo con `npm test -- apps/api/test/admin.test.ts -u` y revisá el diff.
