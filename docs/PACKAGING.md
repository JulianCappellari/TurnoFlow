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

Los valores de entorno llegan en tiempo de ejecución. Para comprobar la configuración con valores de ensayo y generar las imágenes:

```powershell
docker compose -f docker-compose.prod.yml config --quiet
docker compose -f docker-compose.prod.yml build
```

## Arranque y diagnóstico

El Compose usa PostgreSQL externo. El servicio `migrate` aplica las migraciones y sale. La API y el worker esperan a que termine con éxito. El panel y el worker esperan a que la API esté lista. El migrador verifica los checksums de las migraciones aplicadas. Repetir el paso con la misma versión conserva el esquema.

- `/healthz` indica que el proceso HTTP responde.
- `/readyz` comprueba el acceso a PostgreSQL y que estén registradas las migraciones requeridas por la versión de la API. Responde 503 durante una caída y vuelve a 200 al recuperar la conexión. La identidad alojada se verifica por separado.
- Solo se publica el proxy del panel en `127.0.0.1`. La API confía en un salto de proxy y NGINX reemplaza `X-Forwarded-For`. Si se incorpora un terminador TLS externo, verificar la propagación de IP desde ese terminador antes de ajustar límites por cliente. Mantener el acceso a API en la red privada del Compose.
- El worker usa los simuladores de WhatsApp y del modelo. La configuración de producción exige HTTPS para la identidad y el origen del panel.

La habilitación de staging o producción exige definir región, TLS, roles PostgreSQL, copias de seguridad y tratamiento de datos. La prueba local usa valores ficticios de identidad y PostgreSQL aislado. [Modelo de amenazas](THREAT_MODEL.md) · [Orden de arranque en Compose](https://docs.docker.com/compose/how-tos/startup-order/)
