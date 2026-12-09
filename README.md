# IA para la detección de riesgo de botaderos informales · Cajamarca  (v5)

Dashboard estático (HTML + Leaflet + Random Forest en JavaScript) publicado con GitHub Pages.

## Novedades
- v2: Soploncito (asistente de coordenadas) y exposición a viviendas (≤20 / ≤100 / ≤200 m).
- v3: guía de interpretación de índices, botaderos registrados por OEFA en el mapa, y entorno cercano
  (agua y vías a ≤ 500 m, solo informativo: no entra al cálculo del riesgo).

- v4: tres temas de color (Petal por defecto, Piscina, Noche; botones en el encabezado o `?tema=piscina`),
  mascota Soploncito (diseño original, 3 estados de ánimo), 4 opciones de logo en `assets/img/`
  (para usar uno propio: `assets/img/logo-equipo.png`), anillos de distancia neutros y leyenda por secciones,
  y corrección de "nan" en códigos OEFA (volver a correr `scripts/09_exportar_botaderos_oefa.py`).
- Anillos (20/100/200 m) = distancia a viviendas; la celda analizada (~110x110 m) y el pin llevan el color del resultado del modelo.

- v5: **celda de ≈25 m** (antes ≈110 m) con el modelo reentrenado a esa escala; fecha de las imágenes en el panel;
  enlaces de verificación (Google Maps y Street View); exportación de los puntos analizados a CSV con ficha de campo;
  `docs/HOJA_DE_RUTA.md` con lo que queda preparado para el futuro.
  Las edificaciones, el agua y las vías conservan su grilla anterior (`meta.json → vec`).

## Estructura
```
index.html · assets/css · assets/js (geo.js, app.js) · assets/img
data/model_rf.json            modelo exportado
data/meta.json                lo genera el script 07 (los demás scripts le agregan sus capas)
data/tiles/*.bin              índices espectrales (07)
data/edif/*.bin               edificaciones (08)
data/agua/*.bin, data/vias/*.bin   líneas de agua y vías (10)
data/botaderos_oefa.geojson   botaderos OEFA en lat/lon (09)
scripts/                      exportar_modelo_json · 07 · 01b (GEE) · 08 · 09 · 10
```

## Orden para generar los datos (IMPORTANTE: el 07 va primero, porque crea meta.json desde cero)
1. `python scripts/07_exportar_tiles_web.py`
2. `python scripts/01b_gee_edificaciones_cajamarca.py` → bajar CSV de Drive → `python scripts/08_exportar_edificaciones_web.py "ruta\EDIF_Cajamarca_*.csv"`
3. `python scripts/09_exportar_botaderos_oefa.py "ruta\lista_oefa.xlsx"`
4. `python scripts/10_exportar_agua_vias_web.py agua "ruta\hidrografia.shp"`
   `python scripts/10_exportar_agua_vias_web.py vias "ruta\vias.shp" --query "fclass != 'footway'"`
5. Probar local: `python -m http.server 8000` → http://localhost:8000

Cada capa es opcional: si falta, esa tarjeta simplemente no aparece.

## Criterios y límites
- Exposición a viviendas: 20 / 100 / 200 m es un criterio propuesto por el equipo, no una norma (las guías del MINAM para
  infraestructura formal piden ≥ 1 km a poblaciones). Verificar con OEFA / MINAM / DIRESA / municipalidad.
- Agua y vías: informativo; dependen de la completitud de la cartografía de origen.
- Los botaderos OEFA se usaron para entrenar el modelo: cerca de ellos el resultado no es validación independiente.
- Verifica que la lista OEFA sea de acceso público antes de subirla a un repositorio público.


## Pasar los datos a 25 m (todo desde el navegador, sin instalar nada)
1. `scripts/11` (Earth Engine) y `scripts/12` (Colab): extraen los valores de entrenamiento y comparan escalas (ya hechos).
2. `scripts/13_exportar_web25m_gee.js` (Earth Engine): exporta a tu Drive los datos de 25 m, ya cuantizados.
3. `scripts/14_publicar_web25m_colab.py` (Colab): corta los mosaicos, actualiza `meta.json` y el modelo, y hace `git push`.
La carpeta `data/` no viene en el zip del código: la genera el paso 3 (o se conserva la que ya está en GitHub).
