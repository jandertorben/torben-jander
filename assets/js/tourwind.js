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

  var api = { isLoop: isLoop, lineBearing: lineBearing, tourTip: tourTip, verdict: verdict, todayKey: todayKey };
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
  if (!(now || today) || !global.fetch) return;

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
