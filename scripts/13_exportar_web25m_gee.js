// =============================================================================
// 13_exportar_web25m_gee.js
// Pegar COMPLETO en https://code.earthengine.google.com  y presionar "Run".
// Genera los datos de la web a ~25 m (celdas de 0.000225°) YA LISTOS: promedio de los
// píxeles de 10 m de cada celda, cuantizado a 0-254 (255 = sin dato) con los mismos
// rangos que usa la web. Se exporta a tu Google Drive (carpeta GEE_web25m), en PARTES
// horizontales para que no falle por memoria. Pesa unos cientos de MB en Drive: NO
// hace falta bajarlo; el script 14 (Colab) lo lee directo desde Drive.
//
// Orden de ejecución:  11 -> 12 (ya hechos)  ->  13 (este)  ->  14 (Colab)
// =============================================================================
var RES = 0.000225;          // grados por celda (≈ 25 m)
var TILE = 128;              // píxeles por mosaico de la web
var PARTES = 4;              // en cuántas tareas se divide la exportación
var START = '2025-01-01', END = '2026-10-01';   // MISMA ventana que los scripts 01 y 11
var MAX_CLOUD = 20;
var CARPETA = 'GEE_web25m', PREFIJO = 'web25m';
var CRS_UTM = 'EPSG:32717';

var roi = ee.FeatureCollection('FAO/GAUL/2025/level1')
  .filter(ee.Filter.and(ee.Filter.eq('GAUL0_NAME', 'Peru'), ee.Filter.eq('GAUL1_NAME', 'Cajamarca')))
  .geometry();

// ---- Sentinel-2 (idéntico a 01 y 11) ----------------------------------------
var S2_BANDS = ['B2','B3','B4','B5','B6','B7','B8','B8A','B11','B12'];
function maskScl(img) {
  var bad = [0, 1, 3, 8, 9, 10, 11];
  var clear = img.select('SCL').remap(bad, [0,0,0,0,0,0,0], 1).eq(1);
  return img.select(S2_BANDS).updateMask(clear).multiply(0.0001).copyProperties(img, ['system:time_start']);
}
function addIdx(img) {
  var ndvi = img.normalizedDifference(['B8','B4']).rename('NDVI');
  var ndbi = img.normalizedDifference(['B11','B8']).rename('NDBI');
  var bsi = img.expression('((SWIR1 + RED) - (NIR + BLUE)) / ((SWIR1 + RED) + (NIR + BLUE))',
    {SWIR1: img.select('B11'), RED: img.select('B4'), NIR: img.select('B8'), BLUE: img.select('B2')}).rename('BSI');
  var savi = img.expression('((NIR - RED) / (NIR + RED + L)) * (1 + L)',
    {NIR: img.select('B8'), RED: img.select('B4'), L: 0.5}).rename('SAVI');
  return img.addBands([ndvi, ndbi, bsi, savi]);
}
var s2 = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED').filterBounds(roi).filterDate(START, END)
  .filter(ee.Filter.lt('CLOUDY_PIXEL_PERCENTAGE', MAX_CLOUD));
var s2Dry = s2.filter(ee.Filter.calendarRange(5, 9, 'month')).map(maskScl).map(addIdx);
var s2Jul = s2Dry.filter(ee.Filter.calendarRange(7, 7, 'month'));
var s2Comp = s2Jul.median().unmask(s2Dry.median());

// ---- LST Landsat 8/9 (idéntico a 01 y 11) -----------------------------------
function prepLst(img) {
  var qa = img.select('QA_PIXEL');
  var clear = qa.bitwiseAnd(1 << 1).eq(0).and(qa.bitwiseAnd(1 << 2).eq(0))
                .and(qa.bitwiseAnd(1 << 3).eq(0)).and(qa.bitwiseAnd(1 << 4).eq(0));
  var st = img.select('ST_B10');
  return st.multiply(0.00341802).add(149.0).subtract(273.15).rename('LST')
           .updateMask(clear.and(st.gt(0))).copyProperties(img, ['system:time_start']);
}
var landsat = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2').merge(ee.ImageCollection('LANDSAT/LC09/C02/T1_L2'))
  .filterBounds(roi).filterDate(START, END).filter(ee.Filter.calendarRange(5, 9, 'month'))
  .filter(ee.Filter.lt('CLOUD_COVER', MAX_CLOUD)).map(prepLst);
