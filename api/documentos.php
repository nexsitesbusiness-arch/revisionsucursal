<?php
// Pedidos e inventarios. Los permisos se validan aquí, no solo en la app:
// - Auxiliar: solo lee la lista de productos (sin cantidades del sistema) y guarda su conteo.
// - QF: crea inventarios de su sucursal y los elimina mientras nadie haya contado; además revisa, hace revisiones
//   aleatorias, aprueba y reabre (si no está aprobado).
// - Administrador: todo, incluido crear y eliminar.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
$m = method();

// Campos que cada rol puede cambiar en un documento.
const CAMPOS_CONTEO = ['counts', 'extras', 'evid', 'log', 'startedAt', 'venc', 'tramos'];
const CAMPOS_QF = ['review', 'recount', 'recountBy', 'samples', 'revisionIni', 'obsCierre'];

function load_doc(string $id): ?array {
    $r = q('SELECT id, tipo, sucursal, version, datos FROM documentos WHERE id = ?', [$id])->fetch();
    return $r ?: null;
}
function save_doc(array $d, array $u, int $version): int {
    $estado = doc_estado($d);
    unset($d['_version']);
    $res = doc_resumen($d);
    $d = doc_fix_maps($d);
    $st = q('UPDATE documentos SET nombre = ?, sucursal = ?, estado = ?, datos = ?, resumen = ?, version = version + 1, actualizado_por = ? WHERE id = ? AND version = ?',
        [mb_substr((string) ($d['nombre'] ?? ''), 0, 200), mb_substr((string) ($d['sucursal'] ?? ''), 0, 120), $estado, json_guardar($d), json_guardar($res), $u['id'], $d['id'], $version]);
    if ($st->rowCount() !== 1) return 0;
    return $version + 1;
}
// Un documento nuevo nace abierto y sin conteo, revisiones ni aprobación: solo se aceptan sus datos de carga.
// Así nadie (ni siquiera con la API directa) puede crear un documento ya contado o aprobado.
const ITEM_FIELDS = ['id', 'sku', 'codigo', 'producto', 'categoria', 'cantidad', 'lote', 'precio', 'vencimiento', 'unidad', 'fueraCatalogo'];
// Productos del documento: solo los campos conocidos, con su forma (al crear y cuando el administrador los corrige).
function limpiar_items($lista): array {
    $items = []; $vistos = [];
    foreach (is_array($lista) ? $lista : [] as $it) {
        if (!is_array($it)) continue;
        $x = [];
        foreach (ITEM_FIELDS as $k) if (array_key_exists($k, $it)) $x[$k] = $it[$k];
        $x['id'] = substr(preg_replace('/[^A-Za-z0-9_\-]/', '', (string) ($x['id'] ?? '')), 0, 40) ?: rand_id(6);
        // Un id repetido haría que dos productos compartan el mismo conteo: el repetido recibe otro, siempre el mismo
        // para la misma lista (id-2, id-3…), así comparar dos limpiezas de la misma lista da igual.
        if (isset($vistos[$x['id']])) { $base = substr($x['id'], 0, 34); $k = 2; while (isset($vistos["$base-$k"])) $k++; $x['id'] = "$base-$k"; }
        $vistos[$x['id']] = true;
        $x['cantidad'] = is_numeric($x['cantidad'] ?? null) ? 0 + $x['cantidad'] : 0;
        // El costo no puede ser negativo (entraría al ABC con valor al revés).
        $x['precio'] = is_numeric($x['precio'] ?? null) ? max(0, 0 + $x['precio']) : 0;
        foreach (['sku', 'codigo', 'producto', 'categoria', 'lote', 'vencimiento', 'unidad'] as $k) if (isset($x[$k])) $x[$k] = mb_substr((string) $x[$k], 0, 255);
        if (isset($x['fueraCatalogo'])) $x['fueraCatalogo'] = (bool) $x['fueraCatalogo'];
        $items[] = $x;
    }
    return $items;
}
function new_doc(array $d, array $u): array {
    $items = limpiar_items($d['items'] ?? []);
    return [
        'id' => (string) ($d['id'] ?? ''), 'tipo' => (string) ($d['tipo'] ?? ''),
        'nombre' => mb_substr(trim((string) ($d['nombre'] ?? '')), 0, 200), 'sucursal' => mb_substr(trim((string) ($d['sucursal'] ?? '')), 0, 120),
        'fechaSistema' => mb_substr((string) ($d['fechaSistema'] ?? ''), 0, 40), 'origen' => mb_substr((string) ($d['origen'] ?? 'central'), 0, 20),
        // Folio de la guía de despacho de la que salió el pedido (para no cargarla dos veces).
        'guia' => preg_match('/^\d{1,20}$/', (string) ($d['guia'] ?? '')) ? (string) $d['guia'] : null,
        'creado' => now_ms(), 'creadoPor' => $u['nombre'], 'items' => $items,
        'counts' => [], 'extras' => [], 'evid' => [], 'log' => [], 'finishedAt' => null, 'reopened' => 0,
    ];
}
// Lo que manda la tablet se guarda solo con la forma esperada: ids simples, números, fechas y textos con largo
// máximo. Así nadie (ni con la API directa) puede guardar HTML o datos raros que después se muestren a la QF.
const ID_RE = '/^[A-Za-z0-9_\-]{1,40}$/';
function es_id($v): bool { return (is_string($v) || is_int($v)) && preg_match(ID_RE, (string) $v) === 1; }
function n_ok($v, float $max = 1e7): float { return is_numeric($v) ? round(max(0, min($max, (float) $v)), 3) : 0; }
function t_ok($v, int $n): string { return is_scalar($v) ? mb_substr(trim((string) $v), 0, $n) : ''; }
function ms_ok($v): ?int { return is_numeric($v) && $v > 0 && $v < 1e14 ? (int) $v : null; }
function extra_ok($x): ?array {
    if (!is_array($x) || !es_id($x['id'] ?? null)) return null;
    return ['id' => (string) $x['id'], 'codigo' => t_ok($x['codigo'] ?? '', 64), 'sku' => t_ok($x['sku'] ?? '', 64), 'producto' => t_ok($x['producto'] ?? '', 255),
        'lote' => t_ok($x['lote'] ?? '', 64), 'motivo' => t_ok($x['motivo'] ?? '', 120), 'cantidad' => n_ok($x['cantidad'] ?? 0)];
}
function limpiar_campos(array $cli, array $srv, string $rol = ''): array {
    $mapa = fn($v) => is_array($v) ? $v : [];
    if (array_key_exists('counts', $cli)) {
        // Solo conteos de productos que existen en el documento (antes se aceptaban miles de claves inventadas).
        // Se aceptan también las claves que el servidor ya tenía (p. ej. de un producto que el admin quitó), para que
        // la copia de la tablet no difiera de la del servidor solo por eso. Los productos nuevos solo los trae el admin.
        $hay = [];
        foreach (array_merge($mapa($srv['items'] ?? []), $rol === 'admin' ? $mapa($cli['items'] ?? []) : []) as $it) if (is_array($it) && isset($it['id'])) $hay[(string) $it['id']] = true;
        foreach ($mapa($srv['counts'] ?? []) as $id => $n) $hay[(string) $id] = true;
        $o = []; foreach ($mapa($cli['counts']) as $id => $n) if (es_id($id) && isset($hay[(string) $id]) && is_numeric($n)) $o[(string) $id] = n_ok($n); $cli['counts'] = $o;
    }
    if (array_key_exists('extras', $cli)) $cli['extras'] = array_values(array_filter(array_map('extra_ok', array_slice($mapa($cli['extras']), 0, 5000))));
    if (array_key_exists('evid', $cli)) {
        $o = [];
        foreach ($mapa($cli['evid']) as $id => $e) {
            if (!es_id($id) || !is_array($e)) continue;
            $f = array_values(array_filter(is_array($e['fotos'] ?? null) ? $e['fotos'] : [], fn($x) => is_string($x) && preg_match('/^[A-Za-z0-9_\-]{1,64}$/', $x)));
            $o[(string) $id] = ['motivo' => t_ok($e['motivo'] ?? '', 120), 'nota' => t_ok($e['nota'] ?? '', 1000), 'fotos' => array_slice($f, 0, 50)];
        }
        $cli['evid'] = $o;
    }
    if (array_key_exists('log', $cli)) {
        $o = [];
        foreach (array_slice($mapa($cli['log']), -3000) as $l) {
            if (!is_array($l) || !in_array($l['t'] ?? '', ['i', 'e'], true) || !es_id($l['id'] ?? null)) continue;
            $x = ['t' => $l['t'], 'id' => (string) $l['id'], 'prev' => n_ok($l['prev'] ?? 0)];
            if (isset($l['copia']) && ($c = extra_ok($l['copia']))) $x['copia'] = $c;
            $o[] = $x;
        }
        $cli['log'] = $o;
    }
    if (array_key_exists('startedAt', $cli)) $cli['startedAt'] = ms_ok($cli['startedAt']);
    if (array_key_exists('venc', $cli)) { $o = []; foreach ($mapa($cli['venc']) as $id => $f) if (es_id($id) && is_string($f) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $f)) $o[(string) $id] = $f; $cli['venc'] = $o; }
    if (array_key_exists('tramos', $cli)) {
        $o = [];
        foreach (array_slice($mapa($cli['tramos']), 0, 5000) as $t) {
            if (!is_array($t) || !ms_ok($t['ini'] ?? null)) continue;
            $x = ['ini' => ms_ok($t['ini']), 'fin' => ms_ok($t['fin'] ?? null) ?? ms_ok($t['ini']), 'n' => (int) n_ok($t['n'] ?? 0), 'por' => t_ok($t['por'] ?? '', 120)];
            if (isset($t['pausaMin']) && is_numeric($t['pausaMin'])) $x['pausaMin'] = max(1, min(30, (int) $t['pausaMin']));
            if (ms_ok($t['iniT'] ?? null) !== null) $x['iniT'] = ms_ok($t['iniT']);
            $o[] = $x;
        }
        $cli['tramos'] = $o;
    }
    // Revisión de la QF: decisión válida; la observación se exige al aprobar (pending_reviews).
    if (array_key_exists('review', $cli)) {
        $o = [];
        foreach ($mapa($cli['review']) as $id => $r) {
            if (!es_id($id) || !is_array($r) || !in_array($r['decision'] ?? '', ['correcta', 'corregida'], true)) continue;
            $o[(string) $id] = ['decision' => $r['decision'], 'cantidad' => $r['decision'] === 'corregida' ? n_ok($r['cantidad'] ?? 0) : null, 'obs' => t_ok($r['obs'] ?? '', 1000),
                'por' => t_ok($r['por'] ?? '', 120), 'porId' => is_numeric($r['porId'] ?? null) ? (int) $r['porId'] : null, 'ts' => ms_ok($r['ts'] ?? null), 'seg' => (int) n_ok($r['seg'] ?? 0, 1e6), 'origen' => t_ok($r['origen'] ?? '', 40)];
        }
        $cli['review'] = $o;
    }
    // Reconteos antiguos: solo se pueden quitar, no agregar (un reconteo nuevo se hace con la revisión).
    if (array_key_exists('recount', $cli)) { $old = $mapa($srv['recount'] ?? []); $o = []; foreach ($mapa($cli['recount']) as $id => $v) if (array_key_exists($id, $old)) $o[$id] = $old[$id]; $cli['recount'] = $o; }
    if (array_key_exists('recountBy', $cli)) $cli['recountBy'] = $cli['recountBy'] === null ? null : t_ok($cli['recountBy'], 120);
    // Revisión aleatoria: solo se agregan muestras (no se pueden borrar ni cambiar las ya hechas) y con productos del documento.
    if (array_key_exists('samples', $cli)) {
        $ya = array_values($mapa($srv['samples'] ?? []));
        $hay = array_flip(array_map(fn($x) => (string) ($x['id'] ?? ''), $ya));
        $items = array_flip(array_map(fn($x) => (string) ($x['id'] ?? ''), array_merge($mapa($srv['items'] ?? []), $mapa($srv['extras'] ?? []))));
        foreach ($mapa($cli['samples']) as $sm) {
            if (!is_array($sm) || !es_id($sm['id'] ?? null) || isset($hay[(string) $sm['id']])) continue;
            $ids = array_values(array_filter(is_array($sm['ids'] ?? null) ? $sm['ids'] : [], fn($x) => es_id($x) && isset($items[(string) $x])));
            if (!$ids || count($ya) >= 200) continue;
            $ya[] = ['id' => (string) $sm['id'], 'ts' => ms_ok($sm['ts'] ?? null), 'por' => t_ok($sm['por'] ?? '', 120), 'porId' => is_numeric($sm['porId'] ?? null) ? (int) $sm['porId'] : null,
                'estrato' => t_ok($sm['estrato'] ?? '', 40), 'ids' => array_slice($ids, 0, 500)];
            $hay[(string) $sm['id']] = true;
        }
        $cli['samples'] = $ya;
    }
    if (array_key_exists('revisionIni', $cli)) $cli['revisionIni'] = ms_ok($cli['revisionIni']);
    return $cli;
}
// Tramos del conteo: cada uno es de quien lo registró. El servidor pone el nombre y el id de la sesión, no acepta
// tramos ajenos cambiados ni borrados, y limita las horas a lo posible (desde un día antes de crear el documento
// hasta un día después de ahora). La clave de cada tramo es la hora de inicio que mandó la tablet: si hubo que
// ajustarla, la original queda en iniT. Así, una tablet con el reloj mal no duplica sus tramos en cada guardado.
function tramos_servidor(array $srvT, array $cliT, array $u, int $creado): array {
    $now = now_ms();
    $hora = fn($v) => max($creado - 86400000, min($now + 86400000, (int) $v));
    $clave = fn(array $t) => (int) ($t['iniT'] ?? $t['ini']);
    $porIni = [];
    foreach ($srvT as $t) if (is_array($t) && isset($t['ini'])) $porIni[$clave($t)] = $t;
    foreach ($cliT as $t) {
        $k = $clave($t);
        $ya = $porIni[$k] ?? null;
        $mio = !$ya || (string) ($ya['porId'] ?? '') === (string) $u['id'] || (!isset($ya['porId']) && ($ya['por'] ?? '') === $u['nombre']);
        if (!$mio) continue;                                    // tramo de otra persona: queda como estaba
        $ini = $hora($k);
        $x = ['ini' => $ini, 'fin' => max($ini, $hora($t['fin'] ?? $k)), 'n' => (int) ($t['n'] ?? 0), 'por' => $u['nombre'], 'porId' => (string) $u['id']];
        if (isset($t['pausaMin'])) $x['pausaMin'] = $t['pausaMin'];
        if (!empty($t['cont'])) $x['cont'] = true;                // conteo sin conexión: horas del reloj de la tablet
        if ($ini !== $k) $x['iniT'] = $k;
        $porIni[$k] = $x;
    }
    $r = array_values($porIni);
    usort($r, fn($a, $b) => $a['ini'] <=> $b['ini']);
    return array_slice($r, -5000);
}
// Fotos de evidencia: la tablet manda la lista completa. Una foto que ya no viene solo se quita si esa persona
// podría borrarla (misma regla que api/evidencia.php); si no, vuelve a su producto. Así no desaparece del reporte.
function evid_servidor(array $srvE, array $cliE, array $u, string $estado, string $docId): array {
    $quitadas = [];
    foreach ($srvE as $pid => $e) foreach ((is_array($e['fotos'] ?? null) ? $e['fotos'] : []) as $f) {
        $sigue = in_array($f, (array) ($cliE[$pid]['fotos'] ?? []), true);
        if (!$sigue) $quitadas[(string) $f] = (string) $pid;
    }
    if (!$quitadas) return $cliE;
    $ph = implode(',', array_fill(0, count($quitadas), '?'));
    $filas = q("SELECT id, creado_por, creado_en > NOW() - INTERVAL 1 HOUR AS reciente FROM evidencias WHERE documento_id = ? AND id IN ($ph)",
        array_merge([$docId], array_map('strval', array_keys($quitadas))))->fetchAll();
    foreach ($filas as $ev) {
        if (puede_borrar_foto($u, $estado, $ev)) continue;
        $pid = $quitadas[(string) $ev['id']];
        if (!isset($cliE[$pid])) $cliE[$pid] = ['motivo' => $srvE[$pid]['motivo'] ?? '', 'nota' => $srvE[$pid]['nota'] ?? '', 'fotos' => []];
        $cliE[$pid]['fotos'][] = (string) $ev['id'];
    }
    return $cliE;
}
// Nombre y código de un producto del documento (para la bitácora).
function nombre_producto(array $d, string $id): array {
    foreach (array_merge(is_array($d['items'] ?? null) ? $d['items'] : [], is_array($d['extras'] ?? null) ? $d['extras'] : []) as $it)
        if (is_array($it) && (string) ($it['id'] ?? '') === $id) return [(string) ($it['producto'] ?? $id), (string) (($it['sku'] ?? '') ?: ($it['codigo'] ?? ''))];
    return [$id, ''];
}
function clean_doc(array $d): array {
    // Quita datos auxiliares que la app calcula y no deben guardarse.
    foreach ($d['items'] ?? [] as $k => $it) unset($d['items'][$k]['_hay']);
    unset($d['_version']);
    return $d;
}

