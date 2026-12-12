/* Wind-Tipp auf jeder Tour-Seite.
   1. Fest: In welche Richtung führt die Runde raus, und bei welchem Wind passt sie am besten?
      Gerechnet aus der Route (gleiche Logik wie der Tour-Tipp im Fahrradwetter: Start → entferntester Punkt).
   2. Live: Der Wind gerade in Bremen (/api/wind) im Vergleich zur Runde.
   Braucht wind.js (window.TJWind). Ohne JavaScript bleibt der allgemeine Hinweis stehen. */
(function (global) {
  'use strict';

  var W = (typeof module !== 'undefined' && module.exports) ? require('./wind.js') : global.TJWind;

  // Ist das eine Runde (Ende nahe am Start) oder eine Strecke von A nach B?
  function isLoop(pts) {
    if (pts.length < 2) return true;
    var s = pts[0], e = pts[pts.length - 1], far = 0;
    for (var i = 1; i < pts.length; i++) {
      var dx = pts[i][0] - s[0], dy = pts[i][1] - s[1];
      far = Math.max(far, dx * dx + dy * dy);
    }
    if (!far) return true;
    var gx = e[0] - s[0], gy = e[1] - s[1];
    return Math.sqrt(gx * gx + gy * gy) / Math.sqrt(far) < 0.8;   // gekürzte Enden lassen auch Runden offen aussehen
  }

  // Tipp für eine Route: Richtung raus (Kompass) und welcher Wind am besten passt.
  // Runde: Wind von vorn auf dem Hinweg ist gut (heimwärts Rückenwind).
  // Strecke: Wind von hinten ist gut (schiebt die ganze Zeit).
  // Bei einer Strecke zählt die Richtung Start → Ziel. outBearing misst ab der Mitte zwischen
  // Start und Ziel, das passt nur für Runden: Bei A → B liegt diese Mitte mitten auf der Strecke,
  // und der „entfernteste Punkt“ kann dann genauso gut der Start sein (Richtung verdreht).
  function lineBearing(pts) {
    var a = pts[0], z = pts[pts.length - 1], dx = z[0] - a[0], dy = z[1] - a[1];
    if (dx * dx + dy * dy < 1) return null;
    return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;   // y nach Süden → Norden ist -y
  }

  function tourTip(d) {
    var pts = W.parsePath(d);
    if (pts.length < 2) return null;
    var loop = isLoop(pts);
    var out = loop ? W.outBearing(pts) : lineBearing(pts);
    if (out === null) return null;
    return { out: out, loop: loop, best: loop ? out : (out + 180) % 360 };
  }

  // Heute: 'calm' | 'good' | 'side' | 'bad'
  function verdict(tip, speed, gusts, windFrom) {
    if (!tip) return null;
    if (W.level(speed, gusts) <= 1) return 'calm';
    var fit = W.windFit(tip.best, windFrom);
    if (fit >= 0.5) return 'good';
    if (fit <= -0.5) return 'bad';
    return 'side';
  }

  // Kurzes Urteil für den Kopf der Tourseite: 'calm' | 'storm' | 'good' | 'side' | 'loop_bad' | 'line_bad'.
  // Gleiche Rechnung wie verdict(). Ab Stufe 5 (heftiger Wind) hilft keine Richtung mehr.
  // „Lieber andersrum“ gibt es nur bei Strecken: Eine Runde andersrum führt trotzdem in dieselbe Richtung raus.
  function todayKey(tip, speed, gusts, windFrom) {
    var v = verdict(tip, speed, gusts, windFrom);
    if (!v) return null;
    if (W.level(speed, gusts) >= 5) return 'storm';
    if (v === 'bad') return (tip.loop ? 'loop_' : 'line_') + 'bad';
    return v;
  }

  // Licht: Schaffe ich die Tour heute noch im Hellen? Gerechnet mit der echten Fahrzeit der Tour
  // (Strava, reine Bewegungszeit ohne Pausen) und Sonnenauf- und -untergang aus /api/wind (Open-Meteo).
  // nowIso und Zeiten in den Tagen: 'YYYY-MM-DDTHH:MM' Ortszeit Bremen. movingSec darf fehlen (geplante Touren).
  // Ergebnis: { kind, rise, set, back, latest, margin } – Zeiten als 'HH:MM', margin in Minuten.
  //   kind: 'ok' (jetzt los, im Hellen zurück) | 'late' (jetzt los, zurück erst nach Sonnenuntergang)
  //         | 'night' (noch vor Sonnenaufgang) | 'dark' (schon nach Sonnenuntergang, Angaben für morgen)
  //         | 'long' (Fahrzeit länger als der helle Tag) | 'sun' / 'sunDark' (ohne Fahrzeit)
  function mins(iso) { var m = /T(\d{2}):(\d{2})/.exec(iso || ''); return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null; }
  function hm(x) { x = ((x % 1440) + 1440) % 1440; var h = Math.floor(x / 60), m = x % 60; return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m; }
  function lightPlan(nowIso, days, movingSec) {
    if (!nowIso || !days || !days.length) return null;
    var today = String(nowIso).slice(0, 10), i = 0;
    for (var k = 0; k < days.length; k++) if (days[k].date === today) { i = k; break; }
    var d0 = days[i], d1 = days[i + 1];
    var now = mins(nowIso), rise = mins(d0 && d0.sunrise), set = mins(d0 && d0.sunset);
    if (now === null || rise === null || set === null) return null;
    var M = typeof movingSec === 'number' && movingSec > 0 ? Math.round(movingSec / 60) : null;
    function latestOf(r, s) { return M === null || s - M < r ? null : Math.floor((s - M) / 5) * 5; }
    if (now >= set) {
      var r1 = mins(d1 && d1.sunrise), s1 = mins(d1 && d1.sunset);
      if (r1 === null || s1 === null) return { kind: 'sunDark', set: hm(set) };
      if (M === null) return { kind: 'sunDark', rise: hm(r1), set: hm(s1) };
      var l1 = latestOf(r1, s1);
      return { kind: l1 === null ? 'long' : 'dark', tomorrow: true, rise: hm(r1), set: hm(s1), latest: l1 === null ? null : hm(l1) };
    }
    if (M === null) return { kind: 'sun', rise: hm(rise), set: hm(set) };
    var latest = latestOf(rise, set);
    if (latest === null) return { kind: 'long', rise: hm(rise), set: hm(set) };
    if (now < rise) return { kind: 'night', rise: hm(rise), set: hm(set), latest: hm(latest) };
    var back = now + M;
    if (back <= set) return { kind: 'ok', set: hm(set), back: hm(back), latest: now < latest ? hm(latest) : null, margin: set - back };
    return { kind: 'late', set: hm(set), back: hm(back), margin: back - set };
  }

  var api = { isLoop: isLoop, lineBearing: lineBearing, tourTip: tourTip, verdict: verdict, todayKey: todayKey, lightPlan: lightPlan };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  var box = document.querySelector('[data-tw]');
  var cfgEl = document.getElementById('tw-cfg');
  var today = document.querySelector('[data-tw-today]');
  if (!box || !cfgEl || !W) return;
  var c;
  try { c = JSON.parse(cfgEl.textContent); } catch (e) { return; }
  var tip = tourTip(c.d);
  if (!tip) return;

  function fill(str) {
    var args = Array.prototype.slice.call(arguments, 1), i = 0;
    return String(str).replace(/%s/g, function (m) { return i < args.length ? args[i++] : m; });
  }
  var idx = W.dirIndex;

  var st = box.querySelector('[data-tw-static]');
  if (st) st.textContent = tip.loop
    ? fill(c.loop, c.to[idx(tip.out)], c.wind[idx(tip.best)])
    : fill(c.line, c.to[idx(tip.out)], c.wind[idx(tip.best)]);

  var now = box.querySelector('[data-tw-now]');
  var lightBox = document.querySelector('[data-tl]');
  if (!(now || today || lightBox) || !global.fetch) return;

  function berlinNow() {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(' ', 'T');
    } catch (e) { return null; }
  }
  function dur(m) {
    var h = Math.floor(m / 60), r = m % 60;
    return h ? fill(c.light.hmin, h, r) : fill(c.light.min, r);
  }
  // Seitenleiste: Licht heute
  function fillLight(w) {
    var L = c.light;
    if (!lightBox || !L) return;
    var p = lightPlan(berlinNow(), w.days, c.moving);
    if (!p) return;
    var at = tip.loop ? L.back : L.arrive, t;
    if (p.kind === 'ok') t = fill(L.ok, fill(at, p.back), dur(p.margin), p.set) + (p.latest ? ' ' + fill(L.latest, p.latest) : '');
    else if (p.kind === 'late') t = fill(L.late, fill(at, p.back), dur(p.margin), p.set);
    else if (p.kind === 'night') t = fill(L.night, p.rise, p.set) + ' ' + fill(L.latest, p.latest);
    else if (p.kind === 'dark') t = fill(L.dark, p.rise, p.set) + (p.latest ? ' ' + fill(L.latest, p.latest) : '');
    else if (p.kind === 'long') t = fill(p.tomorrow ? L.longTomorrow : L.long, c.duration, p.rise, p.set);
    else if (p.kind === 'sun') t = fill(L.sun, p.set);
    else if (p.kind === 'sunDark') t = p.rise ? fill(L.sunDark, p.rise, p.set) : fill(L.sunGone, p.set);
    lightBox.querySelector('[data-tl-txt]').textContent = t;
    lightBox.className = 'ts-light is-' + p.kind;
    lightBox.hidden = false;
  }

  // Kopf der Tourseite: Urteil, Wind in echten Zahlen, Regen in den nächsten Stunden.
  function fillToday(w) {
    var t = c.today;
    if (!today || !t) return;
    var k = todayKey(tip, w.speed, w.gusts, w.dir);
    if (!k) return;
    var parts = [k === 'calm' ? fill(t.wind_calm, w.speed) : fill(t.wind, c.wind[idx(w.dir)], w.speed)];
    if (W.rainState) {
      var r = W.rainState(w.rain, w.hours);
      var h = r.hour && /T(\d{2}:\d{2})/.exec(r.hour);
      if (r.kind === 'now' || r.kind === 'stays' || r.kind === 'dryFrom') parts.push(t.rain_now);
      else if (r.kind === 'from' && h) parts.push(fill(t.rain_from, h[1]));
      else if (r.kind === 'dry') parts.push(t.dry);
    }
    today.querySelector('[data-tt-h]').textContent = t[k];
    today.querySelector('[data-tt-txt]').textContent = parts.join(' ');
    today.className = 'th-today is-' + k.replace(/^(loop|line)_/, '');
    today.hidden = false;
  }
  // Holt den Wind beim Öffnen, bleibt die Seite offen alle 10 Minuten neu,
  // und sofort, wenn man nach mehr als 10 Minuten in den Tab zurückkommt.
  var last = 0, EVERY = 10 * 60 * 1000;
  function load() {
  last = Date.now();
  fetch('/api/wind', { headers: { Accept: 'application/json' }, cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (w) {
      if (!w || typeof w.speed !== 'number' || typeof w.dir !== 'number') return;
      fillToday(w);
      fillLight(w);
      if (!now) return;
      var v = verdict(tip, w.speed, w.gusts, w.dir);
      if (!v) return;
      var key = v === 'calm' ? 'calm' : (tip.loop ? 'loop_' : 'line_') + v;
      var txt = v === 'calm' ? fill(c.now[key], w.speed) : fill(c.now[key], c.wind[idx(w.dir)], w.speed);
      now.querySelector('[data-tw-txt]').textContent = txt;
      var t = /T(\d{2}:\d{2})/.exec(w.time || '');
      var s = now.querySelector('[data-tw-stand]');
      if (s && t) s.textContent = fill(c.stand, t[1]);
      now.className = 'ts-wind-now is-' + v;
      now.hidden = false;
    })
    .catch(function () {});
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, EVERY);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - last > EVERY) load();
  });
})(typeof window !== 'undefined' ? window : this);
