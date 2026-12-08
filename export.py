#!/usr/bin/env python3
"""Installiert die App nach <config>/www/apple-home: setup.json (aus config.json), Icons und Dateien.

Aufruf:  python3 export.py
Nur nötig zur Installation, nach Updates der App oder Änderungen an config.json.
Neue Geräte und Räume liest die App selbst aus Home Assistant.
"""
import hashlib, json, pathlib, shutil

HERE = pathlib.Path(__file__).parent
APP = HERE / "app"
# Alles Hausspezifische steht in config.json (Vorlage: config.example.json)
CFG = json.loads((HERE / "config.json").read_text())
WWW = pathlib.Path(CFG["www_dir"]).expanduser()
MDI = pathlib.Path(CFG["mdi_dir"]).expanduser()
# Diese Schlüssel bekommt die App (Pfade u. Ä. bleiben hier)
SETUP = ("title", "rooms", "exclude_rooms", "favorites", "persons", "outdoor", "weather", "names", "noise", "temp_re",
         "hum_re", "switch_re", "media_re", "include", "room_entities", "forecast", "loadpoints")

# Icons: die fest benötigten aus dem in HA mitgelieferten MDI-Satz (weitere lädt die App bei Bedarf selbst)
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
          "cog", "flash", "floor-plan", "thermostat", "roller-shade", "roller-shade-closed"} | {r[0] for r in CFG.get("rooms", {}).values()}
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
APP.joinpath("setup.json").write_text(json.dumps({k: CFG[k] for k in SETUP if k in CFG}, ensure_ascii=False, indent=1))
APP.joinpath("icons.js").write_text("window.ICONS=" + json.dumps(paths, separators=(",", ":")) + ";\n")

# HA liefert /local/ mit 31 Tagen Cache aus: index.html bleibt fest und lädt die Dateien mit dieser Version
h = hashlib.sha1()
for name in ("app.js", "style.css", "icons.js"):
    h.update(APP.joinpath(name).read_bytes())
APP.joinpath("version.json").write_text(json.dumps({"v": h.hexdigest()[:10]}) + "\n")

WWW.mkdir(parents=True, exist_ok=True)
for f in APP.iterdir():
    shutil.copy2(f, WWW / f.name)
print(f"Installiert: {len(paths)} Icons -> {WWW}")
