<?php
// Maestro de productos. Todos lo leen (para escanear); solo el administrador lo cambia.
// Al auxiliar no se le envían los costos (sí el precio de venta, que es público).
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
if (method() === 'GET') {
    $r = q('SELECT valor FROM configuracion WHERE clave = "catalogo"')->fetch();
    $c = $r ? (json_decode($r['valor'], true) ?: ['items' => []]) : ['items' => []];
    if ($u['rol'] === 'auxiliar') foreach ($c['items'] as $k => $p) unset($c['items'][$k]['precio']);
    out(['ok' => true, 'catalogo' => $c]);
}
if (method() === 'PUT') {
    require_role(['admin']);
    frenar('maestro', 30, 60);
    $in = json_in(30 * 1024 * 1024);
    $items = [];
    foreach (($in['catalogo']['items'] ?? []) as $p) {
        if (!is_array($p)) continue;
        $items[] = [
            'sku' => mb_substr(trim((string) ($p['sku'] ?? '')), 0, 64), 'nombre' => mb_substr(trim((string) ($p['nombre'] ?? '')), 0, 255),
            'ean' => preg_match('/^\d{6,14}$/', (string) ($p['ean'] ?? '')) ? (string) $p['ean'] : '',
            'unidad' => mb_substr(trim((string) ($p['unidad'] ?? '')), 0, 20), 'grupo' => mb_substr(trim((string) ($p['grupo'] ?? '')), 0, 120),
            'precio' => is_numeric($p['precio'] ?? null) ? max(0, (float) $p['precio']) : 0,
            // Precio de venta al público (para "Consultar precio"). No es el costo: lo ven todos los roles.
            'venta' => is_numeric($p['venta'] ?? null) ? min(1e9, max(0, round((float) $p['venta']))) : 0,
        ];
    }
    if (count($items) > 100000) fail('El maestro tiene demasiados productos.');
    $c = ['items' => $items, 'actualizado' => now_ms(), 'archivo' => mb_substr((string) ($in['catalogo']['archivo'] ?? ''), 0, 200), 'precios' => mb_substr((string) ($in['catalogo']['precios'] ?? ''), 0, 200), 'ventas' => mb_substr((string) ($in['catalogo']['ventas'] ?? ''), 0, 200)];
    q('INSERT INTO configuracion (clave, valor, actualizado_por) VALUES ("catalogo", ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por)', [json_guardar($c), $u['id']]);
    $conCosto = count(array_filter($items, fn($p) => $p['precio'] > 0)); $conVenta = count(array_filter($items, fn($p) => $p['venta'] > 0));
    audit_server('Servidor: maestro actualizado', ['detalle' => count($items) . " productos · $conCosto con costo · $conVenta con precio de venta" . ($c['archivo'] ? ' · ' . $c['archivo'] : '')]);
    out(['ok' => true, 'catalogo' => $c]);
}
fail('Método no permitido.', 405);
