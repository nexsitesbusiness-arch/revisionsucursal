<?php
// Colores de la "caja dividida" para recibir pedidos: a cada producto se le asigna un color (0 a 5) y se recuerda
// para los próximos pedidos. No es un dato sensible; lo leen y lo completan todos los usuarios con sesión.
// Regla: el primer color asignado a un producto se mantiene (dos tablets a la vez no lo cambian).
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
const N_COLORES = 6;
function colores_leer(bool $bloquear = false): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "colores"' . ($bloquear ? ' FOR UPDATE' : ''))->fetch();
    $m = $r ? (json_decode($r['valor'], true) ?: []) : [];
    return is_array($m) ? $m : [];
}
if (method() === 'GET') out(['ok' => true, 'colores' => (object) colores_leer()]);
if (method() === 'POST') {
    $nuevos = json_in()['nuevos'] ?? null;
    if (!is_array($nuevos) || ($nuevos && array_is_list($nuevos)) || count($nuevos) > 2000) fail('Lista de colores no válida.');
    $pdo = db();
    $pdo->beginTransaction();
    $m = colores_leer(true);
    $agregados = 0;
    foreach ($nuevos as $k => $v) {
        $k = (string) $k;
        if (!preg_match('/^[mcn]:[\p{L}\p{N} :._\-\/]{1,78}$/u', $k) || !is_int($v) || $v < 0 || $v >= N_COLORES) continue;
        if (!array_key_exists($k, $m)) { $m[$k] = $v; $agregados++; }
    }
    if (count($m) > 50000) { $pdo->rollBack(); fail('Demasiados productos con color.'); }
    if ($agregados) q('INSERT INTO configuracion (clave, valor, actualizado_por) VALUES ("colores", ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por)', [json_encode($m, JSON_UNESCAPED_UNICODE), $u['id']]);
    $pdo->commit();
    out(['ok' => true, 'colores' => (object) $m, 'agregados' => $agregados]);
}
fail('Método no permitido.', 405);
