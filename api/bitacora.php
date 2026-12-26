<?php
// Bitácora central. Todos los usuarios con sesión pueden AGREGAR eventos de su propia actividad;
// solo administrador y QF pueden VERLA. El usuario, la hora, la IP y el equipo los pone el servidor.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
$m = method();

const ACCIONES_SERVIDOR = ['acceso denegado a documento', 'acceso denegado', 'cambio de contraseña fallido', 'cambió la contraseña de otro usuario',
    'cambió los ajustes', 'cambió su contraseña', 'cierre de sesión', 'configuró la app y creó el administrador', 'creó usuario',
    'descargó guía de despacho', 'editó usuario', 'eliminó documento', 'eliminó usuario', 'error al descargar guía de despacho',
    'exportó la bitácora', 'inicio de sesión fallido', 'inicio de sesión', 'inicio de sesión bloqueado', 'intento de cambiar un documento aprobado',
    'intento de crear inventario de otra sucursal', 'intento de crear pedido sin permiso', 'intento de eliminar documento sin permiso',
    'intento de borrar foto de evidencia', 'intento de ver la bitácora', 'demasiadas solicitudes', 'cierre rechazado: copia anterior a la reapertura', 'sesión cerrada por inactividad', 'vio la bitácora'];
if ($m === 'POST') {
    $in = json_in();
    $ev = array_slice(is_array($in['eventos'] ?? null) ? $in['eventos'] : [], 0, 200);
    // Tope por persona: 10.000 eventos por hora (una tablet que estuvo sin señal todo el día los manda por partes).
    frenar('bitacora', 10000, 3600, max(1, count($ev)));
    $now = now_ms();
    $tz = new DateTimeZone('America/Santiago');
    $docs = []; $ok = 0; $rechazados = 0;
    foreach ($ev as $e) {
        if (!is_array($e) || !is_scalar($e['accion'] ?? null) || trim((string) $e['accion']) === '') continue;
        // Sin caracteres invisibles ni de control, y solo letras latinas (una "Ѕ" cirílica podría imitar a una "S").
        $accion = trim(preg_replace('/\s+/u', ' ', (string) $e['accion']));
        if (!preg_match('/^[\p{Latin}\p{N}\p{Zs}\p{P}\p{S}]+$/u', $accion) || preg_match('/[\p{Cf}\p{Cc}\p{Mn}]/u', $accion)) { $rechazados++; continue; }
        // Los hitos del servidor ("Servidor: …" y los que registra por su cuenta) no los puede escribir la tablet.
        $norm = mb_strtolower($accion);
        if (preg_match('/^[\W_]*servidor/u', $norm) || in_array($norm, ACCIONES_SERVIDOR, true)) { $rechazados++; continue; }
        // El documento citado debe existir y ser visible para quien escribe; su nombre y sucursal salen de la base.
        $docId = is_scalar($e['docId'] ?? null) ? (string) $e['docId'] : '';
        $doc = null; $suc = $u['rol'] === 'admin' ? ($e['sucursal'] ?? null) : ($u['sucursal'] ?: null);
        if ($docId !== '') {
            if (!array_key_exists($docId, $docs)) { $r = load_doc_min($docId); $docs[$docId] = $r && can_see_doc($u, $r) ? $r : false; }
            if (!$docs[$docId]) { $rechazados++; continue; }
            $doc = $docs[$docId]; $suc = $doc['sucursal'];
        }
        // La hora es siempre la del servidor. Si el evento quedó en fila sin conexión, la hora del equipo va en el detalle.
        $det = is_scalar($e['detalle'] ?? null) ? (string) $e['detalle'] : null;
        $tsEq = is_numeric($e['ts'] ?? null) ? (int) $e['ts'] : 0;
        if ($tsEq > 0 && abs($now - $tsEq) > 120000 && $tsEq > $now - 30 * 86400000 && $tsEq < $now + 86400000) {
            $det = trim(($det ?? '') . ' (hora del equipo: ' . (new DateTime('@' . intdiv($tsEq, 1000)))->setTimezone($tz)->format('d-m-Y H:i') . ')');
        }
        audit_server($accion, [
            'doc_id' => $doc ? $docId : null, 'doc' => $doc ? $doc['nombre'] : null, 'sucursal' => $suc,
            'producto' => $e['producto'] ?? null, 'sku' => $e['sku'] ?? null, 'detalle' => $det,
            'duracion_seg' => is_numeric($e['duracionSeg'] ?? null) ? $e['duracionSeg'] : null,
            'resultado' => in_array($e['resultado'] ?? 'ok', ['ok', 'denegado', 'error'], true) ? ($e['resultado'] ?? 'ok') : 'ok',
        ]);
        $ok++;
    }
    out(['ok' => true, 'guardados' => $ok, 'rechazados' => $rechazados]);
}
function load_doc_min(string $id): ?array {
    if (!preg_match('/^[A-Za-z0-9_\-]{1,40}$/', $id)) return null;
    $r = q('SELECT id, nombre, sucursal FROM documentos WHERE id = ?', [$id])->fetch();
    return $r ?: null;
}

