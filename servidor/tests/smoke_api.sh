#!/usr/bin/env bash
# Prueba de humo de la API: permisos, CSRF, roles, conteo a ciegas y bitácora.
# Uso: BASE=http://127.0.0.1:8780 bash servidor/tests/smoke_api.sh   (con la base vacía)
set -u
BASE=${BASE:-http://127.0.0.1:8780}
T=$(mktemp -d)
ok=0; ko=0
check() { if [ "$2" = "$3" ]; then ok=$((ok+1)); echo "  OK  $1"; else ko=$((ko+1)); echo "  FALLA $1 (esperado $3, obtuvo $2)"; fi; }
csrf() { curl -s -b "$T/$1" -c "$T/$1" "$BASE/api/sesion.php" | sed -E 's/.*"csrf":"([a-f0-9]+)".*/\1/'; }
call() { # sesion metodo ruta [json]
  local c; c=$(csrf "$1")
  curl -s -o "$T/out" -w "%{http_code}" -b "$T/$1" -c "$T/$1" -X "$2" -H "Content-Type: application/json" -H "X-CSRF-Token: $c" "$BASE/api/$3" ${4:+--data "$4"}
}
echo "Estado:"; curl -s "$BASE/api/estado.php"; echo
echo "CSRF:"
check "POST sin token CSRF es rechazado" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "$BASE/api/setup.php")" 403
echo "Configuración:"
check "Clave común rechazada" "$(call admin POST setup.php '{"nombre":"Admin","usuario":"admin","clave":"admin123"}')" 400
check "Crear administrador" "$(call admin POST setup.php '{"nombre":"Admin Central","usuario":"admin","clave":"Central2026"}')" 200
check "Segunda configuración bloqueada" "$(call otro POST setup.php '{"nombre":"X","usuario":"x","clave":"Otra2026x"}')" 409
echo "Usuarios:"
check "Crear QF" "$(call admin POST usuarios.php '{"nombre":"Carla QF","usuario":"carla","rol":"qf","sucursal":"CL0099 CENTRO","clave":"Revisa2026"}')" 200
check "Crear auxiliar" "$(call admin POST usuarios.php '{"nombre":"Pedro Aux","usuario":"pedro","rol":"auxiliar","sucursal":"CL0099 CENTRO","clave":"Cuenta2026"}')" 200
check "Crear auxiliar de otra sucursal" "$(call admin POST usuarios.php '{"nombre":"Ana Aux","usuario":"ana","rol":"auxiliar","sucursal":"CL0098 PONIENTE","clave":"Cuenta2026"}')" 200
check "Login auxiliar" "$(call aux POST login.php '{"usuario":"pedro","clave":"Cuenta2026"}')" 200
check "Login auxiliar otra sucursal" "$(call ana POST login.php '{"usuario":"ana","clave":"Cuenta2026"}')" 200
check "Login QF" "$(call qf POST login.php '{"usuario":"carla","clave":"Revisa2026"}')" 200
check "Auxiliar no puede administrar usuarios" "$(call aux GET usuarios.php)" 403
check "Auxiliar no puede crear usuarios" "$(call aux POST usuarios.php '{"nombre":"Hack","usuario":"hack","rol":"admin","clave":"Hackeo2026"}')" 403
check "Auxiliar lee los ajustes" "$(call aux GET ajustes.php)" 200
check "Ajuste por defecto: pausa desde 5 min" "$(grep -c '"pausaMin":5' "$T/out")" 1
check "Auxiliar no puede cambiar los ajustes" "$(call aux PUT ajustes.php '{"ajustes":{"pausaMin":30}}')" 403
check "QF no puede cambiar los ajustes" "$(call qf PUT ajustes.php '{"ajustes":{"pausaMin":30}}')" 403
check "Ajuste fuera de rango rechazado" "$(call admin PUT ajustes.php '{"ajustes":{"pausaMin":0}}')" 400
check "Ajuste no entero rechazado" "$(call admin PUT ajustes.php '{"ajustes":{"pausaMin":2.5}}')" 400
check "Admin cambia la pausa a 3 min" "$(call admin PUT ajustes.php '{"ajustes":{"pausaMin":3}}')" 200
check "QF ve el ajuste nuevo" "$(call qf GET ajustes.php >/dev/null; grep -c '"pausaMin":3' "$T/out")" 1
check "Por defecto el mapa del rack es solo guía" "$(call qf GET ajustes.php >/dev/null; grep -c '"usoMapa":"guia"' "$T/out")" 1
check "Uso del mapa inválido rechazado" "$(call admin PUT ajustes.php '{"ajustes":{"pausaMin":3,"usoMapa":"todo"}}')" 400
check "Admin deja el mapa en guía y cuenta" "$(call admin PUT ajustes.php '{"ajustes":{"pausaMin":3,"usoMapa":"contar"}}')" 200
check "El auxiliar recibe el uso del mapa" "$(call aux GET ajustes.php >/dev/null; grep -c '"usoMapa":"contar"' "$T/out")" 1
check "Por defecto la recepción es con lista" "$(call aux GET ajustes.php >/dev/null; grep -c '"recepcion":"lista"' "$T/out")" 1
check "Recepción inválida rechazada" "$(call admin PUT ajustes.php '{"ajustes":{"recepcion":"todo"}}')" 400
check "QF no puede poner la recepción a ciegas" "$(call qf PUT ajustes.php '{"ajustes":{"recepcion":"ciega"}}')" 403
check "Admin pone la recepción a ciegas (sin tocar lo demás)" "$(call admin PUT ajustes.php '{"ajustes":{"recepcion":"ciega"}}' >/dev/null; grep -c '"pausaMin":3,"usoMapa":"contar","recepcion":"ciega"' "$T/out")" 1
check "El auxiliar recibe la recepción a ciegas" "$(call aux GET ajustes.php >/dev/null; grep -c '"recepcion":"ciega"' "$T/out")" 1
echo "Consultar precio (maestro con costo y precio de venta):"
check "Auxiliar no puede cambiar el maestro" "$(call aux PUT catalogo.php '{"catalogo":{"items":[]}}')" 403
check "Admin guarda maestro con costo y precio de venta" "$(call admin PUT catalogo.php '{"catalogo":{"items":[{"sku":"100990","nombre":"CEFALMIN","ean":"7800038041210","precio":3990,"venta":5990},{"sku":"1","nombre":"X","ean":"","precio":1,"venta":-5}]}}')" 200
check "El auxiliar recibe el precio de venta y no el costo" "$(call aux GET catalogo.php >/dev/null; grep -c '"venta":5990' "$T/out")$(grep -c '"precio"' "$T/out")" 10
check "La QF recibe costo y precio de venta" "$(call qf GET catalogo.php >/dev/null; grep -o '"precio":3990,"venta":5990' "$T/out")" '"precio":3990,"venta":5990'
check "Precio de venta negativo queda en 0" "$(grep -c '"venta":0' "$T/out")" 1
echo "Colores para ordenar (caja dividida):"
check "Sin sesión no se leen los colores" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/colores.php")" 401
check "Auxiliar guarda colores" "$(call aux POST colores.php '{"nuevos":{"m:100":0,"m:200":2,"m:300":9,"m:400":"x","<script>":1}}')" 200
check "Solo quedan los válidos (color 0 a 5, clave limpia)" "$(grep -o '"m:[0-9]*"' "$T/out" | tr -d '\n')" '"m:100""m:200"'
check "El primero que asigna gana (no se pisa un color)" "$(call qf POST colores.php '{"nuevos":{"m:100":4,"m:500":5}}' >/dev/null; grep -o '"m:100":[0-9]' "$T/out")" '"m:100":0'
check "Otra tablet lee los mismos colores" "$(call admin GET colores.php >/dev/null; grep -o '"m:[0-9]*":[0-9]' "$T/out" | tr -d '\n')" '"m:100":0"m:200":2"m:500":5'
check "Petición con datos malos rechazada" "$(call aux POST colores.php '{"nuevos":[1,2]}')" 400
check "Auxiliar no puede descargar guías de despacho" "$(call aux POST guia.php '{"url":"https://webdte2612.acepta.com/v01/ABC?k=1"}')" 403
check "QF no puede descargar guías de despacho" "$(call qf POST guia.php '{"url":"https://webdte2612.acepta.com/v01/ABC?k=1"}')" 403
check "Guía: enlace de otro sitio rechazado (no consulta sitios ajenos)" "$(call admin POST guia.php '{"url":"https://evil.example.com/v01/ABC"}')" 400
check "Guía: dominio parecido rechazado" "$(call admin POST guia.php '{"url":"https://acepta.com.evil.cl/v01/ABC"}')" 400
check "Guía: ruta distinta de /v01/ rechazada" "$(call admin POST guia.php '{"url":"https://webdte2612.acepta.com/ca4webv3/XmlSource?url=x"}')" 400
check "Guía: red interna rechazada" "$(call admin POST guia.php '{"url":"http://127.0.0.1/v01/ABC"}')" 400
echo "Documento:"
DOC='{"documento":{"id":"doc000001","tipo":"inventario","nombre":"Inventario CL0099","sucursal":"CL0099 CENTRO","items":[{"id":"i1","sku":"100990","codigo":"7800038041210","producto":"CEFALMIN COMPRIMIDOS X20","cantidad":59,"precio":1000,"vencimiento":"2027-01-31"},{"id":"i2","sku":"100871","codigo":"7801234500037","producto":"ATORVASTATINA 20 MG","cantidad":17,"precio":2000}],"counts":{},"extras":[],"evid":{},"log":[]}}'
check "Auxiliar no puede crear documentos" "$(call aux POST documentos.php "$DOC")" 403
check "Admin crea inventario" "$(call admin POST documentos.php "$DOC")" 200
check "Mapa vacío viaja como objeto (no lista)" "$(grep -c '"counts":{}' "$T/out")" 1
call aux GET 'documentos.php?id=doc000001' >/dev/null
check "Auxiliar NO recibe cantidades del sistema" "$(grep -c '"cantidad":59' "$T/out")" 0
check "Auxiliar NO recibe costos" "$(grep -c '"precio":1000' "$T/out")" 0
check "Auxiliar NO recibe vencimientos (los audita la QF)" "$(grep -c '"vencimiento"' "$T/out")" 0
check "Auxiliar de otra sucursal no ve el documento" "$(call ana GET 'documentos.php?id=doc000001')" 404
check "QF de la sucursal ve las cantidades" "$(call qf GET 'documentos.php?id=doc000001' >/dev/null; grep -c '"cantidad":59' "$T/out")" 1
check "QF ve el vencimiento" "$(grep -c '"vencimiento":"2027-01-31"' "$T/out")" 1
check "Auxiliar guarda su conteo" "$(call aux PUT 'documentos.php?id=doc000001' '{"version":1,"documento":{"tramos":[{"ini":1000,"fin":61000,"n":2}],"counts":{"i1":59,"i2":6},"items":[{"id":"i1","cantidad":0}],"review":{"i2":{"decision":"correcta"}}}}')" 200
call qf GET 'documentos.php?id=doc000001' >/dev/null
check "El auxiliar no pudo cambiar cantidades del sistema" "$(grep -c '"cantidad":59' "$T/out")" 1
check "El conteo del auxiliar quedó guardado" "$(grep -c '"counts":{"i1":59,"i2":6}' "$T/out")" 1
check "Los tramos del conteo quedan guardados, a nombre de quien contó (lo pone el servidor; una hora de 1970 se ajusta)" "$(jq -r '.documento.tramos[0] | "\(.por)|\(.n)|\(.ini > 1700000000000)"' "$T/out")" 'Pedro Aux|2|true'
check "El auxiliar no pudo registrar revisiones" "$(grep -c '"review":{"i2"' "$T/out")" 0
echo "Inventario cargado por la QF (reporte de SPOS):"
INVQF='{"documento":{"id":"docqf0001","tipo":"inventario","nombre":"Inventario QF","sucursal":"cl0099   centro","items":[{"id":"q1","sku":"100990","producto":"CEFALMIN COMPRIMIDOS X20","cantidad":5}],"counts":{},"extras":[],"evid":{},"log":[]}}'
check "QF crea inventario de su sucursal" "$(call qf POST documentos.php "$INVQF")" 200
check "QF no puede crear pedidos" "$(call qf POST documentos.php '{"documento":{"id":"docqf0002","tipo":"pedido","nombre":"P","sucursal":"CL0099 CENTRO","items":[{"id":"x","producto":"X","cantidad":1}]}}')" 403
check "QF no puede crear inventario de otra sucursal" "$(call qf POST documentos.php '{"documento":{"id":"docqf0003","tipo":"inventario","nombre":"I","sucursal":"CL0098 PONIENTE","items":[{"id":"x","producto":"X","cantidad":1}]}}')" 403
check "Auxiliar no puede crear inventarios" "$(call aux POST documentos.php '{"documento":{"id":"docqf0004","tipo":"inventario","nombre":"I","sucursal":"CL0099 CENTRO","items":[{"id":"x","producto":"X","cantidad":1}]}}')" 403
check "QF elimina inventario sin conteo" "$(call qf DELETE 'documentos.php?id=docqf0001')" 200
check "QF no puede eliminar un inventario ya contado" "$(call qf DELETE 'documentos.php?id=doc000001')" 403
check "Auxiliar no puede eliminar documentos" "$(call aux DELETE 'documentos.php?id=doc000001')" 403
check "Versión antigua da conflicto" "$(call aux PUT 'documentos.php?id=doc000001' '{"version":1,"documento":{"counts":{"i1":1}}}')" 409
check "Auxiliar finaliza" "$(call aux PUT 'documentos.php?id=doc000001' '{"version":2,"documento":{"counts":{"i1":59,"i2":6},"finishedAt":1}}')" 200
check "Auxiliar no puede cambiar el conteo finalizado" "$(call aux PUT 'documentos.php?id=doc000001' '{"version":3,"documento":{"counts":{"i1":1,"i2":6}}}')" 403
check "Auxiliar no puede aprobar" "$(call aux PUT 'documentos.php?id=doc000001' '{"version":3,"documento":{"counts":{"i1":59,"i2":6},"verifiedAt":1,"revisionIni":123}}' >/dev/null; grep -c verifiedAt "$T/out")" 0
check "Auxiliar no puede marcar el inicio de la revisión" "$(grep -c revisionIni "$T/out")" 0
check "Un guardado sin cambios no sube la versión (no provoca choques en otras tablets)" "$(call qf GET 'documentos.php?id=doc000001' >/dev/null; jq -r '.documento._version' "$T/out")" 3
check "QF no puede aprobar con pendientes" "$(call qf PUT 'documentos.php?id=doc000001' '{"version":3,"documento":{"counts":{"i1":59,"i2":6},"verifiedAt":1}}')" 409
check "QF revisa" "$(call qf PUT 'documentos.php?id=doc000001' '{"version":3,"documento":{"counts":{"i1":59,"i2":6},"revisionIni":456,"review":{"i2":{"decision":"correcta","obs":"ok"}}}}')" 200
check "Queda la hora en que la QF empezó a revisar (la pone el servidor)" "$(grep -c '"revisionIni":[0-9]\{13\}' "$T/out")" 1
check "QF aprueba" "$(call qf PUT 'documentos.php?id=doc000001' '{"version":4,"documento":{"counts":{"i1":59,"i2":6},"verifiedAt":1,"obsCierre":"  Sin novedades en bodega  "}}')" 200
check "Queda la observación general del cierre" "$(grep -c '"obsCierre":"Sin novedades en bodega"' "$T/out")" 1
check "Aprobado queda a nombre del QF" "$(grep -c '"verifiedBy":"Carla QF"' "$T/out")" 1
echo "Evidencia:"
# JPG real de 1×1 (el servidor revisa su estructura al quitarle los metadatos).
base64 -d > "$T/f.jpg" <<< '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='; printf '<?php echo 1;' > "$T/x.php"
foto() { local c; c=$(csrf "$1"); curl -s -o "$T/out" -w '%{http_code}' -b "$T/$1" -c "$T/$1" -X "${4:-POST}" -H "X-CSRF-Token: $c" ${3:+--data-binary @"$3"} "$BASE/api/evidencia.php?$2"; }
fid() { sed -E 's/.*"id":"([^"]+)".*/\1/' "$T/out"; }
ver() { sed -E 's/.*"_version":([0-9]+).*/\1/' "$T/out"; }
call admin POST documentos.php '{"documento":{"id":"docev01","tipo":"pedido","nombre":"Fotos","sucursal":"CL0099 CENTRO","items":[{"id":"f1","producto":"FOTO","cantidad":1}]}}' >/dev/null
check "Auxiliar sube foto con el conteo abierto" "$(foto aux doc=docev01 "$T/f.jpg")" 200; FAUX=$(fid)
check "Rechaza archivo que no es foto" "$(foto aux doc=docev01 "$T/x.php")" 400
# Foto con EXIF (cámara, modelo, GPS) y comentario: se guarda sin metadatos.
base64 -d > "$T/exif.jpg" <<< '/9j/4AAQSkZJRgABAQAAAQABAAD/4QCIRXhpZgAATU0AKgAAAAgAAwEPAAIAAAAOAAAAMgEQAAIAAAAKAAAAQIglAAQAAAABAAAASgAAAABDYW1hcmFTZWNyZXRhAE1vZGVsb1hZWgAAAgABAAIAAAACUwAAAAACAAUAAAADAAAAaAAAAAAAAAAhAAAAAQAAABoAAAABAAAAAAAAAAH//gAUY29tZW50YXJpbyBwcml2YWRv/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/9sAQwEJCQkMCwwYDQ0YMiEcITIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy/8AAEQgAMABAAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8A5CiiivFP0wKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z'
foto aux doc=docev01 "$T/exif.jpg" >/dev/null; FEX=$(fid)
check "Las fotos se guardan sin metadatos (EXIF, GPS, comentarios)" "$(call aux GET "evidencia.php?id=$FEX" >/dev/null; grep -c 'CamaraSecreta\|comentario privado\|Exif' "$T/out"; python3 -c "import sys;from PIL import Image;i=Image.open(sys.argv[1]);i.load();print(i.size)" "$T/out" 2>/dev/null || file -b "$T/out" | cut -c1-4)" "0
(64, 48)"
check "…y quien la subió la puede quitar mientras el conteo está abierto" "$(foto aux "id=$FEX" '' DELETE)" 200
call aux GET 'documentos.php?id=docev01' >/dev/null; v=$(ver)
call aux PUT 'documentos.php?id=docev01' "{\"version\":$v,\"documento\":{\"counts\":{\"f1\":1},\"finishedAt\":1}}" >/dev/null
check "Con el conteo cerrado el auxiliar ya no sube fotos" "$(foto aux doc=docev01 "$T/f.jpg")" 403
check "La QF sí sube fotos en la revisión" "$(foto qf doc=docev01 "$T/f.jpg")" 200; FQF=$(fid)
check "Cerrado el conteo, la QF no puede borrar una foto del auxiliar" "$(foto qf "id=$FAUX" '' DELETE)" 403
check "…sí la suya recién subida (al cancelar la ventana)" "$(foto qf "id=$FQF" '' DELETE)" 200
foto qf doc=docev01 "$T/f.jpg" >/dev/null; FQF2=$(fid)
call qf GET 'documentos.php?id=docev01' >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docev01' "{\"version\":$v,\"documento\":{\"evid\":{\"f1\":{\"motivo\":\"m\",\"fotos\":[\"$FAUX\",\"$FQF2\"]}}}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docev01' "{\"version\":$v,\"documento\":{\"evid\":{}}}" >/dev/null; v=$(ver)
check "Quitar del documento una foto que no se puede borrar no la saca del reporte" "$(jq -r --arg a "$FAUX" '.documento.evid.f1.fotos | index($a) != null' "$T/out")" true
call qf PUT 'documentos.php?id=docev01' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"ok\"}}" >/dev/null
check "Aprobado: no se suben fotos" "$(foto qf doc=docev01 "$T/f.jpg")" 403
check "Aprobado: no se borran fotos" "$(foto qf "id=$FQF2" '' DELETE)" 403
call admin GET 'bitacora.php?doc=docev01&limite=100' >/dev/null
check "Cada foto subida o borrada queda en la bitácora con su huella" "$(grep -o 'Servidor: foto de evidencia subida[^}]*sha256 [0-9a-f]\{64\}' "$T/out" | wc -l | tr -d ' ')$(grep -c 'Servidor: foto de evidencia borrada' "$T/out")$(grep -o 'Intento de borrar foto de evidencia' "$T/out" | wc -l | tr -d ' ')" 412
call admin POST documentos.php '{"documento":{"id":"docev02","tipo":"pedido","nombre":"Cuota","sucursal":"CL0099 CENTRO","items":[{"id":"q1","producto":"Q","cantidad":1}]}}' >/dev/null
for i in $(seq 1 150); do foto admin doc=docev02 "$T/f.jpg" >/dev/null; done
check "Máximo 150 fotos por documento" "$(foto admin doc=docev02 "$T/f.jpg")" 413
check "El admin elimina un documento" "$(call admin DELETE 'documentos.php?id=docev01')" 200
if command -v mysql >/dev/null && mysql -uroot -e 'select 1' revision >/dev/null 2>&1; then
  check "…y queda una copia completa en documentos_eliminados (con sus fotos)" "$(mysql -uroot -N revision -e "SELECT CONCAT((SELECT COUNT(*) FROM documentos_eliminados WHERE id='docev01' AND datos LIKE '%\"obsCierre\":\"ok\"%'), (SELECT COUNT(*) FROM evidencias WHERE documento_id='docev01'))")" 12
  check "La app no puede borrar esa copia" "$(mysql -urevision_app -pclave_local_pruebas -N revision -e "DELETE FROM documentos_eliminados" 2>&1 | grep -c 'denied')" 1
