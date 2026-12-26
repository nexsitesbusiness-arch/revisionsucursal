<?php
// Conservación de datos (plazo declarado en la política de privacidad: 2 años). Lo corre el ADMINISTRADOR de la base,
// no la app (el usuario de la app no puede borrar la bitácora). Por defecto solo muestra lo que haría.
//
//   php servidor/depurar.php                       simulación: cuenta lo que se archivaría o borraría
//   php servidor/depurar.php --ejecutar --archivos=/ruta [--bucket=NOMBRE] [--dias=730] [--documentos]
//   php servidor/depurar.php --verificar-archivo=/ruta/bitacora_1-5000.jsonl
//
// Qué hace, para lo que tiene más de --dias días (730 por defecto):
//  1. Bitácora: escribe los registros en un archivo (JSON por línea, con sus hash), revisa que la cadena esté sana,
//     guarda el tramo en bitacora_tramos (primer y último número, hash anterior y final, huella del archivo) y recién
//     entonces borra esos registros. La verificación de la app sigue la cadena desde el tramo. El archivo debe quedar
//     guardado (con --bucket se sube a Cloud Storage; ver DEPLOY.md) para poder revisarlo con --verificar-archivo.
//  2. Copias de documentos eliminados (y sus fotos).
//  3. Usuarios eliminados: se anonimizan (nombre, usuario, sucursal y clave).
//  4. Sesiones vencidas, topes de frecuencia e intentos de inicio de sesión vencidos.
//  5. Solo con --documentos: pedidos e inventarios aprobados hace más del plazo, con sus fotos.
// Conexión: las mismas variables que la app (DB_SOCKET o DB_HOST, DB_NAME, DB_USER, DB_PASS), con el usuario administrador.
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require __DIR__ . '/lib.php';
restore_exception_handler();
ini_set('memory_limit', '512M');
$_SERVER['REMOTE_ADDR'] = 'cli';
$_SERVER['HTTP_USER_AGENT'] = 'depurar.php';

$o = getopt('', ['ejecutar', 'archivos:', 'bucket:', 'dias:', 'documentos', 'verificar-archivo:', 'ayuda']);
// Mínimo 700 días: el trigger de la base tampoco deja borrar registros más nuevos.
$dias = max(700, (int) ($o['dias'] ?? 730));
$hacer = isset($o['ejecutar']);
$dir = rtrim((string) ($o['archivos'] ?? ''), '/');
$bucket = (string) ($o['bucket'] ?? '');
$corte = now_ms() - $dias * 86400000;
$p = fn(string $t) => fwrite(STDOUT, $t . "\n");

if (isset($o['ayuda'])) { $p(implode("\n", array_slice(explode("\n", file_get_contents(__FILE__)), 1, 18))); exit(0); }

// ---------- Revisar un archivo de tramo ----------
// Recorre el archivo y revisa su cadena. Devuelve [primero, último, filas] o un texto con el problema.
function revisar_archivo(string $f) {
    $h = @fopen($f, 'r');
    if (!$h) return "No se pudo abrir $f";
    $prev = null; $primero = null; $ult = null; $filas = 0; $esperado = null;
    while (($l = fgets($h)) !== false) {
        $r = json_decode($l, true);
        if (!is_array($r)) { fclose($h); return 'Línea ' . ($filas + 1) . ': no es un registro válido.'; }
        if ($primero === null) { $primero = $r; $prev = $r['hash_anterior']; $esperado = (int) $r['n']; }
        if ((int) $r['n'] !== $esperado) { fclose($h); return "Falta el registro $esperado."; }
        if ($r['hash_anterior'] !== $prev || hash('sha256', $prev . audit_canon($r)) !== $r['hash']) { fclose($h); return "El registro {$r['n']} fue modificado."; }
        $prev = $r['hash']; $ult = $r; $esperado++; $filas++;
    }
    fclose($h);
    return $filas ? [$primero, $ult, $filas] : 'El archivo está vacío.';
}
if (isset($o['verificar-archivo'])) {
    $f = (string) $o['verificar-archivo'];
    $r = revisar_archivo($f);
    if (is_string($r)) { $p($r); exit(1); }
    [$primero, $ult, $filas] = $r;
    $sha = hash_file('sha256', $f);
    $p("Cadena del archivo íntegra: registros {$primero['n']} a {$ult['n']} ($filas).");
    $t = q('SELECT hash_anterior, hash_fin, archivo_sha256 FROM bitacora_tramos WHERE desde_n = ? AND hasta_n = ?', [(int) $primero['n'], (int) $ult['n']])->fetch();
    if (!$t) { $p('No hay un tramo con esos números en la base.'); exit(1); }
    $bien = $t['hash_anterior'] === $primero['hash_anterior'] && $t['hash_fin'] === $ult['hash'] && $t['archivo_sha256'] === $sha;
    $p($bien ? 'Coincide con el tramo guardado en la base (hash inicial, final y huella del archivo).' : 'NO coincide con el tramo guardado en la base.');
    exit($bien ? 0 : 1);
}