if ($m === 'GET') {
    if (!in_array($u['rol'], ['admin', 'qf'], true)) {
        audit_server('Intento de ver la bitácora', ['resultado' => 'denegado']);
        fail('No tienes permiso para ver la bitácora.', 403);
    }
    if (!empty($_GET['verificar'])) {
        // Recalcula toda la cadena sin cargarla entera en memoria.
        db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
        $prev = '';
        $n = 0;
        $st = q('SELECT ' . implode(', ', AUDIT_FIELDS) . ', hash_anterior, hash FROM bitacora ORDER BY n ASC');
        $bad = null;
        while ($r = $st->fetch()) {
            $n++;
            if ((int) $r['n'] !== $n) { $bad = ['motivo' => 'falta un registro', 'ts' => (int) $r['ts_ms']]; break; }
            if ($r['hash_anterior'] !== $prev || hash('sha256', $prev . audit_canon($r)) !== $r['hash']) { $bad = ['motivo' => 'el registro fue modificado', 'ts' => (int) $r['ts_ms']]; break; }
            $prev = $r['hash'];
        }
        $st->closeCursor();
        db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
        out($bad ? ['ok' => true, 'integra' => false, 'total' => $n] + $bad : ['ok' => true, 'integra' => true, 'total' => $n]);
    }

    // Filtros (todos en el servidor, con índices) y paginación por número de registro.
    $where = [];
    $p = [];
    if ($u['rol'] === 'qf') {
        // La QF ve solo lo de su sucursal: sus documentos, las personas de su sucursal y lo propio.
        $ids = [$u['id']];
        foreach (q('SELECT id, sucursal FROM usuarios')->fetchAll() as $x) if (same_branch($u['sucursal'], (string) $x['sucursal'])) $ids[] = $x['id'];
        $docs = [];
        foreach (q('SELECT id, sucursal FROM documentos')->fetchAll() as $x) if (same_branch($u['sucursal'], (string) $x['sucursal'])) $docs[] = $x['id'];
        $c = ['usuario_id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')'];
        array_push($p, ...$ids);
        if ($docs) { $c[] = 'doc_id IN (' . implode(',', array_fill(0, count($docs), '?')) . ')'; array_push($p, ...$docs); }
        $where[] = '(' . implode(' OR ', $c) . ')';
    }
    if (!empty($_GET['doc'])) { $where[] = 'doc_id = ?'; $p[] = (string) $_GET['doc']; }
    if (!empty($_GET['usuario_id'])) { $where[] = 'usuario_id = ?'; $p[] = (string) $_GET['usuario_id']; }
    if (!empty($_GET['usuario'])) { $where[] = 'usuario = ?'; $p[] = (string) $_GET['usuario']; }
    if (!empty($_GET['accion'])) { $where[] = 'accion = ?'; $p[] = (string) $_GET['accion']; }
    // Fechas en hora de Santiago (aaaa-mm-dd) convertidas a rango de milisegundos.
    $tz = new DateTimeZone('America/Santiago');
    if (!empty($_GET['desde']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $_GET['desde'])) { $where[] = 'ts_ms >= ?'; $p[] = (new DateTime($_GET['desde'] . ' 00:00:00', $tz))->getTimestamp() * 1000; }
    if (!empty($_GET['hasta']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $_GET['hasta'])) { $where[] = 'ts_ms < ?'; $p[] = ((new DateTime($_GET['hasta'] . ' 00:00:00', $tz))->getTimestamp() + 86400) * 1000; }
    if (isset($_GET['texto']) && trim((string) $_GET['texto']) !== '') {
        $t = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], mb_substr(trim((string) $_GET['texto']), 0, 80)) . '%';
        $where[] = '(producto LIKE ? OR sku LIKE ? OR detalle LIKE ? OR doc LIKE ? OR nombre LIKE ?)';
        array_push($p, $t, $t, $t, $t, $t);
    }
    $W = $where ? ' WHERE ' . implode(' AND ', $where) : '';

    // Opciones para los filtros (usuarios, acciones y documentos que existen).
    if (!empty($_GET['opciones'])) {
        // Se leen de las tablas pequeñas (usuarios y documentos), no de toda la bitácora.
        $docs = q('SELECT id AS doc_id, nombre AS doc, sucursal FROM documentos ORDER BY creado_en DESC LIMIT 300')->fetchAll();
        $usuarios = q('SELECT usuario, nombre, sucursal FROM usuarios ORDER BY nombre')->fetchAll();
        if ($u['rol'] === 'qf') {
            $docs = array_values(array_filter($docs, fn($d) => can_see_doc($u, $d)));
            $usuarios = array_values(array_filter($usuarios, fn($x) => $x['usuario'] === $u['usuario'] || same_branch($u['sucursal'], (string) $x['sucursal'])));
        }
        out(['ok' => true,
            'usuarios' => array_map(fn($x) => ['usuario' => $x['usuario'], 'nombre' => $x['nombre']], $usuarios),
            'acciones' => array_column(q('SELECT DISTINCT accion FROM bitacora ORDER BY accion')->fetchAll(), 'accion'),
            'documentos' => array_map(fn($d) => ['doc_id' => $d['doc_id'], 'doc' => $d['doc']], $docs),
        ]);
    }

    $limit = max(1, min(50000, (int) ($_GET['limite'] ?? 200)));
    $pp = $p;
    $sql = 'SELECT n, ts_ms, usuario_id, usuario, nombre, rol, accion, doc_id, doc, sucursal, producto, sku, detalle, duracion_seg, resultado, equipo, ip, hash FROM bitacora' . $W;
    if (!empty($_GET['antes_de'])) { $sql .= ($W ? ' AND' : ' WHERE') . ' n < ?'; $pp[] = (int) $_GET['antes_de']; }
    $rows = q($sql . " ORDER BY n DESC LIMIT $limit", $pp)->fetchAll();
    $stats = null;
    if (empty($_GET['antes_de'])) {
        // Indicadores del filtro completo (no solo de la página).
        // Sin fecha ni documento, los indicadores son de hoy (hora de Santiago): sobre todo el historial tardarían segundos
        // con millones de registros. Con una fecha elegida o un documento, son de ese filtro.
        $Ws = $W; $ps = $p; $periodo = null;
        if (empty($_GET['desde']) && empty($_GET['hasta']) && empty($_GET['doc'])) {
            // La bitácora solo crece: el primer n de hoy marca el inicio. Filtrar por n usa los índices (usuario, n), (doc_id, n).
            $hoy = (new DateTime('today', new DateTimeZone('America/Santiago')))->getTimestamp() * 1000;
            $nHoy = q('SELECT MIN(n) m FROM bitacora WHERE ts_ms >= ?', [$hoy])->fetch()['m'];
            $Ws .= ($W ? ' AND' : ' WHERE') . ' ts_ms >= ? AND n >= ?';
            $ps[] = $hoy; $ps[] = $nHoy === null ? PHP_INT_MAX : (int) $nHoy;
            $periodo = 'hoy';
        }
        $stats = q("SELECT COUNT(*) AS registros, COUNT(DISTINCT usuario) AS usuarios,
            SUM(accion IN ('Revisó producto','Modificó revisión de producto')) AS revisiones,
            AVG(CASE WHEN accion IN ('Revisó producto','Modificó revisión de producto') THEN duracion_seg END) AS seg_revision,
            SUM(resultado = 'denegado') AS denegados FROM bitacora$Ws", $ps)->fetch();
        // Total: la bitácora solo crece y n es correlativo, así que el último n es el total (sin recorrer la tabla).
        $stats['total'] = (int) (q('SELECT MAX(n) c FROM bitacora')->fetch()['c'] ?? 0);
        $stats['periodo'] = $periodo;
        if (empty($_GET['exportar'])) audit_server('Vio la bitácora', ['doc_id' => $_GET['doc'] ?? null, 'detalle' => $W ? 'con filtros' : null]);
    }
    if (!empty($_GET['exportar'])) audit_server('Exportó la bitácora', ['detalle' => count($rows) . ' registros' . ($W ? ' · con filtros' : '')]);
    out(['ok' => true, 'registros' => $rows, 'stats' => $stats]);
}
fail('Método no permitido.', 405);