fi
echo "Bitácora:"
check "Auxiliar no puede ver la bitácora" "$(call aux GET bitacora.php)" 403
check "Auxiliar sí registra su actividad" "$(call aux POST bitacora.php '{"eventos":[{"accion":"Registró cantidad","producto":"CEFALMIN COMPRIMIDOS X20","detalle":"0 → 59","usuario":"admin"}]}')" 200
call admin GET bitacora.php >/dev/null
check "El usuario del evento lo pone el servidor (no el cliente)" "$(grep -o '"usuario":"pedro","nombre":"Pedro Aux","rol":"auxiliar","accion":"Registró cantidad"' "$T/out" | wc -l | tr -d ' ')" 1
check "Integridad OK" "$(call admin GET 'bitacora.php?verificar=1' >/dev/null; grep -c '"integra":true' "$T/out")" 1
echo "Reglas del proceso (auditoría 24-11-2026):"
ver() { sed -E 's/.*"_version":([0-9]+).*/\1/' "$T/out"; }
TRAMPA='{"documento":{"id":"docaud001","tipo":"inventario","nombre":"Trampa","sucursal":"CL0099 CENTRO","items":[{"id":"t1","producto":"X","cantidad":10,"precio":100}],"counts":{"t1":10},"finishedAt":1700000000000,"verifiedAt":1700000001000,"verifiedBy":"Otra Persona","contadoPor":"Pedro","obsCierre":"todo ok","review":{"t1":{"decision":"correcta"}},"creado":1}}'
check "QF crea inventario aunque mande datos de estado" "$(call qf POST documentos.php "$TRAMPA")" 200
check "El documento nuevo nace sin conteo, sin cierre y sin aprobación" "$(grep -c '"counts":{}' "$T/out")$(grep -c 'verifiedAt\|obsCierre\|contadoPor\|"review"' "$T/out")" 10
check "Lo creó quien inició sesión" "$(grep -c '"creadoPor":"Carla QF"' "$T/out")" 1
check "Documento sin sucursal es rechazado" "$(call admin POST documentos.php '{"documento":{"id":"docaud002","tipo":"pedido","nombre":"Sin sucursal","sucursal":"","items":[{"id":"x","producto":"X","cantidad":1}]}}')" 400
check "QF sin sucursal es rechazada" "$(call admin POST usuarios.php '{"nombre":"QF Sin","usuario":"qfsin","rol":"qf","sucursal":"","clave":"Revisa2026"}')" 400
DOCA='{"documento":{"id":"docaud003","tipo":"inventario","nombre":"Ciclo","sucursal":"CL0099 CENTRO","items":[{"id":"a1","producto":"A","cantidad":10,"precio":100},{"id":"a2","producto":"B","cantidad":5,"precio":50,"vencimiento":"2026-12-01"}]}}'
call admin POST documentos.php "$DOCA" >/dev/null; v=$(ver)
call aux PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"counts\":{\"a1\":10,\"a2\":3},\"venc\":{\"a2\":\"2026-12-01\"},\"tramos\":[{\"ini\":1000,\"fin\":2000,\"n\":2,\"por\":\"Pedro Aux\"}]}}" >/dev/null; v=$(ver)
check "El auxiliar no recibe los vencimientos leídos" "$(grep -c '"venc"' "$T/out")" 0
call aux PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"counts\":{\"a1\":10,\"a2\":3},\"venc\":{}}}" >/dev/null; v=$(ver)
check "Lo que manda el auxiliar no borra los vencimientos guardados" "$(call qf GET 'documentos.php?id=docaud003' >/dev/null; grep -c '"venc":{"a2":"2026-12-01"}' "$T/out")" 1
call qf PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"finishedAt\":1}}" >/dev/null; v=$(ver)
check "Si la QF cierra el conteo, 'contó' sigue siendo quien contó" "$(grep -c '"contadoPor":"Pedro Aux"' "$T/out")" 1
check "Admin no puede aprobar con pendientes" "$(call admin PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"x\"}}")" 409
call qf PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"revisionIni\":5,\"review\":{\"a2\":{\"decision\":\"correcta\",\"obs\":\"ok\"}}}}" >/dev/null; v=$(ver); ri=$(sed -E 's/.*"revisionIni":([0-9]+).*/\1/' "$T/out")
call qf PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"revisionIni\":7}}" >/dev/null; v=$(ver)
check "La hora de inicio de la revisión no se puede sobrescribir" "$(grep -c "\"revisionIni\":$ri" "$T/out")" 1
check "Aprobar sin observación de cierre es rechazado" "$(call qf PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"  \"}}")" 400
check "Admin aprueba con observación" "$(call admin PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"Cierre\"}}")" 200
v=$(ver)
check "La fecha de aprobación la pone el servidor" "$(grep -c '"verifiedAt":1[,}]' "$T/out")" 0
call qf PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"evid\":{\"a1\":{\"nota\":\"cambiada\"}}}}" >/dev/null; v=$(ver)
check "Tras aprobar no se pueden cambiar las evidencias" "$(call qf GET 'documentos.php?id=docaud003' >/dev/null; grep -c 'cambiada' "$T/out")" 0
check "Admin reabre un documento aprobado" "$(call admin PUT 'documentos.php?id=docaud003' "{\"version\":$v,\"documento\":{\"finishedAt\":null}}")" 200
check "Al reabrir se borran aprobación, cierre y revisiones" "$(jq -c '.documento | [has("verifiedAt"), has("obsCierre"), has("revisionIni"), .review]' "$T/out")" '[false,false,false,{}]'
check "…pero lo revisado antes queda guardado como revisión anterior" "$(jq -r '.documento.revisionesAnteriores[0] | "\(.reapertura)|\(.verifiedBy)|\(.review | length > 0)"' "$T/out")" '1|Admin Central|true'
call aux POST bitacora.php "$(printf '{"eventos":[{"accion":"\\u0405ervidor: documento aprobado"},{"accion":"Ser\\u00advidor: conteo cerrado"},{"accion":"Servidor_x"},{"accion":"Eliminó documento"},{"accion":"Contó 3 · CEFALMIN (lote 12/A)"}]}')" >/dev/null
check "Tampoco con letras parecidas, caracteres invisibles ni acciones propias del servidor" "$(grep -o '"guardados":[0-9]*,"rechazados":[0-9]*' "$T/out")" '"guardados":1,"rechazados":4'
call ana POST bitacora.php '{"eventos":[{"accion":"Evento de otra sucursal","detalle":"ana"}]}' >/dev/null
check "La QF no ve la actividad de otras sucursales" "$(call qf GET 'bitacora.php?limite=500' >/dev/null; grep -c 'Evento de otra sucursal' "$T/out")" 0
check "El admin sí la ve" "$(call admin GET 'bitacora.php?limite=500' >/dev/null; grep -c 'Evento de otra sucursal' "$T/out")" 1
call admin POST usuarios.php '{"nombre":"QF Dos","usuario":"qfdos","rol":"qf","sucursal":"CL0099 CENTRO","clave":"Revisa2026"}' >/dev/null
call qf2a POST login.php '{"usuario":"qfdos","clave":"Revisa2026"}' >/dev/null; call qf2b POST login.php '{"usuario":"qfdos","clave":"Revisa2026"}' >/dev/null
check "Cambiar la clave funciona" "$(call qf2a POST clave.php '{"actual":"Revisa2026","nueva":"Nueva2026x"}')" 200
check "Cambiar la clave cierra las otras sesiones del usuario" "$(call qf2b GET documentos.php)" 401
check "La sesión donde se cambió sigue abierta" "$(call qf2a GET documentos.php)" 200
call qf2a POST logout.php >/dev/null
check "Sesión terminada: un cambio responde 401 (no 403) y trae token nuevo" "$(curl -s -o "$T/out" -w '%{http_code}' -b "$T/qf2a" -c "$T/qf2a" -X PUT -H 'Content-Type: application/json' -H 'X-CSRF-Token: viejo' --data '{}' "$BASE/api/documentos.php?id=docaud003")$(grep -c '"csrf":"[a-f0-9]' "$T/out")" 4011
DOC4='{"documento":{"id":"docaud004","tipo":"inventario","nombre":"Corregida","sucursal":"CL0099 CENTRO","items":[{"id":"c1","producto":"C","cantidad":5,"precio":100}]}}'
call admin POST documentos.php "$DOC4" >/dev/null; v=$(ver)
call aux PUT 'documentos.php?id=docaud004' "{\"version\":$v,\"documento\":{\"counts\":{\"c1\":3},\"finishedAt\":1}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docaud004' "{\"version\":$v,\"documento\":{\"review\":{\"c1\":{\"decision\":\"corregida\",\"cantidad\":5,\"obs\":\"estaban en bodega\"}}}}" >/dev/null
check "La lista cuenta la desviación final (corregida por la QF), igual que el reporte" "$(call qf GET documentos.php >/dev/null; grep -o '"id":"docaud004"[^}]*' "$T/out" | grep -c '"desviaciones":0')" 1
echo "Datos que manda la tablet (se limpian en el servidor):"
DOC5='{"documento":{"id":"docaud005","tipo":"inventario","nombre":"Limpieza","sucursal":"CL0099 CENTRO","items":[{"id":"s1","producto":"S1","cantidad":5,"precio":100},{"id":"s2","producto":"S2","cantidad":4,"precio":100}]}}'
call admin POST documentos.php "$DOC5" >/dev/null; v=$(ver)
call aux PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"counts\":{\"s1\":\"<img src=x onerror=alert(1)>\",\"s2\":\"4\",\"<b>\":1},\"extras\":[{\"id\":\"<b>x</b>\",\"producto\":\"X\",\"cantidad\":1},{\"id\":\"e1\",\"producto\":\"NUEVO\",\"cantidad\":\"2\",\"raro\":\"<script>\"}],\"venc\":{\"s1\":\"<script>alert(1)</script>\"},\"tramos\":[{\"ini\":1000,\"fin\":2000,\"n\":\"<i>\",\"pausaMin\":99}]}}" >/dev/null; v=$(ver)
call qf GET 'documentos.php?id=docaud005' >/dev/null
check "Un conteo con HTML o texto no se guarda (solo números)" "$(grep -c '"counts":{"s2":4}' "$T/out")" 1
check "Un agregado con id raro se descarta; los campos extra se quitan" "$(grep -o '"extras":\[[^]]*\]' "$T/out" | grep -c '"id":"e1".*"cantidad":2')$(grep -c '<b>\|<script>\|<img\|raro' "$T/out")" 10
check "Un vencimiento que no es fecha se descarta" "$(grep -c '"venc":{}' "$T/out")" 1
check "Los tramos quedan con números (pausa máx. 30 min)" "$(grep -c '"n":0,"por":"Pedro Aux","porId":"[0-9a-f]*","pausaMin":30' "$T/out")" 1
call aux PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"counts\":{\"s2\":4},\"finishedAt\":1}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"review\":{\"s1\":{\"decision\":\"correcta\",\"obs\":\"   \"},\"e1\":{\"decision\":\"aprobado\",\"obs\":\"x\"}}}}" >/dev/null; v=$(ver)
check "Una decisión inventada no se guarda" "$(grep -c '"e1":{"decision"' "$T/out")" 0
check "Revisar sin observación sigue pendiente: no se puede aprobar" "$(call qf PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"x\"}}")" 409
call qf PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"samples\":[{\"id\":\"m1\",\"estrato\":\"caros\",\"ids\":[\"s2\",\"zz\"]}]}}" >/dev/null; v=$(ver)
check "La revisión aleatoria queda con productos del documento" "$(grep -c '"samples":\[{"id":"m1".*"ids":\["s2"\]' "$T/out")" 1
call qf PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"samples\":[]}}" >/dev/null; v=$(ver)
check "Una revisión aleatoria hecha no se puede borrar" "$(grep -c '"id":"m1"' "$T/out")" 1
check "Lo salido en la muestra también queda pendiente" "$(call qf PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"review\":{\"s1\":{\"decision\":\"correcta\",\"obs\":\"ok\"}},\"verifiedAt\":1,\"obsCierre\":\"x\"}}")" 409
echo "Bitácora del servidor (hitos que no dependen de la tablet):"
call admin GET 'bitacora.php?limite=500' >/dev/null
for a in "Servidor: documento creado" "Servidor: conteo cerrado" "Servidor: documento aprobado" "Servidor: documento reabierto" "Servidor: maestro actualizado"; do
  check "Queda en la bitácora: $a" "$([ "$(grep -c "$a" "$T/out")" -gt 0 ] && echo si)" si
