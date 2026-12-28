<?php
// Ajustes generales del proceso. Todos los leen (la tablet del auxiliar los necesita); solo el administrador los cambia.
// pausaMin: minutos sin registrar nada para considerar pausa (1 a 30). Hasta ese tiempo se considera que se está contando.
// usoMapa:  'guia' (el mapa del rack solo marca lo revisado, no suma) o 'contar' (además suma las cajas que ve).
// recepcion: 'lista' (quien recibe ve la lista de la guía) o 'ciega' (solo ve lo que va escaneando; el detalle lo ve la QF al terminar).
// aprobar:  'aviso' (quien registró cantidades puede aprobar; queda marcado y en la bitácora) o 'bloquear' (no puede: debe
//           aprobar otra persona, separación de funciones). La lectura está en ajustes_leer() de lib.php.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
const RECEPCION = ['lista' => 'Con lista', 'ciega' => 'A ciegas'];
const USO_MAPA = ['guia' => 'Solo guía', 'contar' => 'Guía y cuenta'];
const APROBAR = ['aviso' => 'Con aviso', 'bloquear' => 'Otra persona'];
if (method() === 'GET') out(['ok' => true, 'ajustes' => ajustes_leer()]);
if (method() === 'PUT') {
    require_role(['admin']);
    frenar('ajustes', 30, 60);
    $in = json_in();
    $antes = ajustes_leer();
    $p = $in['ajustes']['pausaMin'] ?? $antes['pausaMin'];
    if (!is_numeric($p) || (int) $p != $p || $p < 1 || $p > 30) fail('Los minutos para considerar pausa deben ser un número entero entre 1 y 30.');
    $uso = $in['ajustes']['usoMapa'] ?? $antes['usoMapa'];
    if (!is_string($uso) || !isset(USO_MAPA[$uso])) fail('El uso del mapa del rack debe ser "guia" o "contar".');
    $rec = $in['ajustes']['recepcion'] ?? $antes['recepcion'];
    if (!is_string($rec) || !isset(RECEPCION[$rec])) fail('La recepción de pedidos debe ser "lista" o "ciega".');
    $apr = $in['ajustes']['aprobar'] ?? $antes['aprobar'];
    if (!is_string($apr) || !isset(APROBAR[$apr])) fail('Quién aprueba debe ser "aviso" o "bloquear".');
    $a = ['pausaMin' => (int) $p, 'usoMapa' => $uso, 'recepcion' => $rec, 'aprobar' => $apr];
    q('INSERT INTO configuracion (clave, valor, actualizado_por) VALUES ("ajustes", ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por)', [json_guardar($a), $u['id']]);
    $cambios = [];
    if ($antes['pausaMin'] !== $a['pausaMin']) $cambios[] = "pausa desde {$antes['pausaMin']} → {$a['pausaMin']} min";
    if ($antes['usoMapa'] !== $a['usoMapa']) $cambios[] = 'mapa del rack: ' . USO_MAPA[$antes['usoMapa']] . ' → ' . USO_MAPA[$a['usoMapa']];
    if ($antes['recepcion'] !== $a['recepcion']) $cambios[] = 'recepción de pedidos: ' . RECEPCION[$antes['recepcion']] . ' → ' . RECEPCION[$a['recepcion']];
    if ($antes['aprobar'] !== $a['aprobar']) $cambios[] = 'aprobar quien contó: ' . APROBAR[$antes['aprobar']] . ' → ' . APROBAR[$a['aprobar']];
    if ($cambios) audit_server('Cambió los ajustes', ['detalle' => implode(' · ', $cambios)]);
    out(['ok' => true, 'ajustes' => $a]);
}
fail('Método no permitido.', 405);
