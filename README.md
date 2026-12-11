# Moon guesser

A guessing game for the lunar surface. Each round shows a close-up of a spot on the Moon. Drop a pin on a map of the whole Moon. The score depends on the distance along the surface, measured on a sphere with a radius of 1,737.4 km.

Play: https://myceliation.github.io/moon-guesser/

- Five rounds a game. The daily game uses the same five places for everyone on the same date. A random game picks new places.
- Three maps: whole Moon, near side only, and famous sites (Apollo, Luna, Chang'e and other landing sites, plus named craters, seas and valleys).
- The result screen names each place and gives a share text.
- Score per round: 5,000 × exp(−(km − 10) / 700), at most 5,000.

## Sources

- Pictures: Lunar Reconnaissance Orbiter Camera wide-angle global mosaic (NASA, Goddard Space Flight Center, Arizona State University), from NASA Moon Trek tiles. Public domain.
- Names: Gazetteer of Planetary Nomenclature (International Astronomical Union, USGS Astrogeology Science Center).

## Rebuild the pictures

```
pip install numpy pillow
python tools/build.py
```

The script downloads the tiles and the gazetteer into `tools/cache` (not published), then writes `img/` and `data/spots.js`. The page needs no network access after that.

## Licence

Viral Public License. See LICENSE.
