<?php
// Pedidos e inventarios. Los permisos se validan aquí, no solo en la app:
// - Auxiliar: solo lee la lista de productos (sin cantidades del sistema) y guarda su conteo.
// - QF: además revisa, hace revisiones aleatorias, aprueba y reabre.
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
        [mb_substr((string) ($d['nombre'] ?? ''), 0, 200), mb_substr((string) ($d['sucursal'] ?? ''), 0, 120), $estado, json_encode($d, JSON_UNESCAPED_UNICODE), json_encode($res, JSON_UNESCAPED_UNICODE), $u['id'], $d['id'], $version]);
    if ($st->rowCount() !== 1) return 0;
    return $version + 1;
}
// Un documento nuevo nace abierto y sin conteo, revisiones ni aprobación: solo se aceptan sus datos de carga.
// Así nadie (ni siquiera con la API directa) puede crear un documento ya contado o aprobado.
const ITEM_FIELDS = ['id', 'sku', 'codigo', 'producto', 'categoria', 'cantidad', 'lote', 'precio', 'vencimiento', 'unidad', 'fueraCatalogo'];
function new_doc(array $d, array $u): array {
    $items = [];
    foreach (is_array($d['items'] ?? null) ? $d['items'] : [] as $it) {
        if (!is_array($it)) continue;
        $x = [];
        foreach (ITEM_FIELDS as $k) if (array_key_exists($k, $it)) $x[$k] = $it[$k];
        $x['id'] = preg_replace('/[^A-Za-z0-9_\-]/', '', (string) ($x['id'] ?? '')) ?: rand_id(6);
        $x['cantidad'] = is_numeric($x['cantidad'] ?? null) ? 0 + $x['cantidad'] : 0;
        $x['precio'] = is_numeric($x['precio'] ?? null) ? 0 + $x['precio'] : 0;
        foreach (['sku', 'codigo', 'producto', 'categoria', 'lote', 'vencimiento', 'unidad'] as $k) if (isset($x[$k])) $x[$k] = mb_substr((string) $x[$k], 0, 255);
        $items[] = $x;
    }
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
    $rows = q('SELECT id, sucursal, version, resumen FROM documentos ORDER BY creado_en DESC LIMIT 500')->fetchAll();
    $list = [];
    foreach ($rows as $r) {
        if (!can_see_doc($u, ['sucursal' => $r['sucursal']])) continue;
        $res = $r['resumen'] ? (json_decode($r['resumen'], true) ?: []) : doc_resumen(doc_row_to_obj(load_doc($r['id'])));
        $list[] = ['id' => $r['id'], '_version' => (int) $r['version'], '_resumen' => true] + resumen_for_user($res, $u);
    }
    out(['ok' => true, 'documentos' => $list]);
}

$in = json_in();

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
    if (load_doc($d['id'])) fail('El documento ya existe.', 409);
    $res = doc_resumen($d);
    $d = doc_fix_maps($d);
    q('INSERT INTO documentos (id, tipo, nombre, sucursal, estado, datos, resumen, creado_por, actualizado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [$d['id'], $d['tipo'], mb_substr((string) ($d['nombre'] ?? ''), 0, 200), mb_substr((string) ($d['sucursal'] ?? ''), 0, 120), doc_estado($d), json_encode($d, JSON_UNESCAPED_UNICODE), json_encode($res, JSON_UNESCAPED_UNICODE), $u['id'], $u['id']]);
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
    audit_server('Eliminó documento', ['doc_id' => $id, 'doc' => $srv['nombre'] ?? null, 'sucursal' => $srv['sucursal'] ?? null]);
    q('DELETE FROM evidencias WHERE documento_id = ?', [$id]);
    q('DELETE FROM documentos WHERE id = ?', [$id]);
    out(['ok' => true]);
}

if ($m === 'PUT') {
    $cli = clean_doc($in['documento'] ?? []);
    $version = (int) ($in['version'] ?? 0);
    if ($version !== (int) $r['version']) out(['ok' => false, 'error' => 'Otro equipo modificó este documento.', 'conflicto' => true, 'documento' => doc_for_user($srv, $u)], 409);
    $new = $srv;
    $rol = $u['rol'];
    $abierto = empty($srv['finishedAt']);
    $aprobado = !empty($srv['verifiedAt']);
    $staff = in_array($rol, ['admin', 'qf'], true);
    // $new parte del documento del servidor: solo se copian los campos que cada rol puede cambiar.
    // Fechas de fin y aprobación, quién contó/aprobó y la creación los decide el servidor.

    if ($rol === 'admin') {
        // El administrador puede corregir los datos del documento (nombre, sucursal, productos)…
        foreach (['nombre', 'sucursal', 'fechaSistema', 'items'] as $k) if (array_key_exists($k, $cli)) $new[$k] = $cli[$k];
        if (array_key_exists('sucursal', $cli) && trim((string) $cli['sucursal']) === '') fail('Indica la sucursal del documento.');
    }
    // Conteo: solo mientras el documento está abierto.
    if ($abierto) {
        foreach (CAMPOS_CONTEO as $k) if (array_key_exists($k, $cli)) $new[$k] = $cli[$k];
        // El auxiliar no recibe los vencimientos ya leídos: se suman a los del servidor, no los reemplazan.
        if ($rol === 'auxiliar' && array_key_exists('venc', $cli)) $new['venc'] = array_merge((array) ($srv['venc'] ?? []), (array) $cli['venc']);
    } elseif (array_key_exists('counts', $cli) && $cli['counts'] != $srv['counts'] && $rol !== 'admin') {
        fail('El conteo ya fue finalizado y no se puede cambiar.', 403);
    }
    // Fin del conteo: la hora la pone el servidor; "contó" es quien registró el conteo (último tramo), no quien lo cerró.
    if ($abierto && !empty($cli['finishedAt'])) {
        $new['finishedAt'] = now_ms();
        $tr = is_array($new['tramos'] ?? null) ? $new['tramos'] : [];
        $ult = $tr ? end($tr) : null;
        $new['contadoPor'] = is_array($ult) && !empty($ult['por']) ? mb_substr((string) $ult['por'], 0, 120) : $u['nombre'];
        $new['cerradoPor'] = $u['nombre'];
    }
    if ($staff) {
        // Evidencias: también en la revisión, pero no después de aprobar.
        if (!$abierto && !$aprobado && array_key_exists('evid', $cli)) $new['evid'] = $cli['evid'];
        if (!$aprobado && !$abierto) {
            foreach (CAMPOS_QF as $k) if (array_key_exists($k, $cli)) $new[$k] = $cli[$k];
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
            $new['finishedAt'] = null;
            $new['reopened'] = (int) ($srv['reopened'] ?? 0) + 1;
            foreach (['verifiedAt', 'verifiedBy', 'obsCierre', 'revisionIni', 'cerradoPor'] as $k) unset($new[$k]);
            $new['review'] = []; $new['recount'] = []; $new['recountBy'] = null;
        }
    }
    if (isset($new['obsCierre'])) $new['obsCierre'] = mb_substr(trim((string) $new['obsCierre']), 0, 1000);
    $nv = save_doc($new, $u, $version);
    if (!$nv) out(['ok' => false, 'error' => 'Otro equipo modificó este documento.', 'conflicto' => true], 409);
    $new['_version'] = $nv;
    out(['ok' => true, 'documento' => doc_for_user($new, $u)]);
}
fail('Método no permitido.', 405);

// Desviaciones y muestras sin revisión del QF (misma regla que la app).
function pending_reviews(array $d): int { return doc_resumen($d)['pendientes']; }
