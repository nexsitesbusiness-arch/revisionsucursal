#!/usr/bin/env bash
# Arma la carpeta _site con SOLO los archivos de la app (modo sin servidor).
# La usan GitHub Pages y Cloudflare Pages. El código PHP, SQL, pruebas y documentación no se publican.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf _site
mkdir _site
cp -r index.html styles.css app.js mapa.js mapa-worker.js ar.js gs1.js importar.js bitacora.js desplegable.js sw.js manifest.webmanifest icons vendor ejemplo-pedido.* prueba-camara.html prueba-camara.js .nojekyll _headers _site/
# Dentro de vendor solo van el lector y su licencia (sin el LEEME interno).
rm -f _site/vendor/sbom.cdx.json _site/vendor/LEEME.md _site/vendor/zxing/LEEME.md _site/vendor/opencv/LEEME.md
echo "Sitio listo en _site: $(find _site -type f | wc -l) archivos"
