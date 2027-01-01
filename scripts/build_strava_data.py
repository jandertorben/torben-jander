#!/usr/bin/env python3
"""Baut data/strava.json aus den Roh-Exporten in strava-raw/.

Eingaben:
  strava-raw/activities-*.json   Antworten von list_activities (mit reduced_polyline)
  strava-raw/gear.json           Antwort von get_gear

Datenschutz: Nur ausdrücklich öffentliche, nicht private Aktivitäten fließen ein.
Alte CSV-Zeilen ohne Sichtbarkeitsnachweis bleiben außen vor.
Von jeder Route werden Start und Ende um 1.000 bis 1.800 m gekürzt (zufällig je Route),
damit Wohn- und Arbeitsort nicht exakt sichtbar sind. Kurze Routen (< MIN_ROUTE_KM)
erhalten keine Zeichnung.
"""
import glob, json, math, os, random, re
from datetime import date, datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "strava-raw")
OUT = os.path.join(ROOT, "data", "strava.json")

PRIVACY_M = 1000          # Mindest-Radius um Start und Ziel, der aus jeder Route entfällt
PRIVACY_JITTER_M = 800    # zufälliger Aufschlag je Aktivität und je Ende (1.000–1.800 m)
MIN_ROUTE_KM = 5.0
RIDE = {"Ride", "GravelRide", "EBikeRide", "MountainBikeRide", "VirtualRide"}
RUN = {"Run", "TrailRun", "VirtualRun"}
FOOT = {"Walk", "Hike"}
# Automatische Strava-Namen (de/en); ein Arbeitsweg heißt fast immer so
GENERIC_NAME = re.compile(r"^((gravel-)?fahrt (am morgen|am vormittag|zur mittagszeit|am nachmittag|am abend)|nachtfahrt|"
                          r"(morgen|mittags|nachmittags|abend)radfahrt|(morning|afternoon|evening|lunch|night) (gravel )?ride|arbeitsweg|pendeln|heimweg)$", re.I)

def decode_polyline(s):
    pts, idx, lat, lng = [], 0, 0, 0
    while idx < len(s):
        for which in (0, 1):
            shift = result = 0
            while True:
                b = ord(s[idx]) - 63; idx += 1
                result |= (b & 0x1f) << shift; shift += 5
                if b < 0x20: break
            d = ~(result >> 1) if result & 1 else result >> 1
            if which == 0: lat += d
            else: lng += d
        pts.append((lat / 1e5, lng / 1e5))
    return pts

def haversine(a, b):
    R = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return 2*R*math.asin(math.sqrt(h))

def privacy_radii(aid):
    """Zufälliger, aber pro Aktivität fester Radius für Start und Ziel.
    Bei immer gleichem Radius lägen alle Schnittpunkte auf einem Kreis um die Haustür;
    aus drei Routen ließe sich der Mittelpunkt (= Wohnort) ausrechnen. Der Zufall verwischt das.
    Wird auch von strava_gpx.py benutzt, damit Karte und GPX gleich gekürzt sind."""
    rnd = random.Random(f"{aid}-{PRIVACY_JITTER_M}-{os.environ.get('GPX_SALT', '')}")
    return (PRIVACY_M + rnd.uniform(0, PRIVACY_JITTER_M), PRIVACY_M + rnd.uniform(0, PRIVACY_JITTER_M))

def trim(pts, aid):
    if len(pts) < 4: return []
    start, end = pts[0], pts[-1]
    r_start, r_end = privacy_radii(aid)
    keep = [p for p in pts if haversine(p, start) > r_start and haversine(p, end) > r_end]
    return keep if len(keep) >= 4 else []

def project(pts, lat0):
    k = math.cos(math.radians(lat0))
    return [(p[1] * k, -p[0]) for p in pts]  # x east, y north (flipped for SVG)

def simplify(pts, tol):
    """Douglas-Peucker: entfernt Punkte, die weniger als tol (Pixel) von der Linie abweichen.
    Die Form bleibt sichtbar gleich, der SVG-Pfad wird deutlich kürzer."""
    if tol <= 0 or len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1; ln = math.hypot(dx, dy) or 1e-9
        best, idx = -1.0, -1
        for i in range(a + 1, b):
            d = abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / ln
            if d > best: best, idx = d, i
        if best > tol:
            keep[idx] = True; stack += [(a, idx), (idx, b)]
    return [p for p, k in zip(pts, keep) if k]

