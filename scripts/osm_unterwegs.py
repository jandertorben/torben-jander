#!/usr/bin/env python3
"""Holt Wasserstellen, Cafés, Toiletten und Bahnhöfe entlang der Touren aus OpenStreetMap
und schreibt data/unterwegs.json.

Grundlage sind die GPX-Spuren, die auf der Seite zum Download liegen (static/gpx/<id>.gpx für
gefahrene Touren, static/routen/... für geplante). Für jede Tour eine Overpass-Abfrage entlang der Linie:
  Wasser, Cafés, Toiletten: bis 300 m neben der Strecke
  Bahnhöfe und Haltepunkte:  bis 1.500 m neben der Strecke
Jeder Ort bekommt den Kilometer, an dem die Strecke ihm am nächsten kommt (gemessen ab Beginn der
GPX-Spur, die aus Datenschutzgründen am Start gekürzt ist) und den Abstand zur Strecke.

Fällt Overpass aus, bleiben die letzten Daten der betroffenen Tour stehen. Das Skript bricht dann nicht ab,
damit der wöchentliche Lauf nicht rot wird; im Log steht, welche Tour alt geblieben ist.
Daten: © OpenStreetMap-Mitwirkende, ODbL – die Quelle steht auf der Seite.
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "unterwegs.json")
ENDPOINTS = ["https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter",
             "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
NAH = 300       # m neben der Strecke für Wasser, Cafés, Toiletten
BAHN = 1500     # m für Bahnhöfe
STEP = 250      # m Abstand der Stützpunkte für die Abfrage

PT = re.compile(r'<trkpt[^>]*\blat="([-\d.]+)"[^>]*\blon="([-\d.]+)"|<trkpt[^>]*\blon="([-\d.]+)"[^>]*\blat="([-\d.]+)"')


def dist(a, b):
    """Abstand zweier Punkte (lat, lon) in Metern, für kurze Strecken genau genug."""
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    dx = (b[1] - a[1]) * 111320 * k
    dy = (b[0] - a[0]) * 110540
    return math.hypot(dx, dy)


def read_track(path):
    txt = open(path, encoding="utf-8").read()
    pts = []
    for m in PT.finditer(txt):
        if m.group(1):
            pts.append((float(m.group(1)), float(m.group(2))))
        else:
            pts.append((float(m.group(4)), float(m.group(3))))
    return pts


def tours():
    out = []
    gpx = json.load(open(os.path.join(ROOT, "data", "gpx.json"), encoding="utf-8"))
    for t in gpx.get("tours", []):
        p = os.path.join(ROOT, "static", "gpx", f"{t['id']}.gpx")
        if os.path.exists(p):
            out.append((str(t["id"]), p))
    gp = os.path.join(ROOT, "data", "geplant.json")
    if os.path.exists(gp):
        for t in json.load(open(gp, encoding="utf-8")).get("tours", []):
            rel = str(t.get("gpx") or "").lstrip("/")
            p = os.path.join(ROOT, "static", rel)
            if rel and os.path.exists(p):
                out.append((str(t["id"]), p))
    return out


def fetch(q):
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for ep in ENDPOINTS:
        try:
            req = urllib.request.Request(ep, data=body, headers={"User-Agent": "torben-jander.me (Hugo-Seite, wöchentlich)"})
            with urllib.request.urlopen(req, timeout=150) as r:
                data = json.load(r)
            if "elements" not in data:
                raise ValueError(data.get("remark", "keine Elemente"))
            return data
        except Exception as e:
            last = e
            print(f"  {ep}: {e}")
            time.sleep(5)
    raise RuntimeError(f"Overpass nicht erreichbar: {last}")


def query(line):
    coords = ",".join(f"{la:.5f},{lo:.5f}" for la, lo in line)
    return f"""
