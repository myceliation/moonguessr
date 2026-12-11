"""Build the pictures and data for Moon guesser.

    python tools/build.py

Needs Python with numpy and Pillow. Downloads are kept in tools/cache (not published).
Writes img/map.jpg, img/spots/*.jpg and data/spots.js.

Sources (public domain):
  LRO WAC global mosaic, NASA/GSFC/Arizona State University, via NASA Moon Trek tiles.
  Gazetteer of Planetary Nomenclature, IAU / USGS Astrogeology.

Licence: Viral Public License (VPL).
"""
import hashlib
import io
import json
import math
import random
import time
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "tools" / "cache"
TILES = "https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm"
NAMES = "https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/MOON_nomenclature_center_pts.kmz"
R = 1737.4          # km
SIZE = 640          # picture width and height, px
RANDOM_SPAN = 400   # km across, random spots
N_NEAR = 130
N_FAR = 130


def fetch(url, path):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(5):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "moon-guesser-build"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                tmp = path.with_suffix(".part")
                tmp.write_bytes(data)
                tmp.replace(path)
                break
            except OSError:
                if attempt == 4:
                    raise
                time.sleep(2 * (attempt + 1))
    return path


def tile(z, row, col):
    return fetch(f"{TILES}/{z}/{row}/{col}.jpg", CACHE / str(z) / f"{row}_{col}.jpg")


# ---------- picture rendering ----------

_decoded = {}


def pixels(z, row, col):
    key = (z, row, col)
    if key not in _decoded:
        if len(_decoded) > 1500:
            _decoded.clear()
        _decoded[key] = np.asarray(Image.open(tile(*key)).convert("L"), dtype=np.float32)
    return _decoded[key]


