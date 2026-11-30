"""Compare each Google result with the master record and flag doubtful matches."""
import csv
import json
import re
import sys
from difflib import SequenceMatcher


def norm(s):
    s = s.lower().replace("&", "and").replace("'", "").replace("’", "")
    s = re.sub(r"\b(the|restaurant|bar and grill|and)\b", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def digits(s):
    return re.sub(r"\D", "", s or "")[-10:]


def main():
    src, raw = sys.argv[1], sys.argv[2]
    with open(src, encoding="utf-8-sig") as f:
        rows = {r["place_id"]: r for r in csv.DictReader(f)}
    with open(raw) as f:
        res = json.load(f)
    for pid, row in rows.items():
        places = res[pid]["response"].get("places", [])
        if not places:
            print(f"{pid} | {row['name']} ({row['city']}) | NO RESULT")
            continue
        p = places[0]
        gname = p["displayName"]["text"]
        addr = p.get("formattedAddress", "")
        names = [row["name"]] + [a.strip() for a in row["aliases"].split("/") if a.strip()]
        sim = max(SequenceMatcher(None, norm(n), norm(gname)).ratio() for n in names)
        city_ok = row["city"].lower() in addr.lower()
        phone_ok = (not row["phone"]) or digits(row["phone"]) == digits(p.get("nationalPhoneNumber"))
        status = p.get("businessStatus", "?")
        flags = []
        if sim < 0.75:
            flags.append(f"name {sim:.2f}")
        if not city_ok:
            flags.append("CITY")
        if not phone_ok:
            flags.append("PHONE")
        if status != "OPERATIONAL":
            flags.append(status)
        if not p.get("regularOpeningHours"):
            flags.append("no-hours")
        mark = "OK " if not flags else "?? "
        print(f"{mark}{pid} | {row['name']} ({row['city']}) -> {gname} | {addr} | "
              f"{p.get('nationalPhoneNumber','-')} | {' '.join(flags)}")


if __name__ == "__main__":
    main()