var lst = landsat.filter(ee.Filter.calendarRange(7, 7, 'month')).median().unmask(landsat.median())
  .setDefaultProjection(CRS_UTM, null, 30).resample('bilinear').rename('LST');

var stack = s2Comp.select(['NDVI', 'NDBI', 'BSI', 'SAVI']).addBands(lst).toFloat().clip(roi);

// ---- Grilla alineada a los mosaicos de la web ---------------------------------
var PASO = RES * TILE;
var bb = ee.List(roi.bounds().coordinates().get(0)).getInfo();         // [[O,S],[E,S],[E,N],[O,N],[O,S]]
var W = bb[0][0], S = bb[0][1], E = bb[2][0], N = bb[2][1];
var lon0 = Math.floor(W / PASO) * PASO, lat0 = Math.ceil(N / PASO) * PASO;
var ncols = Math.ceil((E - lon0) / PASO), nrows = Math.ceil((lat0 - S) / PASO);
print('Grilla de mosaicos:', nrows + ' filas x ' + ncols + ' columnas | lon0=' + lon0 + ' lat0=' + lat0);

// ---- Promedio por celda de ~25 m y cuantización a 0..254 ---------------------
var celda = stack.reproject({crs: CRS_UTM, scale: 10})
  .reduceResolution({reducer: ee.Reducer.mean(), maxPixels: 1024})
  .reproject({crs: 'EPSG:4326', crsTransform: [RES, 0, lon0, 0, -RES, lat0]});   // celdas de ~25 m alineadas a la web

var RANGOS = {NDVI: [-1, 1], NDBI: [-1, 1], BSI: [-1, 1], SAVI: [-1, 1.5], LST: [-10, 60]};   // = script 07
var bandasQ = Object.keys(RANGOS).map(function (b) {
  var lo = RANGOS[b][0], hi = RANGOS[b][1];
  return celda.select(b).subtract(lo).divide(hi - lo).multiply(254).clamp(0, 254).round()
              .unmask(255).rename(b);                                  // 255 = sin dato
});
var web = ee.Image.cat(bandasQ).toUint8();

var filasPorParte = Math.ceil(nrows / PARTES);
for (var i = 0; i < PARTES; i++) {
  var r0 = i * filasPorParte, r1 = Math.min(nrows, r0 + filasPorParte);
  if (r0 >= r1) continue;
  var top = lat0 - r0 * PASO, bottom = lat0 - r1 * PASO;
  Export.image.toDrive({
    image: web, description: PREFIJO + '_parte' + (i + 1), folder: CARPETA,
    fileNamePrefix: PREFIJO + '_parte' + (i + 1),
    region: ee.Geometry.Rectangle([lon0, bottom, lon0 + ncols * PASO, top], 'EPSG:4326', false),
    crs: 'EPSG:4326', crsTransform: [RES, 0, lon0, 0, -RES, lat0],   // origen común: todas las partes encajan
    maxPixels: 1e13, fileFormat: 'GeoTIFF', fileDimensions: 4096,
    formatOptions: {noData: 255}
  });
}
Map.centerObject(roi, 7);
Map.addLayer(web.select('NDVI'), {min: 0, max: 254}, 'NDVI cuantizado (vista previa)');
print('Ahora ve a la pestaña "Tasks" y presiona RUN en CADA tarea ' + PREFIJO + '_parteN (son ' + PARTES + ').');
