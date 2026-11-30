(function () {
  'use strict';
  var form = document.querySelector('[data-bif-filters]');
  var list = document.querySelector('[data-bif-tour-list]');
  if (!form || !list) return;
  var items = Array.from(list.querySelectorAll('.tl-item'));
  var distance = form.querySelector('[name="distance"]');
  var status = form.querySelector('[name="status"]');
  var order = form.querySelector('[name="order"]');
  var count = form.querySelector('[data-bif-count]');
  var empty = document.querySelector('[data-bif-empty]');
  var original = items.slice();
  function matchesDistance(km, filter) {
    return filter === 'all' || (filter === 'short' && km < 30) ||
      (filter === 'medium' && km >= 30 && km < 60) ||
      (filter === 'long' && km >= 60 && km <= 100) ||
      (filter === 'ultra' && km > 100);
  }
  function render() {
    var sorted = original.slice();
    if (order.value === 'short') sorted.sort(function(a,b){return Number(a.dataset.km)-Number(b.dataset.km);});
    if (order.value === 'long') sorted.sort(function(a,b){return Number(b.dataset.km)-Number(a.dataset.km);});
    if (order.value === 'flat') sorted.sort(function(a,b){return Number(a.dataset.hm)-Number(b.dataset.hm);});
    var n = 0;
    sorted.forEach(function (item) {
      var visible = matchesDistance(Number(item.dataset.km), distance.value) &&
        (status.value === 'all' || status.value === item.dataset.status);
      item.hidden = !visible;
      item.classList.toggle('tl-first', visible && n === 0);
      if (visible) { n += 1; item.classList.add('in'); }
      list.appendChild(item);
    });
    count.textContent = n + ' / ' + original.length;
    empty.hidden = n !== 0;
  }
  form.addEventListener('change', render);
  form.addEventListener('submit', function(e){e.preventDefault();});
  form.addEventListener('reset', function(){window.setTimeout(render,0);});
  form.hidden = false;
  render();
})();
