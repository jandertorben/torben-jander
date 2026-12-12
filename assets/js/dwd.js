/* Amtliche Hinweise vom Deutschen Wetterdienst.
   1. Wetterwarnungen (/api/warnungen, functions/api/warnungen.js): auf /wetter/ als eigener Abschnitt
      (auch „keine Warnung“ wird gesagt), auf Tourseiten nur, wenn es eine Warnung gibt.
   2. Pollenflug (/api/pollen, functions/api/pollen.js): eine Zeile auf /wetter/.
   Kommt der DWD nicht, sagt die Seite das und verlinkt die DWD-Seite. Sie behauptet dann nie „keine Warnung“.
   Texte kommen aus #dwd-cfg (DE/EN). Der DWD liefert die Warntexte auf Deutsch: Auf Englisch zeigt die Seite
   Ereignis, Stufe, Zeit und Orte übersetzt und verweist für den Wortlaut auf den DWD. */
(function (global) {
  'use strict';

  /* ── Reine Funktionen (auch in Tests nutzbar) ──────────────────────────────── */

  // Ereignis auf Englisch. Reihenfolge zählt: „GEWITTER mit STURMBÖEN“ ist ein Gewitter.
  var EN = [
    [/GEWITTER/, 'Thunderstorms'], [/ORKAN/, 'Hurricane-force gusts'], [/STURM/, 'Gale-force gusts'],
    [/BÖEN|BOEEN|WIND/, 'Wind gusts'], [/GLATTEIS/, 'Black ice'], [/GLÄTTE|GLAETTE/, 'Icy roads'],
    [/FROST/, 'Frost'], [/NEBEL/, 'Fog'], [/SCHNEEVERWEH/, 'Drifting snow'], [/SCHNEE/, 'Snow'],
    [/HAGEL/, 'Hail'], [/STARKREGEN|DAUERREGEN|REGEN/, 'Heavy rain'], [/TAUWETTER/, 'Thaw'],
    [/HITZE/, 'Heat'], [/UV/, 'UV radiation']
  ];
  function eventEn(ev) {
    var s = String(ev || '').toUpperCase();
    for (var i = 0; i < EN.length; i++) if (EN[i][0].test(s)) return EN[i][1];
    return null;
  }

  // „Amtliche WARNUNG vor LEICHTEM SCHNEEFALL“ → „Amtliche Warnung vor leichtem Schneefall“.
  // Der DWD schreibt das Ereignis in Versalien. In einer Folge von Versalwörtern ist das letzte das Hauptwort
  // (groß), die davor sind Eigenschaftswörter (klein). Kurze Kürzel wie „UV“ bleiben stehen.
  var CAPS = /[A-ZÄÖÜẞ]{3,}(?:-[A-ZÄÖÜẞ]{3,})*(?:\s+[A-ZÄÖÜẞ]{3,}(?:-[A-ZÄÖÜẞ]{3,})*)*/g;
  function pretty(s) {
    return String(s || '').replace(CAPS, function (seq) {
      var words = seq.split(/\s+/);
      return words.map(function (w, i) {
        var low = w.toLowerCase();
        return i === words.length - 1 ? low.charAt(0).toUpperCase() + low.slice(1) : low;
      }).join(' ');
    }).replace(/\s+/g, ' ').trim();
  }

  // Zeit in Berlin: { day: 'YYYY-MM-DD', hm: 'HH:MM', wd: 'Sa.' }
  function berlin(iso, locale) {
    var d = new Date(iso);
    if (!isFinite(d)) return null;
    var o = { timeZone: 'Europe/Berlin' };
    try {
      var day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
      var hm = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
      var wd = new Intl.DateTimeFormat(locale || 'de-DE', { timeZone: o.timeZone, weekday: 'short' }).format(d);
      return { day: day, hm: hm, wd: wd };
    } catch (e) { return null; }
  }

  // Zeitraum einer Warnung als kurzer Text. t: Textbausteine aus der Konfiguration.
  function whenText(w, nowMs, t, locale) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var a = w.onset ? berlin(w.onset, locale) : null, z = w.expires ? berlin(w.expires, locale) : null;
    var today = berlin(new Date(now).toISOString(), locale);
    function lab(x) { return x.day === (today && today.day) ? fill(t.today, x.hm) : fill(t.day, x.wd, x.hm); }
    var started = !w.onset || Date.parse(w.onset) <= now;
    if (started) return z ? fill(t.until, lab(z)) : t.open;
    if (!z) return fill(t.from, lab(a));
    if (a.day === z.day) return fill(t.range, lab(a), z.hm);
    return fill(t.range, lab(a), lab(z));
  }

  // Orte kurz: „Bremen, Weyhe, Stuhr und 4 weitere“
  function placesText(places, t, max) {
    var p = places || [], n = max || 3;
    if (p.length <= n + 1) return p.join(', ');
    return fill(t.more, p.slice(0, n).join(', '), p.length - n);
  }

  // Pollen: Welche Spalte ist „heute“? Der DWD schreibt die Datei gegen 11 Uhr.
  // Vorher gilt noch die Datei von gestern, dort ist „morgen“ der heutige Tag.
  function pollenDays(p, todayIso) {
    if (!p || !p.day || !todayIso) return null;
    var diff = Math.round((Date.parse(todayIso + 'T12:00:00Z') - Date.parse(p.day + 'T12:00:00Z')) / 864e5);
    if (diff === 0) return ['today', 'tomorrow'];
    if (diff === 1) return ['tomorrow', 'dayafter'];
    if (diff === 2) return ['dayafter', null];
    return null;
  }

  var ORDER = ['0', '0-1', '1', '1-2', '2', '2-3', '3'];
  // Belastete Pollenarten eines Tages, stärkste zuerst: [{type, level}]
  function pollenOf(p, col) {
    if (!p || !col) return null;
    var out = [], seen = false;
    Object.keys(p.pollen || {}).forEach(function (k) {
      var v = p.pollen[k][col];
      if (v === null || v === undefined) return;
      seen = true;
      if (v !== '0') out.push({ type: k, level: v });
    });
    if (!seen) return null;
    return out.sort(function (a, b) { return ORDER.indexOf(b.level) - ORDER.indexOf(a.level); });
  }

  function fill(str) {
    var args = Array.prototype.slice.call(arguments, 1), i = 0;
    return String(str).replace(/%s/g, function (m) { return i < args.length ? args[i++] : m; });
  }

  var api = { eventEn: eventEn, pretty: pretty, whenText: whenText, placesText: placesText, pollenDays: pollenDays, pollenOf: pollenOf, berlin: berlin };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  global.TJDwd = api;

  /* ── Darstellung ──────────────────────────────────────────────────────────── */
  var cfgEl = document.getElementById('dwd-cfg');
  if (!cfgEl || !global.fetch) return;
  var c;
  try { c = JSON.parse(cfgEl.textContent); } catch (e) { return; }
  var en = c.lang === 'en', locale = en ? 'en-GB' : 'de-DE';
  var sec = document.getElementById('dwd');            // /wetter/
  var head = document.querySelector('[data-dwd-tour]'); // Tourseite

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function title(w) {
    if (en) return (eventEn(w.event) || pretty(w.event)) + ' · ' + c.levels[w.level - 1];
    return pretty(w.headline || w.event) ;
  }

  function renderSection(data) {
    var list = sec.querySelector('[data-dwd-list]'), none = sec.querySelector('[data-dwd-none]');
    var fail = sec.querySelector('[data-dwd-fail]'), stand = sec.querySelector('[data-dwd-stand]');
    list.textContent = '';
    if (!data) {
      fail.hidden = false; none.hidden = true; list.hidden = true;
      if (stand) stand.textContent = '';
      sec.className = 'dwd is-fail'; sec.hidden = false; return;
    }
    fail.hidden = true;
    var ws = data.warnings || [];
    none.hidden = ws.length > 0;
    list.hidden = !ws.length;
    ws.forEach(function (w) {
      var li = el('li', 'dwd-w is-l' + w.level);
      var top = el('p', 'dwd-w-top');
      top.appendChild(el('span', 'dwd-lv mono', fill(c.levelK, w.level)));
      top.appendChild(el('strong', 'dwd-w-h', title(w)));
      li.appendChild(top);
      var meta = el('p', 'dwd-w-meta mono', whenText(w, Date.now(), c.when, locale) + (w.places.length ? ' · ' + placesText(w.places, c, 6) : ''));
      li.appendChild(meta);
      if (!en && (w.description || w.instruction)) {
        var det = el('details', 'dwd-w-det');
        det.appendChild(el('summary', null, c.details));
        if (w.description) det.appendChild(el('p', null, w.description));
        if (w.instruction) det.appendChild(el('p', 'dwd-w-ins', w.instruction));
        li.appendChild(det);
      }
      list.appendChild(li);
    });
    var b = data.time ? berlin(data.time, locale) : null;
    if (stand) stand.textContent = b ? fill(c.stand, b.hm) + ' · ' : '';
    sec.className = 'dwd' + (ws.length ? ' is-l' + ws[0].level : '');
    sec.hidden = false;
  }

  function renderHead(data) {
    var ws = data && data.warnings || [];
    if (!ws.length) { head.hidden = true; return; }
    var w = ws[0];
    head.querySelector('[data-dwd-h]').textContent = title(w);
    var txt = whenText(w, Date.now(), c.when, locale) + (w.places.length ? ' · ' + placesText(w.places, c, 2) : '');
    if (ws.length > 1) txt += ' · ' + (ws.length === 2 ? c.plus1 : fill(c.plus, ws.length - 1));
    head.querySelector('[data-dwd-txt]').textContent = txt;
    head.className = 'th-warn is-l' + w.level;
    head.hidden = false;
  }

  function loadWarnings() {
    fetch('/api/warnungen', { headers: { Accept: 'application/json' }, cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var ok = d && Array.isArray(d.warnings) ? d : null;
        if (sec) renderSection(ok);
        if (head) renderHead(ok);
      })
      .catch(function () { if (sec) renderSection(null); });
  }

  function loadPollen() {
    var line = sec && sec.querySelector('[data-dwd-pollen]');
    if (!line) return;
    fetch('/api/pollen', { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        var b = berlin(new Date().toISOString(), locale);
        var cols = pollenDays(p, b && b.day);
        if (!cols) return;
        function day(col) {
          var list = pollenOf(p, col);
          if (!list) return null;
          if (!list.length) return c.pollen.none;
          return list.map(function (x) { return c.pollen.types[x.type] + ' ' + c.pollen.levels[ORDER.indexOf(x.level)]; }).join(', ');
        }
        var t = day(cols[0]);
        if (t === null) return;
        var m = cols[1] ? day(cols[1]) : null;
        line.querySelector('[data-dwd-pollen-t]').textContent = fill(c.pollen.today, t) + (m !== null ? ' ' + fill(c.pollen.tomorrow, m) : '');
        var u = /(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/.exec(p.updated || '');
        line.querySelector('[data-dwd-pollen-s]').textContent = u ? fill(c.pollen.stand, u[3] + '.' + u[2] + '.', u[4]) : '';
        line.hidden = false;
      })
      .catch(function () {});
  }

  if (sec || head) {
    loadWarnings();
    // Warnlage ändert sich: offene Seite alle 10 Minuten neu, beim Zurückkommen in den Tab sofort
    var last = Date.now(), EVERY = 10 * 60 * 1000;
    setInterval(function () { if (!document.hidden) { last = Date.now(); loadWarnings(); } }, EVERY);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && Date.now() - last > EVERY) { last = Date.now(); loadWarnings(); }
    });
  }
  loadPollen();
})(typeof window !== 'undefined' ? window : this);