def fmt(v):
    s = f"{v:.1f}"
    return s[:-2] if s.endswith(".0") else s

def to_path(xy, box, bounds=None, pad=0.04, tol=0.0):
    if not xy: return ""
    xs, ys = [p[0] for p in xy], [p[1] for p in xy]
    if bounds is None:
        bounds = (min(xs), min(ys), max(xs), max(ys))
    minx, miny, maxx, maxy = bounds
    w, h = max(maxx - minx, 1e-9), max(maxy - miny, 1e-9)
    scale = min(box[0] * (1 - 2*pad) / w, box[1] * (1 - 2*pad) / h)
    ox = (box[0] - w * scale) / 2
    oy = (box[1] - h * scale) / 2
    pts = simplify([((x - minx) * scale + ox, (y - miny) * scale + oy) for x, y in xy], tol)
    out = []
    last = None
    for x, y in pts:
        px, py = round(x, 1), round(y, 1)
        if last and abs(px - last[0]) < 0.6 and abs(py - last[1]) < 0.6:
            continue
        out.append(("M" if not out else "L") + f"{fmt(px)} {fmt(py)}")
        last = (px, py)
    return "".join(out)

def group(sport):
    if sport in RIDE: return "ride"
    if sport in RUN: return "run"
    if sport in FOOT: return "foot"
    return "other"