done
check "El aprobado guarda la observación de cierre" "$(grep -o 'Servidor: documento aprobado[^}]*' "$T/out" | grep -c 'Sin novedades en bodega')" 1
echo "Tope de colores fuera del maestro:"
for i in 1 2 3; do
  js=$(python3 -c "import json,sys; i=int(sys.argv[1]); print(json.dumps({'nuevos':{'c:9%07d'%(i*10000+k):k%6 for k in range(2000)}}))" "$i")
  call aux POST colores.php "$js" >/dev/null
done
check "No se guardan más de 5.000 productos fuera del maestro" "$(grep -o '"[cn]:[^"]*"\|"m:[0-9]*"' "$T/out" | grep -vc '"m:100990"')" 5000
check "Los del maestro sí se guardan aunque se llegue al tope" "$(call aux POST colores.php '{"nuevos":{"m:100990":3}}' >/dev/null; grep -c '"m:100990":3' "$T/out")" 1
echo "Fase 0 de la auditoría:"
DOCINF='{"documento":{"id":"docinf001","tipo":"inventario","nombre":"Infinito","sucursal":"CL0099 CENTRO","items":[{"id":"x1","producto":"X","cantidad":1e400}]}}'
check "Un número fuera de rango (1e400) se rechaza al crear" "$(call qf POST documentos.php "$DOCINF")" 400
call admin GET 'documentos.php?id=docaud005' >/dev/null; v=$(ver)
check "Un número fuera de rango se rechaza al guardar" "$(call admin PUT 'documentos.php?id=docaud005' "{\"version\":$v,\"documento\":{\"items\":[{\"id\":\"s1\",\"producto\":\"S1\",\"cantidad\":1e400}]}}")" 400
check "…y el documento sigue intacto" "$(call admin GET 'documentos.php?id=docaud005' >/dev/null; grep -c '"producto":"S2"' "$T/out")" 1
call admin GET 'documentos.php?id=doc000001' >/dev/null; v=$(ver)
check "El documento aprobado sigue aprobado antes de la prueba" "$(grep -c '"verifiedAt":[0-9]' "$T/out")" 1
check "El admin no puede cambiar cantidades de un documento aprobado" "$(call admin PUT 'documentos.php?id=doc000001' "{\"version\":$v,\"documento\":{\"items\":[{\"id\":\"i1\",\"sku\":\"100990\",\"codigo\":\"7800038041210\",\"producto\":\"CEFALMIN COMPRIMIDOS X20\",\"cantidad\":99,\"precio\":1000}]}}")" 409
call admin GET 'documentos.php?id=doc000001' >/dev/null; v=$(ver)
check "Ni moverlo de sucursal" "$(call admin PUT 'documentos.php?id=doc000001' "{\"version\":$v,\"documento\":{\"sucursal\":\"CL0098 PONIENTE\"}}")" 409
check "…la cantidad del sistema no cambió" "$(call admin GET 'documentos.php?id=doc000001' >/dev/null; grep -c '"cantidad":59' "$T/out")" 1
check "Guardar sin cambios un documento aprobado sigue funcionando" "$(call admin GET 'documentos.php?id=doc000001' >/dev/null; v=$(ver); call admin PUT 'documentos.php?id=doc000001' "{\"version\":$v,\"documento\":{\"nombre\":\"Inventario CL0099\",\"items\":[{\"id\":\"i1\",\"sku\":\"100990\",\"codigo\":\"7800038041210\",\"producto\":\"CEFALMIN COMPRIMIDOS X20\",\"cantidad\":59,\"precio\":1000,\"vencimiento\":\"2027-01-31\"},{\"id\":\"i2\",\"sku\":\"100871\",\"codigo\":\"7801234500037\",\"producto\":\"ATORVASTATINA 20 MG\",\"cantidad\":17,\"precio\":2000}]}}")" 200
DOC6='{"documento":{"id":"docedit01","tipo":"pedido","nombre":"Editable","sucursal":"CL0099 CENTRO","items":[{"id":"p1","producto":"P1","cantidad":5,"precio":100},{"id":"p2","producto":"P2","cantidad":2,"precio":100}]}}'
call admin POST documentos.php "$DOC6" >/dev/null; v=$(ver)
check "El admin sí corrige un documento sin aprobar" "$(call admin PUT 'documentos.php?id=docedit01' "{\"version\":$v,\"documento\":{\"items\":[{\"id\":\"p1\",\"producto\":\"P1\",\"cantidad\":7,\"precio\":100,\"costoOculto\":5},{\"id\":\"p3\",\"producto\":\"P3\",\"cantidad\":1,\"precio\":100}]}}")" 200
check "…solo con los campos conocidos de cada producto" "$(grep -c 'costoOculto' "$T/out")" 0
call admin GET 'bitacora.php?limite=500' >/dev/null
check "El cambio queda en la bitácora del servidor (agregados, quitados y cantidades)" "$(grep -c 'Servidor: documento editado[^}]*productos: 2 → 2 · 1 agregados · 1 quitados · 1 con cantidad del sistema distinta' "$T/out")" 1
check "El intento sobre el aprobado también queda" "$(grep -o 'Intento de cambiar un documento aprobado' "$T/out" | wc -l | tr -d ' ')" 2
call aux POST bitacora.php '{"eventos":[{"accion":"Servidor: documento aprobado","docId":"doc000001"},{"accion":" servidor : conteo cerrado"}]}' >/dev/null
check "La tablet no puede escribir eventos con nombre de hito del servidor" "$(grep -o '"rechazados":[0-9]*' "$T/out")" '"rechazados":2'
call ana POST bitacora.php '{"eventos":[{"accion":"Evento sobre documento ajeno","docId":"doc000001"}]}' >/dev/null
check "Ni sobre documentos de otra sucursal" "$(grep -o '"rechazados":[0-9]*' "$T/out")" '"rechazados":1'
hace2d=$(( $(date +%s) * 1000 - 2 * 86400000 ))
call aux POST bitacora.php "{\"eventos\":[{\"accion\":\"Evento con hora atrasada\",\"docId\":\"doc000001\",\"ts\":$hace2d}]}" >/dev/null
call admin GET 'bitacora.php?limite=500' >/dev/null
check "La hora la pone el servidor; la del equipo queda en el detalle" "$(grep -o '"ts_ms":[0-9]*[^}]*Evento con hora atrasada[^}]*hora del equipo' "$T/out" | grep -o '"ts_ms":[0-9]*' | cut -d: -f2 | awk -v n=$(( $(date +%s) * 1000 )) '{ print ($1 > n - 600000) ? "si" : "no" }')" si
check "El nombre y la sucursal del documento salen de la base" "$(grep -o 'Evento con hora atrasada[^}]*' "$T/out" | grep -c 'Inventario CL0099')" 1
call aux GET 'documentos.php?id=docedit01' >/dev/null; v=$(ver)
call aux PUT 'documentos.php?id=docedit01' "{\"version\":$v,\"envio\":\"envioPrueba12345\",\"documento\":{\"counts\":{\"p1\":1}}}" >/dev/null
v=$(ver); call aux PUT 'documentos.php?id=docedit01' "{\"version\":$v,\"envio\":\"envioPrueba67890\",\"documento\":{\"counts\":{\"p1\":2}}}" >/dev/null
check "Los últimos números de envío vuelven a quien los mandó" "$(call aux GET 'documentos.php?id=docedit01' >/dev/null; grep -o '"_envio":\[[^]]*\]' "$T/out")" '"_envio":["envioPrueba12345","envioPrueba67890"]'
call admin GET 'documentos.php?id=docedit01' >/dev/null; v=$(ver)
call admin PUT 'documentos.php?id=docedit01' "{\"version\":$v,\"documento\":{\"items\":[{\"id\":\"p1\",\"producto\":\"P1\",\"codigo\":\"7801234567890\",\"cantidad\":7,\"precio\":100},{\"id\":\"p3\",\"producto\":\"P3\",\"cantidad\":1,\"precio\":100}]}}" >/dev/null; v=$(ver)
check "Corregir un código agregando el 0 inicial sí se guarda (comparación exacta)" "$(call admin PUT 'documentos.php?id=docedit01' "{\"version\":$v,\"documento\":{\"items\":[{\"id\":\"p1\",\"producto\":\"P1\",\"codigo\":\"07801234567890\",\"cantidad\":7,\"precio\":100},{\"id\":\"p3\",\"producto\":\"P3\",\"cantidad\":1,\"precio\":100}]}}" >/dev/null; grep -c '"codigo":"07801234567890"' "$T/out")" 1
check "…y no a otra persona" "$(call qf GET 'documentos.php?id=docedit01' >/dev/null; grep -c 'envioPrueba12345' "$T/out")" 0
echo "Fase 1 · autoría y hora desde el servidor:"
call admin POST documentos.php '{"documento":{"id":"docreloj1","tipo":"inventario","nombre":"Reloj","sucursal":"CL0099 CENTRO","items":[{"id":"r1","producto":"R","cantidad":5,"precio":1}]}}' >/dev/null; v=$(ver)
adel=$(( $(date +%s) * 1000 + 180000 ))
for n in 1 2 3 4; do call aux PUT 'documentos.php?id=docreloj1' "{\"version\":$v,\"documento\":{\"counts\":{\"r1\":$n},\"tramos\":[{\"ini\":$adel,\"fin\":$((adel+n*1000)),\"n\":$n}]}}" >/dev/null; v=$(ver); done
check "Reloj de la tablet 3 min adelantado: 4 guardados dejan 1 tramo (sin duplicar)" "$(jq -r '.documento.tramos | "\(length)|\(.[0].n)"' "$T/out")" '1|4'
for n in 5 6; do call aux PUT 'documentos.php?id=docreloj1' "{\"version\":$v,\"documento\":{\"counts\":{\"r1\":$n},\"tramos\":[{\"ini\":$adel,\"fin\":$((adel+4000)),\"n\":4},{\"ini\":5000,\"fin\":6000,\"n\":$n}]}}" >/dev/null; v=$(ver); done
check "Hora imposible (1970): se ajusta y tampoco se duplica" "$(jq -r '.documento.tramos | "\(length)|\(map(select(.iniT==5000))|length)|\(map(select(.iniT==5000))[0].n)"' "$T/out")" '2|1|6'
DOCF1='{"documento":{"id":"docf1a","tipo":"inventario","nombre":"Fase1 A","sucursal":"CL0099 CENTRO","items":[{"id":"a1","producto":"ALFA","sku":"111","cantidad":5,"precio":100},{"id":"a2","producto":"BETA","cantidad":3,"precio":100}]}}'
call admin POST documentos.php "$DOCF1" >/dev/null; v=$(ver)
ahora=$(( $(date +%s) * 1000 ))
call aux PUT 'documentos.php?id=docf1a' "{\"version\":$v,\"documento\":{\"counts\":{\"a1\":4},\"tramos\":[{\"ini\":$((ahora-60000)),\"fin\":$ahora,\"n\":1,\"por\":\"Carla QF\"}],\"finishedAt\":1}}" >/dev/null
check "Quién contó lo decide el servidor (la tablet no puede poner otro nombre)" "$(jq -r '.documento | "\(.contadoPor)|\(.tramos[0].por)"' "$T/out")" 'Pedro Aux|Pedro Aux'
v=$(ver); call qf PUT 'documentos.php?id=docf1a' "{\"version\":$v,\"documento\":{\"review\":{\"a1\":{\"decision\":\"corregida\",\"cantidad\":5,\"obs\":\"estaba atrás\",\"por\":\"Admin Central\",\"ts\":1577836800000,\"seg\":999999}}}}" >/dev/null
check "Quién revisó y cuándo lo pone el servidor" "$(jq -r --argjson h $ahora '.documento.review.a1 | "\(.por)|\(.ts >= $h - 5000)|\(.seg <= 86400)"' "$T/out")" 'Carla QF|true|true'
call admin GET "bitacora.php?doc=docf1a&limite=100" >/dev/null
check "La bitácora del servidor registra las cantidades guardadas" "$(jq -r '[.registros[]? // .eventos[]? // empty | select(.accion=="Servidor: cantidades guardadas") | "\(.usuario)|\(.producto)|\(.detalle)"] | first' "$T/out")" 'pedro|ALFA|0 → 4'
check "…y cada producto revisado" "$(jq -r '[.registros[]? // .eventos[]? // empty | select(.accion=="Servidor: producto revisado") | "\(.usuario)|\(.detalle)"] | first' "$T/out")" 'carla|corregida a 5 · obs: estaba atrás'
call admin GET 'documentos.php?id=docf1a' >/dev/null; v=$(ver)
call admin PUT 'documentos.php?id=docf1a' "{\"version\":$v,\"documento\":{\"finishedAt\":null}}" >/dev/null; v=$(ver)
check "Reabrir guarda la revisión anterior" "$(jq -r '.documento.revisionesAnteriores[0].review.a1.obs' "$T/out")" 'estaba atrás'
call qf PUT 'documentos.php?id=docf1a' "{\"version\":$v,\"documento\":{\"reopened\":0,\"finishedAt\":1,\"counts\":{\"a1\":4}}}" >/dev/null
check "Una tablet con copia de antes de la reapertura no vuelve a cerrar el conteo" "$(jq -r '.documento.finishedAt' "$T/out")" null
check "…y la respuesta le avisa a la tablet que el documento se reabrió" "$(jq -r '.aviso' "$T/out")" reabierto
check "El auxiliar no recibe las revisiones anteriores" "$(call aux GET 'documentos.php?id=docf1a' >/dev/null; jq -r '.documento | has("revisionesAnteriores")' "$T/out")" false
DOCF2='{"documento":{"id":"docf1b","tipo":"inventario","nombre":"Fase1 B","sucursal":"CL0099 CENTRO","items":[{"id":"b1","producto":"GAMA","cantidad":5,"precio":100}]}}'
call qf POST documentos.php "$DOCF2" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docf1b' "{\"version\":$v,\"documento\":{\"counts\":{\"b1\":3},\"finishedAt\":1}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docf1b' "{\"version\":$v,\"documento\":{\"review\":{\"b1\":{\"decision\":\"correcta\",\"obs\":\"ok\"}}}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docf1b' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"cierro\"}}" >/dev/null
check "Si aprueba quien también contó, queda marcado" "$(jq -r '.documento.aproboQuienConto' "$T/out")" true
check "…y en la bitácora" "$(call admin GET 'bitacora.php?doc=docf1b&limite=100' >/dev/null; grep -c 'Servidor: aprobó quien también contó' "$T/out")" 1
# Ajuste "Otra persona": quien contó no puede aprobar; otra persona sí.
check "El admin exige que apruebe otra persona (ajuste)" "$(call admin PUT ajustes.php '{"ajustes":{"aprobar":"bloquear"}}' >/dev/null; jq -r '.ajustes.aprobar' "$T/out")" bloquear
check "La QF no puede marcar el ajuste" "$(call qf PUT ajustes.php '{"ajustes":{"aprobar":"aviso"}}')" 403
call admin POST documentos.php '{"documento":{"id":"docf1c","tipo":"inventario","nombre":"Fase1 C","sucursal":"CL0099 CENTRO","items":[{"id":"c1","producto":"DELTA","cantidad":5,"precio":100}]}}' >/dev/null
call qf GET 'documentos.php?id=docf1c' >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docf1c' "{\"version\":$v,\"documento\":{\"counts\":{\"c1\":3},\"finishedAt\":1}}" >/dev/null; v=$(ver)
call qf PUT 'documentos.php?id=docf1c' "{\"version\":$v,\"documento\":{\"review\":{\"c1\":{\"decision\":\"correcta\",\"obs\":\"ok\"}}}}" >/dev/null; v=$(ver)
check "Con el ajuste, quien contó no puede aprobar (409)" "$(call qf PUT 'documentos.php?id=docf1c' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"cierro\"}}")" 409
check "…y queda en la bitácora" "$(call admin GET 'bitacora.php?doc=docf1c&limite=100' >/dev/null; grep -c 'Servidor: aprobación rechazada (quien aprueba también contó)' "$T/out")" 1
check "Otra persona (el admin) sí aprueba" "$(call admin PUT 'documentos.php?id=docf1c' "{\"version\":$v,\"documento\":{\"verifiedAt\":1,\"obsCierre\":\"aprueba otra persona\"}}" >/dev/null; jq -r '"\(.ok)|\(.documento.aproboQuienConto // false)"' "$T/out")" 'true|false'
call admin PUT ajustes.php '{"ajustes":{"aprobar":"aviso"}}' >/dev/null
echo "Fase 1 · lista por sucursal e indicadores:"
check "Indicadores de la bitácora sin fecha: los de hoy, total correlativo" "$(call admin GET 'bitacora.php?limite=5' >/dev/null; jq -r '"\(.stats.periodo)|\(.stats.total >= .stats.registros)"' "$T/out")" 'hoy|true'
check "Con fecha elegida, los indicadores son de esa fecha" "$(call admin GET "bitacora.php?limite=5&desde=$(date +%Y-%m-%d)" >/dev/null; jq -r '.stats.periodo' "$T/out")" null
if command -v mysql >/dev/null && mysql -uroot -e 'select 1' revision >/dev/null 2>&1; then
  antes=$(call qf GET documentos.php >/dev/null; jq '.documentos | length' "$T/out")
  mysql -uroot revision -e "INSERT INTO documentos (id, tipo, nombre, sucursal, estado, datos, resumen, creado_en) WITH RECURSIVE s(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM s WHERE seq < 600) SELECT CONCAT('otra', seq), 'pedido', 'Otra', 'CL0098 PONIENTE', 'abierto', '{}', '{\"nombre\":\"Otra\"}', NOW() + INTERVAL 1 HOUR FROM s"
  check "Con 600 documentos más nuevos de otra sucursal, la QF sigue viendo los suyos" "$(call qf GET documentos.php >/dev/null; jq '.documentos | length' "$T/out")" "$antes"
  check "…y ninguno ajeno" "$(grep -c 'otra[0-9]' "$T/out")" 0
  mysql -uroot revision -e "DELETE FROM documentos WHERE id LIKE 'otra%'"
