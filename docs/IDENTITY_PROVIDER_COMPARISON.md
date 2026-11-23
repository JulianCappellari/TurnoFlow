# WP1: comparación de proveedores de identidad

Actualizado: 2026-11-23. El usuario eligió **Supabase Auth con TOTP** después de esta comparación. El acceso al proyecto alojado queda por verificar. La implementación actual se documenta en [acceso del personal](STAFF_ACCESS.md).

Para el P0 de TurnoFlow recomiendo evaluar primero **Supabase Auth con MFA TOTP**. Es una recomendación de implementación basada en el esquema actual y las prestaciones consultadas; no es una decisión aprobada ni una autorización para crear cuentas, contratar o conectar servicios.

## Qué necesita este proyecto

- Identidades del personal; los pacientes no necesitan cuentas de acceso al panel.
- MFA obligatorio para `owner` y `admin_clinic`, comprobado por el backend.
- Invitaciones de un solo uso, con vencimiento, rol y tenant fijados por el servidor.
- Revocación efectiva en la siguiente solicitud; no alcanza con esperar al vencimiento del JWT.
- Mantener `users.external_auth_id`, `memberships`, roles y aislamiento en PostgreSQL de TurnoFlow.
- Sesión de aplicación con cookies HttpOnly/Secure y protección CSRF, como requiere WP1.
- Adaptador `AuthProvider` e implementación falsa para tests sin red.

## Opciones

| Opción | Prestaciones verificadas | Trabajo que queda en TurnoFlow | Costo publicado / condicionantes |
|---|---|---|---|
| Supabase Auth | MFA TOTP disponible en todos los proyectos; el segundo factor eleva la sesión a `aal2`. | Formularios de acceso/MFA, invitaciones locales, membresías, permisos y revocación propios. Se propone usar solo identidad y conservar la base de negocio actual. | Free para desarrollo; Pro desde USD 25/mes. Free pausa proyectos tras una semana sin actividad. MFA por teléfono tiene otra tarifa. [Precios](https://supabase.com/pricing), [TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp). |
| Clerk | Componentes de acceso listos, Organizations, invitaciones y contexto de organización. MFA requiere plan pago en producción. | Integración rápida de interfaz; conservar autorización/membresías locales y definir cómo sincronizar Organizations si se usan. | Pro muestra USD 20/mes con facturación anual. B2B básico incluye hasta 20 miembros por organización; roles personalizados y miembros ilimitados requieren complemento Enhanced (USD 100/mes o 85 con facturación anual). No hace falta trasladar nuestros roles al proveedor. [Precios](https://clerk.com/pricing), [Organizations](https://clerk.com/docs/guides/organizations/overview), [MFA](https://clerk.com/docs/guides/configure/auth-strategies/sign-up-sign-in-options). |
| Auth0 | Organizations orientado a B2B, roles por organización, acceso alojado y opciones MFA según plan. | Adaptador de identidad y flujo de acceso; conservar autorización local. Revisar límites de organizaciones antes de modelar cada clínica en el proveedor. | La página distingue B2C/B2B, usuarios activos y niveles MFA. Hay que cotizar la combinación concreta; no trasladar automáticamente el precio B2C a TurnoFlow. [Precios](https://auth0.com/pricing), [Organizations](https://auth0.com/docs/manage-users/organizations/organizations-overview). |

Los precios son referencias de lista consultadas en esta fecha, no un presupuesto total: faltan impuestos, eventuales excedentes, correo transaccional y entornos adicionales.

## Recomendación y alternativas

**Supabase Auth** encaja con el modelo actual: la aplicación ya tiene sus propias membresías y permisos y no necesita SSO empresarial en P0. TOTP permite desarrollar y verificar MFA sin cargos de SMS. Usarlo como identidad no requiere mover las tablas de agenda, mensajes o pacientes a su proyecto.

El cliente habitual de Supabase administra tokens desde JavaScript. Para cumplir las cookies HttpOnly de WP1, propondría que Fastify medie el acceso y la renovación, y que React use la sesión de TurnoFlow. Esa adaptación requiere trabajo propio; no alcanza con copiar el ejemplo de acceso de una SPA. La documentación explica las limitaciones de soporte HttpOnly del cliente: [sesiones](https://supabase.com/docs/guides/auth/sessions).

**Clerk** sería mi alternativa si se prioriza reducir el trabajo de las pantallas de acceso. Sus componentes y Organizations pueden ahorrar desarrollo; hay que evaluar ese ahorro frente al plan requerido por MFA y los posibles complementos B2B.

**Auth0** merece una evaluación más profunda si aparece un requisito concreto de SSO de clientes corporativos. Su flexibilidad es útil, pero el plan y los límites deben confirmarse para la cantidad esperada de clínicas.

Implementar contraseñas y recuperación de cuentas propias agrega una responsabilidad operativa que no recomiendo para esta etapa.

## Controles independientes del proveedor

La firma y los claims del proveedor prueban identidad y autenticación. El backend sigue resolviendo la membresía activa y el rol desde su base. El tenant seleccionado debe pertenecer a esa identidad; nunca se acepta un tenant arbitrario enviado por el cliente.

La revocación necesita consultar estado de usuario/membresía en cada solicitud y vincular la sesión de la aplicación a la versión (`session_epoch`) emitida originalmente. Agregar una columna sin esa vinculación no invalida sesiones existentes. Supabase también documenta que algunas comprobaciones de sesión no se aplican hasta la renovación del token: [sesiones](https://supabase.com/docs/guides/auth/sessions).

La región y condiciones de tratamiento siguen pendientes de D-13 y revisión correspondiente antes de usar datos reales. No se eligió proveedor ni se conectó ningún servicio. Próximo paso: elección del usuario; después, diseño de WP1 y tests de invitación, MFA, revocación, CSRF y aislamiento antes de conectar el adaptador real.
