"""Render LINE menu images from the same manifest used by the bot and deployment.

python scripts/make_richmenu.py [out_dir]
Needs Pillow and a Traditional Chinese font (RICHMENU_FONT_BOLD/MEDIUM/INDEX).
"""
import json
import math
import os
from pathlib import Path
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / 'supabase/functions/line-webhook/menu.json').read_text())
W, H, TAB_H = CONFIG['width'], CONFIG['height'], CONFIG['tabHeight']
# Same palette as the bot's cards (theme.json): navy surfaces, light text, indigo accent.
BG, SURFACE, RAISED, RULE = '#0D1220', '#141A28', '#222B40', '#2A3142'
INK, MUTED, ACCENT = '#EEF1F8', '#A3ACBF', '#8EA5FF'
SS = 6  # icons are drawn this many times larger, then reduced, so diagonal strokes stay smooth


def font(env, linux, size):
    fallback = '/System/Library/Fonts/STHeiti Medium.ttc'
    path = os.getenv(env) or (fallback if Path(fallback).exists() else linux)
    index = int(os.getenv('RICHMENU_FONT_INDEX', '0' if path == fallback else '3'))
    return ImageFont.truetype(path, size, index=index)


def stroke(d, points, width, color):
    """A polyline with round caps and joins."""
    d.line(points, fill=color, width=width)
    r = width / 2
    for x, y in points: d.ellipse((x-r, y-r, x+r, y+r), fill=color)


def icon(name, size, color):
    """One glyph on a 100-unit grid, returned as a size x size RGBA image."""
    k = size * SS / 100
    im = Image.new('RGBA', (size*SS, size*SS))
    d = ImageDraw.Draw(im)
    p = lambda pts: [((50+x)*k, (50+y)*k) for x, y in pts]
    box = lambda x0, y0, x1, y1: ((50+x0)*k, (50+y0)*k, (50+x1)*k, (50+y1)*k)
    w = round(6.5*k)
    if name == 'pulse':
        stroke(d, p([(-37,6),(-19,6),(-7,-25),(9,26),(21,-6),(37,-6)]), w, color)
    elif name == 'chart':
        for x, height in [(-31,28),(-7,47),(17,68)]:
            d.rounded_rectangle(box(x,34-height,x+14,34), radius=4*k, fill=color)
    elif name in ('star', 'spark'):
        n, inner = (5, 16) if name == 'star' else (4, 12)
        pts = [(math.cos(-math.pi/2+i*math.pi/n)*(36 if i%2==0 else inner), math.sin(-math.pi/2+i*math.pi/n)*(36 if i%2==0 else inner)) for i in range(2*n)]
        stroke(d, p(pts+[pts[0]]), w, color)
    elif name == 'note':
        d.rounded_rectangle(box(-27,-34,27,34), radius=9*k, outline=color, width=w)
        for y in (-14,1,16): stroke(d, p([(-12,y),(12,y)]), round(5*k), color)
    else:
        for x in (-31,6):
            for y in (-31,6): d.rounded_rectangle(box(x,y,x+25,y+25), radius=7*k, outline=color, width=round(5.5*k))
    return im.resize((size, size), Image.Resampling.LANCZOS)


def draw(active, out):
    im = Image.new('RGB',(W,H),BG)
    d = ImageDraw.Draw(im)
    big=font('RICHMENU_FONT_BOLD','/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',120)
    small=font('RICHMENU_FONT_MEDIUM','/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc',70)
    tabf=font('RICHMENU_FONT_BOLD','/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',112)
    # The visible rectangles and LINE tap targets use these exact bounds.
    # There are no decorative card gutters that imply a smaller clickable area.
    for (key,market),area in zip(CONFIG['markets'].items(),CONFIG['tabAreas'],strict=True):
        x0,y0=area['x'],area['y']
        x1,y1=x0+area['width'],y0+area['height']
        on=key==active
        d.rectangle((x0,y0,x1-1,y1-1),fill=SURFACE if on else BG)
        if on: d.rectangle((x0,y0,x1-1,y0+13),fill=ACCENT)
        d.text(((x0+x1)//2,(y0+y1)//2-8),market['label']+'研究',font=tabf,fill=INK if on else MUTED,anchor='mm')
    for cell,area in zip(CONFIG['markets'][active]['cells'],CONFIG['cellAreas'],strict=True):
        x0,y0=area['x'],area['y']
        x1,y1=x0+area['width'],y0+area['height']
        cx=(x0+x1)//2
        d.rectangle((x0,y0,x1-1,y1-1),fill=SURFACE)
        # Draw dividers inside the same rectangle used by the action bounds.
        if x0: d.rectangle((x0,y0,x0+3,y1-1),fill=RULE)
        if y0>TAB_H: d.rectangle((x0,y0,x1-1,y0+3),fill=RULE)
        cy=y0+170
        d.rounded_rectangle((cx-116,cy-104,cx+116,cy+128),radius=64,fill=RAISED)
        cy+=12
        glyph=icon(cell['icon'],180,ACCENT)
        im.paste(glyph,(cx-90,cy-90),glyph)
        d.text((cx,y0+385),cell['title'],font=big,fill=INK,anchor='mm')
        d.text((cx,y0+530),cell['subtitle'],font=small,fill=MUTED,anchor='mm')
    im.save(out,optimize=True)
    return out


if __name__ == '__main__':
    out_dir=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'docs'
    out_dir.mkdir(parents=True,exist_ok=True)
    for key,market in CONFIG['markets'].items(): print(draw(key,out_dir/market['image']))
