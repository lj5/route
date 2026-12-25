"""生成古风底图的山体晕渲 img/relief.webp

用法：python -I tools/build-relief.py <SR_50M.tif 的路径>

源数据：Natural Earth 1:50m Shaded Relief（公有领域）
        https://naciscdn.org/naturalearth/50m/raster/SR_50M.zip

做法：
  1. 裁出底图范围（经度 55–155，纬度 -5–62，和 tools/build-basemap.js 一致）；
  2. 源图是经纬度等距投影，按行重采样成网页地图用的墨卡托投影，这样能直接贴在 Leaflet 上；
  3. 只取“背光面”的阴影，变成半透明的褐色墨迹。平地、海面完全透明，迎光面不提亮；
  4. 国界以外的晕渲淡化（需要先跑 tools/build-basemap.js 生成 data/basemap.js），让视线落在中国。
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None

WEST, EAST, SOUTH, NORTH = 55.0, 155.0, -5.0, 62.0
SCALE = 0.75            # 输出分辨率 / 源分辨率（源为每度 30 像素）
INK = (88, 66, 44)      # 墨色
MAX_ALPHA = 0.5         # 最深处的不透明度
GAMMA = 1.0             # 越大，缓坡上的墨越淡
BLUR = 1.3              # 柔化半径（像素），去掉细碎的纹理
OUTSIDE = 0.4           # 国界以外的晕渲保留多少

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'img', 'relief.webp')
BASEMAP = os.path.join(ROOT, 'data', 'basemap.js')


def china_mask(out_w, out_h, y_n, y_s):
    """把 data/basemap.js 里的国界画成蒙版（中国境内 255，境外 0），边缘羽化。"""
    with open(BASEMAP, encoding='utf-8') as f:
        text = f.read()
    start = text.index('window.BASEMAP = ') + len('window.BASEMAP = ')
    data = json.loads(text[start:text.rindex(';')])

    def px(lng, lat):
        x = (lng - WEST) / (EAST - WEST) * out_w
        y = (y_n - merc(lat)) / (y_n - y_s) * out_h
        return (x, y)

    mask = Image.new('L', (out_w, out_h), 0)
    draw = ImageDraw.Draw(mask)
    for feat in data['outline']['features']:
        for poly in feat['geometry']['coordinates']:
            for k, ring in enumerate(poly):
                draw.polygon([px(*p) for p in ring], fill=0 if k else 255)
    return np.asarray(mask.filter(ImageFilter.GaussianBlur(4)), dtype=np.float32) / 255.0


def merc(lat_deg):
    return math.log(math.tan(math.pi / 4 + math.radians(lat_deg) / 2))


def main(src_path):
    src = Image.open(src_path).convert('L')
    sw, sh = src.size
    ppd = sw / 360.0
    x0 = int(round((WEST + 180) * ppd))
    x1 = int(round((EAST + 180) * ppd))
    crop = src.crop((x0, 0, x1, sh))

    out_w = int(round((x1 - x0) * SCALE))
    eq_h = int(round(sh * SCALE))
    eq = np.asarray(crop.resize((out_w, eq_h), Image.LANCZOS), dtype=np.float32)
    eq_ppd = eq_h / 180.0

    y_n, y_s = merc(NORTH), merc(SOUTH)
    out_h = int(round(out_w * (y_n - y_s) / math.radians(EAST - WEST)))
    ys = y_n - (np.arange(out_h) + 0.5) / out_h * (y_n - y_s)
    lats = np.degrees(np.arctan(np.sinh(ys)))
    rows = (90.0 - lats) * eq_ppd - 0.5
    r0 = np.clip(np.floor(rows).astype(int), 0, eq_h - 1)
    r1 = np.clip(r0 + 1, 0, eq_h - 1)
    t = (rows - np.floor(rows))[:, None]
    merc_img = eq[r0] * (1 - t) + eq[r1] * t

    hist = np.bincount(np.clip(merc_img, 0, 255).astype(np.uint8).ravel(), minlength=256)
    flat = float(hist.argmax())                       # 平地 / 海面的灰度
    deep = float(np.percentile(merc_img, 0.5))        # 最深的阴影
    shadow = np.clip((flat - merc_img) / max(flat - deep, 1.0), 0, 1) ** GAMMA
    inside = china_mask(out_w, out_h, y_n, y_s)
    weight = OUTSIDE + (1 - OUTSIDE) * inside
    alpha = (shadow * weight * MAX_ALPHA * 255).astype(np.uint8)

    alpha_img = Image.fromarray(alpha, 'L').filter(ImageFilter.GaussianBlur(BLUR))
    rgba = Image.new('RGBA', (out_w, out_h), INK + (0,))
    rgba.putalpha(alpha_img)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    rgba.save(OUT, 'WEBP', quality=72, method=6)
    print(f'flat={flat:.0f} deep={deep:.0f} -> {out_w}x{out_h}, {os.path.getsize(OUT) // 1024} KB: {os.path.normpath(OUT)}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('用法：python -I tools/build-relief.py <SR_50M.tif 的路径>')
    main(sys.argv[1])
