# ha-dashboard

**Touch-Web-App für [Home Assistant](https://www.home-assistant.io/) im Stil der Apple-Home-App:** Räume, Favoriten, Szenen, Energiefluss und [evcc](https://evcc.io/)-Ladesteuerung in einer schnellen Oberfläche für iPad und iPhone. Sie ist für die ganze Familie gedacht, mit eigenen Einstellungen pro Benutzer und Freigaben für Kinder.

Die App besteht nur aus statischen Dateien, die Home Assistant selbst unter `/local/` ausliefert. Ein Add-on, eine Custom Integration oder ein eigener Server ist nicht nötig. Die Anmeldung läuft über den normalen Login von Home Assistant.

| Startseite | Räume |
|---|---|
| ![Startseite](docs/screenshots/home.jpg) | ![Räume](docs/screenshots/rooms.jpg) |
| **Energie** | **Laden** |
| ![Energie](docs/screenshots/energy.jpg) | ![Laden](docs/screenshots/charge.jpg) |

## Funktionen

**Steuern**
- Räume und Geräte kommen live aus den Bereichen in Home Assistant: neue Geräte und Räume erscheinen von selbst, ohne Neuinstallation
- Kacheln für Licht (mit Helligkeit), Steckdosen, Heizungsschalter, Rollläden, Markise, Garagentor, Klima, Schloss, Medien, Mähroboter, Fenster/Türen und Raumsensoren
- Tippen auf das Symbol schaltet, Tippen auf die Kachel öffnet die Detailansicht (Helligkeit, Position, Temperatur …)
- Statusleiste oben mit Wetter und Übersichten für Klima, Licht, Rollläden und Sicherheit
- Szenen auf der Startseite: alle Szenen (`scene.*`) aus Home Assistant, mit dem dort gewählten Namen und Icon. Skripte erscheinen nicht als Szenen; gibt es keine Szenen, fehlt der Abschnitt.

**Energie**
- Live-Energiefluss zwischen Solar, Netz, Hausbatterie und Haus
- Tageswerte: Solarertrag mit Prognose für heute und morgen, Verbrauch, Autarkie, Netzbezug, Einspeisung, Strompreis
- Tagesverlauf und die größten Verbraucher gerade
- Die Quellen kommen direkt aus dem Energie-Dashboard von Home Assistant

**Laden mit evcc**
- Pro Ladepunkt: Fahrzeug, Ladestand mit Reichweite und Ladelimit, Modus (Aus / Smart / Sofort), Leistung, geladene Energie, Sonnenanteil, Restzeit
- Ladelimit und Hausbatterie-Boost direkt umstellbar

**Pro Benutzer anpassbar** (wird in Home Assistant gespeichert, gilt auf allen Geräten)
- Langes Drücken auf eine Kachel öffnet das Kontextmenü: Favorit, Details, auf der Startseite ausblenden, doppelte Höhe, zu Kategorie hinzufügen
- „Ansicht bearbeiten“: Kacheln per Ziehen anordnen, Räume und eigene Kategorien in der Reihenfolge ändern, Geräte und Szenen ausblenden
- Eigene Kategorien auf der Startseite, z. B. „Abends“ oder „Garten“
- Eigenes Hintergrundbild: „…“ → „Hintergrundbild“ → Foto wählen (wird verkleinert in den Benutzerdaten von HA gespeichert)

**Benutzer-Zugriff (z. B. für Kinder)**
- Admins legen im „…“-Menü unter „Benutzer-Zugriff“ pro Benutzer fest, welche Räume, Geräte, Szenen und Reiter sichtbar sind
- Alles ist standardmäßig gesperrt; neue Geräte bleiben unsichtbar, bis sie freigegeben werden
- Die Regeln liegen zentral in Home Assistant (nur Admins dürfen sie ändern)

> **Wichtig:** Das ist reines Ausblenden in dieser App, keine Berechtigung in Home Assistant. Wer sich mit demselben Konto direkt an Home Assistant anmeldet, kann weiterhin alles steuern, was HA erlaubt.

**Als App auf iPad/iPhone**
- Über Teilen → „Zum Home-Bildschirm“ läuft sie im Vollbild mit eigenem Icon
- Hell/Dunkel automatisch, an iPadOS/iOS 26 angepasst (Statusleiste, sichere Bereiche)

## Voraussetzungen

- Home Assistant (getestet mit aktuellem Core) mit eingerichteten **Bereichen**: die App baut ihre Räume aus den Bereichen und den Geräten darin
- Für die Installation: Python 3 (nur Standardbibliothek) mit Zugriff auf den Konfigurationsordner von Home Assistant
- Optional: Energie-Dashboard in HA, [Forecast.Solar](https://www.home-assistant.io/integrations/forecast_solar/) für die Prognose, die [evcc-Integration](https://github.com/marq24/ha-evcc) für den Reiter „Laden“

## Installation

1. **Repo holen und Konfiguration anlegen**

   ```bash
   git clone https://github.com/nicx/ha-dashboard.git
   cd ha-dashboard
   cp config.example.json config.json
   ```

2. **`config.json` anpassen** (siehe unten).

3. **Installieren**

   ```bash
   python3 export.py
   ```

   Das erzeugt `app/setup.json` (die Einstellungen aus `config.json`) und `app/icons.js` (die benötigten Material-Design-Icons aus dem installierten HA-Frontend) und kopiert die App nach `www_dir`.

4. **Öffnen**: `http://<home-assistant>:8123/local/apple-home/index.html` aufrufen und mit dem HA-Konto anmelden. Auf iPad oder iPhone dann über Teilen → „Zum Home-Bildschirm“ als App ablegen.

Neue Geräte und Räume liest die App selbst aus Home Assistant. `export.py` braucht es nur noch nach Updates der App oder Änderungen an `config.json`; iPad und iPhone laden die neue Version beim nächsten Öffnen.

## Konfiguration (`config.json`)

| Schlüssel | Bedeutung |
|---|---|
| `www_dir` | Zielordner, normalerweise `<HA-Config>/www/apple-home` |
| `mdi_dir` | Ordner mit den MDI-Icons im installierten HA-Frontend (`…/site-packages/hass_frontend/static/mdi`) |
| `title` | Titel der Startseite |
| `rooms` | Bereichs-ID → `[Icon, Anzeigename]`; die Reihenfolge ist die Standardreihenfolge in der App. Nicht aufgeführte Bereiche erscheinen dahinter mit Name und Icon aus Home Assistant. Icons: [Material Design Icons](https://pictogrammers.com/library/mdi/) ohne `mdi:` |
| `exclude_rooms` | Bereichs-IDs, die nicht erscheinen sollen |
| `favorites` | Standard-Favoriten (Entitäts-IDs); jeder Benutzer kann sie selbst ändern |
| `persons` | `person.*`-Entitäten für „… zuhause“ unter dem Titel |
| `weather`, `outdoor` | Wetter-Entität und Außentemperatur-Sensor |
| `names` | Anzeigenamen, die den Namen aus HA überschreiben |
| `noise` | Regulärer Ausdruck für Entitäten, die nie erscheinen sollen |
| `temp_re`, `hum_re` | Welche Temperatur-/Feuchtesensoren als Raumwerte gelten |
| `switch_re` | Welche `switch.*` als Steckdose/Heizung angezeigt werden |
| `include` | Einzelne Entitäten, die trotz Filter immer erscheinen sollen (z. B. eine Steckdose, deren Name nicht zu `switch_re` passt); sie müssen in einem Bereich liegen |
| `room_entities` | Bereichs-ID → Entitäten ohne Registry-Eintrag, denen HA keinen Bereich geben kann (z. B. Schalter mancher Docker-Integrationen) |
| `media_re` | Welche `media_player.*` angezeigt werden |
| `forecast` | `today`/`tomorrow`: Sensoren für die Solarprognose |
| `loadpoints` | evcc-Ladepunkte: `id` wie in `sensor.evcc_<id>_…`, `name` für die Anzeige |

`config.json` ist in `.gitignore` eingetragen und bleibt lokal.

## Eigene Adresse über einen Reverse-Proxy (optional)

Die App braucht keine eigene Domain. Wer sie aber z. B. unter `https://zuhause.example.org/` haben möchte, lässt den Proxy nur die Startseite umschreiben und alles andere an Home Assistant durchreichen. Beispiel für [Caddy](https://caddyserver.com/):

```caddy
zuhause.example.org {
	rewrite / /local/apple-home/index.html
	reverse_proxy 192.168.1.10:8123
}
```

Login, WebSocket und `/local/` laufen dann unverändert über Home Assistant.

## Wie es funktioniert

- **Keine Build-Kette:** reines HTML, CSS und JavaScript ohne Framework
- **Live-Daten** über die WebSocket-API von Home Assistant (`get_states`, Zustandsänderungen, Dienste aufrufen)
- **Räume und Geräte** aus dem Bereichs-, Geräte- und Entitäts-Register; Änderungen dort übernimmt die laufende App nach wenigen Sekunden
- **Benutzereinstellungen** über `frontend/set_user_data`, **Freigaben** über `frontend/set_system_data` (nur Admins schreiben)
- **Energie** aus `energy/get_prefs` und den Langzeitstatistiken (`recorder/statistics_during_period`)
- **Cache:** Home Assistant liefert `/local/` mit 31 Tagen Cache aus. `index.html` ist deshalb nur ein fester Lader, der `style.css`, `icons.js` und `app.js` mit der Version aus `version.json` (wird nie gecacht) nachlädt. So kommen Updates sofort an.

## Aufbau

```
app/            die App: index.html (Lader), app.js, style.css, Manifest, App-Icons
export.py       erzeugt setup.json + icons.js und installiert die App
icon/           App-Icon als SVG; `swift icon/render.swift` erzeugt die PNGs (macOS)
docs/           Screenshots
```

## Hinweise

- Ein privates Projekt ohne Verbindung zu Apple oder Home Assistant. „Apple Home“ ist nur die optische Vorlage.
- Die Oberfläche ist auf Deutsch.
- Die Icons stammen aus [Material Design Icons](https://pictogrammers.com/library/mdi/) und werden bei der Installation bzw. bei Bedarf aus dem installierten HA-Frontend übernommen, nicht mit diesem Repo verteilt.

## Lizenz

MIT, siehe [LICENSE](LICENSE).
