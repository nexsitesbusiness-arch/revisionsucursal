#!/usr/bin/env bash
# Sello externo de la bitácora (UPA-017) y conservación por tramos (UPA-010). Solo base LOCAL de pruebas.
# Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 bash servidor/tests/prueba_sello_depurar.sh
# Necesita el cliente mysql como root (como reset_db_local.sh) y PHP. Para el script de depuración usa el administrador
# de la base: DBA="DB_SOCKET=/run/mysqld/mysqld.sock DB_USER=root" (por defecto) o, por ejemplo,
# DBA="DB_HOST=127.0.0.1 DB_USER=root DB_PASS=..." (GitHub).
set -u
BASE=${BASE:-http://127.0.0.1:8780}
DBA=${DBA:-DB_SOCKET=/run/mysqld/mysqld.sock DB_USER=root}
R=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d); ok=0; ko=0
check() { if [ "$2" = "$3" ]; then ok=$((ok+1)); echo "  OK  $1"; else ko=$((ko+1)); echo "  FALLA $1 (esperado $3, obtuvo $2)"; fi; }
csrf() { curl -s -b "$T/$1" -c "$T/$1" "$BASE/api/sesion.php" | sed -E 's/.*"csrf":"([a-f0-9]+)".*/\1/'; }
call() { local c; c=$(csrf "$1"); curl -s -o "$T/out" -w "%{http_code}" -b "$T/$1" -c "$T/$1" -X "$2" -H "Content-Type: application/json" -H "X-CSRF-Token: $c" "$BASE/api/$3" ${4:+--data "$4"}; }
sql() { mysql --default-character-set=utf8mb4 -uroot -N revision -e "$1"; }
dep() { env $DBA php "$R/servidor/depurar.php" "$@"; }

echo "Clave de instalación (SETUP_TOKEN):"
STK=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
env DB_USER=revision_app DB_PASS=clave_local_pruebas ${DB_HOST:+DB_HOST=$DB_HOST} SETUP_TOKEN="$STK" php -S 127.0.0.1:8783 -t "$R" > /dev/null 2>&1 & ST=$!
sleep 1
check "Sin administrador, el estado avisa que se pide la clave de instalación" "$(curl -s http://127.0.0.1:8783/api/estado.php | jq -r .requiereClave)" true
B0=$BASE; BASE=http://127.0.0.1:8783
check "Sin la clave de instalación no se puede crear el primer administrador" "$(call admin POST setup.php '{"nombre":"Admin Central","usuario":"admin","clave":"Central2026","token":"mala"}')" 403
check "Con la clave correcta, sí" "$(call admin POST setup.php "{\"nombre\":\"Admin Central\",\"usuario\":\"admin\",\"clave\":\"Central2026\",\"token\":\"$STK\"}")" 200
BASE=$B0; kill $ST 2>/dev/null; wait $ST 2>/dev/null
check "Sin SETUP_TOKEN (pruebas locales) no se pide" "$(curl -s "$BASE/api/estado.php" | jq -r '.requiereClave // "no"')" no
call admin POST usuarios.php '{"nombre":"Carla QF","usuario":"carla","rol":"qf","sucursal":"CL0099 CENTRO","clave":"Revisa2026"}' >/dev/null
call qf POST login.php '{"usuario":"carla","clave":"Revisa2026"}' >/dev/null
echo "Bitácora antigua (1.000 registros de hace 3 años, encadenados) seguida de los de hoy:"
env $DBA php -r '
require "'"$R"'/servidor/lib.php";
$n = 0; $prev = ""; $t0 = now_ms() - 3 * 365 * 86400000;
$hoy = q("SELECT * FROM bitacora ORDER BY n")->fetchAll();
q("SET FOREIGN_KEY_CHECKS=0"); q("DROP TRIGGER IF EXISTS bitacora_sin_delete"); q("DELETE FROM bitacora");
$ins = function (array $r) use (&$n, &$prev) { $n++; $r["n"] = $n; $r["hash_anterior"] = $prev; $r["hash"] = hash("sha256", $prev . audit_canon($r)); $prev = $r["hash"];
  $c = array_keys($r); q("INSERT INTO bitacora (" . implode(",", $c) . ") VALUES (" . implode(",", array_fill(0, count($c), "?")) . ")", array_values($r)); };
