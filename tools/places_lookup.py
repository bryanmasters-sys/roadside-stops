"""One Text Search (New) call per restaurant; saves raw responses.

The API key is injected by the environment's network proxy, so none is set here.
Usage: python3 places_lookup.py <master.csv> <out.json> [--all | place_id ...]
  no ids: look up only places not already in <out.json> (new additions)
  ids:    look up just those places again
  --all:  look up every place again (the monthly refresh)
"""
import csv
import json
import sys
import time

import requests

URL = "https://places.googleapis.com/v1/places:searchText"
FIELDS = ",".join(
    "places." + f
    for f in [
        "id",
        "displayName",
        "formattedAddress",
        "location",
        "nationalPhoneNumber",
        "regularOpeningHours",
        "businessStatus",
        "googleMapsUri",
        "utcOffsetMinutes",
        "primaryTypeDisplayName",
        "websiteUri",
        "rating",
        "userRatingCount",
        "editorialSummary",
    ]
)
# Rough box around Kansas, so results stay in-state.
KANSAS = {"rectangle": {"low": {"latitude": 36.99, "longitude": -102.06},
                        "high": {"latitude": 40.01, "longitude": -94.58}}}


def query_for(row):
    parts = [row["name"]]
    if row["street_address"]:
        parts.append(row["street_address"])
    parts.append(f'{row["city"]}, KS')
    return ", ".join(parts)


def main():
    src, out = sys.argv[1], sys.argv[2]
    refresh_all = "--all" in sys.argv[3:]
    only = set(a for a in sys.argv[3:] if a != "--all")
    with open(src, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    results = {}
    try:
        with open(out) as f:
            results = json.load(f)
    except FileNotFoundError:
        pass
    calls = 0
    for row in rows:
        pid = row["place_id"]
        if only and pid not in only:
            continue
        if not only and not refresh_all and pid in results:
            continue
        q = query_for(row)
        r = requests.post(
            URL,
            headers={"Content-Type": "application/json", "X-Goog-FieldMask": FIELDS},
            json={"textQuery": q, "pageSize": 3, "locationRestriction": KANSAS},
            timeout=30,
        )
        calls += 1
        results[pid] = {"query": q, "status": r.status_code, "response": r.json()}
        if r.status_code != 200:
            print(pid, "HTTP", r.status_code, r.text[:200])
        time.sleep(0.2)
    with open(out, "w") as f:
        json.dump(results, f, indent=1)
    print(f"{calls} calls made; {len(results)} records saved to {out}")


if __name__ == "__main__":
    main()
