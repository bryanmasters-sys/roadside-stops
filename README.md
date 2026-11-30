# Roadside Stops

A small phone web app for saved Kansas restaurants: what's near, what's on the way, and whether it will be open when you get there.

- `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `icons/`: the app (static, served by GitHub Pages).
- `data/places.json`: the place list the app reads.
- `data/master_2026-11-30.csv`: the original collection (sources and ranks).
- `data/overrides.json`: hand-checked corrections applied after each Google refresh.
- `tools/`: scripts that refresh `places.json` from Google Places (run from a Claude session with the API key saved as a network secret; the key is never stored here).

Drive times come from the public OSRM server and destination search from Photon, both using OpenStreetMap data. "Been there" marks are stored only on the phone, with a backup/restore option at the bottom of the app.