for ($i = 0; $i < 1000; $i++) $ins(["ts_ms" => $t0 + $i * 60000, "usuario" => "aux", "nombre" => "Aux Antiguo", "rol" => "auxiliar", "accion" => "Registró cantidad", "detalle" => "0 → $i", "resultado" => "ok"]);
foreach ($hoy as $r) { $x = []; foreach (AUDIT_FIELDS as $f) if ($f !== "n") $x[$f] = $r[$f]; $ins($x); }
'
mysql -uroot revision < "$R/servidor/sql/04_fase2.sql"
check "Antes de depurar, la cadena está íntegra" "$(call admin GET 'bitacora.php?verificar=1' >/dev/null; jq -r '"\(.integra)|\(.archivados)"' "$T/out")" 'true|0'
check "La simulación cuenta los 1.000 antiguos y no cambia nada" "$(dep | grep -o 'Bitácora: [0-9]* registros por archivar')|$(sql 'SELECT COUNT(*) FROM bitacora WHERE ts_ms < UNIX_TIMESTAMP()*1000 - 700*86400000')" 'Bitácora: 1000 registros por archivar|1000'
mkdir -p "$T/arch"
DEPURAR_TRAMO_MAX=400 dep --ejecutar --archivos="$T/arch" > "$T/dep.txt"
check "Depurar archiva 1 a 1000 en tramos de a 400 (3 archivos)" "$(ls "$T/arch" | sed -E 's/_[0-9]{8}-[0-9]{6}//' | sort -V | tr '\n' ' ')" 'bitacora_1-400.jsonl bitacora_401-800.jsonl bitacora_801-1000.jsonl '
ARCH=$(ls "$T"/arch/bitacora_401-800_*.jsonl)
check "…los registra en bitacora_tramos, enlazados, y borra esas filas" "$(sql 'SELECT GROUP_CONCAT(CONCAT(desde_n, "-", hasta_n) ORDER BY desde_n), SUM(filas) FROM bitacora_tramos' | tr '\t' '|')|$(sql 'SELECT COUNT(*) FROM bitacora WHERE n <= 1000')|$(sql 'SELECT COUNT(*) FROM bitacora_tramos a JOIN bitacora_tramos b ON b.desde_n = a.hasta_n + 1 AND b.hash_anterior = a.hash_fin')" '1-400,401-800,801-1000|1000|0|2'
check "La verificación sigue la cadena desde los tramos (íntegra, 1.000 archivados)" "$(call admin GET 'bitacora.php?verificar=1' >/dev/null; jq -r '"\(.integra)|\(.archivados)|\(.tramos)"' "$T/out")" 'true|1000|3'
U=$(sql 'SELECT MAX(n) FROM bitacora')
check "La verificación por partes sigue desde un número intermedio" "$(call admin GET "bitacora.php?verificar=1&desde_n=1003" >/dev/null; jq -r '"\(.integra)|\(.total >= '"$U"')"' "$T/out")" 'true|true'
check "El archivo del tramo se puede revisar y coincide con la base" "$(dep --verificar-archivo="$ARCH" | tail -1 | cut -c1-14)" 'Coincide con e'
sed -i '100s/0 → 499/0 → 999/' "$ARCH"
check "Un archivo de tramo alterado se detecta" "$(dep --verificar-archivo="$ARCH" | tail -1)" 'El registro 500 fue modificado.'
check "Volver a depurar no archiva nada más" "$(dep --ejecutar --archivos="$T/arch" | grep -o 'Bitácora: [0-9]* registros')" 'Bitácora: 0 registros'
check "Un registro no archivado no se puede borrar, ni pidiéndolo (trigger)" "$(mysql -uroot revision -e 'SET @revision_depurar=1; DELETE FROM bitacora ORDER BY n DESC LIMIT 1' 2>&1 | grep -c 'solo tramos archivados')" 1
U2=$(sql 'SELECT MAX(n) FROM bitacora')
check "Ni con un tramo falso reciente se pueden borrar los registros de los últimos días" "$(mysql -uroot revision -e "INSERT INTO bitacora_tramos (desde_n,hasta_n,hash_anterior,hash_fin,filas,desde_ts,hasta_ts,archivo,archivo_sha256,creado_en_ms) VALUES (1001,$U2,'','',1,1,1,'falso','x',1); SET @revision_depurar=1; DELETE FROM bitacora WHERE n=1001" 2>&1 | grep -c 'solo tramos archivados')|$(sql 'SELECT COUNT(*) FROM bitacora WHERE n=1001')" '1|1'
sql "DELETE FROM bitacora_tramos WHERE archivo='falso'"
check "La app no puede escribir tramos" "$(mysql -urevision_app -pclave_local_pruebas revision -e "INSERT INTO bitacora_tramos (desde_n,hasta_n,hash_anterior,hash_fin,filas,desde_ts,hasta_ts,archivo,archivo_sha256,creado_en_ms) VALUES (5000,5001,'','',1,1,1,'x','x',1)" 2>&1 | grep -c denied)" 1

