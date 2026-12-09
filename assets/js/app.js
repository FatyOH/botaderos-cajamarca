/* Detección de riesgo de botaderos informales · Cajamarca  (v5)
   Todo corre en el navegador: mosaicos binarios + Random Forest en JSON + distancia a edificaciones. */
(() => {
  "use strict";

  // ---------------- Configuración (ajustable) ----------------
  const UMBRAL_ALTO = 0.50;   // = umbral por defecto de predict() con que se evaluó el modelo
  const UMBRAL_MEDIO = 0.30;
  const LST_IMPUTADA = 27.0;  // °C, solo si falta LST en el píxel
  const ZOOM_ANALISIS = 17;
  const ZOOM_NATIVO_MAX = 17;   // último nivel con imágenes Esri en casi todo Cajamarca; más cerca se amplía (evita «Map data not yet available»)
  const ZOOM_MAX = 19;
  const MARGEN_VECINOS = 0.004;                         // ° (≈440 m): mosaicos vecinos a revisar
  const RADIOS = [200, 100, 20];  // anillos de distancia a viviendas (m); su color NO depende del riesgo
  const RUTA = { modelo: "data/model_rf.json", meta: "data/meta.json", tiles: "data/tiles/", edif: "data/edif/", oefa: "data/botaderos_oefa.geojson", agua: "data/agua/", vias: "data/vias/",
    lim: { dep: "data/limites/departamentos.geojson", prov: "data/limites/provincias.geojson", dist: "data/limites/distritos.geojson" } };
  const RADIO_ENTORNO = 500;      // m: búsqueda de agua y vías
  const OEFA_COINCIDE_M = 100;    // m: se considera "el mismo" botadero registrado
  const RANGO_BARRA = { NDVI: [0, 1], NDBI: [-0.5, 0.5], SAVI: [0, 1], BSI: [-0.5, 0.5], LST: [10, 45] };
  const EJEMPLO = [-7.1517, -78.5128];

  // ---------------- Estado ----------------
  let modelo = null, meta = null, bbox = Geo.BBOX_DEFECTO;
  const cacheTiles = new Map(), cacheEdif = new Map();
  let marcador = null, celda = null, capaExpo = null, oefaLista = [], ultimo = null;
  const cacheLineas = new Map();
  const historial = [];          // puntos analizados en esta sesión (para exportar a CSV)
  const esc = (t) => String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const $ = (id) => document.getElementById(id);
  const celdaM = () => Math.round(meta.res * 111320);          // tamaño de celda en metros (≈25)
  const grillaVec = () => meta.vec || meta;                     // edificaciones, agua y vías pueden tener su propia grilla
  const f2 = (n) => n.toFixed(2).replace("-", "−");

  // ---------------- Temas de color ----------------
  const TEMAS = ["petal", "piscina", "noche"];
  const cv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function aplicarTema(t) {
    if (!TEMAS.includes(t)) t = "petal";
    document.documentElement.dataset.tema = t;
    document.querySelectorAll(".tema").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tema === t)));
    try { localStorage.setItem("tema", t); } catch (e) {}
    if (ultimo) dibujar(...ultimo);      // recolorea marcador, celda y capas del mapa
  }
  document.querySelectorAll(".tema").forEach((b) => b.addEventListener("click", () => aplicarTema(b.dataset.tema)));
  document.querySelectorAll(".tema").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tema === document.documentElement.dataset.tema)));

  // Si subes assets/img/logo-equipo.png, reemplaza al logo dibujado
  const logoImg = new Image();
  logoImg.alt = "Logo del equipo";
  logoImg.onload = () => { const slot = $("logo-slot"); slot.innerHTML = ""; slot.appendChild(logoImg); };
  logoImg.src = "assets/img/logo-equipo.png";

  // ---------------- Soploncito ----------------
  const bot = {
    abrir(titulo, html, acciones = [], aviso = false) {
      $("bot-titulo").textContent = titulo;
      $("bot-texto").innerHTML = html;
      $("bot-bubble").classList.toggle("aviso", aviso);
      const box = $("bot-acciones"); box.innerHTML = "";
      acciones.forEach((a) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = a.label; if (a.sec) b.className = "sec";
        b.addEventListener("click", () => { bot.cerrar(); a.fn && a.fn(); });
        box.appendChild(b);
      });
      bot.mood(aviso ? "duda" : "feliz");
      $("bot").classList.add("hablando");
      $("bot-bubble").hidden = false;
    },
    cerrar() { $("bot-bubble").hidden = true; $("bot").classList.remove("hablando"); },
    mood(m) { $("bot").dataset.mood = m; },
    rango() {
      return `Latitud: <b>${f2(bbox.latMax)}</b> a <b>${f2(bbox.latMin)}</b><br>Longitud: <b>${f2(bbox.lonMax)}</b> a <b>${f2(bbox.lonMin)}</b>`;
    },
    bienvenida() {
      if (document.documentElement.dataset.modo === "vecino") {
        bot.abrir("¡Hola! Soy Soploncito",
          "Toca el mapa en el lugar que te preocupa, o usa el botón <b>«Usar mi ubicación»</b>. Te diré si ese lugar se parece a un botadero. Recuerda que solo cubro el departamento de Cajamarca.",
          [{ label: "Entendido", sec: true }]);
        return;
      }
      bot.abrir("¡Hola! Soy Soploncito",
        `Esta herramienta <b>solo analiza el departamento de Cajamarca</b>. Usa coordenadas en grados decimales (WGS84) dentro de este rango:<br><br>${bot.rango()}<br><br>
         Como Perú está al sur y al oeste, <b>ambos valores llevan signo negativo</b>. Ejemplo: <code>${EJEMPLO[0]}, ${EJEMPLO[1]}</code><br><br><i>Si algo no cuadra con tus coordenadas, soplaré el silbato.</i>`,
        [{ label: "Usar ejemplo", fn: () => poner(EJEMPLO[0], EJEMPLO[1], true) }, { label: "Entendido", sec: true }]);
    },
  };
  $("bot-btn").addEventListener("click", () => ($("bot-bubble").hidden ? bot.bienvenida() : bot.cerrar()));
  $("bot-cerrar").addEventListener("click", bot.cerrar);

  function poner(lat, lon, analizarYa) {
    $("lat").value = lat; $("lon").value = lon;
    if (analizarYa) $("form").requestSubmit();
  }

  /** Muestra el mensaje adecuado del robot según el tipo de error de coordenadas. */
  function avisoCoordenadas(v, lat, lon) {
    const fix = v.fix;
    const corregir = fix ? [{ label: `Corregir y analizar (${fix[0]}, ${fix[1]})`, fn: () => poner(fix[0], fix[1], true) }, { label: "Cerrar", sec: true }] : [{ label: "Entendido", sec: true }];
    if (v.motivo === "formato")
      bot.abrir("Revisa los números 🧐", `No entendí esas coordenadas. Escribe solo números en formato decimal, por ejemplo <code>${EJEMPLO[0]}</code> y <code>${EJEMPLO[1]}</code> (no uses grados° ′ ″).`, corregir, true);
    else if (v.motivo === "signo")
      bot.abrir("¿Falta el signo negativo?", `En Cajamarca la latitud y la longitud son <b>negativas</b> (sur y oeste). ¿Quisiste decir <code>${fix[0]}, ${fix[1]}</code>?`, corregir, true);
    else if (v.motivo === "invertidas")
      bot.abrir("¿Latitud y longitud intercambiadas?", `Parece que pusiste la longitud en el campo de latitud. La <b>latitud</b> va primero (≈ −4.5 a −8.0). ¿Quisiste decir <code>${fix[0]}, ${fix[1]}</code>?`, corregir, true);
    else
      bot.abrir("Fuera de Cajamarca 📍", `Ese punto está fuera del rango del departamento de Cajamarca. Esta herramienta solo funciona aquí:<br><br>${bot.rango()}<br><br>Pruébalo con <code>${EJEMPLO[0]}, ${EJEMPLO[1]}</code> o haz clic sobre el mapa dentro de Cajamarca.`,
        [{ label: "Usar ejemplo", fn: () => poner(EJEMPLO[0], EJEMPLO[1], true) }, { label: "Cerrar", sec: true }], true);
  }

  // ---------------- Mapa ----------------
  const mapa = L.map("mapa", { zoomControl: true, minZoom: 6, maxZoom: ZOOM_MAX }).setView([-6.5, -78.6], 8);
  const satelite = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: ZOOM_MAX, maxNativeZoom: ZOOM_NATIVO_MAX, attribution: "Imágenes © Esri, Maxar, Earthstar Geographics" }).addTo(mapa);
  const etiquetas = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: ZOOM_MAX, maxNativeZoom: 17, opacity: 0.9 });
  const ctrlCapas = L.control.layers({ "Satélite": satelite }, { "Nombres de lugares": etiquetas }, { collapsed: true }).addTo(mapa);
  L.control.scale({ imperial: false }).addTo(mapa);

  // ---------------- Carga inicial ----------------
  const listo = Promise.all([
    fetch(RUTA.modelo, { cache: "no-cache" }).then((r) => r.json()),   // siempre revalida: evita mezclar datos viejos y nuevos tras una actualización
    fetch(RUTA.meta, { cache: "no-cache" }).then((r) => r.json()),
  ]).then(([m, mt]) => {
    modelo = m; meta = mt;
    if (mt.bbox) { const [w, s, e, n] = mt.bbox; bbox = { latMin: s, latMax: n, lonMin: w, lonMax: e }; }
    if (mt.edif && mt.edif.ok) $("card-expo").hidden = false;
    const hayAgua = !!(mt.agua && mt.agua.ok), hayVias = !!(mt.vias && mt.vias.ok);
    $("ent-agua").hidden = !hayAgua; $("ent-vias").hidden = !hayVias;
    $("card-entorno").hidden = !(hayAgua || hayVias);
    document.querySelectorAll(".celda-m").forEach((e) => (e.textContent = celdaM()));
    pintarDatos(mt);
    cargarOefa();
    cargarLimites();
  }).catch(() => mostrarError("No se pudo cargar el modelo o los datos. Revisa la carpeta data/."));

  // ---------------- Random Forest en JS ----------------
  function predecir(x) {
    let s = 0;
    for (const a of modelo.trees) {
      let n = 0;
      while (a.f[n] !== -1) n = x[a.f[n]] <= a.t[n] ? a.l[n] : a.r[n];
      s += a.p[n];
    }
    return s / modelo.n_trees;
  }

  // ---------------- Lectura de mosaicos ----------------
  const traer = (cache, url, tipo) => {
    if (cache.has(url)) return cache.get(url);
    const p = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new tipo(b) : null)).catch(() => null);
    cache.set(url, p);
    return p;
  };

  async function leerPixel(lat, lon) {
    const T = meta.tile, paso = meta.res * T;
    const dx = lon - meta.lon0, dy = meta.lat0 - lat;
    if (dx < 0 || dy < 0) return null;
    const col = Math.floor(dx / paso), fila = Math.floor(dy / paso);
    if (col >= meta.ncols || fila >= meta.nrows) return null;
    const tile = await traer(cacheTiles, `${RUTA.tiles}${fila}_${col}.bin?v=${(meta.datos && meta.datos.generado) || 0}`, Uint8Array);
    if (!tile) { console.warn(`Sin mosaico ${fila}_${col} (grilla ${meta.res}, ${meta.nrows}x${meta.ncols})`); return null; }
    const px = Math.min(T - 1, Math.floor((dx - col * paso) / meta.res));
    const py = Math.min(T - 1, Math.floor((dy - fila * paso) / meta.res));
    const out = {};
    meta.bandas.forEach((b, i) => {
      const q = tile[i * T * T + py * T + px];
      if (q === meta.nodata) { out[b] = null; return; }
      const [lo, hi] = meta.rangos[b];
      out[b] = lo + (q / 254) * (hi - lo);
    });
    const w = meta.lon0 + col * paso + px * meta.res, n = meta.lat0 - fila * paso - py * meta.res;
    out._bounds = [[n - meta.res, w], [n, w + meta.res]];
    return out;
  }

  /** Distancia a la edificación más cercana (revisa el mosaico del punto y los vecinos si está cerca del borde). */
  async function leerExposicion(lat, lon) {
    const g = grillaVec(), T = g.tile, paso = g.res * T, M = MARGEN_VECINOS;
    const dx = lon - g.lon0, dy = g.lat0 - lat;
    const pedidos = [];
    for (let f = Math.floor((dy - M) / paso); f <= Math.floor((dy + M) / paso); f++)
      for (let c = Math.floor((dx - M) / paso); c <= Math.floor((dx + M) / paso); c++) {
        if (f < 0 || c < 0 || f >= g.nrows || c >= g.ncols) continue;
        pedidos.push(traer(cacheEdif, `${RUTA.edif}${f}_${c}.bin`, Uint16Array)
          .then((arr) => arr && { arr, x0: g.lon0 + c * paso, y0: g.lat0 - f * paso, paso }));
      }
    const tiles = (await Promise.all(pedidos)).filter(Boolean);
    return tiles.length ? Geo.distanciaMasCercana(lat, lon, tiles) : { dist: Infinity, punto: null };
  }

  // ---------------- Interfaz ----------------
  function setVeredicto(clase, icono, titulo, texto, prob) {
    $("veredicto").className = "veredicto " + clase;
    $("veredicto").querySelector(".icono").textContent = icono;
    $("veredicto").querySelector(".v-titulo").textContent = titulo;
    $("veredicto").querySelector(".v-texto").textContent = texto;
    $("v-prob").innerHTML = prob || "";
  }
  function resetExpo() {
    $("expo").className = "expo neutro"; $("expo-dist").textContent = "—";
    $("expo-nivel").textContent = "Esperando análisis"; $("expo-det").textContent = "Distancia a la edificación más cercana.";
    $("prioridad").hidden = true;
  }
  function mostrarError(msg) { ultimoRes = null; $("card-avisar").hidden = true; $("vec-casas").hidden = true; if (modoActual() === "vecino" && /Este píxel|dentro del rect/.test(msg)) msg = "No tenemos información de este punto. Prueba con otro lugar cercano dentro de Cajamarca."; setVeredicto("error", "!", "SIN RESULTADO", msg, ""); resetBarras(); resetExpo(); resetEntorno(); $("oefa-cerca").hidden = true; $("verificar").hidden = true; $("ubicacion").hidden = true; }
  function resetBarras() {
    document.querySelectorAll(".ind").forEach((e) => {
      e.querySelector(".val").textContent = "—"; e.querySelector(".barra i").style.width = "0"; e.querySelector(".ind-txt").textContent = "—";
    });
    $("nota-datos").textContent = "";
  }
  function pintarBarras(v) {
    document.querySelectorAll(".ind").forEach((e) => {
      const k = e.dataset.k, val = v[k];
      const [lo, hi] = RANGO_BARRA[k];
      e.querySelector(".val").textContent = k === "LST" ? val.toFixed(1) + " °C" : val.toFixed(3);
      e.querySelector(".ind-txt").textContent = Geo.interpretar(k, val);
      e.querySelector(".barra i").style.width = Math.max(3, Math.min(100, ((val - lo) / (hi - lo)) * 100)) + "%";
    });
  }
  const colorClase = (c) => cv("--m-" + c);

  function dibujar(lat, lon, bounds, clase, expo, ent) {
    ultimo = [lat, lon, bounds, clase, expo, ent];
    const COL = colorClase(clase);
    [marcador, celda, capaExpo].forEach((l) => l && mapa.removeLayer(l));
    const icono = L.divIcon({ className: "", html: `<div class="pin" style="background:${COL}"></div>`, iconSize: [0, 0] });
    marcador = L.marker([lat, lon], { icon: icono }).addTo(mapa);
    celda = L.rectangle(bounds, { color: COL, weight: 2.5, fillColor: COL, fillOpacity: 0.2 }).addTo(mapa);
    capaExpo = L.layerGroup().addTo(mapa);
    dibujarEntorno(lat, lon, ent);
    if (expo) {
      RADIOS.forEach((r) => {
        const aro = L.circle([lat, lon], { radius: r, color: cv("--anillo"), weight: 1.6, dashArray: "6 6", fill: false, interactive: false }).addTo(capaExpo);
        const norte = L.latLng(lat + r / 110574, lon);   // etiqueta con la distancia, arriba del anillo
        L.marker(norte, { interactive: false, icon: L.divIcon({ className: "", html: `<span class="etq-anillo leaflet-tooltip">${r} m</span>`, iconSize: [0, 0], iconAnchor: [14, 8] }) }).addTo(capaExpo);
      });
      if (expo.punto && expo.dist <= 400) {
        L.polyline([[lat, lon], expo.punto], { color: "#fff", weight: 1.5, dashArray: "2 4", interactive: false }).addTo(capaExpo);
        L.circleMarker(expo.punto, { radius: 5, color: "#fff", weight: 2, fillColor: cv("--edif"), fillOpacity: 1 }).addTo(capaExpo)
          .bindTooltip("Edificación más cercana", { direction: "top" });
      }
    }
  }

  // ---- División política (departamentos, provincias y distritos) ----
  // Líneas no interactivas (no bloquean el clic para analizar); los nombres aparecen según el zoom para no saturar.
  const NIVELES = {
    dep:  { nombre: "Departamentos", estilo: { color: "#ffffff", weight: 2.4, opacity: 0.95, fill: false }, lineasDesde: 6,  etqDesde: 6,  etqHasta: 9,  clase: "etq-dep" },
    prov: { nombre: "Provincias",    estilo: { color: "#ffe08a", weight: 1.7, opacity: 0.9,  fill: false }, lineasDesde: 8,  etqDesde: 8,  etqHasta: 10, clase: "etq-prov" },
    dist: { nombre: "Distritos",     estilo: { color: "#bfe6ff", weight: 1.1, opacity: 0.85, fill: false, dashArray: "4 3" }, lineasDesde: 10, etqDesde: 11, etqHasta: 99, clase: "etq-dist" },
  };
  const limites = {};          // nivel -> { grupo, lineas, etq, marcas }
  let distritos = [];          // para ubicar un punto: [{ n, p, bbox, anillos }]
  const refrescarLimites = () => {
    const z = mapa.getZoom(), b = mapa.getBounds().pad(0.1);
    Object.entries(limites).forEach(([k, L_]) => {
      const N = NIVELES[k];
      const verLineas = z >= N.lineasDesde, verEtq = z >= N.etqDesde && z <= N.etqHasta;
      L_.grupo[verLineas ? "addLayer" : "removeLayer"](L_.lineas);
      L_.etq.clearLayers();
      if (verEtq) L_.marcas.forEach((m) => b.contains(m.getLatLng()) && L_.etq.addLayer(m));
      L_.grupo[verEtq ? "addLayer" : "removeLayer"](L_.etq);
    });
  };
  function cargarLimites() {
    Object.entries(RUTA.lim).forEach(([k, url]) => {
      fetch(url).then((r) => (r.ok ? r.json() : null)).then((gj) => {
        if (!gj) return;
        const N = NIVELES[k];
        const lineas = L.geoJSON(gj, { style: () => N.estilo, interactive: false });
        const marcas = gj.features.map((f) => L.marker([f.properties.y, f.properties.x], { interactive: false, keyboard: false,
          icon: L.divIcon({ className: "", html: `<span class="etq-lim ${N.clase}">${esc(f.properties.n)}</span>`, iconSize: [0, 0] }) }));
        const grupo = L.layerGroup().addTo(mapa);
        limites[k] = { grupo, lineas, etq: L.layerGroup(), marcas };
        ctrlCapas.addOverlay(grupo, "Límites: " + N.nombre.toLowerCase());
        if (k === "dist") distritos = gj.features.map((f) => {
          const polis = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
          let w = 180, s_ = 90, e = -180, n_ = -90;
          polis.forEach((po) => po[0].forEach(([x, y]) => { w = Math.min(w, x); e = Math.max(e, x); s_ = Math.min(s_, y); n_ = Math.max(n_, y); }));
          return { n: f.properties.n, p: f.properties.p, bbox: [w, s_, e, n_], polis };
        });
        refrescarLimites();
      }).catch(() => {});
    });
    mapa.on("zoomend moveend", refrescarLimites);
    mapa.attributionControl.addAttribution("Límites vecinos: geoBoundaries (CC BY 4.0)");
  }
  const dentroAnillo = (x, y, anillo) => {
    let dentro = false;
    for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
      const [xi, yi] = anillo[i], [xj, yj] = anillo[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
    return dentro;
  };
  /** Distrito y provincia del punto (aproximado: los límites están simplificados, ≈ ±65 m). */
  function ubicar(lat, lon) {
    for (const d of distritos) {
      if (lon < d.bbox[0] || lon > d.bbox[2] || lat < d.bbox[1] || lat > d.bbox[3]) continue;
      for (const po of d.polis) if (dentroAnillo(lon, lat, po[0]) && !po.slice(1).some((h) => dentroAnillo(lon, lat, h))) return { distrito: d.n, provincia: d.p };
    }
    return null;
  }
  function pintarUbicacion(u) {
    const box = $("ubicacion");
    box.hidden = !u;
    if (u) box.innerHTML = `📍 Distrito <b>${esc(u.distrito)}</b> · Provincia <b>${esc(u.provincia)}</b> · Cajamarca <small>(aprox.)</small>`;
  }

  // ---- Botaderos registrados por OEFA ----
  function cargarOefa() {
    fetch(RUTA.oefa).then((r) => (r.ok ? r.json() : null)).then((gj) => {
      if (!gj || !gj.features) return;
      oefaLista = gj.features.map((f) => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], props: f.properties || {} }));
      const capa = L.geoJSON(gj, {
        pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 5.5, color: "#fff", weight: 1.5, fillColor: cv("--oefa"), fillOpacity: 0.95, bubblingMouseEvents: false }),
        onEachFeature: (f, l) => {
          const p = f.properties || {};
          l.bindPopup(`<b>Botadero registrado (OEFA)</b><br>Código: ${esc(p.cod && p.cod !== "nan" ? p.cod : "sin código")}` +
            (p.dist ? `<br>Distrito: ${esc(p.dist)}` : "") + (p.prov ? `<br>Provincia: ${esc(p.prov)}` : "") +
            (p.area_ha != null ? `<br>Área: ${esc(p.area_ha)} ha` : ""));
        },
      }).addTo(mapa);
      ctrlCapas.addOverlay(capa, "Botaderos registrados (OEFA)");
    }).catch(() => {});
  }
  function avisoOefa(lat, lon, clase) {
    const box = $("oefa-cerca");
    if (!oefaLista.length) { box.hidden = true; return null; }
    const { dist, item } = Geo.masCercano(lat, lon, oefaLista);
    const cod = (item.props.cod && item.props.cod !== "nan") ? item.props.cod : "sin código";
    const nom = esc(cod) + (item.props.dist ? ` (${esc(item.props.dist)})` : "");
    box.hidden = false;
    box.innerHTML = dist <= OEFA_COINCIDE_M
      ? `📌 Coincide con un botadero <b>registrado por OEFA</b>: ${nom}, a ${Math.round(dist)} m. Estos puntos se usaron para entrenar el modelo, así que aquí el resultado no es una validación independiente.` +
        (clase && clase !== "alto" ? `<br>⚠️ <b>El modelo no lo reconoce</b> (falso negativo): el modelo detecta cerca de la mitad de los botaderos registrados (recall ≈ 0,48 con corte de 0,5), así que se le escapan varios. Suele pasar con botaderos pequeños, clausurados, cubiertos de vegetación o mezclados en la celda de ≈${celdaM()} m. Prevalece el registro OEFA.` : "")
      : `📌 Botadero OEFA más cercano: <b>${nom}</b>, a ${dist >= 1000 ? (dist / 1000).toFixed(1) + " km" : Math.round(dist) + " m"}.`;
    return dist;
  }

  // ---- Datos, verificación y exportación (base para mejoras futuras) ----
  function pintarDatos(mt) {
    const d = mt.datos || {}, partes = [];
    if (d.periodo) partes.push("Imágenes: " + d.periodo);
    partes.push("celda ≈" + celdaM() + " m");
    if (d.generado) partes.push("procesado " + d.generado);
    $("fecha-datos").textContent = "🛰️ " + partes.join(" · ");
  }
  function pintarVerificar(lat, lon) {
    const ll = lat.toFixed(6) + "," + lon.toFixed(6), box = $("verificar");
    box.hidden = false;
    box.innerHTML = `🔎 Verifica antes de ir a campo: ` +
      `<a href="https://www.google.com/maps/@?api=1&map_action=map&center=${ll}&zoom=19&basemap=satellite" target="_blank" rel="noopener">Google Maps (satélite)</a> · ` +
      `<a href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${ll}" target="_blank" rel="noopener">Street View</a> · ` +
      `<a href="https://earth.google.com/web/@${ll},3000a,6000d,35y,0h,0t,0r" target="_blank" rel="noopener" title="Abre Google Earth sobre el punto; acércate con la rueda del ratón">Google Earth</a>`;
  }
  const COLS_CSV = ["fecha_consulta", "lat", "lon", "distrito", "provincia", "probabilidad", "clase", "NDVI", "NDBI", "BSI", "SAVI", "LST",
    "dist_vivienda_m", "dist_agua_m", "dist_via_m", "prioridad", "dist_botadero_oefa_m", "celda_m", "periodo_imagenes",
    "verificado_en_campo", "observaciones_campo"];   // las dos últimas se llenan a mano tras la visita
  function registrar(r) {
    historial.push(r);
    const b = $("btn-csv"); b.hidden = false;
    b.textContent = `⬇️ Descargar puntos analizados (${historial.length}) · CSV`;
  }
  function descargarCsv() {
    const celda = (v) => { if (v == null || (typeof v === "number" && !isFinite(v))) return ""; const t = String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const filas = [COLS_CSV.join(",")].concat(historial.map((r) => COLS_CSV.map((c) => celda(r[c])).join(",")));
    const blob = new Blob(["\ufeff" + filas.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "puntos_analizados_botaderos.csv";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $("btn-csv").addEventListener("click", descargarCsv);

  // ---- Entorno: agua y vías (informativo) ----
  async function leerLineas(tipo, lat, lon) {
    const g = grillaVec(), paso = g.res * g.tile, dx = lon - g.lon0, dy = g.lat0 - lat;
    const col = Math.floor(dx / paso), fila = Math.floor(dy / paso);
    if (col < 0 || fila < 0 || col >= g.ncols || fila >= g.nrows) return { dist: Infinity, punto: null };
    const arr = await traer(cacheLineas, `${RUTA[tipo]}${fila}_${col}.bin`, Uint16Array);
    if (!arr) return { dist: Infinity, punto: null };
    return Geo.distanciaSegmentos(lat, lon, { arr, x0: g.lon0 + col * paso, y0: g.lat0 - fila * paso, paso });
  }
  function resetEntorno() {
    ["agua", "vias"].forEach((k) => { const e = $("ent-" + k + "-v"); e.textContent = "—"; e.className = "ent-v"; });
  }
  function pintarEntorno(ent) {
    [["agua", "No se detecta recurso hídrico a ≤ 500 m", (d) => `Hay un recurso hídrico a ${Math.round(d)} m`],
     ["vias", "No se detecta vía a ≤ 500 m", (d) => `Hay una vía a ${Math.round(d)} m`]].forEach(([k, no, si]) => {
      const r = ent[k], e = $("ent-" + k + "-v");
      if (!r) return;
      const cerca = r.dist <= RADIO_ENTORNO;
      e.textContent = cerca ? si(r.dist) : no; e.className = "ent-v " + (cerca ? "si" : "no");
    });
  }
  function dibujarEntorno(lat, lon, ent) {
    if (!ent) return;
    [["agua", cv("--agua"), "Recurso hídrico más cercano"], ["vias", cv("--via"), "Vía más cercana"]].forEach(([k, color, tip]) => {
      const r = ent[k];
      if (!r || !r.punto || r.dist > RADIO_ENTORNO) return;
      L.polyline([[lat, lon], r.punto], { color, weight: 2, dashArray: "6 4", interactive: false }).addTo(capaExpo);
      L.circleMarker(r.punto, { radius: 5, color: "#0b1b33", weight: 1.5, fillColor: color, fillOpacity: 1 }).addTo(capaExpo).bindTooltip(tip, { direction: "top" });
    });
  }

  // ---- Guía de índices ----
  function pintarGuia() {
    $("guia").innerHTML = Geo.GUIA.map((g) => `<div class="guia-item"><h3>${g.nombre} <small>· ${g.rango}</small></h3><p>${g.desc}</p>
      <table>${g.rangos.map((r) => `<tr><td>${r.lim}</td><td>${r.txt}</td></tr>`).join("")}</table>${g.nota ? `<p class="gnota">${g.nota}</p>` : ""}</div>`).join("") +
      `<p class="guia-fuente">Rangos genéricos de EOS Data Analytics, Cropler y Farmonaut, pensados sobre todo para cultivos; en los Andes los valores pueden variar. Son una guía de lectura, no un diagnóstico.</p>`;
  }

  function pintarExposicion(expo, pNivel) {
    const u = Geo.nivelExposicion(expo.dist);
    $("expo").className = "expo " + u.clase;
    if (!isFinite(expo.dist)) {
      $("expo-dist").textContent = "> 14 km"; $("expo-nivel").textContent = u.etiqueta;
      $("expo-det").textContent = "No hay edificaciones detectadas en el área cercana.";
    } else {
      $("expo-dist").textContent = (expo.dist >= 1000 ? (expo.dist / 1000).toFixed(2) + " km" : Math.round(expo.dist) + " m");
      $("expo-nivel").textContent = u.nivel ? "EXPOSICIÓN " + u.etiqueta : u.etiqueta;
      $("expo-det").textContent = u.nivel
        ? "Edificación detectada a esa distancia (≈ ± 10 m)."
        : "Ninguna edificación a ≤ 200 m. Esto no garantiza cumplir la distancia de 1 km que piden las guías del MINAM para infraestructura formal.";
    }
    const pr = Geo.prioridad(pNivel, u.nivel);
    $("prioridad").hidden = false; $("prioridad").className = "prioridad " + pr.clase; $("prio-txt").textContent = pr.txt;
  }


  // ---------------- Modo vecino / técnico ----------------
  const TXT_VECINO = {
    alto:  ["Se parece mucho a un botadero", "Esta zona se parece mucho a lugares donde ya se encontraron botaderos. No es una confirmación: si ves basura acumulada, puedes avisar."],
    medio: ["Se parece en parte", "Esta zona se parece en parte a lugares con botaderos. Conviene mirarla con atención."],
    bajo:  ["No se parece a un botadero", "Desde el satélite, esta zona no se parece a un botadero. Pero el satélite no lo ve todo: si ves basura acumulada, avísalo igual."],
  };
  const modoActual = () => (document.documentElement.dataset.modo === "vecino" ? "vecino" : "tecnico");
  let ultimoRes = null;   // { clase, tec: [titulo, texto, prob] }
  function textoModo() {
    if (!ultimoRes) return;
    const vt = $("veredicto");
    const [t, x, pr] = modoActual() === "vecino" ? [...TXT_VECINO[ultimoRes.clase], ""] : ultimoRes.tec;
    vt.querySelector(".v-titulo").textContent = t; vt.querySelector(".v-texto").textContent = x; $("v-prob").innerHTML = pr;
  }
  function aplicarModo(m, guardar) {
    if (m !== "vecino" && m !== "tecnico") m = "tecnico";
    document.documentElement.dataset.modo = m;
    if (m === "tecnico") document.documentElement.classList.remove("ver-det");
    $("modo-txt").textContent = m === "vecino" ? "Vecino" : "Técnico";
    if (guardar) { try { localStorage.setItem("modo", m); } catch (e) {} }
    $("modo-modal").hidden = true;
    textoModo();
  }
  const modoGuardado = document.documentElement.dataset.modo;
  if (modoGuardado) aplicarModo(modoGuardado, false);
  else { $("modo-txt").textContent = "—"; $("modo-modal").hidden = false; }
  document.querySelectorAll(".mm-op").forEach((b) => b.addEventListener("click", () => aplicarModo(b.dataset.modo, true)));
  $("modo-sw").addEventListener("click", () => aplicarModo(modoActual() === "vecino" ? "tecnico" : "vecino", true));
  $("btn-detalle").addEventListener("click", () => {
    const on = document.documentElement.classList.toggle("ver-det");
    $("btn-detalle").textContent = on ? "🔬 Ocultar el detalle técnico" : "🔬 Ver el detalle técnico";
  });
  $("btn-ubic").addEventListener("click", () => {
    if (!navigator.geolocation) { mostrarError("Tu navegador no permite usar la ubicación. Toca el mapa en el lugar que quieres revisar."); return; }
    $("btn-ubic").disabled = true; $("btn-ubic").textContent = "Buscando tu ubicación…";
    navigator.geolocation.getCurrentPosition(async (pos) => {
      $("btn-ubic").disabled = false; $("btn-ubic").textContent = "📍 Usar mi ubicación";
      const lat = pos.coords.latitude, lon = pos.coords.longitude;
      $("lat").value = lat.toFixed(5); $("lon").value = lon.toFixed(5);
      await listo;
      const v = Geo.validar(lat, lon, bbox);
      if (!v.ok) { mostrarError("Tu ubicación está fuera de Cajamarca, que es la zona que cubre esta herramienta. Toca el mapa para revisar otro lugar."); return; }
      analizar(lat, lon);
    }, () => {
      $("btn-ubic").disabled = false; $("btn-ubic").textContent = "📍 Usar mi ubicación";
      mostrarError("No pudimos obtener tu ubicación (revisa el permiso del navegador). Toca el mapa en el lugar que quieres revisar.");
    }, { enableHighAccuracy: true, timeout: 15000 });
  });
  $("btn-copiar").addEventListener("click", async () => {
    const txt = `${$("lat").value}, ${$("lon").value}`;
    try { await navigator.clipboard.writeText(txt); $("av-copiado").textContent = "Copiado: " + txt + ". Pégalo cuando te pidan la ubicación."; }
    catch (e) { $("av-copiado").textContent = "Copia estas coordenadas: " + txt; }
  });

  async function analizar(lat, lon) {
    $("btn").disabled = true; $("btn").textContent = "Analizando…";
    setVeredicto("neutro", "…", "ANALIZANDO", "Leyendo índices espectrales de la zona", "");
    resetExpo(); resetEntorno(); $("oefa-cerca").hidden = true; $("verificar").hidden = true; $("ubicacion").hidden = true; $("vec-casas").hidden = true; ultimoRes = null;
    try {
      await listo;
      if (!modelo) return;
      mapa.flyTo([lat, lon], ZOOM_ANALISIS, { duration: 1.6 });
      const v = await leerPixel(lat, lon);
      if (!v) {
        mostrarError("El punto está dentro del rectángulo de Cajamarca pero fuera de sus límites, o sin cobertura de datos.");
        bot.abrir("No tengo datos ahí 🤔", `Ese punto no tiene datos. Puede estar en un departamento vecino (Amazonas, Lambayeque, La Libertad, Piura) o en el límite del área. Intenta con un punto más al interior de Cajamarca.`, [{ label: "Usar ejemplo", fn: () => poner(EJEMPLO[0], EJEMPLO[1], true) }, { label: "Cerrar", sec: true }], true);
        return;
      }
      if (["NDVI", "NDBI", "BSI", "SAVI"].some((k) => v[k] === null)) {
        mostrarError("Este píxel no tiene dato válido (probable nubosidad persistente). Prueba con un punto cercano.");
        return;
      }
      const lstImputada = v.LST === null;
      if (lstImputada) v.LST = LST_IMPUTADA;
      const p = predecir([v.NDVI, v.NDBI, v.BSI, v.SAVI, v.LST]);
      const prob = `Probabilidad estimada: <b>${Math.round(p * 100)}%</b>`;

      let clase, pNivel;
      if (p >= UMBRAL_ALTO) { clase = "alto"; pNivel = 2; setVeredicto("alto", "!", "ALTO RIESGO:", "Probable botadero informal detectado", prob); }
      else if (p >= UMBRAL_MEDIO) { clase = "medio"; pNivel = 1; setVeredicto("medio", "!", "RIESGO MODERADO:", "Zona con señales parciales; conviene verificar", prob); }
      else { clase = "bajo"; pNivel = 0; setVeredicto("bajo", "✓", "BAJO RIESGO:", "Baja similitud con botaderos conocidos", prob); }
      ultimoRes = { clase, tec: [$("veredicto").querySelector(".v-titulo").textContent, $("veredicto").querySelector(".v-texto").textContent, prob] };
      textoModo();
      bot.mood({ alto: "alerta", medio: "duda", bajo: "feliz" }[clase]);

      pintarBarras(v);
      const notas = [];
      if (lstImputada) notas.push("Sin dato de temperatura en este píxel: se usó un valor típico (27 °C) y el resultado es menos fiable.");
      if (v.NDVI >= 0.45 && clase === "bajo") notas.push("Vegetación densa en la celda (NDVI ≥ 0,45): el modelo la trata como señal de terreno sin residuos, pero un botadero pequeño o cubierto puede quedar oculto. Compáralo con la imagen satelital.");
      if (v.NDVI >= 0.25 && v.NDVI < 0.45 && clase !== "bajo") notas.push("Vegetación moderada (NDVI 0,25–0,45): rango donde el modelo confunde con facilidad pastos, cultivos o suelo con maleza con un botadero. Verifícalo.");
      $("nota-datos").textContent = notas.join(" ");

      let expo = null;
      if (meta.edif && meta.edif.ok) { expo = await leerExposicion(lat, lon); pintarExposicion(expo, pNivel); }
      const ent = {};
      if (meta.agua && meta.agua.ok) ent.agua = await leerLineas("agua", lat, lon);
      if (meta.vias && meta.vias.ok) ent.vias = await leerLineas("vias", lat, lon);
      pintarEntorno(ent);
      if (expo && isFinite(expo.dist)) { $("vec-casas").textContent = expo.dist <= 200 ? `Hay casas a unos ${Math.round(expo.dist)} metros.` : "No se ven casas cerca (a más de 200 m)."; $("vec-casas").hidden = false; }
      $("card-avisar").hidden = false; $("av-copiado").textContent = "";
      const ub = ubicar(lat, lon);
      pintarUbicacion(ub);
      const dOefa = avisoOefa(lat, lon, clase);
      pintarVerificar(lat, lon);
      const dd = (r) => (r && isFinite(r.dist) ? Math.round(r.dist) : "");
      registrar({
        fecha_consulta: new Date().toISOString(), lat: lat.toFixed(6), lon: lon.toFixed(6),
        distrito: ub ? ub.distrito : "", provincia: ub ? ub.provincia : "", probabilidad: p.toFixed(3), clase,
        NDVI: v.NDVI.toFixed(3), NDBI: v.NDBI.toFixed(3), BSI: v.BSI.toFixed(3), SAVI: v.SAVI.toFixed(3), LST: v.LST.toFixed(1),
        dist_vivienda_m: dd(expo), dist_agua_m: dd(ent.agua), dist_via_m: dd(ent.vias),
        prioridad: expo ? Geo.prioridad(pNivel, Geo.nivelExposicion(expo.dist).nivel).txt : "",
        dist_botadero_oefa_m: dOefa == null ? "" : Math.round(dOefa), celda_m: celdaM(),
        periodo_imagenes: (meta.datos && meta.datos.periodo) || "", verificado_en_campo: "", observaciones_campo: "",
      });
      dibujar(lat, lon, v._bounds, clase, expo, ent);
      const qs = new URLSearchParams(location.search); qs.set("lat", lat.toFixed(5)); qs.set("lon", lon.toFixed(5));
      history.replaceState(null, "", "?" + qs.toString());
    } finally {
      $("btn").disabled = false; $("btn").textContent = "🔍 Analizar Zona";
    }
  }

  // ---------------- Eventos ----------------
  const num = (s) => parseFloat(String(s).replace(",", ".").trim());
  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await listo;
    const lat = num($("lat").value), lon = num($("lon").value);
    const v = Geo.validar(lat, lon, bbox);
    if (!v.ok) { mostrarError("Coordenadas fuera del área de estudio (departamento de Cajamarca)."); avisoCoordenadas(v, lat, lon); return; }
    bot.cerrar();
    analizar(lat, lon);
  });
  mapa.on("click", async (e) => {
    await listo;
    const { lat, lng } = e.latlng;
    if (!Geo.enBBox(lat, lng, bbox)) { avisoCoordenadas({ ok: false, motivo: "fuera", fix: null }, lat, lng); return; }
    $("lat").value = lat.toFixed(5); $("lon").value = lng.toFixed(5);
    analizar(lat, lng);
  });

  // ---------------- Arranque ----------------
  pintarGuia();
  const q = new URLSearchParams(location.search);
  if (q.has("lat") && q.has("lon")) {
    $("lat").value = q.get("lat"); $("lon").value = q.get("lon");
    $("form").requestSubmit();
  } else {
    listo.then(() => setTimeout(bot.bienvenida, 600));
  }
})();
