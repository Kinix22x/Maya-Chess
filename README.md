# Maia Chess – modularer Website-Start

Dies ist das eigene Website-Grundgerüst für das Maia-Chess-Projekt. Die Oberfläche ist responsiv und in getrennte Seiten/JavaScript-Module aufgeteilt.

## Enthalten
- `index.html`: Dashboard und Projekt-Roadmap
- `setup.html`: Seite, Elo (600–2600), Eröffnung und Bedenkzeit konfigurieren
- `openings.html`: eingebaute Eröffnungsvorlagen sowie eigene lokale Einträge verwalten
- `game.html`: transparenter Integrationsstatus; zeigt die letzte Konfiguration
- `src/js/storage.js`: lokale Speicherung
- `src/js/opening-data.js`: Eröffnungskatalog
- `src/js/features/`: getrennte Logik je Funktion

## Wichtig: Engine-Status
**Die echte Maia-Engine ist in diesem Startpaket noch nicht eingebunden.** Es gibt absichtlich keinen Ersatz-Bot. Der echte Maia-Spielbereich kann vorerst separat unter https://mobilemaia.org/play/ getestet werden.

## Nächster technischer Schritt
Die Browser-Ausgabe von Mobile Maia wird aus dem Quellcode gebaut und anschließend als `/play/`-Bundle in diese Website integriert. Die eigentliche Flutter-App nutzt Browser-Adapter und Maia-5M-Inferenz; das ist keine simple JavaScript-Bot-Bibliothek.

Upstream:
- Website/Browser-Build: https://github.com/Dash1971/mobilemaia.org
- Android-App-Quellcode: https://github.com/Dash1971/maia-chess-android
- Browser-App testen: https://mobilemaia.org/play/

Die Integration muss die Upstream-Lizenzbedingungen beachten. Das Mobile-Maia-Websiteprojekt ist AGPL-3.0-only; eingebundene App-Bestandteile behalten ihre jeweiligen Hinweise/Lizenzen. Vollständige Lizenz- und NOTICE-Dateien müssen mit dem Quellcode übernommen werden.

## Lokal testen
Alle Dateien in einen Ordner entpacken und über einen lokalen HTTP-Server bereitstellen (z. B. `python -m http.server 8000`), dann `http://localhost:8000` aufrufen.

## Veröffentlichung
Für eine dauerhafte eigene Website eignet sich GitHub Pages. Dafür muss Pages im Repository aktiviert und ein Deploy eingerichtet werden.
