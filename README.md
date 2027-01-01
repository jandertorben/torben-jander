# torben-jander.me

Persönliche Website von Torben Jander: Laufen und Gravel rund um Bremen, mit echten Zahlen aus Strava.
Statisch gebaut mit [Hugo](https://gohugo.io), zweisprachig (Deutsch unter `/`, Englisch unter `/en/`), ohne Tracking und ohne Cookies.

## Lokal starten

```bash
hugo server
```

Vorschau unter http://localhost:1313. Produktions-Build mit `hugo --gc --minify`, Ausgabe in `public/`.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `hugo.toml` | Konfiguration, Sprachen, Kontaktdaten, Strava-Link |
| `content/_index.de.md`, `content/_index.en.md` | Startseite: Absätze für „Über mich“ |
| `content/impressum.md`, `content/datenschutz.md` | Rechtliches (nur Deutsch) |
| `i18n/de.toml`, `i18n/en.toml` | Alle Texte der Startseite in beiden Sprachen |
| `data/strava.json` | Aufbereitete Sportdaten: Jahreszahlen, Wochen, Routen, Ausrüstung |
| `layouts/` | Templates (Startseite, Rechtsseiten, 404, Partials) |
| `assets/css/main.css`, `assets/js/main.js` | Gestaltung und Animationen (werden von Hugo minimiert und gehasht) |
| `static/fonts/` | Barlow Condensed, Barlow, JetBrains Mono (lokal, kein Google-Fonts-Aufruf) |
| `static/_headers` | Security-Header für Cloudflare Pages |
| `scripts/build_strava_data.py` | Erzeugt `data/strava.json` aus den Rohdaten |

## Strava-Daten aktualisieren

Die Website ruft **nie** Strava auf. Die Zahlen werden vorab erzeugt und als `data/strava.json` mit ausgeliefert.

### Automatisch (GitHub Action, kostenlos)

`.github/workflows/strava.yml` läuft täglich um 04:17 UTC, holt alle Aktivitäten seit 2025 über die Strava-API,
baut `data/strava.json` neu und committet nur diese Datei, wenn sich etwas geändert hat. Der Push löst den
Cloudflare-Build aus. Manuell starten: GitHub, Reiter „Actions“, „Strava-Daten aktualisieren“, „Run workflow“.

Einmalige Einrichtung (etwa 5 Minuten):

1. Auf https://www.strava.com/settings/api liegt die Anwendung „torben-jander.me“ (Client-ID 277243, Callback-Domain `localhost`).
   Dort neben „Geheimer Clientschlüssel“ auf „Anzeigen“ klicken und den Wert kopieren.
2. Im Projektordner `python3 scripts/strava_auth.py` ausführen und das Secret einfügen. Das Skript öffnet die
   Strava-Freigabe im Browser, fängt die Rückleitung auf localhost ab, holt den Refresh-Token, legt die drei
   GitHub-Secrets `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REFRESH_TOKEN` per `gh` an, schreibt eine
   lokale `.env` und startet den Workflow einmal.
3. Auf GitHub unter „Actions“ prüfen, ob ein Commit `data: Strava-Daten vom …` entsteht.

Strava erlaubt 200 Anfragen pro 15 Minuten und 2.000 pro Tag; der tägliche Lauf braucht unter zehn.

### Von Hand

`scripts/strava_fetch.py` funktioniert auch lokal, wenn die drei Werte in einer `.env`-Datei im Projektordner stehen
(die Datei ist per `.gitignore` ausgeschlossen). Danach `python3 scripts/build_strava_data.py` und `data/strava.json` committen.

Alternativ ohne API: Rohdaten in `strava-raw/` ablegen (ebenfalls ignoriert, weil sie ungekürzte GPS-Spuren enthalten):
`activities-*.json` mit `reduced_polyline`, optional `history-*.csv` (`date,sport_type,distance,moving_time,elevation_gain`)
und `gear.json`. Dann das Build-Skript ausführen.

Datenschutz: Das Skript kürzt jede Route am Start und am Ziel um 1.000 bis 1.800 m (zufällig je Route, damit sich der Wohnort nicht aus mehreren Routen zurückrechnen lässt) und zeichnet nur Strecken ab 5 km. Von den vielen fast identischen Pendelstrecken landet nur eine Auswahl auf der Karte.

### GPX-Downloads

`scripts/strava_gpx.py` läuft in der Action nach dem Build und legt für Touren auf der Startseite (Zuletzt + Highlights)
gekürzte Spuren unter `static/gpx/<id>.gpx` ab. Die Karte zeigt dann einen Button „GPX laden“.

- Nur Gravel-Touren (Strava-Sportart „Gravel-Fahrt“) ab 15 km, auf Strava öffentlich, nicht privat, nicht als Pendelfahrt markiert.
- Alle Punkte im Umkreis von 1.000 bis 1.800 m um Start und Ziel fallen weg (Radius zufällig je Tour und je Ende, dieselben Werte wie für die Karte). Die API liefert die volle Spur, Strava-Privatsphäre-Zonen greifen hier nicht.
- Einzelne andere Touren lassen sich in `GPX_EXTRA_IDS` (oben im Skript) per Strava-ID freischalten.
- Keine Zeitstempel, nur Position und Höhe. Bei Rundkursen wird die Höhendrift des Luftdrucksensors herausgerechnet (`fix_drift`); die Höhenmeter kommen unverändert von Strava.
- Werte stehen oben im Skript (`GPX_PRIVACY_M`, `MIN_GPX_KM`). Wird der Radius geändert, erzeugt der nächste Lauf alle Dateien neu.
- Dateien von Touren, die nicht mehr auf der Seite stehen, werden gelöscht.

## Orte entlang der Touren (OpenStreetMap)

`.github/workflows/osm-unterwegs.yml` läuft montags um 04:23 UTC und startet `scripts/osm_unterwegs.py`.
Das Skript fragt für jede Tour entlang der GPX-Spur (`static/gpx/`, geplante Touren aus `static/routen/`) bei Overpass ab:
Trinkwasser, Cafés und Toiletten bis 300 m neben der Strecke, Bahnhöfe bis 1.500 m. Ergebnis: `data/unterwegs.json`,
angezeigt auf /unterwegs/ („Entlang der Touren“) und in der Seitenleiste jeder Tourseite. Committet wird nur bei Änderungen.
Fällt Overpass aus, bleiben die letzten Daten stehen und der Lauf wird nicht rot. Neue Touren kommen beim nächsten
Wochenlauf dazu; sofort geht es über „Actions“, „Orte entlang der Touren aus OpenStreetMap“, „Run workflow“.

## Deployment

Cloudflare Pages, verbunden mit diesem Repository (Branch `main`).

| Einstellung | Wert |
|---|---|
| Build command | `hugo --gc --minify` |
| Publish directory | `public` |
| Umgebungsvariable | `HUGO_VERSION` = `0.164.0` (mindestens 0.146) |
