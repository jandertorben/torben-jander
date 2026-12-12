// Cloudflare Pages Function: GET /api/pollen
//
// Pollenflug-Gefahrenindex des Deutschen Wetterdienstes für das Teilgebiet
// „Westliches Niedersachsen/Bremen“ (Region 30, Teilregion 31): heute, morgen, übermorgen.
// Quelle: https://opendata.dwd.de/climate_environment/health/alerts/s31fg.json
// (Beschreibung: Beschreibung_pollen_s31fg.pdf im selben Ordner). Der DWD schreibt die Datei
// einmal täglich gegen 11 Uhr neu, darum 1 Stunde Cache.
//
// Stufen wie beim DWD: 0, 0-1, 1, 1-2, 2, 2-3, 3 (keine bis hohe Belastung). Alles andere,
// auch -1 („fehlender Wert“), wird als null weitergegeben und nicht angezeigt.

const UPSTREAM = 'https://opendata.dwd.de/climate_environment/health/alerts/s31fg.json';
const REGION = 30;
const PARTREGION = 31;
const CACHE_SECONDS = 60 * 60;

export const LEVELS = ['0', '0-1', '1', '1-2', '2', '2-3', '3'];
export const TYPES = ['Hasel', 'Erle', 'Esche', 'Birke', 'Graeser', 'Roggen', 'Beifuss', 'Ambrosia'];

function lvl(v) {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  return LEVELS.indexOf(s) >= 0 ? s : null;
}

// „2026-12-12 11:00 Uhr“ → „2026-12-12“ (Tag, auf den sich „heute“ bezieht)
function dayOf(s) {
  const m = /^\s*(\d{4}-\d{2}-\d{2})/.exec(String(s || ''));
  return m ? m[1] : null;
}

export function parsePollen(data) {
  if (!data || !Array.isArray(data.content)) return null;
  const day = dayOf(data.last_update);
  if (!day) return null;
  const entry = data.content.find((c) => c && c.region_id === REGION && c.partregion_id === PARTREGION);
  if (!entry || !entry.Pollen || typeof entry.Pollen !== 'object') return null;
  const pollen = {};
  let any = false;
  for (const t of TYPES) {
    const d = entry.Pollen[t];
    if (!d || typeof d !== 'object') continue;
    pollen[t] = { today: lvl(d.today), tomorrow: lvl(d.tomorrow), dayafter: lvl(d.dayafter_to) };
    if (pollen[t].today !== null || pollen[t].tomorrow !== null) any = true;
  }
  if (!any) return null;
  return {
    day,
    updated: typeof data.last_update === 'string' ? data.last_update : null,
    next: typeof data.next_update === 'string' ? data.next_update : null,
    region: entry.partregion_name || 'Westl. Niedersachsen/Bremen',
    pollen,
  };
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
  const cache = caches.default;
  const key = new Request(new URL('/api/pollen?v=1', context.request.url).toString());

  const hit = await cache.match(key);
  if (hit) return hit;

  let data;
  try {
    const r = await fetch(UPSTREAM, { headers: { 'User-Agent': 'torben-jander.me pollen', Accept: 'application/json' } });
    if (!r.ok) throw new Error('upstream ' + r.status);
    data = await r.json();
  } catch (e) {
    return json({ error: 'unavailable' }, 503, 60);
  }

  const body = parsePollen(data);
  if (!body) return json({ error: 'unavailable' }, 503, 60);
  body.source = 'Deutscher Wetterdienst';

  const res = json(body, 200, CACHE_SECONDS);
  context.waitUntil(cache.put(key, res.clone()));
  return res;
}
