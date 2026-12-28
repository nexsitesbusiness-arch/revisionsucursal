# Librerías incluidas en la app

Se sirven desde la misma app: no dependen de un CDN y la CSP limita los scripts a `'self'` (más `'wasm-unsafe-eval'` para los lectores en WebAssembly) y a las rutas de tesseract (ver abajo). El lector de códigos (`zxing/`) y OpenCV (`opencv/`) tienen su propio LEEME.

Al actualizar una: reemplazar el archivo, actualizar esta tabla y `importar.js`/`index.html`, subir `CACHE` en `sw.js` y correr `servidor/tests/navegador_librerias.js` (también comprueba la CSP).

| Archivo | Librería | Origen | Licencia | SHA-256 |
|---|---|---|---|---|
| `vendor/xlsx/xlsx.full.min.js` | SheetJS CE 0.20.3 | cdn.sheetjs.com/xlsx-0.20.3 (npm quedó en 0.18.5, con CVE-2023-30533 y CVE-2024-22363) | Apache 2.0 | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |
| `vendor/lz-string/lz-string.min.js` | lz-string 1.5.0 | npm lz-string-1.5.0.tgz (sha1 verificado con el registro) | MIT | `95f4d1cbf099f57161b664bc048426ec3df92637801a4c79116e83315aa787e7` |
| `vendor/mammoth/mammoth.browser.min.js` | mammoth 1.13.1 | npm mammoth-1.13.1.tgz (sha1 verificado; corrige CVE-2025-11849 (arreglada en 1.11.0) y CVE-2026-105219 (arreglada en 1.12.3) de la 1.6.0) | BSD-2-Clause | `766d130ab1feed41391ca340ac880f04452688d435d696859b9e2f5c8bbbc10e` |
| `vendor/pdfjs/pdf.min.mjs` | pdf.js 4.10.38 (legacy, para tablets antiguas) | npm pdfjs-dist-4.10.38.tgz, legacy/build (sha1 verificado; corrige CVE-2024-4367 de la 3.11 (arreglada en 4.2.67)) | Apache 2.0 | `44ec6f011027ee77791386b66c14876a5fc29e20bf0433c07c6726fff7212b72` |
| `vendor/pdfjs/pdf.worker.min.mjs` | pdf.js 4.10.38, hilo de lectura | igual que la anterior | Apache 2.0 | `bd88805178a26c729db8c0107a5b630cb900ec070f4d8c7529a3e45530afd41d` |
| `vendor/fuentes/roboto-latin.woff2` | Roboto (variable, 100 a 900), subconjunto latino | fonts.gstatic.com/s/roboto/v51 (el mismo archivo que servía Google Fonts) | SIL OFL 1.1 (`vendor/fuentes/OFL-Roboto.txt`) | `1404ca348bd75ef836f4dd8b6f2cc719458642d1237c368296b2fc652dca47dc` |
| `vendor/fuentes/roboto-mono-latin.woff2` | Roboto Mono (variable), subconjunto latino | fonts.gstatic.com/s/robotomono/v31 | SIL OFL 1.1 (`vendor/fuentes/OFL-RobotoMono.txt`) | `6d72c2150c28b5305e7bfd0290edcf6038e556a9dd11a6ef15a1652548a35693` |

**Sigue en el CDN:** el lector de fotos tesseract.js 5.1.1 (`cdn.jsdelivr.net`, con SRI), su núcleo y el idioma español (~15 MB en total). La CSP solo permite esos archivos y las carpetas del núcleo y del idioma español. Se carga únicamente al leer una foto de una hoja.

**Avisos de seguridad:** `.github/workflows/avisos.yml` revisa cada mes `vendor/sbom.cdx.json` contra OSV (`servidor/tests/avisos_dependencias.sh`). Al actualizar una librería, actualizar también su versión en `sbom.cdx.json`.