fi
echo "Bloqueo por usuario y equipo:"
calli() { # ip sesion metodo ruta [json]
  local c; c=$(curl -s --interface "$1" -b "$T/$2" -c "$T/$2" "$BASE/api/sesion.php" | sed -E 's/.*"csrf":"([a-f0-9]+)".*/\1/')
  curl -s --interface "$1" -o "$T/out" -w "%{http_code}" -b "$T/$2" -c "$T/$2" -X "$3" -H "Content-Type: application/json" -H "X-CSRF-Token: $c" "$BASE/api/$4" ${5:+--data "$5"}
}
for i in 1 2 3 4 5; do calli 127.0.0.2 atk POST login.php '{"usuario":"admin","clave":"mala"}' >/dev/null; done
check "Desde el equipo atacante, el admin queda bloqueado" "$(calli 127.0.0.2 atk POST login.php '{"usuario":"admin","clave":"Central2026"}')" 429
check "Pero el admin sí entra desde su propio equipo" "$(calli 127.0.0.1 adm2 POST login.php '{"usuario":"admin","clave":"Central2026"}')" 200
for i in $(seq 1 20); do calli 127.0.0.3 spray POST login.php "{\"usuario\":\"inventado$i\",\"clave\":\"Prueba2026\"}" >/dev/null; done
check "Probar claves en muchas cuentas bloquea ese equipo" "$(calli 127.0.0.3 spray POST login.php '{"usuario":"carla","clave":"Revisa2026"}')" 429
check "…sin afectar a la misma cuenta desde otro equipo" "$(calli 127.0.0.4 carla2 POST login.php '{"usuario":"carla","clave":"Revisa2026"}')" 200
for i in $(seq 1 6); do for j in 1 2 3 4 5; do calli 127.0.1.$i dist$i POST login.php '{"usuario":"pia2","clave":"mala"}' >/dev/null; done; done
check "Muchos intentos en una cuenta desde varios lugares la bloquean (tope por cuenta)" "$(calli 127.0.2.1 dist POST login.php '{"usuario":"pia2","clave":"mala"}')" 429
call admin GET 'bitacora.php?limite=500' >/dev/null
for v in ádmin ÁDMIN àdmin admín Admin; do calli 127.0.3.1 var POST login.php "{\"usuario\":\"$v\",\"clave\":\"mala\"}" >/dev/null; done
check "Escribir el usuario con tildes o mayúsculas cuenta como la misma cuenta" "$(calli 127.0.3.1 var POST login.php '{"usuario":"admin","clave":"Central2026"}')" 429
for i in $(seq 1 10); do calli 127.0.5.1 par$i POST login.php '{"usuario":"carla","clave":"mala"}' >/dev/null & done; wait
check "Muchos intentos a la vez se cuentan todos (sin carreras)" "$(calli 127.0.5.1 par0 POST login.php '{"usuario":"carla","clave":"Revisa2026"}')" 429
call admin GET 'bitacora.php?limite=500' >/dev/null
check "Lo escrito al azar como usuario no queda en la bitácora" "$(grep -c 'inventado' "$T/out")$(grep -c 'usuario desconocido' "$T/out")" 01
echo "Fase 1 · topes de tamaño y frecuencia, sin sesiones anónimas guardadas:"
if command -v mysql >/dev/null && mysql -uroot -e 'select 1' revision >/dev/null 2>&1; then
  ns=$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM sesiones")
  for i in $(seq 1 15); do curl -s -o /dev/null "$BASE/api/sesion.php"; curl -s -o /dev/null -X POST -H 'Content-Type: application/json' --data '{}' "$BASE/api/login.php"; done
  check "Visitas sin entrar no dejan sesiones en la base" "$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM sesiones")" "$ns"
  for i in $(seq 1 12); do calli 127.0.6.1 rnd$i POST login.php "{\"usuario\":\"azar$i\",\"clave\":\"Prueba2026\"}" >/dev/null; done
  check "Usuarios inventados: a lo más 5 filas por minuto en la bitácora" "$(mysql --default-character-set=utf8mb4 -uroot -N revision -e "SELECT COUNT(*) FROM bitacora WHERE ip='127.0.6.1' AND accion='Inicio de sesión fallido'")" 5
