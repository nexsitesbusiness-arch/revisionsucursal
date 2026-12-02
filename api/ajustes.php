<?php
// Ajustes generales del proceso. Todos los leen (la tablet del auxiliar los necesita); solo el administrador los cambia.
// pausaMin: minutos sin registrar nada para considerar pausa (1 a 30). Hasta ese tiempo se considera que se está contando.
// usoMapa:  'guia' (el mapa del rack solo marca lo revisado, no suma) o 'contar' (además suma las cajas que ve).
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
const AJUSTES_DEF = ['pausaMin' => 5, 'usoMapa' => 'guia'];
const USO_MAPA = ['guia' => 'Solo guía', 'contar' => 'Guía y cuenta'];
function ajustes_leer(): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "ajustes"')->fetch();
    $a = $r ? (json_decode($r['valor'], true) ?: []) : [];
    return [
        'pausaMin' => (int) ($a['pausaMin'] ?? AJUSTES_DEF['pausaMin']),
        'usoMapa' => ($a['usoMapa'] ?? '') === 'contar' ? 'contar' : 'guia',
    ];
}
if (method() === 'GET') out(['ok' => true, 'ajustes' => ajustes_leer()]);
if (method() === 'PUT') {
    require_role(['admin']);
    $in = json_in();
    $antes = ajustes_leer();
    $p = $in['ajustes']['pausaMin'] ?? $antes['pausaMin'];
    if (!is_numeric($p) || (int) $p != $p || $p < 1 || $p > 30) fail('Los minutos para considerar pausa deben ser un número entero entre 1 y 30.');
    $uso = $in['ajustes']['usoMapa'] ?? $antes['usoMapa'];
    if (!isset(USO_MAPA[$uso])) fail('El uso del mapa del rack debe ser "guia" o "contar".');
    $a = ['pausaMin' => (int) $p, 'usoMapa' => $uso];
    q('INSERT INTO configuracion (clave, valor, actualizado_por) VALUES ("ajustes", ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por)', [json_encode($a), $u['id']]);
    $cambios = [];
    if ($antes['pausaMin'] !== $a['pausaMin']) $cambios[] = "pausa desde {$antes['pausaMin']} → {$a['pausaMin']} min";
    if ($antes['usoMapa'] !== $a['usoMapa']) $cambios[] = 'mapa del rack: ' . USO_MAPA[$antes['usoMapa']] . ' → ' . USO_MAPA[$a['usoMapa']];
    if ($cambios) audit_server('Cambió los ajustes', ['detalle' => implode(' · ', $cambios)]);
    out(['ok' => true, 'ajustes' => $a]);
}
fail('Método no permitido.', 405);
