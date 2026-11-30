(function () {
  'use strict';
  var host = document.querySelector('[data-journal-magazine]');
  if (host) {
    var filter = host.querySelector('[data-journal-filter]');
    var cards = Array.from(host.querySelectorAll('.jg-item'));
    var options = filter.querySelector('[data-journal-options]');
    var count = filter.querySelector('[data-journal-count]');
    var more = host.querySelector('[data-journal-more]');
    var featuredList = host.querySelector('[data-journal-featured] .jg');
    var gridList = host.querySelector('[data-journal-grid] .jg');
    var rest = host.querySelector('[data-journal-rest]');
    var active = '', expanded = false;
    var labels = new Map();
    cards.forEach(function (item) {
      var label = item.dataset.journalCategory;
      if (label) labels.set(label.toLocaleLowerCase(),label);
    });
    function render() {
      var matches = cards.filter(function (item) {
        return !active || (item.dataset.journalCategory || '').toLocaleLowerCase() === active;
      });
      var visible = !active && !expanded ? matches.slice(0,6) : matches;
      cards.forEach(function (item) {
        var show = visible.indexOf(item) !== -1;
        item.hidden = !show;
        item.classList.toggle('jg-featured', show && item === visible[0]);
        if (show) item.classList.add('in');
        (show && item === visible[0] ? featuredList : gridList).appendChild(item);
      });
      options.querySelectorAll('button').forEach(function (button) {
        button.setAttribute('aria-pressed',String(button.dataset.category === active));
      });
      count.textContent = filter.dataset.count.replace('%s',String(visible.length)).replace('%s',String(matches.length));
      more.hidden = active !== '' || expanded || matches.length <= 6;
      rest.hidden = visible.length < 2;
    }
    function add(label,key) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.dataset.category = key;
      b.addEventListener('click',function(){active = key;expanded = false;render();});
      options.appendChild(b);
    }
    add(filter.dataset.all,'');
    Array.from(labels.entries()).sort(function(a,b){return a[1].localeCompare(b[1]);}).forEach(function(pair){add(pair[1],pair[0]);});
    more.addEventListener('click',function(){
      expanded = true;render();
      var next = cards[6] && cards[6].querySelector('a');
      if(next) next.focus();
    });
    filter.hidden = false; render();
  }
  document.querySelectorAll('[data-journal-share]').forEach(function (share) {
    var button = share.querySelector('button');
    var status = share.querySelector('[role="status"]');
    var field = share.querySelector('input');
    var url = share.dataset.url;
    var title = share.dataset.title;
    if (!button || !status || !field || !url) return;
    function message(text) { status.textContent = text; status.hidden = !text; }
    function fallback() {
      field.value = url; field.hidden = false; field.focus(); field.select();
      message(share.dataset.manual);
    }
    async function copy() {
      try {
        if (!navigator.clipboard || !navigator.clipboard.writeText) return fallback();
        await navigator.clipboard.writeText(url);
        field.hidden = true;
        message(share.dataset.copied);
      } catch (e) { fallback(); }
    }
    button.addEventListener('click', async function () {
      message(''); field.hidden = true;
      if (navigator.share) {
        try { await navigator.share({title:title,url:url}); return; }
        catch(e) { if(e.name === 'AbortError') return; }
      }
      await copy();
    });
    share.hidden = false;
  });
})();
