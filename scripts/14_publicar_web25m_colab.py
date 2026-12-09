# -*- coding: utf-8 -*-
# =============================================================================
# 14_publicar_web25m_colab.py   ·   Se ejecuta en Google Colab (nada se instala en tu laptop)
# Lee los GeoTIFF de ~25 m que dejó el script 13 en tu Drive, los corta en mosaicos para la
# web, actualiza data/meta.json y el modelo, sube el código nuevo de la web (v5) y hace
# `git push` al repositorio de GitHub, todo desde Colab.
#
# Lo que NO toca: edificaciones, agua, vías y botaderos OEFA. Siguen en su grilla anterior
# (queda anotada en meta.json -> "vec"), así no hay que regenerarlos.
#
# Necesitas tener a mano:
#   1) los GeoTIFF en Drive: carpeta GEE_web25m (salida del script 13)
#   2) model_rf_B_25.json (salida del script 12)
#   3) botaderos-cajamarca-v5.zip (el código nuevo de la web que te di)
#   4) un token de GitHub (ver paso 0 abajo)
# =============================================================================
# PASO 0 · Crear el token de GitHub (una sola vez, en tu navegador):
#   GitHub -> tu foto -> Settings -> Developer settings -> Personal access tokens ->
#   Fine-grained tokens -> Generate new token. Repository access: "Only select repositories"
#   -> botaderos-cajamarca. Permissions -> Repository permissions -> Contents: "Read and write".
#   Copia el token (empieza con github_pat_...). Bórralo al terminar.
# =============================================================================
# %% [1] Parámetros
REPO = "FatyOH/botaderos-cajamarca"
CARPETA_DRIVE = "GEE_web25m"          # carpeta de Drive que creó el script 13
PREFIJO = "web25m"
RES = 0.000225                        # grados por celda (≈ 25 m); debe ser igual al script 13
TILE = 128                            # píxeles por mosaico
PERIODO = "may–sep 2025 y 2026"       # texto que verá el usuario en la web
BANDAS = ["NDVI", "NDBI", "BSI", "SAVI", "LST"]
RANGOS = {"NDVI": (-1, 1), "NDBI": (-1, 1), "BSI": (-1, 1), "SAVI": (-1, 1.5), "LST": (-10, 60)}
PESO_LOTE_MB = 60                     # tamaño máximo de cada `git push` (para que no falle)

# %% [2] Funciones
import glob, json, os, shutil, subprocess, sys, datetime, base64, zipfile
import numpy as np

def ensamblar(tifs, res=RES, tile=TILE):
    """Une los GeoTIFF (partes y fragmentos) en una sola matriz (5, filas*tile, columnas*tile) uint8 alineada a mosaicos."""
    import rasterio
    infos = []
    for p in tifs:
        with rasterio.open(p) as s:
            assert s.count == len(BANDAS), f"{p}: se esperaban {len(BANDAS)} bandas y trae {s.count}"
            assert abs(s.transform.a - res) < 1e-9, f"{p}: tamaño de celda {s.transform.a} distinto de {res}"
            infos.append((p, s.transform.c, s.transform.f, s.width, s.height))
    paso = res * tile
    W = min(i[1] for i in infos); N = max(i[2] for i in infos)
    E = max(i[1] + i[3] * res for i in infos); S = min(i[2] - i[4] * res for i in infos)
    lon0 = np.floor(W / paso + 1e-6) * paso
    lat0 = np.ceil(N / paso - 1e-6) * paso
    ncols = int(np.ceil((E - lon0) / paso - 1e-6)); nrows = int(np.ceil((lat0 - S) / paso - 1e-6))
    big = np.full((len(BANDAS), nrows * tile, ncols * tile), 255, dtype="uint8")
    for p, left, top, w, h in infos:
        c0 = int(round((left - lon0) / res)); r0 = int(round((lat0 - top) / res))
        with rasterio.open(p) as s:
            big[:, r0:r0 + h, c0:c0 + w] = s.read()
    return big, float(lon0), float(lat0), nrows, ncols

