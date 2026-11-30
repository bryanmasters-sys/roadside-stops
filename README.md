# Roadside Stops

A small phone web app for saved Kansas restaurants: what's near, what's on the way, and whether it will be open when you get there.

- `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `icons/`: the app (static, served by GitHub Pages).
- `data/places.json`: the place list the app reads.
- `data/master_2026-11-30.csv`: the original collection (sources and ranks).
- `data/overrides.json`: hand-checked corrections applied after each Google refresh.
- `tools/`: scripts that refresh `places.json` from Google Places (run from a Claude session with the API key saved as a network secret; the key is never stored here).

Maps use the Google Maps JavaScript API with a browser key restricted to this site. The key is pasted once into the app on the phone and stored only there, never in this repository. Drive times come from the public OSRM server and destination search from Photon, both using OpenStreetMap data. "Been there" marks are stored only on the phone, with a backup/restore option at the bottom of the app.

## Adding a place

Ask Claude in a cloud session on the environment that holds the Google Places key (saved as a network secret for `places.googleapis.com`, header `X-Goog-Api-Key`), with this repository attached. Give the name, town, and who recommended it or why.

1. Append a row to `data/master_2026-11-30.csv` with the next `place_id` (`KS-086`, …), `name`, `city`, `state`=KS, `country`=US, and the reason in `sources` (free text such as `Recommended by Dave`; use ` | ` between several). Leave the rank columns blank unless it comes from one of the four original sources.
2. `python3 -I tools/places_lookup.py data/master_2026-11-30.csv data/places_raw.json KS-086` (one Google lookup).
3. `python3 -I tools/review_matches.py data/master_2026-11-30.csv data/places_raw.json` and confirm the new row matched the right business. If Google has it wrong, put a hand-checked entry in `data/overrides.json`.
4. `python3 -I tools/build_dataset.py data/master_2026-11-30.csv data/places_raw.json data/town_centers_raw.json data/places.json`, then commit and push. GitHub Pages republishes in a minute or two.

Places already in `places.json` are carried over when their raw Google results aren't in the session.

## Monthly refresh

Google's terms expect hours and other details to be refreshed rather than kept indefinitely. About once a month: `places_lookup.py … --all` (about 85 lookups, inside the free monthly allowance), rebuild, review, push.
