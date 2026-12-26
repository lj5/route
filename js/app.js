(() => {
  'use strict';

  const DATA = window.POEM_DATA;
  const BASEMAP = window.BASEMAP;
  const BASEMAP_LABELS = window.BASEMAP_LABELS || [];

  // 确认程度：同一色相由深到浅 = 由确定到含糊。
  // 各级色阶用 dataviz 校验器检查过：明度单调、相邻色阶可分，
  // 最浅一级在白底、高德底图、古风纸色上对比度都 ≥ 2:1。
  // 形状是第二通道（实心圆 / 半实心圆 / 带问号的菱形），只看形状也能分辨。
  const LEVELS = [
    { key: 'certain',  label: '确定',     color: '#661609', desc: '地点至今仍在，位置没有争议' },
    { key: 'approx',   label: '大致可考', color: '#9a2c15', desc: '区域明确，具体点位不确定或有变迁' },
    { key: 'disputed', label: '有争议',   color: '#c24a27', desc: '说法不一或依据存疑，详见注释' },
  ];
  const LEVEL = Object.fromEntries(LEVELS.map((l) => [l.key, l]));

  // 古风底图的配色
  const ANCIENT = {
    land: '#f1e6cb',      // 中国：纸色
    foreign: '#ebe5d6',   // 周边：浅一些、灰一些，让视线落在中国
    coast: 'rgba(92, 74, 52, 0.45)',
    province: 'rgba(110, 82, 52, 0.45)',
    border: '#6b4a2b',
    river: '#6d8b98',
    lakeFill: '#d3ddd8',
  };
  const ANCIENT_MAX_ZOOM = 10;  // 离线底图细节有限，不让放得太大
  // 山体晕渲的分辨率有限：放大时逐级变淡，8 级起不再显示（否则成了一团团墨渍）
  const RELIEF_OPACITY = { 3: 1, 4: 1, 5: 1, 6: 0.7, 7: 0.4 };

  const STORE_VISITED = 'poem-map.visited';
  const STORE_BASE = 'poem-map.base';
  const NARROW = '(max-width: 760px)';

  // ── 小工具 ─────────────────────────────────────────

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isNarrow = () => window.matchMedia(NARROW).matches;

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* 隐私模式等情况下忽略 */ }
  }
  function load(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }

  // 数据一律存 WGS-84。古风底图也是 WGS-84，直接用；高德瓦片是 GCJ-02，要换算。
  let useGcj = false;
  const gcjOf = (pt) => window.Coord.wgs84ToGcj02(pt.lat, pt.lng);
  function toMap(pt) {
    if (!useGcj) return L.latLng(pt.lat, pt.lng);
    const g = gcjOf(pt);
    return L.latLng(g.lat, g.lng);
  }

  const fmtCoord = (pt) => `${Math.abs(pt.lat).toFixed(2)}°${pt.lat >= 0 ? 'N' : 'S'}，`
    + `${Math.abs(pt.lng).toFixed(2)}°${pt.lng >= 0 ? 'E' : 'W'}`;

  // 每个等级的符号（SVG，28×28 坐标系，中心在 14,14）
  function glyph(levelKey, opts = {}) {
    const c = LEVEL[levelKey].color;
    const size = opts.size || 28;
    let g = '';
    switch (levelKey) {
      case 'certain':
        g = `<circle cx="14" cy="14" r="7" fill="${c}" stroke="#fff" stroke-width="2"/>`;
        break;
      case 'approx': // 半实心圆：“知道一半”。不用圆环，免得和高德自己的城市符号混淆
        g = `<circle cx="14" cy="14" r="8.5" fill="#fff"/>`
          + `<circle cx="14" cy="14" r="6.25" fill="#fff" stroke="${c}" stroke-width="2.5"/>`
          + `<path d="M14 7.75 A6.25 6.25 0 0 0 14 20.25 Z" fill="${c}"/>`;
        break;
      case 'disputed':
        g = `<path d="M14 4.5 L23.5 14 L14 23.5 L4.5 14 Z" fill="${c}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>`
          + `<text x="14" y="17.6" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" font-family="system-ui, sans-serif">?</text>`;
        break;
    }
    const badge = opts.visited
      ? `<circle cx="23" cy="5" r="5" fill="#191919" stroke="#fff" stroke-width="1.5"/>`
        + `<path d="M20.7 5.1 l1.6 1.6 l2.9 -3.1" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
      : '';
    return `<svg viewBox="0 0 28 28" width="${size}" height="${size}" aria-hidden="true">${g}${badge}</svg>`;
  }

  // 在诗句里高亮地名（长的别名优先匹配）
  function highlight(text, words) {
    const ws = [...new Set(words)].filter(Boolean).sort((a, b) => b.length - a.length);
    if (!ws.length) return esc(text);
    const re = new RegExp('(' + ws.map(reEsc).join('|') + ')', 'g');
    return text.split(re).map((s, i) => (i % 2 ? `<mark>${esc(s)}</mark>` : esc(s))).join('');
  }

  // ── 索引 ───────────────────────────────────────────

  const placeById = Object.fromEntries(DATA.places.map((p) => [p.id, p]));
  const poemById = Object.fromEntries(DATA.poems.map((p) => [p.id, p]));
  const poemsByPlace = {};
  DATA.poems.forEach((poem) => poem.places.forEach((id) => {
    (poemsByPlace[id] = poemsByPlace[id] || []).push(poem);
  }));

  // 地图上的每个点一个 key：单点地点就是 id，有争议的候选点是 id:序号
  const pointKey = (place, i) => (place.points.length > 1 ? `${place.id}:${i}` : place.id);
  const placeKeys = (place) => place.points.map((_, i) => pointKey(place, i));
  const pointLabel = (place, i) => {
    const pt = place.points[i];
    return pt.label ? `${place.name}（${pt.label}）` : place.name;
  };

  let visited;
  try { visited = new Set(JSON.parse(load(STORE_VISITED)) || []); } catch (_) { visited = new Set(); }

  // ── 地图 ───────────────────────────────────────────

  const map = L.map('map', { minZoom: 3, maxZoom: 18 });

  // 古风底图的图层顺序：陆地 → 山体晕渲 → 河湖与边界 → 地名，都在诗的标记之下
  [['ancientLand', 210], ['ancientRelief', 220], ['ancientLines', 230], ['ancientLabels', 240]]
    .forEach(([name, z]) => {
      const pane = map.createPane(name);
      pane.style.zIndex = z;
      pane.style.pointerEvents = 'none';
    });

  // ── 古风底图（完全离线）──────────────────────────────

  const ancientLabels = []; // { marker, minZoom }

  function buildAncient() {
    const landR = L.canvas({ pane: 'ancientLand' });
    const lineR = L.canvas({ pane: 'ancientLines' });
    const off = { interactive: false };

    const labelSpecs = BASEMAP_LABELS.concat(BASEMAP.provinces.features.map((f) => {
      const n = f.properties.name;
      const minZoom = /^(香港|澳门)$/.test(n) ? 7 : /^(北京|天津|上海)$/.test(n) ? 6 : 5;
      return { text: n, kind: 'prov', lat: f.properties.label[0], lng: f.properties.label[1], minZoom };
    }));
    const labelMarkers = labelSpecs.map((s) => {
      const m = L.marker([s.lat, s.lng], {
        pane: 'ancientLabels', interactive: false, keyboard: false,
        icon: L.divIcon({ className: `map-label lbl-${s.kind}`, html: `<span>${esc(s.text)}</span>`, iconSize: null }),
      });
      const rec = { marker: m, minZoom: s.minZoom || 3 };
      m.on('add', () => showLabel(rec));
      ancientLabels.push(rec);
      return m;
    });

    return L.layerGroup([
      L.geoJSON(BASEMAP.land, {
        ...off, renderer: landR,
        style: { color: ANCIENT.coast, weight: 0.7, fillColor: ANCIENT.foreign, fillOpacity: 1 },
        attribution: '底图：Natural Earth · DataV.GeoAtlas',
      }),
      L.geoJSON(BASEMAP.provinces, { ...off, renderer: landR, style: { stroke: false, fillColor: ANCIENT.land, fillOpacity: 1 } }),
      L.geoJSON(BASEMAP.lakes, {
        ...off, renderer: lineR,
        style: { color: ANCIENT.river, weight: 0.6, fillColor: ANCIENT.lakeFill, fillOpacity: 1 },
      }),
      L.geoJSON(BASEMAP.provinces, {
        ...off, renderer: lineR,
        style: { fill: false, color: ANCIENT.province, weight: 0.8, dashArray: '4 3' },
      }),
      L.geoJSON(BASEMAP.rivers, {
        ...off, renderer: lineR,
        style: (f) => ({
          color: ANCIENT.river,
          weight: f.properties.rank <= 3 ? 1.8 : f.properties.rank <= 5 ? 1.2 : 0.8,
          opacity: 0.9, lineCap: 'round', lineJoin: 'round',
        }),
      }),
      L.geoJSON(BASEMAP.outline, { ...off, renderer: lineR, style: { fill: false, color: ANCIENT.border, weight: 1.4 } }),
      L.geoJSON(BASEMAP.nineDash, { ...off, renderer: lineR, style: { stroke: false, fillColor: ANCIENT.border, fillOpacity: 1 } }),
      ...labelMarkers,
    ]);
  }

  const box = BASEMAP.box;
  const relief = L.imageOverlay('img/relief.webp', [[box.s, box.w], [box.n, box.e]], {
    pane: 'ancientRelief', interactive: false,
  });

  function showLabel(rec) {
    const el = rec.marker.getElement();
    if (el) el.style.display = map.getZoom() >= rec.minZoom ? '' : 'none';
  }

  // ── 底图切换 ───────────────────────────────────────

  const ATTR = '地图 &copy; 高德';
  const amap = (host, query) => `https://${host}0{s}.is.autonavi.com/appmaptile?${query}&x={x}&y={y}&z={z}`;
  const tileOpts = { subdomains: '1234', maxZoom: 18 };

  const ancient = buildAncient();
  const bases = {
    '古风': ancient,
    '街道图（需联网）': L.tileLayer(amap('webrd', 'lang=zh_cn&size=1&scale=1&style=8'), { ...tileOpts, attribution: ATTR }),
    '卫星图（需联网）': L.layerGroup([
      L.tileLayer(amap('webst', 'style=6'), { ...tileOpts, attribution: ATTR }),
      L.tileLayer(amap('webst', 'style=8'), tileOpts), // 卫星图上的路网和地名
    ]),
  };

  // 网址参数：?poem=<诗id>  ?place=<地点id 或 id:序号>  ?base=<底图名>
  const params = new URLSearchParams(location.search);
  // 浏览器明确知道没联网时，不管上次选的什么，都从古风开始
  const remembered = navigator.onLine === false ? [] : [params.get('base'), load(STORE_BASE)];
  const startBase = remembered.find((b) => b && bases[b]) || '古风';

  function applyBase(layer) {
    const isAncient = layer === ancient;
    useGcj = !isAncient;
    map.getContainer().classList.toggle('ancient', isAncient);
    map.setMaxZoom(isAncient ? ANCIENT_MAX_ZOOM : 18);
  }

  applyBase(bases[startBase]);
  bases[startBase].addTo(map);

  L.control.layers(bases, null, { position: 'topright', collapsed: isNarrow() }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);

  // 在线底图加载不出来（没网、高德连不上）时，自动退回古风，并提示一下
  const toast = L.DomUtil.create('div', 'map-toast', map.getContainer());
  toast.hidden = true;
  function showToast(msg) {
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => { toast.hidden = true; }, 6000);
  }

  let tileLoaded = false;
  let tileErrors = 0;
  Object.values(bases).forEach((base) => {
    if (base === ancient) return;
    const tileLayers = base instanceof L.TileLayer ? [base] : base.getLayers();
    tileLayers.forEach((t) => {
      t.on('tileload', () => { tileLoaded = true; });
      t.on('tileerror', () => {
        tileErrors += 1;
        if (!tileLoaded && tileErrors >= 4 && map.hasLayer(base)) {
          map.removeLayer(base);
          map.addLayer(ancient); // 图层控件会随之触发 baselayerchange
          showToast('连不上高德地图，已切换到离线的古风地图');
        }
      });
    });
  });

  function syncAncientExtras() {
    const on = map.hasLayer(ancient);
    const opacity = RELIEF_OPACITY[map.getZoom()];
    const wantRelief = on && opacity !== undefined;
    if (wantRelief) relief.setOpacity(opacity);
    if (wantRelief && !map.hasLayer(relief)) relief.addTo(map);
    if (!wantRelief && map.hasLayer(relief)) map.removeLayer(relief);
    if (on) ancientLabels.forEach(showLabel);
  }
  map.on('zoomend', syncAncientExtras);

  // ── 标记 ───────────────────────────────────────────

  const groups = Object.fromEntries(LEVELS.map((l) => [l.key, L.layerGroup().addTo(map)]));
  const markers = {}; // key -> { marker, place, i }
  let selectedKeys = new Set();

  function makeIcon(place, key) {
    return L.divIcon({
      className: 'poem-marker',
      html: glyph(place.confidence, { visited: visited.has(key) }),
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -8],
      tooltipAnchor: [0, -10],
    });
  }

  function markSelected(key) {
    const el = markers[key] && markers[key].marker.getElement();
    if (el) el.classList.toggle('is-selected', selectedKeys.has(key));
  }

  DATA.places.forEach((place) => {
    const lv = LEVEL[place.confidence];
    place.points.forEach((pt, i) => {
      const key = pointKey(place, i);
      const m = L.marker(toMap(pt), { icon: makeIcon(place, key), riseOnHover: true });
      m.bindTooltip(esc(pointLabel(place, i)), { direction: 'top' });
      m.bindPopup(() => popupHtml(place, i), {
        maxWidth: 340, minWidth: 260, maxHeight: 440, autoPanPadding: [30, 30],
      });
      m.on('add', () => markSelected(key)); // 图层被筛掉再显示时，元素会重建
      m.addTo(groups[place.confidence]);
      markers[key] = { marker: m, place, i };
    });
  });

  // 创作时间、创作背景、诗人生平。弹窗和左侧诗目共用。
  // seen：同一个弹窗里已经写过生平的诗人，不再重复
  const WRITTEN_TAG = { inferred: '推测', disputed: '有争议' };
  function poemInfoHtml(poem, seen = new Set()) {
    const w = poem.written;
    const poet = DATA.poets[poem.author];
    let h = '<dl class="poem-info">';
    if (w) {
      const tag = WRITTEN_TAG[w.status];
      h += `<dt>创作时间${tag ? `<span class="info-tag">${tag}</span>` : ''}</dt><dd>${esc(w.when)}`;
      if (w.age) h += `<br>诗人当时：${esc(w.age)}`;
      if (w.note) h += `<br><span class="info-note">${esc(w.note)}</span>`;
      h += '</dd>';
    }
    if (poem.background) h += `<dt>创作背景</dt><dd>${esc(poem.background)}</dd>`;
    if (poet) {
      h += `<dt>诗人生平</dt><dd>${esc(poem.author)}（${esc(poet.years)}）`
        + (seen.has(poem.author) ? '，见上' : `，${esc(poet.bio)}`) + '</dd>';
      seen.add(poem.author);
    }
    return h + '</dl><p class="info-note">年龄按虚岁计算</p>';
  }

  function popupHtml(place, i) {
    const pt = place.points[i];
    const key = pointKey(place, i);
    const lv = LEVEL[place.confidence];
    const words = [place.name, ...(place.aliases || [])];
    const poi = pt.poi || place.poi; // 没有 poi（比如境外）就不给高德链接

    let h = '<div class="pp">';
    h += `<h3>${esc(pointLabel(place, i))}</h3>`;
    h += `<div class="pp-meta"><span class="badge">${glyph(place.confidence, { size: 24 })}${esc(lv.label)}</span></div>`;
    h += '<dl class="pp-where">';
    if (pt.modern) h += `<dt>今地</dt><dd>${esc(pt.modern)}</dd>`;
    h += `<dt>坐标</dt><dd>${fmtCoord(pt)}</dd>`;
    h += '</dl>';
    if (place.note) h += `<p class="pp-note">${esc(place.note)}</p>`;

    if (place.points.length > 1) {
      const others = place.points
        .map((p, j) => (j === i ? '' : `<button type="button" data-goto="${esc(pointKey(place, j))}">${esc(p.label)}</button>`))
        .filter(Boolean)
        .join('、');
      h += '<div class="pp-cand">';
      if (pt.note) h += `<strong>${esc(pt.label)}：</strong>${esc(pt.note)}<br>`;
      h += `其他候选：${others}</div>`;
    }

    // 和别的地点坐标完全重合时，标记会互相盖住，给个入口跳过去
    const same = Object.entries(markers).filter(([k, r]) => {
      const q = r.place.points[r.i];
      return k !== key && q.lat === pt.lat && q.lng === pt.lng;
    });
    if (same.length) {
      h += `<div class="pp-cand">同一位置还有：${same.map(([k, r]) => `<button type="button" data-goto="${esc(k)}">${esc(pointLabel(r.place, r.i))}</button>`).join('、')}</div>`;
    }

    const seenPoets = new Set();
    // 刚点开的那首排在最前
    const isActive = (poem) => poem.id === activePoemId;
    const here = (poemsByPlace[place.id] || []).slice().sort((x, y) => isActive(y) - isActive(x));
    here.forEach((poem) => {
      h += '<article class="pp-poem">';
      h += `<h4>《${esc(poem.title)}》<span>${esc(poem.author)} · ${esc(poem.dynasty)}</span></h4>`;
      h += `<p class="poem-text">${poem.lines.map((l) => highlight(l, words)).join('<br>')}</p>`;
      if (poem.note) h += `<p class="poem-note">${esc(poem.note)}</p>`;
      h += poemInfoHtml(poem, seenPoets);
      h += '</article>';
    });

    h += '<div class="pp-actions">';
    h += `<label><input type="checkbox" data-visit="${esc(key)}"${visited.has(key) ? ' checked' : ''}> 去过</label>`;
    if (poi) {
      const g = gcjOf(pt); // 高德的链接要用高德坐标
      const pos = `${g.lng.toFixed(6)},${g.lat.toFixed(6)}`;
      const markUrl = `https://uri.amap.com/marker?position=${pos}&name=${encodeURIComponent(pointLabel(place, i))}&callnative=1`;
      const searchUrl = `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&center=${pos}&view=map&callnative=1`;
      h += `<a href="${esc(markUrl)}" target="_blank" rel="noopener">高德定位 ↗</a>`;
      h += `<a href="${esc(searchUrl)}" target="_blank" rel="noopener">高德搜索「${esc(poi)}」↗</a>`;
    }
    h += '</div></div>';
    return h;
  }

  map.on('popupopen', (e) => {
    const el = e.popup.getElement();
    el.querySelectorAll('[data-visit]').forEach((cb) => {
      cb.addEventListener('change', () => setVisited(cb.dataset.visit, cb.checked));
    });
    el.querySelectorAll('[data-goto]').forEach((b) => {
      b.addEventListener('click', () => focusKey(b.dataset.goto));
    });
  });

  // ── 选中与跳转 ─────────────────────────────────────

  const routeLayer = L.layerGroup().addTo(map);
  let activePoemId = null;

  function setSelected(keys) {
    const old = selectedKeys;
    selectedKeys = new Set(keys);
    old.forEach(markSelected);
    selectedKeys.forEach(markSelected);
  }

  function ensureLevelVisible(levelKey) {
    if (!map.hasLayer(groups[levelKey])) {
      map.addLayer(groups[levelKey]);
      const cb = document.querySelector(`#legend input[data-level="${levelKey}"]`);
      if (cb) cb.checked = true;
    }
  }

  function focusKey(key) {
    const rec = markers[key];
    if (!rec) return;
    ensureLevelVisible(rec.place.confidence);
    map.closePopup();
    map.once('moveend', () => rec.marker.openPopup());
    map.flyTo(rec.marker.getLatLng(), Math.max(map.getZoom(), 8), { duration: 0.8 });
    closePanelIfNarrow();
  }

  function focusPlace(id) {
    const place = placeById[id];
    setSelected(placeKeys(place));
    if (place.points.length === 1) {
      focusKey(id);
      return;
    }
    ensureLevelVisible(place.confidence);
    map.closePopup();
    map.flyToBounds(L.latLngBounds(place.points.map(toMap)), { padding: [60, 60], maxZoom: 8, duration: 0.8 });
    closePanelIfNarrow();
  }

  // 行程诗：连一条示意线（直线，不是实际水陆路线）。
  // route 为 true 时连所有地点；为 id 数组时只连这几处。
  function drawRoute() {
    routeLayer.clearLayers();
    const poem = activePoemId && poemById[activePoemId];
    const ids = !poem ? [] : Array.isArray(poem.route) ? poem.route : poem.route ? poem.places : [];
    if (ids.length < 2) return;
    L.polyline(ids.map((pid) => toMap(placeById[pid].points[0])), {
      color: '#191919', weight: 3, opacity: 0.7, dashArray: '1 8', lineCap: 'round', interactive: false,
    }).addTo(routeLayer);
  }

  function selectPoem(id) {
    const poem = poemById[id];
    activePoemId = id;

    // 全文、注释和背景都在左侧列表里展开。没有标点的诗：地图不动
    if (!poem.places.length) {
      map.closePopup();
      setSelected([]);
      drawRoute();
      renderListActive();
      return;
    }

    const keys = [];
    const lls = [];
    poem.places.forEach((pid) => {
      const place = placeById[pid];
      ensureLevelVisible(place.confidence);
      place.points.forEach((pt, i) => {
        keys.push(pointKey(place, i));
        lls.push(toMap(pt));
      });
    });
    setSelected(keys);
    drawRoute();
    renderListActive();

    if (lls.length === 1) {
      focusKey(keys[0]);
    } else {
      map.closePopup();
      // 指定了行程的，视野只对准行程，免得被诗里提到的远处地点拉得太大
      const view = Array.isArray(poem.route)
        ? poem.route.map((pid) => toMap(placeById[pid].points[0]))
        : lls;
      map.flyToBounds(L.latLngBounds(view), { padding: [70, 70], maxZoom: 9, duration: 0.8 });
      // 多个地点时不会自动弹窗，窄屏上留着侧栏，好看展开的内容
    }
  }

  function clearSelection() {
    activePoemId = null;
    drawRoute();
    setSelected([]);
    renderListActive();
  }

  map.on('click', () => {
    clearSelection();
    closePanelIfNarrow();
  });

  // 切换底图时，古风（WGS-84）和高德（GCJ-02）之间要把所有标记挪到对应坐标
  map.on('baselayerchange', (e) => {
    tileLoaded = false;
    tileErrors = 0;
    applyBase(e.layer);
    store(STORE_BASE, e.name);
    Object.values(markers).forEach((r) => r.marker.setLatLng(toMap(r.place.points[r.i])));
    drawRoute();
    syncAncientExtras();
  });

  // ── 去过 ───────────────────────────────────────────

  function setVisited(key, on) {
    if (on) visited.add(key); else visited.delete(key);
    store(STORE_VISITED, JSON.stringify([...visited]));
    const rec = markers[key];
    if (rec) {
      rec.marker.setIcon(makeIcon(rec.place, key));
      markSelected(key);
    }
    renderList();
    renderCount();
  }

  // ── 侧栏：图例 / 筛选 ───────────────────────────────

  function renderLegend() {
    const counts = {};
    DATA.places.forEach((p) => { counts[p.confidence] = (counts[p.confidence] || 0) + 1; });
    const el = document.getElementById('legend');
    el.innerHTML = LEVELS.map((l) => `
      <li><label>
        <input type="checkbox" data-level="${l.key}" checked>
        ${glyph(l.key, { size: 24 })}
        <span class="lv-name">${esc(l.label)}</span>
        <span class="lv-count">${counts[l.key] || 0} 处</span>
        <span class="lv-desc">${esc(l.desc)}</span>
      </label></li>`).join('');
    el.addEventListener('change', (e) => {
      const lv = e.target.dataset.level;
      if (!lv) return;
      if (e.target.checked) map.addLayer(groups[lv]); else map.removeLayer(groups[lv]);
    });
  }

  // ── 侧栏：诗目 ─────────────────────────────────────

  const listEl = document.getElementById('poem-list');
  const searchEl = document.getElementById('search');

  const haystack = Object.fromEntries(DATA.poems.map((p) => {
    const placeText = p.places.flatMap((id) => {
      const pl = placeById[id];
      return [pl.name, ...(pl.aliases || []), ...pl.points.flatMap((pt) => [pt.label || '', pt.modern || ''])];
    });
    return [p.id, [p.title, p.author, p.dynasty, ...p.lines, p.note || '', ...placeText].join(' ').toLowerCase()];
  }));

  function itemHtml(p) {
    const chips = p.places.map((id) => {
      const pl = placeById[id];
      const done = placeKeys(pl).some((k) => visited.has(k));
      return `<button type="button" class="chip" data-place="${esc(id)}" title="${esc(LEVEL[pl.confidence].label)}">`
        + `${glyph(pl.confidence, { size: 20 })}${esc(pl.name)}${done ? '<span class="done" title="去过">✓</span>' : ''}</button>`;
    }).join('');
    return `<li class="poem-item${p.id === activePoemId ? ' is-active' : ''}" data-poem="${esc(p.id)}" tabindex="0">`
      + `<div class="pi-title">《${esc(p.title)}》<span class="pi-author">${esc(p.author)} · ${esc(p.dynasty)}</span></div>`
      + `<div class="pi-first">${esc(p.lines[0])}</div>`
      + (p.places.length
        ? `<div class="pi-places">${chips}</div>`
        : '<div class="pi-none">没有标点，点开看全文和注释</div>')
      + `<div class="pi-detail"><p class="poem-text">${p.lines.map(esc).join('<br>')}</p>`
      + (p.note ? `<p class="poem-note">${esc(p.note)}</p>` : '')
      + `${poemInfoHtml(p)}</div></li>`;
  }

  function renderList() {
    const q = searchEl.value.trim().toLowerCase();
    const items = DATA.poems.filter((p) => !q || haystack[p.id].includes(q));
    const top = listEl.scrollTop;
    listEl.innerHTML = items.map(itemHtml).join('');
    listEl.scrollTop = top;
    document.getElementById('list-empty').hidden = items.length > 0;
  }

  function renderListActive() {
    listEl.querySelectorAll('.poem-item').forEach((li) => {
      li.classList.toggle('is-active', li.dataset.poem === activePoemId);
    });
    // 上面原来展开的诗收起后，刚点的这首可能被顶出视野，拉回来
    const li = listEl.querySelector('.poem-item.is-active');
    if (li) {
      const dy = li.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
      if (dy < 0 || dy > listEl.clientHeight - 80) listEl.scrollTop += dy;
    }
  }

  function renderCount() {
    const n = Object.keys(markers).filter((k) => visited.has(k)).length;
    document.getElementById('visited-count').textContent =
      `${DATA.poems.length} 首诗 · ${DATA.places.length} 处地点 · 已去过 ${n} 处`;
  }

  listEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) {
      focusPlace(chip.dataset.place);
      return;
    }
    if (e.target.closest('.pi-detail')) return; // 在展开的内容里点击、选字，不要重新跳转
    const item = e.target.closest('.poem-item');
    if (item) selectPoem(item.dataset.poem);
  });

  listEl.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('poem-item')) {
      e.preventDefault();
      selectPoem(e.target.dataset.poem);
    }
  });

  searchEl.addEventListener('input', renderList);

  // ── 窄屏抽屉 ───────────────────────────────────────

  const toggleBtn = document.getElementById('panel-toggle');
  function setPanel(open) {
    document.body.classList.toggle('panel-open', open);
    toggleBtn.setAttribute('aria-expanded', String(open));
  }
  function closePanelIfNarrow() {
    if (isNarrow()) setPanel(false);
  }
  toggleBtn.addEventListener('click', () => setPanel(!document.body.classList.contains('panel-open')));

  // ── 启动 ───────────────────────────────────────────

  renderLegend();
  renderList();
  renderCount();

  const allPoints = Object.values(markers).map((r) => r.marker.getLatLng());
  if (allPoints.length) {
    map.fitBounds(L.latLngBounds(allPoints), { padding: [60, 60], maxZoom: 6 });
  } else {
    map.setView([35, 105], 4);
  }
  syncAncientExtras();

  const startPoem = params.get('poem');
  const startPlace = params.get('place');
  if (startPoem && poemById[startPoem]) {
    selectPoem(startPoem);
  } else if (startPlace && markers[startPlace]) {
    focusKey(startPlace);
  } else if (startPlace && placeById[startPlace]) {
    focusPlace(startPlace);
  }
})();