def escribir_mosaicos(big, nrows, ncols, carpeta, tile=TILE):
    """Escribe data/tiles/{fila}_{col}.bin  (5 bandas x tile x tile, uint8, 255 = sin dato). Devuelve lista de archivos."""
    os.makedirs(carpeta, exist_ok=True)
    for viejo in glob.glob(os.path.join(carpeta, "*.bin")):
        os.remove(viejo)
    nuevos = []
    for r in range(nrows):
        for c in range(ncols):
            bloque = big[:, r * tile:(r + 1) * tile, c * tile:(c + 1) * tile]
            if (bloque[0] == 255).all():
                continue                                  # mosaico vacío (fuera de Cajamarca)
            ruta = os.path.join(carpeta, f"{r}_{c}.bin")
            np.ascontiguousarray(bloque).tofile(ruta)
            nuevos.append(ruta)
    return nuevos

def armar_meta(meta_viejo, big, lon0, lat0, nrows, ncols, res=RES, tile=TILE):
    """Meta nueva: grilla raster a 25 m. Edificaciones/agua/vías conservan su grilla anterior en 'vec'."""
    meta = dict(meta_viejo or {})
    if "vec" not in meta and meta_viejo:
        meta["vec"] = {k: meta_viejo[k] for k in ("res", "tile", "lon0", "lat0", "ncols", "nrows")}
    valido = big[0] != 255
    filas = np.where(valido.any(axis=1))[0]; cols = np.where(valido.any(axis=0))[0]
    bbox = [lon0 + cols.min() * res, lat0 - (filas.max() + 1) * res, lon0 + (cols.max() + 1) * res, lat0 - filas.min() * res]
    meta.update({"bbox": [round(float(x), 5) for x in bbox], "res": res, "tile": tile, "lon0": lon0, "lat0": lat0,
                 "ncols": ncols, "nrows": nrows, "bandas": BANDAS, "rangos": {k: list(v) for k, v in RANGOS.items()}, "nodata": 255})
    meta["datos"] = {"periodo": PERIODO, "generado": datetime.date.today().isoformat(), "celda_m": round(res * 111320),
                     "fuentes": "Sentinel-2 SR (Copernicus), Landsat 8/9 C2 L2 (USGS) vía Google Earth Engine"}
    return meta

def lotes(archivos, mb=PESO_LOTE_MB):
    lote, peso = [], 0
    for a in archivos:
        t = os.path.getsize(a)
        if lote and peso + t > mb * 1e6:
            yield lote; lote, peso = [], 0
        lote.append(a); peso += t
    if lote:
        yield lote