$p(($hacer ? 'EJECUTANDO' : 'SIMULACIÓN (agrega --ejecutar para aplicar)') . " · plazo $dias días · antes del " . date('d-m-Y', intdiv($corte, 1000)));
$resumen = [];

// ---------- 1. Bitácora por tramos ----------
// De a TRAMO_MAX registros por tramo (el archivo se sube entero: así no se acaba la memoria ni el disco del trabajo).
// (DEPURAR_TRAMO_MAX solo para pruebas: tramos chicos.)
define('TRAMO_MAX', max(1, (int) (getenv('DEPURAR_TRAMO_MAX') ?: 100000)));
$ini = bitacora_inicio();
if (!empty($ini['error'])) { $p('Bitácora: ' . $ini['error'] . '. No se archiva nada.'); exit(1); }
$hastaTotal = (int) (q('SELECT COALESCE(MAX(n), 0) FROM bitacora WHERE n >= ? AND ts_ms < ?', [$ini['n'], $corte])->fetchColumn());
// Se deja siempre el último registro en la base (la cadena sigue desde ahí).
$ultimo = (int) (q('SELECT COALESCE(MAX(n), 0) FROM bitacora')->fetchColumn());
if ($hastaTotal >= $ultimo) $hastaTotal = $ultimo - 1;
$cuantosTotal = $hastaTotal >= $ini['n'] ? $hastaTotal - $ini['n'] + 1 : 0;
$p("Bitácora: $cuantosTotal registros por archivar" . ($cuantosTotal ? " ({$ini['n']} a $hastaTotal, en " . (int) ceil($cuantosTotal / TRAMO_MAX) . ' tramo(s))' : '') . ($ini['tramos'] ? " · ya archivados: {$ini['archivados']} en {$ini['tramos']} tramos" : ''));
$resumen[] = "bitácora $cuantosTotal";
if ($cuantosTotal && $hacer && ($dir === '' || !is_dir($dir) || !is_writable($dir))) { $p('Falta --archivos=CARPETA (con permiso de escritura) para guardar los tramos.'); exit(2); }
while ($cuantosTotal && $hacer && $ini['n'] <= $hastaTotal) {
    $hasta = min($hastaTotal, $ini['n'] + TRAMO_MAX - 1);
    $cuantos = $hasta - $ini['n'] + 1;
    $nombre = "bitacora_{$ini['n']}-$hasta" . '_' . date('Ymd-His') . '.jsonl';
    $ruta = "$dir/$nombre";
    $h = @fopen($ruta, 'x');
    if (!$h) { $p("No se pudo crear $ruta: no se archiva nada más."); exit(2); }
    db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
    $st = q('SELECT ' . implode(', ', AUDIT_FIELDS) . ', hash_anterior, hash FROM bitacora WHERE n BETWEEN ? AND ? ORDER BY n', [$ini['n'], $hasta]);
    $prev = $ini['prev']; $esp = $ini['n']; $desdeTs = null; $hastaTs = 0; $mal = null;
    while ($r = $st->fetch()) {
        if ((int) $r['n'] !== $esp) { $mal = "falta el registro $esp"; break; }
        if ($r['hash_anterior'] !== $prev || hash('sha256', $prev . audit_canon($r)) !== $r['hash']) { $mal = "el registro {$r['n']} fue modificado"; break; }
        $linea = json_encode($r, JSON_UNESCAPED_UNICODE) . "\n";
        if (fwrite($h, $linea) !== strlen($linea)) { $mal = 'no se pudo escribir el archivo (¿disco lleno?)'; break; }
        $desdeTs ??= (int) $r['ts_ms']; $hastaTs = (int) $r['ts_ms']; $prev = $r['hash']; $esp++;
    }
    $st->closeCursor();
    db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
    // Que quede de verdad en el disco antes de seguir.
    if (!$mal && (!fflush($h) || !fsync($h))) $mal = 'no se pudo asegurar el archivo en el disco';
    if (!fclose($h) && !$mal) $mal = 'no se pudo cerrar el archivo';
    if ($mal || $esp !== $hasta + 1) { @unlink($ruta); $p('No se archiva (' . ($mal ?: 'faltan registros') . '). No se borró nada.'); exit(1); }
    // Se vuelve a leer el archivo desde el disco: debe tener exactamente estos registros y terminar en el mismo hash.
    $rev = revisar_archivo($ruta);
    if (is_string($rev) || (int) $rev[0]['n'] !== $ini['n'] || (int) $rev[1]['n'] !== $hasta || $rev[2] !== $cuantos || $rev[0]['hash_anterior'] !== $ini['prev'] || $rev[1]['hash'] !== $prev) {
        $p('El archivo escrito no coincide con la base (' . (is_string($rev) ? $rev : 'otro contenido') . '). No se borró nada.'); exit(1);
    }
    $sha = hash_file('sha256', $ruta);
    if ($bucket !== '') {
        $s = subir_gcs($bucket, "tramos/$nombre", (string) file_get_contents($ruta), 'application/x-ndjson');
        if (!$s['ok']) { $p('No se pudo subir el tramo a Cloud Storage: ' . $s['error'] . '. No se borró nada.'); exit(1); }
        $p("Tramo subido a gs://$bucket/tramos/$nombre");
    }
    // El tramo y el borrado van juntos: o queda todo, o nada.
    db()->beginTransaction();
    try {
        q('INSERT INTO bitacora_tramos (desde_n, hasta_n, hash_anterior, hash_fin, filas, desde_ts, hasta_ts, archivo, archivo_sha256, creado_en_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$ini['n'], $hasta, $ini['prev'], $prev, $cuantos, $desdeTs, $hastaTs, $bucket !== '' ? "gs://$bucket/tramos/$nombre" : $nombre, $sha, now_ms()]);
        q('SET @revision_depurar = 1');
        $borradas = 0;
        do { $b = q('DELETE FROM bitacora WHERE n BETWEEN ? AND ? ORDER BY n LIMIT 10000', [$ini['n'], $hasta])->rowCount(); $borradas += $b; } while ($b > 0);
        q('SET @revision_depurar = NULL');
        if ($borradas !== $cuantos) throw new RuntimeException("se borraron $borradas de $cuantos registros");
        db()->commit();
    } catch (Throwable $e) {
        db()->rollBack(); q('SET @revision_depurar = NULL');
        $p('No se pudo guardar el tramo ni borrar (' . $e->getMessage() . '). Se deshizo; la base quedó como estaba.'); exit(1);
    }
    audit_server('Servidor: tramo de la bitácora archivado', ['detalle' => "registros {$ini['n']} a $hasta ($cuantos) · $nombre · sha256 $sha"]);
    $p("Archivado en $ruta (sha256 $sha) y borrado de la base.");
    // Ya está en el bucket (con retención): la copia local se borra para no llenar el disco del trabajo (en Cloud Run es memoria).
    if ($bucket !== '') @unlink($ruta);
    $ini = ['n' => $hasta + 1, 'prev' => $prev, 'archivados' => $ini['archivados'] + $cuantos, 'tramos' => $ini['tramos'] + 1];
}

// ---------- 2. Copias de documentos eliminados ----------
$ids = q('SELECT DISTINCT id FROM documentos_eliminados WHERE eliminado_en_ms < ?', [$corte])->fetchAll(PDO::FETCH_COLUMN);
$p('Copias de documentos eliminados: ' . count($ids));
$resumen[] = 'eliminados ' . count($ids);
if ($ids && $hacer) {
    q('DELETE FROM documentos_eliminados WHERE eliminado_en_ms < ?', [$corte]);
    foreach ($ids as $id) if (!q('SELECT 1 FROM documentos WHERE id = ?', [$id])->fetch()) q('DELETE FROM evidencias WHERE documento_id = ?', [$id]);
}

// ---------- 3. Usuarios eliminados: anonimizar ----------
$us = q("SELECT id FROM usuarios WHERE activo = 0 AND nombre <> 'Usuario eliminado' AND actualizado_en < FROM_UNIXTIME(?)", [intdiv($corte, 1000)])->fetchAll(PDO::FETCH_COLUMN);
$p('Usuarios eliminados por anonimizar: ' . count($us));
$resumen[] = 'usuarios ' . count($us);
if ($us && $hacer) foreach ($us as $id) q("UPDATE usuarios SET nombre = 'Usuario eliminado', usuario = CONCAT('eliminado-', id), sucursal = '', clave_hash = '' WHERE id = ?", [$id]);

// ---------- 4. Datos de funcionamiento vencidos ----------
$now = now_ms();
$cuenta = [
    'sesiones' => ['SELECT COUNT(*) FROM sesiones WHERE actualizado < ?', 'DELETE FROM sesiones WHERE actualizado < ?', [time() - IDLE_SECONDS * 2]],
    'topes' => ['SELECT COUNT(*) FROM limites WHERE hasta < ?', 'DELETE FROM limites WHERE hasta < ?', [$now]],
    'intentos' => ['SELECT COUNT(*) FROM intentos_login WHERE (bloqueado_hasta > 0 AND bloqueado_hasta < ?) OR (bloqueado_hasta < 0 AND -bloqueado_hasta < ?) OR bloqueado_hasta = 0', 'DELETE FROM intentos_login WHERE (bloqueado_hasta > 0 AND bloqueado_hasta < ?) OR (bloqueado_hasta < 0 AND -bloqueado_hasta < ?) OR bloqueado_hasta = 0', [$now, $now]],
];
foreach ($cuenta as $k => [$sel, $del, $par]) {
    $n = (int) q($sel, $par)->fetchColumn();
    $p("Vencidos ($k): $n");
    $resumen[] = "$k $n";
    if ($n && $hacer) q($del, $par);
}

// ---------- 5. Documentos aprobados (solo si se pide) ----------
if (isset($o['documentos'])) {
    $docs = q("SELECT id FROM documentos WHERE estado = 'aprobado' AND CAST(JSON_UNQUOTE(JSON_EXTRACT(datos, '$.verifiedAt')) AS SIGNED) < ?", [$corte])->fetchAll(PDO::FETCH_COLUMN);
    $p('Documentos aprobados hace más del plazo: ' . count($docs));
    $resumen[] = 'documentos ' . count($docs);
    if ($docs && $hacer) foreach ($docs as $id) { q('DELETE FROM evidencias WHERE documento_id = ?', [$id]); q('DELETE FROM documentos WHERE id = ?', [$id]); }
}

if ($hacer) audit_server('Servidor: depuración por plazo de conservación', ['detalle' => "plazo $dias días · " . implode(' · ', $resumen)]);
$p($hacer ? 'Listo.' : 'Nada se cambió (simulación).');
