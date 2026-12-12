/* Wochenend-Vorschau auf /wetter/: Samstag oder Sonntag, und welche Runde in welche Richtung?
   Erscheint von Donnerstag bis Sonntag (weiter voraus ist die Vorhersage zu unsicher).
   Daten: /api/forecast (Open-Meteo, stündlich). Rechnung wie Tour des Tages (tourday.js) und Planer (planer.js):
   Fahrfenster 8 Uhr bis Sonnenuntergang, Tour nach Wind auf der zweiten Hälfte, Tage nach Regen, Wind und Kälte.
   Ohne Vorhersage bleibt der Abschnitt verborgen. Braucht wind.js, tourday.js, planer.js. */
(function (global) {
  'use strict';

  var node = typeof module !== 'undefined' && module.exports;
  var W = node ? require('./wind.js') : global.TJWind;
  var TD = node ? require('./tourday.js') : global.TJTourDay;
  var PL = node ? require('./planer.js') : global.TJPlan;

  function wd(date) { var p = String(date).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }

  // Welche Wochenendtage? Do/Fr: Sa + So. Sa: Sa (wenn noch 2 Fahrstunden) + So. So: So (wenn noch 2 Fahrstunden).
  function weekendDays(days, nowIso) {
    var today = String(nowIso || '').slice(0, 10), w = wd(today);
    if (!today || [4, 5, 6, 0].indexOf(w) < 0) return [];
    return (days || []).filter(function (d) {
      var x = wd(d.date);
      if (x !== 6 && x !== 0) return false;
      if (d.date < today) return false;
      if (w === 0 && x === 6) return false;
      if (d.date === today) { var win = TD.dayWindow(d, nowIso); return win.to - win.from >= 2; }
      return d.date > today && (Date.parse(d.date) - Date.parse(today)) / 864e5 <= 3;
    }).slice(0, 2);
  }

  // Ein Tag: Fenster, Zusammenfassung, Punkte (kleiner = besser) und Tour
  function judgeDay(fc, day, nowIso, tours) {
    var win = TD.dayWindow(day, nowIso);
    var hs = TD.windowHours(fc.hours, day.date, win);
    if (hs.length < 2) return null;
    var s = PL.summarize(hs, day, win.from, win.to);
    if (!s) return null;
    var wetFrom = null;
    for (var i = 0; i < hs.length; i++) if (W.isWet(hs[i])) { wetFrom = hs[i].t; break; }
    var wetHours = hs.filter(W.isWet).length;
    return { date: day.date, win: win, s: s, wetFrom: wetFrom, wetHours: wetHours, score: PL.score(s),
             pick: TD.pickTour(tours, hs, TD.dayNumber(day.date)) };
  }

  // Vergleich zweier Tage: { best: 0|1|null, reasons: ['dry','wind','warm'] }
  function compare(a, b) {
    if (!a || !b) return { best: a ? 0 : b ? 1 : null, reasons: [] };
    var diff = a.score - b.score;
    if (Math.abs(diff) < 8) return { best: null, reasons: [] };
    var g = diff < 0 ? a : b, o = diff < 0 ? b : a, r = [];
    if (g.wetHours < o.wetHours && (o.wetHours - g.wetHours) >= 2) r.push(g.wetHours === 0 ? 'dry' : 'drier');
    if ((o.s.speed || 0) - (g.s.speed || 0) >= 5) r.push('wind');
    var gf = typeof g.s.feelsMin === 'number' ? g.s.feelsMin : null, of = typeof o.s.feelsMin === 'number' ? o.s.feelsMin : null;
    if (gf !== null && of !== null && gf - of >= 3) r.push('warm');
    return { best: diff < 0 ? 0 : 1, reasons: r };
  }

  var api = { weekendDays: weekendDays, judgeDay: judgeDay, compare: compare };
  if (node) { module.exports = api; return; }

  /* ── Darstellung ──────────────────────────────────────────────────────────── */
  var sec = document.getElementById('wochenende');
  var cfgEl = document.getElementById('wk-cfg');
  if (!sec || !cfgEl || !W || !TD || !PL || !W.parsePath || !global.fetch) return;
  var c;
  try { c = JSON.parse(cfgEl.textContent); } catch (e) { return; }
  var lang = document.documentElement.lang || 'de';

  function fill(str) {
    var args = Array.prototype.slice.call(arguments, 1), i = 0;
    return String(str).replace(/%s/g, function (m) { return i < args.length ? args[i++] : m; });
  }
  function pad(h) { return (h < 10 ? '0' : '') + h; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function dayName(date) {
    var p = date.split('-');
    return new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])));
  }
  function nowIso() {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(' ', 'T');
    } catch (e) { return null; }
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function tourLine(box, j) {
    var p = j.pick;
    if (!p) return;
    if (p.kind === 'storm') { box.appendChild(el('p', 'wk-tour', c.storm)); return; }
    var line = el('p', 'wk-tour');
    line.appendChild(el('span', 'wk-k', c.tourK + ' '));
    var a = el('a', null, p.tour.title + ' (' + p.tour.km + ' km)');
    a.href = p.tour.url;
    if (/^https?:/.test(p.tour.url)) { a.target = '_blank'; a.rel = 'noopener'; }
    line.appendChild(a);
    var why;
    if (p.kind === 'calm') why = c.calm;
    else {
      var out = W.outBearing(W.parsePath(p.tour.d));
      var comp = p.stats ? p.stats.second.component : 0;
      why = out === null ? '' : comp < -0.15 ? fill(c.dirTail, c.to[W.dirIndex(out)]) : fill(c.dirOut, c.to[W.dirIndex(out)]);
    }
    if (why) line.appendChild(document.createTextNode(' · ' + why));
    box.appendChild(line);
  }

  function card(j, isBest) {
    var s = j.s, li = el('li', 'wk-day' + (isBest ? ' is-best' : ''));
    var head = el('p', 'wk-h');
    head.appendChild(el('strong', null, cap(dayName(j.date))));
    head.appendChild(el('span', 'wk-win mono', fill(c.window, pad(j.win.from), pad(j.win.to))));
    if (isBest) head.appendChild(el('span', 'wk-best mono', c.best));
    li.appendChild(head);
    var facts = el('ul', 'wk-facts');
    var wind = s.dir === null ? fill(c.windVar, s.speed) : fill(c.wind, c.dirs[W.dirIndex(s.dir)], s.speed);
    if (s.gusts) wind += ' · ' + fill(c.gusts, s.gusts);
    facts.appendChild(el('li', null, wind));
    facts.appendChild(el('li', null, j.wetFrom ? fill(c.rainFrom, String(j.wetFrom).slice(11, 13), s.rainProb || 0) : fill(c.dry, s.rainProb || 0)));
    if (s.tempMin !== null) facts.appendChild(el('li', null, fill(s.tempMin === s.tempMax ? c.temp1 : c.temp, s.tempMin, s.tempMax) + (s.feelsMin !== null && s.feelsMin < s.tempMin ? ' · ' + fill(c.feels, s.feelsMin) : '')));
    li.appendChild(facts);
    tourLine(li, j);
    return li;
  }

  fetch('/api/forecast', { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (fc) {
      if (!fc || !Array.isArray(fc.hours) || !Array.isArray(fc.days)) return;
      var n = nowIso();
      var js = weekendDays(fc.days, n).map(function (d) { return judgeDay(fc, d, n, c.tours); }).filter(Boolean);
      if (!js.length) return;
      var cmp = js.length === 2 ? compare(js[0], js[1]) : { best: null, reasons: [] };
      var say;
      if (js.length === 1) say = fill(c.only, cap(dayName(js[0].date)));
      else if (cmp.best === null) say = c.similar;
      else {
        var rs = cmp.reasons.map(function (k) { return c.reasons[k]; });
        say = fill(c.better, cap(dayName(js[cmp.best].date)), rs.length ? rs.join(', ') : c.reasons.overall);
      }
      sec.querySelector('.wk-say').textContent = say;
      var list = sec.querySelector('.wk-days');
      list.textContent = '';
      js.forEach(function (j, i) { list.appendChild(card(j, cmp.best === i)); });
      sec.hidden = false;
    })
    .catch(function () {});
})(typeof window !== 'undefined' ? window : this);