fi
check "Entrar funciona con el token de la cookie (sin sesión guardada)" "$(call qf3 POST login.php '{"usuario":"carla","clave":"Revisa2026"}')" 200
check "Sin sesión, un token inventado se rechaza" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H 'X-CSRF-Token: 0123456789abcdef0123456789abcdef' -b 'REVCSRF=fedcba9876543210fedcba9876543210' --data '{"usuario":"carla","clave":"Revisa2026"}' "$BASE/api/login.php")" 403  # gitleaks:allow (token inventado a propósito)
head -c 2200000 /dev/zero | tr '\0' 'a' | sed 's/^/{"nombre":"/; s/$/"}/' > "$T/grande.json"
check "Una solicitud de más de 2 MB se rechaza (413)" "$(c=$(csrf admin); curl -s -o /dev/null -w '%{http_code}' -b "$T/admin" -c "$T/admin" -X POST -H 'Content-Type: application/json' -H "X-CSRF-Token: $c" --data-binary @"$T/grande.json" "$BASE/api/usuarios.php")" 413
check "…pero un documento grande sí se acepta (hasta 16 MB)" "$(c=$(csrf admin); curl -s -o "$T/out" -w '%{http_code}' -b "$T/admin" -c "$T/admin" -X POST -H 'Content-Type: application/json' -H "X-CSRF-Token: $c" --data-binary @<(printf '{"documento":{"id":"grande01","tipo":"pedido","nombre":"Grande","sucursal":"CL0099 CENTRO","items":[{"producto":"X","codigo":"1","cantidad":1,"precio":1,"obs":"%s"}]}}' "$(head -c 2200000 /dev/zero | tr '\0' 'a')") "$BASE/api/documentos.php")" 200
for i in $(seq 1 10); do call aux POST clave.php '{"actual":"mala","nueva":"Otra2026x"}' >/dev/null; done
check "Más de 10 cambios de clave por minuto: 429" "$(call aux POST clave.php '{"actual":"mala","nueva":"Otra2026x"}')" 429
check "…con aviso de reintentar" "$(grep -c 'reintenta' "$T/out")" 1
call admin GET 'bitacora.php?limite=500' >/dev/null
check "El exceso queda una vez en la bitácora" "$(grep -o '"accion":"Demasiadas solicitudes"[^}]*clave: más de 10' "$T/out" | wc -l | tr -d ' ')" 1
check "La tablet no puede escribir esa acción" "$(call aux POST bitacora.php '{"eventos":[{"accion":"Demasiadas solicitudes"}]}' >/dev/null; grep -o '"rechazados":[0-9]*' "$T/out")" '"rechazados":1'
echo "Fase 2 · hallazgos menores:"
check "Un parámetro como arreglo responde 400 (no 500)" "$(call admin GET 'bitacora.php?desde[]=2026-01-01')" 400
check "Contraseña de menos de 8 caracteres rechazada" "$(call admin POST usuarios.php '{"nombre":"Corta","usuario":"corta","rol":"auxiliar","sucursal":"CL0099 CENTRO","clave":"Abc1234"}')" 400
call qf4 POST login.php '{"usuario":"carla","clave":"Revisa2026"}' >/dev/null
check "La contraseña nueva no puede ser igual a la actual" "$(call qf4 POST clave.php '{"actual":"Revisa2026","nueva":"Revisa2026"}')" 400
LARGO=$(printf 'u%.0s' $(seq 1 64))
call admin POST usuarios.php "{\"nombre\":\"Largo\",\"usuario\":\"$LARGO\",\"rol\":\"auxiliar\",\"sucursal\":\"CL0099 CENTRO\",\"clave\":\"Cuenta2026\"}" >/dev/null
call admin GET usuarios.php >/dev/null; LID=$(jq -r ".usuarios[] | select(.usuario == \"$LARGO\") | .id" "$T/out")
check "Se puede eliminar un usuario con nombre de 64 caracteres" "$(call admin DELETE "usuarios.php?id=$LID")" 200
check "Productos con id repetido: el servidor les da ids distintos" "$(call admin POST documentos.php '{"documento":{"id":"dup0001","tipo":"pedido","nombre":"Dup","sucursal":"CL0099 CENTRO","items":[{"id":"i1","producto":"A","codigo":"11","cantidad":1,"precio":-700},{"id":"i1","producto":"B","codigo":"12","cantidad":1,"precio":5}]}}' >/dev/null; call admin GET 'documentos.php?id=dup0001' >/dev/null; jq -r '[.documento.items[].id] | unique | length' "$T/out")" 2
check "Un costo negativo se guarda como 0" "$(jq -r '.documento.items[0].precio' "$T/out")" 0
V=$(jq -r .documento._version "$T/out")
call aux PUT 'documentos.php?id=dup0001' "{\"version\":$V,\"documento\":{\"counts\":{\"i1\":2,\"inventado1\":5,\"inventado2\":7}}}" >/dev/null
check "Los conteos de productos que no existen se descartan" "$(call admin GET 'documentos.php?id=dup0001' >/dev/null; jq -c '.documento.counts' "$T/out")" '{"i1":2}'
check "Las fotos de evidencia no quedan en la caché del navegador" "$(grep -c "no-store" api/evidencia.php)" 1
call admin POST bitacora.php '{"eventos":[{"accion":"Acción solo de la central xyz"}]}' >/dev/null
check "La QF no ve en los filtros acciones de otras sucursales" "$(call qf4 GET 'bitacora.php?opciones=1' >/dev/null; grep -c 'solo de la central xyz' "$T/out")" 0
check "…el admin sí" "$(call admin GET 'bitacora.php?opciones=1' >/dev/null; grep -c 'solo de la central xyz' "$T/out")" 1
# La bitácora de la QF se arma con dos consultas (por persona y por documento) unidas: nada repetido y lo mismo que con OR.
call admin POST bitacora.php '{"eventos":[{"accion":"Revisó producto","docId":"dup0001","detalle":"marca unica qf-union"}]}' >/dev/null
call qf4 GET 'bitacora.php?limite=5000' >/dev/null
check "Bitácora de la QF: sin registros repetidos" "$(jq '[.registros[].n] | (length - (unique | length))' "$T/out")" 0
check "…incluye lo que hizo el admin en un documento de su sucursal" "$(jq '[.registros[] | select(.detalle == "marca unica qf-union")] | length' "$T/out")" 1
check "…no incluye lo del admin sin documento" "$(jq '[.registros[] | select(.accion == "Acción solo de la central xyz")] | length' "$T/out")" 0
check "…ordenada del más nuevo al más antiguo" "$(jq '[.registros[].n] | . == (sort | reverse)' "$T/out")" true
# Dos tablets guardan a la vez con la misma versión: todo 409 trae el documento actual (la tablet une y reintenta).
call admin GET 'documentos.php?id=dup0001' >/dev/null; V=$(jq -r .documento._version "$T/out"); CA=$(csrf admin); CX=$(csrf aux)
for k in 1 2 3 4 5 6 7 8; do
  if [ $((k % 2)) = 0 ]; then S=admin; C=$CA; else S=aux; C=$CX; fi
  curl -s -o "$T/carrera$k" -w "%{http_code}" -b "$T/$S" -X PUT -H "Content-Type: application/json" -H "X-CSRF-Token: $C" "$BASE/api/documentos.php?id=dup0001" --data "{\"version\":$V,\"documento\":{\"counts\":{\"i1\":$((10+k))}}}" > "$T/carrera$k.st" &