if ($m === 'GET') {
    if (!empty($_GET['id'])) {
        $r = load_doc((string) $_GET['id']);
        if (!$r) fail('Documento no encontrado.', 404);
        $d = doc_row_to_obj($r);
        if (!can_see_doc($u, $d)) { audit_server('Acceso denegado a documento', ['resultado' => 'denegado', 'doc_id' => $r['id']]); fail('Documento no encontrado.', 404); }
        out(['ok' => true, 'documento' => doc_for_user($d, $u)]);
    }
    // Lista liviana: solo el resumen de cada documento (el detalle se pide al abrirlo).
    // El filtro por sucursal va en la consulta (antes del límite): así otras sucursales no "empujan" fuera los documentos propios.
    // La consulta trae un superconjunto y same_branch() decide; same_branch compara el código (CL0007) si el usuario lo tiene,
    // y si no, el texto completo.
    $w = ''; $p = [];
    if ($u['rol'] !== 'admin') {
        $suc = preg_replace('/\s+/u', ' ', mb_strtolower(trim((string) $u['sucursal'])));
        if ($suc === '') out(['ok' => true, 'documentos' => []]);
        if (preg_match('/\b[a-z]{2}\d{3,}\b/u', $suc, $mc)) { $w = ' WHERE sucursal LIKE ?'; $p[] = '%' . $mc[0] . '%'; }
        else { $w = " WHERE LOWER(TRIM(REGEXP_REPLACE(sucursal, '[[:space:]]+', ' '))) = ?"; $p[] = $suc; }
    }
    $list = [];
    for ($desde = 0; count($list) < 500 && $desde < 20000; $desde += 1000) {
        $rows = q("SELECT id, sucursal, version, resumen FROM documentos$w ORDER BY creado_en DESC, id LIMIT 1000 OFFSET $desde", $p)->fetchAll();
        foreach ($rows as $r) {
            if (!can_see_doc($u, ['sucursal' => $r['sucursal']])) continue;
            $res = $r['resumen'] ? (json_decode($r['resumen'], true) ?: []) : doc_resumen(doc_row_to_obj(load_doc($r['id'])));
            $list[] = ['id' => $r['id'], '_version' => (int) $r['version'], '_resumen' => true] + resumen_for_user($res, $u);
            if (count($list) >= 500) break;
        }
        if (count($rows) < 1000) break;
    }
    out(['ok' => true, 'documentos' => $list]);
}

