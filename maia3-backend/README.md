Maia Chessbot – offizielles Maia-3-Backend

Dieses Verzeichnis enthält eine mobile Weboberfläche und einen Python-Backend-Server. Die KI ist das offizielle Maia-3-Modell, nicht eine Stockfish-Engine mit künstlichen Fehlern.

Lokaler Start (Python 3.11+):
1. pip install -r requirements.txt
2. git clone https://github.com/CSSLab/maia3.git
3. pip install ./maia3
4. uvicorn app:app --host 0.0.0.0 --port 7860
5. Browser: http://localhost:7860

Deployment:
- Erstelle einen Hugging Face Space mit Docker SDK.
- Lade den Inhalt dieses Ordners als Root-Dateien in den Space.
- Der Docker-Build installiert die offizielle Maia-3-Inferenzsoftware.
- Beim ersten Modellzug werden die 5M-Gewichte heruntergeladen.
- Öffne danach die öffentliche Space-URL auf dem Handy.

Standardmodell: maia3-5m (CPU). Um ein größeres Modell zu verwenden, MAIA_MODEL auf maia3-23m oder maia3-79m setzen. 79M benötigt erheblich mehr Arbeitsspeicher und Rechenleistung.

Die API setzt die UCI-Option Elo auf die gewählte Zahl und ruft Maia mit nodes=1 auf. Das ist die vorgesehene direkte menschliche Zugvorhersage, keine Stockfish-Suche. Die Elo-Einstellung ist ein Modellziel und garantiert kein exakt gemessenes Rating.

Upstream und Lizenz:
https://github.com/CSSLab/maia3
Der offizielle Maia-3-Code ist AGPL-3.0-lizenziert. Vor öffentlichem oder kommerziellem Betrieb die Lizenzbedingungen beachten.