done; wait
# (php -S atiende de a uno: aquí casi siempre choca en la revisión de versión. El choque justo en el UPDATE se probó
# aparte con un servidor de 8 procesos; ver AUDITORIA_FINAL/05.)
check "Guardados simultáneos: solo uno gana" "$(cat "$T"/carrera?.st | grep -o 200 | wc -l | tr -d ' ')" 1
check "…y cada choque (409) trae el documento actual" "$(for k in 1 2 3 4 5 6 7 8; do [ "$(cat "$T/carrera$k.st")" = 409 ] && jq -r 'has("documento")' "$T/carrera$k"; done | sort -u | tr -d '\n')" true
if command -v mysql >/dev/null && mysql -uroot -e 'select 1' revision >/dev/null 2>&1; then
  QFID=$(mysql -uroot -N revision -e "SELECT id FROM usuarios WHERE usuario='carla'")
  check "…el total de los indicadores coincide con SQL" "$(call qf4 GET 'bitacora.php?limite=1&desde=2000-01-01' >/dev/null; jq '.stats.registros|tonumber' "$T/out")" "$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM bitacora WHERE (usuario_id IN (SELECT id FROM usuarios WHERE sucursal LIKE 'CL0099%' OR id='$QFID') OR doc_id IN (SELECT id FROM documentos WHERE sucursal LIKE 'CL0099%')) AND n < (SELECT MAX(n) FROM bitacora)")"
