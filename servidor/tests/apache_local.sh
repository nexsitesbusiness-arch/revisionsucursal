#!/usr/bin/env bash
# Levanta Apache con servidor/apache.conf (las mismas cabeceras y CSP que en Cloud Run), solo con los archivos de la app,
# en http://localhost:8798. Sirve para probar la CSP real:  BASE=http://localhost:8798 node servidor/tests/navegador_librerias.js
# Uso: bash servidor/tests/apache_local.sh [start|stop]   (necesita apache2 con mod_headers, mod_remoteip y mod_deflate)
set -eu
R=$(cd "$(dirname "$0")/../.." && pwd)
D=${APACHE_PRUEBA:-/var/tmp/apache-prueba}
M=/usr/lib/apache2/modules
export PATH="$PATH:/usr/sbin"
if [ "${1:-start}" = stop ]; then apache2 -f "$D/httpd.conf" -k stop 2>/dev/null || true; exit 0; fi
# Como root (contenedor), Apache necesita otro usuario para atender; si no, el usuario actual.
if [ "$(id -u)" = 0 ]; then USUARIO=nobody; GRUPO=nogroup; else USUARIO=$(id -un); GRUPO=$(id -gn); fi
rm -rf "$D"; mkdir -p "$D/app"
(cd "$R" && cp -r index.html styles.css app.js mapa.js mapa-worker.js ar.js gs1.js importar.js bitacora.js desplegable.js sw.js manifest.webmanifest icons vendor ejemplos prueba-camara.html prueba-camara.js "$D/app/")
sed "s#/var/www/app#$D/app#g; s#\${APACHE_LOG_DIR}#$D#g" "$R/servidor/apache.conf" > "$D/site.conf"
cat > "$D/httpd.conf" <<CONF
ServerRoot /usr/lib/apache2
ServerName prueba
Define PORT 8798
Listen 127.0.0.1:8798
PidFile $D/pid
ErrorLog $D/error.log
LoadModule mpm_prefork_module $M/mod_mpm_prefork.so
LoadModule authz_core_module $M/mod_authz_core.so
LoadModule mime_module $M/mod_mime.so
LoadModule headers_module $M/mod_headers.so
LoadModule dir_module $M/mod_dir.so
LoadModule remoteip_module $M/mod_remoteip.so
LoadModule filter_module $M/mod_filter.so
LoadModule deflate_module $M/mod_deflate.so
LoadModule setenvif_module $M/mod_setenvif.so
TypesConfig /etc/mime.types
DirectoryIndex index.html
User $USUARIO
Group $GRUPO
Include $D/site.conf
CONF
chmod -R a+rX "$D"
apache2 -f "$D/httpd.conf" -k start
for i in $(seq 1 20); do curl -sf -o /dev/null http://localhost:8798/ && exit 0; sleep 0.5; done
echo "Apache no respondió"; cat "$D/error.log"; exit 1