def fmt_dur(sec):
    h, m = divmod(int(sec) // 60, 60)
    return f"{h}:{m:02d} h" if h else f"{m} min"

def pace(sec, dist):
    if not dist: return ""
    s = sec / (dist / 1000)
    return f"{int(s // 60)}:{int(s % 60):02d} /km"

def speed(dist, sec):
    return round(dist / 1000 / (sec / 3600), 1) if sec else 0

def is_public_activity(activity):
    return activity.get("visibility") == "everyone" and activity.get("private") is False

def main():
    acts = {}
    for f in sorted(glob.glob(os.path.join(RAW, "activities-*.json"))):
        with open(f) as source:
            for a in json.load(source)["activities"]:
                acts[a["id"]] = a
    # Filter after deduplication: a newer private record must supersede an older public one.
    acts = {aid: a for aid, a in acts.items() if is_public_activity(a)}
    with open(os.path.join(RAW, "gear.json")) as source:
        gear = json.load(source)["gear"]

    all_acts = list(acts.values())
    year = date.today().year
    def stats(items):
        s = {"count": 0, "distance": 0.0, "moving_time": 0, "elevation": 0.0}
        for a in items:
            s["count"] += 1
            s["distance"] += a["summary"]["distance"]
            s["moving_time"] += a["summary"]["moving_time"]
            s["elevation"] += a["summary"].get("elevation_gain") or 0
        s["km"] = round(s["distance"] / 1000)
        s["hours"] = round(s["moving_time"] / 3600)
        s["elevation"] = round(s["elevation"])
        return s

    this_year = [a for a in all_acts if a["start_local"].startswith(str(year))]
    last_year = [a for a in all_acts if a["start_local"].startswith(str(year - 1))]
    def by(items, g): return [a for a in items if group(a["sport_type"]) == g]
    totals = {
        "year": year,
        "all": stats(this_year),
        "ride": stats(by(this_year, "ride")),
        "gravel": stats([a for a in this_year if a["sport_type"] == "GravelRide"]),
        "run": stats(by(this_year, "run")),
        # Vorjahr: Kilometerzähler auf der Startseite und Rückblick auf /zahlen/
        "last_year": {"year": year - 1, "all": stats(last_year), "ride": stats(by(last_year, "ride")),
                      "run": stats(by(last_year, "run")),
                      "gravel": stats([a for a in last_year if a["sport_type"] == "GravelRide"]),
                      "active_days": len({a["start_local"][:10] for a in last_year}),
                      "monthly": [round(sum(a["summary"]["distance"] for a in by(last_year, "ride")
                                            if int(a["start_local"][5:7]) == m) / 1000) for m in range(1, 13)]},
        "lifetime": {
            "since": min((a["start_local"][:10] for a in all_acts), default=""),
            "all": stats(all_acts), "ride": stats(by(all_acts, "ride")), "run": stats(by(all_acts, "run")),
        },
    }

    # Wochen-Serie (Kalenderwochen des laufenden Jahres, km Rad / Lauf). Gezählt wird ab der Woche mit dem
    # 1. Januar: Der gehört oft noch zu KW 52/53 des Vorjahres und darf trotzdem nicht herausfallen.
    first_monday = date(year, 1, 1) - timedelta(days=date(year, 1, 1).weekday())
    weeks = {}
    for a in this_year:
        g = group(a["sport_type"])
        if g not in ("ride", "run"): continue
        n = (datetime.fromisoformat(a["start_local"]).date() - first_monday).days // 7
        weeks.setdefault(n, {"ride": 0.0, "run": 0.0})
        weeks[n][g] += a["summary"]["distance"] / 1000
    weekly = [{"week": (first_monday + timedelta(days=7 * n)).isocalendar()[1],
               "ride": round(weeks.get(n, {}).get("ride", 0), 1), "run": round(weeks.get(n, {}).get("run", 0), 1)}
              for n in range((date.today() - first_monday).days // 7 + 1)]

    # Monate
    months = {}
    for a in this_year:
        m = int(a["start_local"][5:7]); g = group(a["sport_type"])
        if g not in ("ride", "run"): continue
        months.setdefault(m, {"ride": 0.0, "run": 0.0})
        months[m][g] += a["summary"]["distance"] / 1000
    monthly = [{"month": m, "ride": round(months.get(m, {}).get("ride", 0)), "run": round(months.get(m, {}).get("run", 0))}
               for m in range(1, date.today().month + 1)]

    # Kalender: jeder Tag des Jahres bis heute, Wochen als Spalten (Mo–So), km Rad / Lauf / zu Fuß
    per_day = {}
    for a in this_year:
        d = a["start_local"][:10]; g = group(a["sport_type"])
        if g not in ("ride", "run", "foot"): continue
        per_day.setdefault(d, {"ride": 0.0, "run": 0.0, "foot": 0.0})
        per_day[d][g] += a["summary"]["distance"] / 1000
    jan1 = date(year, 1, 1); today = date.today()
    start = jan1 - timedelta(days=jan1.weekday())          # Montag der ersten Woche
    weeks = []
    cur = start
    while cur <= today:
        wk = []
        for i in range(7):
            d = cur + timedelta(days=i)
            if d < jan1 or d > today:
                wk.append(None)
            else:
                v = per_day.get(d.isoformat())
                wk.append({"d": d.isoformat(), "r": round(v["ride"], 1) if v else 0, "k": round(v["run"], 1) if v else 0,
                           "f": round(v["foot"], 1) if v else 0, "m": d.day == 1 and d.month or 0})
        weeks.append(wk)
        cur += timedelta(days=7)
    month_starts = []
    for wi, wk in enumerate(weeks):
        for day in wk:
            if day and day["m"]:
                month_starts.append({"week": wi, "month": day["m"]})
    calendar = {"weeks": weeks, "month_starts": month_starts, "day_of_year": today.timetuple().tm_yday,
                "days_in_year": (date(year, 12, 31) - jan1).days + 1, "active_days": len(per_day)}

    # Routen aufbereiten
    routes = {}
    for a in acts.values():
        pl = a.get("reduced_polyline")
        if not pl or a["summary"]["distance"] < MIN_ROUTE_KM * 1000: continue
        pts = trim(decode_polyline(pl), a["id"])
        if pts: routes[a["id"]] = pts

    def gear_key(gid):
        """Strava-Gear-ID ohne Präfix (b16232514 → 16232514), passend zu strava_gear in data/equipment.yaml."""
        return "".join(ch for ch in (gid or "") if ch.isdigit())

    def activity_card(a):
        s = a["summary"]; g = group(a["sport_type"])
        card = {
            "id": a["id"], "name": a["name"], "sport": a["sport_type"], "group": g,
            "date": a["start_local"][:10], "time": a["start_local"][11:16],
            "km": round(s["distance"] / 1000, 1), "duration": fmt_dur(s["moving_time"]),
            "moving_time": s["moving_time"], "elevation": round(s.get("elevation_gain") or 0),
            "location": (a.get("location_summary") or "").replace(", Germany", "").replace(", Denmark", " (DK)"),
            "gear": gear_key(a.get("gear_id")),
        }
        card["tempo"] = pace(s["moving_time"], s["distance"]) if g in ("run", "foot") else f"{speed(s['distance'], s['moving_time'])} km/h"
        if a["id"] in routes:
            card["path"] = to_path(project(routes[a["id"]], routes[a["id"]][0][0]), (100, 100), tol=0.15)
        return card

    # Arbeitsweg erkennen: Radfahrt mit Strava-Pendelmarkierung oder Standardnamen,
    # deren Länge zum typischen Arbeitsweg passt. Diese Fahrten erscheinen nicht einzeln,
    # sondern als eine Karte, die mitzählt, und nur einmal auf der Jahreskarte.
    def generic(name):
        return bool(GENERIC_NAME.match(name.strip()))
    rides = [a for a in acts.values() if group(a["sport_type"]) == "ride"]
    flagged = sorted(a["summary"]["distance"] for a in rides if a.get("commute") and 5000 <= a["summary"]["distance"] <= 25000)
    base = flagged or sorted(a["summary"]["distance"] for a in rides if generic(a["name"]) and 5000 <= a["summary"]["distance"] <= 25000)
    commute_ids = set()
    if len(base) >= 3:
        med = base[len(base) // 2]; tol = max(1500, med * 0.15)
        commute_ids = {a["id"] for a in rides
                       if (a.get("commute") or generic(a["name"])) and abs(a["summary"]["distance"] - med) <= tol}
    commute = None
    cy = sorted((acts[i] for i in commute_ids if acts[i]["start_local"].startswith(str(year))), key=lambda a: a["start_local"])
    if cy:
        st = stats(cy); latest = cy[-1]
        wk = date.today().isocalendar()[:2]
        this_week = [a for a in cy if datetime.fromisoformat(a["start_local"]).date().isocalendar()[:2] == wk]
        commute = {"year": year, "count": st["count"], "km": st["km"], "hours": st["hours"], "duration": fmt_dur(st["moving_time"]),
                   "elevation": st["elevation"], "typical_km": round(med / 1000, 1), "since": cy[0]["start_local"][:10],
                   "last": latest["start_local"][:10], "week_count": len(this_week),
                   "week_km": round(sum(a["summary"]["distance"] for a in this_week) / 1000, 1),
                   "gear": gear_key(latest.get("gear_id"))}
        if latest["id"] in routes:
            commute["path"] = to_path(project(routes[latest["id"]], routes[latest["id"]][0][0]), (100, 100), tol=0.15)

    ordered = sorted(acts.values(), key=lambda a: a["start_local"], reverse=True)
    # „Zuletzt unterwegs“: Kurzstrecken (Bäcker, Kita) bleiben draußen, zählen aber in allen Summen
    MIN_RECENT_KM = {"ride": 5.0, "run": 2.0}
    def worth_showing(a):
        g = group(a["sport_type"])
        return g in MIN_RECENT_KM and a["summary"]["distance"] >= MIN_RECENT_KM[g] * 1000 and a["id"] not in commute_ids
    recent = [activity_card(a) for a in ordered if worth_showing(a)][:8]

    def longest(items):
        items = [a for a in items if a["id"] in routes]
        return activity_card(max(items, key=lambda a: a["summary"]["distance"])) if items else None
    ty = [a for a in acts.values() if a["start_local"].startswith(str(year))]
    highlights = {
        "longest_ride": longest([a for a in ty if a["sport_type"] in ("Ride", "EBikeRide")]),
        "longest_gravel": longest([a for a in ty if a["sport_type"] == "GravelRide"]),
        "longest_run": longest(by(ty, "run")),
    }
    # längste Serie aufeinanderfolgender Tage mit Aktivität
    days = sorted({a["start_local"][:10] for a in ty})
    best = cur = int(bool(days))
    for i in range(1, len(days)):
        if date.fromisoformat(days[i]) - date.fromisoformat(days[i-1]) == timedelta(days=1):
            cur += 1; best = max(best, cur)
        else: cur = 1
    highlights["longest_streak_days"] = best
    highlights["active_days"] = len(days)

    # Gesamtkarte: alle Routen in gemeinsamer Projektion (Bremen-Umland), Dänemark ausgeschlossen
    lat0 = 53.07
    newest_commute = max(commute_ids, key=lambda i: acts[i]["start_local"]) if commute_ids else None
    allxy = {}
    for aid, pts in routes.items():
        if not acts[aid]["start_local"].startswith(str(year)): continue  # Karte zeigt nur das laufende Jahr
        if any(p[0] > 54.5 for p in pts): continue  # Urlaubsspaziergänge (DK) nicht in die Bremen-Karte
        if aid in commute_ids and aid != newest_commute: continue  # Arbeitsweg nur einmal zeichnen
        allxy[aid] = project(pts, lat0)
    xs = [x for v in allxy.values() for x, _ in v]; ys = [y for v in allxy.values() for _, y in v]
    bounds = (min(xs), min(ys), max(xs), max(ys)) if xs else (0, 0, 1, 1)
    w, h = bounds[2] - bounds[0], bounds[3] - bounds[1]
    box = (1000, max(1, round(1000 * max(h, 1e-9) / max(w, 1e-9))))
    map_paths = []
    for aid, xy in allxy.items():
        a = acts[aid]
        map_paths.append({"id": aid, "group": group(a["sport_type"]), "sport": a["sport_type"],
                          "km": round(a["summary"]["distance"] / 1000, 1), "d": to_path(xy, box, bounds, pad=0.03, tol=0.7)})
    # Pendelstrecken überlagern sich fast vollständig: davon reicht eine Auswahl.
    # Alle Routen ab LONG_KM bleiben drin, kürzere werden gleichmäßig auf MAX_SHORT reduziert.
    LONG_KM, MAX_SHORT, MAX_LONG = 12.0, 40, 40
    long_p = [p for p in map_paths if p["km"] >= LONG_KM]
    short_p = [p for p in map_paths if p["km"] < LONG_KM]
    # auch lange Touren begrenzen: die jüngsten MAX_LONG bleiben, damit die Karte über Jahre nicht anschwillt
    if len(long_p) > MAX_LONG:
        newest = sorted(long_p, key=lambda p: acts[p["id"]]["start_local"], reverse=True)[:MAX_LONG]
        keep = {p["id"] for p in newest}
        long_p = [p for p in long_p if p["id"] in keep]
    if len(short_p) > MAX_SHORT:
        step = len(short_p) / MAX_SHORT
        short_p = [short_p[int(i * step)] for i in range(MAX_SHORT)]
    map_paths = short_p + sorted(long_p, key=lambda p: p["km"])  # lange Strecken zuletzt, damit sie oben liegen

    # Strava's per-gear lifetime total can contain non-public activities.
    gear_distance = {}
    for a in all_acts:
        key = gear_key(a.get("gear_id"))
        if key:
            gear_distance[key] = gear_distance.get(key, 0) + a["summary"]["distance"]

    def public_gear_km(g):
        return round(gear_distance.get(gear_key(g["gear_id"]["id"]), 0) / 1000)

    shoes = [g for g in gear if g["gear_id"]["gear_type"] == "Shoe"]
    bikes = [g for g in gear if g["gear_id"]["gear_type"] == "Bike"]
    out = {
        "generated_at": datetime.now().strftime("%Y-%m-%d"),
        "totals": totals, "weekly": weekly, "monthly": monthly, "calendar": calendar,
        "recent": recent, "highlights": highlights, "commute": commute,
        "map": {"width": box[0], "height": box[1], "paths": map_paths},
        "gear": {
            "bikes": [{"id": g["gear_id"]["id"], "name": g.get("name", "").strip() or "Rad", "km": public_gear_km(g),
                       "frame": g.get("frame_type", ""), "weight": g.get("weight")} for g in bikes],
            "shoes": [{"id": g["gear_id"]["id"], "name": f"{g.get('brand','')} {g.get('model_name','')}".strip(), "km": public_gear_km(g)}
                      for g in shoes],
            # Zuordnung sowohl über die API-ID (b…/g…) als auch über die reine Ziffernfolge
            "by_id": {**{g["gear_id"]["id"]: public_gear_km(g) for g in gear},
                      **{"".join(ch for ch in g["gear_id"]["id"] if ch.isdigit()): public_gear_km(g) for g in gear}},
        },
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"{OUT}: {os.path.getsize(OUT)//1024} KB, {len(map_paths)} Routen auf der Karte, {len(acts)} Aktivitäten mit Details")
    print(json.dumps({k: v for k, v in totals.items() if k != "lifetime"}, ensure_ascii=False))
    print("lifetime", totals["lifetime"]["all"]["km"], "km seit", totals["lifetime"]["since"])
    print("highlights", {k: (v["km"] if isinstance(v, dict) else v) for k, v in highlights.items()})
    print("map box", box)

if __name__ == "__main__":
    main()
