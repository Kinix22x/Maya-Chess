# Maia-5M Browser-Integration

## Ziel

Die bestehende Maia-Chess-Oberfläche bleibt der Einstiegspunkt. Die Engine soll auf derselben veröffentlichten Website laufen und lokal im Browser rechnen. Es darf keinen Ersatz-Bot und keine Weiterleitung zu einer fremden Spielseite geben.

## Verifizierte technische Grundlage

Das öffentliche Projekt [Dash1971/mobilemaia.org](https://github.com/Dash1971/mobilemaia.org) enthält bereits eine Browser-Ausgabe der Mobile-Maia-App. Die Browser-Seite lädt die App in einem iframe; die eigentliche App verwendet einen nativen JavaScript-Bridge-Einstieg.

Relevante Upstream-Dateien (Stand der geprüften Quelle):

- `site/play/index.html` und `site/play/host.mjs`: Browser-Host und App-iframe.
- `site/play/native/platform-entry.mjs`: Bridge-Erweiterung für die Browser-App.
- `site/play/native/maia-client.mjs`: Worker-Lifecycle, Download-/Inference-Timeouts und Maia-Aufrufe.
- `site/play/native/maia-worker.mjs`: echte lokale 5M-Inferenz über ONNX Runtime Web/WASM.
- `site/play/native/ort-5m-256m.mjs`: begrenzter Runtime-Loader für das 5M-Modell.
- `site/play/native/runtime-route.mjs`: Browser-Kompatibilitätsrouting.
- Zusätzlich benötigt werden die referenzierten App-Build-Dateien, Inference-Module, Modell-/Runtime-Assets, Worker-Dateien und Lizenzhinweise. Einzelne Worker-Dateien allein reichen ausdrücklich nicht.

## Engine-Schnittstelle

Der geprüfte Worker erwartet für eine Vorhersage unter anderem:

- `tokens`: Float32Array mit Form `[1, 64, 97]`
- `self_elo`: int64
- `opponent_elo`: int64

Er liefert Policy- und Value-Ausgaben. Die Policy hat 4352 Werte; die Value-Ausgabe 3 Werte. Die Engine-Integration muss daher auch die zum Modell passende Positions-/Zugkodierung und die Auswahl legaler Züge übernehmen. Nur eine Elo-Auswahl an ein beliebiges Schachbrett zu übergeben wäre keine vollständige Maia-Integration.

## Geplanter Integrationsweg

1. Den benötigten Browser-Build und alle transitiven Laufzeitdateien aus dem Upstream-Projekt reproduzierbar übernehmen. Keine handverlesene Teilkopie, bei der Imports oder Assets fehlen.
2. Lizenzdateien, Copyright-Vermerke und erforderliche NOTICE-Dateien mit übernehmen. Das Upstream-Webprojekt kennzeichnet die betreffenden Dateien als AGPL-3.0-only; weitere Bestandteile können eigene Lizenzhinweise haben.
3. Eine lokale Engine-Adapter-Schicht in Maia-Chess bauen. Sie kapselt Initialisierung, Worker, Modell-Download, Elo-Konfiguration, Vorhersage und Freigabe.
4. Die vorhandene Spielkonfiguration mit der Adapter-Schicht verbinden. Die gewählte Eröffnung muss als gültige Startposition/Zugfolge an die Spieloberfläche übergeben werden.
5. Brett und Spielregeln mit einer geprüften Schachbibliothek verbinden; Maia darf nur legale Züge spielen.
6. Erst danach Android-Browser-Tests durchführen: erster Modell-Download, erneuter Start aus Cache, Weiß/Schwarz, Elo-Änderung, eigene Eröffnung, Neustart und Abbruch während der Initialisierung.

## Bewusste Grenzen

- Der aktuelle Stand dieses Repositories ist ein Frontend-Starter, noch keine spielbare Maia-Integration.
- Der Upstream-Worker allein ist kein vollständiger Engine-Adapter. Insbesondere fehlen in diesem Repository aktuell Modell-Assets, Tokenizer/Encoder, Inference-Core und die originale App-Bridge.
- Ein fremder iframe wäre keine gleichwertige Integration: Die eigene Oberfläche hätte damit keine verlässliche Kontrolle über Spielposition, Züge und Engine-Einstellungen.

## Referenzen

- Upstream: https://github.com/Dash1971/mobilemaia.org
- Browser-Demo: https://mobilemaia.org/play/
- Eigene Website: https://github.com/Kinix22x/Maya-Chess
