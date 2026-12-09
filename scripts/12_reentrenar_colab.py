# -*- coding: utf-8 -*-
# =============================================================================
# 12_reentrenar_colab.py  (v2)  ·  Se ejecuta en Google Colab (no instala nada)
# Para CADA tamaño de celda k (25, 50, 110 m...) compara, con validación
# ALEATORIA y ESPACIAL (bloques de 50 km):
#   A  entrenado con el píxel de 10 m                 (modelo original)
#   A* modelo A evaluado con el promedio de la celda k (desajuste de escala)
#   B  entrenado con el promedio de la celda k
#   C  B + desviación estándar de la celda k
# Entradas (subir ambas): OEFA_Cajamarca_variables.csv  y  variables_ventanas.csv
# Salidas: resultados_comparacion.csv y model_rf_B_<k>.json (uno por tamaño)
# =============================================================================
# %% [1] Subir archivos
from google.colab import files
import io, json, re
import numpy as np, pandas as pd

print("Sube los DOS archivos CSV (Ctrl+clic para elegir ambos):")
subidos = files.upload()
def leer(clave):
    nombre = [k for k in subidos if clave in k][0]
    return pd.read_csv(io.BytesIO(subidos[nombre]))
orig = leer("OEFA_Cajamarca_variables")
d = leer("variables_ventanas")

# %% [2] Control de calidad: el píxel que extrae GEE debe parecerse al del CSV original
orig = orig.reset_index().rename(columns={"index": "ID"})
d = d.merge(orig[["ID", "NDVI", "BSI"]].rename(columns={"NDVI": "NDVI_orig", "BSI": "BSI_orig"}), on="ID", how="left")
V = ["NDVI", "NDBI", "BSI", "SAVI", "LST"]
TAMANOS = sorted({int(m.group(1)) for c in d.columns if (m := re.fullmatch(r"NDVI_m(\d+)", c))})
print("Filas:", len(d), "| positivos:", int(d.LABEL.sum()), "| tamaños de celda (m):", TAMANOS)
for v in ["NDVI", "BSI"]:
    ok = d[[v + "_p", v + "_orig"]].dropna()
    print(f"Control {v}: correlación píxel GEE vs original = {ok.corr().iloc[0,1]:.3f} (n={len(ok)})")

# %% [3] Experimento
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, GroupKFold
from sklearn.metrics import roc_auc_score, average_precision_score, recall_score, precision_score

PA = [v + "_p" for v in V]
def RF():
    return RandomForestClassifier(n_estimators=200, class_weight="balanced", random_state=42, n_jobs=-1)

alea = StratifiedKFold(5, shuffle=True, random_state=42)
filas, modelos_json = [], {}
for k in TAMANOS:
    PM = [f"{v}_m{k}" for v in V]
    PS4 = [f"{v}_s{k}" for v in ["NDVI", "NDBI", "BSI", "SAVI"]]   # LST_s se omite (LST es de 30 m)
    dk = d.dropna(subset=PA + PM + PS4 + ["LABEL"]).reset_index(drop=True)
    y = dk.LABEL.astype(int).values
    grupo = (dk.ESTE // 50000).astype(int).astype(str) + "_" + (dk.NORTE // 50000).astype(int).astype(str)

    def evaluar(cols_tr, cols_te, cv, nombre, grp=None):
        prob = np.zeros(len(dk))
        for tr, te in cv.split(dk, y, grp):
            m = RF().fit(dk.loc[tr, cols_tr].values, y[tr])
            prob[te] = m.predict_proba(dk.loc[te, cols_te].values)[:, 1]
        return dict(celda_m=k, escenario=nombre, n=len(dk), AUC=roc_auc_score(y, prob),
                    PR_AUC=average_precision_score(y, prob),
                    recall=recall_score(y, prob >= .5), precision=precision_score(y, prob >= .5))

    for tipo, cv, g in [("aleatoria", alea, None), ("espacial 50 km", GroupKFold(5), grupo)]:
        for r in [evaluar(PA, PA, cv, "A  (10 m -> 10 m)", g),
                  evaluar(PA, PM, cv, f"A* (entrena 10 m, evalua a {k} m)", g),
                  evaluar(PM, PM, cv, f"B  ({k} m -> {k} m)", g),
                  evaluar(PM + PS4, PM + PS4, cv, f"C  ({k} m + desv. est.)", g)]:
            r["validación"] = tipo; filas.append(r)

    # modelo B de este tamaño, en el formato JSON que lee la web (mismas 5 variables)
    mB = RF().fit(dk[PM].values, y)
    arboles = []
    for est in mB.estimators_:
        t = est.tree_; v_ = t.value[:, 0, :]; p1 = v_[:, 1] / v_.sum(axis=1)
        hoja = t.children_left == -1
        arboles.append({"l": t.children_left.tolist(), "r": t.children_right.tolist(),
                        "f": np.where(hoja, -1, t.feature).tolist(),
                        "t": [round(float(x), 6) for x in t.threshold], "p": [round(float(x), 5) for x in p1]})
    modelos_json[k] = {"features": V, "n_trees": len(arboles), "trees": arboles}

tabla = pd.DataFrame(filas)[["validación", "celda_m", "escenario", "n", "AUC", "PR_AUC", "recall", "precision"]].round(3)
tabla = tabla.sort_values(["validación", "celda_m"]).reset_index(drop=True)
print(tabla.to_string(index=False))
tabla.to_csv("resultados_comparacion.csv", index=False)

# %% [4] Descargar
files.download("resultados_comparacion.csv")
for k, mj in modelos_json.items():
    nombre = f"model_rf_B_{k}.json"
    with open(nombre, "w") as f:
        json.dump(mj, f, separators=(",", ":"))
    files.download(nombre)
print("Listo.")
