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
        [mb_substr((string) ($d['nombre'] ?? ''), 0, 200), mb_substr((string) ($d['sucursal'] ?? ''), 0, 120), $estado, json_guardar($d), json_guardar($res), $u['id'], $d['id'], $version]);
    if ($st->rowCount() !== 1) return 0;
    return $version + 1;
}
// Un documento nuevo nace abierto y sin conteo, revisiones ni aprobación: solo se aceptan sus datos de carga.
// Así nadie (ni siquiera con la API directa) puede crear un documento ya contado o aprobado.
const ITEM_FIELDS = ['id', 'sku', 'codigo', 'producto', 'categoria', 'cantidad', 'lote', 'precio', 'vencimiento', 'unidad', 'fueraCatalogo'];
// Productos del documento: solo los campos conocidos, con su forma (al crear y cuando el administrador los corrige).
function limpiar_items($lista): array {
    $items = [];
    foreach (is_array($lista) ? $lista : [] as $it) {
        if (!is_array($it)) continue;
        $x = [];
        foreach (ITEM_FIELDS as $k) if (array_key_exists($k, $it)) $x[$k] = $it[$k];
        $x['id'] = preg_replace('/[^A-Za-z0-9_\-]/', '', (string) ($x['id'] ?? '')) ?: rand_id(6);
        $x['cantidad'] = is_numeric($x['cantidad'] ?? null) ? 0 + $x['cantidad'] : 0;
        $x['precio'] = is_numeric($x['precio'] ?? null) ? 0 + $x['precio'] : 0;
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
function limpiar_campos(array $cli, array $srv): array {
    $mapa = fn($v) => is_array($v) ? $v : [];
    if (array_key_exists('counts', $cli)) { $o = []; foreach ($mapa($cli['counts']) as $id => $n) if (es_id($id) && is_numeric($n)) $o[(string) $id] = n_ok($n); $cli['counts'] = $o; }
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
    audit_server('Eliminó documento', ['doc_id' => $id, 'doc' => $srv['nombre'] ?? null, 'sucursal' => $srv['sucursal'] ?? null, 'detalle' => ($srv['tipo'] ?? 'documento') . ' · ' . count($srv['items'] ?? []) . ' productos']);
    q('DELETE FROM evidencias WHERE documento_id = ?', [$id]);
    q('DELETE FROM documentos WHERE id = ?', [$id]);
    out(['ok' => true]);
}

if ($m === 'PUT') {
    $cli = clean_doc(is_array($in['documento'] ?? null) ? $in['documento'] : []);
    $cli = limpiar_campos($cli, $srv);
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

    $editado = [];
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
        // El auxiliar no recibe los vencimientos ya leídos: se suman a los del servidor, no los reemplazan.
        if ($rol === 'auxiliar' && array_key_exists('venc', $cli)) $new['venc'] = array_replace((array) ($srv['venc'] ?? []), (array) $cli['venc']);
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
    $nv = save_doc($new, $u, $version);
    if (!$nv) out(['ok' => false, 'error' => 'Otro equipo modificó este documento.', 'conflicto' => true], 409);
    $new['_version'] = $nv;
    // Hitos registrados por el servidor (además del detalle que agrega la app).
    $hito = ['doc_id' => $new['id'] ?? $id, 'doc' => $new['nombre'] ?? null, 'sucursal' => $new['sucursal'] ?? null];
    if ($abierto && !empty($new['finishedAt'])) audit_server('Servidor: conteo cerrado', $hito + ['detalle' => 'contó ' . ($new['contadoPor'] ?? '') . ' · cerró ' . ($new['cerradoPor'] ?? '')]);
    if (empty($srv['verifiedAt']) && !empty($new['verifiedAt'])) audit_server('Servidor: documento aprobado', $hito + ['detalle' => 'observación: ' . mb_substr((string) ($new['obsCierre'] ?? ''), 0, 500)]);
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
    out(['ok' => true, 'documento' => doc_for_user($new, $u)]);
}
fail('Método no permitido.', 405);

// Desviaciones y muestras sin revisión del QF (misma regla que la app).
function pending_reviews(array $d): int { return doc_resumen($d)['pendientes']; }
