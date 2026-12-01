<?php
// Ajustes generales del proceso. Todos los leen (la tablet del auxiliar los necesita para medir el tiempo); solo el administrador los cambia.
// pausaMin: minutos sin registrar nada para considerar pausa (1 a 30). Hasta ese tiempo se considera que se está contando.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
const AJUSTES_DEF = ['pausaMin' => 5];
function ajustes_leer(): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "ajustes"')->fetch();
    $a = $r ? (json_decode($r['valor'], true) ?: []) : [];
    return ['pausaMin' => (int) ($a['pausaMin'] ?? AJUSTES_DEF['pausaMin'])];
}
if (method() === 'GET') out(['ok' => true, 'ajustes' => ajustes_leer()]);
if (method() === 'PUT') {
    require_role(['admin']);
    $in = json_in();
    $p = $in['ajustes']['pausaMin'] ?? null;
    if (!is_numeric($p) || (int) $p != $p || $p < 1 || $p > 30) fail('Los minutos para considerar pausa deben ser un número entero entre 1 y 30.');
    $antes = ajustes_leer();
    $a = ['pausaMin' => (int) $p];
    q('INSERT INTO configuracion (clave, valor, actualizado_por) VALUES ("ajustes", ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por)', [json_encode($a), $u['id']]);
    if ($antes['pausaMin'] !== $a['pausaMin']) audit_server('Cambió los ajustes', ['detalle' => "pausa desde {$antes['pausaMin']} → {$a['pausaMin']} min"]);
    out(['ok' => true, 'ajustes' => $a]);
}
fail('Método no permitido.', 405);