fi
if command -v mysql >/dev/null && mysql -uroot -e 'select 1' revision >/dev/null 2>&1; then
  curl -s -o /dev/null -b 'REVSESS=atacantefijo1234567890abcdefABCD' "$BASE/api/sesion.php"
  check "Un identificador de sesión elegido por el cliente no se guarda" "$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM sesiones WHERE id='atacantefijo1234567890abcdefABCD' OR id=SHA2('atacantefijo1234567890abcdefABCD', 256)")" 0
  check "En la base el id de sesión se guarda como hash (64 caracteres hex)" "$(mysql -uroot -N revision -e "SELECT COUNT(*) > 0 AND COUNT(*) = SUM(id REGEXP '^[0-9a-f]{64}$') FROM sesiones")" 1
  check "Las contraseñas nuevas se guardan con Argon2id (o bcrypt 12)" "$(mysql -uroot -N revision -e "SELECT clave_hash REGEXP '^(\\\\\$argon2id\\\\\$|\\\\\$2y\\\\\$12\\\\\$)' FROM usuarios WHERE usuario='ana'")" 1
  # Intento fallido de entrar con otra cuenta desde una sesión abierta: no se atribuye a quien tiene la sesión.
  call qf4 POST login.php '{"usuario":"noexiste-desde-sesion","clave":"Prueba2026"}' >/dev/null
  check "Un intento fallido desde una sesión abierta no se atribuye a esa persona" "$(mysql --default-character-set=utf8mb4 -uroot -N revision -e "SELECT COUNT(*) FROM bitacora WHERE accion='Inicio de sesión fallido' AND usuario_id IS NOT NULL")" 0
  # Error 500 forzado (tabla de topes sin permiso un momento): un solo JSON con número de referencia.
  mysql -uroot revision -e "REVOKE INSERT, UPDATE ON revision.limites FROM 'revision_app'@'%'" 2>/dev/null
  call admin PUT ajustes.php '{"ajustes":{"pausaMin":3,"usoMapa":"contar"}}' > "$T/code"
  check "Un error del servidor responde un solo JSON con número de referencia" "$(cat "$T/code")|$(jq -r '.ref | length' "$T/out" 2>/dev/null)" '500|10'
  mysql -uroot revision -e "GRANT INSERT, UPDATE ON revision.limites TO 'revision_app'@'%'"
