# Vorrat Web-App und Sync-Server

Installierbare Web-App (PWA) zum Scannen oder manuellen Erfassen von Barcodes. Die Web-App sucht Produktnamen über Open Food Facts und kann die Vorratsliste optional mit dem eigenen Vorrat-Server synchronisieren.

## Inhalte

- `index.html`, `app.js`, `style.css`, `cloud.css`: Web-Oberfläche
- `vendor/zxing-browser.min.js`: lokal mitgelieferte Barcode-Erkennung für Browser ohne `BarcodeDetector`, einschließlich iPhone Safari
- `server/server.js`: kleiner Node.js-HTTP-Server für Web-Dateien und Sync-API
- `server/vorrat.service`: Beispiel für systemd

## Server starten

Node.js 20 oder neuer wird empfohlen. Lege ein Datenverzeichnis an und setze einen langen zufälligen Schlüssel als `VORRAT_API_TOKEN` (mindestens 40 Zeichen). Starte `server/server.js` hinter einem HTTPS-Reverse-Proxy; der Prozess bindet standardmäßig an `127.0.0.1:3000`.

Die API bietet `GET /api/pantry` und `PUT /api/pantry`, `POST /api/pantry/receive` zum sicheren Erhöhen eines Produkts nach einem abgehakten HA-Einkauf sowie `GET/PUT /api/catalog` für eigene Barcode-Zuordnungen. Alle Daten-Endpunkte benötigen `Authorization: Bearer <token>`. `GET /api/health` gibt nur den Status zurück. Vorratsdaten liegen serverseitig in `/var/lib/vorrat/pantry.json` (über `VORRAT_DATA` änderbar); Barcode-Zuordnungen in einer benachbarten Katalogdatei.

Beispiel für den Start in einer lokalen Testumgebung:

```sh
VORRAT_API_TOKEN="hier-einen-langen-zufälligen-schlüssel-einsetzen" node server/server.js
```

Setze den echten Schlüssel nur als Server-Umgebungsvariable. Niemals in Git committen.

## Web-App verbinden

Öffne die Web-App über HTTPS, tippe auf das Wolkensymbol und trage Server-URL plus Schlüssel ein. Die Web-App speichert diese Verbindungseinstellung im `localStorage` dieses Browsers. Das ist praktisch, aber weniger geschützt als der iOS-Schlüsselbund; nutze sie daher auf einem privaten Gerät und gib den Schlüssel nicht weiter.

## Produktsuche und Scanner

Open Food Facts wird nur mit dem Barcode abgefragt. Wenn es keinen Treffer gibt, kannst du Produktname und Kategorie selbst eintragen. Der Scan benötigt Kamerazugriff. Die Seite muss über HTTPS geöffnet werden.

## Home Assistant

Die Integration und das Dashboard liegen im separaten öffentlichen Repository [vorrat-home-assistant](https://github.com/sverrelucht-lgtm/vorrat-home-assistant).
