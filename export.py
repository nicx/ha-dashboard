#!/usr/bin/env python3
"""Erzeugt app/layout.json + app/icons.js aus den HA-Bereichen und kopiert die App nach <config>/www/apple-home.

Aufruf:  python export.py   (braucht aiohttp, z. B. aus dem venv von Home Assistant)
Bei neuen Geräten/Räumen einfach erneut ausführen.
"""
import hashlib, json, pathlib, re, shutil
import ws

HERE = pathlib.Path(__file__).parent
APP = HERE / "app"
# Alles Hausspezifische steht in config.json (Vorlage: config.example.json)
CFG = json.loads((HERE / "config.json").read_text())
WWW = pathlib.Path(CFG["www_dir"]).expanduser()
MDI = pathlib.Path(CFG["mdi_dir"]).expanduser()
ROOMS = {k: tuple(v) for k, v in CFG["rooms"].items()}  # area_id: (Icon, Name)
FAVORITES, PERSONS, OUTDOOR, WEATHER, NAMES = CFG["favorites"], CFG["persons"], CFG["outdoor"], CFG["weather"], CFG["names"]
NOISE, TEMP_RE, HUM_RE = (re.compile(CFG[k]) for k in ("noise", "temp_re", "hum_re"))
SWITCH_RE, MEDIA_RE = CFG["switch_re"], CFG["media_re"]
INCLUDE = set(CFG.get("include", []))  # Entitäten, die trotz Filter immer erscheinen sollen

ent_reg, dev_reg, states = (r["result"] for r in ws.call(
    {"type": "config/entity_registry/list"}, {"type": "config/device_registry/list"}, {"type": "get_states"}))
dev_area = {d["id"]: d["area_id"] for d in dev_reg}
st = {s["entity_id"]: s for s in states}
by_area = {}
for e in ent_reg:
    if e["disabled_by"] or e["hidden_by"] or e["entity_category"] or e["entity_id"] not in st:
        continue
    a = e["area_id"] or dev_area.get(e["device_id"])
    if a:
        by_area.setdefault(a, []).append(e["entity_id"])

# Entitäten ohne Registry-Eintrag (z. B. Docker-Container-Schalter, kein Bereich möglich) einem Raum zuordnen
EXTRA = CFG.get("room_entities", {})  # {"area_id": ["switch.x", ...]}
for a, ents in EXTRA.items():
    by_area.setdefault(a, []).extend(e for e in ents if e in st and e not in by_area.get(a, []))
EXTRA_ALL = {e for ents in EXTRA.values() for e in ents}

dom = lambda e: e.split(".")[0]
attrs = lambda e: st[e]["attributes"]
name = lambda e: NAMES.get(e) or attrs(e).get("friendly_name", e)
dc = lambda e: attrs(e).get("device_class")


def pick(area, domain, pred=lambda e: True):
    return sorted(e for e in by_area.get(area, []) if dom(e) == domain and not NOISE.search(e) and pred(e))


def light(e):
    modes = set(attrs(e).get("supported_color_modes") or []) - {"onoff"}
    return {"id": e, "t": "light", "name": name(e), "dim": bool(modes)}


def cover(e):
    kind = "garage" if dc(e) == "garage" else "awning" if "markise" in e or dc(e) == "awning" else "shutter"
    return {"id": e, "t": "cover", "name": name(e), "kind": kind,
            "pos": bool(attrs(e).get("supported_features", 0) & 4)}


rooms = []
for area, (ic, rname) in ROOMS.items():
    if area not in by_area:
        continue
    lights = pick(area, "light")
    items = [light(e) for e in lights]
    items += [{"id": e, "t": "switch", "name": name(e)} for e in pick(area, "switch")
              if (re.search(SWITCH_RE, e) or e in INCLUDE or e in EXTRA_ALL)
              and not any(l.split(".")[1].startswith(e.split(".")[1]) for l in lights)]
    items += [cover(e) for e in pick(area, "cover")]
    items += [{"id": e, "t": "climate", "name": name(e)} for e in pick(area, "climate")]
    items += [{"id": e, "t": "lock", "name": name(e)} for e in pick(area, "lock")]
    items += [{"id": e, "t": "media", "name": name(e)} for e in pick(area, "media_player",
              lambda e: re.search(MEDIA_RE, e))]
    items += [{"id": e, "t": "mower", "name": name(e)} for e in pick(area, "lawn_mower")]
    items += [{"id": e, "t": "contact", "name": name(e), "kind": dc(e)} for e in pick(
        area, "binary_sensor", lambda e: dc(e) in ("window", "door", "opening", "garage_door"))]
    temps = pick(area, "sensor", lambda e: dc(e) == "temperature" and TEMP_RE.search(e))
    hums = pick(area, "sensor", lambda e: dc(e) == "humidity" and HUM_RE.search(e))
    co2 = pick(area, "sensor", lambda e: dc(e) == "carbon_dioxide")
    SN = {"temperature": "Temperatur", "humidity": "Luftfeuchtigkeit", "carbon_dioxide": "CO₂"}
    items += [{"id": e, "t": "sensor", "name": SN.get(dc(e), name(e))} for e in temps + hums + co2]
    rooms.append({"id": area, "name": rname, "icon": ic, "temp": temps[0] if temps else None,
                  "hum": hums[0] if hums else None, "items": items})

