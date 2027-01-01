/* Tour des Tages (Startseite und /wetter/).
   Legt die stündliche Windvorhersage für Bremen (/api/forecast, Open-Meteo) auf alle Runden aus
   tour-pool.html und nimmt die, bei der der Wind auf der zweiten Hälfte am meisten hilft.
   Gleiche Rechnung wie der Tour-Tipp im Planer (TJWind.routeWind), nur über die Fahrstunden des Tages
   gemittelt, gewichtet nach Windstärke. Dreht der Wind im Lauf des Tages, zählt das also mit.
   Rückfall: Kommt die Vorhersage nicht, rechnet die Karte mit dem aktuellen Wind (/api/wind) und sagt das.
   Kommt gar nichts, bleibt der Hinweis aus dem HTML stehen (mit Link zu allen Touren). Nichts wird geschätzt,
   was nicht aus den Daten kommt. Braucht wind.js (window.TJWind). */
(function (global) {
  'use strict';

  var W = (typeof module !== 'undefined' && module.exports) ? require('./wind.js') : global.TJWind;

  function has(n) { return typeof n === 'number' && isFinite(n); }
  function hourOf(t) { return parseInt(String(t).slice(11, 13), 10); }

  // Fahrfenster für einen Tag: 8 Uhr (heute ab der nächsten vollen Stunde) bis Sonnenuntergang, höchstens 18 Uhr.
  function dayWindow(day, nowIso) {
    var end = 18;
    if (day && day.sunset) {
      var sh = hourOf(day.sunset), sm = parseInt(String(day.sunset).slice(14, 16), 10) || 0;
      if (isFinite(sh)) end = Math.min(18, sh + (sm >= 30 ? 1 : 0));
    }
    var start = 8;
    if (nowIso && day && String(nowIso).slice(0, 10) === day.date) start = Math.max(8, hourOf(nowIso) + 1);
    return { from: start, to: end };
  }

  // Welcher Tag? Heute, solange noch mindestens zwei Fahrstunden bleiben, sonst morgen.
  function pickDay(days, nowIso) {
    var today = nowIso ? String(nowIso).slice(0, 10) : (days[0] && days[0].date);
    for (var i = 0; i < days.length; i++) {
      if (days[i].date !== today) continue;
      var w = dayWindow(days[i], nowIso);
      if (w.to - w.from >= 2) return { index: i, which: 'today', win: w };
      if (days[i + 1]) return { index: i + 1, which: 'tomorrow', win: dayWindow(days[i + 1], null) };
      return null;
    }
    return days[0] ? { index: 0, which: 'today', win: dayWindow(days[0], nowIso) } : null;
  }

  function windowHours(hours, date, win) {
    return (hours || []).filter(function (h) {
      if (String(h.t).slice(0, 10) !== date) return false;
      var x = hourOf(h.t);
      return x >= win.from && x < win.to && has(h.speed) && has(h.dir);
    });
  }

  // Kern: Stunden mit Wind → Tour des Tages.
  // Ergebnis: { kind: 'pick'|'calm'|'storm', tour, stats, alts, speed, gusts, dir (null = wechselnd), wetFrom }
  function pickTour(tours, hours, dayNumber) {
    var hs = (hours || []).filter(function (h) { return h && has(h.speed) && has(h.dir); });
    if (!hs.length || !tours || !tours.length) return null;
    // Nur Runden, die in Bremen anfangen und enden. Strecken von A nach B (Harpstedt hin/zurück)
    // bräuchten eine Anreise und kommen nur zum Zug, wenn es gar keine Runde gibt.
    var loops = tours.filter(function (t) { return isLoop(t.d); });
    if (loops.length) tours = loops;
    var sum = 0, gust = 0, x = 0, y = 0, wsum = 0;
    hs.forEach(function (h) {
      var s = Math.max(h.speed, 1);
      sum += h.speed; wsum += s;
      gust = Math.max(gust, has(h.gusts) ? h.gusts : 0);
      x += s * Math.sin(h.dir * Math.PI / 180); y += s * Math.cos(h.dir * Math.PI / 180);
    });
    var speed = Math.round(sum / hs.length);
    var steady = Math.sqrt(x * x + y * y) / wsum;                 // 1 = immer dieselbe Richtung
    var dir = steady >= 0.6 ? Math.round((Math.atan2(x, y) * 180 / Math.PI + 360) % 360) : null;
    var wetFrom = null;
    for (var i = 0; i < hs.length; i++) if (W.isWet(hs[i])) { wetFrom = hs[i].t; break; }
    var lv = W.level(speed, gust);
    var base = { speed: speed, gusts: gust || null, dir: dir, level: lv, wetFrom: wetFrom, hours: hs.length };

    if (lv >= 5) { base.kind = 'storm'; return base; }
    if (lv <= 1) {
      // Kaum Wind: Die Richtung entscheidet nichts. Ehrlich so benannt, Vorschlag reihum nach Datum.
      base.kind = 'calm';
      base.tour = tours[((dayNumber || 0) % tours.length + tours.length) % tours.length];
      return base;
    }

    function zero() { return { head: 0, side: 0, tail: 0, component: 0, load: 0 }; }
    var ranked = tours.map(function (t) {
      var acc = { first: zero(), second: zero(), score: 0 }, ok = 0, ws = 0;
      hs.forEach(function (h) {
        var r = W.routeWind(t.d, h.dir);
        if (!r) return;
        var k = Math.max(h.speed, 1);
        ['first', 'second'].forEach(function (half) {
          Object.keys(acc[half]).forEach(function (f) { acc[half][f] += k * r[half][f]; });
        });
        acc.score += k * r.score; ws += k; ok++;
      });
      if (!ok) return null;
      ['first', 'second'].forEach(function (half) {
        Object.keys(acc[half]).forEach(function (f) { acc[half][f] /= ws; });
      });
      acc.score /= ws;
      return { t: t, wind: acc };
    }).filter(Boolean).sort(function (a, b) { return a.wind.score - b.wind.score; });
    if (!ranked.length) return null;

    // Passen mehrere Runden ähnlich gut (Rückenwind auf der zweiten Hälfte, kaum schlechter als die beste),
    // wechseln sie sich täglich ab. Sonst stünde bei Westwind tagelang dieselbe Runde da.
    var good = ranked.filter(function (r) { return r.wind.second.component < -0.15 && r.wind.score - ranked[0].wind.score <= 0.15; });
    var win = good.length > 1 ? good[((dayNumber || 0) % good.length + good.length) % good.length] : ranked[0];

    base.kind = 'pick';
    base.tour = win.t;
    base.stats = win.wind;
    base.alts = ranked.filter(function (r) { return r !== win; }).slice(0, 2).map(function (r) { return r.t; });
    return base;
  }

  // Runde oder Strecke von A nach B? Gleiche Regel wie isLoop() in tourwind.js (dort nur auf Tourseiten geladen).
  function isLoop(d) {
    var pts = W.parsePath(d);
    if (pts.length < 2) return true;
    var s = pts[0], e = pts[pts.length - 1], far = 0;
    for (var i = 1; i < pts.length; i++) {
      var dx = pts[i][0] - s[0], dy = pts[i][1] - s[1];
      far = Math.max(far, dx * dx + dy * dy);
    }
    if (!far) return true;
    var gx = e[0] - s[0], gy = e[1] - s[1];
    return Math.sqrt(gx * gx + gy * gy) / Math.sqrt(far) < 0.8;
  }

  function dayNumber(date) {
    var p = String(date || '').split('-');
    return p.length === 3 ? Math.floor(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5) : 0;
  }

  var api = { isLoop: isLoop, dayWindow: dayWindow, pickDay: pickDay, windowHours: windowHours, pickTour: pickTour, dayNumber: dayNumber };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  global.TJTourDay = api;

  /* ── Darstellung ──────────────────────────────────────────────────────────── */
  var sec = document.getElementById('tour-des-tages');
  var cfgEl = document.getElementById('td-cfg');
  if (!sec || !cfgEl || !W || !W.tipCard || !global.fetch) return;
  var c;
  try { c = JSON.parse(cfgEl.textContent); } catch (e) { return; }

  function $(s) { return sec.querySelector(s); }
  function fill(str) {
    var args = Array.prototype.slice.call(arguments, 1), i = 0;
    return String(str).replace(/%s/g, function (m) { return i < args.length ? args[i++] : m; });
  }
  function pad(h) { return (h < 10 ? '0' : '') + h; }
  function nowIso() {
    try {
      var n = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
      return n.replace(' ', 'T');
    } catch (e) { return null; }
  }

  function why(r) {
    if (r.kind === 'calm') return fill(c.calm, r.speed);
    if (!isLoop(r.tour.d)) {
      var all = (r.stats.first.component + r.stats.second.component) / 2;
      if (all < -0.15) return c.whyLine;
    }
    var comp = r.stats.second.component;
    return comp < -0.15 ? c.whyTail : comp > 0.15 ? c.whyHead : c.whyMixed;
  }

  function render(r, when, note) {
    var card = $('.tip-card');
    var tc = { toursUrl: c.toursUrl, toursAll: c.toursAll, tipGpx: c.tipGpx, tipOpen: c.tipOpen,
               windCompare: { halves: c.halves, types: c.types, note: note } };
    if (r.kind === 'storm') W.tipCard(card, null, c.strong, tc);
    else W.tipCard(card, r.tour, why(r), tc, r.kind === 'pick' ? r.stats : null);

    // Grundlage in echten Zahlen: Zeitfenster, Wind, Böen, Regen
    var parts = [r.dir === null ? fill(c.windVar, r.speed) : fill(c.wind, c.dirs[W.dirIndex(r.dir)], r.speed)];
    if (r.gusts) parts.push(fill(c.gusts, r.gusts));
    if (r.wetFrom) parts.push(fill(c.rain, String(r.wetFrom).slice(11, 13)));
    else parts.push(c.dry);
    $('.td-when').textContent = when;
    $('.td-basis').textContent = parts.join(' · ');

    var alt = $('.td-alt');
    alt.textContent = '';
    if (r.kind === 'pick' && r.alts && r.alts.length) {
      alt.appendChild(document.createTextNode(c.alternatives + ' '));
      r.alts.forEach(function (t, i) {
        if (i) alt.appendChild(document.createTextNode(' · '));
        var a = document.createElement('a'); a.href = t.url; a.textContent = t.title + ' (' + t.km + ' km)';
        if (/^https?:/.test(t.url)) { a.target = '_blank'; a.rel = 'noopener'; }
        alt.appendChild(a);
      });
    }
    alt.hidden = !alt.firstChild;
    $('.td-live').hidden = false;
    $('.td-fallback').hidden = true;
    sec.dataset.kind = r.kind;
  }

  function fromNow() {
    // Rückfall: aktueller Wind statt Tagesvorhersage
    return fetch('/api/wind', { headers: { Accept: 'application/json' }, cache: 'no-cache' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (w) {
        if (!w || !has(w.speed) || !has(w.dir)) return;
        var h = { t: w.time || '', speed: w.speed, gusts: w.gusts, dir: w.dir, rain: w.rain, rainProb: null };
        var r = pickTour(c.tours, [h], dayNumber((w.time || '').slice(0, 10)));
        if (!r) return;
        // Regen: nur was die Daten der nächsten Stunden hergeben
        var st = W.rainState(w.rain, w.hours);
        r.wetFrom = st.kind === 'from' ? st.hour : (st.kind === 'dry' ? null : h.t);
        var t = /T(\d{2}:\d{2})/.exec(w.time || '');
        render(r, fill(c.whenNow, t ? t[1] : ''), c.noteNow);
      })
      .catch(function () {});
  }

  fetch('/api/forecast', { headers: { Accept: 'application/json' } })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (fc) {
      if (!fc || !Array.isArray(fc.hours) || !Array.isArray(fc.days)) return fromNow();
      var d = pickDay(fc.days, nowIso());
      if (!d) return fromNow();
      var day = fc.days[d.index];
      var hs = windowHours(fc.hours, day.date, d.win);
      var r = pickTour(c.tours, hs, dayNumber(day.date));
      if (!r) return fromNow();
      var when = fill(d.which === 'today' ? c.whenToday : c.whenTomorrow, pad(d.win.from), pad(d.win.to));
      render(r, when, fill(c.note, pad(d.win.from), pad(d.win.to)));
    })
    .catch(fromNow);
})(typeof window !== 'undefined' ? window : this);