# %% [3] Ejecución (solo en Colab)
def main():
    import getpass
    from google.colab import drive, files
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", "rasterio"], check=True)

    drive.mount("/content/drive")
    tifs = sorted(glob.glob(f"/content/drive/MyDrive/{CARPETA_DRIVE}/{PREFIJO}*.tif"))
    assert tifs, f"No hay GeoTIFF en Drive/{CARPETA_DRIVE}. ¿Terminaron las tareas del script 13?"
    print(len(tifs), "archivo(s) GeoTIFF encontrados")
    big, lon0, lat0, nrows, ncols = ensamblar(tifs)
    print(f"Grilla: {nrows} filas x {ncols} columnas de mosaicos | matriz {big.shape} ({big.nbytes/1e6:.0f} MB)")
    print("Control: % de celdas con dato por banda ->", {b: round(float((big[i] != 255).mean() * 100), 1) for i, b in enumerate(BANDAS)})

    print("\nSube: model_rf_B_25.json y botaderos-cajamarca-v5.zip")
    subidos = files.upload()
    nom_modelo = [k for k in subidos if k.endswith(".json")][0]; nom_zip = [k for k in subidos if k.endswith(".zip")][0]
    modelo = json.loads(subidos[nom_modelo].decode("utf-8"))
    assert modelo["features"] == BANDAS, f"El modelo usa {modelo['features']}, la web espera {BANDAS}"
    open("/content/v5.zip", "wb").write(subidos[nom_zip])

    token = getpass.getpass("Pega tu token de GitHub (no se muestra): ")
    auth = "AUTHORIZATION: basic " + base64.b64encode(f"x-access-token:{token}".encode()).decode()
    def git(*a, check=True):
        r = subprocess.run(["git", "-c", f"http.extraheader={auth}", "-c", "http.postBuffer=524288000", *a],
                           cwd="/content/repo" if os.path.exists("/content/repo") else None, capture_output=True, text=True)
        if check and r.returncode != 0:
            print(r.stdout[-800:], r.stderr.replace(token, "***")[-800:]); raise SystemExit("git falló (arriba el detalle)")
        return r.stdout

    shutil.rmtree("/content/repo", ignore_errors=True)
    git("clone", "--depth", "1", f"https://github.com/{REPO}.git", "/content/repo")
    git("config", "user.name", "Colab botaderos"); git("config", "user.email", "colab@example.com")

    # código nuevo de la web (sin tocar data/)
    shutil.rmtree("/content/v5", ignore_errors=True)
    zipfile.ZipFile("/content/v5.zip").extractall("/content/v5")
    raiz = [d for d in glob.glob("/content/v5/*") if os.path.isdir(d)]
    raiz = raiz[0] if len(raiz) == 1 and os.path.exists(os.path.join(raiz[0], "index.html")) else "/content/v5"
    for item in os.listdir(raiz):
        if item == "data":
            continue
        dst = os.path.join("/content/repo", item)
        if os.path.isdir(dst):
            shutil.rmtree(dst, ignore_errors=True)
        elif os.path.exists(dst):
            os.remove(dst)
        (shutil.copytree if os.path.isdir(os.path.join(raiz, item)) else shutil.copy2)(os.path.join(raiz, item), dst)

    # datos nuevos
    data = "/content/repo/data"
    meta_viejo = json.load(open(f"{data}/meta.json")) if os.path.exists(f"{data}/meta.json") else None
    if not meta_viejo:
        print("AVISO: el repositorio no tiene data/meta.json; no se podrán conservar edificaciones/agua/vías.")
    nuevos = escribir_mosaicos(big, nrows, ncols, f"{data}/tiles")
    total = sum(os.path.getsize(a) for a in nuevos)
    print(f"Mosaicos nuevos: {len(nuevos)} | peso: {total/1e6:.0f} MB")
    if total > 900e6:
        print("AVISO: pasa de ~900 MB; GitHub Pages admite ~1 GB. Considera más celdas gruesas o recortar zonas vacías.")
    json.dump(modelo, open(f"{data}/model_rf.json", "w"), separators=(",", ":"))
    meta = armar_meta(meta_viejo, big, lon0, lat0, nrows, ncols)
    json.dump(meta, open(f"{data}/meta.json", "w"))
    open(f"{data}/tiles/.gitkeep", "a").close()

    # subir por lotes (primero los mosaicos; al final meta, modelo y código)
    print("\nSubiendo a GitHub… (varios minutos; no cierres la pestaña)")
    rel = [os.path.relpath(a, "/content/repo") for a in nuevos]
    for i, lote in enumerate(lotes([os.path.join("/content/repo", r) for r in rel]), 1):
        git("add", "--", *[os.path.relpath(a, "/content/repo") for a in lote])
        git("commit", "-m", f"v5: mosaicos 25 m (lote {i})", "--quiet")
        git("push", "--quiet"); print(f"  lote {i} subido")
    git("add", "-A")
    git("commit", "-m", "v5: celda de 25 m, modelo reentrenado, verificacion y exportacion CSV", "--quiet", check=False)
    git("push", "--quiet")
    print("\nListo. Espera 1–2 minutos, abre la web y presiona Ctrl+F5.")
    print("Recuerda BORRAR el token en GitHub (Settings -> Developer settings).")

try:
    import google.colab  # noqa: F401
    EN_COLAB = True
except ImportError:
    EN_COLAB = False
if EN_COLAB:
    main()