by_id = {i["id"]: i for r in rooms for i in r["items"]}

# Szenen: nur echte Home-Assistant-Szenen (scene.*), keine festen und keine Skripte
hidden = {e["entity_id"] for e in ent_reg if e["disabled_by"] or e["hidden_by"]}
scenes = []
for e in sorted((e for e in st if dom(e) == "scene" and e not in hidden), key=lambda e: name(e).lower()):
    icon = (attrs(e).get("icon") or "").removeprefix("mdi:") or "palette-outline"
    scenes.append({"name": name(e), "icon": icon, "domain": "scene", "service": "turn_on", "entities": [e]})
layout = {
    "title": CFG.get("title", "Zuhause"), "weather": WEATHER, "outdoor": OUTDOOR, "persons": PERSONS,
    "favorites": [by_id[f] for f in FAVORITES if f in by_id],
    "scenes": scenes,
    "forecast": CFG.get("forecast", {}), "loadpoints": CFG.get("loadpoints", []),
    "rooms": rooms,
}

# Icons: nur die benötigten aus dem in HA mitgelieferten MDI-Satz übernehmen
needed = {"image-outline", "palette-outline", "account-child-outline", "arrow-collapse-vertical", "arrow-expand-vertical", "chevron-up", "delete-outline", "pencil-outline", "checkbox-marked-circle", "checkbox-blank-circle-outline", "folder-plus-outline", "tag-outline", "eye", "eye-off", "ev-station", "car-electric", "ev-plug-type2", "battery-charging-high", "home-battery", "minus", "plus", "lightning-bolt", "solar-power-variant", "transmission-tower-import", "transmission-tower-export", "home-lightning-bolt", "battery-high", "battery-arrow-up", "battery-arrow-down", "weather-sunny", "currency-eur", "leaf", "star", "star-outline", "star-off", "pencil", "restore", "tune-variant", "home", "lightbulb", "lightbulb-outline", "lightbulb-off", "lightbulb-group", "power-plug", "power-plug-off",
          "blinds", "blinds-open", "window-shutter", "window-shutter-open", "awning", "awning-outline",
          "garage-variant", "garage-open-variant", "lock", "lock-open-variant", "thermometer", "snowflake", "fire",
          "air-conditioner", "fan", "television", "television-play", "speaker", "window-closed-variant",
          "window-open-variant", "door-closed", "door-open", "shield-home", "chevron-down", "chevron-left",
          "chevron-right", "dots-horizontal", "refresh", "logout", "minus", "plus", "close", "stop", "arrow-up",
          "arrow-down", "help-circle", "robot-mower", "heating-coil", "radiator", "water-percent", "molecule-co2",
          "account-multiple", "weather-sunny", "weather-night", "weather-cloudy", "weather-partly-cloudy",
          "weather-rainy", "weather-pouring", "weather-snowy", "weather-fog", "weather-windy",
          "weather-lightning", "weather-hail", "weather-snowy-rainy", "weather-lightning-rainy",
          "weather-windy-variant", "weather-sunny-alert", "weather-cloudy-alert", "power", "wifi-off",
          "cog", "flash", "floor-plan", "thermostat", "roller-shade", "roller-shade-closed"} | {i for i, _ in ROOMS.values()} | {sc["icon"] for sc in scenes}
paths = {}
for f in MDI.glob("*.json"):
    if f.name.startswith("icon"):
        continue
    for k, v in json.load(open(f)).items():
        if k in needed:
            paths[k] = v
missing = needed - set(paths)
if missing:
    print("Icons fehlen:", sorted(missing))
APP.joinpath("layout.json").write_text(json.dumps(layout, ensure_ascii=False, indent=1))
APP.joinpath("icons.js").write_text("window.ICONS=" + json.dumps(paths, separators=(",", ":")) + ";\n")

# HA liefert /local/ mit 31 Tagen Cache aus: index.html bleibt fest und lädt die Dateien mit dieser Version
h = hashlib.sha1()
for name in ("app.js", "style.css", "icons.js"):
    h.update(APP.joinpath(name).read_bytes())
APP.joinpath("version.json").write_text(json.dumps({"v": h.hexdigest()[:10]}) + "\n")

WWW.mkdir(parents=True, exist_ok=True)
for f in APP.iterdir():
    shutil.copy2(f, WWW / f.name)
print(f"{len(rooms)} Räume, {sum(len(r['items']) for r in rooms)} Geräte, {len(paths)} Icons -> {WWW}")
