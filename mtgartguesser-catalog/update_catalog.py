#!/usr/bin/env python3
"""Build the local MTG Art Guesser catalog from Scryfall's official bulk data."""
import datetime as dt
import gzip
import json
import os
import re
import urllib.request

import ijson

OUT = "mtgartguesser-catalog/catalog.json"
USER_AGENT = "Crackpacks-MTG-Art-Guesser/1.0 (+https://crackpacks.org/mtgartguesser-catalog/)"
HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}


def get_json(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as response:
        return json.load(response)


def numeric(value):
    try:
        float(value)
        return True
    except (TypeError, ValueError):
        return False


def has_art_crop(card):
    if (card.get("image_uris") or {}).get("art_crop"):
        return True
    return any((face.get("image_uris") or {}).get("art_crop")
               for face in (card.get("card_faces") or []))


def iter_bulk_cards(meta):
    url = meta.get("jsonl_download_uri") or meta.get("download_uri")
    if not url:
        raise RuntimeError("Scryfall bulk metadata has no download URL.")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    response = urllib.request.urlopen(req, timeout=300)
    stream = gzip.GzipFile(fileobj=response) if url.endswith(".gz") else response
    if ".jsonl" in url:
        for raw in stream:
            line = raw.decode("utf-8").strip()
            if line:
                yield json.loads(line)
    else:
        yield from ijson.items(stream, "item")


def eligible(card, set_types):
    if "Creature" not in (card.get("type_line") or ""):
        return False
    if "paper" not in (card.get("games") or []):
        return False
    if card.get("set") == "unk" or card.get("promo") or card.get("digital"):
        return False
    if card.get("is_rebalanced") or card.get("layout") == "token":
        return False
    if set_types.get(card.get("set"), "") in ("duel_deck", "memorabilia", "alchemy"):
        return False
    if not numeric(card.get("power")) or not numeric(card.get("toughness")):
        return False
    if not numeric(card.get("cmc")) or float(card["cmc"]) < 0:
        return False
    return has_art_crop(card)


def compact(card):
    faces = card.get("card_faces") or []
    compact_faces = []
    for face in faces:
        image = face.get("image_uris") or {}
        compact_faces.append({
            "name": face.get("name"),
            "artist": face.get("artist"),
            "image_uris": {"art_crop": image["art_crop"]} if image.get("art_crop") else {},
        })
    image = card.get("image_uris") or {}
    return {
        "id": card.get("id"),
        "name": card.get("name"),
        "artist": card.get("artist") or (faces[0].get("artist") if faces else None),
        "scryfall_uri": card.get("scryfall_uri"),
        "power": card.get("power"),
        "toughness": card.get("toughness"),
        "cmc": card.get("cmc"),
        "color_identity": card.get("color_identity") or [],
        "set": card.get("set"),
        "set_name": card.get("set_name"),
        "image_uris": {"art_crop": image["art_crop"]} if image.get("art_crop") else {},
        "card_faces": compact_faces,
    }


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bulk = get_json("https://api.scryfall.com/bulk-data")
    source = next((x for x in bulk.get("data", []) if x.get("type") == "default_cards"), None)
    if not source:
        raise RuntimeError("Scryfall default_cards bulk dataset was not found.")

    source_sets = get_json("https://api.scryfall.com/sets").get("data", [])
    set_types = {s.get("code"): s.get("set_type", "") for s in source_sets}
    sets = [
        {"code": s.get("code"), "name": s.get("name"), "set_type": s.get("set_type")}
        for s in source_sets
        if s.get("code") != "unk"
        and (s.get("name") or "").strip().lower() != "hachette uk"
        and not re.search(r"unknown\s*event", s.get("name") or "", re.I)
        and s.get("set_type") not in ("memorabilia", "duel_deck", "alchemy", "promo", "token")
    ]

    cards = []
    for card in iter_bulk_cards(source):
        if eligible(card, set_types):
            cards.append(compact(card))
    cards.sort(key=lambda c: ((c.get("name") or "").casefold(), c.get("set") or "", c.get("id") or ""))

    payload = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "source_updated_at": source.get("updated_at"),
        "source": "Scryfall default_cards bulk data",
        "card_count": len(cards),
        "filters": ["creature", "paper", "non-promo", "non-digital", "not-rebalanced",
                    "not-token", "not-unknown-event", "not-duel-deck",
                    "numeric-power-and-toughness", "nonnegative-mana-value", "art-crop-available"],
        "sets": sets,
        "cards": cards,
    }
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as output:
        json.dump(payload, output, ensure_ascii=False, separators=(",", ":"))
        output.write("\n")
    os.replace(tmp, OUT)
    print(f"Built {len(cards):,} eligible cards across {len(sets):,} sets.")
    print(f"Source snapshot updated: {source.get('updated_at')}")
    print(f"Output size: {os.path.getsize(OUT) / (1024 * 1024):.1f} MiB")


if __name__ == "__main__":
    main()