frenar('documentos', 600, 60);
$in = json_in(16 * 1024 * 1024);

if ($m === 'POST') {
    // Pedidos: solo el administrador. Inventarios: también la QF (sube el reporte de existencias de SPOS).
    require_role(['admin', 'qf']);
    $d = new_doc(is_array($in['documento'] ?? null) ? $in['documento'] : [], $u);
    if ($u['rol'] === 'qf') {
        if (($d['tipo'] ?? '') !== 'inventario') { audit_server('Intento de crear pedido sin permiso', ['resultado' => 'denegado']); fail('Solo el administrador puede cargar pedidos.', 403); }
        if (($d['sucursal'] ?? '') === '') $d['sucursal'] = $u['sucursal'];
        if (!can_see_doc($u, $d)) { audit_server('Intento de crear inventario de otra sucursal', ['resultado' => 'denegado', 'sucursal' => $d['sucursal']]); fail('Este reporte es de otra sucursal.', 403); }
    }
    if (empty($d['id']) || !preg_match('/^[A-Za-z0-9_\-]{6,40}$/', (string) $d['id'])) fail('Documento no válido.');
    if (!in_array($d['tipo'] ?? '', ['pedido', 'inventario'], true) || !is_array($d['items'] ?? null) || !$d['items']) fail('El documento no tiene productos.');
    if (count($d['items']) > 20000) fail('El documento tiene demasiados productos.');
    if ($d['sucursal'] === '') fail('Indica la sucursal del documento: sin ella, nadie en la sucursal lo vería.');
    if ($ya = load_doc($d['id'])) {
        // Si el que ya existe no es visible para quien crea (otra sucursal), el nuevo recibe otro id en vez de un 409 con
        // "ya existe". Quien compare el id devuelto aún podría deducirlo; los ids de la app son aleatorios, así que no se
        // pueden adivinar ni recorrer.
        if (can_see_doc($u, doc_row_to_obj($ya))) fail('El documento ya existe.', 409);
        do { $d['id'] = rand_id(8); } while (load_doc($d['id']));
    }
    $res = doc_resumen($d);
    $d = doc_fix_maps($d);
    q('INSERT INTO documentos (id, tipo, nombre, sucursal, estado, datos, resumen, creado_por, actualizado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [$d['id'], $d['tipo'], mb_substr((string) ($d['nombre'] ?? ''), 0, 200), mb_substr((string) ($d['sucursal'] ?? ''), 0, 120), doc_estado($d), json_guardar($d), json_guardar($res), $u['id'], $u['id']]);
    // Los hitos del documento los registra el servidor (la app no puede omitirlos ni inventarlos).
    audit_server('Servidor: documento creado', ['doc_id' => $d['id'], 'doc' => $d['nombre'] ?? null, 'sucursal' => $d['sucursal'] ?? null,
        'detalle' => ($d['tipo'] === 'inventario' ? 'inventario' : 'pedido') . ' · ' . count($d['items']) . ' productos' . (!empty($d['guia']) ? ' · guía ' . $d['guia'] : '')]);
    out(['ok' => true, 'documento' => doc_fix_maps(doc_row_to_obj(load_doc($d['id'])))]);
}

$id = (string) ($_GET['id'] ?? '');
$r = load_doc($id);
if (!$r) fail('Documento no encontrado.', 404);
$srv = doc_row_to_obj($r);
if (!can_see_doc($u, $srv)) { audit_server('Acceso denegado a documento', ['resultado' => 'denegado', 'doc_id' => $id]); fail('Documento no encontrado.', 404); }

if ($m === 'DELETE') {
    // La QF puede eliminar un inventario mal cargado mientras nadie ha contado.
    $sinConteo = ($srv['tipo'] ?? '') === 'inventario' && empty($srv['finishedAt']) && empty((array) ($srv['counts'] ?? [])) && empty($srv['extras'] ?? []);
    if (!($u['rol'] === 'admin' || ($u['rol'] === 'qf' && $sinConteo))) { audit_server('Intento de eliminar documento sin permiso', ['resultado' => 'denegado', 'doc_id' => $id]); fail('No puedes eliminar este documento.', 403); }
    // Antes de borrar, el documento completo queda en documentos_eliminados (no se puede borrar de ahí con el usuario
    // de la app). Las fotos se conservan en evidencias, así se puede recuperar todo (ver DEPLOY.md).
    $pdo = db();
    $pdo->beginTransaction();
    q('INSERT INTO documentos_eliminados (id, tipo, nombre, sucursal, estado, datos, eliminado_por, eliminado_en_ms) SELECT id, tipo, nombre, sucursal, estado, datos, ?, ? FROM documentos WHERE id = ?', [$u['id'], now_ms(), $id]);
    q('DELETE FROM documentos WHERE id = ?', [$id]);
    $pdo->commit();
    audit_server('Eliminó documento', ['doc_id' => $id, 'doc' => $srv['nombre'] ?? null, 'sucursal' => $srv['sucursal'] ?? null,
        'detalle' => ($srv['tipo'] ?? 'documento') . ' · ' . count($srv['items'] ?? []) . ' productos · copia guardada en documentos_eliminados']);
    out(['ok' => true]);
}

if ($m === 'PUT') {
    $cli = clean_doc(is_array($in['documento'] ?? null) ? $in['documento'] : []);
    $cli = limpiar_campos($cli, $srv, (string) $u['rol']);
    $version = (int) ($in['version'] ?? 0);
    if ($version !== (int) $r['version']) out(['ok' => false, 'error' => 'Otro equipo modificó este documento.', 'conflicto' => true, 'documento' => doc_for_user($srv, $u)], 409);
    $new = $srv;
    $rol = $u['rol'];
    $abierto = empty($srv['finishedAt']);
    $aprobado = !empty($srv['verifiedAt']);
    $staff = in_array($rol, ['admin', 'qf'], true);
    $reabrir = false;
    // $new parte del documento del servidor: solo se copian los campos que cada rol puede cambiar.
    // Fechas de fin y aprobación, quién contó/aprobó y la creación los decide el servidor.

    $editado = []; $revisados = []; $muestras = [];
    if ($rol === 'admin') {
        // El administrador puede corregir los datos del documento (nombre, sucursal, productos) mientras no esté aprobado.
        // Aprobado = solo lectura: para corregirlo hay que reabrirlo (queda en la bitácora y la QF revisa de nuevo).
        $propuesto = [];
        if (array_key_exists('nombre', $cli)) $propuesto['nombre'] = mb_substr(trim((string) $cli['nombre']), 0, 200);
        if (array_key_exists('sucursal', $cli)) $propuesto['sucursal'] = mb_substr(trim((string) $cli['sucursal']), 0, 120);
        if (array_key_exists('fechaSistema', $cli)) $propuesto['fechaSistema'] = mb_substr((string) $cli['fechaSistema'], 0, 40);
        if (array_key_exists('items', $cli)) $propuesto['items'] = limpiar_items($cli['items']);
        if (isset($propuesto['sucursal']) && $propuesto['sucursal'] === '') fail('Indica la sucursal del documento.');
        if (isset($propuesto['items']) && !$propuesto['items']) fail('El documento no tiene productos.');
        if (isset($propuesto['items']) && count($propuesto['items']) > 20000) fail('El documento tiene demasiados productos.');
        foreach ($propuesto as $k => $v) {
            $antes = $k === 'items' ? limpiar_items($srv['items'] ?? []) : (string) ($srv[$k] ?? '');
            // Comparación exacta (con == PHP trataría "0780…" igual que "780…" o "1e3" igual que "1000").
            if (json_encode($v) === json_encode($antes)) continue;
            $editado[] = $k;
            $new[$k] = $v;
        }
        if ($editado && $aprobado) {
            audit_server('Intento de cambiar un documento aprobado', ['resultado' => 'denegado', 'doc_id' => $id, 'detalle' => implode(', ', $editado)]);
            fail('El documento está aprobado. Para corregirlo, primero reábrelo.', 409);
        }
    }
    // Conteo: solo mientras el documento está abierto.
    if ($abierto) {
        foreach (CAMPOS_CONTEO as $k) if (array_key_exists($k, $cli)) $new[$k] = $cli[$k];
        if (array_key_exists('evid', $cli)) $new['evid'] = evid_servidor((array) ($srv['evid'] ?? []), $cli['evid'], $u, 'abierto', $id);
        if (array_key_exists('tramos', $cli)) $new['tramos'] = tramos_servidor(is_array($srv['tramos'] ?? null) ? $srv['tramos'] : [], $cli['tramos'], $u, (int) ($srv['creado'] ?? 0));
        // El auxiliar no recibe los vencimientos ya leídos: se suman a los del servidor, no los reemplazan.
        if ($rol === 'auxiliar' && array_key_exists('venc', $cli)) $new['venc'] = array_replace((array) ($srv['venc'] ?? []), (array) $cli['venc']);
    } elseif (array_key_exists('counts', $cli) && $cli['counts'] != $srv['counts'] && $rol !== 'admin') {
        fail('El conteo ya fue finalizado y no se puede cambiar.', 403);
    }
    // Fin del conteo: la hora la pone el servidor; "contó" es quien registró el conteo (último tramo), no quien lo cerró.
    // Una tablet con una copia de antes de la reapertura no puede volver a cerrar el conteo (debe ver la reapertura primero).
    $cierreViejo = (int) ($cli['reopened'] ?? 0) < (int) ($srv['reopened'] ?? 0);
    $cierreRechazado = $abierto && !empty($cli['finishedAt']) && $cierreViejo;
    if ($cierreRechazado) {
        audit_server('Cierre rechazado: copia anterior a la reapertura', ['resultado' => 'denegado', 'doc_id' => $id, 'doc' => $srv['nombre'] ?? null, 'sucursal' => $srv['sucursal'] ?? null]);
    }
    if ($abierto && !empty($cli['finishedAt']) && !$cierreViejo) {
        $new['finishedAt'] = now_ms();
        $new['cerradoPor'] = $u['nombre'];
    }
    if ($staff) {
        // Evidencias: también en la revisión, pero no después de aprobar.
        if (!$abierto && !$aprobado && array_key_exists('evid', $cli)) $new['evid'] = evid_servidor((array) ($srv['evid'] ?? []), $cli['evid'], $u, 'finalizado', $id);
        if (!$aprobado && !$abierto) {
            foreach (CAMPOS_QF as $k) if (array_key_exists($k, $cli)) $new[$k] = $cli[$k];
            // Quién revisó y cuándo lo pone el servidor; una revisión que no cambió conserva su autor y su hora.
            if (array_key_exists('review', $cli)) {
                $antes = is_array($srv['review'] ?? null) ? $srv['review'] : [];
                foreach ($new['review'] as $rid => $rv) {
                    $old = $antes[$rid] ?? null;
                    $igual = is_array($old) && ($old['decision'] ?? null) === $rv['decision'] && (string) ($old['obs'] ?? '') === $rv['obs']
                        && (float) ($old['cantidad'] ?? -1) === (float) ($rv['cantidad'] ?? -1);
                    if ($igual) { $new['review'][$rid] = $old; continue; }
                    $new['review'][$rid] = array_merge($rv, ['por' => $u['nombre'], 'porId' => (string) $u['id'], 'ts' => now_ms(), 'seg' => min(86400, (int) $rv['seg'])]);
                    $revisados[] = (string) $rid;
                }
            }
            if (array_key_exists('samples', $cli)) {
                $ya = array_flip(array_map(fn($x) => (string) ($x['id'] ?? ''), is_array($srv['samples'] ?? null) ? $srv['samples'] : []));
                foreach ($new['samples'] as $i => $sm) if (!isset($ya[(string) $sm['id']])) {
                    $new['samples'][$i] = array_merge($sm, ['por' => $u['nombre'], 'porId' => (string) $u['id'], 'ts' => now_ms()]);
                    $muestras[] = $new['samples'][$i];
                }
            }
            // La hora de inicio de la revisión se guarda una sola vez.
            if (!empty($srv['revisionIni'])) $new['revisionIni'] = $srv['revisionIni'];
            elseif (!empty($new['revisionIni'])) $new['revisionIni'] = now_ms();
            if (!empty($cli['verifiedAt'])) {
                // Aprobar exige que todo esté revisado y una observación general: lo verifica el servidor, para todos los roles.
                $pend = pending_reviews($new);
                if ($pend > 0) fail("Faltan $pend productos por revisar.", 409);
                $obs = trim((string) ($new['obsCierre'] ?? ''));
                if ($obs === '') fail('Escribe la observación general del cierre para aprobar.');
                $new['verifiedAt'] = now_ms();
                $new['verifiedBy'] = $u['nombre'];
            }
        }
        // Reabrir: la QF mientras no esté aprobado; el administrador también después de aprobar.
        $reabrir = array_key_exists('finishedAt', $cli) && $cli['finishedAt'] === null && !$abierto && (!$aprobado || $rol === 'admin');
        if ($reabrir) {
            // Lo revisado y aprobado ya no vale: el conteo puede cambiar y la QF debe revisarlo de nuevo.
            // Lo revisado antes de reabrir no se pierde: queda guardado en el documento (y en la bitácora).
            $hist = is_array($srv['revisionesAnteriores'] ?? null) ? $srv['revisionesAnteriores'] : [];
            $hist[] = ['reapertura' => (int) ($srv['reopened'] ?? 0) + 1, 'reabiertoEn' => now_ms(), 'reabiertoPor' => $u['nombre'],
                'finishedAt' => $srv['finishedAt'] ?? null, 'contadoPor' => $srv['contadoPor'] ?? null, 'cerradoPor' => $srv['cerradoPor'] ?? null,
                'verifiedAt' => $srv['verifiedAt'] ?? null, 'verifiedBy' => $srv['verifiedBy'] ?? null, 'obsCierre' => $srv['obsCierre'] ?? null,
                'review' => $srv['review'] ?? [], 'recount' => $srv['recount'] ?? [], 'counts' => $srv['counts'] ?? []];
            $new['revisionesAnteriores'] = array_slice($hist, -20);
            $new['finishedAt'] = null;
            $new['reopened'] = (int) ($srv['reopened'] ?? 0) + 1;
            foreach (['verifiedAt', 'verifiedBy', 'obsCierre', 'revisionIni', 'cerradoPor'] as $k) unset($new[$k]);
            $new['review'] = []; $new['recount'] = []; $new['recountBy'] = null;
        }
    }
    if (isset($new['obsCierre'])) $new['obsCierre'] = mb_substr(trim((string) $new['obsCierre']), 0, 1000);
    // Registro del conteo en el servidor: quién cambió cantidades, cuándo (hora del servidor) y cuántos productos.
    $cambiosConteo = [];
    $cA = is_array($srv['counts'] ?? null) ? $srv['counts'] : []; $cN = is_array($new['counts'] ?? null) ? $new['counts'] : [];
    foreach (array_unique(array_merge(array_keys($cA), array_keys($cN))) as $cid) {
        $a = (float) ($cA[$cid] ?? 0); $b = (float) ($cN[$cid] ?? 0);
        if ($a !== $b) $cambiosConteo[(string) $cid] = [$a, $b];
    }
    $xA = []; foreach (is_array($srv['extras'] ?? null) ? $srv['extras'] : [] as $x) if (is_array($x)) $xA[(string) $x['id']] = (float) ($x['cantidad'] ?? 0);
    foreach (is_array($new['extras'] ?? null) ? $new['extras'] : [] as $x) {
        if (!is_array($x)) continue;
        $a = $xA[(string) $x['id']] ?? 0.0; $b = (float) ($x['cantidad'] ?? 0);
        if ($a !== $b) $cambiosConteo[(string) $x['id']] = [$a, $b];
    }
    if ($cambiosConteo) {
        $reg = is_array($srv['registro'] ?? null) ? $srv['registro'] : [];
        $reg[] = ['porId' => (string) $u['id'], 'por' => $u['nombre'], 'ts' => now_ms(), 'n' => count($cambiosConteo)];
        $new['registro'] = array_slice($reg, -5000);
    }
    // Quién contó: quienes registraron cantidades según el servidor (de más a menos productos), no lo que diga la tablet.
    if (!empty($new['finishedAt']) && empty($srv['finishedAt'])) {
        $por = [];
        foreach (is_array($new['registro'] ?? null) ? $new['registro'] : [] as $r) { $k = (string) ($r['por'] ?? ''); $por[$k] = ($por[$k] ?? 0) + (int) ($r['n'] ?? 0); }
        // Conteos empezados antes de que existiera el registro: quienes aparecen en los tramos.
        if (!$por) foreach (is_array($new['tramos'] ?? null) ? $new['tramos'] : [] as $t) { $k = trim((string) ($t['por'] ?? '')); if ($k !== '') $por[$k] = ($por[$k] ?? 0) + (int) ($t['n'] ?? 0); }
        arsort($por);
        $new['contadoPor'] = $por ? mb_substr(implode(', ', array_keys($por)), 0, 120) : $u['nombre'];
    }
    // Separación de funciones: si quien aprueba también registró cantidades, queda marcado en el documento y en la bitácora.
    $aprobando = empty($srv['verifiedAt']) && !empty($new['verifiedAt']);
    if ($aprobando) {
        $conto = false;
        foreach (is_array($new['registro'] ?? null) ? $new['registro'] : [] as $r) if ((string) ($r['porId'] ?? '') === (string) $u['id']) { $conto = true; break; }
        if ($conto && ajustes_leer()['aprobar'] === 'bloquear') {
            audit_server('Servidor: aprobación rechazada (quien aprueba también contó)', ['resultado' => 'denegado', 'doc_id' => $id, 'doc' => $srv['nombre'] ?? null, 'sucursal' => $srv['sucursal'] ?? null]);
            fail('Registraste cantidades en este documento: debe aprobarlo otra persona (ajuste del administrador).', 409);
        }
        if ($conto) $new['aproboQuienConto'] = true; else unset($new['aproboQuienConto']);
    }
    // Número del envío: si la tablet no alcanzó a recibir la respuesta (recarga, corte), al volver sabe que este envío
    // ya quedó guardado y no lo suma dos veces. Se guarda el último de cada persona.
    $envio = $in['envio'] ?? null;
    if (is_string($envio) && preg_match('/^[A-Za-z0-9]{8,40}$/', $envio)) {
        // Los últimos 20 de cada persona: la misma cuenta puede estar en varias tablets a la vez.
        $env = is_array($srv['_envios'] ?? null) ? $srv['_envios'] : [];
        $mios = is_array($env[$u['id']] ?? null) ? $env[$u['id']] : [];
        unset($env[$u['id']]);
        $mios[] = $envio;
        $env[$u['id']] = array_slice($mios, -20);
        if (count($env) > 100) $env = array_slice($env, -100, null, true);
        $new['_envios'] = $env;
    }
    // Sin cambios (por ejemplo, un reintento de algo que ya llegó): no se toca la base ni sube la versión, así otra
    // tablet no recibe un choque (409) por nada.
    $sinEnvios = function (array $d) { unset($d['_envios'], $d['_version']); return json_encode($d); };
    if ($sinEnvios($new) === $sinEnvios($srv)) {
        $srv['_version'] = $version;
        out(['ok' => true, 'documento' => doc_for_user($srv, $u), 'sinCambios' => true] + ($cierreRechazado ? ['aviso' => 'reabierto'] : []));
    }
    $nv = save_doc($new, $u, $version);
    if (!$nv) {
        // Otra tablet guardó entre la lectura y el UPDATE: se devuelve el documento actual para que la tablet una sus
        // cambios y reintente (sin él, la app descartaba lo pendiente).
        $act = load_doc($id);
        $vis = $act ? doc_row_to_obj($act) : null;   // se revisa de nuevo que lo pueda ver (pudo cambiar de sucursal)
        out(['ok' => false, 'error' => 'Otro equipo modificó este documento.', 'conflicto' => true] + ($vis && can_see_doc($u, $vis) ? ['documento' => doc_for_user($vis, $u)] : []), 409);
    }
    $new['_version'] = $nv;
    // Hitos registrados por el servidor (además del detalle que agrega la app).
    $hito = ['doc_id' => $new['id'] ?? $id, 'doc' => $new['nombre'] ?? null, 'sucursal' => $new['sucursal'] ?? null];
    if ($abierto && !empty($new['finishedAt'])) audit_server('Servidor: conteo cerrado', $hito + ['detalle' => 'contó ' . ($new['contadoPor'] ?? '') . ' · cerró ' . ($new['cerradoPor'] ?? '')]);
    if (empty($srv['verifiedAt']) && !empty($new['verifiedAt'])) audit_server('Servidor: documento aprobado', $hito + ['detalle' => 'observación: ' . mb_substr((string) ($new['obsCierre'] ?? ''), 0, 500)]);
    if ($cambiosConteo) {
        $partes = []; $prod = null; $sku = null;
        foreach (array_slice($cambiosConteo, 0, 40, true) as $cid => [$a, $b]) {
            [$nom, $cod] = nombre_producto($new, (string) $cid);
            $partes[] = (count($cambiosConteo) > 1 ? $nom . ': ' : '') . fmt_n($a) . ' → ' . fmt_n($b);
            if (count($cambiosConteo) === 1) { $prod = $nom; $sku = $cod ?: null; }
        }
        if (count($cambiosConteo) > 40) $partes[] = '… y ' . (count($cambiosConteo) - 40) . ' más';
        audit_server('Servidor: cantidades guardadas', $hito + ['producto' => $prod, 'sku' => $sku, 'detalle' => (count($cambiosConteo) > 1 ? count($cambiosConteo) . ' productos · ' : '') . implode(' · ', $partes)]);
    }
    foreach (array_slice($revisados, 0, 50) as $rid) {
        $rv = $new['review'][$rid];
        [$nom, $cod] = nombre_producto($new, $rid);
        audit_server('Servidor: producto revisado', $hito + ['producto' => $nom, 'sku' => $cod ?: null,
            'detalle' => ($rv['decision'] === 'corregida' ? 'corregida a ' . fmt_n((float) $rv['cantidad']) : 'cantidad correcta') . ' · obs: ' . mb_substr((string) $rv['obs'], 0, 500)]);
    }
    if (count($revisados) > 50) audit_server('Servidor: producto revisado', $hito + ['detalle' => 'y ' . (count($revisados) - 50) . ' productos más']);
    foreach ($muestras as $sm) audit_server('Servidor: revisión aleatoria', $hito + ['detalle' => count($sm['ids']) . ' productos · estrato ' . ($sm['estrato'] ?: '—')]);
    if ($aprobando && !empty($new['aproboQuienConto'])) audit_server('Servidor: aprobó quien también contó', $hito + ['detalle' => 'aprobó ' . $u['nombre'] . ' · contó ' . ($new['contadoPor'] ?? '')]);
    if ($editado) {
        $det = [];
        foreach ($editado as $k) {
            if ($k === 'items') {
                $a = []; foreach ($srv['items'] ?? [] as $it) if (is_array($it)) $a[(string) ($it['id'] ?? '')] = $it;
                $b = []; foreach ($new['items'] as $it) $b[$it['id']] = $it;
                $cant = 0; foreach ($b as $k2 => $it) if (isset($a[$k2]) && (float) ($a[$k2]['cantidad'] ?? 0) != (float) $it['cantidad']) $cant++;
                $det[] = 'productos: ' . count($a) . ' → ' . count($b) . ' · ' . count(array_diff_key($b, $a)) . ' agregados · ' . count(array_diff_key($a, $b)) . ' quitados · ' . $cant . ' con cantidad del sistema distinta';
            } else $det[] = $k . ': «' . mb_substr((string) ($srv[$k] ?? ''), 0, 120) . '» → «' . mb_substr((string) $new[$k], 0, 120) . '»';
        }
        audit_server('Servidor: documento editado', $hito + ['detalle' => implode(' · ', $det)]);
    }
    if ($reabrir) audit_server('Servidor: documento reabierto', $hito + ['detalle' => ($aprobado ? 'estaba aprobado' : 'estaba cerrado') . ' · vez ' . ($new['reopened'] ?? 1)]);
    // Si el cierre no se aplicó, la tablet avisa a la persona para que vuelva a finalizar.
    out(['ok' => true, 'documento' => doc_for_user($new, $u)] + ($cierreRechazado ? ['aviso' => 'reabierto'] : []));
}
fail('Método no permitido.', 405);

// Desviaciones y muestras sin revisión del QF (misma regla que la app).
function pending_reviews(array $d): int { return doc_resumen($d)['pendientes']; }