fi
echo "Fase 3 · hallazgos menores:"
call admin POST usuarios.php '{"nombre":"QF Poniente","usuario":"qfponiente","rol":"qf","sucursal":"CL0098 PONIENTE","clave":"Revisa2026"}' >/dev/null
call qfp POST login.php '{"usuario":"qfponiente","clave":"Revisa2026"}' >/dev/null
INVP='"tipo":"inventario","nombre":"Inv Poniente","sucursal":"CL0098 PONIENTE","items":[{"id":"p1","producto":"X","cantidad":1}]'
check "Crear con el id de un documento de otra sucursal no revela que existe (recibe otro id)" "$(call qfp POST documentos.php "{\"documento\":{\"id\":\"doc000001\",$INVP}}"; jq -r '.documento.id != "doc000001" and (.documento.id | length) == 16' "$T/out")" '200true'
check "Con la QF de la misma sucursal, el id repetido sí avisa (409)" "$(call qf POST documentos.php '{"documento":{"id":"doc000001","tipo":"inventario","nombre":"Rep","sucursal":"CL0099 CENTRO","items":[{"id":"r1","producto":"X","cantidad":1}]}}')" 409
check "Un usuario eliminado ya no guarda su contraseña" "$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM usuarios WHERE activo = 0 AND clave_hash <> ''")" 0
check "Exportar la bitácora va por páginas de hasta 5.000" "$(call admin GET 'bitacora.php?limite=50000&exportar=1' >/dev/null; jq -r '(.registros | length) <= 5000 and .stats == null' "$T/out")" true
N1=$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM bitacora WHERE accion = 'Exportó la bitácora'")
call admin GET 'bitacora.php?limite=10&exportar=1&antes_de=50' >/dev/null
check "…y la exportación queda una sola vez en la bitácora (no por página)" "$(mysql -uroot -N revision -e "SELECT COUNT(*) FROM bitacora WHERE accion = 'Exportó la bitácora'")" "$N1"
echo "Bloqueo de inicio de sesión:"
for i in 1 2 3 4 5; do call bad POST login.php '{"usuario":"pedro","clave":"mala"}' >/dev/null; done
check "Tras 5 intentos queda bloqueado" "$(call bad POST login.php '{"usuario":"pedro","clave":"Cuenta2026"}')" 429
echo "Pruebas de seguridad controladas (texto de ataque en filtros e identificadores):"
for q in "texto=%27%20OR%201%3D1%20--%20" "accion=%27%20OR%20%271%27%3D%271" "doc=x%27%20UNION%20SELECT%201--" "usuario=%22%3E%3Cscript%3E" "texto=%25" "texto=_"; do
  st=$(call qf4 GET "bitacora.php?limite=50&$q"); n=$(jq '.registros | length' "$T/out" 2>/dev/null)
  case "$q" in texto=%25|texto=_) check "Bitácora con '$q': responde 200" "$st" 200 ;; *) check "Bitácora con '$q': responde 200 sin registros" "$st:$n" "200:0" ;; esac
done
check "Un % en el texto se busca literal (no comodín)" "$(call admin GET 'bitacora.php?limite=50&texto=%25%25%25zz' >/dev/null; jq '.registros | length' "$T/out")" 0
check "Foto con id de ruta (../) no se sirve" "$(call admin GET 'evidencia.php?id=..%2F..%2Fservidor%2Flib.php')" 404
check "Documento con id de ruta no existe" "$(call admin GET 'documentos.php?id=..%2F..%2Fetc%2Fpasswd')" 404
check "Logout" "$(call qf POST logout.php)" 200
check "Tras salir no hay acceso" "$(call qf GET documentos.php)" 401
echo; echo "Resultado: $ok OK, $ko con falla"
rm -rf "$T"; [ "$ko" = 0 ]
