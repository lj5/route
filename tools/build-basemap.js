// 生成离线古风底图的矢量数据 data/basemap.js
//
// 用法：node tools/build-basemap.js <源数据目录>
//
// 源数据（下载到同一个目录里，文件名照下面写）：
//   china_full.json        https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json
//                          省级区划 + 南海断续线。坐标是 GCJ-02，这里换算成 WGS-84。
//   china_outline.json     https://geo.datav.aliyun.com/areas_v3/bound/100000.json   国界
//   ne_50m_land.geojson    https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_land.geojson
//   ne_10m_rivers.geojson  https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson
//   ne_10m_lakes.geojson   https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_lakes.geojson
//   （Natural Earth 为公有领域数据）
//
// 底图刻意只留少量细节：陆地、国界、省界、主要河流和湖泊。
'use strict';
const fs = require('fs');
const path = require('path');
const { wgs84ToGcj02 } = require('../js/coord.js');

const SRC = process.argv[2];
if (!SRC) {
  console.error('用法：node tools/build-basemap.js <源数据目录>');
  process.exit(1);
}
const OUT = path.join(__dirname, '..', 'data', 'basemap.js');
const read = (f) => JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));

// 底图范围（经度 55–155，纬度 -5–62），和 tools/build-relief.py 保持一致
const BOX = { w: 55, e: 155, s: -5, n: 62 };

// 简化容差（度）。0.005° ≈ 500 米，放大到 9–10 级也看不出折角
const TOL = { china: 0.005, land: 0.01, river: 0.005, lake: 0.004 };

// 在河流里额外保留的小河（名字是 Natural Earth 的拼音），唐诗里常见
const EXTRA_RIVERS = new Set(['Wei', 'Fen', 'Jing']);
const MAX_RIVER_RANK = 7;
const MAX_LAKE_RANK = 5;

// ── 几何工具 ─────────────────────────────────────

const round = (v) => Math.round(v * 1000) / 1000;

// GCJ-02 → WGS-84（一次迭代，误差在米级）
function gcjToWgs([lng, lat]) {
  const g = wgs84ToGcj02(lat, lng);
  return [lng - (g.lng - lng), lat - (g.lat - lat)];
}

function segDist2(p, a, b) {
  let x = a[0], y = a[1];
  let dx = b[0] - x, dy = b[1] - y;
  if (dx || dy) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
  }
  dx = p[0] - x; dy = p[1] - y;
  return dx * dx + dy * dy;
}

// Douglas–Peucker
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(pts[i], pts[a], pts[b]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > t2) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = [round(p[0]), round(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  return out;
}

function simplifyRing(ring, tol) {
  const r = dedupe(simplify(ring, tol));
  if (r.length < 4) return null; // 简化后小到看不见的岛，丢掉
  const a = r[0], z = r[r.length - 1];
  if (a[0] !== z[0] || a[1] !== z[1]) r.push(a);
  return r;
}

// 多边形环裁剪到矩形（Sutherland–Hodgman）
function clipRing(ring, box) {
  let out = ring.slice(0, -1);
  const ix = (a, b, x) => [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])];
  const iy = (a, b, y) => [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y];
  const edges = [
    [(p) => p[0] >= box.w, (a, b) => ix(a, b, box.w)],
    [(p) => p[0] <= box.e, (a, b) => ix(a, b, box.e)],
    [(p) => p[1] >= box.s, (a, b) => iy(a, b, box.s)],
    [(p) => p[1] <= box.n, (a, b) => iy(a, b, box.n)],
  ];
  for (const [inside, inter] of edges) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i];
      const prev = inp[(i + inp.length - 1) % inp.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(inter(prev, cur));
        out.push(cur);
      } else if (inside(prev)) {
        out.push(inter(prev, cur));
      }
    }
    if (!out.length) return null;
  }
  out.push(out[0]);
  return out;
}

const polygonsOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);
const linesOf = (g) => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []);

function mapPolygons(geom, fn) {
  const polys = polygonsOf(geom)
    .map((poly) => poly.map(fn).filter(Boolean))
    .filter((poly) => poly.length);
  return polys.length ? { type: 'MultiPolygon', coordinates: polys } : null;
}

// 射线法，奇偶规则
function inPolygons(pt, polys) {
  let inside = false;
  for (const poly of polys) {
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
      }
    }
  }
  return inside;
}

const feature = (geometry, properties = {}) => ({ type: 'Feature', properties, geometry });
const collection = (features) => ({ type: 'FeatureCollection', features });

// ── 中国：国界、省、南海断续线 ──────────────────────

const shortName = (n) => n.replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|省|市)$/, '');

