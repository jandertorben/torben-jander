// Cloudflare Pages Function: GET /api/warnungen
//
// Amtliche Wetterwarnungen des Deutschen Wetterdienstes (DWD) für Bremen und die Gemeinden,
// durch die meine Touren führen. Quelle ist der offene Geodienst des DWD (GeoServer, WFS,
// Layer „Warnungen_Gemeinden“), Nutzung frei mit Quellenangabe „Deutscher Wetterdienst“.
// Abruf serverseitig wie bei /api/wind: Der DWD sieht keine Besucher, die Seite bleibt ohne Drittanbieter.
// Die Warnlage wird beim DWD laufend aktualisiert, darum nur 5 Minuten Cache.
//
// Antwort: { time, warnings: [...], source, url }. Keine Warnung = leere Liste (das ist eine Aussage).
// Kommt der DWD nicht, gibt es 503 und die Seite zeigt nichts an, statt „keine Warnung“ zu behaupten.

const CACHE_SECONDS = 5 * 60;

// Warnzellen (Gemeinde-Ebene) mit Kurzname, in der Reihenfolge, in der sie genannt werden.
// IDs aus der Warnzellen-Liste des DWD (cap_warncellids). Bremen ist beim DWD in Stadt und Nord geteilt.
export const CELLS = {
  '704011001': 'Bremen',
  '704011002': 'Bremen-Nord',
  '803251047': 'Weyhe',
  '803251037': 'Stuhr',
  '803251041': 'Syke',
  '803361001': 'Achim',
  '803361009': 'Oyten',
  '803361013': 'Thedinghausen',
  '803401000': 'Delmenhorst',
  '803458005': 'Ganderkesee',
  '803458008': 'Harpstedt',
  '803458003': 'Dötlingen',
  '803458014': 'Wildeshausen',
  '803458007': 'Großenkneten',
  '803461006': 'Lemwerder',
  '803356005': 'Lilienthal',
  '803356008': 'Ritterhude',
  '803356011': 'Worpswede',
};

const SEVERITY = { minor: 1, moderate: 2, severe: 3, extreme: 4 };

export function upstreamUrl() {
  const ids = Object.keys(CELLS).map((id) => `'${id}'`).join(',');
  return 'https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature' +
    '&typeName=dwd:Warnungen_Gemeinden&outputFormat=application/json' +
    '&CQL_FILTER=' + encodeURIComponent(`WARNCELLID IN (${ids})`);
}

function str(v) { return typeof v === 'string' && v.trim() ? v.trim() : null; }
function iso(v) {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return isFinite(t) ? new Date(t).toISOString() : null;
}

// Aus der WFS-Antwort (GeoJSON) die gültigen Warnungen machen: eine Warnung, die mehrere Gemeinden
// betrifft, kommt beim DWD einmal pro Gemeinde. Hier wird sie zusammengefasst, die Orte werden gesammelt.
export function parseWarnings(data, nowMs) {
  const features = data && Array.isArray(data.features) ? data.features : null;
  if (!features) return null;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const byKey = new Map();
  for (const f of features) {
    const raw = (f && f.properties) || {};
    const p = {};
    for (const k of Object.keys(raw)) p[k.toLowerCase()] = raw[k];

    const status = (str(p.status) || 'actual').toLowerCase();
    const msgType = (str(p.msgtype) || '').toLowerCase();
    const ec = parseInt(p.ec_ii, 10);
    if (status !== 'actual' || msgType === 'cancel') continue;
    if (ec === 98 || ec === 99) continue;                         // Testwarnungen des DWD
    const level = SEVERITY[(str(p.severity) || '').toLowerCase()] || 0;
    if (!level) continue;
    const expires = iso(p.expires);
    if (expires && Date.parse(expires) <= now) continue;
    const onset = iso(p.onset) || iso(p.effective);

    const cell = String(p.warncellid || '').trim();
    const place = CELLS[cell] || str(p.areadesc) || str(p.name);
    const event = str(p.event) || '';
    const key = str(p.identifier) || [event, level, onset, expires].join('|');
    let w = byKey.get(key);
    if (!w) {
      w = {
        event,
        ec: isFinite(ec) ? ec : null,
        group: str(p.ec_group),
        level,
        headline: str(p.headline),
        description: str(p.description),
        instruction: str(p.instruction),
        onset,
        expires,
        future: (str(p.urgency) || '').toLowerCase() === 'future',
        places: [],
      };
      byKey.set(key, w);
    }
    if (place && w.places.indexOf(place) < 0) w.places.push(place);
  }
  const order = Object.values(CELLS);
  const rank = (n) => { const i = order.indexOf(n); return i < 0 ? 99 : i; };
  return Array.from(byKey.values())
    .map((w) => { w.places.sort((a, b) => rank(a) - rank(b)); return w; })
    .sort((a, b) => (b.level - a.level) || String(a.onset || '').localeCompare(String(b.onset || '')));
}

function json(body, status, maxAge) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}`,
    },
  });
}

export async function onRequestGet(context) {
  // TEMP-DEBUG (vor dem Merge entfernen): prüft, welche DWD-Adressen aus Cloudflare erreichbar sind
  if (new URL(context.request.url).searchParams.get('debug') === '1') {
    const W = 'https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json';
    const ids = Object.keys(CELLS).map((id) => `'${id}'`).join(',');
    const tries = [
      [upstreamUrl(), {}],
      [W + '&typeName=dwd:Warngebiete_Gemeinden&propertyName=WARNCELLID,NAME&CQL_FILTER=' + encodeURIComponent(`WARNCELLID IN (${ids})`), {}],
      [W + '&typeName=dwd:Warnungen_Gemeinden&count=1&propertyName=WARNCELLID,NAME,AREADESC,EVENT,SEVERITY,URGENCY,ONSET,EXPIRES,STATUS,MSGTYPE,EC_II,EC_GROUP,IDENTIFIER,HEADLINE', {}],
      [W + '&typeName=dwd:Warnungen_Gemeinden&count=1', {}],
    ];
    const out = [];
    for (const [u, h] of tries) {
      try {
        const r = await fetch(u, { headers: h });
        const t = await r.text();
        out.push({ u: u.slice(0, 120), status: r.status, type: r.headers.get('content-type'), len: t.length, head: t.replace(/\[\[\[[^\]]*\][^"]*/g,'[geo]').slice(0, 2500) });
      } catch (e) { out.push({ u: u.slice(0, 120), error: String(e) }); }
    }
    return json(out, 200, 0);
  }
  const cache = caches.default;
  const key = new Request(new URL('/api/warnungen?v=1', context.request.url).toString());

  const hit = await cache.match(key);
  if (hit) return hit;

  let data;
  try {
    const r = await fetch(upstreamUrl(), { headers: { 'User-Agent': 'torben-jander.me warnungen', Accept: 'application/json' } });
    if (!r.ok) throw new Error('upstream ' + r.status);
    data = await r.json();
  } catch (e) {
    return json({ error: 'unavailable' }, 503, 60);
  }

  const warnings = parseWarnings(data);
  if (!warnings) return json({ error: 'unavailable' }, 503, 60);

  const body = {
    time: iso(data.timeStamp) || new Date().toISOString(),
    warnings,
    source: 'Deutscher Wetterdienst',
    url: 'https://www.dwd.de/DE/wetter/warnungen_gemeinden/warnWetter_node.html',
  };
  const res = json(body, 200, CACHE_SECONDS);
  context.waitUntil(cache.put(key, res.clone()));
  return res;
}