echo "Sello externo:"
check "La QF no descarga el sello" "$(call qf GET sello.php)" 403
call admin GET sello.php >/dev/null; jq '.sello' "$T/out" > "$T/sello1.json"
check "El admin descarga el sello (último número y hash)" "$(jq -r '"\(.n > 1000)|\(.hash | length)"' "$T/sello1.json")" 'true|64'
N1=$(jq -r .n "$T/sello1.json")
for i in 1 2 3 4 5; do call admin GET sello.php >/dev/null; done
call admin GET sello.php >/dev/null; jq '.sello' "$T/out" > "$T/sello2.json"
TRAMO=$(sql 'SELECT CONCAT("{\"n\":1000,\"hash\":\"", hash_fin, "\"}") FROM bitacora_tramos WHERE hasta_n = 1000')
check "Con la bitácora sana, coincide con los sellos (y el de un tramo archivado)" "$(call admin POST sello.php "{\"sellos\":[$(cat "$T/sello1.json"),$(cat "$T/sello2.json"),$TRAMO]}" >/dev/null; jq -r '"\(.coinciden)|\(.noCoinciden)"' "$T/out")" '3|0'
check "Un sello inventado o de otro sistema se rechaza" "$(call admin POST sello.php '{"sellos":[{"n":"x","hash":"no"}]}' >/dev/null; jq -r '.resultados[0].motivo' "$T/out")" 'el sello no es válido'
# Ataque 1: alguien con acceso a la base quita el trigger y borra los últimos registros. La cadena sigue "íntegra".
N2=$(jq -r .n "$T/sello2.json")
mysql -uroot revision -e "DROP TRIGGER bitacora_sin_delete; DELETE FROM bitacora WHERE n > $((N2 - 3));"; mysql -uroot revision < "$R/servidor/sql/04_fase2.sql"
check "Borrar los últimos registros: la cadena sola no lo nota" "$(call admin GET 'bitacora.php?verificar=1' >/dev/null; jq -r .integra "$T/out")" true
check "…pero el sello sí (se borraron los últimos)" "$(call admin POST sello.php "{\"sellos\":[$(cat "$T/sello2.json")]}" >/dev/null; jq -r '.resultados[0].motivo' "$T/out" | grep -o 'se borraron los últimos')" 'se borraron los últimos'
# Ataque 2: cambia un registro y recalcula todos los hash desde ahí.
env $DBA php -r '
require "'"$R"'/servidor/lib.php";
q("DROP TRIGGER bitacora_sin_update");
$rows = q("SELECT * FROM bitacora WHERE n >= 1005 ORDER BY n")->fetchAll();
$prev = q("SELECT hash FROM bitacora WHERE n = 1004")->fetchColumn();
foreach ($rows as $i => $r) { if ($i === 0) $r["detalle"] = "registro cambiado"; $h = hash("sha256", $prev . audit_canon($r)); q("UPDATE bitacora SET detalle = ?, hash_anterior = ?, hash = ? WHERE n = ?", [$r["detalle"], $prev, $h, $r["n"]]); $prev = $h; }
q("CREATE TRIGGER bitacora_sin_update BEFORE UPDATE ON bitacora FOR EACH ROW SIGNAL SQLSTATE \"45000\" SET MESSAGE_TEXT = \"La bitacora no se puede modificar\"");
'
check "Reescribir la cadena: la verificación sola no lo nota" "$(call admin GET 'bitacora.php?verificar=1' >/dev/null; jq -r .integra "$T/out")" true
check "…pero el sello sí (la bitácora fue reescrita)" "$(call admin POST sello.php "{\"sellos\":[$(cat "$T/sello1.json")]}" >/dev/null; jq -r '.resultados[0].motivo' "$T/out" | grep -o 'fue reescrita')" 'fue reescrita'
call admin GET 'bitacora.php?limite=20' >/dev/null
check "Descargar y verificar sellos queda en la bitácora" "$(jq -r '[.registros[].accion] | map(select(. == "Descargó el sello de la bitácora" or . == "Verificó la bitácora con sellos externos")) | length > 1' "$T/out")" true
check "La tablet no puede escribir esas acciones" "$(call admin POST bitacora.php '{"eventos":[{"accion":"Verificó la bitácora con sellos externos"}]}' >/dev/null; jq -r .rechazados "$T/out")" 1

echo "Sello diario a Cloud Storage (simulado):"
check "Sin SELLO_TOKEN configurado, sellar.php no existe" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/sellar.php")" 404
mkdir -p "$T/gcs"
GCS_FALSO_DIR="$T/gcs" php -S 127.0.0.1:8782 "$R/servidor/tests/gcs_falso/index.php" > /dev/null 2>&1 & G=$!
TOK=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
env DB_USER=revision_app DB_PASS=clave_local_pruebas ${DB_HOST:+DB_HOST=$DB_HOST} SELLO_TOKEN="$TOK" SELLO_BUCKET=sellos-prueba SELLO_META_URL=http://127.0.0.1:8782 SELLO_GCS_URL=http://127.0.0.1:8782 php -S 127.0.0.1:8781 -t "$R" > /dev/null 2>&1 & S=$!
sleep 1
check "Con un token equivocado: 403" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'X-Sello-Token: malo' http://127.0.0.1:8781/api/sellar.php)" 403
check "Con el token correcto publica el sello en el bucket" "$(curl -s -o "$T/out" -w '%{http_code}' -X POST -H "X-Sello-Token: $TOK" http://127.0.0.1:8781/api/sellar.php)|$(ls "$T/gcs" | grep -c '^sellos__.*\.json$')" '200|1'
check "Lo publicado es el sello del momento" "$(jq -r .n "$T/gcs"/sellos__*.json)" "$(jq -r .sello.n "$T/out")"
kill $G $S 2>/dev/null; wait $G $S 2>/dev/null
echo; echo "Resultado: $ok OK, $ko con falla"
[ "$ko" -eq 0 ]