const full = read('china_full.json');
const provinces = [];
let nineDash = null;
for (const f of full.features) {
  const geom = mapPolygons(f.geometry, (ring) => simplifyRing(ring.map(gcjToWgs), TOL.china));
  if (!geom) continue;
  if (f.properties.adcode === '100000_JD') {
    nineDash = feature(geom);
    continue;
  }
  const lp = gcjToWgs(f.properties.centroid || f.properties.center);
  provinces.push(feature(geom, { name: shortName(f.properties.name), label: [round(lp[1]), round(lp[0])] }));
}

const outlineSrc = read('china_outline.json').features[0].geometry;
const outlineWgs = polygonsOf(outlineSrc).map((poly) => poly.map((ring) => ring.map(gcjToWgs)));
const outline = feature(mapPolygons({ type: 'MultiPolygon', coordinates: outlineWgs },
  (ring) => simplifyRing(ring, TOL.china)));

// 判断"在中国境内或紧挨国界"，用来挑河流和湖泊
const NEAR = 0.15;
const nearChina = (p) => [[0, 0], [NEAR, 0], [-NEAR, 0], [0, NEAR], [0, -NEAR]]
  .some(([dx, dy]) => inPolygons([p[0] + dx, p[1] + dy], outlineWgs));

// ── 陆地（周边国家只画轮廓，不画国界）──────────────

const land = read('ne_50m_land.geojson').features
  .map((f) => mapPolygons(f.geometry, (ring) => {
    const c = clipRing(ring, BOX);
    return c && simplifyRing(c, TOL.land);
  }))
  .filter(Boolean)
  .map((g) => feature(g));

// ── 河流 ─────────────────────────────────────────

const rivers = [];
const riverNames = new Set();
for (const f of read('ne_10m_rivers.geojson').features) {
  const p = f.properties;
  if (p.featurecla !== 'River') continue;
  if (!(p.scalerank <= MAX_RIVER_RANK || EXTRA_RIVERS.has(p.name))) continue;
  // 只留大半段在中国境内（或沿国界）的河段，免得把印度、俄罗斯的大河整条画进来
  const mostlyInChina = (l) => {
    const sample = l.filter((_, i) => i % 4 === 0);
    return sample.filter(nearChina).length >= sample.length / 2;
  };
  const lines = linesOf(f.geometry).filter(mostlyInChina);
  if (!lines.length) continue;
  const simp = lines.map((l) => dedupe(simplify(l, TOL.river))).filter((l) => l.length >= 2);
  if (!simp.length) continue;
  rivers.push(feature({ type: 'MultiLineString', coordinates: simp }, { rank: p.scalerank }));
  riverNames.add(p.name);
}

// ── 湖泊 ─────────────────────────────────────────

const lakes = [];
const lakeNames = [];
for (const f of read('ne_10m_lakes.geojson').features) {
  const p = f.properties;
  if (!/Lake/.test(p.featurecla || '') || p.scalerank > MAX_LAKE_RANK) continue;
  const outer = polygonsOf(f.geometry)[0][0];
  const c = outer.reduce((s, q) => [s[0] + q[0] / outer.length, s[1] + q[1] / outer.length], [0, 0]);
  if (!nearChina(c)) continue;
  const geom = mapPolygons(f.geometry, (ring) => simplifyRing(ring, TOL.lake));
  if (!geom) continue;
  lakes.push(feature(geom));
  lakeNames.push(p.name_zh || p.name);
}

// ── 输出 ─────────────────────────────────────────

const data = {
  box: BOX,
  land: collection(land),
  provinces: collection(provinces),
  outline: collection([outline]),
  nineDash: collection(nineDash ? [nineDash] : []),
  rivers: collection(rivers),
  lakes: collection(lakes),
};

const header = '// 由 tools/build-basemap.js 生成，请勿手改。\n'
  + '// 数据来源：阿里云 DataV.GeoAtlas（国界、省界，已由 GCJ-02 换算为 WGS-84）；Natural Earth（陆地、河流、湖泊，公有领域）。\n';
fs.writeFileSync(OUT, header + 'window.BASEMAP = ' + JSON.stringify(data) + ';\n', 'utf8');

const kb = (o) => Math.round(JSON.stringify(o).length / 1024) + ' KB';
console.log(`省 ${provinces.length}（${kb(data.provinces)}） 国界 ${kb(data.outline)} 断续线 ${nineDash ? '有' : '无'}`);
console.log(`陆地 ${land.length} 块（${kb(data.land)}）`);
console.log(`河流 ${rivers.length} 条（${kb(data.rivers)}）：${[...riverNames].join(' / ')}`);
console.log(`湖泊 ${lakes.length} 个（${kb(data.lakes)}）：${lakeNames.join(' / ')}`);
console.log(`写出 ${OUT}：${Math.round(fs.statSync(OUT).size / 1024)} KB`);
