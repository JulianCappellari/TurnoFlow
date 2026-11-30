# Empaquetado de TurnoFlow

`Dockerfile` define las imágenes `api`, `worker`, `migrate` y `web`. Las tres primeras usan Node 24 y ejecutan TypeScript con tsx. El panel se compila en el build y NGINX lo sirve con un proxy al API. El contexto de Docker se limita a manifiestos y archivos de ejecución. Las imágenes de aplicación corren como usuarios sin privilegios.

## Configuración del Compose

| Variable | Uso |
| --- | --- |
| `DATABASE_URL` | PostgreSQL de trabajo para API y worker. El rol de ejecución necesita acceso de lectura a `schema_migrations`. |
| `MIGRATION_DATABASE_URL` | Credencial separada para el paso de migración. Debe apuntar a la misma base que el rol de ejecución. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | URL HTTPS y clave publicable del proyecto de identidad. |
| `WEB_ORIGIN` | Origen HTTPS exacto que usa el navegador. |
| `TURNOFLOW_WEB_PORT` | Puerto del panel en loopback. Usa 8080 por defecto. |
| `TURNOFLOW_PUBLIC_BOOKING_RATE_KEY` | Clave aleatoria de 32 bytes codificada en hexadecimal, igual en todas las réplicas de API. Protege los identificadores de origen de la cuota de solicitudes. |
| `TURNOFLOW_DELIVERY_PUBLIC_KEY`, `TURNOFLOW_DELIVERY_PRIVATE_KEY` | Par RSA de al menos 2048 bits en PEM codificado en base64. La API recibe la pública y el worker recibe la privada. Configurá ambas si usás el portal o los webhooks. |
| `TURNOFLOW_PORTAL_VERIFIER_KEY` | Otra clave aleatoria independiente de 32 bytes en hexadecimal, exclusiva de la API. Necesaria para habilitar el portal. |
| `WEBHOOK_DELIVERY`, `WEBHOOK_ALLOWED_HOSTS` | El despacho saliente viene apagado. Para el entorno autorizado, `http` requiere una lista de hostnames públicos exactos separados por comas y la clave privada. Aplicá también una política de red que deniegue destinos internos. |

Los valores de entorno llegan en tiempo de ejecución. Para comprobar la configuración con valores de ensayo y generar las imágenes:

```powershell
if (!(Test-Path .env.production.local)) { Copy-Item ops/.env.example .env.production.local }
# Editá .env.production.local con los valores del entorno autorizado.
npm run setup:check
docker compose --env-file .env.production.local -f docker-compose.prod.yml build
```

`npm run setup:check` valida las variables, el origen HTTPS, los roles separados y el YAML con `docker compose config --quiet`. Acepta otro archivo como argumento (`npm run setup:check -- ruta`). El chequeo no arranca servicios. Las variables ya definidas en la terminal tienen prioridad. Guardá las credenciales fuera de Git.

En producción, API, worker y migrador exigen `sslmode=verify-full` en la URL de PostgreSQL y rechazan la desactivación de la verificación TLS. Usá el hostname del certificado. Si PostgreSQL usa una CA privada, montala en cada contenedor y configurá su ruta con `sslrootcert` o la CA de confianza de Node.

## Actualización de credenciales

- Las migraciones 021 y 022 requieren actualizar API y worker como una misma versión. La 021 invalida sesiones y códigos del portal anteriores, reemplaza el texto de los códigos en el historial y desactiva destinos con claves de firma almacenadas en texto claro. Antes de volver a habilitar el despacho, registrá los destinos con claves nuevas, actualizá sus receptores y revisá el acceso a las copias anteriores.
- Provisioná las claves desde el gestor de secretos. Para un sandbox, se puede generar el par en archivos fuera del repositorio con `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out <privada.pem>` y `openssl pkey -in <privada.pem> -pubout -out <publica.pem>`. Codificá el contenido de cada PEM en base64 y pasalo al servicio indicado. Generá cada clave hexadecimal de forma independiente.
- Para rotar la clave de cifrado, instalá la privada nueva y conservá la privada anterior en `TURNOFLOW_DELIVERY_PREVIOUS_PRIVATE_KEY` del worker. Cambiá la pública en la API y rotá las claves de firma desde Integraciones. Coordiná el cambio de cada firma con el receptor. Retirá la privada anterior cuando hayan vencido los códigos pendientes y se hayan rotado los destinos activos.

## Arranque y diagnóstico

El Compose usa PostgreSQL externo. El servicio `migrate` aplica las migraciones y sale. La API y el worker esperan a que termine con éxito. El panel y el worker esperan a que la API esté lista. El migrador verifica los checksums de las migraciones aplicadas. Repetir el paso con la misma versión conserva el esquema.

- `/healthz` indica que el proceso HTTP responde.
- `/readyz` comprueba el acceso a PostgreSQL y que estén registradas las migraciones requeridas por la versión de la API. Responde 503 durante una caída y vuelve a 200 al recuperar la conexión. La identidad alojada se verifica por separado.
- Solo se publica el proxy del panel en `127.0.0.1`. La API confía en un salto de proxy y NGINX reemplaza `X-Forwarded-For`. Si se incorpora un terminador TLS externo, verificar la propagación de IP desde ese terminador antes de ajustar límites por cliente. Mantener el acceso a API en la red privada del Compose.
- El worker usa los simuladores de WhatsApp y del modelo. La configuración de producción exige HTTPS para la identidad y el origen del panel.

La habilitación de staging o producción exige definir región, TLS, roles PostgreSQL, copias de seguridad y tratamiento de datos. La prueba local usa valores ficticios de identidad y PostgreSQL aislado. [Modelo de amenazas](THREAT_MODEL.md) · [Orden de arranque en Compose](https://docs.docker.com/compose/how-tos/startup-order/)

## Aceptación en un sandbox autorizado

1. Configurá una base vacía con un rol de migración y otro de ejecución que apunten a la misma base. Completá el proyecto Supabase de prueba, el origen HTTPS y el puerto local del proxy. Corré `npm run setup:check`.
2. En el entorno que autorices, levantá el paquete y verificá que la migración termine y que `/readyz` responda 200 a través del proxy. Comprobá los permisos del rol de ejecución con un turno ficticio y una exportación individual.
3. Aprovisioná la primera persona titular según la [guía de acceso del personal](STAFF_ACCESS.md). Probá ingreso con TOTP, invitación y revocación en ese proyecto. Ensayá una restauración de la copia y registrá los resultados antes de habilitar un piloto.
4. Para pacientes reales quedan pendientes la revisión de D-03, D-04, D-10 y D-13, la autorización y validación de los proveedores, y las pruebas del canal y el modelo reales. El Compose funciona con proveedores simulados. Los adaptadores reales y las plantillas aprobadas requieren desarrollo y validación antes de conectarlos.