def sample(z, lat, lon):
    """Bilinear sample of the equirectangular tile pyramid at arrays of degrees."""
    w, h = 256 * 2 ** (z + 1), 256 * 2 ** z
    x = (lon + 180.0) % 360.0 / 360.0 * w - 0.5
    y = np.clip((90.0 - lat) / 180.0 * h - 0.5, 0, h - 1)
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = x - x0, y - y0
    corners = []
    for dy in (0, 1):
        for dx in (0, 1):
            xi = (x0 + dx) % w
            yi = np.clip(y0 + dy, 0, h - 1)
            corners.append((yi, xi))
    needed = set()
    for yi, xi in corners:
        needed.update(zip((yi // 256).ravel().tolist(), (xi // 256).ravel().tolist()))
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda rc: tile(z, *rc), needed))
    values = []
    for yi, xi in corners:
        out = np.zeros(yi.shape, dtype=np.float32)
        tr, tc = yi // 256, xi // 256
        for row, col in needed:
            m = (tr == row) & (tc == col)
            if m.any():
                out[m] = pixels(z, row, col)[yi[m] % 256, xi[m] % 256]
        values.append(out)
    a, b, c, d = values
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def render(lat0, lon0, span):
    """North-up azimuthal equidistant view, `span` km across, centred on the spot."""
    step = span / SIZE
    axis = (np.arange(SIZE) + 0.5) * step - span / 2
    x, y = np.meshgrid(axis, -axis)
    c = np.hypot(x, y) / R
    az = np.arctan2(x, y)
    p0 = math.radians(lat0)
    lat = np.arcsin(np.clip(math.sin(p0) * np.cos(c) + math.cos(p0) * np.sin(c) * np.cos(az), -1, 1))
    lon = math.radians(lon0) + np.arctan2(np.sin(az) * np.sin(c) * math.cos(p0),
                                          np.cos(c) - math.sin(p0) * np.sin(lat))
    z = 5 if step > 0.55 else 6
    img = sample(z, np.degrees(lat), np.degrees(lon))
    # gentle contrast stretch so flat maria still show detail
    lo, hi = np.percentile(img, [0.5, 99.5])
    if hi - lo < 90:
        mid = (hi + lo) / 2
        lo, hi = mid - 45, mid + 45
    img = np.clip((img - lo) / (hi - lo) * 245 + 5, 0, 255)
    return Image.fromarray(img.astype(np.uint8), "L")


# ---------- names ----------

def gazetteer():
    path = fetch(NAMES, CACHE / "nomenclature.kmz")
    with zipfile.ZipFile(path) as z:
        kml = z.read("MOON_nomenclature_center_pts.kml")
    ns = "{http://www.opengis.net/kml/2.2}"
    out = []
    for pm in ET.parse(io.BytesIO(kml)).iter(ns + "Placemark"):
        f = {s.get("name"): (s.text or "") for s in pm.iter(ns + "SimpleData")}
        lon = float(f["center_lon"])
        out.append({
            "name": pm.findtext(ns + "name").strip(),
            "type": f["type"],
            "d": float(f["diameter"]),
            "lat": float(f["center_lat"]),
            "lon": (lon + 180) % 360 - 180,
        })
    return out


def distance(a, b, c, d):
    p1, p2 = math.radians(a), math.radians(c)
    h = (math.sin((p2 - p1) / 2) ** 2
         + math.cos(p1) * math.cos(p2) * math.sin(math.radians(d - b) / 2) ** 2)
    return 2 * R * math.asin(min(1, math.sqrt(h)))


def bearing_word(a, b, c, d):
    """Compass direction from (a,b) to (c,d)."""
    p1, p2, dl = math.radians(a), math.radians(c), math.radians(d - b)
    th = math.degrees(math.atan2(math.sin(dl) * math.cos(p2),
                                 math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)))
    words = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
    return words[int((th % 360 + 22.5) // 45) % 8]


# Seas first, then the other broad areas
SEA_TYPES = ("Mare, maria", "Oceanus, oceani", "Sinus, sinūs", "Lacus, lacūs", "Palus, paludes")


def kind(f):
    return f["type"].split(",")[0]


def describe(lat, lon, names):
    craters = [f for f in names if kind(f) == "Crater" and f["d"] >= 20]
    seas = [f for f in names if kind(f) in ("Mare", "Oceanus", "Sinus", "Lacus", "Palus")]
    inside = [f for f in craters if distance(lat, lon, f["lat"], f["lon"]) <= f["d"] / 2]
    sea = [f for f in seas if distance(lat, lon, f["lat"], f["lon"]) <= f["d"] * 0.42]
    sea_name = min(sea, key=lambda f: f["d"])["name"] if sea else None
    if inside:
        text = "Inside the crater " + min(inside, key=lambda f: f["d"])["name"]
    else:
        near = min(craters, key=lambda f: distance(lat, lon, f["lat"], f["lon"]) - f["d"] / 2)
        km = distance(near["lat"], near["lon"], lat, lon)
        text = f"{round(km)} km {bearing_word(near['lat'], near['lon'], lat, lon)} of the crater {near['name']}"
    if sea_name:
        text = f"{sea_name}. {text}"
    return text


# ---------- places ----------

# name, latitude, longitude (east positive), note
LANDINGS = [
    ("Apollo 11 landing site", 0.674, 23.473, "Mare Tranquillitatis, 1969. First people on the Moon."),
    ("Apollo 12 landing site", -3.012, -23.422, "Oceanus Procellarum, 1969."),
    ("Apollo 14 landing site", -3.645, -17.471, "Fra Mauro highlands, 1971."),
    ("Apollo 15 landing site", 26.132, 3.634, "Beside Hadley Rille, 1971. First lunar rover."),
    ("Apollo 16 landing site", -8.973, 15.501, "Descartes highlands, 1972."),
    ("Apollo 17 landing site", 20.191, 30.772, "Taurus-Littrow valley, 1972. Last crewed landing of Apollo."),
    ("Luna 2 impact site", 29.1, 0.0, "1959. First made object to reach the Moon."),
    ("Luna 9 landing site", 7.08, -64.37, "Oceanus Procellarum, 1966. First soft landing."),
    ("Luna 16 landing site", -0.514, 56.364, "Mare Fecunditatis, 1970. First robotic sample return."),
    ("Luna 17 landing site (Lunokhod 1)", 38.238, -35.002, "Mare Imbrium, 1970. First rover."),
    ("Luna 21 landing site (Lunokhod 2)", 25.85, 30.45, "Le Monnier crater, 1973."),
    ("Luna 24 landing site", 12.714, 62.213, "Mare Crisium, 1976. Sample return."),
    ("Surveyor 1 landing site", -2.47, -43.34, "Oceanus Procellarum, 1966. First American soft landing."),
    ("Surveyor 7 landing site", -40.97, -11.51, "Ejecta blanket of Tycho, 1968."),
    ("Chang'e 3 landing site", 44.12, -19.51, "Mare Imbrium, 2013. Yutu rover."),
    ("Chang'e 4 landing site", -45.457, 177.589, "Von Kármán crater, 2019. First landing on the far side."),
    ("Chang'e 5 landing site", 43.06, -51.92, "Oceanus Procellarum, 2020. Sample return."),
    ("Chang'e 6 landing site", -41.64, -153.99, "Apollo basin, 2024. First samples from the far side."),
    ("Chandrayaan-3 landing site", -69.37, 32.32, "Southern highlands, 2023. India's first Moon landing."),
    ("SLIM landing site", -13.32, 25.25, "Near Shioli crater, 2024. Japan's first Moon landing."),
]

# name in the gazetteer, note
FEATURES = [
    ("Tycho", "Young crater with rays that cross much of the near side."),
    ("Copernicus", "Large rayed crater south of Mare Imbrium."),
    ("Kepler", "Small rayed crater in Oceanus Procellarum."),
    ("Aristarchus", "One of the brightest places on the Moon."),
    ("Plato", "Dark-floored crater north of Mare Imbrium."),
    ("Clavius", "Huge southern crater with an arc of smaller craters inside."),
    ("Ptolemaeus", "Old flat-floored crater near the middle of the near side."),
    ("Theophilus", "Sharp crater on the edge of Mare Nectaris."),
    ("Langrenus", "Large crater on the eastern edge of Mare Fecunditatis."),
    ("Petavius", "Crater with a long rille across its floor."),
    ("Grimaldi", "Very dark floor near the western limb."),
    ("Schickard", "Wide flooded crater in the southwest."),
    ("Gassendi", "Cracked-floor crater on the edge of Mare Humorum."),
    ("Archimedes", "Flooded crater in Mare Imbrium."),
    ("Posidonius", "Crater on the shore of Mare Serenitatis."),
    ("Aristoteles", "Large crater south of Mare Frigoris."),
    ("Eratosthenes", "Crater at the end of the Apennine mountains."),
    ("Sinus Iridum", "Half-drowned crater that makes a bay of Mare Imbrium."),
    ("Rupes Recta", "The Straight Wall, a long fault in Mare Nubium."),
    ("Vallis Alpes", "The Alpine Valley, cut through the Montes Alpes."),
    ("Vallis Schröteri", "The largest winding valley on the Moon."),
    ("Reiner Gamma", "A bright swirl with no height of its own."),
    ("Mare Crisium", "An oval sea near the eastern limb."),
    ("Mare Orientale", "Bull's-eye impact basin on the western limb."),
    ("Mare Moscoviense", "One of the few seas on the far side."),
    ("Tsiolkovskiy", "Dark floor and bright central peak on the far side."),
    ("Jackson", "Young rayed crater on the far side."),
    ("Giordano Bruno", "Very young crater with long rays."),
    ("King", "Far-side crater with a claw-shaped central peak."),
    ("Daedalus", "Crater near the middle of the far side."),
    ("Korolev", "Very large far-side basin."),
    ("Compton", "Far-northern crater with a ring inside."),
    ("Antoniadi", "Large southern far-side crater."),
    ("Van de Graaff", "Figure-eight crater on the far side."),
]


def spot_id(mode, lat, lon):
    return hashlib.sha1(f"{mode}:{lat:.3f}:{lon:.3f}".encode()).hexdigest()[:10]


def random_spots():
    """Even over the sphere between 65 S and 65 N, spaced apart, half near and half far."""
    rng = random.Random(1969)
    spots, counts = [], {True: 0, False: 0}
    limit = math.sin(math.radians(65))
    tries = 0
    while counts[True] < N_NEAR or counts[False] < N_FAR:
        tries += 1
        lat = math.degrees(math.asin(rng.uniform(-limit, limit)))
        lon = rng.uniform(-180, 180)
        near = abs(lon) < 90
        if counts[near] >= (N_NEAR if near else N_FAR):
            continue
        # keep near-side pictures clear of the limb
        if near and abs(lon) > 87:
            continue
        gap = 220 if tries < 20000 else 150
        if any(distance(lat, lon, a, b) < gap for a, b in spots):
            continue
        spots.append((lat, lon))
        counts[near] += 1
    return spots


def main():
    names = gazetteer()
    print(len(names), "named features")

    print("map")
    world = Image.new("L", (2048, 1024))
    for row in range(4):
        for col in range(8):
            world.paste(Image.open(tile(2, row, col)).convert("L"), (col * 256, row * 256))
    (ROOT / "img" / "spots").mkdir(parents=True, exist_ok=True)
    world.save(ROOT / "img" / "map.jpg", quality=82, optimize=True, progressive=True)

    places = []
    for lat, lon in random_spots():
        places.append({"set": "r", "lat": lat, "lon": lon, "span": RANDOM_SPAN,
                       "name": describe(lat, lon, names), "note": ""})
    for name, lat, lon, note in LANDINGS:
        places.append({"set": "f", "lat": lat, "lon": lon, "span": 250, "name": name, "note": note})
    by_name = {f["name"]: f for f in names}
    for name, note in FEATURES:
        f = by_name[name]
        span = round(min(800, max(250, f["d"] * 2.2)))
        label = name if name.split()[0] in ("Mare", "Sinus", "Rupes", "Vallis", "Reiner") else name + " crater"
        places.append({"set": "f", "lat": f["lat"], "lon": f["lon"], "span": span, "name": label, "note": note})

    keep = set()
    for i, p in enumerate(places):
        p["id"] = spot_id(p["set"], p["lat"], p["lon"])
        path = ROOT / "img" / "spots" / (p["id"] + ".jpg")
        keep.add(path.name)
        if not path.exists():
            render(p["lat"], p["lon"], p["span"]).save(path, quality=76, optimize=True, progressive=True)
        if i % 25 == 0:
            print(f"{i}/{len(places)}", flush=True)
    for old in (ROOT / "img" / "spots").glob("*.jpg"):
        if old.name not in keep:
            old.unlink()

    rows = [{"id": p["id"], "set": p["set"], "lat": round(p["lat"], 3), "lon": round(p["lon"], 3),
             "km": p["span"], "name": p["name"], "note": p["note"]} for p in places]
    (ROOT / "data").mkdir(exist_ok=True)
    body = ",\n".join(json.dumps(r, ensure_ascii=False) for r in rows)
    (ROOT / "data" / "spots.js").write_text(
        "// Written by tools/build.py. Do not edit by hand.\nconst SPOTS = [\n" + body + "\n];\n",
        encoding="utf-8")
    print("done:", len(rows), "places")


if __name__ == "__main__":
    main()
