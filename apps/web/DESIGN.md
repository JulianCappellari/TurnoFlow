---
name: TurnoFlow
description: Panel de agenda y recepción para clínicas odontológicas.
colors:
  background: "#f3f4f1"
  surface: "#ffffff"
  surface-2: "#eceee9"
  ink: "#17262a"
  muted: "#55666a"
  line: "#d8dcd5"
  accent: "#0b6b66"
  accent-hover: "#095a56"
  accent-ink: "#ffffff"
  accent-soft: "#d6eeeb"
  focus: "#1a56db"
  sidebar: "#0e2c2b"
  sidebar-ink: "#d4e4e1"
  danger: "#a3261d"
  warn: "#8a5a00"
  info: "#1f4fae"
  dark-background: "#0f1617"
  dark-surface: "#172122"
  dark-ink: "#e6eeed"
  dark-accent: "#4cc3b9"
  dark-focus: "#8ab4ff"
typography:
  headline:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.012em"
  body:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    lineHeight: 1.5
  label:
    fontFamily: "Geist Variable, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
rounded:
  sm: "7px"
  md: "10px"
  lg: "16px"
spacing:
  control-gap: "8px"
  gutter: "16px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.sm}"
    height: "40px"
    padding: "0 14px"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    height: "40px"
    padding: "7px 11px"
---

# TurnoFlow

## Overview

El panel está diseñado para tareas operativas frecuentes. La agenda deja visibles los horarios y estados de cada turno. La bandeja prioriza conversaciones que esperan atención humana. Las pantallas administrativas usan formularios agrupados por tarea.

## Colors

El verde azulado corresponde a la acción principal y las selecciones. Los neutros identifican fondo, superficie y divisores. Peligro, aviso e información usan colores semánticos y rótulos. Los dos temas comparten los nombres de las variables CSS.

## Typography

Geist Variable se sirve localmente. Los horarios y contadores usan numerales tabulares. Los encabezados y rótulos cortos conservan diferencias de tamaño y peso para que cada pantalla se pueda escanear.

## Layout

A 900 px o menos la navegación pasa a la parte inferior y la bandeja muestra la lista o el hilo según la selección. En escritorio, lista e hilo aparecen lado a lado. Los formularios pasan a una columna cuando el contenido necesita el ancho.

## Elevation & Depth

El fondo y los divisores separan áreas persistentes. Las sombras cortas distinguen controles y las más amplias se reservan para diálogos y avisos superpuestos.

## Shapes

Los controles comparten radios pequeños y los paneles usan el radio intermedio. Las cápsulas muestran filtros o estados breves. Los turnos conservan color y texto de estado.

## Components

- La navegación nombra cada sección y señala la selección con `aria-current`.
- Los diálogos usan `dialog` nativo con título accesible, cierre por Escape y un control de cierre.
- Los campos vinculan su rótulo con la entrada y mantienen un indicador de foco visible.
- Los avisos de error y confirmación usan regiones anunciadas por tecnologías de asistencia.

## Do's and Don'ts

Usá los tokens de [styles.css](src/styles.css) y los componentes de [ui.tsx](src/ui.tsx). Revisá el estado poblado y la interacción con teclado en ambos temas, además de la vista móvil. Usá texto visible junto al color para estados que cambian la operación.
