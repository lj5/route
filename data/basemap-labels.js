/*
 * 古风底图上的地名标注（手工维护）。坐标 WGS-84，只求大致位置。
 *   kind     sea 海 / mountain 山（竖排）/ river 河 / lake 湖
 *   minZoom  放大到这一级才显示，免得缩小时挤成一团
 * 省名由 tools/build-basemap.js 从省界数据里自动生成，不在这里。
 */
window.BASEMAP_LABELS = [
  { text: "渤海", kind: "sea", lat: 38.7, lng: 119.9, minZoom: 4 },
  { text: "黄海", kind: "sea", lat: 35.2, lng: 123.4, minZoom: 3 },
  { text: "东海", kind: "sea", lat: 29.3, lng: 125.2, minZoom: 3 },
  { text: "南海", kind: "sea", lat: 15.5, lng: 114.5, minZoom: 3 },

  { text: "天山", kind: "mountain", lat: 42.4, lng: 84.0, minZoom: 3 },
  { text: "昆仑山", kind: "mountain", lat: 35.9, lng: 84.0, minZoom: 3 },
  { text: "喜马拉雅山", kind: "mountain", lat: 28.6, lng: 85.6, minZoom: 4 },
  { text: "祁连山", kind: "mountain", lat: 38.8, lng: 98.6, minZoom: 4 },
  { text: "阴山", kind: "mountain", lat: 41.4, lng: 110.3, minZoom: 4 },
  { text: "太行山", kind: "mountain", lat: 37.4, lng: 113.7, minZoom: 4 },
  { text: "秦岭", kind: "mountain", lat: 33.7, lng: 108.6, minZoom: 4 },
  { text: "大兴安岭", kind: "mountain", lat: 48.8, lng: 121.2, minZoom: 4 },
  { text: "南岭", kind: "mountain", lat: 25.2, lng: 112.6, minZoom: 4 },

  { text: "长江", kind: "river", lat: 29.95, lng: 111.9, minZoom: 4 },
  { text: "黄河", kind: "river", lat: 35.0, lng: 115.1, minZoom: 4 },
  { text: "淮河", kind: "river", lat: 32.75, lng: 116.2, minZoom: 6 },
  { text: "渭水", kind: "river", lat: 34.62, lng: 108.4, minZoom: 6 },
  { text: "汉水", kind: "river", lat: 32.45, lng: 110.6, minZoom: 6 },
  { text: "湘江", kind: "river", lat: 27.4, lng: 112.75, minZoom: 6 },

  { text: "青海湖", kind: "lake", lat: 36.55, lng: 100.2, minZoom: 6 },
  { text: "洞庭湖", kind: "lake", lat: 29.0, lng: 112.95, minZoom: 6 },
  { text: "鄱阳湖", kind: "lake", lat: 28.85, lng: 116.3, minZoom: 6 },
  { text: "太湖", kind: "lake", lat: 31.2, lng: 120.2, minZoom: 6 }
];
