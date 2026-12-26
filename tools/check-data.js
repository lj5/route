// 检查 data/poems.js 的一致性。用法：node tools/check-data.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '..', 'data', 'poems.js');
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
const { places, poems, poets } = ctx.window.POEM_DATA;

const LEVELS = ['certain', 'approx', 'disputed'];
const errors = [];
const warns = [];
const err = (m) => errors.push(m);
const warn = (m) => warns.push(m);

const placeIds = new Set();
for (const p of places) {
  const at = `地点 ${p.id || '(无 id)'}`;
  if (!p.id) err(`${at}：缺 id`);
  if (placeIds.has(p.id)) err(`${at}：id 重复`);
  placeIds.add(p.id);
  for (const f of ['name', 'note']) if (!p[f]) err(`${at}：缺 ${f}`);
  if (!LEVELS.includes(p.confidence)) err(`${at}：confidence 无效（${p.confidence}）`);
  if (!Array.isArray(p.points) || !p.points.length) { err(`${at}：没有 points`); continue; }
  p.points.forEach((pt, i) => {
    // 范围和古风底图一致（经度 55–155，纬度 -5–62）
    if (!(pt.lat > -5 && pt.lat < 62 && pt.lng > 55 && pt.lng < 155)) {
      err(`${at}：第 ${i + 1} 个点坐标超出底图范围（${pt.lat}, ${pt.lng}），是不是经纬度写反了？`);
    }
    if (!pt.modern) err(`${at}：第 ${i + 1} 个点缺 modern（今地）`);
  });
  if (p.confidence === 'disputed') {
    // 只标一处时，争议在 note 里说明；标多处时每处要有 label
    if (p.points.length > 1) p.points.forEach((pt, i) => { if (!pt.label) err(`${at}：候选点 ${i + 1} 缺 label`); });
  } else if (p.points.length > 1) {
    err(`${at}：只有"有争议"的地点才能有多个点`);
  }
}

const STATUS = ['known', 'inferred', 'disputed', 'unknown'];
const authors = new Set(poems.map((p) => p.author));
for (const [name, p] of Object.entries(poets)) {
  if (!p.years || !p.bio) err(`诗人 ${name}：缺 years 或 bio`);
  if (!authors.has(name)) warn(`诗人 ${name}：没有收他的诗`);
}

const poemIds = new Set();
const used = new Set();
for (const poem of poems) {
  const at = `诗《${poem.title || poem.id}》`;
  if (!poem.id) err(`${at}：缺 id`);
  if (poemIds.has(poem.id)) err(`${at}：id 重复`);
  poemIds.add(poem.id);
  for (const f of ['title', 'author', 'dynasty']) if (!poem[f]) err(`${at}：缺 ${f}`);
  if (!Array.isArray(poem.lines) || !poem.lines.length) err(`${at}：没有诗句`);
  if (!Array.isArray(poem.places)) err(`${at}：缺 places`);
  else if (!poem.places.length && !poem.note) err(`${at}：没有标点，要在 note 里说明原因`);
  if (!poets[poem.author]) err(`${at}：poets 里没有 ${poem.author} 的生平`);
  const w = poem.written;
  if (!w || !w.when) err(`${at}：缺 written.when（查不到就写"不详"）`);
  else {
    if (!STATUS.includes(w.status)) err(`${at}：written.status 无效（${w.status}）`);
    if (w.status === 'unknown' ? w.when !== '不详' || w.age : !w.age) err(`${at}：written 的 status 和 when / age 对不上`);
  }
  const text = (poem.title || '') + (poem.lines || []).join('');
  for (const id of poem.places || []) {
    used.add(id);
    const pl = places.find((x) => x.id === id);
    if (!pl) { err(`${at}：引用了不存在的地点 ${id}`); continue; }
    const words = [pl.name, ...(pl.aliases || [])];
    const implied = (poem.implied || []).includes(id);
    if (!implied && !words.some((w) => text.includes(w))) warn(`${at}：诗题和诗句里找不到"${pl.name}"或它的别名，确认一下 aliases`);
  }
  if (Array.isArray(poem.route)) {
    if (poem.route.length < 2) warn(`${at}：route 至少要两个地点`);
    for (const id of poem.route) {
      if (!(poem.places || []).includes(id)) err(`${at}：route 里的 ${id} 不在这首诗的 places 里`);
    }
  } else if (poem.route && (poem.places || []).length < 2) {
    warn(`${at}：标了 route 但只有一个地点`);
  }
}
for (const id of placeIds) if (!used.has(id)) warn(`地点 ${id}：没有任何诗引用它`);

const byLevel = Object.fromEntries(LEVELS.map((l) => [l, places.filter((p) => p.confidence === l).length]));
console.log(`${poems.length} 首诗，${places.length} 处地点：确定 ${byLevel.certain} · 大致可考 ${byLevel.approx} · 有争议 ${byLevel.disputed}`);
warns.forEach((m) => console.log('提示  ' + m));
errors.forEach((m) => console.log('错误  ' + m));
if (errors.length) process.exit(1);
console.log(errors.length || warns.length ? `完成：${warns.length} 条提示` : '全部通过');