[out:json][timeout:120];
(
  nwr["amenity"~"^(drinking_water|water_point|cafe|toilets)$"](around:{NAH},{coords});
  nwr["railway"~"^(station|halt)$"](around:{BAHN},{coords});
);
out center tags;
"""


def kind_of(tg):
    a, r = tg.get("amenity"), tg.get("railway")
    if a in ("drinking_water", "water_point"):
        return "wasser"
    if a == "cafe":
        return "cafe"
    if a == "toilets":
        return "wc"
    if r in ("station", "halt"):
        return "bahn"
    return None


def usable(kind, tg):
    if tg.get("access") in ("private", "no", "customers") or tg.get("disused") == "yes":
        return False
    if any(k.startswith(("disused:", "abandoned:", "was:")) for k in tg):
        return False
    if kind == "wasser" and tg.get("drinking_water") == "no":
        return False
    if kind == "bahn":
        # Nur Eisenbahn mit Personenverkehr: keine Straßenbahn/U-Bahn, keine Museumsbahn, nichts ohne Namen
        if tg.get("station") in ("subway", "light_rail", "miniature", "monorail", "funicular", "tram"):
            return False
        if tg.get("railway:preserved") == "yes" or tg.get("usage") == "tourism" or tg.get("tourism"):
            return False
        if tg.get("passenger") == "no" or not tg.get("name"):
            return False
    return True


def main():
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding="utf-8")).get("tours", {})
        except Exception:
            old = {}
    result, stale, today = {}, [], date.today().isoformat()
    todo = tours()
    for tid, path in todo:
        track = read_track(path)
        if len(track) < 2:
            continue
        # Kilometer entlang der Spur und ausgedünnte Linie für die Abfrage
        cum, line, acc = [0.0], [track[0]], 0.0
        for i in range(1, len(track)):
            d = dist(track[i - 1], track[i])
            cum.append(cum[-1] + d)
            acc += d
            if acc >= STEP:
                line.append(track[i]); acc = 0.0
        if line[-1] != track[-1]:
            line.append(track[-1])
        print(f"{tid}: {len(track)} Punkte, {cum[-1] / 1000:.1f} km, {len(line)} Stützpunkte")
        try:
            data = fetch(query(line))
        except RuntimeError as e:
            print(f"  {e} – letzte Daten bleiben")
            if tid in old:
                result[tid] = old[tid]
            stale.append(tid)
            time.sleep(10)
            continue
        items, seen = [], []
        for el in data.get("elements", []):
            tg = el.get("tags", {})
            kind = kind_of(tg)
            if not kind or not usable(kind, tg):
                continue
            la = el.get("lat") or (el.get("center") or {}).get("lat")
            lo = el.get("lon") or (el.get("center") or {}).get("lon")
            if la is None or lo is None:
                continue
            best, bi = 1e12, 0
            for i, p in enumerate(track):
                d = dist(p, (la, lo))
                if d < best:
                    best, bi = d, i
            if best > (BAHN if kind == "bahn" else NAH):
                continue
            name = tg.get("name", "")
            # Doppelte Einträge (Bahnhof als Punkt und als Fläche, gleiche Toilette zweimal) zusammenfassen
            if any(s[0] == kind and (s[1] == name or not name) and dist((s[2], s[3]), (la, lo)) < (400 if kind == "bahn" else 40) for s in seen):
                continue
            seen.append((kind, name, la, lo))
            item = {
                "kind": kind,
                "name": name,
                "osm": f"{el['type']}/{el['id']}",
                "lat": round(la, 5), "lon": round(lo, 5),
                "km": round(cum[bi] / 1000, 1),
                "off": int(round(best / 10.0) * 10),
            }
            if tg.get("opening_hours"):
                item["hours"] = tg["opening_hours"]
            if kind == "wc":
                if tg.get("fee") in ("yes", "no"):
                    item["fee"] = tg["fee"]
                if tg.get("wheelchair") == "yes":
                    item["wheelchair"] = True
            if kind == "wasser" and tg.get("seasonal") not in (None, "no"):
                item["seasonal"] = True
            items.append(item)
        items.sort(key=lambda x: (x["km"], x["kind"], x["name"]))
        counts = {k: sum(1 for x in items if x["kind"] == k) for k in ("wasser", "cafe", "wc", "bahn")}
        print("  " + ", ".join(f"{k} {v}" for k, v in counts.items()))
        result[tid] = {"checked": today, "km": round(cum[-1] / 1000, 1), "items": items}
        time.sleep(5)   # Overpass schonen
    if not result or len(stale) >= len(todo):
        print("Keine neuen Daten bekommen, Datei bleibt unverändert.")
        return
    json.dump({"generated": today, "radius": {"nah": NAH, "bahn": BAHN}, "stale": stale, "tours": result},
              open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"{len(result)} Touren geschrieben" + (f", alt geblieben: {', '.join(stale)}" if stale else ""))


if __name__ == "__main__":
    main()
