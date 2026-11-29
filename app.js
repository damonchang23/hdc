(function () {
  'use strict';

  var DATA = window.PARKINGS_DATA;
  var $ = function (id) { return document.getElementById(id); };

  if (!DATA || !Array.isArray(DATA.items)) {
    $('list').innerHTML = '<li class="empty">data/parkings.js 가 없습니다. <code>python3 -m hparking run</code> 을 먼저 실행하세요.</li>';
    return;
  }

  var FIELD_KO = {
    name: '이름', region: '지역', area: '구역', hours: '이용시간', address: '주소', phone: '전화',
    manned_payment: '유인정산기', lift_type: '리프트형', extra: '기타'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDate(isoStr) {
    if (!isoStr) return '-';
    var d = new Date(isoStr);
    if (isNaN(d)) return isoStr;
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function isWeekend(d) { var w = d.getDay(); return w === 0 || w === 6; }

  function isOpenAt(it, d) {
    if (it.open_hour == null || it.close_hour == null) return null;
    var h = d.getHours() + d.getMinutes() / 60;
    return h >= it.open_hour && h < it.close_hour;
  }

  function distM(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function fmtDist(m) { return m < 1000 ? Math.round(m) + 'm' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + 'km'; }

  function links(it) {
    var q = encodeURIComponent(it.search_address || it.address);
    return {
      naver: 'https://map.naver.com/p/search/' + q,
      kakao: 'https://map.kakao.com/link/search/' + q,
      google: 'https://www.google.com/maps/search/?api=1&query=' + q
    };
  }

  function precision(it) { return (it.geo && it.geo.precision) || 'none'; }
  function isApprox(it) { var p = precision(it); return p === 'street' || p === 'area'; }

  // ------------------------------------------------------------------ state
  var state = { region: 'all', q: '', openNow: false, me: null, sel: null };
  var items = DATA.items.map(function (it) {
    return Object.assign({}, it, {
      _hay: [it.name, it.area, it.address, it.region].join(' ').toLowerCase().replace(/\s+/g, '')
    });
  });

  // ------------------------------------------------------------------ header
  $('count').textContent = DATA.count;
  $('meta').textContent = '마지막 확인 ' + fmtDate(DATA.checked_at) + ' · 마지막 변경 ' + fmtDate(DATA.updated_at);
  $('source-link').href = DATA.source_url;

  (function banner() {
    var b = $('day-banner'), now = new Date();
    b.hidden = false;
    if (isWeekend(now)) {
      b.className = 'banner weekend';
      b.textContent = '오늘은 주말이라 무료 주차가 적용됩니다. 이용시간 안에 입차하고 당일 출차하세요.';
    } else {
      b.className = 'banner';
      b.textContent = '평일에는 무료 주차가 적용되지 않습니다. 주말·공휴일만 적용 (공휴일은 직접 확인).';
    }
  })();

  // ------------------------------------------------------------------ map
  // 휴대폰(좁은 화면)은 두 손가락 확대를 쓰므로 +/- 버튼을 숨겨 팝업을 가리지 않게 한다
  var map = L.map('map', { zoomControl: window.innerWidth > 760 });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  var layer = L.featureGroup().addTo(map);
  var markers = {};
  var meMarker = null;

  function markerStyle(it, selected) {
    var approx = isApprox(it);
    return {
      radius: selected ? 11 : 8,
      color: '#ffffff',
      weight: 2,
      fillColor: approx ? '#f59e0b' : '#2563eb',
      fillOpacity: 0.95,
      dashArray: null
    };
  }

  function popupHtml(it) {
    var now = new Date();
    var open = isOpenAt(it, now);
    var lk = links(it);
    var notes = [];
    if (it.manned_payment) notes.push('유인정산기: 직원에게 대상 카드를 제시하고 서비스 적용을 요청하세요.');
    if (it.lift_type) notes.push('리프트형: 대형 SUV 등 일부 차량은 주차가 어려울 수 있습니다.');
    if (isApprox(it)) notes.push('지도 위치는 근사치입니다. 아래 길찾기 버튼은 주소로 검색합니다.');
    var extra = Object.keys(it.extra || {}).map(function (k) {
      return '<dt>' + esc(k) + '</dt><dd>' + esc(it.extra[k]) + '</dd>';
    }).join('');
    var status = open == null ? '' : (' <span class="chip ' + (open ? 'open' : 'closed') + '">' +
      (open ? '지금 이용시간' : '이용시간 아님') + '</span>');
    return '<div class="pp">' +
      '<h3>' + esc(it.name) + '</h3>' +
      '<div class="pp-area">' + esc(it.region) + ' · ' + esc(it.area) + '</div>' +
      '<dl>' +
      '<dt>이용시간</dt><dd>' + esc(it.hours) + status + '</dd>' +
      '<dt>주소</dt><dd>' + esc(it.address) + '</dd>' +
      (it.phone ? '<dt>전화</dt><dd><a href="tel:' + esc(it.phone) + '">' + esc(it.phone) + '</a></dd>' : '') +
      extra +
      '</dl>' +
      notes.map(function (n) { return '<p class="pp-note">' + esc(n) + '</p>'; }).join('') +
      '<div class="pp-links">' +
      '<a class="naver" target="_blank" rel="noopener" href="' + lk.naver + '">네이버지도</a>' +
      '<a class="kakao" target="_blank" rel="noopener" href="' + lk.kakao + '">카카오맵</a>' +
      '<a class="google" target="_blank" rel="noopener" href="' + lk.google + '">구글지도</a>' +
      '</div></div>';
  }

  items.forEach(function (it) {
    if (it.lat == null || it.lng == null) return;
    var m = L.circleMarker([it.lat, it.lng], markerStyle(it, false));
    m.bindTooltip(it.name, { direction: 'top', offset: [0, -8] });
    m.bindPopup(function () { return popupHtml(it); }, {
      maxWidth: Math.min(320, window.innerWidth - 48),
      autoPanPadding: [12, 12]
    });
    m.on('click', function () { select(it.id, false); });
    m.on('popupclose', function () { if (state.sel === it.id) select(null, false); });
    markers[it.id] = m;
  });

  map.on('contextmenu', function (e) {
    var t = e.latlng.lat.toFixed(6) + ', ' + e.latlng.lng.toFixed(6);
    L.popup({ className: 'coord-pop' }).setLatLng(e.latlng)
      .setContent('좌표 (위도, 경도)<br><code>' + t + '</code><br><small>data/overrides.json 보정에 사용</small>')
      .openOn(map);
  });

  // ------------------------------------------------------------------ filter + render
  function filtered() {
    var now = new Date();
    var q = state.q.toLowerCase().replace(/\s+/g, '');
    return items.filter(function (it) {
      if (state.region !== 'all' && it.region !== state.region) return false;
      if (q && it._hay.indexOf(q) === -1) return false;
      if (state.openNow && isOpenAt(it, now) === false) return false;
      return true;
    });
  }

  function select(id, fly) {
    var prev = state.sel;
    state.sel = id;
    [prev, id].forEach(function (x) {
      var it = x && items.find(function (i) { return i.id === x; });
      if (it && markers[x]) markers[x].setStyle(markerStyle(it, x === id));
    });
    document.querySelectorAll('#list li[data-id]').forEach(function (li) {
      li.classList.toggle('sel', li.getAttribute('data-id') === id);
    });
    if (id && fly && markers[id]) {
      // 이동이 끝난 뒤 팝업을 열어야 Leaflet 이 팝업이 화면 안에 들어오게 자동으로 맞춘다 (좁은 휴대폰 화면)
      var m = markers[id], target = m.getLatLng(), z = Math.max(map.getZoom(), 15);
      if (map.getZoom() === z && map.getCenter().distanceTo(target) < 5) {
        m.openPopup();
      } else {
        map.once('moveend', function () { m.openPopup(); });
        map.flyTo(target, z, { duration: 0.6 });
      }
    }
  }

  function tagsHtml(it, now) {
    var t = [];
    var open = isOpenAt(it, now);
    t.push('<span class="chip ' + (open == null ? '' : open ? 'open' : 'closed') + '">' + esc(it.hours || '시간 미기재') + '</span>');
    if (it.manned_payment) t.push('<span class="chip warn" title="직원에게 카드 제시 후 적용 요청">유인정산기</span>');
    if (it.lift_type) t.push('<span class="chip warn" title="대형 SUV 등 주차 어려움">리프트형</span>');
    if (isApprox(it)) t.push('<span class="chip approx" title="지도 위치 근사치">위치 근사</span>');
    if (it.lat == null) t.push('<span class="chip approx">지도 위치 없음</span>');
    return t.join('');
  }

  function render(fit) {
    var list = filtered();
    var now = new Date();
    var visible = {};
    list.forEach(function (it) { visible[it.id] = true; });
    Object.keys(markers).forEach(function (id) {
      if (visible[id]) layer.addLayer(markers[id]); else layer.removeLayer(markers[id]);
    });

    var html = [];
    if (state.me) {
      list = list.slice().sort(function (a, b) {
        var da = a.lat == null ? Infinity : distM(state.me, a);
        var db = b.lat == null ? Infinity : distM(state.me, b);
        return da - db;
      });
    }
    var lastGroup = null;
    list.forEach(function (it) {
      var group = state.me ? null : it.region + ' · ' + it.area;
      if (group && group !== lastGroup) {
        html.push('<li class="group">' + esc(group) + '</li>');
        lastGroup = group;
      }
      var dist = state.me && it.lat != null ? '<span class="it-dist">' + fmtDist(distM(state.me, it)) + '</span>' : '';
      html.push('<li data-id="' + esc(it.id) + '"' + (state.sel === it.id ? ' class="sel"' : '') + '>' +
        '<div class="it-top"><span class="it-name">' + esc(it.name) + '</span>' +
        (state.me ? '<span class="it-area">' + esc(it.area) + '</span>' : '') + dist + '</div>' +
        '<div class="it-addr">' + esc(it.address) + '</div>' +
        '<div class="it-tags">' + tagsHtml(it, now) + '</div></li>');
    });
    if (!list.length) html.push('<li class="empty">조건에 맞는 주차장이 없습니다.</li>');
    $('list').innerHTML = html.join('');

    if (fit && layer.getLayers().length) {
      map.fitBounds(layer.getBounds().pad(0.08), { maxZoom: 15 });
    }
  }

  $('list').addEventListener('click', function (e) {
    var li = e.target.closest('li[data-id]');
    if (!li) return;
    var id = li.getAttribute('data-id');
    if (markers[id]) {
      select(id, true);
    } else {
      var it = items.find(function (i) { return i.id === id; });
      window.open(links(it).naver, '_blank', 'noopener');
    }
  });

  $('q').addEventListener('input', function (e) { state.q = e.target.value; render(false); });
  $('open-now').addEventListener('change', function (e) { state.openNow = e.target.checked; render(false); });
  document.querySelectorAll('.seg button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.seg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      state.region = b.getAttribute('data-region');
      render(true);
    });
  });

  $('locate').addEventListener('click', function () {
    if (!navigator.geolocation) { alert('이 브라우저는 위치 기능을 지원하지 않습니다.'); return; }
    var btn = $('locate');
    btn.disabled = true; btn.textContent = '찾는 중…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      state.me = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (meMarker) map.removeLayer(meMarker);
      meMarker = L.circleMarker([state.me.lat, state.me.lng], {
        radius: 7, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1
      }).bindTooltip('내 위치').addTo(map);
      btn.disabled = false; btn.textContent = '가까운 순';
      render(false);
      map.flyTo([state.me.lat, state.me.lng], 13, { duration: 0.6 });
    }, function (err) {
      btn.disabled = false; btn.textContent = '내 위치';
      alert('위치를 가져오지 못했습니다: ' + err.message);
    }, { enableHighAccuracy: true, timeout: 10000 });
  });

  // ------------------------------------------------------------------ change log
  (function changes() {
    var rows = DATA.recent_changes || [];
    var ol = $('changes-list');
    if (!rows.length) {
      ol.innerHTML = '<li>트래킹 시작 이후 변경 없음</li>';
      return;
    }
    ol.innerHTML = rows.map(function (r) {
      var parts = [];
      if (r.added.length) parts.push('추가: ' + r.added.map(esc).join(', '));
      if (r.removed.length) parts.push('삭제: ' + r.removed.map(esc).join(', '));
      r.modified.forEach(function (m) {
        var nm = m.prev_name && m.prev_name !== m.name ? m.prev_name + ' → ' + m.name : m.name;
        parts.push(esc(nm) + ' (' + m.fields.filter(function (f) { return f !== 'name'; })
          .map(function (f) { return FIELD_KO[f] || f; }).join(', ') + ' 변경)');
      });
      return '<li><b>' + esc(fmtDate(r.ts)) + '</b><br>' + parts.join('<br>') + '</li>';
    }).join('');
  })();

  // 처음에는 서울 지역에 맞춰 보여준다 (목록은 전체)
  render(false);
  var seoul = items.filter(function (i) { return i.region === '서울' && i.lat != null; });
  var init = seoul.length ? seoul : items.filter(function (i) { return i.lat != null; });
  if (init.length) {
    map.fitBounds(L.latLngBounds(init.map(function (i) { return [i.lat, i.lng]; })).pad(0.05), { maxZoom: 15 });
  } else {
    map.setView([37.5665, 126.978], 11);
  }
})();
