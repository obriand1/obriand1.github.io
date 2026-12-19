# /// script
# requires-python = ">=3.9"
# dependencies = []
# ///
"""Génère app/data/communes.json à partir de l'API Découpage administratif
(geo.api.gouv.fr) : communes, arrondissements municipaux et départements.

Usage : uv run app/tools/build_communes.py
"""

import json
import sys
import urllib.request
from datetime import date
from pathlib import Path

API = "https://geo.api.gouv.fr"
FIELDS = "nom,code,centre,population,codeDepartement,codesPostaux"
OUT = Path(__file__).resolve().parent.parent / "data" / "communes.json"


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "villes-app-build/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.load(resp)


def rows_for(items, kind):
    rows = []
    for c in items:
        centre = c.get("centre")
        if not centre:
            continue
        lon, lat = centre["coordinates"]
        rows.append([
            c["nom"],
            c["code"],
            round(lat, 5),
            round(lon, 5),
            c.get("population") or 0,
            c.get("codeDepartement") or "",
            (c.get("codesPostaux") or [""])[0],
            kind,
        ])
    return rows


def main():
    communes = get(f"/communes?fields={FIELDS}&format=json")
    arrondissements = get(f"/communes?type=arrondissement-municipal&fields={FIELDS}&format=json")
    departements = get("/departements?fields=nom,code")

    rows = rows_for(communes, "commune") + rows_for(arrondissements, "arrondissement")
    payload = {
        "source": "API Découpage administratif — geo.api.gouv.fr",
        "date": date.today().isoformat(),
        "fields": ["nom", "insee", "lat", "lon", "population", "departement", "codePostal", "type"],
        "departements": {d["code"]: d["nom"] for d in departements},
        "rows": rows,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(rows)} entrées écrites dans {OUT} ({OUT.stat().st_size / 1e6:.1f} Mo)", file=sys.stderr)


if __name__ == "__main__":
    main()
