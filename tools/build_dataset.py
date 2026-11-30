"""Merge the master CSV with Google Places results into the app's places.json.

Usage: python3 build_dataset.py <master.csv> <places_raw.json> <town_centers_raw.json> <out.json>
"""
import csv
import json
import re
import sys
from difflib import SequenceMatcher

CHECKED = __import__("datetime").date.today().isoformat()

# Google's top hit was not the listed business; keep these at town level.
UNRESOLVED = {
    "KS-073": ("Wellington, KS", "Food truck with no fixed location, and no Google listing found. "
               "The location is the town center only."),
}

# Hand-checked corrections, applied last so a Google refresh never overwrites them.
OVERRIDES_FILE = "data/overrides.json"

SOURCE_LABELS = {
    "kansas_burger_tour_rank": "Kansas Burger Tour",
    "burger_video_rank": "Hidden Kansas burger video",
    "fried_chicken_video_rank": "Hidden Kansas fried chicken video",
    "small_town_video_rank": "Hidden Kansas small-town video",
}

GENERIC_NOTE = ("Name and town transcribed from ranked image. Street address, phone, current name, "
                "and operating status have not been researched.")


def norm(s):
    s = s.lower().replace("&", "and").replace("'", "").replace("’", "")
    s = re.sub(r"\b(the|restaurant|bar and grill|and)\b", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def digits(s):
    return re.sub(r"\D", "", s or "")[-10:]


def fmt_phone(d):
    return f"{d[0:3]}-{d[3:6]}-{d[6:]}" if len(d) == 10 else ""


def main():
    src, raw_path, towns_path, out_path = sys.argv[1:5]
    with open(src, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    def load(path, default):
        try:
            with open(path) as f:
                return json.load(f)
        except FileNotFoundError:
            return default

    # Raw Google responses are not committed, so a fresh session may only have
    # lookups for new places; everything else is carried over from places.json.
    raw = load(raw_path, {})
    towns = load(towns_path, {})
    existing = {p["id"]: p for p in load(out_path, {"places": []})["places"]}

    places = []
    for row in rows:
        pid = row["place_id"]
        sources = [
            {"label": label, "rank": int(row[col])}
            for col, label in SOURCE_LABELS.items()
            if row[col].strip()
        ]
        if not sources:
            # Places added later: `sources` holds free text, e.g. "Recommended by Dave".
            sources = [{"label": s.strip(), "rank": None} for s in row["sources"].split("|") if s.strip()]
        rec = {
            "id": pid,
            "name": row["name"],
            "city": row["city"],
            "sources": sources,
            "prior_hours_note": row["hours_notes"] or None,
            "notes": None if row["notes"] == GENERIC_NOTE else (row["notes"] or None),
            "checked": CHECKED,
        }

        fresh = (UNRESOLVED[pid][0] in towns) if pid in UNRESOLVED else bool(
            raw.get(pid, {}).get("response", {}).get("places"))
        if not fresh:
            if pid in existing:
                old = existing[pid]
                old.update({k: rec[k] for k in ("name", "city", "sources", "prior_hours_note", "notes")})
                places.append(old)
            else:
                print(f"WARNING: no Google data for {pid} {row['name']}; run places_lookup.py first")
            continue

        if pid in UNRESOLVED:
            town, why = UNRESOLVED[pid]
            loc = towns[town]["places"][0]["location"]
            rec.update({
                "match": "unresolved",
                "match_note": why,
                "address": None,
                "phone": None,
                "alt_phone": None,
                "cuisine": "Burgers",
                "lat": loc["latitude"],
                "lng": loc["longitude"],
                "location_precision": "town center",
                "maps_url": "https://www.google.com/maps/search/?api=1&query="
                            + (row["name"] + ", " + town).replace(" ", "+").replace("&", "%26"),
                "google_place_id": None,
                "google_name": None,
                "tz": "America/Chicago",
                "hours": None,
                "hours_text": None,
                "rating": None,
                "rating_count": None,
                "summary": None,
            })
            places.append(rec)
            continue

        g = raw[pid]["response"]["places"][0]
        gname = g["displayName"]["text"]
        names = [row["name"]] + [a.strip() for a in row["aliases"].split("/") if a.strip()]
        sim = max(SequenceMatcher(None, norm(n), norm(gname)).ratio() for n in names)

        gphone = digits(g.get("nationalPhoneNumber"))
        our_phone = digits(row["phone"])
        phone = our_phone or gphone
        alt = gphone if (our_phone and gphone and gphone != our_phone) else ""

        gaddr = g.get("formattedAddress", "").removesuffix(", USA")
        if row["street_address"]:
            zipm = re.search(r"KS (\d{5})", gaddr)
            address = f'{row["street_address"]}, {row["city"]}, KS' + (f" {zipm.group(1)}" if zipm else "")
        elif re.match(r"^\d", gaddr):
            address = gaddr
        else:
            address = None  # Google has a pin but no street address

        if row["cuisine"] == "Burgers (ranked list)":
            cuisine = (g.get("primaryTypeDisplayName") or {}).get("text") or "Burgers"
        else:
            cuisine = row["cuisine"]

        hours = g.get("regularOpeningHours")
        rec.update({
            "match": "confirmed" if sim >= 0.75 else "likely",
            "match_note": None,
            "address": address,
            "phone": fmt_phone(phone) or None,
            "alt_phone": fmt_phone(alt) or None,
            "cuisine": cuisine,
            "lat": g["location"]["latitude"],
            "lng": g["location"]["longitude"],
            "location_precision": "google pin",
            "maps_url": g.get("googleMapsUri"),
            "google_place_id": g["id"],
            "google_name": gname if sim < 0.75 else None,
            "business_status": g.get("businessStatus"),
            "tz": "America/Denver" if g.get("utcOffsetMinutes") == -420 else "America/Chicago",
            "hours": hours.get("periods") if hours else None,
            "hours_text": hours.get("weekdayDescriptions") if hours else None,
            "website": g.get("websiteUri"),
            "rating": g.get("rating"),
            "rating_count": g.get("userRatingCount"),
            "summary": (g.get("editorialSummary") or {}).get("text"),
        })
        places.append(rec)

    try:
        overrides = json.load(open(OVERRIDES_FILE))
    except FileNotFoundError:
        overrides = {}
    for p in places:
        for k, v in overrides.get(p["id"], {}).items():
            if not k.startswith("_"):
                p[k] = v

    with open(out_path, "w") as f:
        json.dump({"checked": max(p["checked"] for p in places), "places": places}, f, indent=1, ensure_ascii=False)
    from collections import Counter
    print(len(places), "places;", Counter(p["match"] for p in places))
    print("no phone:", [p["name"] for p in places if not p["phone"]])
    print("no street address:", [p["name"] for p in places if not p["address"]])
    print("no hours:", [p["name"] for p in places if not p["hours"]])
    print("mountain time:", [p["name"] for p in places if p["tz"] == "America/Denver"])


if __name__ == "__main__":
    main()
