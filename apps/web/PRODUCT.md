# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

El personal de recepción de clínicas odontológicas argentinas coordina turnos y toma conversaciones. Las personas titulares y administradoras configuran la clínica, supervisan la operación y controlan los accesos. El personal profesional consulta su agenda. Soporte consulta contadores operativos con acceso temporal.

## Product Purpose

Dar a recepción una agenda y una bandeja administrativa para resolver consultas sobre turnos, disponibilidad y datos institucionales de la clínica. El sistema conserva un historial de acciones y permite derivar una conversación a una persona.

## Operating Context

El panel integra Agenda, Bandeja, Pacientes, Equipo, Configuración y Operación. Recepción trabaja desde escritorio y móvil. La clínica define la zona horaria de sus turnos. El perfil determina la agenda, las secciones y las acciones disponibles.

## Capabilities and Constraints

- El backend controla la disponibilidad y evita superponer reservas activas. La asistencia y la cancelación desde el panel quedan auditadas.
- Recepción tiene prioridad al tomar una conversación. Las urgencias y pedidos de atención humana se derivan.
- El asistente responde dentro del alcance administrativo. Precios, cobertura y otras políticas sin una fuente aprobada pasan a recepción.
- El alcance verificado del P0 es sintético. La identidad alojada, las integraciones externas y la habilitación con pacientes reales siguen sujetas a las decisiones de la guía.

## Brand Commitments

Nombre TurnoFlow. Interfaz en español rioplatense, con voseo. La aplicación usa los términos «turno», «sede», «práctica», «recepción» y «asistente».

## Evidence on Hand

- [Especificación de producto propuesta](../../docs/product/ESPECIFICACION_INTEGRAL_2026.md)
- [Guía del proyecto](../../docs/CODEX_GUIDE.md)
- [Plan de pruebas y alcance verificado](../../docs/testing/TEST_PLAN.md)

## Accessibility & Inclusion

Objetivo WCAG 2.2 AA de RNF-012. Los controles deben tener nombres accesibles, foco visible y uso por teclado. Los cambios de estado necesitan texto además del color. La interfaz respeta la preferencia de movimiento reducido.
