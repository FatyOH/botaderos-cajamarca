# Hoja de ruta: de herramienta de priorización a apoyo para la decisión

La web sirve como **filtro para priorizar dónde verificar primero**, no para confirmar botaderos.
Este documento dice qué ya está preparado en la v5 y qué falta para cada mejora.

| Idea | Estado en v5 | Qué falta |
|---|---|---|
| Mostrar la fecha de las imágenes | ✅ Hecho (`meta.json → datos`, panel de resultado) | — |
| Verificar con imagen de alta resolución antes de ir a campo | ✅ Enlaces a Google Maps (satélite) y Street View en cada resultado | — |
| Exportar puntos y ficha de verificación | ✅ Botón «Descargar puntos analizados (CSV)». Incluye `verificado_en_campo` y `observaciones_campo`, vacías para llenar tras la visita | — |
| Retroalimentación de campo (reentrenar con lo verificado) | 🟡 Estructura lista: el CSV exportado tiene las columnas; el script 12 acepta más filas | Definir quién verifica y cómo se consolida; volver a correr 11 y 12 con los puntos nuevos |
| Actualización periódica (mensual o trimestral) | 🟡 Los scripts 13 y 14 se corren de nuevo cambiando `START`/`END` en el script 13 y `PERIODO` en el 14 | Automatizar (GitHub Actions + cuenta de servicio de Earth Engine); no hecho |
| Detección de cambios (antes/ahora) | 🔴 No implementado | Guardar una segunda capa en `data/tiles_prev/` y su fecha en `meta.json`; agregar la diferencia de NDVI/BSI como variable o alerta |
| Puntaje de prioridad con agua y vías | 🔴 No implementado. Hoy `Geo.prioridad` combina solo probabilidad y exposición a viviendas | Acordar con el docente los pesos; el cambio es en un solo lugar (`assets/js/geo.js`) |
| Más resolución (10 m) | 🔴 A 25 m el peso es ~260 MB; a 10 m serían ~1,6 GB | Otro alojamiento (p. ej. Cloudflare R2) o empaquetar los mosaicos en un solo archivo con lectura por rangos |
| Más variables (textura, vecindad) | 🔴 No implementado. En las pruebas, la desviación estándar de la celda ayudó a 110 m pero no a 25 m | Probar textura (GLCM) en Earth Engine y comparar con la validación espacial del script 12 |

## Cómo está organizada la grilla
- **Mosaicos de índices** (`data/tiles/`): grilla de 0.000225° (≈25 m), 128 × 128 celdas por mosaico.
- **Edificaciones, agua y vías** (`data/edif/`, `data/agua/`, `data/vias/`): siguen en su grilla original, anotada en `meta.json → vec`. Por eso cambiar la resolución de los índices no obliga a regenerarlos.
