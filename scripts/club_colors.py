#!/usr/bin/env python3
"""
Couleurs des clubs pour HockeyMatch.

Lit la liste des logos dans le fichier du robot Pronos Hockey (hockey-snapshot.json, champ logoUrls),
télécharge chaque logo et en extrait deux couleurs dominantes (le blanc, le noir et les gris sont ignorés).
Résultat : data/club-colors.json  ->  {"generated": "...", "clubs": {"Old Club": ["#c8382b", "#3a3f5c"], ...}}

Lancé chaque semaine par .github/workflows/club-colors.yml. Dépendance : Pillow.
"""
import colorsys
import io
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone

from PIL import Image

SNAPSHOT_URL = "https://raw.githubusercontent.com/pierresmons/pronos-hockey/main/data/hockey-snapshot.json"
OUT = os.environ.get("CLUB_COLORS_OUT", "data/club-colors.json")
UA = "Mozilla/5.0 HockeyMatch-couleurs/1.0"


def get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def to_hex(rgb):
    return "#%02x%02x%02x" % tuple(int(round(c)) for c in rgb)


def palette(img_bytes):
    """Deux couleurs dominantes : on privilégie les couleurs vives (nombre de pixels x saturation²)."""
    im = Image.open(io.BytesIO(img_bytes)).convert("RGBA")
    im.thumbnail((96, 96))
    pixels = []
    for r, g, b, a in (im.get_flattened_data() if hasattr(im, 'get_flattened_data') else im.getdata()):
        if a < 128:
            continue
        h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        if l > 0.82 or l < 0.1 or s < 0.18:  # ni blanc, ni noir, ni gris, ni teintes délavées (bords flous)
            continue
        pixels.append((r, g, b))
    if len(pixels) < 12:
        return []

    # Regroupement par teinte (18 secteurs de 20°), puis par luminosité dans chaque teinte
    hues = {}
    for r, g, b in pixels:
        h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        hk, lk = int(h * 18) % 18, int(l * 5)
        group = hues.setdefault(hk, {"score": 0.0, "levels": {}})
        group["score"] += s * s
        acc = group["levels"].setdefault(lk, [0, 0, 0, 0])
        acc[0] += r; acc[1] += g; acc[2] += b; acc[3] += 1

    def representative(levels):
        """Couleur de la teinte : le niveau de luminosité moyen le plus fréquent (évite les bords flous trop clairs)."""
        best = None
        for lk, (r, g, b, n) in levels.items():
            mean = (r / n, g / n, b / n)
            light = colorsys.rgb_to_hls(*(c / 255 for c in mean))[1]
            mid = 0.25 <= light <= 0.65
            key = (mid, n)
            if best is None or key > best[0]:
                best = (key, mean, light)
        return best[1], best[2]

    ranked = sorted(hues.items(), key=lambda kv: -kv[1]["score"])
    first_h, first = ranked[0]
    color1, light1 = representative(first["levels"])
    out = [color1]
    for hk, group in ranked[1:]:
        if min(abs(hk - first_h), 18 - abs(hk - first_h)) >= 2:  # teinte différente (au moins ~40°)
            out.append(representative(group["levels"])[0])
            break
    else:
        # Une seule teinte : on prend un autre niveau de luminosité comme couleur secondaire, s'il y en a un
        for lk, (r, g, b, n) in sorted(first["levels"].items(), key=lambda kv: -kv[1][3]):
            mean = (r / n, g / n, b / n)
            if abs(colorsys.rgb_to_hls(*(c / 255 for c in mean))[1] - light1) >= 0.25:
                out.append(mean)
                break
    return [to_hex(c) for c in out]


def main():
    snap = json.loads(get(SNAPSHOT_URL, timeout=60))
    logos = snap.get("logoUrls") or {}
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding="utf-8")).get("clubs", {})
        except Exception:
            old = {}

    clubs = {}
    failed = 0
    for name, url in sorted(logos.items()):
        if "hockey.be" not in url:  # uniquement les clubs belges (pas les équipes nationales ni l'EHL)
            continue
        try:
            cols = palette(get(url))
            if cols:
                clubs[name] = cols
            elif name in old:
                clubs[name] = old[name]
        except Exception as e:  # noqa
            failed += 1
            if name in old:
                clubs[name] = old[name]
            print(f"Logo illisible : {name} ({e})", file=sys.stderr)
        time.sleep(0.4)  # ménager hockey.be

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    data = {"generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "clubs": clubs}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1, sort_keys=True)
    print(f"{len(clubs)} clubs, {failed} logo(s) illisible(s)")


if __name__ == "__main__":
    main()
